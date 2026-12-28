import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { McpHubClientPool } from '../../apps/desktop/electron/main/mcp-hub/client-pool'
import { McpHubService } from '../../apps/desktop/electron/main/mcp-hub/service'
import { McpHubStore } from '../../apps/desktop/electron/main/mcp-hub/store'

const target = { server: 'local', tool: 'echo' }
const config = { id: 'local', transport: 'stdio', command: process.execPath }
const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  vi.useRealTimers()
  for (const action of cleanup.splice(0).reverse()) await action()
})

function fixture(pool: McpHubClientPool) {
  const dir = mkdtempSync(join(tmpdir(), 'apex-lazy-'))
  const store = new McpHubStore(join(dir, 'hub.json'))
  const service = new McpHubService(store, pool)
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }), () => service.close())
  return { dir, store, service }
}

it('reaps real stdio processes, serves cached search and describe, and starts a fresh child on call', async () => {
  const { dir, store, service } = fixture(new McpHubClientPool({ idleTimeoutMs: 100 }))
  const marker = join(dir, 'starts')
  const script = `
    require('node:fs').appendFileSync(process.argv[1], process.pid + '\\n')
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method } = JSON.parse(line)
      if (!id) return
      const result = method === 'tools/list' ? { tools: [{ name: 'echo', description: 'Repeat' }] } : { text: 'ok' }
      console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
    })`
  store.upsert({ ...config, args: ['-e', script, marker] })
  const starts = () => readFileSync(marker, 'utf8').trim().split(/\s+/).map(Number)
  const waitForExit = async () => {
    const pid = starts().at(-1)!
    await vi.waitFor(() => {
      expect(service.listServers()[0]).toMatchObject({ status: 'idle', cachedToolCount: 1 })
      expect(() => process.kill(pid, 0)).toThrow()
    }, { timeout: 3000 })
  }
  expect(await service.searchTools()).toMatchObject([target])
  await waitForExit()
  expect(await service.executeHubTool('apex_mcp_search', { query: 'repeat' })).toMatchObject([target])
  expect(await service.executeHubTool('apex_mcp_describe', { items: [target] })).toMatchObject({ tools: [{ ...target, description: 'Repeat' }] })
  expect(starts()).toHaveLength(1)
  expect(await service.callTools([target])).toMatchObject([{ ok: true, text: 'ok' }])
  expect(starts()).toHaveLength(2)
  await waitForExit()
  expect(await service.searchTools()).toMatchObject([target])
  expect(starts()).toHaveLength(2)
})

it('waits for every in-flight call and resets the idle deadline after activity', async () => {
  vi.useFakeTimers()
  const close = vi.fn()
  let finish!: (value: { text: string }) => void
  const pending = new Promise<{ text: string }>((resolve) => { finish = resolve })
  const createClient = vi.fn(() => ({
    close, notify: vi.fn(),
    async request(method: string) {
      if (method === 'tools/list') return { tools: [{ name: 'echo' }] }
      return method === 'tools/call' ? pending : {}
    },
  }))
  const pool = new McpHubClientPool({ createClient, idleTimeoutMs: 100 })
  const { store } = fixture(pool)
  const record = store.upsert(config)
  await pool.listTools(record)
  await vi.advanceTimersByTimeAsync(90)
  const call = pool.callTool(record, 'echo', {})
  await vi.advanceTimersByTimeAsync(500)
  expect(close).not.toHaveBeenCalled()
  finish({ text: 'ok' })
  await call
  await vi.advanceTimersByTimeAsync(90)
  await pool.callTool(record, 'echo', {})
  await vi.advanceTimersByTimeAsync(99)
  expect(close).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(close).toHaveBeenCalledOnce()
  expect(createClient).toHaveBeenCalledOnce()
})

it('caches empty catalogs, refreshes explicitly and invalidates changed configurations', async () => {
  const createClient = vi.fn(() => ({
    close: vi.fn(), notify: vi.fn(),
    async request(method: string) { return method === 'tools/list' ? { tools: [] } : {} },
  }))
  const pool = new McpHubClientPool({ createClient })
  const { store, service } = fixture(pool)
  const record = store.upsert(config)
  await service.searchTools()
  await pool.disconnect(record)
  await service.searchTools()
  expect(createClient).toHaveBeenCalledOnce()
  await service.testServer(record.id)
  expect(createClient).toHaveBeenCalledTimes(2)
  store.upsert({ ...config, args: ['changed'] })
  await service.searchTools()
  expect(createClient).toHaveBeenCalledTimes(3)
})

it('restores the managed computer-use registration without starting its process', () => {
  const createClient = vi.fn(() => { throw new Error('Unexpected startup') })
  const { service } = fixture(new McpHubClientPool({ createClient }))
  service.restoreComputerUseServer('cua-driver')
  expect(service.listServers()).toMatchObject([{ id: 'computer-use', status: 'idle' }])
  expect(createClient).not.toHaveBeenCalled()
})

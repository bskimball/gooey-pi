import { once } from 'node:events'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import registerHub from '../../apps/desktop/assets/extensions/apex-mcp-hub'
import { McpHubAgentBridge } from '../../apps/desktop/electron/main/mcp-hub/agent-bridge'
import { McpHubClientPool } from '../../apps/desktop/electron/main/mcp-hub/client-pool'
import { McpHubService } from '../../apps/desktop/electron/main/mcp-hub/service'
import { McpHubStore, summarizeMcpHubServer } from '../../apps/desktop/electron/main/mcp-hub/store'
import { ApexNativeMcpBridge } from '../../apps/desktop/electron/main/native-harnesses/mcp-bridge'

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const close of cleanup.splice(0).reverse()) await close()
})
const remote = { id: 'demo', transport: 'http', url: 'https://example.org/mcp', headers: { Authorization: 'Bearer hidden' } }
const target = { server: 'demo', tool: 'echo' }
const echo = { name: 'echo', description: 'Repeat a message', inputSchema: { type: 'object', required: ['message'] } }
const response = { content: [{ type: 'text', text: 'hello' }, { type: 'text', text: 'world' }] }
function storeFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'apex-hub-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'hub.json')
  return { store: new McpHubStore(path), dir, path }
}

it('persists atomically, preserves omitted credentials and exposes sorted keys only', () => {
  const { store, dir, path } = storeFixture()
  store.upsert(remote)
  store.upsert({ id: 'demo', transport: 'http', url: remote.url })
  const local = store.upsert({ id: 'cli', transport: 'stdio', command: 'demo', env: { Z: 'secret', A: 'hidden' } })
  const reopened = new McpHubStore(path)
  expect(reopened.get('demo')).toMatchObject(remote)
  const summaries = reopened.list().map(record => summarizeMcpHubServer(record))
  expect(summaries).toMatchObject([{ headerKeys: ['Authorization'] }, { envKeys: ['A', 'Z'] }])
  expect(JSON.stringify(summaries)).not.toMatch(/hidden|secret/)
  expect(reopened.setEnabled(local.id, false)).toMatchObject({ enabled: false, env: { Z: 'secret', A: 'hidden' } })
  expect(reopened.upsert({ ...remote, headers: {} })).toMatchObject({ headers: {} })
  expect(reopened.remove('demo')).toBe(true)
  expect(new McpHubStore(path).list()).toHaveLength(1)
  expect(readdirSync(dir)).toEqual(['hub.json'])
  writeFileSync(path, '[{"id":"invalid"}]')
  expect(() => new McpHubStore(path)).toThrow(/configuration/)
})

it('rejects invalid inputs without overwriting the saved configuration', () => {
  const { store, path } = storeFixture()
  store.upsert(remote)
  const local = { transport: 'stdio', id: 'cli', command: 'node' }
  for (const bad of [
    ...['__proto__', 'constructor', 'prototype', 'bad id', '.x', 'a'.repeat(65)].map(id => ({ ...remote, id })),
    { ...remote, url: 'file:///tmp' }, { ...remote, headers: { key: 42 } }, { ...local, command: ' ' },
    { ...local, command: 'a\0b' }, { ...local, args: Array(65).fill('x') }, { ...local, env: { x: true } },
  ]) expect(() => store.upsert(bad)).toThrow()
  expect(new McpHubStore(path).list()).toMatchObject([remote])
})

it('negotiates HTTP sessions, reads JSON and finishes SSE before the stream closes', async () => {
  const requests: Array<{ method: string; session?: string | string[]; authorization?: string }> = []
  const server = createServer(async (req, res) => {
    if (req.method === 'DELETE') return res.writeHead(204).end()
    let body = ''
    for await (const chunk of req) body += chunk
    const { id, method } = JSON.parse(body)
    requests.push({ method, session: req.headers['mcp-session-id'], authorization: req.headers.authorization })
    if (method === 'notifications/initialized') return res.writeHead(202).end()
    if (method === 'tools/call') {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
      res.write(':keepalive\r\n\r\ndata: {"jsonrpc":"2.0","method":"progress"}\r\n\r\n')
      return res.write(`event: message\r\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result: response })}\r\n\r\n`)
    }
    res.writeHead(200, { 'content-type': 'application/json', ...(method === 'initialize' ? { 'Mcp-Session-Id': 'demo-session' } : {}) })
    res.end(JSON.stringify({ jsonrpc: '2.0', id, result: method === 'initialize' ? {} : { tools: [echo] } }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  cleanup.push(() => { server.close(); server.closeAllConnections() })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing address')
  const record = storeFixture().store.upsert({ ...remote, url: `http://127.0.0.1:${address.port}/mcp` })
  const pool = new McpHubClientPool()
  cleanup.push(() => pool.closeAll())
  expect(await pool.listTools(record)).toEqual([echo])
  expect(await pool.callTool(record, 'echo', {})).toEqual(response)
  expect(requests.map(r => r.method)).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/call'])
  expect(requests.slice(1).every(r => r.session === 'demo-session' && r.authorization === remote.headers.Authorization)).toBe(true)
})

it('speaks newline JSON-RPC to a real stdio child and times out unanswered calls', async () => {
  const script = `let initialized = false
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, params } = JSON.parse(line)
      if (method === 'initialize' && params.protocolVersion !== '2025-03-26') process.exit(1)
      if (method === 'notifications/initialized') { initialized = true; return }
      if (params.arguments?.hang) return
      const result = method === 'tools/list' && initialized ? { tools: [{ name: 'echo' }] } : { text: process.env.DEMO }
      console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
    })`
  const record = storeFixture().store.upsert({ id: 'local', transport: 'stdio', command: process.execPath, args: ['-e', script], env: { DEMO: 'stdio' } })
  const pool = new McpHubClientPool()
  cleanup.push(() => pool.closeAll())
  expect(await pool.callTool(record, 'echo', {})).toEqual({ text: 'stdio' })
  await expect(pool.callTool(record, 'echo', { hang: true }, 40)).rejects.toThrow(/timed out/)
})

function serviceFixture() {
  const close = vi.fn()
  let active = 0
  let peak = 0
  const pool = new McpHubClientPool({ createClient: record => ({
    async request(method, params) {
      if (record.id === 'offline') throw new Error('Offline: Bearer hidden')
      if (method === 'tools/list') return { tools: [echo] }
      if (method === 'tools/call') {
        peak = Math.max(peak, ++active)
        await new Promise(resolve => setTimeout(resolve, 5))
        active--
        return params.arguments && Object.keys(params.arguments).length ? { content: [{ text: '😀'.repeat(20000) }] } : response
      }
      return {}
    }, notify() {}, close,
  }) })
  const { store } = storeFixture()
  const service = new McpHubService(store, pool)
  cleanup.push(() => service.close())
  return { service, store, close, peak: () => peak }
}

it('discovers idle servers even when another saved server fails to initialize', async () => {
  const { service, store } = serviceFixture()
  store.upsert({ ...remote, id: 'offline' })
  store.upsert(remote)
  expect(await service.searchTools()).toMatchObject([target])
  expect(service.listServers()).toMatchObject([{ status: 'error' }, { status: 'connected' }])
})

it('tests on add, isolates failures, calls concurrently, and disconnects on disable', async () => {
  const { service, close, peak } = serviceFixture()
  const changed = vi.fn()
  service.onChanged(changed)
  expect(await service.manage({ action: 'add', id: 'demo', url: remote.url })).toMatchObject({ ok: true, toolCount: 1, server: { transport: 'http' } })
  expect(await service.manage({ action: 'add', id: 'offline', command: 'node', env: { TOKEN: 'hidden' } })).toMatchObject({ ok: false, error: 'Offline: Bearer [redacted]' })
  expect(service.listServers()).toHaveLength(2)
  expect(JSON.stringify(service.listServers())).not.toContain('hidden')
  expect(await service.searchTools({ query: 'repeat' })).toMatchObject([{ ...target, inputSummary: 'message' }])
  const missing = { ...target, tool: 'other' }
  expect(await service.describeTools([target, missing])).toMatchObject({ tools: [{ ...target, inputSchema: echo.inputSchema }], missing: [missing] })
  const results = await service.callTools([target, { ...target, arguments: { large: true } }])
  expect(peak()).toBe(2)
  expect(results[0]).toMatchObject({ ok: true, text: 'hello\nworld' })
  expect(Buffer.byteLength(results[1].text)).toBeLessThanOrEqual(65536)
  close.mockClear()
  await service.manage({ action: 'disable', id: 'demo' })
  expect(close).toHaveBeenCalledOnce()
  expect(await service.searchTools({ server: 'demo' })).toEqual([])
  expect(changed).toHaveBeenCalled()
})

const names = ['apex_mcp_search', 'apex_mcp_describe', 'apex_mcp_call', 'apex_mcp_list_servers', 'apex_mcp_manage']
it('exposes five progressive tools through native loopback, never downstream registrations', async () => {
  const { service } = serviceFixture()
  const bridge = new ApexNativeMcpBridge({ mcpHub: service })
  await bridge.start()
  cleanup.push(() => bridge.close())
  const tenant = bridge.registerTenant({ cwd: process.cwd(), engine: 'codex-app-server' })
  const pool = new McpHubClientPool()
  cleanup.push(() => pool.closeAll())
  const record = storeFixture().store.upsert({ ...remote, url: tenant.url, headers: { Authorization: `Bearer ${tenant.token}` } })
  expect((await pool.listTools(record)).map(tool => tool.name)).toEqual(names)
  async function call(method: string, args: Record<string, unknown>) {
    const result = await pool.callTool(record, `apex_mcp_${method}`, args) as typeof response
    return JSON.parse(result.content[0].text)
  }
  expect(await call('manage', { action: 'add', id: 'demo', url: remote.url })).toMatchObject({ toolCount: 1 })
  expect(await call('list_servers', {})).toMatchObject([{ id: 'demo' }])
  expect(await call('search', { query: 'echo' })).toMatchObject([target])
  expect(await call('describe', { items: [target] })).toMatchObject({ tools: [{ inputSchema: echo.inputSchema }] })
  expect(await call('call', { calls: [target] })).toMatchObject([{ text: 'hello\nworld' }])
  await expect(call('search', { unexpected: true })).rejects.toThrow(/invalid arguments/)
})

it('gates Pi registration on broker credentials and calls the authenticated bridge', async () => {
  const { service } = serviceFixture()
  const bridge = new McpHubAgentBridge(service)
  await bridge.start()
  cleanup.push(() => bridge.stop())
  const tools: Parameters<Parameters<typeof registerHub>[0]['registerTool']>[0][] = []
  const api = { registerTool: (tool: typeof tools[number]) => tools.push(tool) }
  vi.stubEnv('APEX_MCP_HUB_TOKEN', undefined)
  await registerHub(api)
  expect(tools).toHaveLength(0)
  for (const [key, value] of Object.entries(bridge.environmentFor({ cwd: process.cwd() }))) vi.stubEnv(key, value)
  await registerHub(api)
  expect(tools.map(tool => tool.name)).toEqual(names)
  expect((await tools[3].execute('list', {})).content[0]).toEqual({ type: 'text', text: '[]' })
})

it('isolates project-only MCP servers from other projects, lets project override global, and matches subdirectories', async () => {
  const { service, store } = serviceFixture()
  const projectA = join(tmpdir(), 'apex-mcp-proj-a')
  const projectB = join(tmpdir(), 'apex-mcp-proj-b')
  store.upsert({ id: 'exa', scope: 'global', transport: 'http', url: 'https://mcp.exa.ai/mcp' })
  store.upsert({ id: 'db', scope: 'project', projectPath: projectA, transport: 'http', url: 'https://db-a.example.org/mcp' })
  store.upsert({ id: 'exa', scope: 'project', projectPath: projectA, transport: 'http', url: 'https://exa-override.example.org/mcp' })

  expect(service.listServers(projectA).map(s => `${s.scope}:${s.id}`)).toEqual(['global:exa', 'project:db', 'project:exa'])
  expect(service.listServers(projectB).map(s => `${s.scope}:${s.id}`)).toEqual(['global:exa'])

  const toolsInA = await service.searchTools({ projectPath: join(projectA, 'packages', 'sub') })
  expect(toolsInA.map(t => t.server).sort()).toEqual(['db', 'exa'])
  const toolsInB = await service.searchTools({ projectPath: projectB })
  expect(toolsInB.map(t => t.server)).toEqual(['exa'])

  // Chat-driven project-scoped add via manage(..., cwd)
  const managed = await service.manage({ action: 'add', id: 'linear', scope: 'project', url: 'https://mcp.linear.app/mcp' }, projectB)
  expect(managed).toMatchObject({ ok: true, server: { id: 'linear', scope: 'project' } })
  expect(service.listServers(projectB).map(s => s.id)).toContain('linear')
  expect(service.listServers(projectA).map(s => s.id)).not.toContain('linear')
})

it('preserves image content blocks from MCP servers through Native loopback and Pi extension, and syncs computer-use', async () => {
  const imgData = Buffer.from('fake-png').toString('base64')
  const pool = new McpHubClientPool({
    createClient: () => ({
      async request(method) {
        if (method === 'tools/list') return { tools: [{ name: 'get_window_state', description: 'Capture window', inputSchema: { type: 'object' } }] }
        if (method === 'tools/call') {
          return {
            content: [
              { type: 'text', text: 'Window snapshot ready' },
              { type: 'image', data: imgData, mimeType: 'image/png' },
            ],
          }
        }
        return {}
      },
      notify() {},
      close() {},
    }),
  })
  const { store } = storeFixture()
  const service = new McpHubService(store, pool)
  cleanup.push(() => service.close())

  const synced = await service.syncComputerUseServer('/usr/local/bin/cua-driver', true)
  expect(synced).toMatchObject({ id: 'computer-use', scope: 'global', command: '/usr/local/bin/cua-driver', args: ['mcp'], enabled: true })

  const bridge = new ApexNativeMcpBridge({ mcpHub: service })
  await bridge.start()
  cleanup.push(() => bridge.close())
  const tenant = bridge.registerTenant({ cwd: process.cwd(), engine: 'antigravity-acp' })
  const clientPool = new McpHubClientPool()
  cleanup.push(() => clientPool.closeAll())
  const bridgeRecord = storeFixture().store.upsert({ id: 'bridge', transport: 'http', url: tenant.url, headers: { Authorization: `Bearer ${tenant.token}` } })
  const nativeCall = await clientPool.callTool(bridgeRecord, 'apex_mcp_call', {
    calls: [{ server: 'computer-use', tool: 'get_window_state' }],
  }) as { content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> }
  expect(nativeCall.content).toHaveLength(2)
  expect(nativeCall.content[0]).toMatchObject({ type: 'text' })
  expect(nativeCall.content[0].text).not.toContain(imgData)
  expect(nativeCall.content[1]).toEqual({ type: 'image', data: imgData, mimeType: 'image/png' })

  const disabled = await service.syncComputerUseServer('/usr/local/bin/cua-driver', false)
  expect(disabled).toMatchObject({ id: 'computer-use', enabled: false, status: 'disabled' })
})

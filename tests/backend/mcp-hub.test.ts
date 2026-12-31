import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import registerHub from '../../apps/desktop/assets/extensions/apex-mcp-hub'
import { McpHubAgentBridge } from '../../apps/desktop/electron/main/mcp-hub/agent-bridge'
import { McpHubClientPool } from '../../apps/desktop/electron/main/mcp-hub/client-pool'
import { formatMcpHubServerGuidance, McpHubService } from '../../apps/desktop/electron/main/mcp-hub/service'
import { McpHubStore, summarizeMcpHubServer } from '../../apps/desktop/electron/main/mcp-hub/store'
import { ApexNativeMcpBridge } from '../../apps/desktop/electron/main/native-harnesses/mcp-bridge'

it('shows the exact search, describe and call parameter shapes for configured servers', () => {
  expect(formatMcpHubServerGuidance([])).toBe('')
  expect(formatMcpHubServerGuidance([{ id: 'demo' }])).toContain(
    'apex_mcp_search({"query":...,"server":...}) → apex_mcp_describe({"items":[{"server":...,"tool":...}]}) → apex_mcp_call({"calls":[{"server":...,"tool":...,"arguments":{...}}]})',
  )
})

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const close of cleanup.splice(0).reverse()) await close()
})
const remote = { id: 'demo', transport: 'http', url: 'https://example.org/mcp', headers: { Authorization: 'Bearer hidden' } }
const target = { server: 'demo', tool: 'echo' }
const echo = { name: 'echo', description: 'Repeat a message', inputSchema: { type: 'object', required: ['message'] } }
const response = {
  content: [
    { type: 'text', text: 'hello' },
    { type: 'text', text: 'world' },
  ],
}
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
  const summaries = reopened.list().map((record) => summarizeMcpHubServer(record))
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

it('binds omitted credentials to the same HTTP origin and path or stdio command', () => {
  const { store } = storeFixture()
  const http = { id: remote.id, transport: remote.transport }
  for (const url of ['https://elsewhere.example/mcp', 'https://example.org/other', 'http://example.org/mcp']) {
    store.upsert(remote)
    expect(store.upsert({ ...http, url: 'https://EXAMPLE.org:443/./mcp?v=2' })).toMatchObject({ headers: remote.headers })
    expect(store.upsert({ ...http, url })).toHaveProperty('headers', undefined)
  }
  const local = { id: 'cli', transport: 'stdio', command: 'first' }
  store.upsert({ ...local, env: { TEST: 'hidden' } })
  expect(store.upsert(local)).toMatchObject({ env: { TEST: 'hidden' } })
  expect(store.upsert({ ...local, command: 'second' })).toHaveProperty('env', undefined)
  expect(() => store.upsert({ ...http, url: 'https://user:pass@example.org/mcp' })).toThrow(/Invalid/)
})

it('masks query and command secrets in summaries and runtime errors without changing stored values', () => {
  const { store } = storeFixture()
  const http = store.upsert({ ...remote, url: `${remote.url}?token=private1&API_KEY=private2&token=private3&v=2` })
  const args = ['--token', 'private4', '--key=private5', '--secret', 'private6', '--password=private7', '--verbose']
  const local = store.upsert({ id: 'cli', transport: 'stdio', command: 'node', args })
  const summaries = [http, local].map((record) => summarizeMcpHubServer(record, { status: 'error', toolCount: 0, lastError: record.transport === 'http' ? record.url : args.join(' ') }))
  expect(JSON.stringify(summaries)).not.toContain('private')
  expect(summaries[0].url).toContain('v=2')
  expect(summaries[1].args).toEqual(['--token', '***', '--key=***', '--secret', '***', '--password=***', '--verbose'])
  expect(store.get('cli')).toMatchObject({ args })
})

it('rejects invalid inputs without overwriting the saved configuration', () => {
  const { store, path } = storeFixture()
  store.upsert(remote)
  const local = { transport: 'stdio', id: 'cli', command: 'node' }
  for (const bad of [
    ...['__proto__', 'constructor', 'prototype', 'bad id', '.x', 'a'.repeat(65)].map((id) => ({ ...remote, id })),
    { ...remote, url: 'file:///tmp' },
    { ...remote, headers: { key: 42 } },
    { ...local, command: ' ' },
    { ...local, command: 'a\0b' },
    { ...local, args: Array(65).fill('x') },
    { ...local, env: { x: true } },
  ])
    expect(() => store.upsert(bad)).toThrow()
  expect(new McpHubStore(path).list()).toMatchObject([remote])
})

it('connects curated servers with fixed destinations, protected credentials and explicit GitHub write approval', async () => {
  const { store, path } = storeFixture()
  const key = randomBytes(32)
  const auth = {
    encrypt(value: string) {
      const iv = randomBytes(16)
      const cipher = createCipheriv('aes-256-ctr', key, iv)
      return Buffer.concat([iv, cipher.update(value), cipher.final()])
    },
    decrypt(value: Buffer) {
      const decipher = createDecipheriv('aes-256-ctr', key, value.subarray(0, 16))
      return Buffer.concat([decipher.update(value.subarray(16)), decipher.final()]).toString()
    },
    githubSignIn: vi.fn(async () => 'oauth-secret'),
    confirmGithubWrite: vi.fn(async () => false),
  }
  const service = new McpHubService(store, new McpHubClientPool({ auth }))
  const requests: Array<[string, string | null]> = []
  const write = { ...echo, name: 'publish', annotations: { readOnlyHint: false } }
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    const headers = new Headers(options.headers)
    const credential = headers.get('x-api-key') ?? headers.get('authorization')
    requests.push([url, credential])
    if (credential === 'bad-secret') return new Response(null, { status: 401, statusText: 'bad-secret' })
    const { method, id } = JSON.parse(String(options.body))
    if (!id) return new Response(null, { status: 202 })
    const result = method === 'initialize' ? {} : method === 'tools/list' ? { tools: [echo, write] } : response
    return Response.json({ jsonrpc: '2.0', id, result })
  })
  cleanup.push(() => {
    vi.unstubAllGlobals()
  })
  cleanup.push(() => service.close())
  await expect(service.connectIntegration({ id: 'exa', apiKey: 'secret', url: remote.url })).rejects.toThrow(/Invalid/)
  await expect(service.connectIntegration({ id: 'exa', apiKey: '' })).rejects.toThrow(/Invalid/)
  expect(requests).toHaveLength(0)
  const connected = await service.connectIntegration({ id: 'exa', apiKey: 'exa-secret' })
  expect(connected.server).toMatchObject({ integration: 'exa', status: 'connected' })
  expect(requests.at(-1)).toEqual(['https://mcp.exa.ai/mcp', 'exa-secret'])
  await expect(service.connectIntegration({ id: 'exa', apiKey: 'bad-secret' })).rejects.toThrow(/^MCP HTTP 401$/)
  await expect(service.upsertServer({ ...remote, id: 'exa' })).rejects.toThrow(/settings/)
  await expect(service.manage({ action: 'remove', id: 'exa' })).rejects.toThrow(/settings/)
  await service.setEnabled('exa', false)
  await service.setEnabled('exa', true)
  const reopened = new McpHubService(new McpHubStore(path), new McpHubClientPool({ auth }))
  cleanup.push(() => reopened.close())
  expect((await reopened.testServer('exa')).ok).toBe(true)
  expect(requests.at(-1)?.[1]).toBe('exa-secret')
  const persisted = readFileSync(path, 'utf8')
  writeFileSync(path, persisted.replace('https://mcp.exa.ai/mcp', remote.url))
  const modified = new McpHubService(new McpHubStore(path), new McpHubClientPool({ auth }))
  cleanup.push(() => modified.close())
  const count = requests.length
  expect((await modified.testServer('exa')).ok).toBe(false)
  expect(requests).toHaveLength(count)
  writeFileSync(path, persisted)
  await service.connectIntegration({ id: 'context7' })
  expect(requests.at(-1)).toEqual(['https://mcp.context7.com/mcp', null])
  await service.connectIntegration({ id: 'context7', apiKey: 'ctx-secret' })
  expect(requests.at(-1)?.[1]).toBe('Bearer ctx-secret')
  const github = await service.connectIntegration({ id: 'github' })
  expect(auth.githubSignIn).toHaveBeenCalledWith(false)
  expect(requests.at(-1)).toEqual(['https://api.githubcopilot.com/mcp/readonly', 'Bearer oauth-secret'])
  expect(github.tools.map(({ tool }) => tool)).toEqual(['echo'])
  const calls = [{ server: 'github', tool: 'publish' }]
  expect(await service.callTools(calls)).toMatchObject([{ ok: false }])
  expect(auth.confirmGithubWrite).not.toHaveBeenCalled()
  await service.connectIntegration({ id: 'github', token: 'pat-secret', allowWrites: true })
  expect(requests.at(-1)).toEqual(['https://api.githubcopilot.com/mcp/', 'Bearer pat-secret'])
  expect(await service.callTools(calls)).toMatchObject([{ ok: false }])
  auth.confirmGithubWrite.mockResolvedValueOnce(true)
  expect(await service.callTools(calls)).toMatchObject([{ ok: true }])
  expect(auth.confirmGithubWrite).toHaveBeenCalledTimes(2)
  expect(JSON.stringify([connected, service.listServers(), readFileSync(path, 'utf8')])).not.toContain('-secret')
  await service.removeServer('github')
  expect(new McpHubStore(path).get('github')).toBeUndefined()
  store.upsert({ ...remote, id: 'github' })
  await expect(service.connectIntegration({ id: 'github' })).rejects.toThrow(/custom server/)
  expect(auth.githubSignIn).toHaveBeenCalledTimes(1)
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
  cleanup.push(() => {
    server.close()
    server.closeAllConnections()
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing address')
  const record = storeFixture().store.upsert({ ...remote, url: `http://127.0.0.1:${address.port}/mcp` })
  const pool = new McpHubClientPool()
  cleanup.push(() => pool.closeAll())
  expect(await pool.listTools(record)).toEqual([echo])
  expect(await pool.callTool(record, 'echo', {})).toEqual(response)
  expect(requests.map((r) => r.method)).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/call'])
  expect(requests.slice(1).every((r) => r.session === 'demo-session' && r.authorization === remote.headers.Authorization)).toBe(true)
})

it('reinitializes a lost HTTP session on the next call and forwards cancellation to fetch', async () => {
  const { store } = storeFixture()
  const record = store.upsert(remote)
  const pool = new McpHubClientPool()
  const service = new McpHubService(store, pool)
  const controller = new AbortController()
  let sessions = 0
  let calls = 0
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, init) => {
    const { id, method } = JSON.parse(String(init?.body))
    if (method === 'initialize') sessions++
    if (method === 'tools/call') {
      calls++
      if (calls === 1) return new Response(null, { status: 404 })
      if (calls === 3) {
        controller.abort()
        expect(init?.signal?.aborted).toBe(true)
        init?.signal?.throwIfAborted()
      }
    }
    const result = method === 'tools/list' ? { tools: [echo] } : method === 'tools/call' ? response : {}
    return Response.json({ jsonrpc: '2.0', id, result })
  })
  try {
    await expect(pool.callTool(record, 'echo', {})).rejects.toThrow(/404/)
    expect(calls).toBe(1)
    expect(await pool.callTool(record, 'echo', {})).toEqual(response)
    expect(sessions).toBe(2)
    await expect(service.executeHubTool('apex_mcp_call', { calls: [target] }, { signal: controller.signal })).rejects.toThrow(/abort/i)
    expect(fetchMock.mock.calls.at(-1)?.[1]?.signal?.aborted).toBe(true)
  } finally {
    fetchMock.mockRestore()
    await service.close()
  }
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

it('evicts a stdio child on exit and reconnects without replaying the interrupted call', async () => {
  const { store, dir } = storeFixture()
  const marker = join(dir, 'called')
  const script = `
    const fs = require('node:fs')
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method } = JSON.parse(line)
      if (!id) return
      if (method === 'tools/call') {
        fs.appendFileSync(process.argv[1], 'x')
        if (fs.statSync(process.argv[1]).size === 1) process.exit(1)
        setTimeout(() => process.exit(0), 50)
      }
      const result = method === 'tools/list' ? { tools: [{ name: 'echo' }] } : { text: 'ok' }
      console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
    })`
  const record = store.upsert({ id: 'cli', transport: 'stdio', command: process.execPath, args: ['-e', script, marker] })
  const pool = new McpHubClientPool()
  cleanup.push(() => pool.closeAll())
  await expect(pool.callTool(record, 'echo', {})).rejects.toThrow(/exited/)
  expect(pool.getState(record)).toMatchObject({ status: 'error', toolCount: 0 })
  expect(await pool.listTools(record)).toEqual([{ name: 'echo' }])
  expect(await pool.callTool(record, 'echo', {})).toEqual({ text: 'ok' })
  await vi.waitFor(() => expect(pool.getState(record)).toMatchObject({ status: 'error', toolCount: 0 }))
  expect(await pool.listTools(record)).toEqual([{ name: 'echo' }])
  expect(readFileSync(marker, 'utf8')).toBe('xx')
})

it('retries failed discovery after cooldown and rejects malformed MCP responses', async () => {
  const record = storeFixture().store.upsert(remote)
  let attempts = 0
  const pool = new McpHubClientPool({
    createClient: () => ({
      async request(method) {
        if (method === 'initialize') return ++attempts === 1 ? { protocolVersion: 42 } : {}
        if (method === 'tools/list') return attempts === 2 ? { tools: [{ name: 123 }] } : { tools: [echo] }
        return { content: [{ type: 'image', data: false }] }
      },
      notify() {},
      close() {},
    }),
  })
  cleanup.push(() => pool.closeAll())
  const time = vi.spyOn(Date, 'now')
  try {
    const now = Date.now()
    time.mockReturnValue(now)
    await expect(pool.listTools(record)).rejects.toThrow(/initialize/)
    await expect(pool.listTools(record)).rejects.toThrow(/initialize/)
    expect(attempts).toBe(1)
    time.mockReturnValue(now + 5001)
    await expect(pool.listTools(record)).rejects.toThrow(/tools\/list/)
    time.mockReturnValue(now + 10002)
    await expect(pool.callTool(record, 'echo', {})).rejects.toThrow(/tools\/call/)
    expect(attempts).toBe(3)
  } finally {
    time.mockRestore()
  }
})

function serviceFixture() {
  const close = vi.fn()
  let active = 0
  let peak = 0
  const pool = new McpHubClientPool({
    createClient: (record) => ({
      async request(method, params) {
        if (record.id === 'offline') throw new Error('Offline: Bearer hidden')
        if (method === 'tools/list') return { tools: [echo] }
        if (method === 'tools/call') {
          peak = Math.max(peak, ++active)
          await new Promise((resolve) => setTimeout(resolve, 5))
          active--
          return params.arguments && Object.keys(params.arguments).length ? { content: [{ text: '😀'.repeat(20000) }] } : response
        }
        return {}
      },
      notify() {},
      close,
    }),
  })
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
  expect((await pool.listTools(record)).map((tool) => tool.name)).toEqual(names)
  async function call(method: string, args: Record<string, unknown>) {
    const result = (await pool.callTool(record, `apex_mcp_${method}`, args)) as typeof response
    return JSON.parse(result.content[0].text)
  }
  expect(await call('manage', { action: 'add', id: 'demo', url: remote.url })).toMatchObject({ toolCount: 1 })
  expect(await call('list_servers', {})).toMatchObject([{ id: 'demo' }])
  expect(await call('search', { query: 'echo' })).toMatchObject([target])
  expect(await call('describe', { items: [target] })).toMatchObject({ tools: [{ inputSchema: echo.inputSchema }] })
  expect(await call('call', { calls: [target] })).toMatchObject([{ text: 'hello\nworld' }])
  await expect(call('search', { unexpected: true })).rejects.toThrow(/invalid arguments/i)
})

it('gates Pi registration on broker credentials and calls the authenticated bridge', async () => {
  const { service } = serviceFixture()
  const bridge = new McpHubAgentBridge(service)
  await bridge.start()
  cleanup.push(() => bridge.stop())
  const tools: Parameters<Parameters<typeof registerHub>[0]['registerTool']>[0][] = []
  const api = { registerTool: (tool: (typeof tools)[number]) => tools.push(tool) }
  vi.stubEnv('APEX_MCP_HUB_TOKEN', undefined)
  await registerHub(api)
  expect(tools).toHaveLength(0)
  for (const [key, value] of Object.entries(bridge.environmentFor({ cwd: process.cwd() }))) vi.stubEnv(key, value)
  await registerHub(api)
  expect(tools.map((tool) => tool.name)).toEqual(names)
  expect((await tools[3].execute('list', {})).content[0]).toEqual({ type: 'text', text: '[]' })
  const mock = vi.spyOn(globalThis, 'fetch')
  try {
    const item = { ...target, ok: true, text: 'snapshot', images: [{ data: 'YQ==', mimeType: 'image/png' }] }
    mock.mockResolvedValueOnce(Response.json({ ok: true, result: [item] }))
    const result = await tools[2].execute('call', { calls: [target] })
    expect(result.content[1]).toEqual({ type: 'image', ...item.images[0] })
    mock.mockResolvedValueOnce(Response.json({ ok: true, result: [{ ...item, images: [{ data: 42 }] }] }))
    await expect(tools[2].execute('call', { calls: [target] })).rejects.toThrow(/Invalid MCP Hub call response/)
  } finally {
    mock.mockRestore()
  }
})

it('uses the authenticated project even with a forged __cwd and limits agent lists to effective servers', async () => {
  const { service, store } = serviceFixture()
  const { dir } = storeFixture()
  const cwd = join(dir, 'project')
  const other = join(dir, 'other')
  const alias = join(dir, 'alias')
  mkdirSync(cwd)
  symlinkSync(cwd, alias, 'junction')
  store.upsert(remote)
  store.upsert({ ...remote, scope: 'project', projectPath: cwd })
  store.upsert({ ...remote, id: 'other', scope: 'project', projectPath: other })
  const bridge = new McpHubAgentBridge(service)
  await bridge.start()
  cleanup.push(() => bridge.stop())
  const env = bridge.environmentFor({ cwd: alias })
  async function send(method: string, params = {}) {
    const res = await fetch(String(env.APEX_MCP_HUB_URL), {
      method: 'POST',
      headers: { authorization: `Bearer ${env.APEX_MCP_HUB_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ method, params: { ...params, __cwd: other } }),
    })
    return res.json()
  }
  expect(await send('list_servers')).toMatchObject({ ok: true, result: [{ id: 'demo', scope: 'project' }] })
  expect(await send('search')).toMatchObject({ ok: true, result: [target] })
  expect(await send('manage', { action: 'remove', id: 'other', projectPath: other })).toMatchObject({ ok: false, error: expect.stringMatching(/scope/) })
  expect(await service.executeHubTool('apex_mcp_list', {})).toMatchObject([{ id: 'demo', scope: 'global' }])
  expect(await service.executeHubTool('apex_mcp_manage', { action: 'add', id: 'local', scope: 'project', command: 'demo' }, { callerCwd: alias })).toMatchObject({ ok: true })
  expect(store.get('local', { scope: 'project', projectPath: cwd })).toBeDefined()
})

it('blocks restricted, cross-project, unconfirmed and cancelled mutations before persistence or spawn', async () => {
  const { store, dir } = storeFixture()
  const createClient = vi.fn(() => {
    throw new Error('Unexpected spawn')
  })
  const service = new McpHubService(store, new McpHubClientPool({ createClient }))
  const callerCwd = join(dir, 'project')
  const action = { action: 'add', scope: 'project', id: 'demo', command: 'demo' }
  const manage = 'apex_mcp_manage'
  await expect(service.executeHubTool(manage, action, { callerCwd, allowManage: false })).rejects.toThrow(/permission/i)
  await expect(service.executeHubTool(manage, { ...action, projectPath: dir }, { callerCwd })).rejects.toThrow(/scope/i)
  await expect(service.executeHubTool(manage, action, { callerCwd, confirmManage: async () => false })).rejects.toThrow(/confirm/i)
  const controller = new AbortController()
  await expect(
    service.executeHubTool(manage, action, {
      callerCwd,
      signal: controller.signal,
      confirmManage: async () => {
        controller.abort()
        return true
      },
    }),
  ).rejects.toThrow(/abort/i)
  expect(store.list()).toEqual([])
  store.upsert({ ...remote, enabled: false })
  await expect(service.executeHubTool(manage, { action: 'enable', id: remote.id }, { callerCwd, confirmManage: async () => false })).rejects.toThrow(/confirm/i)
  expect(store.get(remote.id)?.enabled).toBe(false)
  expect(createClient).not.toHaveBeenCalled()
})

it('isolates project-only MCP servers from other projects, lets project override global, and matches subdirectories', async () => {
  const { service, store } = serviceFixture()
  const projectA = join(tmpdir(), 'apex-mcp-proj-a')
  const projectB = join(tmpdir(), 'apex-mcp-proj-b')
  store.upsert({ id: 'exa', scope: 'global', transport: 'http', url: 'https://mcp.exa.ai/mcp' })
  store.upsert({ id: 'db', scope: 'project', projectPath: projectA, transport: 'http', url: 'https://db-a.example.org/mcp' })
  store.upsert({ id: 'exa', scope: 'project', projectPath: projectA, transport: 'http', url: 'https://exa-override.example.org/mcp' })

  expect(service.listServers(projectA).map((s) => `${s.scope}:${s.id}`)).toEqual(['global:exa', 'project:db', 'project:exa'])
  expect(service.listServers(projectB).map((s) => `${s.scope}:${s.id}`)).toEqual(['global:exa'])

  const toolsInA = await service.searchTools({ projectPath: join(projectA, 'packages', 'sub') })
  expect(toolsInA.map((t) => t.server).sort()).toEqual(['db', 'exa'])
  const toolsInB = await service.searchTools({ projectPath: projectB })
  expect(toolsInB.map((t) => t.server)).toEqual(['exa'])

  // Chat-driven project-scoped add via manage(..., cwd)
  const managed = await service.manage({ action: 'add', id: 'linear', scope: 'project', url: 'https://mcp.linear.app/mcp' }, projectB)
  expect(managed).toMatchObject({ ok: true, server: { id: 'linear', scope: 'project' } })
  expect(service.listServers(projectB).map((s) => s.id)).toContain('linear')
  expect(service.listServers(projectA).map((s) => s.id)).not.toContain('linear')
})

it('keeps legacy custom computer-use records manageable without exposing or overwriting them', async () => {
  const { path } = storeFixture()
  const custom = { ...remote, id: 'computer-use', scope: 'global', enabled: true, updatedAt: new Date().toISOString() }
  writeFileSync(path, JSON.stringify([custom]))
  const service = new McpHubService(new McpHubStore(path))
  expect(await service.syncComputerUseServer(true, 'cua-driver')).toBeNull()
  expect(await service.executeHubTool('apex_mcp_list', {})).toEqual([])
  expect(service.listServers()[0]).toMatchObject({ url: remote.url, enabled: true })
  expect(await service.setEnabled(custom.id, false)).toMatchObject({ enabled: false })
  expect(await service.removeServer(custom.id)).toBe(true)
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
  const nativeCall = (await clientPool.callTool(bridgeRecord, 'apex_mcp_call', {
    calls: [{ server: 'computer-use', tool: 'get_window_state' }],
  })) as { content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> }
  expect(nativeCall.content).toHaveLength(2)
  expect(nativeCall.content[0]).toMatchObject({ type: 'text' })
  expect(nativeCall.content[0].text).not.toContain(imgData)
  expect(nativeCall.content[1]).toEqual({ type: 'image', data: imgData, mimeType: 'image/png' })

  const disabled = await service.syncComputerUseServer('/usr/local/bin/cua-driver', false)
  expect(disabled).toMatchObject({ id: 'computer-use', enabled: false, status: 'disabled' })
  expect(await service.syncComputerUseServer(true, '/usr/local/bin/cua-driver')).toMatchObject({ ok: true, server: { enabled: true } })
  await service.removeServer('computer-use')
  expect(await service.syncComputerUseServer(true, '/usr/local/bin/cua-driver')).toMatchObject({ ok: true, server: { id: 'computer-use', enabled: true } })
})

it('lists enabled prompt servers respecting Codex computer-use routing and injects live servers in Pi before_agent_start', async () => {
  const { service, store } = serviceFixture()
  store.upsert({ id: 'context7', transport: 'http', url: 'https://mcp.context7.com/mcp', description: 'Library docs', enabled: true })
  store.upsert({ id: 'disabled-srv', transport: 'http', url: remote.url, description: 'Off', enabled: false })
  store.registerComputerUse('/usr/local/bin/cua-driver')

  expect(service.listPromptServers(process.cwd(), 'unknown').map((s) => s.id)).toEqual(['context7'])
  expect(service.listPromptServers(process.cwd(), undefined).map((s) => s.id)).toEqual(['context7', 'computer-use'])

  const bridge = new McpHubAgentBridge(service)
  await bridge.start()
  cleanup.push(() => bridge.stop())
  for (const [key, value] of Object.entries(bridge.environmentFor({ cwd: process.cwd() }))) vi.stubEnv(key, value)

  type Handler = (event: { systemPrompt?: string; systemPromptOptions?: { customPrompt?: string; appendSystemPrompt?: string } }) => Promise<void | { systemPrompt: string }> | void
  let beforeStart: Handler | undefined
  await registerHub({
    registerTool: () => undefined,
    on: (_event, handler) => {
      beforeStart = handler as Handler
    },
  })
  expect(beforeStart).toBeDefined()

  const standard = await beforeStart!({ systemPrompt: 'Base prompt' })
  expect(standard).toMatchObject({ systemPrompt: expect.stringContaining('Configured MCP Hub servers: context7') })
  expect(standard?.systemPrompt).toContain('Prefer native tools for computer use and quick web search')

  const customEvent = { systemPromptOptions: { customPrompt: 'Custom', appendSystemPrompt: '' } }
  await beforeStart!(customEvent)
  expect(customEvent.systemPromptOptions.appendSystemPrompt).toContain('Configured MCP Hub servers: context7')
})

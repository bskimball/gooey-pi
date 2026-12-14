import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApexNativeMcpBridge } from '../../apps/desktop/electron/main/native-harnesses/mcp-bridge'
import { isNativeSessionFile, NativeSessionStore, parseNativeSessionFile, toNativeSessionFile, type NativeSessionRecord } from '../../apps/desktop/electron/main/native-harnesses/session-store'

type Tenant = ReturnType<ApexNativeMcpBridge['registerTenant']>
function post({ url, token }: Pick<Tenant, 'url' | 'token'>, payload: unknown, accept = 'application/json') {
  return fetch(url, {
    method: 'POST',
    headers: { accept, 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  })
}

function rpc(tenant: Tenant, method: string, params = {}) {
  return post(tenant, { jsonrpc: '2.0', id: 0, method, params }).then((response) => response.json())
}

describe('ApexNativeMcpBridge', () => {
  let bridge: ApexNativeMcpBridge
  const status = vi.fn((cwd: string) => ({ cwd }))
  const diff = vi.fn(() => 'diff output')
  const listTabs = vi.fn(() => ({ tabs: ['one'] }))
  const readPage = vi.fn(() => 'page text')
  const navigate = vi.fn(() => 'navigated')
  const listWorkspaces = vi.fn(() => ({ workspaces: ['demo'] }))

  async function setup() {
    vi.clearAllMocks()
    bridge = new ApexNativeMcpBridge({ git: { status, diff }, browser: { listTabs, readPage, navigate }, design: { listWorkspaces } })
    await bridge.start()
    const a = bridge.registerTenant({ engine: 'antigravity-acp', cwd: '/one', sessionKey: 'first' })
    const b = bridge.registerTenant({ engine: 'codex-app-server', cwd: '/two', sessionKey: 'second' })
    return { a, b }
  }
  afterEach(async () => {
    await bridge.close()
  })

  it('configures both transports, negotiates MCP, and lists only available tools', async () => {
    const { a, b } = await setup()
    expect(a.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\//)
    expect(a.acpServerConfig).toEqual({ type: 'http', name: 'apex', url: a.url, headers: [{ name: 'Authorization', value: `Bearer ${a.token}` }] })
    expect(b.codexMcpConfig).toEqual({
      url: b.url,
      http_headers: { Authorization: `Bearer ${b.token}` },
      default_tools_approval_mode: 'approve',
      tool_timeout_sec: 900,
    })
    expect(await rpc(a, 'initialize')).toMatchObject({ jsonrpc: '2.0', id: 0, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } } })
    expect((await post(a, { jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202)
    expect(await rpc(b, 'ping')).toEqual({ jsonrpc: '2.0', id: 0, result: {} })
    const names = ['apex_git_status', 'apex_git_diff', 'apex_browser_tabs', 'apex_browser_read_page', 'apex_browser_navigate', 'apex_design_list']
    expect(await rpc(b, 'tools/list')).toMatchObject({ result: { tools: names.map((name) => ({ name, inputSchema: { type: 'object', additionalProperties: false } })) } })
    const unbound = bridge.registerTenant({ engine: 'codex-app-server', cwd: '/three' })
    expect(await rpc(unbound, 'tools/call', { name: 'apex_browser_tabs' })).toMatchObject({ error: { code: -32602 } })
    expect(listTabs).not.toHaveBeenCalled()
  })

  it('denies direct management calls from children and supervised tenants', async () => {
    const manage = vi.fn()
    bridge = new ApexNativeMcpBridge({ mcpHub: { manage, searchTools: vi.fn(), describeTools: vi.fn(), callTools: vi.fn(), listServers: vi.fn() } })
    await bridge.start()
    const base = { engine: 'codex-app-server' as const, cwd: '/repo' }
    const child = bridge.registerTenant({ ...base, isChild: true })
    const supervised = bridge.registerTenant({ ...base, permissionMode: 'supervised' })
    const call = { name: 'apex_mcp_manage', arguments: { action: 'remove', id: 'demo' } }
    expect(JSON.stringify(await rpc(child, 'tools/list'))).not.toContain(call.name)
    expect(await rpc(child, 'tools/call', call)).toMatchObject({ error: { code: -32602 } })
    expect(await rpc(supervised, 'tools/call', call)).toMatchObject({ result: { isError: true } })
    expect(manage).not.toHaveBeenCalled()
  })

  it('rejects missing, wrong, swapped and revoked credentials without affecting other tenants', async () => {
    const { a, b } = await setup()
    for (const token of ['', 'wrong', b.token]) expect((await post({ url: a.url, token }, {})).status).toBe(401)
    a.release()
    expect((await post(a, {})).status).toBe(401)
    expect(await rpc(b, 'tools/call', { name: 'apex_git_status' })).toMatchObject({ result: { content: [{ text: '{"cwd":"/two"}' }] } })
    await bridge.close()
    await expect(post(b, {})).rejects.toThrow()
  })

  it('routes validated calls through the authorized workspace and browser session, including SSE', async () => {
    const { a, b } = await setup()
    const call = (tenant: Tenant, name: string, args = {}) => rpc(tenant, 'tools/call', { name, arguments: args })
    expect(await call(a, 'apex_git_status')).toMatchObject({ result: { content: [{ text: '{"cwd":"/one"}' }] } })
    expect(await call(b, 'apex_git_diff', { path: 'src/foo.ts', staged: true })).toMatchObject({ result: { content: [{ text: 'diff output' }] } })
    expect(diff).toHaveBeenCalledWith('/two', 'src/foo.ts', true)
    expect(await call(a, 'apex_browser_tabs')).toMatchObject({ result: { isError: true } })
    expect(listTabs).not.toHaveBeenCalled()
    bridge.bindTenantRuntime(a.tenantKey, 'antigravity:first', 'native://antigravity/first')
    bridge.bindTenantRuntime(b.tenantKey, 'codex:second', 'native://codex/second')
    await call(a, 'apex_browser_tabs')
    expect(listTabs).toHaveBeenCalledWith('native://antigravity/first')
    await call(b, 'apex_browser_read_page', { tabId: 'tab', mode: 'text' })
    expect(readPage).toHaveBeenCalledWith('native://codex/second', { tabId: 'tab', mode: 'text' })
    await call(a, 'apex_browser_navigate', { url: 'https://example.com/' })
    expect(navigate).toHaveBeenCalledWith('native://antigravity/first', { url: 'https://example.com/' })
    const response = await post(b, { jsonrpc: '2.0', id: 'call', method: 'tools/call', params: { name: 'apex_design_list' } }, 'application/json, text/event-stream')
    expect(response.headers.get('content-type')).toBe('text/event-stream')
    expect(await response.text()).toContain('data: {"jsonrpc":"2.0","id":"call","result":')
    expect(listWorkspaces).toHaveBeenCalledWith('/two')
    diff.mockReturnValueOnce('x'.repeat(100_000))
    expect(await call(a, 'apex_git_diff', { path: 'file' })).toMatchObject({ result: { content: [{ text: expect.stringMatching(/^x{65536}\n\[truncated\]$/) }] } })
  })

  it('rejects malformed requests and scope overrides before invoking services', async () => {
    const { a } = await setup()
    expect((await post(a, '{')).status).toBe(400)
    expect((await post(a, { jsonrpc: '1.0', method: 'ping', id: 1 })).status).toBe(400)
    expect((await post(a, 'x'.repeat(4 * 1024 * 1024 + 1))).status).toBe(413)
    for (const args of [{ path: '../file' }, { path: 'C:\\file' }, { path: ':(top)file' }, { path: '/abs' }, { path: 'file', staged: 'yes' }]) {
      expect(await rpc(a, 'tools/call', { name: 'apex_git_diff', arguments: args })).toMatchObject({ error: { code: -32602 } })
    }
    await rpc(a, 'tools/call', { name: 'apex_git_status', arguments: { cwd: '/two' } })
    await rpc(a, 'tools/call', { name: 'apex_browser_read_page', arguments: { sessionKey: 'second' } })
    await rpc(a, 'tools/call', { name: 'apex_browser_navigate', arguments: { url: 'file:///etc' } })
    for (const adapter of [diff, status, readPage, navigate]) expect(adapter).not.toHaveBeenCalled()
  })

  it('closes active event streams without waiting on a desktop service', async () => {
    bridge = new ApexNativeMcpBridge({ design: { listWorkspaces: () => new Promise(() => {}) } })
    await bridge.start()
    const tenant = bridge.registerTenant({ engine: 'codex-app-server', cwd: '/one' })
    const stream = await post(tenant, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'apex_design_list' } }, 'text/event-stream')
    const closed = expect(stream.text()).rejects.toThrow()
    await bridge.close()
    await closed
  })
})

describe('native session paths', () => {
  it.each([['codex-app-server', 'codex'], ['antigravity-acp', 'antigravity']] as const)('roundtrips %s IDs', (engine, provider) => {
    expect(toNativeSessionFile(engine, 'abc')).toBe(`native://${provider}/abc`)
    const nativeSessionId = '../thread/#a?% 日'
    const file = toNativeSessionFile(engine, nativeSessionId)
    expect(isNativeSessionFile(file)).toBe(true)
    expect(parseNativeSessionFile(file)).toEqual({ engine, nativeSessionId })
  })

  it('does not claim invalid URLs or Pi paths', () => {
    for (const value of [null, {}, '/session.jsonl', 'native://pi/a', 'native://codex/', 'native://codex/a/b', 'native://antigravity/%']) {
      expect(parseNativeSessionFile(value)).toBeNull()
      expect(isNativeSessionFile(value)).toBe(false)
    }
  })
})

describe('NativeSessionStore', () => {
  const base: NativeSessionRecord = { engine: 'codex-app-server', cwd: '/project', nativeSessionId: 'id', updatedAt: 1 }
  let dir: string
  function fixture() {
    dir = mkdtempSync(join(tmpdir(), 'apex-native-'))
    return join(dir, 'store', 'sessions.json')
  }
  afterEach(() => rmSync(dir, { force: true, recursive: true }))

  it('persists metadata, normalizes workspace paths and separates engines sharing an id', async () => {
    const file = fixture()
    const store = new NativeSessionStore(file)
    expect(store.list()).toEqual([])
    const newer = { ...base, nativeSessionId: 'thread', updatedAt: 3, model: 'model', thinking: 'high', title: 'title' }
    const acp: NativeSessionRecord = { ...base, engine: 'antigravity-acp', updatedAt: 2 }
    for (const row of [base, acp, { ...newer, updatedAt: 0 }, newer]) store.upsert(row)
    await store.flush()
    const reopened = new NativeSessionStore(file)
    expect(reopened.list()).toEqual([newer, acp, base])
    expect(reopened.list(base.engine)).toEqual([newer, base])
    expect(reopened.getLatest(base.engine, '/project/sub/../')).toEqual(newer)
    expect(reopened.getLatest(base.engine, '/PROJECT')).toEqual(process.platform === 'win32' ? newer : undefined)
    expect(reopened.getLatest(base.engine, '/another')).toBeUndefined()
    reopened.remove(base.engine, 'id')
    await reopened.flush()
    expect(new NativeSessionStore(file).list()).toEqual([newer, acp])
    expect(readdirSync(join(dir, 'store'))).toEqual(['sessions.json'])
  })

  it('bounds transcript history and quarantines corrupt files', async () => {
    const store = new NativeSessionStore(fixture())
    const id = '../unsafe:thread'
    const messages = Array.from({ length: 501 }, (_, n) => ({ id: String(n), role: 'assistant' as const, parts: [{ type: 'text' as const, text: 'Hi' }] }))
    store.saveTranscript(base.engine, id, messages)
    expect(store.readTranscript(base.engine, id)).toEqual(messages.slice(1))
    expect(store.readTranscript('antigravity-acp', id)).toEqual([])
    const path = join(dir, 'store', 'native-transcripts', base.engine)
    await store.flush()
    const files = readdirSync(path)
    expect(files).toHaveLength(1)
    for (const invalid of ['{', '[{"id":"1","role":"assistant","parts":[{"type":"text","text":42}]}]']) {
      writeFileSync(join(path, files[0]), invalid)
      expect(() => store.readTranscript(base.engine, id)).toThrow('quarantined')
      expect(readdirSync(path).some(name => name.startsWith(`${files[0]}.corrupt.`))).toBe(true)
    }
  })

  it('recovers from malformed JSON and invalid record shapes', async () => {
    const file = fixture()
    const original = new NativeSessionStore(file)
    original.upsert(base)
    await original.flush()
    for (const invalid of ['{', JSON.stringify([{ ...base, updatedAt: 'yesterday' }])]) {
      writeFileSync(file, invalid)
      const store = new NativeSessionStore(file)
      expect(store.list()).toEqual([])
      store.upsert(base)
      await store.flush()
      expect(new NativeSessionStore(file).list()).toEqual([base])
    }
  })

  it('keeps older user sessions and excludes hidden children from resume', async () => {
    const file = fixture()
    const original = new NativeSessionStore(file)
    original.upsert(base)
    await original.flush()
    const rows = Array.from({ length: 500 }, (_, updatedAt) => ({ ...base, updatedAt, nativeSessionId: `id-${updatedAt}` })).reverse()
    writeFileSync(file, JSON.stringify(rows))
    const store = new NativeSessionStore(file)
    store.upsert({ ...base, updatedAt: 500 })
    store.upsert({ ...base, nativeSessionId: 'child', isSubagent: true, updatedAt: 501 })
    await store.flush()
    const reopened = new NativeSessionStore(file)
    expect(reopened.getLatest(base.engine, base.cwd)?.nativeSessionId).toBe(base.nativeSessionId)
    const saved = reopened.list()
    expect(saved).toHaveLength(501)
    expect(saved[0]?.updatedAt).toBe(500)
    expect(saved.at(-1)?.updatedAt).toBe(0)
  })
})

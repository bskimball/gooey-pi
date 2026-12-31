import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { canonicalSessionPath } from '../../packages/core/src/session-paths'
import { McpHubClientPool } from '../../apps/desktop/electron/main/mcp-hub/client-pool'
import { McpHubService, type NativeComputerUse } from '../../apps/desktop/electron/main/mcp-hub/service'
import { McpHubStore } from '../../apps/desktop/electron/main/mcp-hub/store'
import { ApexNativeMcpBridge } from '../../apps/desktop/electron/main/native-harnesses/mcp-bridge'
import { compactTranscriptForStorage, isNativeSessionFile, NativeSessionStore, parseNativeSessionFile, toNativeSessionFile, type NativeSessionRecord } from '../../apps/desktop/electron/main/native-harnesses/session-store'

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
      tool_timeout_sec: 3600,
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

  async function collaborationTenant() {
    const invokeDirect = vi.fn()
    bridge = new ApexNativeMcpBridge({ collaboration: { registerNativeClaim: () => 'claim', bindSession: vi.fn(), revokeToken: () => true, invokeDirect } })
    await bridge.start()
    const tenant = bridge.registerTenant({ engine: 'codex-app-server', cwd: '/one' })
    bridge.bindTenantRuntime(tenant.tenantKey, 'runtime', toNativeSessionFile('codex-app-server', 'chief'))
    return async (name: string, args: Record<string, unknown>, error: unknown) => {
      invokeDirect.mockRejectedValueOnce(error)
      return rpc(tenant, 'tools/call', { name: `gooeypi_${name}`, arguments: args })
    }
  }

  const send = { target_session_id: 'peer', message: 'Hello' }
  const update = { handoff_id: 'task', status: 'ready' }
  it('surfaces actionable collaboration, watch and handoff errors through MCP', async () => {
    const call = await collaborationTenant()
    const cases: [string, Record<string, unknown>, Error][] = [
      ['session_send', send, new Error('The Chief is coordinating a reviewed handoff. Propose each assignment with gooeypi_handoff_propose. Direct dispatch resumes when the handoff is ready or closed.')],
      ['session_send', send, new Error('The target session was not found in this working directory')],
      ['session_wait', { target_session_ids: ['peer', 'peer'] }, new TypeError('Duplicate wait targets are not allowed')],
      ['session_watch', { target_session_ids: ['peer'] }, new Error('Watch target outside Space project')],
      ['session_create', { prompt: 'Hello', cwd: '/two' }, new TypeError('cwd must belong to the source project')],
      ['handoff_propose', { assignment: 'Review' }, new Error('Link each route to the incoming handoff with parent_id.')],
      ['handoff_update', update, new Error('Wait for reviewed results or close unresolved child handoffs before completing this assignment.')],
      ['handoff_update', update, new Error('Wait for child results or close unresolved child handoffs before completing this assignment.')],
      ['handoff_update', { ...update, reply: ' ' }, new TypeError('reply is too short')],
    ]
    for (const [name, args, error] of cases) {
      expect(await call(name, args, error), error.message).toMatchObject({ result: { isError: true, content: [{ text: error.message }] } })
    }
  })

  it('keeps internal errors private even when they start with collaboration error text', async () => {
    const call = await collaborationTenant()
    const filesystem = new Error("ENOENT: no such file or directory, open 'C:\\Users\\private\\ledger.json'")
    for (const error of [
      filesystem, new Error('Cannot read properties of undefined'), new Error('Handoff not found\n    at read (/private/ledger.ts:1:2)'),
      new TypeError('cwd must be a directory: /private/project'), new TypeError('Invalid Electron state'),
      new Error('reply is too short'), 'Handoff not found',
    ]) {
      const failure = { result: { isError: true, content: [{ text: 'Apex could not complete this tool call.' }] } }
      expect(await call('session_send', send, error)).toMatchObject(failure)
      expect(await call('handoff_update', update, error)).toMatchObject(failure)
    }
  })

  it('returns known editor and browser failures only within their tool families and fills blank errors', async () => {
    const context = vi.fn()
    const evaluate = vi.fn()
    bridge = new ApexNativeMcpBridge({
      editor: { context, read: vi.fn(), diagnostics: vi.fn(), open: vi.fn() },
      browser: { listTabs, readPage, evaluate },
    })
    await bridge.start()
    const tenant = bridge.registerTenant({ engine: 'antigravity-acp', cwd: '/one', threadFile: 'native://antigravity/first' })
    expect(await rpc(tenant, 'tools/list')).toMatchObject({ result: { tools: expect.arrayContaining([
      expect.objectContaining({ name: 'apex_editor_read', description: expect.stringContaining('requires connected VS Code window; max limit 1000') }),
    ]) } })
    const editorCall = () => rpc(tenant, 'tools/call', { name: 'apex_editor_context' })
    const browserCall = () => rpc(tenant, 'tools/call', { name: 'apex_browser_evaluate', arguments: { code: '1' } })
    const failure = (text: string) => ({ result: { isError: true, content: [{ type: 'text', text }] } })
    const fallback = failure('Apex could not complete this tool call.')
    for (const message of [
      'No connected VS Code window matches this project. Open the project in VS Code with the Apex extension enabled.',
      'File is outside this VS Code workspace', 'Expected an absolute VS Code workspace path',
      'Unsupported editor bridge request', 'Unsupported editor method', 'Editor runtime is not ready',
      'Editor runtime is no longer available', 'No editor client is attached to this Desktop session',
      'Editor workspace does not match the runtime claim', 'Editor disconnected during hello',
      'Desktop request timed out; command outcome unknown. Do not retry automatically. Desktop connection lost; command outcome unknown. Do not retry automatically.',
    ]) {
      context.mockRejectedValueOnce(new Error(message))
      expect(await editorCall()).toMatchObject(failure(message))
    }
    for (const message of [
      'The page did not answer this action in time and it was cancelled.',
      'The page navigated while this action was running, so it was cancelled. Retry once the page settles, or use browser_navigate to go there first.',
      'Browser extension command timed out: cdp. command outcome unknown. Do not retry automatically.',
      'The selected element is no longer on the page', 'The selected element is outside the visible viewport',
      'The page navigated before the element could be captured', 'Screenshot decoder is unavailable',
    ]) {
      evaluate.mockRejectedValueOnce(new Error(message))
      expect(await browserCall()).toMatchObject(failure(message))
    }
    for (const message of ['File is outside this VS Code workspace: /private', 'Screenshot decoder is unavailable', 'Invalid editor token']) {
      context.mockRejectedValueOnce(new Error(message))
      expect(await editorCall()).toMatchObject(fallback)
    }
    for (const message of ['Editor runtime is not ready', 'Screenshot decoder is unavailable\n    at read (/private/file.ts:1:2)']) {
      evaluate.mockRejectedValueOnce(new Error(message))
      expect(await browserCall()).toMatchObject(fallback)
    }
    for (const text of ['', '   ']) {
      context.mockResolvedValueOnce({ isError: true, __mcpContent: [{ type: 'text', text }] })
      expect(await editorCall()).toMatchObject(fallback)
    }
  })

  it('exposes one-line design export errors and keeps internal details private', async () => {
    const call = vi.fn()
    bridge = new ApexNativeMcpBridge({ design: { listWorkspaces, call } })
    await bridge.start()
    const tenant = bridge.registerTenant({ engine: 'antigravity-acp', cwd: '/one' })
    const run = () => rpc(tenant, 'tools/call', { name: 'apex_design_export', arguments: { format: 'png' } })
    const timeout = 'Design export timed out after 15s'
    call.mockRejectedValueOnce(new Error(timeout))
    expect(await run()).toMatchObject({ result: { isError: true, content: [{ type: 'text', text: timeout }] } })
    call.mockRejectedValueOnce(new Error(timeout + '\nprivate stack'))
    expect(await run()).toMatchObject({ result: { isError: true, content: [{ text: 'Apex could not complete this tool call.' }] } })
  })

  it('always returns a readable error for empty or aborted Antigravity waits', async () => {
    const wait = vi.fn()
    bridge = new ApexNativeMcpBridge({ orchestrator: {
      wait, delegate: vi.fn(), cancel: vi.fn(), status: vi.fn(), capabilities: vi.fn(),
    } })
    await bridge.start()
    const tenant = bridge.registerTenant({ engine: 'antigravity-acp', cwd: '/one', threadFile: 'native://antigravity/first' })
    const run = () => rpc(tenant, 'tools/call', { name: 'apex_task_wait', arguments: { taskId: 'ntask_x' } })
    for (const value of [undefined, null, '  ', { __mcpContent: [] }, { isError: true, __mcpContent: [{ type: 'text', text: '' }] }]) {
      wait.mockResolvedValueOnce(value)
      expect(await run()).toMatchObject({ result: { isError: true, content: [{ type: 'text', text: expect.stringContaining('apex_task_wait') }] } })
    }
    wait.mockRejectedValueOnce(new DOMException('', 'AbortError'))
    const response = await post(tenant, {
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'apex_task_wait', arguments: { taskId: 'ntask_x' } },
    }, 'text/event-stream')
    expect(await response.text()).toContain('Wait interrupted. Retry apex_task_wait')
  })

  it('bounds invalid tool and field hints without exposing argument values', async () => {
    const evaluate = vi.fn()
    bridge = new ApexNativeMcpBridge({ browser: { listTabs, readPage, evaluate } })
    await bridge.start()
    const tenant = bridge.registerTenant({ engine: 'antigravity-acp', cwd: '/one', threadFile: 'native://antigravity/first' })
    const call = (args: unknown, name = 'apex_browser_evaluate') => rpc(tenant, 'tools/call', { name, arguments: args })
    expect(await call({}, 'x'.repeat(100))).toMatchObject({ error: { code: -32602, message: `Unknown tool: ${'x'.repeat(80)}` } })
    const secret = 'private-value'
    const invalid = await call({ expression: secret })
    expect(invalid.error.code).toBe(-32602)
    expect(invalid.error.message).toContain('Unexpected: expression')
    expect(invalid.error.message).toContain('Missing required: code')
    expect(invalid.error.message).toContain('Accepted keys: tabId, code')
    expect(invalid.error.message).not.toContain(secret)
    expect((await call({ code: 42 })).error.message).toContain('Check: code')
    for (const args of [{ code: { nested: secret } }, { ['x'.repeat(500)]: secret }, [secret], secret, null]) {
      const { error } = await call(args)
      expect(error.code).toBe(-32602)
      expect(error.message).toContain('code')
      expect(error.message.length).toBeLessThanOrEqual(260)
      expect(error.message).not.toContain(secret)
    }
    expect(evaluate).not.toHaveBeenCalled()
  })

  it('routes browser actions, translates coordinates and returns screenshot image blocks', async () => {
    const metadata = { url: 'https://example.org', title: 'Page', width: 400, height: 300 }
    const image = { data: 'YWJj', mimeType: 'image/jpeg' }
    const browser = {
      listTabs, readPage, navigate, refreshExtensionState: vi.fn(async () => {}),
      openTab: vi.fn(), closeTabScoped: vi.fn(), selectTabScoped: vi.fn(), screenshot: vi.fn(async () => ({ ...metadata, ...image })),
      click: vi.fn(), drag: vi.fn(), type: vi.fn(), pressKey: vi.fn(), scroll: vi.fn(), evaluate: vi.fn(),
    }
    bridge = new ApexNativeMcpBridge({ browser })
    await bridge.start()
    const threadFile = 'native://antigravity/first'
    const tenant = bridge.registerTenant({ engine: 'antigravity-acp', cwd: '/one', threadFile })
    const call = (name: string, args = {}) => rpc(tenant, 'tools/call', { name: `apex_browser_${name}`, arguments: args })
    const tab = { tabId: 'a' }
    const actions = [
      ['open_tab', browser.openTab, { url: metadata.url }], ['select_tab', browser.selectTabScoped, tab],
      ['navigate', navigate, { action: 'back' }], ['click', browser.click, { ref: 0, fast: true }, { ref: 0, glide: false }],
      ['drag', browser.drag, { ...tab, fromX: 0, fromY: 1, toX: 2, toY: 3 }, { ...tab, x: 0, y: 1, to_x: 2, to_y: 3 }],
      ['type', browser.type, { text: 'go', fast: true, clear: true }, { text: 'go', glide: false, clear: true }],
      ['press_key', browser.pressKey, { key: 'Control+Shift+Alt+Meta+ArrowRight' }],
      ['press_key', browser.pressKey, { key: 'a', modifiers: ['control'] }], ['scroll', browser.scroll, { direction: 'down', amount: 200 }],
      ['evaluate', browser.evaluate, { code: 'document.title' }], ['close_tab', browser.closeTabScoped, tab],
    ] as const
    for (const [name, handler, args, expected] of actions) {
      expect(await call(name, args)).toMatchObject({ result: { isError: false } })
      expect(handler).toHaveBeenCalledWith(threadFile, expected ?? args)
    }
    expect(await call('screenshot', tab)).toMatchObject({ result: { content: [
      { type: 'image', ...image }, { type: 'text', text: JSON.stringify(metadata) },
    ] } })
    expect(browser.screenshot).toHaveBeenCalledWith(threadFile, tab)
    for (const [name, args] of [
      ['type', { text: 'go', clear: 'yes' }], ['press_key', { key: 'a'.repeat(41) }],
      ['open_tab', { url: 'file:///etc' }], ['navigate', {}], ['navigate', { url: metadata.url, action: 'reload' }],
      ['click', { x: 1 }], ['drag', { x: 0 }], ['scroll', { direction: 'diagonal' }], ['evaluate', { code: '1', sessionKey: 'other' }],
    ] as const) expect(await call(name, args)).toMatchObject({ error: { code: -32602 } })
    expect(browser.refreshExtensionState).toHaveBeenCalledTimes(actions.length + 1)
    browser.click.mockRejectedValueOnce(new Error('That browser tab no longer exists'))
    expect(await call('click', { ref: 1 })).toMatchObject({ result: { isError: true, content: [{ text: 'That browser tab no longer exists' }] } })
    browser.evaluate.mockRejectedValueOnce(new Error('internal details'))
    expect(JSON.stringify(await call('evaluate', { code: '1' }))).not.toContain('internal details')
  })

  it('scopes Design, terminal and UI tools to bound sessions and hides foreground controls from children', async () => {
    const design = { listWorkspaces, call: vi.fn(async () => 'ok') }
    const desktopUi = { get: vi.fn(async () => 'layout'), set: vi.fn(async () => 'applied') }
    const terminals = { readActive: vi.fn((): string | undefined => 'output') }
    bridge = new ApexNativeMcpBridge({ design, desktopUi, terminals, threadHistory: { read: vi.fn() } })
    await bridge.start()
    const base = { engine: 'codex-app-server' as const, cwd: '/repo' }
    const parent = bridge.registerTenant(base, true)
    const threadFile = 'native://codex/first'
    const readOnly = ['apex_read_thread', 'apex_design_list', 'apex_design_status', 'apex_terminal_read', 'apex_desktop_ui_get']
    expect(await rpc(parent, 'tools/list')).toMatchObject({
      result: { tools: expect.arrayContaining(readOnly.map(name => expect.objectContaining({
        name, annotations: expect.objectContaining({ readOnlyHint: true, destructiveHint: false }),
      }))) },
    })
    bridge.bindTenantRuntime(parent.tenantKey, 'codex:first', threadFile)
    const call = (tenant: Tenant, name: string, args = {}) => rpc(tenant, 'tools/call', { name: `apex_${name}`, arguments: args })
    const layout = { inspectorTab: 'design', inspectorOpen: true, sidebarOpen: false, reason: 'Show artboards' }
    const foreground = [
      ['design_capture', { workspace: 'site' }],
      ['design_open', { workspace: 'site', files: ['site.html'], preset: 'desktop' }], ['design_clear_pins', { ids: ['pin'] }],
      ['design_close', {}], ['desktop_ui_set', layout],
    ] as const
    for (const [name, args] of foreground) {
      expect(await call(parent, name, args)).toMatchObject({ result: { isError: false } })
      if (name.startsWith('design_')) expect(design.call).toHaveBeenCalledWith({ cwd: base.cwd, sessionFile: threadFile }, { action: name.slice(7), ...args })
    }
    expect(desktopUi.set).toHaveBeenCalledWith(threadFile, layout)
    expect(await call(parent, 'terminal_read')).toMatchObject({ result: { content: [{ text: 'output' }] } })
    expect(terminals.readActive).toHaveBeenCalledWith(threadFile)
    terminals.readActive.mockReturnValueOnce(undefined)
    expect(await call(parent, 'terminal_read')).toMatchObject({ result: { isError: true, content: [{ text: 'No active terminal is open for this task.' }] } })
    for (const [name, args] of [
      ['design_export', { format: 'png', scale: 3 }], ['design_open', { files: ['../outside.html'] }], ['design_status', { action: 'close' }],
      ['desktop_ui_set', { reason: 'no layout' }], ['desktop_ui_set', { view: 'design' }], ['desktop_ui_set', { inspectorOpen: true, sessionFile: 'other' }],
    ] as const) expect(await call(parent, name, args)).toMatchObject({ error: { code: -32602 } })
    for (const flags of [{ isChild: true }, { isSubagent: true }]) {
      const sessionFile = 'native://codex/child'
      const child = bridge.registerTenant({ ...base, ...flags, threadFile: sessionFile })
      const listing = JSON.stringify(await rpc(child, 'tools/list'))
      for (const [name, args] of foreground) {
        expect(listing).not.toContain(`apex_${name}`)
        expect(await call(child, name, args)).toMatchObject({ error: { code: -32602 } })
      }
      await call(child, 'desktop_ui_get')
      expect(desktopUi.get).toHaveBeenCalledWith(sessionFile)
      for (const [action, args] of [['status', {}], ['export', { workspace: 'site', format: 'png', scale: 2 }]] as const) {
        await call(child, `design_${action}`, args)
        expect(design.call).toHaveBeenCalledWith({ cwd: base.cwd, sessionFile }, { action, ...args })
      }
    }
  })

  it('requires a bound native session for session-scoped Design and Desktop UI tools and rejects empty clear_pins ids', async () => {
    const design = { listWorkspaces: vi.fn(() => ({ workspaces: [] })), call: vi.fn(async () => ({ ok: true })) }
    const desktopUi = { get: vi.fn(async () => ({ applied: true })), set: vi.fn(async () => ({ applied: true })) }
    bridge = new ApexNativeMcpBridge({ design, desktopUi })
    await bridge.start()
    const unbound = bridge.registerTenant({ engine: 'codex-app-server', cwd: '/repo', sessionKey: 'pending' }, true)
    for (const [name, args] of [
      ['apex_design_status', {}],
      ['apex_design_open', { workspace: 'site' }],
      ['apex_design_capture', {}],
      ['apex_design_clear_pins', { ids: ['p1'] }],
      ['apex_design_close', {}],
      ['apex_desktop_ui_get', {}],
      ['apex_desktop_ui_set', { inspectorOpen: true }],
    ] as const) {
      expect(await rpc(unbound, 'tools/call', { name, arguments: args })).toMatchObject({ result: { isError: true } })
    }
    expect(design.call).not.toHaveBeenCalled()
    expect(desktopUi.get).not.toHaveBeenCalled()
    expect(desktopUi.set).not.toHaveBeenCalled()

    bridge.bindTenantRuntime(unbound.tenantKey, 'codex:bound', 'native://codex/bound')
    expect(await rpc(unbound, 'tools/call', { name: 'apex_design_clear_pins', arguments: { ids: [] } })).toMatchObject({ error: { code: -32602 } })
    expect(design.call).not.toHaveBeenCalled()
  })

  it('denies direct management calls from children and supervised tenants', async () => {
    const executeHubTool = vi.fn()
    bridge = new ApexNativeMcpBridge({ mcpHub: { executeHubTool } })
    await bridge.start()
    const base = { engine: 'codex-app-server' as const, cwd: '/repo' }
    const child = bridge.registerTenant({ ...base, isChild: true })
    const supervised = bridge.registerTenant({ ...base, permissionMode: 'supervised' })
    const call = { name: 'apex_mcp_manage', arguments: { action: 'remove', id: 'demo' } }
    expect(JSON.stringify(await rpc(child, 'tools/list'))).not.toContain(call.name)
    expect(await rpc(child, 'tools/call', call)).toMatchObject({ error: { code: -32602 } })
    expect(await rpc(supervised, 'tools/call', call)).toMatchObject({ result: { isError: true } })
    expect(executeHubTool).not.toHaveBeenCalled()
  })

  it('routes Computer Use by trusted capability before discovery, management and mixed dispatch', async ({ onTestFinished }) => {
    const cwd = mkdtempSync(join(tmpdir(), 'native-hub-'))
    onTestFinished(() => rmSync(cwd, { recursive: true, force: true }))
    const store = new McpHubStore(join(cwd, 'hub.json'))
    store.registerComputerUse('demo')
    store.upsert({ id: 'demo', transport: 'stdio', command: 'demo', enabled: true })
    const pool = new McpHubClientPool()
    const list = vi.spyOn(pool, 'listTools').mockResolvedValue([{ name: 'echo', inputSchema: { type: 'object' } }])
    const run = vi.spyOn(pool, 'callTool').mockResolvedValue({ content: [{ type: 'text', text: 'done' }] })
    const connect = vi.spyOn(pool, 'connect').mockResolvedValue([])
    let enabled = true
    const mcpHub = new McpHubService(store, pool, { computerUseEnabled: () => enabled })
    let capability: NativeComputerUse = 'unknown'
    bridge = new ApexNativeMcpBridge({ mcpHub, codexComputerUse: () => capability })
    await bridge.start()
    const codex = bridge.registerTenant({ cwd, engine: 'codex-app-server' })
    const acp = bridge.registerTenant({ cwd, engine: 'antigravity-acp' })
    const call = (tenant: Tenant, method: string, args = {}) => rpc(tenant, 'tools/call', { name: `apex_mcp_${method}`, arguments: args })
    const computer = { server: 'computer-use', tool: 'echo' }
    const demo = { server: 'demo', tool: 'echo' }
    for (const [method, args] of [['list_servers', {}], ['manage', { action: 'list' }], ['search', {}]] as const) {
      const response = await call(codex, method, args)
      expect(response.result.content[0].text).toContain('demo')
      expect(response.result.content[0].text).not.toContain(computer.server)
    }
    const description = await call(codex, 'describe', { items: [computer, demo] })
    expect(JSON.parse(description.result.content[0].text)).toMatchObject({ tools: [demo], missing: [computer] })
    expect(list.mock.calls.map(([record]) => record.id)).toEqual(['demo', 'demo'])
    for (const action of ['test', 'enable', 'remove']) expect((await call(codex, 'manage', { action, id: computer.server })).result.isError).toBe(true)
    expect(connect).not.toHaveBeenCalled()
    const args = { calls: [computer, demo] }
    expect(await call(codex, 'call', { ...args, nativeComputerUse: 'unavailable' })).toMatchObject({ error: { code: -32602 } })
    for (const status of ['unknown', 'available', 'denied'] as const) {
      capability = status
      const result = await call(codex, 'call', args)
      expect(JSON.parse(result.result.content[0].text)).toMatchObject([{ ...computer, ok: false }, { ...demo, ok: true }])
    }
    expect(run.mock.calls.map(([record]) => record.id)).toEqual(['demo', 'demo', 'demo'])
    const single = { calls: [computer] }
    expect((await call(acp, 'call', single)).result.content[0].text).toContain('done')
    expect(await mcpHub.executeHubTool('apex_mcp_call', single, { callerCwd: cwd })).toMatchObject([{ ok: true }])
    capability = 'unavailable'
    expect((await call(codex, 'call', single)).result.content[0].text).toContain('done')
    enabled = false
    expect((await call(acp, 'call', single)).result.content[0].text).toContain('disabled')
    enabled = true
    expect(() => store.upsert({ id: computer.server, scope: 'project', projectPath: cwd, transport: 'stdio', command: 'demo', enabled: true })).toThrow(/Settings/)
    store.setEnabled(computer.server, false)
    expect((await call(codex, 'call', single)).result.content[0].text).toContain('disabled')
    expect(run).toHaveBeenCalledTimes(6)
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
    expect(canonicalSessionPath(file)).toBe(file)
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

  it('strips tool images and oversized inline images without changing live messages', () => {
    const thumbnail = { type: 'image' as const, partId: 'thumb', mimeType: 'image/jpeg', data: 'a'.repeat(65_536) }
    const large = { ...thumbnail, partId: 'large', data: thumbnail.data + 'a' }
    const empty = { ...thumbnail, partId: 'empty', data: '' }
    const tool = { type: 'toolResult' as const, text: 'Read', images: [thumbnail, empty, large] }
    const live = [{ id: 'one', role: 'assistant' as const, parts: [thumbnail, large, tool] }]
    const compact = compactTranscriptForStorage(live)
    const stripped = { ...large, data: undefined, dataTruncated: true }
    expect(compact[0].parts[0]).toBe(thumbnail)
    expect(compact[0].parts[1]).toStrictEqual(stripped)
    expect(compact[0].parts[2]).toStrictEqual({
      ...tool, images: [{ ...thumbnail, data: undefined, dataTruncated: true }, empty, stripped],
    })
    expect(tool.images[0].data).toHaveLength(65_536)
    expect(large.data).toHaveLength(65_537)
    expect(compactTranscriptForStorage(compact)).toBe(compact)
  })

  it('compacts only oversized tool payloads, retaining live objects and timing through async storage', async () => {
    const file = fixture()
    const store = new NativeSessionStore(file)
    const head = 'a'.repeat(24_576)
    const tail = 'b'.repeat(8_192)
    const text = head + 'middle' + tail
    const payload = { text }
    const summary = { truncated: true, originalChars: JSON.stringify(payload).length }
    const small = { type: 'toolResult' as const, text: head + tail, details: 'x'.repeat(32_766) }
    const first = { id: 'first', role: 'assistant' as const, parts: [small] }
    const last = { id: 'last', role: 'assistant' as const, parts: [
      { type: 'toolCall' as const, id: 't', name: 'read', args: payload, startedAt: 100 },
      { type: 'toolResult' as const, toolCallId: 't', text, details: payload, completedAt: 145, durationMs: 45 },
      small,
    ] }
    const live = [first, last]
    const compact = compactTranscriptForStorage(live)
    expect(compact[0]).toBe(first)
    expect(compact[1]).not.toBe(last)
    expect(compact[1].parts[2]).toBe(small)
    expect(compact[1].parts[0]).toMatchObject({ args: summary })
    expect(compact[1].parts[1]).toMatchObject({ details: summary, text: `${head}\n…[truncated 6 chars for transcript storage]…\n${tail}` })
    expect(last.parts[0]).toMatchObject({ args: payload })
    expect(last.parts[1]).toMatchObject({ text, details: payload })
    store.saveTranscript(base.engine, 'tool', live)
    expect(await store.readTranscriptAsync(base.engine, 'tool')).toEqual(compact)
    await store.flush()
    const reopened = new NativeSessionStore(file)
    expect(await reopened.readTranscriptAsync(base.engine, 'tool')).toEqual(compact)
    expect(reopened.readTranscript(base.engine, 'tool')).toEqual(compact)
    expect(await reopened.readTranscriptAsync(base.engine, 'missing')).toEqual([])
  })

  it('keeps oversized JSON tool results valid JSON when compacting for transcript storage', () => {
    const longReportA = `## Audit A\n${'line with "quotes" and \\slashes\\\n'.repeat(1_200)}FINAL_TAIL_A`
    const longReportB = `## Audit B\n${'another long finding\n'.repeat(1_200)}FINAL_TAIL_B`
    const waitPayload = {
      settled: [
        {
          taskId: 'ntask_8ab4782c-089',
          status: 'completed',
          engine: 'codex-app-server',
          model: 'codex/gpt-6.3-astra',
          thinking: 'high',
          role: 'Harness Reliability Audit',
          childThreadFile: 'native://codex/01a2b05d-414c-7d10-b9c7-71b189e0ee01',
          report: longReportA,
        },
        {
          taskId: 'ntask_22b42e04-315',
          status: 'completed',
          engine: 'antigravity-acp',
          model: 'antigravity/gemini-4-neon',
          role: 'UX Audit',
          report: longReportB,
        },
      ],
      stillRunning: ['ntask_c36f43d0-df4'],
    }
    const rawJson = JSON.stringify(waitPayload)
    expect(rawJson.length).toBeGreaterThan(32_768)

    const live = [{
      id: 'm1',
      role: 'assistant' as const,
      parts: [
        { type: 'toolResult' as const, toolCallId: 'wait-1', name: 'mcp__apex__apex_task_wait', text: rawJson },
      ],
    }]
    const compact = compactTranscriptForStorage(live)
    const result = compact[0]?.parts[0]
    expect(result?.type).toBe('toolResult')
    if (result?.type !== 'toolResult') throw new Error('expected toolResult')
    expect(result.text.length).toBeLessThanOrEqual(32_768)

    const parsed = JSON.parse(result.text) as typeof waitPayload
    expect(parsed.stillRunning).toEqual(['ntask_c36f43d0-df4'])
    expect(parsed.settled).toHaveLength(2)
    expect(parsed.settled[0]).toMatchObject({
      taskId: 'ntask_8ab4782c-089',
      status: 'completed',
      role: 'Harness Reliability Audit',
      childThreadFile: 'native://codex/01a2b05d-414c-7d10-b9c7-71b189e0ee01',
    })
    expect(parsed.settled[0]!.report).toContain('## Audit A')
    expect(parsed.settled[0]!.report).toContain('truncated ')
    expect(parsed.settled[0]!.report).toContain('FINAL_TAIL_A')
    expect(parsed.settled[1]).toMatchObject({ taskId: 'ntask_22b42e04-315', status: 'completed', role: 'UX Audit' })
    expect(parsed.settled[1]!.report).toContain('FINAL_TAIL_B')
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
      writeFileSync(join(path, files[0]), invalid)
      await expect(store.readTranscriptAsync(base.engine, id)).rejects.toThrow('Corrupt native transcript quarantined')
      expect(await store.readTranscriptAsync(base.engine, id)).toEqual([])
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

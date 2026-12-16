import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createActor, SimulatedClock, waitFor } from 'xstate'
import { desktopCanonicalPath } from 'apex-core/sessions/desktop-link'
import {
  connectEditorBridge,
  discoverEditorBridgeEndpoints,
  type EditorBridgeClient,
} from 'apex-core/sessions/editor-bridge'
import { EditorBridgeServer } from '../../apps/desktop/electron/main/editor-bridge'
import { ApexNativeMcpBridge } from '../../apps/desktop/electron/main/native-harnesses/mcp-bridge'
import { bridgeConnectionMachine } from '../../packages/vscode/src/bridgeConnectionMachine'
import { editorContextSnapshot, scopedEditorRequest } from '../../packages/vscode/src/editor'

const vscode = vi.hoisted(() => {
  const file = (fsPath: string) => ({ fsPath, scheme: 'file', toString: () => pathToFileURL(fsPath).href })
  class Range {
    start: { line: number; character: number }
    end: { line: number; character: number }
    constructor(line: number, character: number, endLine: number, endCharacter: number) {
      this.start = { line, character }
      this.end = { line: endLine, character: endCharacter }
    }
  }
  class TabInputText {
    constructor(readonly uri: ReturnType<typeof file>) {}
  }
  const selection = new Range(1, 0, 1, 4)
  const lines = ['first', 'live edit', 'last']
  function document(uri: ReturnType<typeof file>) {
    return {
      uri, isDirty: true, isClosed: false, languageId: 'typescript', version: 5,
      lineCount: lines.length,
      lineAt: (line: number) => ({ text: lines[line] }),
      getText: ({ start, end }: Range) => {
        const selected = lines.slice(start.line, end.line + 1)
        selected[selected.length - 1] = lines[end.line].slice(0, end.character)
        return selected.join('\n').slice(start.character)
      },
    }
  }
  const revealRange = vi.fn()
  return {
    Uri: { file, parse: (uri: string) => uri.startsWith('file:') ? file(fileURLToPath(uri)) : { scheme: 'untitled' } },
    Range, TabInputText,
    TextEditorRevealType: { InCenterIfOutsideViewport: 2 },
    workspace: {
      workspaceFolders: [] as { name: string; uri: ReturnType<typeof file> }[],
      openTextDocument: vi.fn(async (uri: ReturnType<typeof file>) => document(uri)),
    },
    languages: {
      getDiagnostics: vi.fn(() => [{ range: selection, message: 'Unused variable', severity: 1, code: { value: 6133 } }]),
    },
    window: {
      activeTextEditor: { document: document(file('')), selection: { active: selection.end }, selections: [selection] },
      tabGroups: { all: [{ isActive: true, tabs: [] as { input: TabInputText; isActive: boolean; isDirty: boolean; isPreview: boolean }[] }] },
      showTextDocument: vi.fn(async () => ({ revealRange })),
    },
    revealRange,
  }
})
vi.mock('vscode', () => vscode)

function folder(path: string) {
  return { name: basename(path), path, uri: pathToFileURL(path).href }
}

let directory: string
let root: string
let cwd: string
let path: string
let outside: string
let server: EditorBridgeServer
const clients: EditorBridgeClient[] = []

beforeEach(async () => {
  vi.clearAllMocks()
  directory = await realpath(await mkdtemp(join(tmpdir(), 'apex-editor-')))
  root = join(directory, 'repo')
  cwd = join(root, 'pkg')
  path = join(cwd, 'file.ts')
  outside = join(directory, 'repo-other')
  await mkdir(cwd, { recursive: true })
  await mkdir(outside)
  await writeFile(path, 'on disk')
  await writeFile(join(root, 'sibling.ts'), 'sibling')
  await writeFile(join(outside, 'other.ts'), 'other')
  vscode.workspace.workspaceFolders = [root, outside].map(dir => ({ name: basename(dir), uri: vscode.Uri.file(dir) }))
  vscode.window.activeTextEditor.document.uri = vscode.Uri.file(path)
  vscode.window.tabGroups.all[0].tabs = [path, join(outside, 'other.ts')].map((file, i) => ({
    input: new vscode.TabInputText(vscode.Uri.file(file)), isActive: i === 0, isDirty: true, isPreview: false,
  }))
  server = new EditorBridgeServer(async value => value, directory)
})

afterEach(async () => {
  for (const client of clients.splice(0)) client.close()
  await server.stop()
  await rm(directory, { recursive: true, force: true })
})

function options(windowId = 'main', workspace = root, onRequest = scopedEditorRequest) {
  return { directory, windowId, workspaceFolders: [folder(workspace)], onRequest, onDisconnect: vi.fn() }
}

async function connect(input = options()) {
  const client = await connectEditorBridge(input)
  if (!client) throw new Error('Expected automatic editor connection')
  clients.push(client)
  return client
}

describe('EditorBridgeServer over loopback', () => {
  beforeEach(async () => { await server.start() })

  it('discovers the running desktop silently and removes its record on shutdown', async () => {
    const record = join(directory, `editor-bridge-${process.pid}.json`)
    const [endpoint] = await discoverEditorBridgeEndpoints(directory)
    expect(endpoint).toMatchObject({ pid: process.pid, token: expect.stringMatching(/^[a-f0-9]{64}$/), port: expect.any(Number) })
    expect(JSON.parse(await readFile(record, 'utf8'))).toEqual(endpoint)
    const input = options()
    expect((await connect(input)).desktopPid).toBe(process.pid)
    expect(await server.getState(cwd)).toMatchObject({ connected: true, matchingWindow: { windowId: 'main', appName: 'VS Code' } })
    await server.stop()
    await vi.waitFor(() => expect(input.onDisconnect).toHaveBeenCalledOnce())
    await expect(readFile(record)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await connectEditorBridge(options())).toBeNull()
  })

  it('rejects a well-formed but incorrect discovery token before registering the window', async () => {
    const [endpoint] = await discoverEditorBridgeEndpoints(directory)
    const token = (endpoint.token[0] === 'a' ? 'b' : 'a') + endpoint.token.slice(1)
    await writeFile(join(directory, `editor-bridge-${process.pid}.json`), JSON.stringify({ ...endpoint, token }))
    expect(await discoverEditorBridgeEndpoints(directory)).toEqual([{ ...endpoint, token }])
    expect(await connectEditorBridge(options())).toBeNull()
    expect(await server.getState(root)).toEqual({ connected: false, matchingWindow: null, windows: [] })
  })

  it('prefers the deepest matching window and falls back to its parent after disconnect', async () => {
    const inner = vi.fn(async () => 'inner')
    const outer = vi.fn(async () => 'outer')
    const nested = await connect(options('inner', cwd, inner))
    await connect(options('outer', root, outer))
    expect((await server.getState(cwd)).matchingWindow?.windowId).toBe('inner')
    expect(await server.editorRequest(cwd, 'editor.context')).toBe('inner')
    expect(await server.editorRequest(root, 'editor.context')).toBe('outer')
    expect(await server.openFile(path, { line: 2, column: 5 })).toBe(true)
    expect(inner).toHaveBeenLastCalledWith('editor.open', { cwd: await desktopCanonicalPath(cwd), path, line: 2, column: 5, preserveFocus: false })
    expect(await server.openFile(join(outside, 'other.ts'))).toBe(false)
    await expect(server.editorRequest(outside, 'editor.read')).rejects.toThrow(/No connected VS Code/)
    nested.close()
    await vi.waitFor(async () => expect((await server.getState(cwd)).matchingWindow?.windowId).toBe('outer'))
    expect(await server.editorRequest(cwd, 'editor.read', { path: 'file.ts', cwd: outside })).toBe('outer')
    expect(outer).toHaveBeenLastCalledWith('editor.read', { path: 'file.ts', cwd })
  })

  it('projects live selections, tabs and changed workspace roots into state', async () => {
    const client = await connect()
    const changed = vi.fn()
    const unsubscribe = server.onStateChanged(changed)
    const context = await editorContextSnapshot(cwd)
    const sibling = join(root, 'sibling.ts')
    const [tab] = context.tabs
    context.tabs.unshift(
      { uri: pathToFileURL(sibling).href, path: sibling, active: false, dirty: false, preview: true },
      { ...tab, active: false, preview: true },
    )
    client.pushContext(context)
    await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(expect.objectContaining({
      windows: [expect.objectContaining({ tabCount: 3 })],
    })))
    expect((await server.getState(cwd)).matchingWindow).toMatchObject({
      tabCount: 3,
      activeFile: {
        path, relativePath: 'pkg/file.ts', dirty: true, line: 2, column: 5,
        selection: { startLine: 2, endLine: 2, text: 'live', truncated: false },
      },
      openFiles: [
        { path, relativePath: 'pkg/file.ts', active: true, dirty: true, preview: false },
        { path: sibling, relativePath: 'sibling.ts', active: false, dirty: false, preview: true },
      ],
    })
    client.updateWorkspaces([folder(outside)])
    await vi.waitFor(async () => expect((await server.getState(outside)).matchingWindow).toMatchObject({
      windowId: 'main', workspaceFolders: [{ name: basename(outside), path: outside }],
    }))
    expect((await server.getState(cwd)).matchingWindow).toBeNull()
    expect(changed).toHaveBeenCalledTimes(2)
    unsubscribe()
    client.close()
    await vi.waitFor(async () => expect((await server.getState()).connected).toBe(false))
    expect(changed).toHaveBeenCalledTimes(2)
  })

  it('skips collapsed cursors and clears the selection when no text remains selected', async () => {
    const client = await connect()
    const context = await editorContextSnapshot(cwd)
    const active = context.active
    if (!active) throw new Error('Expected an active editor')
    const cursor = { start: active.cursor, end: active.cursor, text: '', truncated: false }
    const selected = { ...active.selections[0], end: { line: 3, column: 1 }, text: 'live edit\n', truncated: true }
    client.pushContext({ ...context, active: { ...active, selections: [cursor, selected] } })
    await vi.waitFor(async () => expect((await server.getState(cwd)).matchingWindow?.activeFile?.selection).toEqual({
      startLine: 2, endLine: 3, text: 'live edit\n', truncated: true,
    }))
    client.pushContext({ ...context, active: { ...active, selections: [cursor] } })
    await vi.waitFor(async () => expect((await server.getState(cwd)).matchingWindow?.activeFile).toMatchObject({
      path, selection: undefined,
    }))
  })

  it('reserves a slot for the active editor when missing from a long tab list', async () => {
    const client = await connect()
    const context = await editorContextSnapshot(cwd)
    const tabs = Array.from({ length: 25 }, (_, index) => ({
      uri: pathToFileURL(join(root, `${index}.ts`)).href, relativePath: `${index}.ts`, active: false, dirty: false, preview: false,
    }))
    client.pushContext({ ...context, tabs: [{ uri: 'untitled:1', active: false, dirty: true, preview: false }, ...tabs] })
    await vi.waitFor(async () => expect((await server.getState(cwd)).matchingWindow?.tabCount).toBe(26))
    const files = (await server.getState(cwd)).matchingWindow?.openFiles
    expect(files).toHaveLength(24)
    expect(files?.[0]).toEqual({ path, relativePath: 'pkg/file.ts', active: true, dirty: true, preview: false })
    expect(files?.[1]).toMatchObject({ path: '0.ts', relativePath: '0.ts' })
  })

  it('delivers asks only for paths under a root held by the requesting window', async () => {
    const client = await connect()
    await connect(options('other', outside))
    const listener = vi.fn()
    const unsubscribe = server.onAsk(listener)
    const ask = { root, path, relativePath: 'pkg/file.ts', languageId: 'typescript', startLine: 2, endLine: 2, selection: 'live', prompt: 'Explain' }
    await client.ask(ask)
    expect(listener).toHaveBeenCalledWith(ask)
    const other = join(outside, 'other.ts')
    await expect(client.ask({ ...ask, path: other })).rejects.toThrow(/outside this VS Code workspace/)
    await expect(client.ask({ ...ask, root: outside, path: other })).rejects.toThrow(/outside this VS Code workspace/)
    client.updateWorkspaces([folder(outside)])
    await expect(client.ask(ask)).rejects.toThrow(/outside this VS Code workspace/)
    unsubscribe()
    await client.ask({ ...ask, root: outside, path: other, relativePath: 'other.ts' })
    expect(listener).toHaveBeenCalledOnce()
  })

  function requests() {
    return [
      { method: 'editor.context', name: 'apex_editor_context', args: {}, expected: {
        active: { path, dirty: true, cursor: { line: 2, column: 5 }, selections: [{ text: 'live' }] },
        workspaceFolders: [folder(root)], tabs: [{ path }],
      } },
      { method: 'editor.read', name: 'apex_editor_read', args: { path: 'file.ts', line: 2, limit: 1 },
        expected: { path, dirty: true, line: 2, endLine: 2, text: 'live edit', truncated: true } },
      { method: 'editor.diagnostics', name: 'apex_editor_diagnostics', args: { uri: pathToFileURL(path).href },
        expected: { uri: pathToFileURL(path).href, total: 1, diagnostics: [{ message: 'Unused variable', severity: 'warning', code: 6133, start: { line: 2, column: 1 } }] } },
      { method: 'editor.open', name: 'apex_editor_open', args: { path: 'file.ts', line: 2, column: 2, endColumn: 5, preserveFocus: true },
        expected: { path, range: { start: { line: 2, column: 2 }, end: { line: 2, column: 5 } } } },
    ] as const
  }

  async function post(url: string, token: string, body: unknown) {
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    })
  }

  it('routes direct requests to live VS Code buffers and reveals ranges through openFile', async () => {
    await connect()
    for (const { method, args, expected } of requests()) {
      expect(await server.editorRequest(cwd, method, args)).toMatchObject(expected)
    }
    expect(vscode.window.showTextDocument).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ preserveFocus: true }))
    expect(await server.openFile(path, { line: 2, column: 3 })).toBe(true)
    expect(vscode.revealRange).toHaveBeenLastCalledWith(new vscode.Range(1, 2, 1, 2), 2)
    await expect(server.openFile(path, { column: 100 })).rejects.toThrow(/Column exceeds/)
  })

  it('binds Pi calls to the issued cwd and rejects invalid or revoked credentials', async () => {
    const handler = vi.fn(scopedEditorRequest)
    await connect(options('pi', root, handler))
    const env = server.editor.environmentFor({ cwd })
    const url = env.APEX_EDITOR_URL!
    const token = env.APEX_EDITOR_TOKEN!
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1\/call$/)
    expect((await post(url, 'invalid', { method: 'editor.context' })).status).toBe(401)
    expect(handler).not.toHaveBeenCalled()
    for (const { method, args, expected } of requests()) {
      const response = await post(url, token, { method, params: { ...args, cwd: outside } })
      expect(await response.json()).toMatchObject({ ok: true, result: expected })
      expect(handler).toHaveBeenLastCalledWith(method, { ...args, cwd })
    }
    expect(server.editor.revoke(token)).toBe(true)
    expect((await post(url, token, { method: 'editor.context' })).status).toBe(401)
    expect(handler).toHaveBeenCalledTimes(4)
  })

  it('lists and executes Native MCP editor tools with the tenant workspace', async () => {
    const handler = vi.fn(scopedEditorRequest)
    await connect(options('native', root, handler))
    const native = new ApexNativeMcpBridge({
      editor: {
        context: dir => server.editorRequest(dir, 'editor.context'),
        read: (dir, args) => server.editorRequest(dir, 'editor.read', args),
        diagnostics: (dir, args) => server.editorRequest(dir, 'editor.diagnostics', args),
        open: (dir, args) => server.editorRequest(dir, 'editor.open', args),
      },
    })
    await native.start()
    try {
      const { url, token } = native.registerTenant({ cwd, engine: 'codex-app-server', sessionKey: 'session' })
      const rpc = async (method: string, params = {}) => (await post(url, token, { jsonrpc: '2.0', id: 1, method, params })).json()
      const list = await rpc('tools/list')
      expect(list.result.tools).toEqual(expect.arrayContaining(requests().map(({ name }) => expect.objectContaining({ name }))))
      for (const { method, name, args, expected } of requests()) {
        const reply = await rpc('tools/call', { name, arguments: args })
        expect(reply).toMatchObject({ result: { isError: false, content: [{ type: 'text' }] } })
        expect(JSON.parse(reply.result.content[0].text)).toMatchObject(expected)
        expect(handler).toHaveBeenLastCalledWith(method, { ...args, cwd })
      }
      for (const args of [{ cwd: outside }, { line: 0 }, { limit: 1001 }]) {
        expect(await rpc('tools/call', { name: 'apex_editor_read', arguments: args })).toMatchObject({ error: { code: -32602 } })
      }
      expect(handler).toHaveBeenCalledTimes(4)
      expect(await rpc('tools/call', { name: 'apex_editor_read', arguments: { path: '../sibling.ts' } })).toMatchObject({
        result: { isError: true, content: [{ text: 'Apex could not complete this tool call.' }] },
      })
      expect(handler).toHaveBeenLastCalledWith('editor.read', { cwd, path: '../sibling.ts' })
    } finally {
      await native.close()
    }
  })
})

describe('bridgeConnectionMachine', () => {
  function machine(autoConnect: boolean) {
    const clock = new SimulatedClock()
    const discover = vi.fn(() => options())
    const actor = createActor(bridgeConnectionMachine, { input: { autoConnect, options: discover }, clock })
    const until = (state: 'connected' | 'backoff') => waitFor(actor, snapshot => snapshot.matches(state), { timeout: 3000 })
    actor.start()
    return { actor, clock, discover, until }
  }

  it('retries automatic discovery after absence and loss of a real desktop connection', async () => {
    const { actor, clock, discover, until } = machine(true)
    try {
      await until('backoff')
      for (let attempt = 1; attempt <= 2; attempt++) {
        await server.start()
        clock.increment(2999)
        expect(discover).toHaveBeenCalledTimes(attempt)
        clock.increment(1)
        await until('connected')
        expect((await server.getState(cwd)).connected).toBe(true)
        await server.stop()
        await until('backoff')
        expect(actor.getSnapshot().context.client).toBeNull()
      }
    } finally {
      actor.send({ type: 'DISPOSE' })
    }
  })

  it.each(['PAUSE', 'DISCONNECT'] as const)('%s stops reconnecting until a manual connect', async type => {
    await server.start()
    const { actor, clock, discover, until } = machine(false)
    try {
      expect(actor.getSnapshot().matches('paused')).toBe(true)
      expect(discover).not.toHaveBeenCalled()
      actor.send({ type: 'CONNECT' })
      await until('connected')
      actor.send({ type })
      await vi.waitFor(async () => expect((await server.getState()).connected).toBe(false))
      clock.increment(6000)
      expect(actor.getSnapshot().matches('paused')).toBe(true)
      expect(discover).toHaveBeenCalledOnce()
      actor.send({ type: 'CONNECT' })
      await until('connected')
      expect(discover).toHaveBeenCalledTimes(2)
      await server.stop()
      await until('backoff')
      actor.send({ type })
      clock.increment(6000)
      expect(discover).toHaveBeenCalledTimes(2)
    } finally {
      actor.send({ type: 'DISPOSE' })
    }
  })
})

describe('scopedEditorRequest', () => {
  it('resolves relative files from nested cwd and filters other open workspaces from context', async () => {
    expect(await scopedEditorRequest('editor.read', { cwd, path: 'file.ts' })).toMatchObject({ path, text: 'first\nlive edit\nlast' })
    expect(await scopedEditorRequest('editor.read', { cwd })).toMatchObject({ path, dirty: true })
    vscode.window.activeTextEditor.document.uri = vscode.Uri.file(join(outside, 'other.ts'))
    expect(await scopedEditorRequest('editor.context', { cwd })).toMatchObject({ workspaceFolders: [folder(root)], active: null, tabs: [{ path }] })
    await expect(scopedEditorRequest('editor.read', { cwd })).rejects.toThrow(/outside the requested workspace/)
    await expect(scopedEditorRequest('editor.context', { cwd: directory })).rejects.toThrow(/Workspace is not open/)
    await expect(scopedEditorRequest('editor.context', { cwd: '.' })).rejects.toThrow(/absolute workspace/)
  })

  it.each(['editor.read', 'editor.open', 'editor.diagnostics'])('blocks %s escapes before accessing editor data', async method => {
    await symlink(outside, join(cwd, 'escape'), process.platform === 'win32' ? 'junction' : 'dir')
    const other = join(outside, 'other.ts')
    for (const target of [{ path: '../sibling.ts' }, { path: other }, { uri: pathToFileURL(other).href }, { path: 'escape/other.ts' }]) {
      await expect(scopedEditorRequest(method, { cwd, ...target })).rejects.toThrow(/outside the requested workspace/)
    }
    await expect(scopedEditorRequest(method, { cwd, path, uri: pathToFileURL(path).href })).rejects.toThrow(/either path or uri/)
    await expect(scopedEditorRequest(method, { cwd, uri: 'untitled:test' })).rejects.toThrow(/local file/)
    expect(vscode.workspace.openTextDocument).not.toHaveBeenCalled()
    expect(vscode.languages.getDiagnostics).not.toHaveBeenCalled()
    expect(vscode.window.showTextDocument).not.toHaveBeenCalled()
  })
})

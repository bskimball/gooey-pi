import { parseSpecialistRecords } from '../../packages/core/src/specialists/records'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import * as S from 'effect/Schema'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApexEventEnvelope } from 'apex-core/types/api'
import { EditorAutocompleteService } from '../../apps/desktop/electron/main/native-harnesses/editor-autocomplete'
import {
  CodexAppServerClient,
  normalizeCodexRuntimeCwd,
  resolveCodexExecutable,
} from '../../apps/desktop/electron/main/native-harnesses/codex-app-server'
import { decodeFrame, translateCodexNotification } from '../../apps/desktop/electron/main/native-harnesses/codex-protocol'

const record = S.Record(S.String, S.Unknown)
const read = S.decodeUnknownSync(
  S.fromJsonString(S.Struct({ method: S.optional(S.String), id: S.optional(S.Union([S.Int, S.String])), params: S.optional(record), result: S.optional(record), error: S.optional(record) })),
)
const cwd = process.cwd()
const model = 'gpt-6.3-astra'
const turn = { id: 'turn-1', status: 'inProgress' }
const ref = { threadId: 't1', turnId: turn.id, itemId: 'item1' }
const catalogModel = {
  id: 'model-id',
  model,
  displayName: 'Astra',
  hidden: false,
  supportedReasoningEfforts: ['none', 'high', 'xhigh', 'future'].map((reasoningEffort) => ({ reasoningEffort })),
  inputModalities: ['text', 'image', 'audio'],
  serviceTiers: [{ id: 'priority' }],
}

class Server extends EventEmitter {
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  kill = vi.fn(() => true)
  frames: ReturnType<typeof read>[] = []
  hold = new Set<string>()
  plugins: unknown = { marketplaces: [] }
  runtimeStatus = new Map<string, unknown>()
  private count = 0

  constructor() {
    super()
    this.stdin.on('data', (data: Buffer) => {
      const frame = read(data.toString())
      this.frames.push(frame)
      if (!frame.method || frame.id === undefined || this.hold.has(frame.method)) return
      const { id, method, params } = frame
      const reply = (result: unknown) => this.send({ id, result })
      switch (method) {
        case 'initialize':
          reply({ userAgent: 'codex/0.175.0' })
          break
        case 'config/read':
          reply({ config: {} })
          break
        case 'plugin/installed':
          reply(this.plugins)
          break
        case 'mcpServerStatus/list':
          reply(this.runtimeStatus.get(String(params?.serverName)) ?? { data: [], nextCursor: null })
          break
        case 'thread/start':
        case 'thread/fork':
        case 'thread/resume':
          reply({ thread: { id: method === 'thread/resume' ? params?.threadId : `t${++this.count}`, cwd }, model, reasoningEffort: 'medium', serviceTier: null })
          break
        case 'thread/list':
          reply(params?.cursor ? { data: [{ id: 'older', cwd }], nextCursor: null } : { data: [null, { id: 't1', cwd }, { id: 123 }], nextCursor: 'next' })
          break
        case 'thread/read':
          reply({ thread: { turns: [{ items: [
            { type: 'userMessage', id: 'q', content: [{ type: 'text', text: 'Question' }] },
            { type: 'reasoning', id: 'r', summary: ['Plan'] },
            { type: 'commandExecution', id: 'c', command: 'pwd', status: 'completed', aggregatedOutput: cwd },
            { type: 'fileChange', id: 'f', status: 'completed', changes: [{ path: 'a', diff: '+b' }] },
            { type: 'mcpToolCall', id: 'm', status: 'completed', server: 'apex', tool: 'status', result: { ok: true } },
            { type: 'mcpToolCall', id: 'i', status: 'completed', tool: 'capture', result: { content: [
              { type: 'text', text: 'Preview' }, { type: 'image', data: 'YQ==', mimeType: 'image/png' },
            ] } },
            { type: 'agentMessage', id: 'a', text: 'Answer' },
          ] }] } })
          break
        case 'thread/unsubscribe':
          reply({ status: 'unsubscribed' })
          break
        case 'turn/start':
          reply({ turn })
          this.notify('turn/started', { threadId: params?.threadId, turn })
          break
        case 'turn/steer':
          reply({ turnId: turn.id })
          break
        case 'turn/interrupt':
          reply({})
          break
        case 'model/list':
          reply(params?.cursor ? { data: [{ ...catalogModel, hidden: true }], nextCursor: null } : { data: [catalogModel], nextCursor: 'more' })
          break
        default:
          throw new Error(`Unhandled ${method}`)
      }
    })
  }
  send(frame: unknown) {
    this.stdout.write(`${JSON.stringify(frame)}\n`)
  }
  notify(method: string, params: unknown) {
    this.send({ method, params })
  }
  last() {
    return this.frames.at(-1)
  }
}

const clients: CodexAppServerClient[] = []
afterEach(() => {
  for (const client of clients.splice(0)) client.dispose()
  vi.unstubAllEnvs()
})
function fixture(approvalPolicy: 'never' | 'on-request' = 'on-request', backgroundCompaction?: () => boolean) {
  const events: ApexEventEnvelope[] = []
  const servers: Server[] = []
  const spawn = vi.fn(() => {
    const server = new Server()
    servers.push(server)
    return server
  })
  const client = new CodexAppServerClient({ spawn, approvalPolicy, backgroundCompaction, version: '1.2.3', backoffMs: 1, onEvent: (envelope) => events.push(envelope) })
  clients.push(client)
  return { client, events, spawn, servers }
}
const prompt = { type: 'prompt', message: 'Hello' }

describe('Codex app-server', () => {
  it('interrupts an autocomplete turn cancelled before its start acknowledgement', async () => {
    const server = new Server()
    server.hold.add('turn/start')
    const service = new EditorAutocompleteService({
      authorizeCwd: async () => cwd,
      getSettings: () => ({ editorAutocomplete: true, composerAutocomplete: true, editorAutocompleteModels: { codex: '', antigravity: '', claude: '' } }),
      getCodexClient: onEvent => new CodexAppServerClient({ spawn: () => server, onEvent, sandbox: 'read-only' }),
    })
    try {
      const result = service.complete({ requestId: 'a', cwd, engine: 'codex-app-server', path: 'a.ts', language: 'typescript', prefix: 'x.', suffix: '' })
      await vi.waitFor(() => expect(server.last()?.method).toBe('turn/start'))
      const start = server.last()
      expect(server.frames.find(frame => frame.method === 'thread/start')?.params).toMatchObject({
        model: 'gpt-6.1-terra', threadSource: 'subagent', ephemeral: true, sandbox: 'read-only', serviceTier: 'priority',
      })
      expect(start?.params?.effort).toBe('low')
      service.cancel('a')
      expect(await result).toBeNull()
      server.send({ id: start?.id, result: { turn } })
      await vi.waitFor(() => expect(server.last()?.method).toBe('thread/unsubscribe'))
      expect(server.frames.at(-2)).toMatchObject({ method: 'turn/interrupt', params: { threadId: 't1', turnId: turn.id } })
    } finally {
      await service.dispose()
    }
  })

  it('samples a completed user turn without inserting another message or waiting to settle', async () => {
    const { client, servers, events } = fixture()
    const runtime = await client.startThread({ cwd, promptPredictions: () => true })
    const server = servers[0]
    server.hold.add('thread/sample')
    await client.sendCommand(runtime.runtimeId, prompt)
    server.notify('turn/completed', { threadId: 't1', turn: { ...turn, status: 'completed' } })
    expect(events.at(-1)?.event.type).toBe('agent_end')
    expect(server.last()).toMatchObject({ method: 'thread/sample', params: { threadId: 't1', expectedTurnId: turn.id, effort: 'low', disableMcp: true } })
    server.send({ id: server.last()?.id, result: { sourceTurnId: turn.id, text: '  Run the tests  ' } })
    await vi.waitFor(() => expect(events.at(-1)?.event).toEqual({ type: 'prompt_prediction', text: 'Run the tests' }))
    expect(server.frames.filter(frame => frame.method === 'turn/start')).toHaveLength(1)
  })

  it('cancels superseded predictions and ignores late responses', async () => {
    const { client, servers, events } = fixture()
    const runtime = await client.startThread({ cwd, promptPredictions: () => true })
    const server = servers[0]
    server.hold.add('thread/sample')
    server.hold.add('thread/sample/cancel')
    await client.sendCommand(runtime.runtimeId, prompt)
    server.notify('turn/completed', { threadId: 't1', turn: { ...turn, status: 'completed' } })
    const requestId = server.last()?.id
    await client.sendCommand(runtime.runtimeId, prompt)
    expect(server.frames).toContainEqual(expect.objectContaining({ method: 'thread/sample/cancel', params: { requestId } }))
    server.send({ id: requestId, result: { sourceTurnId: turn.id, text: 'Stale' } })
    await new Promise(resolve => setImmediate(resolve))
    expect(events.some(({ event }) => event.type === 'prompt_prediction')).toBe(false)
  })

  it.each(['failed', 'interrupted', 'disabled', 'subagent'])('skips predictions for %s turns', async (kind) => {
    const { client, servers } = fixture()
    const runtime = await client.startThread({ cwd, threadSource: kind === 'subagent' ? 'subagent' : 'user', promptPredictions: () => kind !== 'disabled' })
    const server = servers[0]
    await client.sendCommand(runtime.runtimeId, prompt)
    server.notify('turn/completed', { threadId: 't1', turn: { ...turn, status: ['failed', 'interrupted'].includes(kind) ? kind : 'completed' } })
    expect(server.frames.some(frame => frame.method === 'thread/sample')).toBe(false)
  })

  it.each([
    { error: { code: -32601, message: 'Unsupported method' } },
    { result: { sourceTurnId: 'older', text: 'Wrong turn' } },
    { result: { sourceTurnId: turn.id, text: '/compact' } },
    { result: { sourceTurnId: turn.id, text: null } },
  ])('silently drops unavailable or unusable samples %#', async response => {
    const { client, servers, events } = fixture()
    const runtime = await client.startThread({ cwd, promptPredictions: () => true })
    const server = servers[0]
    server.hold.add('thread/sample')
    await client.sendCommand(runtime.runtimeId, prompt)
    server.notify('turn/completed', { threadId: 't1', turn: { ...turn, status: 'completed' } })
    server.send({ id: server.last()?.id, ...response })
    await new Promise(resolve => setImmediate(resolve))
    expect(events.at(-1)?.event.type).toBe('agent_end')
  })

  it('uses thread-scoped feature state and blocks Computer Use fallback on disabled, incomplete or malformed reports', async () => {
    const { client, servers } = fixture()
    const { runtimeId } = await client.startThread({ cwd })
    const server = servers[0]
    server.hold.add('experimentalFeature/list')
    const feature = { name: 'computer_use', enabled: true, stage: 'stable' }
    const other = { ...feature, name: 'other' }
    const plugin = { id: 'computer-use@openai-bundled', installed: true, enabled: true }
    server.runtimeStatus.set('node_repl', { data: [{ name: 'node_repl', runtimeStatus: 'connected', tools: { js: { name: 'js' } } }], nextCursor: null })
    for (const [result, expected, inventory] of [
      [{ data: [feature] }, 'available', { marketplaces: [{ plugins: [plugin] }] }],
      [{ data: [feature] }, 'denied', { marketplaces: [{ plugins: [{ ...plugin, enabled: false }] }] }],
      [{ data: [feature] }, 'unknown', { marketplaces: [], marketplaceLoadErrors: [{}] }],
      [{ data: [feature] }, 'unavailable', { marketplaces: [{ plugins: [] }] }],
      [{ data: [{ ...feature, enabled: false }] }, 'denied'],
      [{ data: [other], nextCursor: 'next' }, 'unknown'],
      [{ data: [{}] }, 'unknown'],
      [{ data: [other], nextCursor: null }, 'unknown'],
    ] as const) {
      server.plugins = inventory
      const capability = client.computerUseCapability(runtimeId)
      expect(server.last()).toMatchObject({ method: 'experimentalFeature/list', params: { threadId: 't1' } })
      server.send({ id: server.last()?.id, result })
      expect(await capability).toBe(expected)
    }
  })

  it('checks live Computer Use tools for delegated threads even when both plugins are installed', async () => {
    const { client, servers } = fixture()
    const { runtimeId } = await client.startThread({ cwd, threadSource: 'subagent' })
    const server = servers[0]
    server.hold.add('experimentalFeature/list')
    server.plugins = { marketplaces: [{ plugins: ['computer-use', 'unified-computer-use'].map(name => ({
      id: `${name}@openai-bundled`, installed: true, enabled: true,
    })) }] }
    const check = () => {
      const result = client.computerUseCapability(runtimeId)
      server.send({ id: server.last()?.id, result: { data: [{ name: 'computer_use', enabled: true }] } })
      return result
    }
    expect(await check()).toBe('unavailable')
    const failed = { runtimeStatus: 'failed', tools: {}, toolsError: 'MCP startup failed: The system cannot find the path specified. (os error 3)' }
    for (const name of ['node_repl', 'cua_repl']) {
      server.runtimeStatus.set(name, { data: [{ name, ...failed }], nextCursor: null })
    }
    expect(await check()).toBe('unavailable')
    for (const [status, expected] of [
      [{ runtimeStatus: 'connected', tools: { js: { name: 'js' } } }, 'available'],
      [{ runtimeStatus: 'connected', tools: { js_reset: { name: 'js_reset' } } }, 'unavailable'],
      [{ runtimeStatus: 'disabled', tools: {} }, 'denied'],
      [{ runtimeStatus: 'authenticationRequired', tools: {} }, 'denied'],
      [{ runtimeStatus: 'starting', tools: {} }, 'unknown'],
      [{ runtimeStatus: 'connected', tools: {}, toolsError: 'catalog failed' }, 'unknown'],
      [{ runtimeStatus: 'failed' }, 'unknown'],
    ] as const) {
      server.runtimeStatus.set('cua_repl', { data: [{ name: 'cua_repl', ...status }], nextCursor: null })
      expect(await check()).toBe(expected)
    }
    expect(server.frames.filter(frame => frame.method === 'mcpServerStatus/list').slice(0, 2).map(frame => frame.params)).toMatchObject([
      { threadId: 't1', serverName: 'node_repl' },
      { threadId: 't1', serverName: 'cua_repl' },
    ])
  })

  it('tags delegated threads and passes the parent turn only on their first turn', async () => {
    const { client, servers } = fixture()
    const child = await client.startThread({ cwd, threadSource: 'subagent', parentTurnId: 'parent', developerInstructions: 'Bounded task' })
    const server = servers[0]
    expect(server.last()?.params).toMatchObject({ threadSource: 'subagent', developerInstructions: 'Bounded task' })
    await client.sendCommand(child.runtimeId, prompt)
    expect(server.last()?.params?.parentTurnId).toBe('parent')
    expect(client.getActiveTurnId(child.runtimeId)).toBe(turn.id)
    server.notify('turn/completed', { threadId: 't1', turn: { ...turn, status: 'completed' } })
    expect(client.getActiveTurnId(child.runtimeId)).toBeUndefined()
    await client.sendCommand(child.runtimeId, prompt)
    expect(server.last()).toMatchObject({ method: 'turn/start' })
    expect(server.last()?.params).not.toHaveProperty('parentTurnId')
  })

  it('honors configured executable and environment precedence without a shell', () => {
    vi.stubEnv('CODEX_BINARY', process.execPath)
    expect(resolveCodexExecutable()).toBe(process.execPath)
    expect(() => resolveCodexExecutable('missing/invalid-codex')).toThrow('not found')
  })

  it('initializes once, routes concurrent threads independently, forks, lists and unsubscribes', async () => {
    const { client, spawn, events, servers } = fixture()
    const [a, b] = await Promise.all([client.startThread({ cwd, model }), client.resumeThread('saved', { cwd })])
    expect(spawn).toHaveBeenCalledExactlyOnceWith('codex', ['app-server'], {
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
      env: expect.objectContaining({ NO_PROXY: expect.stringContaining('127.0.0.1') }),
    })
    const server = servers[0]
    expect(server.frames.slice(0, 2)).toEqual([
      { id: 1, method: 'initialize', params: { clientInfo: { name: 'apex', title: 'Apex Desktop', version: '1.2.3' }, capabilities: { experimentalApi: true } } },
      { method: 'initialized' },
    ])
    expect([a.runtimeId, b.runtimeId]).toEqual(['codex:t1', 'codex:saved'])
    await Promise.all([client.sendCommand(a.runtimeId, prompt), client.sendCommand(b.runtimeId, prompt)])
    expect(events.map((e) => [e.runtimeId, e.event.type])).toEqual([
      ['codex:t1', 'agent_start'],
      ['codex:t1', 'turn_start'],
      ['codex:saved', 'agent_start'],
      ['codex:saved', 'turn_start'],
    ])
    expect((await client.forkThread('saved', { cwd })).runtimeId).toBe('codex:t2')
    expect(await client.listThreads()).toEqual([{ id: 't1', cwd }, { id: 'older', cwd }])
    expect(server.last()).toMatchObject({ method: 'thread/list', params: { limit: 50 } })
    const history = await client.readThread('t1')
    expect(server.last()).toMatchObject({ method: 'thread/read', params: { threadId: 't1', includeTurns: true } })
    expect(history.map((message) => message.parts[0])).toMatchObject([
      { type: 'text', text: 'Question' }, { type: 'thinking', text: 'Plan' },
      { type: 'toolCall', name: 'commandExecution' }, { type: 'toolResult', text: cwd },
      { type: 'toolCall', name: 'fileChange' }, { type: 'toolResult', text: expect.stringContaining('+b') },
      { type: 'toolCall', name: 'apex/status' }, { type: 'toolResult', text: '{"ok":true}' },
      { type: 'toolCall', name: 'capture' }, { type: 'toolResult', text: 'Preview', images: [{ type: 'image', data: 'YQ==', mimeType: 'image/png' }] },
      { type: 'text', text: 'Answer' },
    ])
    expect(await client.stopThread(a.runtimeId)).toBe(true)
    expect(server.last()).toMatchObject({ method: 'thread/unsubscribe', params: { threadId: 't1' } })
    expect(client.snapshot.context.activeThreads).toBe(2)
    expect(client.listRuntimes().map((r) => r.runtimeId)).toEqual(['codex:saved', 'codex:t2'])
    expect(server.kill).not.toHaveBeenCalled()
  })

  it('frames split UTF-8 and emits text, reasoning, context and terminal events in order', async () => {
    const { client, events, servers } = fixture()
    const { runtimeId } = await client.startThread({ cwd })
    await client.sendCommand(runtimeId, prompt)
    const server = servers[0]
    const line = Buffer.from(`${JSON.stringify({ method: 'item/agentMessage/delta', params: { ...ref, delta: '🦀' } })}\n`)
    const split = line.indexOf('🦀') + 1
    server.stdout.write(line.subarray(0, split))
    server.stdout.write(line.subarray(split))
    for (const suffix of ['textDelta', 'summaryTextDelta']) server.notify(`item/reasoning/${suffix}`, { ...ref, delta: 'thinking' })
    server.notify('item/agentMessage/delta', { ...ref, delta: 42 })
    server.notify('item/agentMessage/delta', { ...ref, threadId: 'unknown', delta: 'wrong' })
    server.notify('thread/tokenUsage/updated', { ...ref, tokenUsage: { last: { totalTokens: 250 }, modelContextWindow: 1000 } })
    server.notify('turn/completed', { threadId: 't1', turn: { ...turn, status: 'completed' } })
    const usage = { tokens: 250, contextWindow: 1000, percent: 25 }
    expect(events.slice(2).map((e) => e.event)).toEqual([
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '🦀' } },
      ...Array.from({ length: 2 }, () => ({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'thinking' } })),
      { type: 'context_usage', contextUsage: usage },
      { type: 'message_end', message: { role: 'assistant', stopReason: 'stop' } },
      { type: 'agent_end', stopReason: 'stop' },
    ])
    expect(client.listRuntimes()[0]).toMatchObject({ isStreaming: false, contextUsage: usage })
  })

  it('accumulates command output for the replacing reducer and translates file patches and failures', async () => {
    const { client, events, servers } = fixture()
    await client.startThread({ cwd })
    const server = servers[0]
    const command = { type: 'commandExecution', command: 'npm test', id: 'item1', cwd, status: 'inProgress' }
    server.notify('item/started', { ...ref, item: command })
    for (const delta of ['a', 'b']) server.notify('item/commandExecution/outputDelta', { ...ref, delta })
    server.notify('item/completed', { ...ref, item: { ...command, exitCode: 1, status: 'failed', aggregatedOutput: 'ab!' } })
    const changes = [{ path: 'a.ts', diff: '+new' }]
    const file = { type: 'fileChange', id: 'item2', changes, status: 'inProgress' }
    server.notify('item/started', { ...ref, item: file })
    server.notify('item/fileChange/outputDelta', { ...ref, itemId: file.id, delta: 'editing' })
    server.notify('item/fileChange/patchUpdated', { ...ref, itemId: file.id, changes })
    server.notify('item/completed', { ...ref, item: { ...file, status: 'completed' } })
    const content = (text: string) => ({ content: [{ type: 'text', text }] })
    expect(events.map((e) => e.event)).toMatchObject([
      { type: 'tool_execution_start', toolName: 'commandExecution', toolCallId: 'item1', args: { command: 'npm test' } },
      { type: 'tool_execution_update', partialResult: content('a') },
      { partialResult: content('ab') },
      { type: 'tool_execution_end', isError: true, result: content('ab!') },
      { type: 'tool_execution_start', toolName: 'fileChange', toolCallId: 'item2' },
      { partialResult: content('editing') },
      { partialResult: content('a.ts\n+new') },
      { type: 'tool_execution_end', isError: false, result: content('a.ts\n+new') },
    ])
  })

  it('binds single-use approvals to their runtime and preserves string and numeric server IDs', async () => {
    const { client, events, servers } = fixture()
    const { runtimeId } = await client.startThread({ cwd })
    await client.startThread({ cwd })
    await client.sendCommand(runtimeId, prompt)
    const server = servers[0]
    server.send({ id: 1, method: 'item/commandExecution/requestApproval', params: { ...ref, command: 'npm test' } })
    const event = events.at(-1)?.event
    expect(event).toMatchObject({ type: 'extension_ui_request', method: 'confirm', message: expect.stringContaining('npm test') })
    const id = String(event?.id)
    await expect(client.sendCommand('codex:t2', { type: 'extension_ui_response', id, confirmed: true })).rejects.toThrow('Unknown Codex approval')
    expect(client.respondToDialog(id, true)).toBe(true)
    expect(client.respondToDialog(id, false)).toBe(false)
    expect(server.last()).toEqual({ id: 1, result: { decision: 'accept' } })
    server.send({ id: '1', method: 'item/fileChange/requestApproval', params: { ...ref, grantRoot: cwd } })
    await client.sendCommand(runtimeId, { type: 'extension_ui_response', id: events.at(-1)?.event.id, cancelled: true })
    expect(server.last()).toEqual({ id: '1', result: { decision: 'decline' } })
  })

  it('projects permissions onto a one-turn grant and rejects stale confirmations', async () => {
    const { client, events, servers } = fixture()
    const { runtimeId } = await client.startThread({ cwd })
    await client.sendCommand(runtimeId, prompt)
    const params = { ...ref, cwd, permissions: { network: { enabled: true, unknown: true }, fileSystem: null } }
    servers[0].send({ method: 'item/permissions/requestApproval', id: 'grant', params })
    expect(client.respondToDialog(String(events.at(-1)?.event.id), true)).toBe(true)
    expect(servers[0].last()).toEqual({ id: 'grant', result: { permissions: { network: { enabled: true } }, scope: 'turn' } })
    servers[0].send({ method: 'item/permissions/requestApproval', id: 'expired', params })
    servers[0].notify('serverRequest/resolved', { threadId: ref.threadId, requestId: 'expired' })
    expect(client.respondToDialog(String(events.at(-1)?.event.id), true)).toBe(false)
  })

  it('auto-approves commands only for the active Full access turn with Apex MCP enabled', async () => {
    const { client, events, servers } = fixture()
    const mcpServers = { apex: { url: 'http://127.0.0.1:4321/mcp' } }
    const { runtimeId } = await client.startThread({ cwd, permissionMode: 'full', mcpServers })
    await client.sendCommand(runtimeId, prompt)
    const server = servers[0]
    const method = 'item/commandExecution/requestApproval'
    const params = { ...ref, cwd, command: 'Remove-Item -LiteralPath $target -Recurse -Force' }
    server.send({ id: 'cleanup', method, params })
    expect(server.last()).toEqual({ id: 'cleanup', result: { decision: 'accept' } })
    for (const [id, overrides] of Object.entries({
      stale: { turnId: 'previous' },
      unknown: { threadId: 'unknown' },
      empty: { command: null },
      network: { networkApprovalContext: { host: 'example.org', protocol: 'https' } },
    })) {
      server.send({ id, method, params: { ...params, ...overrides } })
      expect(server.last()).toEqual({ id, result: { decision: 'decline' } })
    }
    server.notify('turn/completed', { threadId: ref.threadId, turn: { ...turn, status: 'completed' } })
    server.send({ id: 'late', method, params })
    expect(server.last()).toEqual({ id: 'late', result: { decision: 'decline' } })
    expect(events.some(({ event }) => event.type === 'extension_ui_request')).toBe(false)
  })

  it.each(['read-only', 'workspace-write'] as const)('does not grant command approval under never with a %s sandbox', async (sandbox) => {
    const server = new Server()
    const client = new CodexAppServerClient({ spawn: () => server, onEvent: vi.fn(), approvalPolicy: 'never', sandbox })
    clients.push(client)
    const { runtimeId } = await client.startThread({ cwd })
    await client.sendCommand(runtimeId, prompt)
    server.send({ id: 1, method: 'item/commandExecution/requestApproval', params: { ...ref, command: 'npm test' } })
    expect(server.last()).toEqual({ id: 1, result: { decision: 'decline' } })
  })

  it('passes never to Codex and declines unexpected file change approvals', async () => {
    const { client, servers } = fixture('never')
    const { runtimeId } = await client.startThread({ cwd })
    expect(servers[0].last()?.params?.approvalPolicy).toBe('never')
    servers[0].hold.add('turn/start')
    const starting = client.sendCommand(runtimeId, prompt)
    await vi.waitFor(() => expect(servers[0].last()?.method).toBe('turn/start'))
    await expect(client.sendCommand(runtimeId, { type: 'set_permission_mode', mode: 'supervised' })).rejects.toThrow('finish')
    await expect(client.resumeThread('t1', { cwd, permissionMode: 'supervised' })).rejects.toThrow('finish')
    servers[0].send({ id: servers[0].last()?.id, result: { turn } })
    await starting
    servers[0].send({ id: 0, method: 'item/fileChange/requestApproval', params: ref })
    expect(servers[0].last()).toEqual({ id: 0, result: { decision: 'decline' } })
  })

  it('sets next-turn settings and steers and interrupts only the current turn', async () => {
    const { client, servers } = fixture()
    const { runtimeId } = await client.startThread({ cwd })
    await client.sendCommand(runtimeId, { type: 'set_model', modelId: 'other' })
    await client.sendCommand(runtimeId, { type: 'set_thinking_level', level: 'off' })
    await client.sendCommand(runtimeId, { type: 'set_service_tier', serviceTier: 'priority' })
    await client.sendCommand(runtimeId, prompt)
    expect(servers[0].last()).toMatchObject({
      method: 'turn/start',
      params: { threadId: 't1', model: 'other', effort: 'none', serviceTier: 'priority', input: [{ type: 'text', text: 'Hello', text_elements: [] }] },
    })
    await client.sendCommand(runtimeId, { type: 'steer', message: 'change' })
    expect(servers[0].last()).toMatchObject({ method: 'turn/steer', params: { expectedTurnId: turn.id, threadId: 't1' } })
    await client.sendCommand(runtimeId, { type: 'abort' })
    expect(servers[0].last()).toMatchObject({ method: 'turn/interrupt', params: { turnId: turn.id, threadId: 't1' } })
  })

  it('rejects outstanding calls, restarts once, resumes without replay and ignores stale child frames', async () => {
    let enabled = true
    const { client, servers, events } = fixture('on-request', () => enabled)
    const { runtimeId } = await client.startThread({ cwd })
    expect(servers[0].last()?.params?.config).toEqual({ 'features.async_compaction': true })
    enabled = false
    await client.sendCommand(runtimeId, prompt)
    const old = servers[0]
    old.hold.add('model/list')
    const pending = client.listModels()
    await vi.waitFor(() => expect(old.last()?.method).toBe('model/list'))
    old.emit('exit', 1)
    await expect(pending).rejects.toThrow('Codex exited')
    expect(events.at(-1)?.event.type).toBe('agent_end')
    await client.listThreads()
    expect(servers).toHaveLength(2)
    expect(servers[1].frames.map((f) => f.method)).toEqual(['initialize', 'initialized', 'thread/resume', 'thread/list', 'thread/list'])
    expect(servers[1].frames[2].params?.sandbox).toBe('workspace-write')
    expect(servers[1].frames[2].params?.config).toEqual({ 'features.async_compaction': false })
    old.notify('turn/started', { threadId: 't1', turn })
    expect(client.listRuntimes()[0].isStreaming).toBe(false)
    client.dispose()
    expect(servers[1].kill).toHaveBeenCalledOnce()
    expect(client.snapshot.value).toBe('stopped')
  })

  it('bounds startup retries and cancels pending work on disposal', async () => {
    const spawn = vi.fn(() => {
      throw new Error('unavailable')
    })
    const failed = new CodexAppServerClient({ spawn, backoffMs: 1, onEvent: vi.fn() })
    clients.push(failed)
    await expect(failed.listModels()).rejects.toThrow('unavailable')
    expect(failed.snapshot.value).toBe('failed')
    expect(spawn).toHaveBeenCalledTimes(5)
    const { client, servers } = fixture()
    await client.startThread({ cwd })
    servers[0].hold.add('model/list')
    const pending = client.listModels()
    await vi.waitFor(() => expect(servers[0].last()?.method).toBe('model/list'))
    client.dispose()
    await expect(pending).rejects.toThrow('disposed')
    await expect(client.listModels()).rejects.toThrow('disposed')
  })

  it('maps paged model capabilities and drops hidden and unsupported values', async () => {
    const { client, servers } = fixture()
    const catalog = await client.listModels()
    expect(servers[0].last()?.params).toEqual({ cursor: 'more' })
    expect(catalog.models).toMatchObject([{ key: `codex/${model}`, id: model, name: 'Astra', availableThinkingLevels: ['off', 'high', 'xhigh'], fastModeSupported: true, input: ['text', 'image'] }])
    expect(catalog.providers[0].availableModelCount).toBe(1)
  })

  it('pairs MCP task receipts and keeps spawned Codex children running until wait reports completion', () => {
    const spawn = { receiverThreadIds: ['child'], model, reasoningEffort: 'high' }
    const parts = [
      { type: 'toolCall' as const, id: 'm', name: 'apex/apex_delegate_task', args: { task: 'check' } },
      { type: 'toolResult' as const, toolCallId: 'm', text: JSON.stringify({ content: [{ text: JSON.stringify({ taskId: 'task', status: 'running' }) }] }) },
      { type: 'toolCall' as const, id: 's', name: 'spawnAgent', args: { prompt: 'inspect' } },
      { type: 'toolResult' as const, toolCallId: 's', text: JSON.stringify(spawn) },
    ]
    expect(parseSpecialistRecords(parts)).toMatchObject([{ taskId: 'task', status: 'running' }, { sessionFile: 'native://codex/child', model, thinking: 'high', status: 'running' }])
    expect(parseSpecialistRecords([...parts,
      { type: 'toolCall', id: 'w', name: 'waitAgent' },
      { type: 'toolResult', toolCallId: 'w', text: JSON.stringify({ agentsStates: { child: { status: 'completed', message: 'done' } } }) },
    ])[1]).toMatchObject({ status: 'done', finalReport: 'done' })
  })

  it('retains a structured context overflow through the terminal event', async () => {
    const { client, servers, events } = fixture()
    const runtime = await client.startThread({ cwd, permissionMode: 'supervised' })
    expect(servers[0].last()?.params?.approvalPolicy).toBe('on-request')
    await client.sendCommand(runtime.runtimeId, prompt)
    servers[0].notify('error', { ...ref, willRetry: false, error: { message: 'too large', codexErrorInfo: 'contextWindowExceeded' } })
    servers[0].notify('turn/completed', { threadId: 't1', turn: { ...turn, status: 'failed' } })
    const failure = { stopReason: 'error', errorMessage: 'too large', contextWindowExceeded: true }
    expect(events.slice(-2).map(e => e.event)).toMatchObject([{ type: 'message_end', message: failure }, { type: 'agent_end', ...failure }])
  })

  it('rejects malformed wire messages and reports terminal errors once', () => {
    expect(() => decodeFrame('{"id":true,"result":{}}')).toThrow()
    expect(() => decodeFrame('{"jsonrpc":"1.0","id":1,"result":{}}')).toThrow()
    const params = { ...ref, willRetry: false, error: { message: 'failed' } }
    expect(translateCodexNotification({ method: 'error', params })).toEqual([{ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'failed' } }])
    expect(translateCodexNotification({ method: 'error', params: { ...params, willRetry: true } })).toEqual([])
    expect(translateCodexNotification({ method: 'turn/completed', params: { threadId: 't1', turn: { ...turn, status: 'failed' } } }, { errorReported: true })).toEqual([{ type: 'agent_end', stopReason: 'error', errorMessage: 'Codex turn failed' }])
  })

  it('forwards mcpServers config on thread/start, thread/resume, and thread/fork and preserves Windows cwd casing', async () => {
    const { client, servers } = fixture()
    const mcpServers = {
      apex: { url: 'http://127.0.0.1:4321/mcp', http_headers: { Authorization: 'Bearer tok-1' } },
    }
    const requestedCwd = process.platform === 'win32' ? cwd.toUpperCase() : cwd
    const started = await client.startThread({ cwd: requestedCwd, mcpServers })
    expect(servers[0].last()).toMatchObject({
      method: 'thread/start',
      params: {
        cwd: requestedCwd,
        sandbox: 'workspace-write',
        config: { mcp_servers: mcpServers, 'features.async_compaction': true },
      },
    })
    expect(started.cwd).toBe(requestedCwd)

    await client.resumeThread('saved-mcp', { cwd, mcpServers, permissionMode: 'full' })
    expect(servers[0].last()).toMatchObject({
      method: 'thread/resume',
      params: { threadId: 'saved-mcp', sandbox: 'danger-full-access', config: { mcp_servers: mcpServers, 'features.async_compaction': true } },
    })

    await client.forkThread('saved-mcp', { cwd, mcpServers })
    expect(servers[0].last()).toMatchObject({
      method: 'thread/fork',
      params: { threadId: 'saved-mcp', sandbox: 'workspace-write', config: { mcp_servers: mcpServers, 'features.async_compaction': true } },
    })

    expect(normalizeCodexRuntimeCwd('C:\\Users\\Dev\\Repo', 'c:\\users\\dev\\repo', 'win32')).toBe('C:\\Users\\Dev\\Repo')
    expect(normalizeCodexRuntimeCwd('C:\\Users\\Dev\\Repo', 'D:\\Other\\Repo', 'win32')).toBe('D:\\Other\\Repo')
    expect(normalizeCodexRuntimeCwd('/Users/Dev/Repo', '/users/dev/repo', 'linux')).toBe('/users/dev/repo')
  })

  it('auto-approves only recognized read-only Apex tools in supervised mode', async () => {
    const { client, events, servers } = fixture()
    const { runtimeId } = await client.startThread({ cwd, permissionMode: 'supervised' })
    await client.sendCommand(runtimeId, prompt)
    const server = servers[0]
    const request = (serverName: string, toolName: string) => server.send({
      id: toolName, method: 'mcpServer/elicitation/request', params: { ...ref, serverName, toolName, mode: 'form' },
    })
    for (const tool of [
      'apex_read_thread', 'apex_mcp_list_servers', 'apex_mcp_search', 'apex_mcp_describe', 'apex_task_status', 'apex_task_wait',
      'apex_orchestrator_capabilities', 'apex_editor_context', 'apex_editor_read', 'apex_editor_diagnostics', 'apex_git_status',
      'apex_git_diff', 'apex_browser_tabs', 'apex_browser_read_page', 'apex_browser_screenshot', 'apex_design_list',
      'apex_design_status', 'apex_terminal_read', 'apex_desktop_ui_get',
    ]) {
      request('apex', tool)
      expect(server.last()).toMatchObject({ id: tool, result: { action: 'accept' } })
    }
    for (const [serverName, tool] of [['apex', 'apex_mcp_list'], ['apex', 'apex_desktop_ui_set'], ['third-party', 'apex_git_diff']]) {
      request(serverName, tool)
      expect(events.at(-1)?.event).toMatchObject({ type: 'extension_ui_request', method: 'confirm', title: `Allow ${serverName}/${tool}?` })
      client.respondToDialog(String(events.at(-1)?.event.id), false)
      expect(server.last()).toMatchObject({ id: tool, result: { action: 'cancel' } })
    }
  })

  it('auto-approves Apex MCP elicitations and tool approval user-input prompts under never policy without approving third-party servers', async () => {
    const { client, servers } = fixture('never')
    const mcpServers = { apex: { url: 'http://127.0.0.1:4321/mcp', default_tools_approval_mode: 'approve' } }
    await client.startThread({ cwd, mcpServers })
    expect(servers[0].last()).toMatchObject({
      method: 'thread/start',
      params: {
        sandbox: 'danger-full-access',
        approvalPolicy: {
          granular: {
            sandbox_approval: false,
            rules: false,
            skill_approval: false,
            request_permissions: false,
            mcp_elicitations: true,
          },
        },
      },
    })

    servers[0].send({ id: 'elicit-apex', method: 'mcpServer/elicitation/request', params: { threadId: 't1', turnId: 'u1', serverName: 'apex', mode: 'form', message: 'Allow apex_delegate_task?' } })
    servers[0].send({ id: 'elicit-other', method: 'mcpServer/elicitation/request', params: { threadId: 't1', turnId: 'u1', serverName: 'third-party', mode: 'form', message: 'Allow?' } })
    servers[0].send({
      id: 'input-mcp',
      method: 'item/tool/requestUserInput',
      params: { threadId: 't1', turnId: 'u1', questions: [{ id: 'mcp_tool_call_approval_1', options: [{ label: 'Allow' }, { label: 'Deny' }] }] },
    })
    await Promise.resolve()

    expect(servers[0].frames).toContainEqual({ id: 'elicit-apex', result: { action: 'accept', content: {}, _meta: null } })
    expect(servers[0].frames).toContainEqual({ id: 'elicit-other', result: { action: 'cancel', content: null, _meta: null } })
    expect(servers[0].frames).toContainEqual({ id: 'input-mcp', result: { answers: { mcp_tool_call_approval_1: { answers: ['Allow'] } } } })
  })
})

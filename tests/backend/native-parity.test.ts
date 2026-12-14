import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import type { ApexEventEnvelope, RuntimeInfo, TranscriptMessage } from 'apex-core/types/api'
import * as S from 'effect/Schema'
import { afterEach, expect, it, vi } from 'vitest'
import { AntigravityAcpClient } from '../../apps/desktop/electron/main/native-harnesses/antigravity-acp'
import { CodexAppServerClient, type ThreadOptions } from '../../apps/desktop/electron/main/native-harnesses/codex-app-server'
import { buildThreadContinuityPrompt, buildThreadContinuityPromptWithMeta, isContextOverflowError } from '../../apps/desktop/electron/main/native-harnesses/continuity'
import { NativeHarnessManager } from '../../apps/desktop/electron/main/native-harnesses/manager'
import { NativeDelegationRegistry } from '../../apps/desktop/electron/main/native-harnesses/orchestration'

const cwd = process.cwd()
const cleanup: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const close of cleanup.splice(0)) await close() })

it('reports omitted indices and preserves the original request and wrapper', () => {
  const history: TranscriptMessage[] = ['one', 'two', 'three'].map((text, timestamp) => ({ id: text, timestamp, role: 'user', parts: [{ type: 'text', text }] }))
  const meta = buildThreadContinuityPromptWithMeta(history, '$run', { maxChars: 11 })
  expect(meta).toMatchObject({ omittedCount: 2, totalCount: 3, prompt: buildThreadContinuityPrompt(history, '$run', { maxChars: 11 }) })
  expect(meta.prompt).toContain('Earlier turns (indices 0..1) were omitted for brevity. Call apex_read_thread(fromTurn: 0, toTurn: 1) for earlier history.')
  expect(meta.prompt).toContain('User: three\n\n[Current Request]\n$run')
  expect(buildThreadContinuityPrompt(history, 'next')).not.toContain('omitted')
  expect(buildThreadContinuityPromptWithMeta([], 'next')).toEqual({ prompt: 'next', omittedCount: 0, totalCount: 0 })
})

it('distinguishes context errors from availability and quota failures', () => {
  for (const message of ['context_length_exceeded', 'maximum context length', 'CONTEXT WINDOW', 'prompt is too long', 'input is too long', 'token limit', 'exceeds the maximum number of tokens', 'RESOURCE_EXHAUSTED: tokens']) {
    expect(isContextOverflowError(new Error(message))).toBe(true)
  }
  expect(isContextOverflowError({ code: 'RESOURCE_EXHAUSTED', message: 'context' })).toBe(true)
  for (const error of [null, 'RESOURCE_EXHAUSTED: quota', new Error('network'), 'token expired']) expect(isContextOverflowError(error)).toBe(false)
})

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'apex-parity-'))
  const running = new Map<string, RuntimeInfo>()
  let sequence = 0
  const startThread = vi.fn(async ({ threadId }: ThreadOptions) => {
    const sessionId = threadId ?? `t${++sequence}`
    const row: RuntimeInfo = { harness: 'native', runtimeId: `codex:${sessionId}`, sessionId, cwd, isStreaming: false, permissionMode: 'full' }
    running.set(row.runtimeId, row)
    return row
  })
  const sendCommand = vi.fn(async (id: string, command: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const row = running.get(id)
    if (!row) throw new Error('Unknown thread')
    if (command.mode === 'supervised' || command.mode === 'full') row.permissionMode = command.mode
    return { success: true }
  })
  const stopThread = vi.fn(async (id: string) => running.delete(id))
  const manager = new NativeHarnessManager({
    authorizeCwd: async path => path, sessionStorePath: join(dir, 'sessions.json'),
    codexClient: { startThread, sendCommand, stopThread, listRuntimes: () => [...running.values()], dispose: vi.fn() } as unknown as CodexAppServerClient,
  })
  cleanup.push(async () => { await manager.dispose(); rmSync(dir, { recursive: true, force: true }) })
  const { runtimeId, sessionFile } = await manager.start({ cwd, engine: 'codex-app-server' })
  const prompt = (message: string) => manager.command(runtimeId, { type: 'prompt', message })
  return { manager, prompt, runtimeId, sessionFile: sessionFile!, sendCommand, startThread, stopThread }
}

it.each(['throw', 'reject'])('reseats a %s overflow once without changing listeners or duplicating transcript rows', async failure => {
  const { prompt, manager, runtimeId, sessionFile, sendCommand, startThread, stopThread } = await fixture()
  await prompt('old')
  await prompt('x'.repeat(30_000))
  await manager.command(runtimeId, { type: 'set_permission_mode', mode: 'supervised' })
  if (failure === 'throw') sendCommand.mockRejectedValueOnce(new Error('context_length_exceeded'))
  else sendCommand.mockResolvedValueOnce({ success: false, error: 'maximum context length' })
  expect(await prompt('next')).toMatchObject({ success: true })
  expect(stopThread).toHaveBeenCalledWith(runtimeId)
  expect(startThread).toHaveBeenLastCalledWith(expect.objectContaining({ threadId: undefined, cwd }))
  const retry = sendCommand.mock.calls.at(-1)!
  expect(retry[0]).toBe('codex:t2')
  expect(retry[1].message).toMatch(/apex_read_thread[\s\S]*\[Current Request\]\nnext$/)
  expect(String(retry[1].message).length).toBeLessThan(16_500)
  expect(manager.list()).toMatchObject([{ runtimeId, sessionFile, permissionMode: 'supervised' }])
  const listener = vi.fn()
  manager.subscribe(listener)
  manager['forwardEvent']({ runtimeId: 'codex:t2', event: { type: 'agent_end' } })
  expect(listener).toHaveBeenCalledWith(expect.objectContaining({ runtimeId }))
  expect(await manager.readSession(sessionFile)).toHaveLength(3)
  await prompt('after')
  expect(sendCommand).toHaveBeenLastCalledWith('codex:t2', { type: 'prompt', message: 'after' })
  await manager.stop(runtimeId)
  expect(stopThread).toHaveBeenLastCalledWith('codex:t2')
})

it.each(['error', 'aborted'])('does not advance the replay cursor after a nested %s and a bare terminal event', async stopReason => {
  const { manager, prompt, runtimeId, sessionFile, sendCommand } = await fixture()
  await prompt('committed')
  manager['forwardEvent']({ runtimeId, event: { type: 'agent_end' } })
  await prompt('unsynced')
  manager['forwardEvent']({ runtimeId, event: { type: 'message_end', message: { role: 'assistant', stopReason } } })
  manager['forwardEvent']({ runtimeId, event: { type: 'agent_end' } })
  await manager.stop(runtimeId)
  await manager.resumeSession(cwd, sessionFile)
  await prompt('next')
  expect(sendCommand.mock.calls.at(-1)?.[1].message).toContain('User: unsynced')
  expect(sendCommand.mock.calls.at(-1)?.[1].message).not.toContain('User: committed')
})

it('persists admitted steering and follow-ups but not refused messages', async () => {
  const { manager, runtimeId, sessionFile, sendCommand } = await fixture()
  for (const type of ['prompt', 'steer', 'follow_up']) {
    sendCommand.mockResolvedValueOnce({ accepted: false })
    expect(await manager.command(runtimeId, { type, message: 'rejected' })).toMatchObject({ success: false })
    await manager.command(runtimeId, { type, message: type })
  }
  expect(await manager.readSession(sessionFile)).toMatchObject(['prompt', 'steer', 'follow_up'].map(text => ({ role: 'user', parts: [{ text }] })))
})

it('reseats a late Codex overflow exactly once without re-admitting the prompt', async () => {
  const { manager, prompt, runtimeId, sessionFile, sendCommand, startThread } = await fixture()
  await prompt('history')
  manager['forwardEvent']({ runtimeId, event: { type: 'agent_end' } })
  await prompt('retry me')
  const failure = { stopReason: 'error', errorMessage: 'context_length_exceeded' }
  manager['forwardEvent']({ runtimeId, event: { type: 'message_end', message: { role: 'assistant', ...failure } } })
  manager['forwardEvent']({ runtimeId, event: { type: 'agent_end', ...failure } })
  await vi.waitFor(() => expect(sendCommand).toHaveBeenLastCalledWith('codex:t2', expect.objectContaining({ message: expect.stringContaining('[Current Request]\nretry me') })))
  manager['forwardEvent']({ runtimeId: 'codex:t2', event: { type: 'agent_end', ...failure } })
  expect(startThread).toHaveBeenCalledTimes(2)
  expect((await manager.readSession(sessionFile)).filter(row => row.role === 'user')).toHaveLength(2)
})

it('does not loop on repeated overflow or retry without prior history', async () => {
  const { prompt, sendCommand, startThread } = await fixture()
  sendCommand.mockRejectedValue(new Error('input is too long'))
  await expect(prompt('first')).rejects.toThrow('too long')
  sendCommand.mockResolvedValueOnce({ success: true })
  await prompt('admitted')
  await expect(prompt('second')).rejects.toThrow('too long')
  expect(sendCommand).toHaveBeenCalledTimes(4)
  expect(startThread).toHaveBeenCalledTimes(2)
})

it('binds history to the current tenant, validates paging and returns absolute indices', async () => {
  const { prompt, startThread } = await fixture()
  await prompt('one'); await prompt('two'); await prompt('TWO again')
  const apex = startThread.mock.calls[0][0].mcpServers!.apex
  const rpc = async (method: string, args = {}) => (await fetch(apex.url, {
    method: 'POST', headers: apex.http_headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { name: 'apex_read_thread', arguments: args } }),
  })).json()
  expect((await rpc('tools/list')).result.tools[5]).toMatchObject({ name: 'apex_read_thread', annotations: { readOnlyHint: true } })
  expect((await rpc('tools/call', { offset: 1, limit: 1, query: 'again' })).result.content[0].text).toBe(JSON.stringify({
    totalMessages: 3, returnedStart: 2, returnedCount: 1, messages: [{ index: 2, role: 'user', text: 'TWO again', tools: [] }],
  }))
  expect((await rpc('tools/call', { fromTurn: 1, toTurn: 1 })).result.content[0].text).toContain('"returnedStart":1,"returnedCount":1')
  for (const args of [{ fromTurn: 2, toTurn: 1 }, { threadFile: 'native://codex/other' }, { offset: -1 }, { limit: 0 }, { limit: 51 }, { query: 1 }]) expect(await rpc('tools/call', args)).toMatchObject({ error: { code: -32602 } })
})

it('advertises engine commands and clears just the backend binding, including on reopen', async () => {
  const { manager, prompt, runtimeId, sendCommand, sessionFile, startThread } = await fixture()
  for (const [id, names] of [[runtimeId, ['compact', 'plan', 'clear']], ['antigravity:a', ['compact', 'plan', 'clear', 'goal']]] as const) {
    expect(await manager.command(id, { type: 'get_commands' })).toMatchObject({ data: { commands: names.map(name => ({ name, source: 'runtime' })) } })
  }
  await prompt('/plan investigate')
  expect(sendCommand).toHaveBeenLastCalledWith(runtimeId, { type: 'prompt', message: expect.stringMatching(/^\[Plan Mode\].*Do not modify files\.\n\ninvestigate$/) })
  await prompt('/goal ship')
  expect(sendCommand).toHaveBeenLastCalledWith(runtimeId, { type: 'prompt', message: expect.stringContaining('[Goal]') })
  await prompt('/compact')
  expect(sendCommand).toHaveBeenLastCalledWith(runtimeId, { type: 'compact' })
  expect(await prompt('/clear')).toMatchObject({ success: true, cleared: true, data: { disposition: 'handled' } })
  await prompt('new')
  expect(sendCommand).toHaveBeenLastCalledWith('codex:t2', { type: 'prompt', message: 'new' })
  expect(await manager.readSession(sessionFile)).toHaveLength(3)
  await manager.stop(runtimeId)
  await manager.start({ cwd, engine: 'codex-app-server', threadFile: sessionFile })
  expect(startThread).toHaveBeenLastCalledWith(expect.objectContaining({ threadId: 't2' }))
})

it('steers a running child, then waits for a resumed turn on exactly the same child thread', async () => {
  const listeners = new Set<(event: ApexEventEnvelope) => void>()
  const startChild = vi.fn(async (): Promise<RuntimeInfo> => ({ harness: 'native', runtimeId: 'codex:child', cwd, isStreaming: false, sessionFile: 'native://codex/child' }))
  const sendPrompt = vi.fn(async () => ({ success: true }))
  const sendCommand = vi.fn(async () => ({ accepted: true }))
  const registry = new NativeDelegationRegistry({ startChild, sendCommand, sendPrompt, stopChild: async () => {}, getCapabilities: async () => ({ providers: [] }),
    subscribeEvents: listener => { listeners.add(listener); return () => listeners.delete(listener) },
  })
  cleanup.push(() => registry.dispose())
  const finish = () => listeners.forEach(fn => fn({ runtimeId: 'codex:child', event: { type: 'agent_end' } }))
  expect(await registry.sendMessage('missing', 'no')).toMatchObject({ ok: false, status: 'not_found' })
  const parent = { cwd, engine: 'codex-app-server' as const, threadFile: 'native://codex/parent' }
  const { taskId } = await registry.delegate(parent, { task: 'review', model: 'codex/gpt-6.3-astra', role: 'reviewer', wait: false })
  expect(registry.status(taskId, { ...parent })).toMatchObject({ status: 'running' })
  expect(await registry.sendMessage(taskId, 'wrong', { parentThreadFile: 'native://codex/other' })).toMatchObject({ ok: false })
  expect(await registry.sendMessage(taskId, 'wrong', { childThreadFile: 'native://codex/other' })).toMatchObject({ ok: false })
  expect(sendCommand).not.toHaveBeenCalled()
  expect(await registry.sendMessage(taskId, 'focus', { parentThreadFile: parent.threadFile, childThreadFile: 'native://codex/child' })).toEqual({ ok: true, status: 'steered' })
  expect(sendCommand).toHaveBeenCalledWith('codex:child', { type: 'steer', message: 'focus' })
  sendCommand.mockResolvedValueOnce({ accepted: false })
  await registry.sendMessage(taskId, 'idle')
  expect(sendPrompt).toHaveBeenLastCalledWith('codex:child', 'idle')
  finish()
  const sent = registry.sendMessage(taskId, 'again')
  await vi.waitFor(() => expect(sendPrompt).toHaveBeenLastCalledWith('codex:child', 'again'))
  expect(startChild).toHaveBeenLastCalledWith(expect.objectContaining({ cwd, threadFile: 'native://codex/child', model: 'codex/gpt-6.3-astra' }))
  expect(registry.status(taskId)).toMatchObject({ role: 'reviewer', status: 'running' })
  finish()
  expect(await sent).toEqual({ ok: true, status: 'sent' })
  expect(registry.status(taskId)).toMatchObject({ status: 'completed' })
})

const decode = S.decodeUnknownSync(S.fromJsonString(S.Struct({ id: S.optional(S.Union([S.Number, S.String])), method: S.optional(S.String), params: S.optional(S.Record(S.String, S.Unknown)), result: S.optional(S.Unknown) })))
function transport(respond: (method: string) => unknown) {
  const stdin = new PassThrough(), stdout = new PassThrough()
  const frames: ReturnType<typeof decode>[] = []
  const send = (frame: object) => stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`)
  stdin.on('data', (chunk: Buffer) => {
    const frame = decode(chunk.toString())
    frames.push(frame)
    if (frame.method && frame.id !== undefined) send({ id: frame.id, result: respond(frame.method) })
  })
  const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr: new PassThrough(), kill: () => true, exited: new Promise<never>(() => {}), terminate: () => {} })
  return { child, send, frames }
}

it('uses Codex compact RPC, scoped approval overrides, Apex auto-approval and interactive answers', async () => {
  let count = 0
  const { child, send, frames } = transport(method => {
    if (method === 'initialize') return { userAgent: 'codex/test' }
    if (method === 'thread/start') return { thread: { id: `t${++count}`, cwd }, model: 'gpt-6.3-astra' }
    if (method === 'turn/start') return { turn: { id: 'turn', status: 'inProgress' } }
    return {}
  })
  const events: ApexEventEnvelope[] = []
  const client = new CodexAppServerClient({ spawn: () => child, approvalPolicy: 'never', onEvent: event => events.push(event) })
  cleanup.push(() => client.dispose())
  const { runtimeId } = await client.startThread({ cwd })
  await client.startThread({ cwd })
  await client.sendCommand(runtimeId, { type: 'compact' })
  expect(frames.at(-1)).toMatchObject({ method: 'thread/compact/start', params: { threadId: 't1' } })
  await client.sendCommand(runtimeId, { type: 'set_permission_mode', mode: 'supervised' })
  expect(client.listRuntimes().map(row => row.permissionMode)).toEqual(['supervised', 'full'])
  await client.sendCommand(runtimeId, { type: 'prompt', message: 'go' })
  expect(frames.at(-1)?.params).toMatchObject({ approvalPolicy: 'on-request', sandboxPolicy: { type: 'workspaceWrite', networkAccess: false, writableRoots: [] } })
  const ref = { threadId: 't1', turnId: 'turn' }
  for (const toolName of ['apex_mcp_manage', 'apex_mcp_call', 'apex_delegate_task']) {
    send({ id: toolName, method: 'mcpServer/elicitation/request', params: { ...ref, serverName: 'apex', mode: 'form', toolName } })
    expect(events.at(-1)?.event).toMatchObject({ type: 'extension_ui_request', method: 'confirm' })
    await client.sendCommand(runtimeId, { type: 'extension_ui_response', id: events.at(-1)?.event.id, confirmed: false })
    expect(frames.at(-1)).toMatchObject({ id: toolName, result: { action: 'cancel' } })
  }
  send({ id: 'apex', method: 'mcpServer/elicitation/request', params: { ...ref, serverName: 'apex', mode: 'form', toolName: 'apex_read_thread' } })
  send({ id: 'q', method: 'item/tool/requestUserInput', params: { ...ref, questions: [{ id: 'pick', question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }] } })
  expect(frames).toContainEqual(expect.objectContaining({ id: 'apex', result: expect.objectContaining({ action: 'accept' }) }))
  expect(events.at(-1)?.event).toMatchObject({ type: 'extension_ui_request', method: 'select', options: ['A', 'B'] })
  await client.sendCommand(runtimeId, { type: 'extension_ui_response', id: events.at(-1)?.event.id, value: 'B' })
  expect(frames.at(-1)?.result).toEqual({ answers: { pick: { answers: ['B'] } } })
  await expect(client.sendCommand(runtimeId, { type: 'set_permission_mode', mode: 'full' })).rejects.toThrow('finish')
  send({ method: 'turn/completed', params: { threadId: 't1', turn: { id: 'turn', status: 'completed' } } })
  await client.sendCommand(runtimeId, { type: 'set_permission_mode', mode: 'full' })
  expect(client.listRuntimes()[0].permissionMode).toBe('full')
  await client.sendCommand(runtimeId, { type: 'prompt', message: 'next' })
  expect(frames.at(-1)?.params).toMatchObject({ approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } })
})

it('isolates ACP sandboxes and resumes the same session when switching permissions', async () => {
  let count = 0
  const respond = (method: string) => {
    if (method === 'initialize') return { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } }
    if (method === 'session/new') return { sessionId: `s${++count}` }
    if (method === 'session/resume') return { sessionId: 's1' }
    if (method === 'session/prompt') return { stopReason: 'end_turn' }
    return {}
  }
  let rejectResume = false
  const full = transport(respond), supervised = transport(method =>
    rejectResume && method === 'session/resume' ? { sessionId: 'wrong-session' } : respond(method),
  )
  const { frames } = full
  const events: ApexEventEnvelope[] = []
  const client = new AntigravityAcpClient({ autoApprove: true, spawner: (_, argv) => {
    expect(argv).not.toContain('--dangerously-skip-permissions')
    return argv.includes('--sandbox') ? supervised.child : full.child
  }, onEvent: event => events.push(event) })
  cleanup.push(() => client.dispose())
  const { runtimeId } = await client.startSession({ cwd })
  await client.sendCommand(runtimeId, { type: 'compact' })
  expect(frames.at(-1)).toMatchObject({ method: 'session/prompt', params: { prompt: [{ type: 'text', text: '/compact' }] } })
  await client.startSession({ cwd, permissionMode: 'supervised' })
  expect(supervised.frames.at(-1)?.method).toBe('session/new')
  const permission = (id: string) => ({ id, method: 'session/request_permission', params: { sessionId: 's1', toolCall: { toolCallId: 'tool', title: 'Run' }, options: [{ optionId: 'yes', kind: 'allow_once', name: 'Allow' }] } })
  await client.sendCommand(runtimeId, { type: 'set_permission_mode', mode: 'supervised' })
  expect(full.frames.at(-1)?.method).toBe('session/close')
  expect(supervised.frames.at(-1)).toMatchObject({ method: 'session/resume', params: { sessionId: 's1' } })
  supervised.send(permission('one'))
  await vi.waitFor(() => expect(events.at(-1)?.event).toMatchObject({ type: 'extension_ui_request' }))
  expect(client.respondToPermission(String(events.at(-1)?.event.id), { cancelled: true })).toBe(true)
  await vi.waitFor(() => expect(supervised.frames.at(-1)?.result).toEqual({ outcome: { outcome: 'cancelled' } }))
  await client.sendCommand(runtimeId, { type: 'set_permission_mode', mode: 'full' })
  expect(full.frames.at(-1)).toMatchObject({ method: 'session/resume', params: { sessionId: 's1' } })
  expect(client.listRuntimes().map(row => row.permissionMode)).toEqual(['full', 'supervised'])
  full.send(permission('two'))
  await vi.waitFor(() => expect(frames.at(-1)?.result).toEqual({ outcome: { outcome: 'selected', optionId: 'yes' } }))
  rejectResume = true
  await expect(client.sendCommand(runtimeId, { type: 'set_permission_mode', mode: 'supervised' })).rejects.toThrow('different session')
  expect(client.listRuntimes().find(row => row.runtimeId === runtimeId)?.permissionMode).toBe('full')
  await client.sendCommand(runtimeId, { type: 'prompt', message: 'after rollback' })
  expect(full.frames.at(-1)).toMatchObject({ method: 'session/prompt', params: { sessionId: 's1' } })
})

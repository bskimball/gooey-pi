import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { configureGooeyPiAgentMessageSigning } from 'apex-core/collaboration/message-envelope'
import type { CoordinatorAlertEvent, SessionRecord } from 'apex-core/types/api'
import { NativeHarnessManager } from '../../apps/desktop/electron/main/native-harnesses/manager'
import type { CodexAppServerClient } from '../../apps/desktop/electron/main/native-harnesses/codex-app-server'
import type { AntigravityAcpClient } from '../../apps/desktop/electron/main/native-harnesses/antigravity-acp'
import { AgentCollaborationBridge, type CollaborationAgentManager } from '../../apps/desktop/electron/main/collaboration/agent-bridge'
import { createCompositeAgentManager, createCompositeSessionService, createNativeCollaborationAdapter, createNativeModelCatalog, createNativeSessionService } from '../../apps/desktop/electron/main/collaboration/composite-harness'
import { HandoffService } from '../../apps/desktop/electron/main/collaboration/handoffs'
import { SessionWatchService } from '../../apps/desktop/electron/main/collaboration/session-watch'
import { JsonStateStore } from '../../apps/desktop/electron/main/store'

configureGooeyPiAgentMessageSigning(Buffer.alloc(32, 7))
const cleanup: Array<() => unknown> = []
afterEach(async () => {
  vi.useRealTimers()
  for (const close of cleanup.splice(0).reverse()) await close()
})

async function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'chief-native-'))
  cleanup.push(() => rmSync(cwd, { recursive: true, force: true }))
  const codex = { runtimeId: 'codex:c', sessionId: 'c', cwd, isStreaming: false, permissionMode: 'supervised' }
  const agy = { ...codex, runtimeId: 'antigravity:a', sessionId: 'a' }
  const codexRuntimes = [codex]
  const sendCommand = vi.fn(async (_id: string, _command: unknown) => ({ success: true }))
  const native = new NativeHarnessManager({
    authorizeCwd: async (path) => path,
    sessionStorePath: join(cwd, 'native.json'),
    codexClient: {
      startThread: async () => codex, listThreads: async () => [], listRuntimes: () => codexRuntimes, sendCommand, dispose: vi.fn(),
    } as unknown as CodexAppServerClient,
    antigravityClient: {
      startSession: async () => agy, listRuntimes: () => [agy], sendCommand, dispose: async () => {},
    } as unknown as AntigravityAcpClient,
  })
  cleanup.push(() => native.dispose())
  await native.start({ cwd, engine: 'codex-app-server' })
  await native.start({ cwd, engine: 'antigravity-acp' })
  const chief: SessionRecord = {
    id: '019f0000-0000-7000-8000-000000000001', filePath: join(cwd, 'chief.jsonl'), projectPath: cwd,
    harness: 'pi', title: 'Chief', role: 'coordinator', status: 'idle', depth: 0, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  }
  const pi = { ...chief, id: 'peer', filePath: join(cwd, 'peer.jsonl'), title: 'Peer', role: undefined }
  const piSessions = { list: async () => [chief, pi], read: async () => [], onDidChange: () => () => {} }
  const piAgents: CollaborationAgentManager = {
    list: () => [], getForSession: () => undefined, subscribe: () => () => {}, sessionSnapshot: () => ({ messages: [], dialogs: [] }),
    start: async () => { throw new Error('Unexpected Pi launch') }, command: vi.fn(), stop: vi.fn(),
  }
  const emit = (runtime: typeof codex, type: string, extra = {}) => {
    if (type === 'agent_start') runtime.isStreaming = true
    if (type === 'runtime_exit' && runtime === codex) codexRuntimes.length = 0
    native['forwardEvent']({ runtimeId: runtime.runtimeId, event: { type, ...extra } })
    if (type === 'agent_end') runtime.isStreaming = false
  }
  const projects = { collaborationScope: async () => ({ projectId: 'project', folders: [cwd] }) }
  return { cwd, native, piAgents, piSessions, chief, projects, codex, agy, emit, sendCommand }
}

const codexId = 'native://codex/c'
const agyId = 'native://antigravity/a'

it('lists both engines alongside Pi, reads supervised operations, waits and controls the live Native turn', async () => {
  const { cwd, native, piAgents, piSessions, chief, projects, codex, agy, emit, sendCommand } = await fixture()
  const bridge = new AgentCollaborationBridge({
    extensionPath: 'collaboration.ts', globalCoordinatorPath: () => chief.filePath, projects,
    sessions: { pi: piSessions, native: createNativeSessionService(native) },
    agents: { pi: piAgents, native: createNativeCollaborationAdapter(native) },
    catalogs: { pi: createNativeModelCatalog(native) }, disabledProviders: { pi: () => new Set() }, disabledModels: { pi: () => new Set() },
  })
  await bridge.start()
  cleanup.push(() => bridge.stop())
  const env = bridge.environmentFor({ cwd, sessionPath: chief.filePath, harness: 'pi' })
  async function call(method: string, params: Record<string, unknown> = {}) {
    const response = await fetch(env.GOOEYPI_COLLABORATION_URL!, {
      method: 'POST', headers: { authorization: `Bearer ${env.GOOEYPI_COLLABORATION_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ method, params }),
    })
    const body = await response.json() as { ok: boolean; result: unknown }
    expect(body).toMatchObject({ ok: true })
    return body.result
  }
  emit(agy, 'agent_start')
  expect(await call('list')).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'peer', harness: 'pi', live: false }),
    expect.objectContaining({ id: codexId, harness: 'native', live: true, status: 'idle' }),
    expect.objectContaining({ id: agyId, harness: 'native', live: true, status: 'running' }),
  ]))
  const target = { target_session_id: codexId }
  expect(await call('send', { ...target, message: 'Inspect' })).toMatchObject({ delivered: true })
  emit(codex, 'agent_start')
  expect(await call('steer', { ...target, message: 'Focus' })).toMatchObject({ delivered: true })
  emit(codex, 'tool_execution_start', { toolCallId: 'tool', toolName: 'bash', args: { command: 'pwd' } })
  emit(codex, 'extension_ui_request', { id: 'confirm', method: 'confirm', title: 'Allow?' })
  expect(await call('read', target)).toMatchObject({
    messages: expect.arrayContaining([expect.objectContaining({ text: expect.stringContaining('Inspect') })]),
    operations: { summaries: [expect.objectContaining({ name: 'bash' })] }, waiting_for_user: { title: 'Allow?', method: 'confirm' },
  })
  expect(await call('wait', target)).toMatchObject({ timed_out: false, waiting_for_user: { count: 1 } })
  await native.command(codex.runtimeId, { type: 'extension_ui_response', id: 'confirm', cancelled: true })
  expect(native.sessionSnapshot(codex.runtimeId).dialogs).toEqual([])
  expect(await call('stop', target)).toMatchObject({ stopped: true })
  expect(sendCommand.mock.calls.map(([, command]) => command).filter((command) => (command as { type?: string }).type !== 'set_permission_mode')).toMatchObject([{ type: 'prompt' }, { type: 'steer' }, { type: 'extension_ui_response' }, { type: 'abort' }])
})

it.each([
  ['global', 'pi'], ['space', 'pi'], ['global', 'native'], ['space', 'native'],
] as const)('persists %s watches and wakes the %s Chief for Native decisions, failures and completions', async (scope, harness) => {
  const { cwd, native, piAgents, piSessions, chief, projects, codex, agy, emit } = await fixture()
  const path = join(cwd, 'state.json')
  const store = new JsonStateStore(path)
  await store.ready()
  const nativeChief = 'native://codex/monitoring-chief'
  await store.update((state) => {
    state.settings.activeHarness = harness
    if (scope === 'global') {
      state.globalCoordinatorSession = chief.filePath
      state.nativeGlobalCoordinatorSession = nativeChief
    } else state.spaces = [{ id: scope, name: 'Work', objective: '', projectId: 'project', sessionIds: [], coordinatorSession: chief.filePath, nativeCoordinatorSession: nativeChief, createdAt: chief.createdAt, updatedAt: chief.updatedAt }]
  })
  const followUp = vi.fn(async () => true)
  const service = new SessionWatchService({
    store, projects, sessions: createCompositeSessionService(piSessions, native), agents: createCompositeAgentManager(piAgents, native),
    coordinator: { followUp, open: vi.fn(), close: vi.fn() },
  })
  cleanup.push(() => service.dispose())
  const alerts: CoordinatorAlertEvent[] = []
  service.onAlert((alert) => alerts.push(alert))
  service.start()
  await service.watch({ spaceId: scope, targetSessionIds: [codexId, agyId] })
  const reopened = new JsonStateStore(path)
  await reopened.ready()
  expect(reopened.snapshot().sessionWatches?.map((row) => row.targetSessionPath)).toEqual([codexId, agyId])
  vi.useFakeTimers()
  emit(codex, 'agent_start')
  emit(codex, 'extension_ui_request', { id: 'permission', method: 'confirm', title: 'Allow?' })
  await service['queue']
  await vi.advanceTimersByTimeAsync(7500)
  expect(alerts[0]).toMatchObject({ scopeId: scope, items: [{ sessionId: codexId, event: 'waiting_for_user' }] })
  emit(codex, 'extension_ui_resolved', { id: 'permission' })
  if (scope === 'global') {
    emit(codex, 'error', { error: 'Offline' })
    emit(codex, 'agent_end', { stopReason: 'error' })
  } else emit(codex, 'runtime_exit', { error: 'Could not resume' })
  emit(agy, 'agent_start')
  emit(agy, 'agent_end')
  await service['queue']
  await vi.advanceTimersByTimeAsync(7500)
  expect(alerts[1]).toMatchObject({ scopeId: scope, items: [{ sessionId: codexId, event: 'failed' }, { sessionId: agyId, event: 'completed' }] })
  vi.useRealTimers()
  await vi.waitFor(() => expect(followUp).toHaveBeenCalledTimes(2))
  expect(followUp).toHaveBeenCalledWith(harness === 'native' ? nativeChief : chief.filePath, expect.stringContaining(agyId), 'queue')
})

it('persists a reviewed Native handoff and delivers through the selected manager', async () => {
  const { cwd, native, piSessions, piAgents, chief, projects, sendCommand } = await fixture()
  const service = new HandoffService({
    filePath: join(cwd, 'handoffs.json'), projects, grants: () => [{ id: 'project', name: 'Work' }], globalPath: () => chief.filePath,
    sessions: createCompositeSessionService(piSessions, native), native: createNativeCollaborationAdapter(native),
    agents: { ...createCompositeAgentManager(piAgents, native), start: vi.fn(), pinAttachment: vi.fn(), command: vi.fn() },
    coordinator: { open: vi.fn(), close: vi.fn() },
  })
  const destination = (await service.destinations(chief.id)).find((row) => row.sessionId === codexId)
  const draft = { assignment: 'Review results', intent: 'queue', targetSessionId: codexId, reviewToken: destination?.reviewToken }
  const record = await service.send(chief.id, draft, undefined, vi.fn())
  expect(record).toMatchObject({ status: 'delivered', target: { sessionId: codexId } })
  expect(sendCommand).toHaveBeenCalledWith('codex:c', expect.objectContaining({ type: 'prompt', message: expect.stringContaining('Review results') }))
  expect(await service.list()).toMatchObject([{ id: record.id }])
})

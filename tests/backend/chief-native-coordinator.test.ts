import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { ApexEventEnvelope, ApexModelCatalog, HarnessId, RuntimeInfo, SessionRecord } from 'apex-core/types/api'
import { replayApexEvents } from '../../apps/desktop/src/lib/events/reduce'
import { configureGooeyPiAgentMessageSigning } from 'apex-core/collaboration/message-envelope'
import type { AgentRpcManager } from '../../apps/desktop/electron/main/agent-rpc'
import { AgentCollaborationBridge } from '../../apps/desktop/electron/main/collaboration/agent-bridge'
import { createCompositeAgentManager, createCompositeSessionService, createNativeCollaborationAdapter, createNativeSessionService } from '../../apps/desktop/electron/main/collaboration/composite-harness'
import { ActivityCoordinatorService, linkSpaceSession } from '../../apps/desktop/electron/main/collaboration/coordinator'
import { HandoffService } from '../../apps/desktop/electron/main/collaboration/handoffs'
import { SessionWatchService } from '../../apps/desktop/electron/main/collaboration/session-watch'
import type { AntigravityAcpClient } from '../../apps/desktop/electron/main/native-harnesses/antigravity-acp'
import type { CodexAppServerClient } from '../../apps/desktop/electron/main/native-harnesses/codex-app-server'
import { NativeHarnessManager } from '../../apps/desktop/electron/main/native-harnesses/manager'
import { ApexNativeMcpBridge } from '../../apps/desktop/electron/main/native-harnesses/mcp-bridge'
import { NativeSessionStore, toNativeSessionFile } from '../../apps/desktop/electron/main/native-harnesses/session-store'
import { ProjectService } from '../../apps/desktop/electron/main/projects'
import type { SessionService } from '../../apps/desktop/electron/main/sessions'
import { GLOBAL_COORDINATOR_KEY, JsonStateStore, NATIVE_GLOBAL_COORDINATOR_KEY } from '../../apps/desktop/electron/main/store'

configureGooeyPiAgentMessageSigning(Buffer.alloc(32, 7))
const cleanup: Array<() => unknown> = []
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
})

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'apex-chief-native-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const cwd = join(dir, 'project')
  const other = join(dir, 'other')
  mkdirSync(cwd)
  mkdirSync(other)
  const statePath = join(dir, 'desktop.json')
  const store = new JsonStateStore(statePath)
  const now = new Date().toISOString()
  const piRecord = (id: string, projectPath: string, role?: SessionRecord['role']): SessionRecord => ({
    id, filePath: join(projectPath, `${id}.jsonl`), harness: 'pi', projectPath, role, title: id, depth: 0, status: 'idle', createdAt: now, updatedAt: now,
  })
  const piGlobal = piRecord('pi-chief', cwd, 'coordinator')
  const piSpace = piRecord('pi-space', cwd, 'coordinator')
  const piPeer = piRecord('peer', cwd)
  const otherPeer = piRecord('other-peer', other)
  const records = [piGlobal, piSpace, piPeer, otherPeer]
  const projects = new ProjectService(store, () => null)
  vi.spyOn(projects, 'collaborationScope').mockImplementation(async (path) => {
    const projectId = path === cwd ? 'project' : path === other ? 'other' : undefined
    if (!projectId || !store.getProjects().some((project) => project.id === projectId)) throw new Error('Project grant unavailable')
    return { projectId, folders: [path] }
  })
  vi.spyOn(projects, 'authorizeCwd').mockImplementation(async (path) => { await projects.collaborationScope(path); return path })
  await store.update((draft) => {
    for (const [id, folder] of [['project', cwd], ['other', other]]) draft.projects.push({
      id, harness: 'pi', name: id, path: folder, folders: [folder], primaryFolder: folder, pinned: false, createdAt: now, lastOpenedAt: now,
    })
    draft.globalCoordinatorSession = piGlobal.filePath
    draft.spaces = [{ id: 'space', name: 'Launch', objective: 'Ship safely', projectId: 'project', sessionIds: [], coordinatorSession: piSpace.filePath, createdAt: now, updatedAt: now }]
  })
  const piRuntime: RuntimeInfo = { runtimeId: 'pi-runtime', harness: 'pi', sessionFile: piGlobal.filePath, cwd, isStreaming: false }
  const piSessions = {
    list: vi.fn(async () => records), read: vi.fn(async () => []), onDidChange: () => () => {},
    readCoordinatorRecord: vi.fn(async () => piGlobal), archive: vi.fn(async () => true),
  }
  const piAgents = {
    list: () => [piRuntime], getForSession: (path: string) => path === piGlobal.filePath ? piRuntime : undefined,
    pinAttachment: vi.fn(() => () => {}), subscribe: () => () => {},
    sessionSnapshot: () => ({ runtime: piRuntime, messages: [], dialogs: [], eventSequence: 0 }),
    start: vi.fn(async () => piRuntime), stop: vi.fn(), command: vi.fn(),
  }
  const codexRuntimes = new Map<string, RuntimeInfo>()
  const agyRuntimes = new Map<string, RuntimeInfo>()
  const openCodex = vi.fn(async (options: Parameters<CodexAppServerClient['startThread']>[0]) => {
    const id = options.threadId ?? `c${openCodex.mock.calls.length}`
    const runtime: RuntimeInfo = { runtimeId: `codex:${id}`, sessionId: id, harness: 'native', cwd: options.cwd, isStreaming: false, permissionMode: options.permissionMode }
    codexRuntimes.set(runtime.runtimeId, runtime)
    return runtime
  })
  const openAgy = vi.fn(async (options: Parameters<AntigravityAcpClient['startSession']>[0]) => {
    const id = options.sessionId ?? `a${openAgy.mock.calls.length}`
    const runtime: RuntimeInfo = { runtimeId: `antigravity:${id}`, sessionId: id, harness: 'native', cwd: options.cwd, isStreaming: false, permissionMode: options.permissionMode }
    agyRuntimes.set(runtime.runtimeId, runtime)
    return runtime
  })
  const send = vi.fn(async (_id: string, _command: unknown) => ({ success: true }))
  const readCodex = vi.fn(async () => [])
  const nativePath = join(dir, 'native.json')
  const discovered: Array<{ id: string; cwd: string; title: string }> = []
  const makeNative = () => {
    const manager = new NativeHarnessManager({
      authorizeCwd: (path) => projects.authorizeCwd(path), sessionStorePath: nativePath,
      codexClient: {
        startThread: openCodex, listThreads: async () => discovered, listRuntimes: () => [...codexRuntimes.values()], sendCommand: send,
        readThread: readCodex, stopThread: async (id: string) => codexRuntimes.delete(id), dispose: vi.fn(),
      } as unknown as CodexAppServerClient,
      antigravityClient: {
        startSession: openAgy, getDaemonSnapshot: () => undefined, listRuntimes: () => [...agyRuntimes.values()], sendCommand: send,
        stopSession: async (id: string) => { agyRuntimes.delete(id) }, dispose: async () => {},
      } as unknown as AntigravityAcpClient,
    })
    cleanup.push(() => manager.dispose())
    manager.setCoordinatorContextProvider(() => store.getNativeCoordinatorContexts())
    return manager
  }
  const native = makeNative()
  const idle = new Map<string, () => Promise<boolean>>()
  native.setWorkspaceUseProvider(async (_cwd, owner, retireIfIdle) => {
    if (retireIfIdle) idle.set(owner.runtimeId, retireIfIdle)
    return { release: () => { idle.delete(owner.runtimeId) } }
  })
  const sessions = createCompositeSessionService(piSessions, native)
  const clearWatches = vi.fn(async () => true)
  const coordinator = new ActivityCoordinatorService(store, projects, piSessions as unknown as SessionService, piAgents as unknown as AgentRpcManager, clearWatches, sessions, native)
  cleanup.push(() => coordinator.dispose())
  return { dir, cwd, other, store, statePath, native, nativePath, makeNative, discovered, readCodex, coordinator, idle, openCodex, openAgy, codexRuntimes, agyRuntimes, send, piSessions, piAgents, piGlobal, piSpace, piPeer, otherPeer, projects, sessions, clearWatches }
}

it('opens, resumes and swaps Native engines on one thread without changing Pi; persists and resets global and Space Chiefs', async () => {
  const { cwd, store, statePath, native, coordinator, idle, openCodex, openAgy, send, codexRuntimes, agyRuntimes, piAgents, piGlobal, piSpace, clearWatches } = await fixture()
  const pi = await coordinator.open(1)
  expect(pi.session).toEqual(piGlobal)
  const codexOptions = { harness: 'native', model: 'codex/gpt-6.3-astra', thinking: 'high', fast: true, permissionMode: 'supervised' } as const
  const first = await coordinator.open(1, undefined, undefined, codexOptions)
  const file = first.session.filePath
  expect(first).toMatchObject({ session: { title: 'Chief of Staff', role: 'coordinator', harness: 'native' }, runtime: { engine: 'codex-app-server', permissionMode: 'supervised' }, messages: [], pendingDialogs: [] })
  expect(openCodex).toHaveBeenCalledWith(expect.objectContaining({ cwd, model: 'gpt-6.3-astra', thinking: 'high', fast: true, developerInstructions: expect.stringContaining('app-wide Chief of Staff') }))
  expect((await native.listSessions()).find((item) => item.filePath === file)?.role).toBe('coordinator')
  await expect(native.start({ cwd, engine: 'codex-app-server', threadFile: file, role: 'coordinator' })).rejects.toThrow('through Activity')
  const second = await coordinator.open(2, undefined, undefined, codexOptions)
  expect(second.runtime.runtimeId).toBe(first.runtime.runtimeId)
  expect(openCodex).toHaveBeenCalledTimes(1)
  expect(coordinator.close(9, second.attachmentId)).toBe(false)
  expect(coordinator.close(1, first.attachmentId)).toBe(true)
  await expect(idle.get(second.runtime.runtimeId)?.()).resolves.toBe(false)
  const sequences: number[] = []
  native.subscribe(({ sequence }) => { if (sequence !== undefined) sequences.push(sequence) })
  await native.command(second.runtime.runtimeId, { type: 'attached_prompt', message: 'Open the portfolio' })
  expect(send).toHaveBeenLastCalledWith(second.runtime.runtimeId, { type: 'prompt', message: 'Open the portfolio' })
  expect(sequences[0]).toBeGreaterThan(second.eventSequence)
  expect(coordinator.close(2, second.attachmentId)).toBe(true)
  await expect(idle.get(second.runtime.runtimeId)?.()).resolves.toBe(true)
  const history = vi.fn(() => { expect(openCodex).toHaveBeenCalledTimes(1) })
  const resumed = await coordinator.open(1, undefined, history, { harness: 'native' })
  expect(history).toHaveBeenCalledWith(expect.objectContaining({ session: expect.objectContaining({ filePath: file }), messages: expect.arrayContaining([expect.objectContaining({ role: 'user' })]) }))
  expect(openCodex).toHaveBeenLastCalledWith(expect.objectContaining({ threadId: first.runtime.sessionId, developerInstructions: expect.stringContaining('app-wide Chief of Staff') }))
  const agy = await coordinator.open(1, undefined, undefined, { harness: 'native', model: 'antigravity/gemini-4-neon' })
  expect(agy).toMatchObject({ session: { filePath: file }, runtime: { sessionFile: file, engine: 'antigravity-acp' }, messages: resumed.messages })
  expect(openAgy).toHaveBeenLastCalledWith(expect.objectContaining({ systemPromptAppend: expect.stringContaining('app-wide Chief of Staff') }))
  expect(codexRuntimes.size).toBe(0)
  expect(coordinator.close(1, resumed.attachmentId)).toBe(false)
  const streaming = agyRuntimes.get(agy.runtime.runtimeId)!
  streaming.isStreaming = true
  await native.command(agy.runtime.runtimeId, { type: 'attached_prompt', message: 'Queue this' })
  expect(send).toHaveBeenLastCalledWith(agy.runtime.runtimeId, { type: 'follow_up', message: 'Queue this' })
  await expect(coordinator.followUp(file, 'Steer this', 'steer')).resolves.toBe(true)
  expect(send).toHaveBeenLastCalledWith(agy.runtime.runtimeId, { type: 'steer', message: 'Steer this' })
  streaming.isStreaming = false
  const back = await coordinator.open(1, undefined, undefined, codexOptions)
  expect(back).toMatchObject({ session: { filePath: file, provider: 'codex' }, runtime: { sessionFile: file, engine: 'codex-app-server' } })
  expect(openCodex).toHaveBeenLastCalledWith(expect.objectContaining({ threadId: first.runtime.sessionId }))
  expect(agyRuntimes.size).toBe(0)
  await expect(native.command(back.runtime.runtimeId, { type: 'attached_prompt', message: '/clear' })).resolves.toMatchObject({ cleared: true })
  expect(openCodex).toHaveBeenLastCalledWith(expect.objectContaining({ threadId: undefined, developerInstructions: expect.stringContaining('app-wide Chief of Staff') }))
  expect(native.getForSession(file)?.runtimeId).toBe(back.runtime.runtimeId)
  expect(sequences).toEqual([...new Set(sequences)].sort((a, b) => a - b))

  const space = await coordinator.open(1, 'space', undefined, codexOptions)
  expect(space.session).toMatchObject({ title: 'Launch Chief', role: 'coordinator' })
  expect(space.session.filePath).not.toBe(file)
  expect(openCodex).toHaveBeenLastCalledWith(expect.objectContaining({ developerInstructions: expect.stringContaining('Space objective: "Ship safely"') }))
  await expect(coordinator.followUp(space.session.filePath, 'Space follow-up')).resolves.toBe(true)
  expect(send).toHaveBeenLastCalledWith(space.runtime.runtimeId, { type: 'prompt', message: 'Space follow-up' })
  const persisted = new JsonStateStore(statePath)
  await persisted.ready()
  expect(persisted.getNativeCoordinatorSessions()).toEqual({ [NATIVE_GLOBAL_COORDINATOR_KEY]: file, 'space:space': space.session.filePath })
  expect(persisted.getCoordinatorSessions()).toEqual({ [GLOBAL_COORDINATOR_KEY]: piGlobal.filePath, 'space:space': piSpace.filePath })

  await expect(coordinator.reset('space', 'native')).resolves.toBe(true)
  expect(store.getNativeCoordinatorSessions()).toEqual({ [NATIVE_GLOBAL_COORDINATOR_KEY]: file })
  expect(clearWatches).toHaveBeenCalledWith('space')
  await expect(coordinator.reset(undefined, 'native')).resolves.toBe(true)
  expect(clearWatches).toHaveBeenCalledWith(undefined)
  expect(store.getNativeCoordinatorSessions()).toEqual({})
  expect(store.getCoordinatorSessions()).toEqual(persisted.getCoordinatorSessions())
  expect(await native.getSessionRecord(file)).toMatchObject({ archived: true })
  expect(await native.getSessionRecord(space.session.filePath)).toMatchObject({ archived: true })
  expect(coordinator.close(1, space.attachmentId)).toBe(false)
  expect(coordinator.close(1, back.attachmentId)).toBe(false)
  expect(piAgents.stop).not.toHaveBeenCalled()
  expect(coordinator.close(1, pi.attachmentId)).toBe(true)
  const fresh = await coordinator.open(1, undefined, undefined, codexOptions)
  expect(fresh.session.filePath).not.toBe(file)
})

it('preserves a live permission downgrade across retirement and defaults a legacy Chief to supervision', async () => {
  const { coordinator, native, nativePath, store, cwd, makeNative, openCodex, idle, send } = await fixture()
  const chief = await coordinator.open(1, 'space', undefined, { harness: 'native', permissionMode: 'full' })
  expect(chief.runtime.permissionMode).toBe('full')
  await native.command(chief.runtime.runtimeId, { type: 'set_permission_mode', mode: 'supervised' })
  expect(new NativeSessionStore(nativePath).getByFilePath(chief.session.filePath)?.coordinator?.permissionMode).toBe('supervised')
  coordinator.close(1, chief.attachmentId)
  await expect(idle.get(chief.runtime.runtimeId)?.()).resolves.toBe(true)
  await expect(coordinator.followUp(chief.session.filePath, 'A watch notification')).resolves.toBe(true)
  expect(openCodex).toHaveBeenLastCalledWith(expect.objectContaining({ threadId: chief.runtime.sessionId, permissionMode: 'supervised' }))
  expect(send).toHaveBeenLastCalledWith(chief.runtime.runtimeId, { type: 'prompt', message: 'A watch notification' })
  await native.stop(chief.runtime.runtimeId)
  const fromDisk = new NativeSessionStore(nativePath)
  const legacyFile = toNativeSessionFile('codex-app-server', 'legacy-chief')
  fromDisk.upsert({ engine: 'codex-app-server', cwd, nativeSessionId: 'legacy-chief', updatedAt: Date.now() })
  await fromDisk.flush()
  await store.update((draft) => { draft.nativeGlobalCoordinatorSession = legacyFile })
  await expect(makeNative().resumeSession(cwd, legacyFile)).resolves.toMatchObject({ sessionFile: legacyFile, permissionMode: 'supervised' })
})

it('applies a downgrade requested during /clear to the replacement before another turn can start', async () => {
  const { coordinator, native, nativePath, openCodex, codexRuntimes, send } = await fixture()
  const chief = await coordinator.open(1, 'space', undefined, { harness: 'native', permissionMode: 'full' })
  const publicId = chief.runtime.runtimeId
  const startThread = openCodex.getMockImplementation()
  if (!startThread) throw new Error('Missing test backend')
  let announceReplacement = (_id: string) => {}
  const starting = new Promise<string>((resolve) => { announceReplacement = resolve })
  let finishLaunch = () => {}
  const launching = new Promise<void>((resolve) => { finishLaunch = resolve })
  openCodex.mockImplementationOnce(async (options) => {
    const replacement = await startThread(options)
    announceReplacement(replacement.runtimeId)
    await launching
    return replacement
  })
  send.mockImplementationOnce(async (id, command) => {
    const backend = codexRuntimes.get(id)
    if (backend && command && typeof command === 'object' && 'type' in command && command.type === 'set_permission_mode') backend.permissionMode = 'supervised'
    return { success: true }
  })
  const clearing = native.command(publicId, { type: 'attached_prompt', message: '/clear' })
  const backendId = await starting
  const downgrade = native.command(publicId, { type: 'set_permission_mode', mode: 'supervised' })
  try {
    await expect(native.command(publicId, { type: 'attached_prompt', message: 'Wait for supervision' })).rejects.toThrow(/permissions to finish changing/)
    await expect(native.command(backendId, { type: 'prompt', message: 'Unpublished replacement' })).rejects.toThrow('Native runtime is not available')
    expect(send).not.toHaveBeenCalled()
  } finally {
    finishLaunch()
    await Promise.all([clearing, downgrade])
  }
  await expect(clearing).resolves.toMatchObject({ cleared: true })
  await expect(downgrade).resolves.toMatchObject({ success: true })
  expect(backendId).not.toBe(publicId)
  expect(send).toHaveBeenCalledExactlyOnceWith(backendId, { type: 'set_permission_mode', mode: 'supervised' })
  expect(native.getForSession(chief.session.filePath)).toMatchObject({ runtimeId: publicId, permissionMode: 'supervised' })
  expect(new NativeSessionStore(nativePath).getByFilePath(chief.session.filePath)?.coordinator?.permissionMode).toBe('supervised')
  await expect(native.command(publicId, { type: 'attached_prompt', message: 'Proceed under supervision' })).resolves.toMatchObject({ success: true })
  expect(send).toHaveBeenLastCalledWith(backendId, { type: 'prompt', message: 'Proceed under supervision' })
})

it('rejects an idle worker fallback after a supervised start fails but still delivers to a live supervised worker', async () => {
  const { cwd, coordinator, native, openCodex, openAgy, send } = await fixture()
  const worker = await native.start({ cwd, engine: 'codex-app-server', permissionMode: 'supervised' })
  const file = worker.sessionFile
  if (!file) throw new Error('Missing worker session file')
  await native.command(worker.runtimeId, { type: 'prompt', message: 'Record initial work' })
  await native.stop(worker.runtimeId)
  send.mockClear()
  openAgy.mockRejectedValueOnce(new Error('Requested model unavailable'))
  await expect(native.start({ cwd, engine: 'antigravity-acp', threadFile: file, permissionMode: 'supervised' })).rejects.toThrow('Requested model unavailable')
  expect(openAgy).toHaveBeenLastCalledWith(expect.objectContaining({ permissionMode: 'supervised' }))
  await expect(coordinator.followUp(file, 'Retry the prompt')).rejects.toThrow('with its intended permissions')
  expect(openCodex).toHaveBeenCalledTimes(1)
  expect(send).not.toHaveBeenCalled()
  const live = await native.start({ cwd, engine: 'codex-app-server', threadFile: file, permissionMode: 'supervised' })
  await expect(coordinator.followUp(file, 'Deliver to the attached worker')).resolves.toBe(true)
  expect(native.getForSession(file)?.permissionMode).toBe('supervised')
  expect(openCodex).toHaveBeenCalledTimes(2)
  expect(send).toHaveBeenCalledExactlyOnceWith(live.runtimeId, { type: 'prompt', message: expect.stringContaining('Deliver to the attached worker') })
})

it('does not convert busy attached slash commands into model input for either delivery intent', async () => {
  const { coordinator, native, codexRuntimes, send, openCodex } = await fixture()
  const chief = await coordinator.open(1, 'space', undefined, { harness: 'native' })
  const runtime = codexRuntimes.get(chief.runtime.runtimeId)
  if (!runtime) throw new Error('Missing Chief runtime')
  runtime.isStreaming = true
  for (const intent of ['queue', 'steer']) {
    for (const message of ['/clear', '/compact', '/plan\nSpace context and request', '/goal Plan release']) {
      await expect(native.command(runtime.runtimeId, { type: 'attached_prompt', intent, message })).rejects.toThrow('Stop the current turn before running a Native slash command')
    }
  }
  expect(send).not.toHaveBeenCalled()
  expect(native.sessionSnapshot(runtime.runtimeId).messages).toEqual([])
  expect(openCodex).toHaveBeenCalledTimes(1)
  await native.command(runtime.runtimeId, { type: 'attached_prompt', intent: 'steer', message: 'Prioritize the release' })
  expect(send).toHaveBeenLastCalledWith(runtime.runtimeId, { type: 'steer', message: 'Prioritize the release' })
  runtime.isStreaming = false
  await native.command(runtime.runtimeId, { type: 'attached_prompt', message: '/plan Save a release plan' })
  expect(send).toHaveBeenLastCalledWith(runtime.runtimeId, expect.objectContaining({ type: 'prompt', message: expect.stringContaining('Do not modify files.') }))
})

it('hides active and retired coordinator bindings across a Native manager restart and resolves roles once per scan', async () => {
  const { store, cwd, native, coordinator, makeNative, discovered, readCodex } = await fixture()
  const agy = await coordinator.open(1, undefined, undefined, { harness: 'native', model: 'antigravity/gemini-4-neon' })
  const codex = await coordinator.open(1, undefined, undefined, { harness: 'native', model: 'codex/gpt-6.3-astra' })
  const oldId = codex.runtime.sessionId
  if (!oldId) throw new Error('Expected a Codex backing ID')
  await native.command(codex.runtime.runtimeId, { type: 'attached_prompt', message: 'Private Chief turn' })
  await expect(native.command(codex.runtime.runtimeId, { type: 'attached_prompt', message: '/clear' })).resolves.toMatchObject({ cleared: true })
  const newId = native.getForSession(agy.session.filePath)?.sessionId
  if (!newId) throw new Error('Expected a replacement Codex backing ID')
  expect(newId).not.toBe(oldId)
  await native.stop(codex.runtime.runtimeId)
  // Codex still discovers its unsubscribed threads, including ones with real history.
  discovered.push(...[oldId, newId, ...Array.from({ length: 40 }, (_, i) => `peer-${i}`)].map((id) => ({ id, cwd, title: id })))
  const restarted = makeNative()
  const contexts = vi.spyOn(store, 'getNativeCoordinatorContexts')
  const snapshot = vi.spyOn(store, 'snapshot')
  const rows = await restarted.listSessions(undefined, true)
  expect(contexts).toHaveBeenCalledTimes(1)
  expect(snapshot).not.toHaveBeenCalled()
  expect(rows).toHaveLength(41)
  expect(rows.find((row) => row.filePath === agy.session.filePath)).toMatchObject({ role: 'coordinator', provider: 'codex' })
  readCodex.mockClear()
  for (const id of [oldId, newId]) {
    const file = toNativeSessionFile('codex-app-server', id)
    expect(rows.some((row) => row.filePath === file)).toBe(false)
    await expect(restarted.getSessionRecord(file)).resolves.toBeUndefined()
    await expect(restarted.readSession(file)).resolves.toEqual([])
    await expect(restarted.start({ cwd, engine: 'codex-app-server', threadFile: file })).rejects.toThrow('through Activity')
  }
  expect(readCodex).not.toHaveBeenCalled()
})

it('discards malformed persisted Native Chief paths without granting Pi paths watch scope or losing the Space', async () => {
  const { statePath, store, coordinator, projects, sessions, piAgents, native, piPeer, piGlobal, piSpace } = await fixture()
  const malformed = store.snapshot()
  malformed.nativeGlobalCoordinatorSession = piPeer.filePath
  malformed.spaces![0].nativeCoordinatorSession = 'native://codex/%63'
  writeFileSync(statePath, JSON.stringify(malformed))
  const reloaded = new JsonStateStore(statePath)
  await reloaded.ready()
  expect(reloaded.getNativeCoordinatorSessions()).toEqual({})
  expect(reloaded.getCoordinatorSessions()).toEqual({ [GLOBAL_COORDINATOR_KEY]: piGlobal.filePath, 'space:space': piSpace.filePath })
  const watches = new SessionWatchService({ store: reloaded, projects, sessions, agents: createCompositeAgentManager(piAgents, native), coordinator })
  cleanup.push(() => watches.dispose())
  expect(watches.scopeFor(piPeer.filePath, 'project')).toBeUndefined()
  expect(watches.scopeFor('native://codex/%63', 'project')).toBeUndefined()
  expect(watches.scopeFor(piSpace.filePath, 'project')).toBe('space')
})

type McpAuth = { url: string; authorization: string }
async function rpc(auth: McpAuth, method: string, params = {}) {
  return fetch(auth.url, {
    method: 'POST', headers: { authorization: auth.authorization, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
}
const call = async (auth: McpAuth, name: string, args = {}) => (await rpc(auth, 'tools/call', { name: `gooeypi_${name}`, arguments: args })).json()

it('binds Native Chief collaboration tools to the real thread and rejects child, forged and revoked claims', async () => {
  const { cwd, store, native, coordinator, openCodex, piSessions, piAgents, piPeer, otherPeer, projects, sessions } = await fixture()
  const watches = new SessionWatchService({ store, projects, sessions, agents: createCompositeAgentManager(piAgents, native), coordinator })
  cleanup.push(() => watches.dispose())
  const modelCatalog: ApexModelCatalog = {
    apexVersion: '', refreshedAt: '',
    models: [{ key: 'codex/demo', provider: 'codex', name: 'Demo', id: 'demo', enabled: true, available: true, availableThinkingLevels: ['high'], reasoning: true, input: ['text'], contextWindow: 1000, maxTokens: 100, fastModeSupported: false }],
    providers: [{ id: 'codex', name: 'Codex', authMethod: 'external', configured: true, availableModelCount: 1, modelCount: 1, enabled: true }],
  }
  const catalog = { catalog: async () => modelCatalog, capabilities: async () => modelCatalog.models[0], requireAvailableModel: async () => modelCatalog.models[0] }
  const bridge = new AgentCollaborationBridge({
    extensionPath: '', projects, authorizedProjects: () => store.getProjects(), nativeGlobalCoordinatorPath: () => store.snapshot().nativeGlobalCoordinatorSession,
    sessions: { pi: piSessions, native: createNativeSessionService(native) }, agents: { pi: piAgents, native: createNativeCollaborationAdapter(native) },
    catalogs: { pi: { ...catalog, catalog: async () => ({ ...modelCatalog, models: [], providers: [] }) }, native: catalog },
    disabledProviders: { pi: () => new Set(), native: () => new Set() }, disabledModels: { pi: () => new Set(), native: () => new Set() },
    watches, onSessionCreated: (path, session, project) => linkSpaceSession(store, path, session, project),
  })
  await bridge.start()
  cleanup.push(() => bridge.stop())
  const registered = vi.spyOn(bridge, 'registerNativeClaim')
  native.setCollaborationBridge(bridge)
  const open = (space?: string) => coordinator.open(1, space, undefined, { harness: 'native', model: 'codex/gpt-6.3-astra' })
  const chief = await open()
  const claim = registered.mock.results[0]?.value
  if (!claim) throw new Error('Missing collaboration claim')
  const global = openCodex.mock.lastCall?.[0].mcpServers?.apex
  const authorization = global?.http_headers?.Authorization
  if (!global || !authorization) throw new Error('Missing authenticated Chief MCP connection')
  const auth = { url: global.url, authorization }
  const space = await open('space')
  const scoped = openCodex.mock.lastCall?.[0].mcpServers?.apex
  const scopedAuthorization = scoped?.http_headers?.Authorization
  if (!scoped || !scopedAuthorization) throw new Error('Missing authenticated Space MCP connection')
  const scopedAuth = { url: scoped.url, authorization: scopedAuthorization }
  const unwrap = async (auth: McpAuth, name: string, args?: Record<string, unknown>) => {
    const response = await call(auth, name, args)
    expect(response).toMatchObject({ result: { isError: false } })
    return JSON.parse(response.result.content[0].text)
  }
  expect(await unwrap(auth, 'session_list')).toMatchObject([{ id: piPeer.id }, { id: otherPeer.id }])
  expect(await unwrap(scopedAuth, 'session_list')).toMatchObject([{ id: piPeer.id }])
  expect(await unwrap(auth, 'session_projects')).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'project', cwd })]))
  expect(await unwrap(auth, 'session_models')).toMatchObject({ models: [{ key: 'codex/demo' }] })
  expect(await unwrap(auth, 'session_watch', { target_session_ids: [otherPeer.id] })).toMatchObject([{ target_session_id: otherPeer.id }])
  expect(await unwrap(scopedAuth, 'session_watch', { target_session_ids: [piPeer.id] })).toMatchObject([{ target_session_id: piPeer.id }])
  expect(watches.list()).toMatchObject([{ targetSessionId: otherPeer.id }])
  expect(watches.list('space')).toMatchObject([{ targetSessionId: piPeer.id }])
  expect(await call(scopedAuth, 'session_projects')).toMatchObject({ result: { isError: true } })
  expect(await call(auth, 'session_list', { globalCoordinator: true })).toMatchObject({ error: { code: -32602 } })
  expect(await call(scopedAuth, 'session_watch', { target_session_ids: [otherPeer.id] })).toMatchObject({
    result: { isError: true, content: [{ text: 'Watch target outside Space project' }] },
  })
  expect(await call(scopedAuth, 'session_send', { target_session_id: otherPeer.id, message: 'Hello' })).toMatchObject({
    result: { isError: true, content: [{ text: 'The target session was not found in this working directory' }] },
  })

  const forgedBridge = new ApexNativeMcpBridge({ collaboration: bridge })
  await forgedBridge.start()
  cleanup.push(() => forgedBridge.close())
  const tenantScope = { cwd, engine: 'codex-app-server' as const, threadFile: chief.session.filePath }
  const forged = forgedBridge.registerTenant(tenantScope)
  forgedBridge.bindTenantRuntime(forged.tenantKey, chief.runtime.runtimeId, chief.session.filePath)
  expect(await call({ url: forged.url, authorization: `Bearer ${forged.token}` }, 'session_projects')).toMatchObject({ result: { isError: true } })
  const child = forgedBridge.registerTenant({ ...tenantScope, isChild: true }, false, true)
  forgedBridge.bindTenantRuntime(child.tenantKey, chief.runtime.runtimeId, chief.session.filePath)
  expect(await call({ url: child.url, authorization: `Bearer ${child.token}` }, 'session_watch', { target_session_ids: [piPeer.id] })).toMatchObject({ error: { code: -32602 } })
  expect(watches.scopeFor(space.session.filePath, 'other')).toBeUndefined()
  expect(watches.scopeFor(chief.session.filePath)).toBe('global')
  await coordinator.reset(undefined, 'native')
  expect((await rpc(auth, 'tools/list')).status).toBe(401)
  await expect(bridge.invokeDirect(claim, 'list', {})).rejects.toThrow('Capability expired')
})

it('binds a missing Chief review to its harness and preserves supervision when a saved Chief wakes for a handoff', async () => {
  const { dir, store, native, coordinator, piAgents, piPeer, piGlobal, projects, sessions, send, openCodex, idle } = await fixture()
  let harness: HarnessId = 'native'
  const agents = createCompositeAgentManager(piAgents, native)
  const handoffs = new HandoffService({
    filePath: join(dir, 'handoffs.json'), projects, sessions, agents: { ...agents, start: piAgents.start, pinAttachment: piAgents.pinAttachment, command: piAgents.command },
    native: createNativeCollaborationAdapter(native), coordinator, globalPath: () => piGlobal.filePath,
    nativeGlobalPath: () => store.snapshot().nativeGlobalCoordinatorSession, activeHarness: () => harness, grants: () => store.getProjects(),
  })
  const destination = (await handoffs.destinations(piPeer.id)).find((row) => row.kind === 'chief')
  expect(destination?.sessionId).toBe('chief')
  const draft = { assignment: 'Route the reviewed work', targetSessionId: 'chief', intent: 'queue', reviewToken: destination?.reviewToken }
  harness = 'pi'
  await expect(handoffs.send(piPeer.id, draft, undefined, vi.fn())).rejects.toThrow('active Chief of Staff changed')
  expect(send).not.toHaveBeenCalled()
  expect(piAgents.command).not.toHaveBeenCalled()
  expect(openCodex).not.toHaveBeenCalled()
  harness = 'native'
  const reviewed = (await handoffs.destinations(piPeer.id)).find((row) => row.kind === 'chief')
  const record = await handoffs.send(piPeer.id, { ...draft, reviewToken: reviewed?.reviewToken }, undefined, vi.fn())
  expect(record.target).toMatchObject({ kind: 'chief', sessionId: store.snapshot().nativeGlobalCoordinatorSession })
  expect(record.target.sessionId).toMatch(/^native:\/\/codex\//)
  expect(openCodex).toHaveBeenLastCalledWith(expect.objectContaining({ permissionMode: 'supervised' }))
  expect(send).toHaveBeenLastCalledWith(expect.stringMatching(/^codex:/), expect.objectContaining({ type: 'prompt', message: expect.stringContaining('Route the reviewed work') }))

  const runtime = native.getForSession(record.target.sessionId)!
  await expect(idle.get(runtime.runtimeId)?.()).resolves.toBe(true)
  const saved = (await handoffs.destinations(piPeer.id)).find((row) => row.kind === 'chief')
  await expect(handoffs.send(piPeer.id, { ...draft, targetSessionId: saved?.sessionId, reviewToken: saved?.reviewToken }, undefined, vi.fn())).resolves.toMatchObject({ target: record.target })
  expect(openCodex).toHaveBeenCalledTimes(2)
  expect(openCodex).toHaveBeenLastCalledWith(expect.objectContaining({ threadId: runtime.sessionId, permissionMode: 'supervised' }))
})

it('publishes desktop_user_message for Native Chief prompts so live transcripts show sent messages', async () => {
  const { native, coordinator, codexRuntimes } = await fixture()
  const sinkEvents: ApexEventEnvelope[] = []
  const subEvents: ApexEventEnvelope[] = []
  native.setEventSink((envelope) => sinkEvents.push(envelope))
  native.subscribe((envelope) => subEvents.push(envelope))

  const chief = await coordinator.open(1, undefined, undefined, { harness: 'native', model: 'codex/gpt-6.3-astra' })
  await native.command(chief.runtime.runtimeId, { type: 'attached_prompt', message: 'Check the build status' })

  const runtime = codexRuntimes.get(chief.runtime.runtimeId)!
  runtime.isStreaming = true
  await native.command(chief.runtime.runtimeId, { type: 'attached_prompt', message: 'Also check tests' })
  runtime.isStreaming = false

  const liveEvents = sinkEvents.filter((envelope) => envelope.runtimeId === chief.runtime.runtimeId && (envelope.sequence ?? 0) > chief.eventSequence)
  expect(liveEvents).toEqual(subEvents.filter((envelope) => envelope.runtimeId === chief.runtime.runtimeId && (envelope.sequence ?? 0) > chief.eventSequence))
  expect(liveEvents.filter((envelope) => envelope.event.type === 'desktop_user_message')).toHaveLength(2)

  const transcript = replayApexEvents(chief.messages, liveEvents.map((envelope) => envelope.event))
  expect(transcript.filter((message) => message.role === 'user').map((message) => message.parts)).toEqual([
    [{ type: 'text', text: 'Check the build status' }],
    [{ type: 'text', text: 'Also check tests' }],
  ])
})

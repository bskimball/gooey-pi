import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { ApexModelCatalog, RuntimeInfo, SessionRecord } from 'apex-core/types/api'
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
import type { ProjectService } from '../../apps/desktop/electron/main/projects'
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
  const scope = vi.fn(async (path: string) => {
    const projectId = path === cwd ? 'project' : path === other ? 'other' : undefined
    if (!projectId || !store.getProjects().some((project) => project.id === projectId)) throw new Error('Project grant unavailable')
    return { projectId, folders: [path] }
  })
  const authorizeCwd = vi.fn(async (path: string) => { await scope(path); return path })
  const projects = { authorizeCwd, collaborationScope: scope } as ProjectService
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
  const native = new NativeHarnessManager({
    authorizeCwd, sessionStorePath: join(dir, 'native.json'),
    codexClient: {
      startThread: openCodex, listThreads: async () => [], listRuntimes: () => [...codexRuntimes.values()], sendCommand: send,
      readThread: async () => [], stopThread: async (id: string) => codexRuntimes.delete(id), dispose: vi.fn(),
    } as unknown as CodexAppServerClient,
    antigravityClient: {
      startSession: openAgy, getDaemonSnapshot: () => undefined, listRuntimes: () => [...agyRuntimes.values()], sendCommand: send,
      stopSession: async (id: string) => { agyRuntimes.delete(id) }, dispose: async () => {},
    } as unknown as AntigravityAcpClient,
  })
  cleanup.push(() => native.dispose())
  native.setCoordinatorContextProvider((path) => {
    const state = store.snapshot()
    const space = state.spaces?.find((item) => item.nativeCoordinatorSession === path)
    return space ? { space } : state.nativeGlobalCoordinatorSession === path ? {} : undefined
  })
  const idle = new Map<string, () => Promise<boolean>>()
  native.setWorkspaceUseProvider(async (_cwd, owner, retireIfIdle) => {
    if (retireIfIdle) idle.set(owner.runtimeId, retireIfIdle)
    return { release: () => { idle.delete(owner.runtimeId) } }
  })
  const sessions = createCompositeSessionService(piSessions, native)
  const clearWatches = vi.fn(async () => true)
  const coordinator = new ActivityCoordinatorService(store, projects, piSessions as unknown as SessionService, piAgents as unknown as AgentRpcManager, clearWatches, sessions, native)
  cleanup.push(() => coordinator.dispose())
  return { dir, cwd, other, store, statePath, native, coordinator, idle, openCodex, openAgy, codexRuntimes, agyRuntimes, send, piSessions, piAgents, piGlobal, piSpace, piPeer, otherPeer, projects, sessions, clearWatches }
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
  if (!global) throw new Error('Missing Chief MCP connection')
  const auth = { url: global.url, authorization: global.http_headers.Authorization }
  const space = await open('space')
  const scoped = openCodex.mock.lastCall?.[0].mcpServers?.apex
  if (!scoped) throw new Error('Missing Space MCP connection')
  const scopedAuth = { url: scoped.url, authorization: scoped.http_headers.Authorization }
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
  expect(await call(scopedAuth, 'session_watch', { target_session_ids: [otherPeer.id] })).toMatchObject({ result: { isError: true } })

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

it('uses the active Native Chief when a reviewed handoff has no saved Chief in that harness', async () => {
  const { dir, store, native, coordinator, piAgents, piPeer, piGlobal, projects, sessions, send } = await fixture()
  const agents = createCompositeAgentManager(piAgents, native)
  const handoffs = new HandoffService({
    filePath: join(dir, 'handoffs.json'), projects, sessions, agents: { ...agents, start: piAgents.start, pinAttachment: piAgents.pinAttachment, command: piAgents.command },
    native: createNativeCollaborationAdapter(native), coordinator, globalPath: () => piGlobal.filePath,
    nativeGlobalPath: () => store.snapshot().nativeGlobalCoordinatorSession, activeHarness: () => 'native', grants: () => store.getProjects(),
  })
  const destination = (await handoffs.destinations(piPeer.id)).find((row) => row.kind === 'chief')
  expect(destination?.sessionId).toBe('chief')
  const record = await handoffs.send(piPeer.id, { assignment: 'Route the reviewed work', targetSessionId: 'chief', intent: 'queue', reviewToken: destination?.reviewToken }, undefined, vi.fn())
  expect(record.target).toMatchObject({ kind: 'chief', sessionId: store.snapshot().nativeGlobalCoordinatorSession })
  expect(record.target.sessionId).toMatch(/^native:\/\/codex\//)
  expect(send).toHaveBeenLastCalledWith(expect.stringMatching(/^codex:/), expect.objectContaining({ type: 'prompt', message: expect.stringContaining('Route the reviewed work') }))
})

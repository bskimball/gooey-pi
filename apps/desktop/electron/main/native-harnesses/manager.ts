import { CustomAcpStore, NativeEngineIdSchema } from './custom-acp-store'
import { CustomAcpDriver, probe } from './custom-acp-driver'
import type { CustomAcpProvider, CustomAcpEngineId } from 'apex-core/types/api'
import { randomUUID } from 'node:crypto'
import { clearTimeout, setTimeout } from 'node:timers'
import * as S from 'effect/Schema'
import {
  isCustomAcpEngine,
  nativeEngineDescriptor,
  nativeEngineForRuntimeId,
  resolveEngineModel,
} from 'apex-core/native-engines'
import { NATIVE_EXTERNAL_ENGINE_IDS } from 'apex-core/types/api'
import type {
  ApexEventEnvelope,
  ApexModelCatalog,
  ComposerAutocompleteRequest,
  EditorAutocompleteRequest,
  EditorAutocompleteWarmRequest,
  NativeExternalEngineId,
  NativeHarnessStatusSnapshot,
  NativePermissionMode,
  NativeRelayRequest,
  NativeRelayResult,
  NativeRetryRequest,
  SpecialistRosterEntry,
  RuntimeInfo,
  SessionChangeEvent,
  SessionRecord,
  SpaceRecord,
  TranscriptMessage,
} from 'apex-core/types/api'
import { hydrateAntigravitySpilledOutputs, type AntigravityAcpClient } from './antigravity-acp'
import { AntigravityDriver } from './antigravity-driver'
import { ClaudeAutocompleteClient } from './claude-autocomplete'
import { ClaudeDriver, type ClaudeDriverOptions } from './claude-driver'
import type { CodexAppServerClient } from './codex-app-server'
import { CodexDriver } from './codex-driver'
import { engineStatus, probeExecutable, type EngineDriverHost, type NativeEngineDriver } from './engine-driver'
import { EditorAutocompleteService, type EditorAutocompleteOptions } from './editor-autocomplete'
import { buildThreadContinuityPrompt, initialTurn, isContextOverflowError, stripNativeRouting, threadHistoryPage, trackTurn } from './continuity'
import type { AgentProfileStore } from '../agent-profiles'
import { buildNativeOrchestrationInstructions, nativeCapabilities, NativeDelegationRegistry, type NativeBundledSkillPromptEntry } from './orchestration'
import { delegatingBoard, type BoardParent } from './board-tools'
import { ApexNativeMcpBridge, type NativeMcpServices } from './mcp-bridge'
import { buildRelayPacket, decodeNativeRelayRequest, type RelayGitReader } from './relay'
import { buildCoordinatorInstructions } from '../collaboration/coordinator'
import { redactKnownSecrets } from '../secrets'
import { DesktopSessionProjection } from '../desktop-link-projection'
import { bindingEngines, isEmptySession, NativeSessionStore, parseNativeSessionFile, toNativeSessionFile, transcriptBindings, workspaceKey, type NativeSessionRecord } from './session-store'

const nativeSlashCommand = /^\s*\/(compact|clear|plan|goal)(?:\s+|$)/

const promptSchema = S.Struct({
  message: S.String,
  images: S.optional(S.Array(S.Struct({ type: S.Literal('image'), mimeType: S.String, data: S.String }))),
})

const decodeAttachedPrompt = S.decodeUnknownSync(S.Struct({
  ...promptSchema.fields,
  intent: S.optional(S.Literals(['queue', 'steer'])),
}))

type CoordinatorContext = { space?: Pick<SpaceRecord, 'name' | 'objective'> }

const NativeStartSchema = S.Struct({
  cwd: S.NonEmptyString,
  engine: NativeEngineIdSchema,
  model: S.optional(S.NonEmptyString),
  thinking: S.optional(S.NonEmptyString),
  fast: S.optional(S.Boolean),
  sessionId: S.optional(S.NonEmptyString),
  threadFile: S.optional(S.NonEmptyString),
  resume: S.optional(S.Boolean),
  permissionMode: S.optional(S.Literals(['full', 'supervised'])),
  isSubagent: S.optional(S.Boolean),
  parentRuntimeId: S.optional(S.NonEmptyString),
  parentTurnId: S.optional(S.NonEmptyString),
})

export type NativeStartOptions = typeof NativeStartSchema.Type
type AuthorizedStart = NativeStartOptions & { boardParent?: BoardParent }

export interface NativeHarnessManagerOptions {
  editorAutocomplete?: Omit<EditorAutocompleteOptions, 'authorizeCwd' | 'appVersion'>
  authorizeCwd: (cwd: string) => Promise<string>
  git?: RelayGitReader
  mcpServices?: NativeMcpServices
  agentProfiles?: AgentProfileStore
  customAcp?: CustomAcpStore
  sessionStorePath?: string
  appVersion?: string
  codexBackgroundCompaction?: () => boolean
  codexPromptPredictions?: () => boolean
  antigravityPromptPredictions?: () => boolean
  claudePromptPredictions?: () => boolean
  /** Defaults to Full access, matching the native composer. */
  codexApprovalPolicy?: 'never' | 'on-request'
  /** Optional ceiling on the sandbox selected by the session permission mode. */
  codexSandbox?: 'read-only' | 'workspace-write' | 'danger-full-access'
  /** Defaults to approving ACP permission requests per session. */
  antigravityAutoApprove?: boolean
  codexClient?: CodexAppServerClient
  antigravityClient?: AntigravityAcpClient
  resolveCodex?: () => string
  resolveAntigravity?: () => string
  resolveClaude?: () => string
  loadClaudeSdk?: ClaudeDriverOptions['loadSdk']
  resolveBundledSkills?: (cwd: string) => Promise<readonly NativeBundledSkillPromptEntry[]>
}

function toApexRuntimeInfo(
  raw: RuntimeInfo,
  engine: NativeExternalEngineId,
  threadFile?: string,
): RuntimeInfo {
  return {
    ...raw,
    permissionMode: raw.permissionMode ?? 'full',
    sessionFile: threadFile ?? (raw.sessionId ? toNativeSessionFile(engine, raw.sessionId) : undefined),
    harness: 'native',
    engine,
  }
}

/**
 * Coordinates the Native engines through one driver each, emitting standard
 * ApexEventEnvelopes straight into the shared main-process coalescer.
 */
export class NativeHarnessManager {
  private readonly authorizeCwd: (cwd: string) => Promise<string>
  private readonly git?: RelayGitReader
  private readonly mcpHub?: NativeMcpServices['mcpHub']
  private readonly boards: NativeMcpServices['boards']
  private readonly mcpBridge: ApexNativeMcpBridge
  private readonly delegation: NativeDelegationRegistry
  private readonly childFiles = new Set<string>()
  private readonly sessionStore: NativeSessionStore
  private readonly aliases = new Map<string, string>()
  private readonly threadMutations = new Map<string, Promise<unknown>>()
  private readonly projections = new Map<string, {
    engine: NativeExternalEngineId
    backendSessionId: string
    backendId: string
    options: AuthorizedStart
    coordinator?: CoordinatorContext
    anchorEngine: NativeExternalEngineId
    anchorId: string
    threadFile: string
    projection: DesktopSessionProjection
    pendingContinuityFrom?: number
    turn: typeof initialTurn
    admit?: () => void
    retryOverflow?: () => Promise<Record<string, unknown>>
  }>()
  private readonly sessionListeners = new Set<(event: SessionChangeEvent) => void>()
  private readonly tenantReleases = new Map<string, () => void>()
  private readonly attachmentPins = new Map<string, { count: number }>()
  private coordinatorContexts?: () => ReadonlyMap<string, CoordinatorContext>
  private eventSequence = 0
  private readonly workspaceLeases = new Map<string, { release(): void }>()
  private workspaceUseProvider?: (
    cwd: string,
    owner: { kind: 'agent'; harness: 'native'; runtimeId: string },
    retireIfIdle?: () => Promise<boolean>,
  ) => Promise<{ release(): void }>
  private readonly appVersion: string
  readonly agentProfiles?: AgentProfileStore
  readonly customAcp: CustomAcpStore
  private readonly customDrivers = new Map<CustomAcpEngineId, CustomAcpDriver>()
  private readonly drivers: Record<typeof NATIVE_EXTERNAL_ENGINE_IDS[number], NativeEngineDriver>
  private readonly resolveBundledSkills?: (cwd: string) => Promise<readonly NativeBundledSkillPromptEntry[]>
  private eventSink: (envelope: ApexEventEnvelope) => void = () => undefined
  private readonly subscribers = new Set<(envelope: ApexEventEnvelope) => void>()
  private readonly catalogCache = new Map<NativeExternalEngineId, { at: number; value: ApexModelCatalog }>()
  private readonly catalogRequests = new Map<string, Promise<ApexModelCatalog>>()
  private readonly failedProbes = new Map<NativeExternalEngineId, number>()
  private threads?: { at: number; result: Promise<NativeSessionRecord[]> }
  private readonly discovered = new Map<string, NativeSessionRecord>()
  private disposed = false
  private readonly autocomplete?: EditorAutocompleteService

  constructor(options: NativeHarnessManagerOptions) {
    this.authorizeCwd = options.authorizeCwd
    this.git = options.git
    this.boards = options.mcpServices?.boards
    this.mcpHub = options.mcpServices?.mcpHub
    this.delegation = new NativeDelegationRegistry({
      getCapabilities: async () => nativeCapabilities(await this.nativeCatalog(new Set(), new Set())),
      // Only the registry supplies this path: the authorized tenant cwd or its new detached checkout.
      startChild: (child) => this.startAuthorized({ ...child, isSubagent: true, boardParent: delegatingBoard.getStore() }),
      sendCommand: (id, command) => this.command(id, command),
      sendPrompt: (id, message) => this.command(id, { type: 'prompt', message }),
      stopChild: async (id) => { await this.stop(id) },
      subscribeEvents: (listener) => this.subscribe(listener),
      isChildLive: (id) => this.list().some((runtime) => runtime.runtimeId === id),
      onTaskChange: (parent) => this.sessionsChanged(parent),
    })
    this.mcpBridge = new ApexNativeMcpBridge({
      git: options.git,
      ...options.mcpServices,
      orchestrator: this.delegation,
      codexComputerUse: ({ runtimeId, engine }) => (runtimeId && this.driver(engine).computerUse?.(this.projections.get(runtimeId)?.backendId ?? runtimeId)) || 'unknown',
      threadHistory: { read: async (file, args) => threadHistoryPage(await this.readSession(file), args) },
    })
    this.agentProfiles = options.agentProfiles
    this.customAcp = options.customAcp ?? new CustomAcpStore()
    this.sessionStore = new NativeSessionStore(options.sessionStorePath)
    this.appVersion = options.appVersion ?? '0.0.0'
    if (options.editorAutocomplete) {
      this.autocomplete = new EditorAutocompleteService({
        getClaudeClient: onEvent => new ClaudeAutocompleteClient({ onEvent, resolve: options.resolveClaude, loadSdk: options.loadClaudeSdk }),
        ...options.editorAutocomplete, authorizeCwd: this.authorizeCwd, appVersion: this.appVersion,
      })
    }
    this.resolveBundledSkills = options.resolveBundledSkills
    const host: EngineDriverHost = { onEvent: this.forwardEvent, assertActive: () => this.assertActive() }
    this.drivers = {
      'codex-app-server': new CodexDriver({
        version: this.appVersion,
        backgroundCompaction: options.codexBackgroundCompaction,
        promptPredictions: options.codexPromptPredictions,
        approvalPolicy: options.codexApprovalPolicy,
        sandbox: options.codexSandbox,
        client: options.codexClient,
        resolve: options.resolveCodex,
      }, host),
      'antigravity-acp': new AntigravityDriver({
        version: this.appVersion,
        promptPredictions: options.antigravityPromptPredictions,
        autoApprove: options.antigravityAutoApprove,
        client: options.antigravityClient,
        resolve: options.resolveAntigravity,
      }, host),
      'claude-agent-sdk': new ClaudeDriver({
        version: this.appVersion,
        promptPredictions: options.claudePromptPredictions,
        resolve: options.resolveClaude,
        loadSdk: options.loadClaudeSdk,
      }, host),
    }
  }

  private driver(engine: NativeExternalEngineId): NativeEngineDriver {
    if (!isCustomAcpEngine(engine)) return this.drivers[engine]
    return this.customDriver(engine)
  }

  private customDriver(engine: CustomAcpEngineId) {
    let driver = this.customDrivers.get(engine)
    if (!driver) {
      driver = new CustomAcpDriver(() => this.customAcp.get(engine.slice(4)), {
        onEvent: this.forwardEvent, assertActive: () => this.assertActive(),
      }, this.appVersion)
      this.customDrivers.set(engine, driver)
    }
    return driver
  }

  async testCustomAcp(input: string | CustomAcpProvider) {
    const provider = typeof input === 'string' ? this.customAcp.get(input) : input
    const result = await probe(provider)
    if (result.ok) this.customDriver(`acp-${provider.id}`).rememberModels(provider, result.models ?? [])
    return result
  }

  reconcileDelegatedTasks(parent: string, receipts: SpecialistRosterEntry[]) {
    return this.delegation.reconcile(parent, receipts)
  }

  cancelDelegatedTask(taskId: string, parent: string) {
    return this.delegation.stop(taskId, parent)
  }

  private withParentBoard<T>(taskId: string, sessionKey: string | undefined, launch: () => T): T {
    if (!this.boards || !sessionKey) return launch()
    const cwd = this.getForSession(sessionKey)?.cwd ?? this.sessionStore.getByFilePath(sessionKey)?.cwd
    if (!cwd) return launch()
    let role: string | undefined
    try {
      role = this.delegation.status(taskId).role
    } catch {
      // Preserve the registry's own unknown-task response for retry and messaging.
      return launch()
    }
    return delegatingBoard.run({ sessionKey, cwd, role }, launch)
  }

  async retryDelegatedTask(request: NativeRetryRequest) {
    return this.withParentBoard(request.taskId, request.parentSessionFile, () =>
      this.delegation.retry(request, this.getForSession(request.parentSessionFile)))
  }

  refreshDelegatedTask(taskId: string, parent: string) {
    return this.delegation.check(taskId, parent)
  }

  async messageDelegatedTask(taskId: string, message: string, scope?: { parentThreadFile?: string; childThreadFile?: string; permissionMode?: 'full' | 'supervised' }): Promise<{ ok: boolean; status: string; error?: string }> {
    return this.withParentBoard(taskId, scope?.parentThreadFile, () => this.delegation.sendMessage(taskId, message, scope))
  }

  pruneOrphanedWorktrees(maxAgeMs?: number): Promise<{ removed: string[]; skipped: number }> {
    return this.delegation.pruneOrphanedWorktrees(maxAgeMs)
  }

  pruneEmptySessions(): number {
    let active: Set<RuntimeInfo['sessionFile']> | undefined
    const contexts = this.coordinatorContexts?.()
    return this.sessionStore.pruneEmpty(record => {
      const file = toNativeSessionFile(record.engine, record.nativeSessionId)
      if (contexts?.has(file)) return true
      active ??= new Set(this.list().map(runtime => runtime.sessionFile))
      return active.has(file)
    })
  }

  setCoordinatorContextProvider(provider: () => ReadonlyMap<string, CoordinatorContext>): void {
    this.coordinatorContexts = provider
    this.pruneEmptySessions()
  }

  setCollaborationBridge(bridge: NativeMcpServices['collaboration']): void {
    this.mcpBridge.setCollaborationBridge(bridge)
  }

  private *coordinatorBackends(records: Iterable<NativeSessionRecord>, contexts?: ReadonlyMap<string, CoordinatorContext>): Iterable<string> {
    for (const record of records) {
      const anchor = toNativeSessionFile(record.engine, record.nativeSessionId)
      if (!record.coordinator && !contexts?.has(anchor)) continue
      // Only the anchor is a public identity. Neither the current binding nor an exhausted
      // backend may be opened or discovered as a separate thread.
      yield* record.coordinator?.retiredBackends ?? []
      for (const engine of bindingEngines(record)) {
        const id = record.bindings?.[engine]?.sessionId
        if (!id) continue
        const file = toNativeSessionFile(engine, id)
        if (file !== anchor) yield file
      }
    }
  }

  private isCoordinatorBackend(filePath: string, contexts = this.coordinatorContexts?.()): boolean {
    for (const file of this.coordinatorBackends(this.sessionStore.list(), contexts)) if (file === filePath) return true
    return false
  }

  setWorkspaceUseProvider(
    provider: (
      cwd: string,
      owner: { kind: 'agent'; harness: 'native'; runtimeId: string },
      retireIfIdle?: () => Promise<boolean>,
    ) => Promise<{ release(): void }>,
  ): void {
    this.workspaceUseProvider = provider
  }

  private releaseWorkspaceLease(runtimeId: string): void {
    const lease = this.workspaceLeases.get(runtimeId)
    if (!lease) return
    this.workspaceLeases.delete(runtimeId)
    lease.release()
  }

  setEventSink(sink: (envelope: ApexEventEnvelope) => void): void {
    this.eventSink = sink
  }

  subscribe(sink: (envelope: ApexEventEnvelope) => void): () => void {
    this.subscribers.add(sink)
    return () => {
      this.subscribers.delete(sink)
    }
  }

  getForSession(sessionFile: string): RuntimeInfo | undefined {
    return this.list().find((runtime) => runtime.sessionFile === sessionFile)
  }

  sessionSnapshot(runtimeId: string) {
    return { messages: this.currentMessages(runtimeId), dialogs: this.projections.get(runtimeId)?.projection.pendingDialogs() ?? [] }
  }

  sessionSnapshotWithMeta(runtimeId: string) {
    const runtime = this.list().find((item) => item.runtimeId === runtimeId)
    if (!runtime) throw new Error('Native runtime is not available')
    return structuredClone({ runtime, ...this.sessionSnapshot(runtimeId), eventSequence: this.eventSequence })
  }

  pinAttachment(runtimeId: string): () => void {
    const pin = this.attachmentPins.get(runtimeId) ?? { count: 0 }
    this.attachmentPins.set(runtimeId, pin)
    pin.count++
    let released = false
    return () => {
      if (released) return
      released = true
      if (--pin.count === 0 && this.attachmentPins.get(runtimeId) === pin) this.attachmentPins.delete(runtimeId)
    }
  }

  onSessionsChanged(listener: (event: SessionChangeEvent) => void): () => void {
    this.sessionListeners.add(listener)
    return () => this.sessionListeners.delete(listener)
  }

  private sessionsChanged(filePath?: string): void {
    for (const listener of this.sessionListeners) listener({ filePath, harness: 'native' })
  }

  private async discoverThreads(): Promise<NativeSessionRecord[]> {
    return (await Promise.all(NATIVE_EXTERNAL_ENGINE_IDS.map((engine) => this.discoverEngineThreads(engine)))).flat()
  }

  private async discoverEngineThreads(engine: NativeExternalEngineId): Promise<NativeSessionRecord[]> {
    const driver = this.driver(engine)
    if (!driver.listThreads || (!driver.started && !probeExecutable(() => driver.executable()).available)) return []
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const threads = await Promise.race([
        driver.listThreads(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Thread discovery timed out')), 5_000) }),
      ])
      const millis = (value?: number) => {
        if (value === undefined) return undefined
        const time = value < 1e12 ? value * 1000 : value
        return Number.isFinite(new Date(time).getTime()) ? time : undefined
      }
      for (const [file, record] of this.discovered) if (record.engine === engine) this.discovered.delete(file)
      const records: NativeSessionRecord[] = []
      for (const thread of threads) {
        if (!thread.cwd) continue
        const createdAt = millis(thread.createdAt)
        const record: NativeSessionRecord = {
          engine, nativeSessionId: thread.id, cwd: thread.cwd, model: thread.model,
          title: stripNativeRouting(thread.title ?? '').slice(0, 200) || undefined, firstPrompt: stripNativeRouting(thread.preview ?? '').slice(0, 500) || undefined, createdAt, updatedAt: millis(thread.updatedAt) ?? createdAt ?? 0,
        }
        this.discovered.set(toNativeSessionFile(engine, thread.id), record)
        records.push(record)
      }
      return records
    } catch { return [] } finally { clearTimeout(timer) }
  }

  async listSessions(projectPath?: string, includeArchived = false): Promise<SessionRecord[]> {
    if (!this.threads || Date.now() - this.threads.at >= 30_000) {
      this.threads = { at: Date.now(), result: this.discoverThreads() }
    }
    const threads = await this.threads.result
    const project = projectPath && workspaceKey(projectPath)
    const records = new Map(this.sessionStore.list().map((record) => [toNativeSessionFile(record.engine, record.nativeSessionId), record]))
    const contexts = this.coordinatorContexts?.()
    const isolated = new Set(this.coordinatorBackends(records.values(), contexts))
    const liveCoordinators = new Set([...this.projections.values()].filter((live) => live.coordinator).map((live) => live.threadFile))
    const live = new Map(this.list().map((runtime) => [runtime.sessionFile, runtime]))
    for (const [file, runtime] of live) {
      if (!file || records.has(file)) continue
      const session = parseNativeSessionFile(file)
      if (session) records.set(file, { ...session, cwd: runtime.cwd, updatedAt: Date.now() })
    }
    // Discovery also returns the backend IDs of threads anchored on another engine.
    const aliases = new Set([...records.values()].flatMap((record) => bindingEngines(record).flatMap((engine) => {
      const id = record.bindings?.[engine]?.sessionId
      return id && id !== record.nativeSessionId ? [toNativeSessionFile(engine, id)] : []
    })))
    for (const thread of threads) {
      const file = toNativeSessionFile(thread.engine, thread.nativeSessionId)
      if (aliases.has(file) || this.sessionStore.get(thread.engine, thread.nativeSessionId)?.isSubagent) continue
      const local = records.get(file)
      records.set(file, local ? { ...thread, ...local } : thread)
    }
    const rows: SessionRecord[] = []
    for (const [filePath, record] of records) {
      if (isolated.has(filePath) || this.childFiles.has(filePath) || record.isSubagent || (record.archived && !includeArchived) || (project && workspaceKey(record.cwd) !== project)) continue
      const runtime = live.get(filePath)
      const coordinator = record.coordinator || contexts?.has(filePath) || liveCoordinators.has(filePath)
      if (!runtime && !coordinator && isEmptySession(record)) continue
      const effectiveEngine = record.activeEngine ?? record.engine
      const outcome = runtime && this.projections.get(runtime.runtimeId)?.turn.value
      const status: SessionRecord['status'] = runtime?.isStreaming ? 'running' : !outcome || outcome === 'running' ? 'idle' : outcome === 'complete' ? 'complete' : 'failed'
      const row = {
        id: filePath, filePath, harness: 'native' as const, projectPath: record.cwd, depth: 0,
        provider: nativeEngineDescriptor(effectiveEngine).provider,
        model: runtime?.model?.id ?? record.model, thinkingLevel: runtime?.thinkingLevel ?? record.thinking,
        status, ...(coordinator ? { role: 'coordinator' as const } : {}),
        title: record.title || record.firstPrompt || 'New session', firstPrompt: record.firstPrompt,
        preview: record.firstPrompt, archived: record.archived ?? false, messageCount: record.messageCount ?? 0,
        createdAt: new Date(record.createdAt ?? record.updatedAt).toISOString(),
        updatedAt: new Date(record.updatedAt).toISOString(),
      }
      rows.push(row)
    }
    return rows.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
  }

  async getSessionRecord(filePath: string): Promise<SessionRecord | undefined> {
    const parsed = parseNativeSessionFile(filePath)
    if (!parsed) return undefined
    const contexts = this.coordinatorContexts?.()
    if (this.isCoordinatorBackend(filePath, contexts)) return undefined
    const existing = this.sessionStore.getByFilePath(filePath) ?? this.discovered.get(filePath)
    if (!existing) {
      const all = await this.listSessions(undefined, true)
      return all.find((row) => row.filePath === filePath)
    }
    if (existing.isSubagent || this.childFiles.has(filePath)) return undefined
    const effectiveEngine = existing.activeEngine ?? existing.engine
    return {
      ...(existing.coordinator || contexts?.has(filePath) ? { role: 'coordinator' } : {}),
      id: filePath,
      filePath,
      harness: 'native',
      projectPath: existing.cwd,
      depth: 0,
      provider: nativeEngineDescriptor(effectiveEngine).provider,
      model: existing.model,
      thinkingLevel: existing.thinking,
      status: 'idle',
      title: existing.title || existing.firstPrompt || 'New session',
      preview: existing.firstPrompt,
      archived: existing.archived ?? false,
      createdAt: new Date(existing.createdAt ?? existing.updatedAt).toISOString(),
      updatedAt: new Date(existing.updatedAt).toISOString(),
    }
  }

  async importSession(options: {
    cwd: string
    title?: string
    firstPrompt?: string
    messages: readonly TranscriptMessage[]
    sourceFile?: string
    engine?: NativeExternalEngineId
  }): Promise<SessionRecord> {
    const cwd = await this.authorizeCwd(options.cwd)
    const engine: NativeExternalEngineId = options.engine ?? 'antigravity-acp'
    const nativeSessionId = randomUUID()
    const filePath = toNativeSessionFile(engine, nativeSessionId)
    const now = Date.now()
    const firstUserText = redactKnownSecrets(stripNativeRouting(options.firstPrompt?.trim()
      || options.messages.find((m) => m.role === 'user')?.parts.find((p): p is Extract<typeof p, { type: 'text' }> => p.type === 'text' && Boolean(p.text.trim()))?.text.trim() || '')).slice(0, 500)
    const title = redactKnownSecrets(stripNativeRouting(options.title ?? '')).slice(0, 200) || firstUserText?.slice(0, 100) || 'Imported session'
    const copied = options.messages.map((m) => ({ ...m, parts: [...m.parts] }))
    this.sessionStore.saveTranscript(engine, nativeSessionId, copied)
    this.sessionStore.upsert({
      engine,
      activeEngine: engine,
      cwd,
      nativeSessionId,
      title,
      firstPrompt: firstUserText,
      importedFrom: options.sourceFile ?? 'pi',
      messageCount: copied.length,
      createdAt: now,
      updatedAt: now,
    })
    await this.sessionStore.flush()
    this.sessionsChanged(filePath)
    return {
      id: filePath,
      filePath,
      harness: 'native',
      projectPath: cwd,
      depth: 0,
      provider: nativeEngineDescriptor(engine).provider,
      status: 'idle',
      title,
      preview: firstUserText,
      archived: false,
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
    }
  }

  async readSession(filePath: string, requestedCwd?: string): Promise<TranscriptMessage[]> {
    const session = parseNativeSessionFile(filePath)
    if (!session || this.isCoordinatorBackend(filePath)) return []
    const { engine, nativeSessionId } = session
    for (const live of this.projections.values()) {
      if (live.threadFile === filePath) {
        return live.projection.messages
      }
    }
    const stored = this.sessionStore.get(engine, nativeSessionId)
    let verified: string | undefined
    if (!stored) {
      const reported = this.discovered.get(filePath)?.cwd ?? await this.driver(engine).sessionCwd(nativeSessionId)
      verified = await this.authorizeCwd(reported)
      if (workspaceKey(verified) !== workspaceKey(reported) || (requestedCwd && workspaceKey(verified) !== workspaceKey(requestedCwd))) throw new Error('Native session belongs to another workspace')
    }
    const local = hydrateAntigravitySpilledOutputs(await this.sessionStore.readTranscriptAsync(engine, nativeSessionId))
    return local.length ? local : await this.driver(engine).readThread?.(nativeSessionId, verified) ?? local
  }

  private editableSession(filePath: string) {
    if (this.isCoordinatorBackend(filePath)) return undefined
    const session = parseNativeSessionFile(filePath)
    const discovered = this.discovered.get(filePath)
    if (discovered && !this.sessionStore.get(discovered.engine, discovered.nativeSessionId)) this.sessionStore.upsert(discovered)
    return session
  }

  async renameSession(filePath: string, title: string): Promise<boolean> {
    const session = this.editableSession(filePath)
    if (!session || !this.sessionStore.rename(session.engine, session.nativeSessionId, title)) return false
    await this.sessionStore.flush()
    this.sessionsChanged(filePath)
    return true
  }

  async archiveSession(filePath: string, archived: boolean): Promise<boolean> {
    const session = this.editableSession(filePath)
    if (!session || !this.sessionStore.setArchived(session.engine, session.nativeSessionId, archived)) return false
    await this.sessionStore.flush()
    this.sessionsChanged(filePath)
    return true
  }

  private currentMessages(runtimeId: string): TranscriptMessage[] {
    return this.projections.get(runtimeId)?.projection.messages ?? []
  }

  private persist(runtimeId: string, prompt?: string, synced = false, notify = true): void {
    const live = this.projections.get(runtimeId)
    if (!live) return
    const { engine, anchorEngine, anchorId, threadFile, backendSessionId } = live
    const messages = this.currentMessages(runtimeId)
    this.sessionStore.saveTranscript(anchorEngine, anchorId, messages)
    if (this.childFiles.has(threadFile)) return
    const record = this.sessionStore.get(anchorEngine, anchorId)
    if (!record) return
    const firstPrompt = record.firstPrompt ?? (prompt !== undefined ? redactKnownSecrets(stripNativeRouting(prompt)).slice(0, 500) : undefined)
    const bindings = synced ? {
      ...record.bindings, [engine]: { sessionId: backendSessionId, syncedMessageCount: messages.length },
    } : record.bindings
    this.sessionStore.upsert({
      ...record, bindings, updatedAt: Date.now(), messageCount: messages.length,
      firstPrompt, title: record.title ?? firstPrompt?.trim().slice(0, 100),
    })
    if (record.firstPrompt === undefined && prompt !== undefined) {
      this.forwardEvent({ runtimeId, event: { type: 'session_persisted', sessionFile: threadFile, harness: 'native' } })
    }
    if (notify) this.sessionsChanged(threadFile)
  }

  private forwardEvent = (envelope: ApexEventEnvelope): void => {
    const raw = envelope.event
    const event = (raw.type === 'tool_execution_start' || raw.type === 'tool_execution_end') &&
      (typeof raw.timestamp !== 'number' || !Number.isFinite(raw.timestamp))
      ? { ...raw, timestamp: Date.now() }
      : raw
    const runtimeId = this.aliases.get(envelope.runtimeId) ?? envelope.runtimeId
    const live = this.projections.get(runtimeId)
    // A prediction is an ephemeral composer hint. Keep it out of transcript replay and worker events.
    if (event.type === 'prompt_prediction') {
      if (live?.backendId === envelope.runtimeId && live.turn.matches('complete')) {
        this.eventSink({ ...envelope, runtimeId, harness: 'native', sequence: ++this.eventSequence })
      }
      return
    }
    let normalized: Record<string, unknown> | undefined
    if (live) {
      if (event.type === 'agent_start' || event.type === 'message_update' || event.type === 'message_end' || event.type === 'agent_end') live.admit?.()
      live.turn = trackTurn(live.turn, event)
      if (live.turn.matches('overflow') && live.retryOverflow && event.type !== 'runtime_exit') {
        if (event.type === 'agent_end') {
          const retry = live.retryOverflow
          live.retryOverflow = undefined
          void retry().then(result => {
            if (result.success === false) this.endFailedTurn(runtimeId, result.error)
          }).catch(error => this.endFailedTurn(runtimeId, error))
        }
        return
      }
      normalized = live.projection.apply(event)
      if (event.type === 'agent_end' || event.type === 'runtime_exit') {
        live.projection.dialogs.clear()
        live.retryOverflow = undefined
        if (event.type === 'agent_end' && live.turn.matches('complete')) live.pendingContinuityFrom = undefined
      }
      if (event.type === 'agent_end' || event.type === 'message_end' || event.type === 'runtime_exit') {
        try {
          this.persist(runtimeId, undefined, event.type === 'agent_end' && live.turn.matches('complete'), event.type !== 'runtime_exit')
        } catch (error) {
          // A disk error must not swallow the daemon's terminal event.
          process.emitWarning(`Could not persist native transcript: ${String(error)}`)
        }
      }
    }
    if (event.type === 'runtime_exit') {
      this.delegation.cancelChildrenOf(runtimeId)
      this.tenantReleases.get(runtimeId)?.()
      this.tenantReleases.delete(runtimeId)
      this.releaseWorkspaceLease(runtimeId)
      this.aliases.delete(envelope.runtimeId)
      this.projections.delete(runtimeId)
      this.attachmentPins.delete(runtimeId)
    }
    const native = { ...envelope, runtimeId, harness: 'native' as const, sequence: ++this.eventSequence,
      event: event.type === 'runtime_exit' && live ? { ...event, sessionFile: live.threadFile } : event }
    this.eventSink(native)
    for (const subscriber of this.subscribers) subscriber(native)
    if (normalized) {
      const normalizedEnvelope = { runtimeId, harness: 'native' as const, event: normalized, sequence: ++this.eventSequence }
      this.eventSink(normalizedEnvelope)
      for (const subscriber of this.subscribers) subscriber(normalizedEnvelope)
    }
    // Deliver the exit before a catalog refresh can mistake a detached, failed turn for completion.
    if (event.type === 'runtime_exit' && live && !this.childFiles.has(live.threadFile)) this.sessionsChanged(live.threadFile)
  }

  private assertActive(): void {
    if (this.disposed) throw new Error('NativeHarnessManager has been disposed')
  }

  private driverFor(runtimeId: string): NativeEngineDriver | undefined {
    const engine = nativeEngineForRuntimeId(runtimeId)
    return engine && this.driver(engine)
  }

  owns(runtimeId: unknown): runtimeId is string {
    return typeof runtimeId === 'string' && nativeEngineForRuntimeId(runtimeId) !== undefined
  }

  status(): NativeHarnessStatusSnapshot {
    return {
      engines: {
        'codex-app-server': engineStatus('codex-app-server', this.drivers['codex-app-server']),
        'antigravity-acp': engineStatus('antigravity-acp', this.drivers['antigravity-acp']),
        'claude-agent-sdk': engineStatus('claude-agent-sdk', this.drivers['claude-agent-sdk']),
      },
    }
  }

  async start(rawOptions: unknown): Promise<RuntimeInfo> {
    const options = S.decodeUnknownSync(NativeStartSchema)(rawOptions)
    return this.startAuthorized({ ...options, cwd: await this.authorizeCwd(options.cwd) })
  }

  async startCoordinator(options: Omit<NativeStartOptions, 'isSubagent' | 'parentRuntimeId' | 'parentTurnId' | 'sessionId' | 'resume'>, space?: CoordinatorContext['space']): Promise<RuntimeInfo> {
    const cwd = await this.authorizeCwd(options.cwd)
    const context = options.threadFile ? this.coordinatorContexts?.().get(options.threadFile) : undefined
    return this.startAuthorized({ ...options, cwd }, context ?? { space })
  }

  resumeSession(cwd: string, threadFile: string): Promise<RuntimeInfo> {
    const engine = this.sessionStore.getByFilePath(threadFile)?.activeEngine ?? parseNativeSessionFile(threadFile)?.engine
    if (!engine) throw new Error('Invalid Native session path')
    if (this.coordinatorContexts?.().has(threadFile)) return this.startCoordinator({ cwd, engine, threadFile })
    return this.start({ cwd, engine, threadFile })
  }

  // The public thread owns policy across daemon replacements. Take the queue before
  // reading effective permissions and keep it until the new binding is published.
  private async withThreadMutation<T>(file: string, mutate: () => Promise<T>): Promise<T> {
    const previous = this.threadMutations.get(file) ?? Promise.resolve()
    const current = previous.catch(() => undefined).then(mutate)
    this.threadMutations.set(file, current)
    try { return await current }
    finally { if (this.threadMutations.get(file) === current) this.threadMutations.delete(file) }
  }

  private startAuthorized(options: AuthorizedStart, coordinator?: CoordinatorContext): Promise<RuntimeInfo> {
    const { cwd, engine } = options
    const sessionId = options.sessionId ?? (!options.threadFile && options.resume ? this.sessionStore.getLatest(engine, cwd)?.nativeSessionId : undefined)
    const file = options.threadFile ?? (sessionId && toNativeSessionFile(engine, sessionId))
    const start = () => this.launchAuthorized(options, file, undefined, false, coordinator)
    return file ? this.withThreadMutation(file, start) : start()
  }

  private async launchAuthorized(options: AuthorizedStart, requestedFile?: string, replacing?: RuntimeInfo, overflow = false, coordinator?: CoordinatorContext): Promise<RuntimeInfo> {
    const { cwd, engine, parentRuntimeId } = options
    const driver = this.driver(engine)
    const previous = replacing && this.projections.get(replacing.runtimeId)
    const anchor = parseNativeSessionFile(requestedFile)
    const threadFile = anchor ? requestedFile : undefined
    const persisted = threadFile ? this.sessionStore.getByFilePath(threadFile) ?? this.discovered.get(threadFile) : undefined
    if (persisted && workspaceKey(persisted.cwd) !== workspaceKey(cwd)) throw new Error('Native session belongs to another workspace')
    const isSubagent = persisted?.isSubagent ?? options.isSubagent
    if (coordinator && isSubagent) throw new Error('A delegated session cannot be a coordinator')
    if (threadFile) {
      const contexts = this.coordinatorContexts?.()
      if (this.isCoordinatorBackend(threadFile, contexts) || (!coordinator && (persisted?.coordinator || contexts?.has(threadFile)))) {
        throw new Error('Open a coordinator session through Activity')
      }
    }
    const liveMode = coordinator && threadFile ? this.getForSession(threadFile)?.permissionMode : undefined
    const permissionMode: NativePermissionMode = replacing?.permissionMode ?? options.permissionMode ?? liveMode
      ?? (coordinator ? persisted?.coordinator?.permissionMode ?? 'supervised' : driver.supervisedByDefault ? 'supervised' : 'full')
    const binding = persisted?.bindings?.[engine]
    const isImportedUnbound = Boolean(persisted?.importedFrom && !binding)
    const targetSessionId = replacing || isImportedUnbound
      ? undefined
      : binding?.sessionId ?? (anchor?.engine === engine ? anchor.nativeSessionId : undefined)
    const prior = threadFile ? await this.readSession(threadFile, cwd) : undefined
    if (threadFile) {
      for (const old of this.list()) {
        if (old.sessionFile !== threadFile || old.engine === engine) continue
        if (old.isStreaming) throw new Error('Cannot switch engines while the thread is streaming')
        if (!(await this.stopRuntime(old.runtimeId))) throw new Error('Could not detach the previous native engine')
      }
    }
    const model = resolveEngineModel(engine, options.model ?? persisted?.model)
    const thinking = options.thinking ?? persisted?.thinking

    await this.mcpBridge.start()
    const { boardParent } = options
    const tenant = this.mcpBridge.registerTenant({ cwd, engine, boardParent, isChild: isSubagent, permissionMode, threadFile, sessionKey: threadFile }, !threadFile && !isSubagent, Boolean(coordinator))
    const mcpServers = this.mcpHub?.listPromptServers?.(cwd, nativeEngineDescriptor(engine).nativeComputerUse ? 'unknown' : undefined)
    const bundledSkills = this.resolveBundledSkills ? await this.resolveBundledSkills(cwd) : undefined
    let agentProfiles
    if (!isSubagent) {
      try { agentProfiles = this.agentProfiles?.list() }
      catch (error) { console.warn('Skipping unavailable agent profiles', error) }
    }
    const orchestration = buildNativeOrchestrationInstructions(engine, { isSubagent, mcpServers, bundledSkills, agentProfiles })
    const instructions = coordinator ? `${orchestration}\n\n${buildCoordinatorInstructions(coordinator.space, 'native')}` : orchestration
    const launch = (sessionId?: string) => driver.start({
      cwd, sessionId, model, thinking, fast: options.fast, permissionMode, instructions, tenant,
      hubServers: mcpServers?.map(({ id }) => id),
      isSubagent: Boolean(isSubagent), predictions: !isSubagent && !coordinator, parentTurnId: options.parentTurnId,
      parentBackendId: parentRuntimeId && (this.projections.get(parentRuntimeId)?.backendId ?? parentRuntimeId),
    })
    try {
      const started = await launch(targetSessionId).catch((error) => {
        if (!persisted || options.sessionId || options.threadFile || replacing) throw error
        return launch()
      })
      if (workspaceKey(started.cwd) !== workspaceKey(cwd)) throw new Error('Native session belongs to another workspace')
      const runtime = toApexRuntimeInfo({ ...started, permissionMode }, engine, threadFile)
      const backendId = started.runtimeId
      if (started.permissionMode && started.permissionMode !== permissionMode) {
        const result = await this.dispatch(backendId, 'set_permission_mode', { type: 'set_permission_mode', mode: permissionMode })
        if (result.success === false) throw new Error('Could not set native permission mode')
      }
      if (replacing) {
        // Keep the public runtime ID stable. Only retire its backend after the replacement is ready.
        if (backendId === previous?.backendId) throw new Error('Backend reused the exhausted thread')
        try {
          if (!previous || !started.sessionId || previous !== this.projections.get(replacing.runtimeId)) throw new Error('Native thread changed during reset')
          if (!(await driver.detach(previous.backendId))) throw new Error('Could not detach native thread')
          if (this.disposed || previous !== this.projections.get(replacing.runtimeId)) throw new Error('Native thread changed during reset')
        } catch (error) {
          await driver.detach(backendId).catch(() => undefined)
          throw error
        }
        this.aliases.delete(previous.backendId)
        this.aliases.set(backendId, replacing.runtimeId)
      }
      runtime.runtimeId = this.aliases.get(backendId) ?? backendId
      if (this.workspaceUseProvider && !this.workspaceLeases.has(runtime.runtimeId)) {
        const lease = await this.workspaceUseProvider(
          runtime.cwd,
          { kind: 'agent', harness: 'native', runtimeId: runtime.runtimeId },
          async () => {
            const live = this.list().find((item) => item.runtimeId === runtime.runtimeId)
            if (!live || live.isStreaming || this.attachmentPins.has(runtime.runtimeId)) return false
            return this.stop(runtime.runtimeId)
          },
        )
        this.workspaceLeases.set(runtime.runtimeId, lease)
      }
      this.mcpBridge.bindTenantRuntime(tenant.tenantKey, runtime.runtimeId, runtime.sessionFile)
      this.tenantReleases.get(runtime.runtimeId)?.()
      this.tenantReleases.set(runtime.runtimeId, () => {
        tenant.release()
        try {
          this.boards?.releaseClaimsForRuntime(runtime.runtimeId)
        } catch (error) {
          console.warn('Could not release task claims', error)
        }
      })
      if (runtime.sessionId && runtime.sessionFile) {
        const backendSessionId = runtime.sessionId
        const anchorEngine = anchor?.engine ?? engine
        const anchorId = anchor?.nativeSessionId ?? backendSessionId
        const existing = this.sessionStore.getByFilePath(runtime.sessionFile) ?? this.discovered.get(runtime.sessionFile)
        const messages = prior ?? (targetSessionId === backendSessionId ? await this.readSession(runtime.sessionFile) : [])
        // Legacy records already have all prior turns on their original engine; imported sessions must seed continuity on first turn.
        const bindings = transcriptBindings(existing, messages.length)
        if (!existing?.importedFrom) {
          bindings[anchorEngine] ??= { sessionId: anchorId, syncedMessageCount: messages.length }
        }
        const syncedCount = overflow ? 0 : replacing ? messages.length : targetSessionId === backendSessionId
          ? Math.min(bindings[engine]?.syncedMessageCount ?? messages.length, messages.length) : 0
        const now = Date.now()
        if (isSubagent) {
          this.childFiles.add(runtime.sessionFile)
          this.sessionStore.upsert({
            ...existing, engine: anchorEngine, cwd, nativeSessionId: anchorId, model, thinking, activeEngine: engine,
            isSubagent: true,
            messageCount: messages.length, bindings: { ...bindings, [engine]: { sessionId: backendSessionId, syncedMessageCount: syncedCount } },
            createdAt: existing?.createdAt ?? existing?.updatedAt ?? now, updatedAt: now,
          })
        } else {
          const retiredFile = previous && toNativeSessionFile(previous.engine, previous.backendSessionId)
          const retiredBackends = existing?.coordinator?.retiredBackends ?? []
          this.sessionStore.upsert({
            ...existing, engine: anchorEngine, cwd, nativeSessionId: anchorId, model, thinking, activeEngine: engine,
            ...(coordinator ? { coordinator: {
              permissionMode,
              retiredBackends: retiredFile && retiredFile !== runtime.sessionFile && !retiredBackends.includes(retiredFile) ? [...retiredBackends, retiredFile] : retiredBackends,
            } } : {}),
            messageCount: messages.length, bindings: { ...bindings, [engine]: { sessionId: backendSessionId, syncedMessageCount: syncedCount } },
            createdAt: existing?.createdAt ?? existing?.updatedAt ?? now, updatedAt: now,
          })
        }
        this.projections.set(runtime.runtimeId, {
          engine, backendSessionId, backendId, options, coordinator, anchorEngine, anchorId, threadFile: runtime.sessionFile,
          projection: new DesktopSessionProjection(messages), turn: initialTurn,
          pendingContinuityFrom: messages.length > syncedCount ? syncedCount : undefined,
        })
        if (coordinator) await this.sessionStore.flush()
        if (threadFile && existing?.activeEngine !== engine) this.sessionsChanged(runtime.sessionFile)
      }
      return runtime
    } catch (error) {
      tenant.release()
      throw error
    }
  }

  private async resetContext(runtimeId: string, overflow = false) {
    const live = this.projections.get(runtimeId)
    if (!live) throw new Error('Cannot reset an unavailable or streaming thread')
    await this.withThreadMutation(live.threadFile, async () => {
      const runtime = this.list().find(row => row.runtimeId === runtimeId)
      if (!runtime || runtime.isStreaming || live !== this.projections.get(runtimeId)) throw new Error('Cannot reset an unavailable or streaming thread')
      await this.launchAuthorized({ ...live.options, threadFile: live.threadFile, sessionId: undefined, model: runtime.model?.id ?? live.options.model,
        thinking: runtime.thinkingLevel ?? live.options.thinking, fast: runtime.serviceTier ? runtime.serviceTier === 'priority' : live.options.fast }, live.threadFile, runtime, overflow,
        live.coordinator && (this.coordinatorContexts?.().get(live.threadFile) ?? live.coordinator))
    })
  }

  async command(runtimeId: string, rawCommand: Record<string, unknown>): Promise<Record<string, unknown>> {
    const commandType = typeof rawCommand.type === 'string' ? rawCommand.type : ''
    if (commandType === 'attached_prompt') {
      const { message, images, intent = 'queue' } = decodeAttachedPrompt(rawCommand)
      const runtime = this.list().find((item) => item.runtimeId === runtimeId)
      if (!runtime) throw new Error('Native runtime is not available')
      if (runtime.isStreaming && nativeSlashCommand.test(message)) throw new Error('Stop the current turn before running a Native slash command')
      const type = runtime.isStreaming ? (intent === 'steer' ? 'steer' : 'follow_up') : 'prompt'
      const command = { type, message, ...(images ? { images } : {}) }
      const engine = nativeEngineForRuntimeId(runtimeId)
      if (type !== 'prompt' || !engine || !nativeEngineDescriptor(engine).promptSettlesAtTurnEnd) return this.command(runtimeId, command)
      // Attachments only wait for admission, not for the turn to end.
      let unsubscribe = () => {}
      const admitted = new Promise<Record<string, unknown>>((resolve) => {
        unsubscribe = this.subscribe(({ runtimeId: id, event }) => {
          if (id === runtimeId && event.type === 'agent_start') resolve({ success: true })
        })
      })
      try { return await Promise.race([admitted, this.command(runtimeId, command)]) }
      finally { unsubscribe() }
    }
    if (commandType === 'abort') this.delegation.cancelChildrenOf(runtimeId)
    if (commandType === 'set_permission_mode') {
      const mode = S.decodeUnknownSync(S.Literals(['full', 'supervised']))(rawCommand.mode)
      const threadFile = this.projections.get(runtimeId)?.threadFile
      if (!threadFile) throw new Error('Native runtime is not available')
      return this.withThreadMutation(threadFile, async () => {
        // Context reset keeps the public runtime ID; an engine switch does not.
        const live = this.projections.get(runtimeId)
        if (live?.threadFile !== threadFile) throw new Error('Native runtime changed before updating permissions')
        const result = await this.dispatch(runtimeId, commandType, { type: commandType, mode })
        if (result.success !== false) {
          if (live !== this.projections.get(runtimeId)) throw new Error('Native runtime changed while updating permissions')
          this.mcpBridge.setPermissionMode(runtimeId, mode)
          if (live.coordinator) {
            const record = this.sessionStore.get(live.anchorEngine, live.anchorId)
            if (record?.coordinator) {
              this.sessionStore.upsert({ ...record, coordinator: { ...record.coordinator, permissionMode: mode } })
              await this.sessionStore.flush()
            }
          }
        }
        return result
      })
    }
    const live = this.projections.get(runtimeId)
    if (commandType === 'prompt' || commandType === 'steer' || commandType === 'follow_up' || commandType === 'compact') {
      // Daemons can list their new backend before the manager has published it.
      if (!live) throw new Error('Native runtime is not available')
      const { promptSettlesAtTurnEnd, defersOverflow, goalCommand } = nativeEngineDescriptor(live.engine)
      if (this.threadMutations.has(live.threadFile)) throw new Error('Wait for the Native thread or permissions to finish changing')
      if (commandType !== 'compact') {
        const { message, images } = S.decodeUnknownSync(promptSchema)(rawCommand)
        const content = [{ type: 'text', text: message }, ...(images ?? [])]
        const admit = () => {
          const current = this.projections.get(runtimeId)
          if (!current) return
          const event = { type: 'message_end', message: { role: 'user', content } }
          if (current.coordinator) this.forwardEvent({ runtimeId, event })
          else current.projection.apply(event)
          this.persist(runtimeId, message)
        }
        if (commandType !== 'prompt') {
          // An idle ACP follow-up opens a turn and can stream before the RPC resolves.
          const admitFollowUp = () => { live.admit = undefined; admit() }
          if (commandType === 'follow_up' && promptSettlesAtTurnEnd) live.admit = admitFollowUp
          try {
            const result = await this.dispatch(runtimeId, commandType, rawCommand)
            if (result.accepted === false) return { ...result, success: false, error: result.error ?? 'Native backend refused the message' }
            if (result.success !== false && (commandType !== 'follow_up' || !promptSettlesAtTurnEnd || live.admit === admitFollowUp)) admit()
            return result
          } finally {
            if (live.admit === admitFollowUp) live.admit = undefined
          }
        }
        const slash = nativeSlashCommand.exec(message)
        const action = slash?.[1]
        if (action === 'compact') return this.dispatch(runtimeId, 'compact', { type: 'compact' })
        if (action === 'clear') {
          await this.resetContext(runtimeId)
          return { type: 'response', command: 'prompt', success: true, cleared: true, data: { disposition: 'handled' } }
        }
        const rest = message.slice(slash?.[0].length)
        const goal = action === 'goal' && goalCommand
        const request = action === 'plan' ? `[Plan Mode] Analyze and propose a concrete implementation plan. Do not modify files.\n\n${rest}`
          : action === 'goal' && !goal ? `[Goal] Work autonomously toward this objective and verify the result:\n\n${rest}` : message
        const prior = this.currentMessages(runtimeId)
        const from = live.pendingContinuityFrom
        const wireMessage = !goal && from !== undefined && from < prior.length
          ? buildThreadContinuityPrompt(prior.slice(from), request, { startIndex: from }) : request
        const send = async (message: string) => {
          const result = await this.dispatch(runtimeId, commandType, { ...rawCommand, message })
          if (result.accepted === false) return { ...result, success: false, error: result.error ?? 'Native backend refused the prompt' }
          if (result.success !== false) live.admit?.()
          return result
        }
        // ACP awaits the entire turn. Its start event admits the message before any deltas.
        live.admit = () => {
          live.admit = undefined
          admit()
        }
        live.turn = initialTurn
        live.retryOverflow = prior.length ? async () => {
          live.retryOverflow = undefined
          await this.resetContext(runtimeId, true)
          if (this.threadMutations.has(live.threadFile)) throw new Error('Retry the prompt after the Native thread or permissions finish changing')
          const replacement = this.projections.get(runtimeId)
          if (replacement && live.admit) replacement.admit = () => {
            replacement.admit = undefined
            live.admit?.()
          }
          try {
            return await send(buildThreadContinuityPrompt(prior, request, { maxChars: 16_000 }))
          } finally {
            if (replacement) replacement.admit = undefined
          }
        } : undefined
        try {
          const result = await send(wireMessage)
          if (result.success === false) {
            if (live.retryOverflow && isContextOverflowError(result.error)) return await live.retryOverflow()
            live.retryOverflow = undefined
          }
          return result
        } catch (error) {
          if (live.retryOverflow && isContextOverflowError(error)) {
            try { return await live.retryOverflow() } catch (retryError) {
              if (defersOverflow && isContextOverflowError(retryError)) this.endFailedTurn(runtimeId, retryError)
              throw retryError
            }
          }
          live.retryOverflow = undefined
          if (defersOverflow && isContextOverflowError(error)) this.endFailedTurn(runtimeId, error)
          throw error
        } finally {
          live.admit = undefined
        }
      }
    }
    return this.dispatch(runtimeId, commandType, rawCommand)
  }

  private endFailedTurn(runtimeId: string, error: unknown) {
    this.forwardEvent({ runtimeId, event: { type: 'error', error: String(error) } })
    this.forwardEvent({ runtimeId, event: { type: 'agent_end', stopReason: 'error' } })
  }

  private async dispatch(runtimeId: string, commandType: string, rawCommand: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (commandType === 'get_commands') {
      const commands = [
        { name: 'compact', description: 'Compact conversation context to free up window space' },
        { name: 'plan', description: 'Plan an approach without editing files' },
        { name: 'clear', description: 'Start a fresh backend context while keeping this thread' },
      ]
      const engine = nativeEngineForRuntimeId(runtimeId)
      if (engine && nativeEngineDescriptor(engine).goalCommand) commands.push({ name: 'goal', description: `Set an autonomous goal objective for ${nativeEngineDescriptor(engine).name}` })
      const own = engine ? this.driver(engine).commands?.(this.projections.get(runtimeId)?.backendId ?? runtimeId) ?? [] : []
      commands.push(...own.filter(({ name }) => !commands.some((command) => command.name === name)))
      return { type: 'response', command: 'get_commands', success: true, data: { commands: commands.map(command => ({ ...command, source: 'runtime' })) } }
    }
    if (commandType === 'get_state') {
      const runtime = this.list().find((candidate) => candidate.runtimeId === runtimeId)
      return {
        type: 'response',
        command: 'get_state',
        success: true,
        data: runtime
          ? {
              isStreaming: runtime.isStreaming,
              permissionMode: runtime.permissionMode,
              model: runtime.model,
              thinkingLevel: runtime.thinkingLevel,
              sessionId: runtime.sessionId,
            }
          : {},
      }
    }
    const driver = this.driverFor(runtimeId)
    if (!driver) throw new Error(`Unknown native runtime: ${runtimeId}`)
    return driver.command(this.projections.get(runtimeId)?.backendId ?? runtimeId, { ...rawCommand, type: commandType })
  }

  async stop(runtimeId: string): Promise<boolean> {
    const threadFile = this.projections.get(runtimeId)?.threadFile
    if (!threadFile) return false
    return this.withThreadMutation(threadFile, () => this.projections.get(runtimeId)?.threadFile === threadFile
      ? this.stopRuntime(runtimeId, { pruneEmpty: true }) : Promise.resolve(false))
  }

  private async stopRuntime(runtimeId: string, options?: { pruneEmpty?: boolean }): Promise<boolean> {
    const live = this.projections.get(runtimeId)
    const backendId = live?.backendId ?? runtimeId
    this.tenantReleases.get(runtimeId)?.()
    this.tenantReleases.delete(runtimeId)
    this.delegation.cancelChildrenOf(runtimeId)
    const driver = this.driverFor(runtimeId)
    if (!driver?.started) return false
    const stopped = await driver.stop(backendId)
    if (stopped && (!driver.reportsStop || this.projections.has(runtimeId))) {
      this.forwardEvent({ runtimeId: backendId, event: { type: 'runtime_exit', expected: true } })
    }
    if (options?.pruneEmpty && stopped && live && !live.coordinator && !live.projection.messages.length &&
      ![...this.projections.values()].some(other => other.threadFile === live.threadFile)) {
      this.sessionStore.pruneEmpty(record => record.engine !== live.anchorEngine || record.nativeSessionId !== live.anchorId)
    }
    await this.sessionStore.flush()
    return stopped
  }

  list(): RuntimeInfo[] {
    const project = (runtime: RuntimeInfo, engine: NativeExternalEngineId) => {
      const runtimeId = this.aliases.get(runtime.runtimeId) ?? runtime.runtimeId
      return toApexRuntimeInfo({ ...runtime, runtimeId }, engine, this.projections.get(runtimeId)?.threadFile)
    }
    return [...NATIVE_EXTERNAL_ENGINE_IDS, ...this.customDrivers.keys()].flatMap((engine) => this.driver(engine).listRuntimes().map((row) => project(row, engine)))
  }

  async catalog(engine: NativeExternalEngineId, cwd?: string, force = false): Promise<ApexModelCatalog> {
    if (isCustomAcpEngine(engine)) return this.driver(engine).listModels()
    const cached = this.catalogCache.get(engine)
    if (!force && cached && Date.now() - cached.at < 300_000) return structuredClone(cached.value)
    const driver = this.driver(engine)
    const authorized = driver.workspaceCatalog && cwd ? await this.authorizeCwd(cwd) : undefined
    const key = `${engine}:${authorized ?? ''}`
    let request = this.catalogRequests.get(key)
    if (!request) {
      request = driver.listModels(authorized).finally(() => this.catalogRequests.delete(key))
      this.catalogRequests.set(key, request)
    }
    const value = await request
    this.catalogCache.set(engine, { at: Date.now(), value })
    return structuredClone(value)
  }

  async nativeCatalog(
    disabledProviders: ReadonlySet<string>,
    disabledModels: ReadonlySet<string>,
    force = false,
  ): Promise<ApexModelCatalog> {
    const engines: NativeExternalEngineId[] = [...NATIVE_EXTERNAL_ENGINE_IDS]
    let warning: string | undefined
    try {
      for (const row of this.customAcp.list()) if (row.enabled) engines.push(`acp-${row.id}`)
    } catch (error) { warning = String(error) }
    const catalogs = await Promise.all(engines.map(async (engine) => {
      const driver = this.driver(engine)
      if (!isCustomAcpEngine(engine) && !force && (this.failedProbes.get(engine) ?? 0) > Date.now()) return
      if (!driver.started && !probeExecutable(() => driver.executable()).available) return
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const catalog = await Promise.race([
          this.catalog(engine, undefined, force),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Native catalog timed out')), 5_000) }),
        ])
        this.failedProbes.delete(engine)
        if (!catalog.models.length) return
        const { provider: id, name, alwaysFast } = nativeEngineDescriptor(engine)
        const enabled = !disabledProviders.has(id)
        const models = catalog.models.map((model) => {
          const key = `${id}/${model.id}`
          return { ...model, provider: id, key, available: true, enabled: enabled && !disabledModels.has(key),
            fastModeSupported: alwaysFast || model.fastModeSupported }
        })
        const provider = {
          id, name: isCustomAcpEngine(engine) ? catalog.providers[0]?.name ?? name : name, configured: true, enabled,
          authMethod: catalog.providers[0]?.authMethod ?? 'external', modelCount: models.length, availableModelCount: models.length,
        }
        return { provider, models }
      } catch {
        this.failedProbes.set(engine, Date.now() + 300_000)
        return undefined
      } finally {
        clearTimeout(timer)
      }
    }))
    return {
      apexVersion: this.appVersion, refreshedAt: new Date().toISOString(),
      ...(warning ? { warning } : {}),
      providers: catalogs.flatMap((catalog) => catalog ? [catalog.provider] : []),
      models: catalogs.flatMap((catalog) => catalog?.models ?? []),
    }
  }

  async relay(rawRequest: unknown): Promise<NativeRelayResult> {
    const request: NativeRelayRequest = decodeNativeRelayRequest(rawRequest)
    const cwd = await this.authorizeCwd(request.cwd)
    const packet = await buildRelayPacket({ ...request, cwd }, this.git)
    const runtime = await this.start({
      cwd,
      engine: request.targetEngine,
      model: request.model ?? nativeEngineDescriptor(request.targetEngine).defaultModel,
      thinking: request.thinking,
      fast: request.fast,
    })
    // Kick off the prompt asynchronously so the renderer can immediately attach and stream it.
    void this.command(runtime.runtimeId, { type: 'prompt', message: packet.prompt }).catch(() => undefined)
    return {
      runtime,
      packetBytes: packet.packetBytes,
      changedFiles: packet.changedFiles,
    }
  }

  warmEditorCompletion(request: EditorAutocompleteWarmRequest) {
    this.autocomplete?.warmEditor(request)
  }

  warmComposerCompletion(request: EditorAutocompleteWarmRequest) {
    this.autocomplete?.warmComposer(request)
  }

  async completeComposer(request: ComposerAutocompleteRequest) {
    return this.autocomplete?.completeComposer(request) ?? null
  }

  cancelComposerCompletion(requestId: string) {
    this.autocomplete?.cancelComposer(requestId)
  }

  async completeEditor(request: EditorAutocompleteRequest) {
    return this.autocomplete?.complete(request) ?? null
  }

  cancelEditorCompletion(requestId: string) {
    this.autocomplete?.cancel(requestId)
  }

  async dispose(): Promise<void> {
    this.disposed = true
    await this.autocomplete?.dispose()
    await this.delegation.dispose()
    for (const release of this.tenantReleases.values()) release()
    this.tenantReleases.clear()
    for (const lease of this.workspaceLeases.values()) lease.release()
    this.workspaceLeases.clear()
    for (const engine of [...NATIVE_EXTERNAL_ENGINE_IDS, ...this.customDrivers.keys()]) await this.driver(engine).dispose()
    await this.mcpBridge.close().catch(() => undefined)
    this.catalogCache.clear()
    this.projections.clear()
    this.attachmentPins.clear()
    this.aliases.clear()
    this.sessionListeners.clear()
    await this.sessionStore.flush()
  }
}

import { randomUUID } from 'node:crypto'
import { clearTimeout, setTimeout } from 'node:timers'
import * as S from 'effect/Schema'
import type {
  ApexEventEnvelope,
  ApexModelCatalog,
  ComposerAutocompleteRequest,
  EditorAutocompleteRequest,
  EditorAutocompleteWarmRequest,
  NativeEngineDaemonState,
  NativeEngineStatus,
  NativeExternalEngineId,
  NativeHarnessStatusSnapshot,
  NativePermissionMode,
  NativeRelayRequest,
  NativeRelayResult,
  RuntimeInfo,
  SessionChangeEvent,
  SessionRecord,
  SpaceRecord,
  TranscriptMessage,
} from 'apex-core/types/api'
import {
  ANTIGRAVITY_RUNTIME_PREFIX,
  AntigravityAcpClient,
  hydrateAntigravitySpilledOutputs,
  resolveAgyExecutable,
  type AntigravityCommand,
} from './antigravity-acp'
import { CodexAppServerClient, resolveCodexExecutable } from './codex-app-server'
import { EditorAutocompleteService, type EditorAutocompleteOptions } from './editor-autocomplete'
import { buildThreadContinuityPrompt, initialTurn, isContextOverflowError, stripNativeRouting, threadHistoryPage, trackTurn } from './continuity'
import { buildNativeOrchestrationInstructions, nativeCapabilities, NativeDelegationRegistry, type NativeBundledSkillPromptEntry } from './orchestration'
import { ApexNativeMcpBridge, type NativeMcpServices } from './mcp-bridge'
import { buildRelayPacket, decodeNativeRelayRequest, defaultModelForEngine, type RelayGitReader } from './relay'
import { buildCoordinatorInstructions } from '../collaboration/coordinator'
import { DesktopSessionProjection } from '../desktop-link-projection'
import { NativeSessionStore, parseNativeSessionFile, toNativeSessionFile, transcriptBindings, workspaceKey, type NativeSessionRecord } from './session-store'

const CODEX_RUNTIME_PREFIX = 'codex:'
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
  engine: S.Literals(['codex-app-server', 'antigravity-acp']),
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

export interface NativeHarnessManagerOptions {
  editorAutocomplete?: Omit<EditorAutocompleteOptions, 'authorizeCwd' | 'appVersion'>
  authorizeCwd: (cwd: string) => Promise<string>
  git?: RelayGitReader
  mcpServices?: NativeMcpServices
  sessionStorePath?: string
  appVersion?: string
  codexBackgroundCompaction?: () => boolean
  codexPromptPredictions?: () => boolean
  antigravityPromptPredictions?: () => boolean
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
  resolveBundledSkills?: (cwd: string) => Promise<readonly NativeBundledSkillPromptEntry[]>
}

/**
 * Normalizes a requested model key for a target native engine. If the user's
 * Pi model picker currently holds a model from another vendor (e.g. a Gemini
 * model when starting Codex, or an OpenAI model when starting Antigravity),
 * falls back cleanly to that engine's flagship model.
 */
export function resolveEngineModel(engine: NativeExternalEngineId, rawModel?: string): string {
  const trimmed = rawModel?.trim()
  if (!trimmed) return defaultModelForEngine(engine)
  const slashIndex = trimmed.indexOf('/')
  const provider = slashIndex > 0 ? trimmed.slice(0, slashIndex).toLowerCase() : ''
  const bareId = slashIndex > 0 ? trimmed.slice(slashIndex + 1) : trimmed
  const lowerId = bareId.toLowerCase()

  if (engine === 'codex-app-server') {
    const looksOpenAi =
      provider === 'codex' ||
      provider === 'openai' ||
      lowerId.startsWith('gpt-') ||
      lowerId.startsWith('o3') ||
      lowerId.startsWith('o4') ||
      lowerId.includes('codex')
    return looksOpenAi ? bareId : defaultModelForEngine('codex-app-server')
  }

  const looksGemini =
    provider === 'antigravity' ||
    provider === 'agy-acp' ||
    provider === 'google-ai-ultra' ||
    provider === 'google' ||
    lowerId.startsWith('gemini-') ||
    lowerId.startsWith('antigravity')
  return looksGemini ? bareId : defaultModelForEngine('antigravity-acp')
}

function normalizeDaemonState(value: unknown): NativeEngineDaemonState {
  if (
    value === 'idle' ||
    value === 'starting' ||
    value === 'ready' ||
    value === 'restarting' ||
    value === 'stopping' ||
    value === 'stopped' ||
    value === 'failed'
  ) {
    return value
  }
  return 'idle'
}

function probeExecutable(resolver: () => string): { available: boolean; path: string | null } {
  try {
    return { available: true, path: resolver() }
  } catch {
    return { available: false, path: null }
  }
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
 * Coordinates direct, persistent multiplexed daemons for Codex App-Server
 * (`gpt-6.3-astra`) and Antigravity ACP (`gemini-4-neon`), emitting standard
 * ApexEventEnvelopes straight into the shared main-process coalescer.
 */
export class NativeHarnessManager {
  private readonly authorizeCwd: (cwd: string) => Promise<string>
  private readonly git?: RelayGitReader
  private readonly mcpHub?: NativeMcpServices['mcpHub']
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
    options: NativeStartOptions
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
  private readonly codexBackgroundCompaction?: () => boolean
  private readonly codexPromptPredictions?: () => boolean
  private readonly antigravityPromptPredictions?: () => boolean
  private readonly codexApprovalPolicy: 'never' | 'on-request'
  private readonly codexSandbox?: 'read-only' | 'workspace-write' | 'danger-full-access'
  private readonly antigravityAutoApprove: boolean
  private readonly resolveCodex: () => string
  private readonly resolveAntigravity: () => string
  private readonly resolveBundledSkills?: (cwd: string) => Promise<readonly NativeBundledSkillPromptEntry[]>
  private codex?: CodexAppServerClient
  private antigravity?: AntigravityAcpClient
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
    this.mcpHub = options.mcpServices?.mcpHub
    this.delegation = new NativeDelegationRegistry({
      getCapabilities: async () => nativeCapabilities(await this.nativeCatalog(new Set(), new Set())),
      // Only the registry supplies this path: the authorized tenant cwd or its new detached checkout.
      startChild: (child) => this.startAuthorized({ ...child, isSubagent: true }),
      sendCommand: (id, command) => this.command(id, command),
      sendPrompt: (id, message) => this.command(id, { type: 'prompt', message }),
      stopChild: async (id) => { await this.stop(id) },
      subscribeEvents: (listener) => this.subscribe(listener),
    })
    this.mcpBridge = new ApexNativeMcpBridge({
      git: options.git,
      ...options.mcpServices,
      orchestrator: this.delegation,
      codexComputerUse: ({ runtimeId }) => runtimeId && this.codex ? this.codex.computerUseCapability(this.projections.get(runtimeId)?.backendId ?? runtimeId) : 'unknown',
      threadHistory: { read: async (file, args) => threadHistoryPage(await this.readSession(file), args) },
    })
    this.sessionStore = new NativeSessionStore(options.sessionStorePath)
    this.appVersion = options.appVersion ?? '0.0.0'
    if (options.editorAutocomplete) {
      this.autocomplete = new EditorAutocompleteService({
        ...options.editorAutocomplete, authorizeCwd: this.authorizeCwd, appVersion: this.appVersion,
      })
    }
    this.codexBackgroundCompaction = options.codexBackgroundCompaction
    this.codexPromptPredictions = options.codexPromptPredictions
    this.antigravityPromptPredictions = options.antigravityPromptPredictions
    this.codexApprovalPolicy = options.codexApprovalPolicy ?? 'never'
    this.codexSandbox = options.codexSandbox
    this.antigravityAutoApprove = options.antigravityAutoApprove ?? true
    this.resolveCodex = options.resolveCodex ?? (() => resolveCodexExecutable())
    this.resolveAntigravity = options.resolveAntigravity ?? (() => resolveAgyExecutable())
    this.resolveBundledSkills = options.resolveBundledSkills
    if (options.codexClient) this.codex = options.codexClient
    if (options.antigravityClient) this.antigravity = options.antigravityClient
  }

  async messageDelegatedTask(taskId: string, message: string, scope?: { parentThreadFile?: string; childThreadFile?: string; permissionMode?: 'full' | 'supervised' }): Promise<{ ok: boolean; status: string; error?: string }> {
    return this.delegation.sendMessage(taskId, message, scope)
  }

  setCoordinatorContextProvider(provider: () => ReadonlyMap<string, CoordinatorContext>): void {
    this.coordinatorContexts = provider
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
      for (const engine of ['codex-app-server', 'antigravity-acp'] as const) {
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
    if (!this.codex && !probeExecutable(this.resolveCodex).available) return []
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const threads = await Promise.race([
        this.ensureCodex().listThreads(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Thread discovery timed out')), 5_000) }),
      ])
      const millis = (value?: number) => {
        if (value === undefined) return undefined
        const time = value < 1e12 ? value * 1000 : value
        return Number.isFinite(new Date(time).getTime()) ? time : undefined
      }
      this.discovered.clear()
      for (const thread of threads) {
        if (!thread.cwd) continue
        const createdAt = millis(thread.createdAt)
        this.discovered.set(toNativeSessionFile('codex-app-server', thread.id), {
          engine: 'codex-app-server', nativeSessionId: thread.id, cwd: thread.cwd, model: thread.model,
          title: stripNativeRouting(thread.title ?? '').slice(0, 200) || undefined, firstPrompt: stripNativeRouting(thread.preview ?? '').slice(0, 500) || undefined, createdAt, updatedAt: millis(thread.updatedAt) ?? createdAt ?? 0,
        })
      }
      return [...this.discovered.values()]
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
    // Codex discovery also returns the backend IDs of Antigravity-anchored threads.
    const aliases = new Set([...records.values()].flatMap((record) =>
      record.bindings?.['codex-app-server']?.sessionId !== record.nativeSessionId ? [record.bindings?.['codex-app-server']?.sessionId] : []))
    for (const thread of threads) {
      if (aliases.has(thread.nativeSessionId) || this.sessionStore.get(thread.engine, thread.nativeSessionId)?.isSubagent) continue
      const file = toNativeSessionFile(thread.engine, thread.nativeSessionId)
      const local = records.get(file)
      records.set(file, local ? { ...thread, ...local } : thread)
    }
    const rows: SessionRecord[] = []
    for (const [filePath, record] of records) {
      if (isolated.has(filePath) || this.childFiles.has(filePath) || record.isSubagent || (record.archived && !includeArchived) || (project && workspaceKey(record.cwd) !== project)) continue
      const runtime = live.get(filePath)
      const coordinator = record.coordinator || contexts?.has(filePath) || liveCoordinators.has(filePath)
      if (!runtime && !coordinator && (record.messageCount ?? 0) === 0 && !record.title?.trim() && !record.firstPrompt?.trim()) continue
      const effectiveEngine = record.activeEngine ?? record.engine
      const outcome = runtime && this.projections.get(runtime.runtimeId)?.turn.value
      const status: SessionRecord['status'] = runtime?.isStreaming ? 'running' : !outcome || outcome === 'running' ? 'idle' : outcome === 'complete' ? 'complete' : 'failed'
      const row = {
        id: filePath, filePath, harness: 'native' as const, projectPath: record.cwd, depth: 0,
        provider: effectiveEngine === 'codex-app-server' ? 'codex' : 'antigravity',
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
      provider: effectiveEngine === 'codex-app-server' ? 'codex' : 'antigravity',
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
    const firstUserText = stripNativeRouting(options.firstPrompt?.trim()
      || options.messages.find((m) => m.role === 'user')?.parts.find((p): p is Extract<typeof p, { type: 'text' }> => p.type === 'text' && Boolean(p.text.trim()))?.text.trim() || '').slice(0, 500)
    const title = stripNativeRouting(options.title ?? '').slice(0, 200) || firstUserText?.slice(0, 100) || 'Imported session'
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
      provider: engine === 'codex-app-server' ? 'codex' : 'antigravity',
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
      const reported = this.discovered.get(filePath)?.cwd ?? await (engine === 'codex-app-server' ? this.ensureCodex() : this.ensureAntigravity()).sessionCwd(nativeSessionId)
      verified = await this.authorizeCwd(reported)
      if (workspaceKey(verified) !== workspaceKey(reported) || (requestedCwd && workspaceKey(verified) !== workspaceKey(requestedCwd))) throw new Error('Native session belongs to another workspace')
    }
    const local = hydrateAntigravitySpilledOutputs(await this.sessionStore.readTranscriptAsync(engine, nativeSessionId))
    if (local.length || engine !== 'codex-app-server') return local
    return this.ensureCodex().readThread(nativeSessionId, verified)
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
    const firstPrompt = record.firstPrompt ?? (prompt !== undefined ? stripNativeRouting(prompt).slice(0, 500) : undefined)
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

  private ensureCodex(): CodexAppServerClient {
    if (this.disposed) throw new Error('NativeHarnessManager has been disposed')
    if (!this.codex) {
      this.codex = new CodexAppServerClient({
        version: this.appVersion,
        backgroundCompaction: this.codexBackgroundCompaction,
        approvalPolicy: this.codexApprovalPolicy,
        sandbox: this.codexSandbox,
        onEvent: this.forwardEvent,
      })
    }
    return this.codex
  }

  private ensureAntigravity(cwd?: string): AntigravityAcpClient {
    if (this.disposed) throw new Error('NativeHarnessManager has been disposed')
    if (!this.antigravity) {
      this.antigravity = new AntigravityAcpClient({
        cwd,
        clientVersion: this.appVersion,
        autoApprove: this.antigravityAutoApprove,
        deferOverflow: true,
        onEvent: this.forwardEvent,
      })
    }
    return this.antigravity
  }

  owns(runtimeId: unknown): runtimeId is string {
    return (
      typeof runtimeId === 'string' &&
      (runtimeId.startsWith(CODEX_RUNTIME_PREFIX) || runtimeId.startsWith(ANTIGRAVITY_RUNTIME_PREFIX))
    )
  }

  status(): NativeHarnessStatusSnapshot {
    const codexProbe = probeExecutable(this.resolveCodex)
    const agyProbe = probeExecutable(this.resolveAntigravity)

    const codexSnap = this.codex?.snapshot
    const agySnap = this.antigravity?.getDaemonSnapshot()

    const codexStatus: NativeEngineStatus = {
      id: 'codex-app-server',
      label: 'Codex App-Server',
      defaultModel: defaultModelForEngine('codex-app-server'),
      available: codexProbe.available || Boolean(this.codex),
      executablePath: codexProbe.path,
      daemonState: normalizeDaemonState(codexSnap?.value),
      activeThreads: this.codex?.listRuntimes().length ?? 0,
      lastError: codexSnap?.context.lastError ?? null,
    }

    const agyStatus: NativeEngineStatus = {
      id: 'antigravity-acp',
      label: 'Antigravity ACP',
      defaultModel: defaultModelForEngine('antigravity-acp'),
      available: agyProbe.available || Boolean(this.antigravity),
      executablePath: agyProbe.path,
      daemonState: normalizeDaemonState(agySnap?.value),
      activeThreads: this.antigravity?.listRuntimes().length ?? 0,
      lastError: agySnap?.context.lastError ?? null,
    }

    return {
      engines: {
        'codex-app-server': codexStatus,
        'antigravity-acp': agyStatus,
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

  private startAuthorized(options: NativeStartOptions, coordinator?: CoordinatorContext): Promise<RuntimeInfo> {
    const { cwd, engine } = options
    const sessionId = options.sessionId ?? (!options.threadFile && options.resume ? this.sessionStore.getLatest(engine, cwd)?.nativeSessionId : undefined)
    const file = options.threadFile ?? (sessionId && toNativeSessionFile(engine, sessionId))
    const start = () => this.launchAuthorized(options, file, undefined, false, coordinator)
    return file ? this.withThreadMutation(file, start) : start()
  }

  private async launchAuthorized(options: NativeStartOptions, requestedFile?: string, replacing?: RuntimeInfo, overflow = false, coordinator?: CoordinatorContext): Promise<RuntimeInfo> {
    const { cwd, engine, parentRuntimeId } = options
    const configuredSupervision = engine === 'codex-app-server' ? this.codexApprovalPolicy === 'on-request' : !this.antigravityAutoApprove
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
      ?? (coordinator ? persisted?.coordinator?.permissionMode ?? 'supervised' : configuredSupervision ? 'supervised' : 'full')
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
    const tenant = this.mcpBridge.registerTenant({ cwd, engine, isChild: isSubagent, permissionMode, threadFile, sessionKey: threadFile }, !threadFile && !isSubagent, Boolean(coordinator))
    const mcpServers = this.mcpHub?.listPromptServers?.(cwd, engine === 'codex-app-server' ? 'unknown' : undefined)
    const bundledSkills = this.resolveBundledSkills ? await this.resolveBundledSkills(cwd) : undefined
    const orchestration = buildNativeOrchestrationInstructions(engine, { isSubagent, mcpServers, bundledSkills })
    const instructions = coordinator ? `${orchestration}\n\n${buildCoordinatorInstructions(coordinator.space, 'native')}` : orchestration
    const launch = async (sessionId?: string) => {
      if (engine === 'codex-app-server') {
        const client = this.ensureCodex()
        return client.startThread({
          cwd, model, thinking, permissionMode, fast: options.fast, threadId: sessionId, mcpServers: { apex: tenant.codexMcpConfig },
          developerInstructions: instructions, threadSource: isSubagent ? 'subagent' : 'user',
          promptPredictions: isSubagent || coordinator ? undefined : this.codexPromptPredictions,
          parentTurnId: options.parentTurnId ?? (parentRuntimeId?.startsWith(CODEX_RUNTIME_PREFIX) ? client.getActiveTurnId(this.projections.get(parentRuntimeId)?.backendId ?? parentRuntimeId) : undefined),
        })
      }
      return this.ensureAntigravity(cwd).startSession({
        cwd, sessionId, model, permissionMode, thinkingLevel: thinking, mcpServers: [tenant.acpServerConfig], systemPromptAppend: instructions,
        promptPredictions: isSubagent || coordinator ? undefined : this.antigravityPromptPredictions,
      })
    }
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
        const detach = (id: string) => engine === 'codex-app-server' ? this.ensureCodex().stopThread(id) : this.ensureAntigravity().stopSession(id, true)
        try {
          if (!previous || !started.sessionId || previous !== this.projections.get(replacing.runtimeId)) throw new Error('Native thread changed during reset')
          if (await detach(previous.backendId) === false) throw new Error('Could not detach native thread')
          if (this.disposed || previous !== this.projections.get(replacing.runtimeId)) throw new Error('Native thread changed during reset')
        } catch (error) {
          await detach(backendId).catch(() => undefined)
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
      this.tenantReleases.set(runtime.runtimeId, tenant.release)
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
      if (type !== 'prompt' || runtime.engine !== 'antigravity-acp') return this.command(runtimeId, command)
      // ACP resolves an idle prompt at turn end; attachments only wait for admission.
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
          if (commandType === 'follow_up' && live.engine === 'antigravity-acp') live.admit = admitFollowUp
          try {
            const result = await this.dispatch(runtimeId, commandType, rawCommand)
            if (result.accepted === false) return { ...result, success: false, error: result.error ?? 'Native backend refused the message' }
            if (result.success !== false && (commandType !== 'follow_up' || live.engine !== 'antigravity-acp' || live.admit === admitFollowUp)) admit()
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
        const goal = action === 'goal' && live.engine === 'antigravity-acp'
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
              if (live.engine === 'antigravity-acp' && isContextOverflowError(retryError)) this.endFailedTurn(runtimeId, retryError)
              throw retryError
            }
          }
          live.retryOverflow = undefined
          if (live.engine === 'antigravity-acp' && isContextOverflowError(error)) this.endFailedTurn(runtimeId, error)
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
      if (runtimeId.startsWith(ANTIGRAVITY_RUNTIME_PREFIX)) commands.push({ name: 'goal', description: 'Set an autonomous goal objective for Antigravity' })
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
    const backendId = this.projections.get(runtimeId)?.backendId ?? runtimeId
    if (runtimeId.startsWith(CODEX_RUNTIME_PREFIX)) {
      const normalized =
        commandType === 'follow_up'
          ? { ...rawCommand, type: 'steer' }
          : rawCommand
      const result = await this.ensureCodex().sendCommand(backendId, normalized)
      if (commandType === 'extension_ui_response' && result.success !== false) {
        this.forwardEvent({ runtimeId, event: { type: 'extension_ui_resolved', id: rawCommand.id } })
      }
      return result
    }
    if (runtimeId.startsWith(ANTIGRAVITY_RUNTIME_PREFIX)) {
      const client = this.ensureAntigravity()
      if (commandType === 'extension_ui_response') {
        const id = typeof rawCommand.id === 'string' ? rawCommand.id : ''
        const resolved = client.ownsPermission?.(backendId, id) !== false && client.respondToPermission(id, {
          value: typeof rawCommand.value === 'string' ? rawCommand.value : undefined,
          cancelled: rawCommand.cancelled === true || rawCommand.confirmed === false,
        })
        return { type: 'response', command: 'extension_ui_response', success: resolved }
      }
      if (commandType === 'set_service_tier') {
        return { type: 'response', command: 'set_service_tier', success: true }
      }
      const result = await client.sendCommand(backendId, rawCommand as AntigravityCommand)
      return typeof result === 'object' && result !== null
        ? { type: 'response', command: commandType, success: true, ...(result as Record<string, unknown>) }
        : { type: 'response', command: commandType, success: true }
    }
    throw new Error(`Unknown native runtime: ${runtimeId}`)
  }

  async stop(runtimeId: string): Promise<boolean> {
    const threadFile = this.projections.get(runtimeId)?.threadFile
    if (!threadFile) return false
    return this.withThreadMutation(threadFile, () => this.projections.get(runtimeId)?.threadFile === threadFile
      ? this.stopRuntime(runtimeId) : Promise.resolve(false))
  }

  private async stopRuntime(runtimeId: string): Promise<boolean> {
    const backendId = this.projections.get(runtimeId)?.backendId ?? runtimeId
    this.tenantReleases.get(runtimeId)?.()
    this.tenantReleases.delete(runtimeId)
    this.delegation.cancelChildrenOf(runtimeId)
    if (runtimeId.startsWith(CODEX_RUNTIME_PREFIX)) {
      if (!this.codex) return false
      const stopped = await this.codex.stopThread(backendId)
      if (stopped) {
        // Codex unsubscribes without emitting runtime_exit.
        this.forwardEvent({ runtimeId: backendId, event: { type: 'runtime_exit', expected: true } })
      }
      await this.sessionStore.flush()
      return stopped
    }
    if (runtimeId.startsWith(ANTIGRAVITY_RUNTIME_PREFIX)) {
      if (!this.antigravity) return false
      await this.antigravity.stopSession(backendId)
      if (this.projections.has(runtimeId)) this.forwardEvent({ runtimeId: backendId, event: { type: 'runtime_exit', expected: true } })
      await this.sessionStore.flush()
      return true
    }
    return false
  }

  list(): RuntimeInfo[] {
    const project = (runtime: RuntimeInfo, engine: NativeExternalEngineId) => {
      const runtimeId = this.aliases.get(runtime.runtimeId) ?? runtime.runtimeId
      return toApexRuntimeInfo({ ...runtime, runtimeId }, engine, this.projections.get(runtimeId)?.threadFile)
    }
    return [...(this.codex?.listRuntimes() ?? []).map(row => project(row, 'codex-app-server')),
      ...(this.antigravity?.listRuntimes() ?? []).map(row => project(row, 'antigravity-acp'))]

  }

  async catalog(engine: NativeExternalEngineId, cwd?: string, force = false): Promise<ApexModelCatalog> {
    const cached = this.catalogCache.get(engine)
    if (!force && cached && Date.now() - cached.at < 300_000) return structuredClone(cached.value)
    const authorized = engine === 'antigravity-acp' && cwd ? await this.authorizeCwd(cwd) : undefined
    const key = `${engine}:${authorized ?? ''}`
    let request = this.catalogRequests.get(key)
    if (!request) {
      request = (engine === 'codex-app-server' ? this.ensureCodex().listModels() : this.ensureAntigravity(authorized).discoverModels(authorized))
        .finally(() => this.catalogRequests.delete(key))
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
    const engines = ['codex-app-server', 'antigravity-acp'] as const
    const catalogs = await Promise.all(engines.map(async (engine) => {
      const codex = engine === 'codex-app-server'
      if (!force && (this.failedProbes.get(engine) ?? 0) > Date.now()) return
      const client = codex ? this.codex : this.antigravity
      if (!client && !probeExecutable(codex ? this.resolveCodex : this.resolveAntigravity).available) return
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const catalog = await Promise.race([
          this.catalog(engine, undefined, force),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Native catalog timed out')), 5_000) }),
        ])
        this.failedProbes.delete(engine)
        if (!catalog.models.length) return
        const id = codex ? 'codex' : 'antigravity'
        const enabled = !disabledProviders.has(id)
        const models = catalog.models.map((model) => {
          const key = `${id}/${model.id}`
          return { ...model, provider: id, key, available: true, enabled: enabled && !disabledModels.has(key),
            fastModeSupported: codex || model.fastModeSupported }
        })
        const provider = {
          id, name: codex ? 'Codex' : 'Antigravity', configured: true, enabled,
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
      model: request.model ?? defaultModelForEngine(request.targetEngine),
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
    this.codex?.dispose()
    await this.antigravity?.dispose().catch(() => undefined)
    await this.mcpBridge.close().catch(() => undefined)
    this.catalogCache.clear()
    this.projections.clear()
    this.attachmentPins.clear()
    this.aliases.clear()
    this.sessionListeners.clear()
    await this.sessionStore.flush()
  }
}

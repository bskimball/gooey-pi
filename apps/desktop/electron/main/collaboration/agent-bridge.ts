import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import type { ApexModelDescriptor, RuntimeInfo, SessionRecord, TranscriptMessage } from '../../../src/types/api'
import { assertNoMcpAuthenticationCommand } from '../../../src/lib/mcp-policy'
import { streamingBehaviorForIntent } from '../../../src/lib/session-actions'
import type { AgentRpcManager } from '../agent-rpc'
import type { ProjectService } from '../projects'
import { CapabilityBridge, type CapabilityClaim } from 'apex-core/lib/capability-bridge'
import type { ModelCatalogProvider } from '../model-catalog'
import { availableModels, rankedModelMatches, resolveModel, resolveReasoning } from '../model-selection'
import { normalizeSessionPath, requireSessionId } from './composite-harness'
import { requireBoolean, requireExistingDirectory, requireInteger, requireString } from 'apex-core/validation'
import { DEFAULT_NATIVE_ENGINE, isNativeSessionId, nativeEngineDescriptor, nativeEngineForModelKey, nativeEngineForProvider } from 'apex-core/native-engines'
import { LEGACY_MESSAGE_PREFIX, normalizeSavedRouting } from 'apex-core/legacy-desktop'
import { encodeApexAgentMessage, parseApexAgentMessage } from 'apex-core/collaboration/message-envelope'
import { createTranscriptReader, textFromContent } from 'apex-core/sessions/transcript'
import * as Schema from 'effect/Schema'
import { recentOperations, type CollaborationOperations } from './session-summary'
import type { HandoffService } from './handoffs'
import type { SessionWatchService } from './session-watch'

const MAX_LISTED_SESSIONS = 100
const MAX_MESSAGES = 40
const MAX_CONTEXT_TOKENS = 30_000
const TOKEN_ESTIMATE_CHARS = 4
const MAX_CONTEXT_CHARS = MAX_CONTEXT_TOKENS * TOKEN_ESTIMATE_CHARS
const MAX_SEND_CHARS = 64 * 1024
const MAX_CREATE_PROMPT_CHARS = 1_000_000
const MAX_WAIT_MS = 30_000
const MAX_WAIT_TARGETS = 16
const MAX_ACTIVE_WAITS_PER_TOKEN = 16

interface CollaborationWaitClock {
  now(): number
  setTimeout(callback: () => void, delayMs: number): { unref(): void }
  clearTimeout(timer: { unref(): void }): void
}

const nativeWaitClock: CollaborationWaitClock = {
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
  clearTimeout: (timer) => globalThis.clearTimeout(timer as NodeJS.Timeout),
}

export interface CollaborationAgentManager extends Pick<AgentRpcManager, 'list' | 'getForSession' | 'subscribe'> {
  sessionSnapshot(runtimeId: string): { messages: TranscriptMessage[]; dialogs: Record<string, unknown>[] }
  start(options: { cwd: string; sessionPath?: string; model?: string; thinking?: string; fast?: boolean }): Promise<RuntimeInfo>
  command(runtimeId: string, command: Record<string, unknown>): Promise<Record<string, unknown>>
  stop(runtimeId: string): Promise<boolean>
}

type HarnessServices<T> = { pi: T; native?: T }

export interface CollaborationSessionService {
  requireSessionPath?(filePath: unknown): Promise<string>
  list(projectPath?: unknown, includeArchived?: unknown, force?: unknown): Promise<SessionRecord[]>
  read(filePath: unknown): Promise<TranscriptMessage[]>
  onDidChange?(listener: () => void): () => void
}

interface CollaborationTarget {
  cwd: string
  projectId?: string
  globalCoordinator?: boolean
  replyOnly?: boolean
  session: SessionRecord
  service: CollaborationSessionService
  manager: CollaborationAgentManager
}

export interface AgentCollaborationBridgeOptions {
  extensionPath: string
  sessions: HarnessServices<CollaborationSessionService>
  agents: HarnessServices<CollaborationAgentManager>
  catalogs: HarnessServices<ModelCatalogProvider>
  disabledProviders: HarnessServices<() => ReadonlySet<string>>
  disabledModels: HarnessServices<() => ReadonlySet<string>>
  waitClock?: CollaborationWaitClock
  projects?: Pick<ProjectService, 'collaborationScope'>
  onSessionCreated?: (sourceSessionPath: string, session: SessionRecord, projectId?: string) => Promise<void>
  handoffs?: Pick<HandoffService, 'agentAction' | 'coordinating'>
  watches?: Pick<SessionWatchService, 'scopeFor' | 'agentAction' | 'list'>
  globalCoordinatorPath?: () => string | undefined
  nativeGlobalCoordinatorPath?: () => string | undefined
  authorizedProjects?: () => Array<{ id: string; name: string; primaryFolder: string; readOnly?: boolean }>
}

interface CollaborationMessage {
  id: string
  role: TranscriptMessage['role']
  agentName?: string
  text: string
}

interface CollaborationSnapshot {
  session: Pick<SessionRecord, 'id' | 'harness' | 'title' | 'status' | 'updatedAt'>
  cursor: string
  live: boolean
  estimated_tokens: number
  token_limit: number
  truncated: boolean
  messages: CollaborationMessage[]
  waiting_for_user?: { count: number; method: string; title: string; deadline?: number }
  last_error?: string
  operations: CollaborationOperations
}

function waitingForUser(manager: Pick<CollaborationAgentManager, 'sessionSnapshot'>, runtime?: RuntimeInfo): CollaborationSnapshot['waiting_for_user'] {
  if (!runtime) return undefined
  try {
    const dialogs = manager.sessionSnapshot(runtime.runtimeId).dialogs.filter((dialog) => typeof dialog.deadline !== 'number' || dialog.deadline > Date.now())
    const first = dialogs[0]
    if (!first) return undefined
    return {
      count: dialogs.length,
      method: typeof first.method === 'string' ? first.method.slice(0, 64) : 'question',
      title: typeof first.title === 'string' ? first.title.slice(0, 200) : 'Human input required',
      ...(typeof first.deadline === 'number' ? { deadline: first.deadline } : {}),
    }
  } catch { return undefined } // Session transitions have no stable dialog snapshot.
}

function messageText(message: TranscriptMessage): string {
  if (message.role !== 'user' && message.role !== 'assistant' && message.role !== 'agent') return ''
  return message.parts.map((part) => {
    if (part.type === 'text' || part.type === 'agentMessage') return part.text
    if (part.type === 'thinking') return `[thinking]\n${part.text}`
    if (part.type === 'image') return '[image omitted]'
    return ''
  }).filter(Boolean).join('\n')
}

function truncateMiddle(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value
  const marker = '\n[...message truncated...]\n'
  if (maxChars <= marker.length) return value.slice(-maxChars)
  const available = maxChars - marker.length
  const headChars = Math.ceil(available / 2)
  return `${value.slice(0, headChars)}${marker}${value.slice(-(available - headChars))}`
}

function boundedMessages(transcript: TranscriptMessage[], characterLimit = MAX_CONTEXT_CHARS): {
  messages: CollaborationMessage[]
  estimatedTokens: number
  truncated: boolean
} {
  let remaining = characterLimit
  const messages: CollaborationMessage[] = []
  let truncated = false
  let includedMessages = 0
  for (let index = transcript.length - 1; index >= 0; index -= 1) {
    const message = transcript[index]
    const raw = messageText(message)
    if (!raw) continue
    if (includedMessages >= MAX_MESSAGES || remaining <= 0) {
      truncated = true
      break
    }
    const text = truncateMiddle(raw, remaining)
    if (text.length < raw.length) truncated = true
    remaining -= text.length
    messages.push({ id: message.id, role: message.role, agentName: message.agentName, text })
    includedMessages += 1
    if (text.length < raw.length) break
  }
  return {
    messages: messages.reverse(),
    estimatedTokens: Math.ceil((characterLimit - remaining) / TOKEN_ESTIMATE_CHARS),
    truncated,
  }
}

/** Identity of a peer runtime slot; shared by wake dedupe and delivery serialization. */
function targetKey(target: CollaborationTarget): string {
  return `${target.session.harness}:${normalizeSessionPath(target.session.filePath)}`
}

const isUserEntry = Schema.is(Schema.Struct({
  type: Schema.Literal('message'), id: Schema.String, message: Schema.Struct({ role: Schema.Literal('user'), content: Schema.Unknown }),
}))

const MAX_CONCURRENT_DIRECT_SCANS = 2
let activeDirectScans = 0
const directScanWaiters: Array<() => void> = []
const inFlightDirectScans = new Map<string, Promise<boolean>>()

async function withDirectScanSlot<T>(task: () => Promise<T>): Promise<T> {
  if (activeDirectScans >= MAX_CONCURRENT_DIRECT_SCANS) {
    await new Promise<void>((resolveSlot) => directScanWaiters.push(resolveSlot))
  } else {
    activeDirectScans += 1
  }
  try {
    return await task()
  } finally {
    const next = directScanWaiters.shift()
    if (next) next()
    else activeDirectScans -= 1
  }
}

const SESSION_ROUTING_BEGIN = '===== BEGIN APEX SESSION REFERENCES ====='
const SESSION_ROUTING_END = '===== END APEX SESSION REFERENCES ====='

const UNTRUSTED_PROMPT_BLOCKS: ReadonlyArray<readonly [string, string]> = [
  ['[Current Space context]', '[End Space context]'],
  ['===== BEGIN VS CODE CONTEXT =====', '===== END VS CODE CONTEXT ====='],
  ['===== BEGIN EDITOR SELECTION CONTEXT =====', '===== END EDITOR SELECTION CONTEXT ====='],
  ['===== BEGIN TASK CONTEXT =====', '===== END TASK CONTEXT ====='],
  ['===== BEGIN TERMINAL SELECTION CONTEXT =====', '===== END TERMINAL SELECTION CONTEXT ====='],
  ['===== BEGIN ACTIVE TERMINAL CONTEXT =====', '===== END ACTIVE TERMINAL CONTEXT ====='],
  ['===== BEGIN BROWSER ANNOTATIONS =====', '===== END BROWSER ANNOTATIONS ====='],
]

function stripUntrustedPromptBlocks(raw: string): string {
  let result = raw
  for (const [beginMarker, endMarker] of UNTRUSTED_PROMPT_BLOCKS) {
    let safety = 0
    while (safety < 8) {
      safety += 1
      const begin = result.lastIndexOf(beginMarker)
      if (begin < 0) break
      const end = result.indexOf(endMarker, begin + beginMarker.length)
      if (end < 0) break
      result = `${result.slice(0, begin)}${result.slice(end + endMarker.length)}`
    }
  }
  return result
}

function hasReferencedSessionInMessages(messages: readonly TranscriptMessage[], targetId: string): boolean {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (!message || message.role !== 'user' || message.kind === 'steer-read-marker') continue
    const text = message.parts
      .filter((part): part is Extract<typeof part, { type: 'text' }> => part.type === 'text')
      .map((part) => part.text)
      .join('\n')
    if (!text) continue
    if (text.trimStart().startsWith('Apex session watch batch ')) continue
    if (text.includes('===== BEGIN APEX AGENT MESSAGE =====') || text.includes(`===== BEGIN ${LEGACY_MESSAGE_PREFIX} AGENT MESSAGE =====`) || Boolean(parseApexAgentMessage(text))) continue
    const stripped = normalizeSavedRouting(stripUntrustedPromptBlocks(text))
    const begin = stripped.lastIndexOf(SESSION_ROUTING_BEGIN)
    if (begin < 0) continue
    const end = stripped.indexOf(SESSION_ROUTING_END, begin + SESSION_ROUTING_BEGIN.length)
    if (end < 0) continue
    const block = stripped.slice(begin + SESSION_ROUTING_BEGIN.length, end).trim()
    for (const line of block.split('\n').slice(0, 100)) {
      const match = /^- "(?:\\.|[^"\\])*": (prime|omp|pi|native) session UUID (\S{1,4096})\.(?=\s|$)/.exec(line)
      if (!match) continue
      const [, harness, sessionId] = match
      if (harness === 'native' ? !isNativeSessionId(sessionId) : !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(sessionId)) continue
      if (sessionId === targetId) return true
    }
  }
  return false
}

async function hasExplicitUserSessionReference(source: CollaborationTarget, targetId: string): Promise<boolean> {
  const runtime = source.manager.getForSession(source.session.filePath)
  if (runtime) {
    try {
      const liveMessages = source.manager.sessionSnapshot(runtime.runtimeId).messages
      if (hasReferencedSessionInMessages(liveMessages, targetId)) return true
    } catch {
      // Fall back to persisted transcript below when runtime snapshot is unavailable.
    }
  }
  try {
    const persisted = await source.service.read(source.session.filePath)
    return hasReferencedSessionInMessages(persisted, targetId)
  } catch {
    return false
  }
}

async function hasDirectMessage({ service, session }: CollaborationTarget, sender: string) {
  const matches = (value: string) => parseApexAgentMessage(value, { directReplyOnly: true })?.fromSessionId === sender
  if (session.harness === 'pi' && service.requireSessionPath) {
    // Pi strips signed metadata for display. Verify before projection, then require
    // the record to survive the bounded reader's active-branch selection.
    const filePath = await service.requireSessionPath(session.filePath)
    const key = `${filePath}\0${sender}`
    const existing = inFlightDirectScans.get(key)
    if (existing) return existing
    const scan = withDirectScanSlot(async () => {
      const ids = new Set<string>()
      const read = createTranscriptReader({
        isRenderable(entry) {
          if (typeof entry.id === 'string') ids.delete(entry.id)
          if (isUserEntry(entry) && matches(textFromContent(entry.message.content, MAX_CREATE_PROMPT_CHARS + 4096))) ids.add(entry.id)
          return entry.type === 'message' || entry.type === 'compaction' || (entry.type === 'custom_message' && entry.display === true)
        },
      })
      const messages = await read(filePath, false)
      return messages.some((message) => ids.has(message.id))
    }).finally(() => {
      if (inFlightDirectScans.get(key) === scan) inFlightDirectScans.delete(key)
    })
    inFlightDirectScans.set(key, scan)
    return scan
  }
  const messages = await service.read(session.filePath)
  return messages.some(
    (message) =>
      (message.role === 'user' && matches(messageText(message))) ||
      (message.role === 'agent' && message.fromSessionId === sender && !message.handoffId && message.isHandoffReply === undefined),
  )
}

function cursorFor(session: SessionRecord, messages: CollaborationMessage[], live: boolean, metadata: unknown): string {
  const tail = messages.at(-1)
  return createHash('sha256').update(JSON.stringify([
    session.id, session.harness, session.status, session.updatedAt, session.eventRevision,
    live, tail?.id, tail?.text.slice(-2_048), metadata,
  ])).digest('base64url').slice(0, 32)
}

/**
 * App-owned session collaboration for all harnesses. Session files remain
 * read-only: reads use each harness's bounded SessionService, while writes are
 * delivered through a live runtime owned by this Apex process (waking an
 * authorized saved target through the normal manager when needed).
 */
export class AgentCollaborationBridge extends CapabilityBridge {
  protected readonly rateLimit = 120
  protected readonly rateLimitError = 'Session collaboration rate limit exceeded; slow down and retry shortly'
  private readonly waking = new Map<string, Promise<RuntimeInfo>>()
  private readonly deliveries = new Map<string, Promise<void>>()
  private readonly replyGrants = new Set<string>()
  private readonly sourcesByToken = new Map<string, CollaborationTarget>()
  private readonly nativeCoordinatorTokens = new Set<string>()
  private readonly activeWaitsByToken = new Map<string, number>()
  private readonly activeWaitTargets = new Set<string>()
  private readonly creationQueues = new Map<string, { active: boolean; pending: Array<{ run: () => void; reject: (error: Error) => void }> }>()
  private readonly pendingRuntimeTokens = new Map<string, string>()
  private readonly waitClock: CollaborationWaitClock
  private readonly waitCancellations = new Map<string, Set<() => void>>()
  private readonly lastErrors = new Map<string, string>()
  private readonly managerSubscriptions: Array<() => void> = []

  constructor(private readonly options: AgentCollaborationBridgeOptions) {
    super()
    this.waitClock = options.waitClock ?? nativeWaitClock
  }

  override async start(): Promise<void> {
    await super.start()
    if (this.managerSubscriptions.length) return
    for (const manager of new Set(Object.values(this.options.agents))) {
      this.managerSubscriptions.push(manager.subscribe(({ runtimeId, event, harness }) => {
        const runtime = manager.list().find((candidate) => candidate.runtimeId === runtimeId)
        const nativeExit = harness === 'native' && event.type === 'runtime_exit'
        const path = runtime?.sessionFile ?? (nativeExit && typeof event.sessionFile === 'string' ? event.sessionFile : undefined)
        if (!path) return
        if (runtime) this.bindRuntimeSession(runtimeId, path)
        const key = normalizeSessionPath(path)
        if (event.type === 'agent_start') this.lastErrors.delete(key)
        if (event.type !== 'error' && event.type !== 'transport_error' && event.type !== 'extension_error' && !(nativeExit && event.expected !== true)) return
        const error = event.error ?? event.message ?? (nativeExit ? 'Runtime exited unexpectedly' : undefined)
        if (typeof error !== 'string') return
        this.lastErrors.delete(key)
        this.lastErrors.set(key, error.slice(0, 2_000))
        if (this.lastErrors.size > 256) this.lastErrors.delete(this.lastErrors.keys().next().value!)
      }))
    }
  }

  override async stop(): Promise<void> {
    for (const unsubscribe of this.managerSubscriptions.splice(0)) unsubscribe()
    await super.stop()
    this.lastErrors.clear()
    this.replyGrants.clear()
  }

  protected environmentEntries(url: string, token: string): NodeJS.ProcessEnv {
    return {
      APEX_COLLABORATION_URL: url,
      APEX_COLLABORATION_TOKEN: token,
      APEX_COLLABORATION_EXTENSION_PATH: this.options.extensionPath,
    }
  }

  registerNativeClaim(cwd: string, coordinator: boolean): string | undefined {
    const token = this.environmentFor({ cwd, harness: 'native' }).APEX_COLLABORATION_TOKEN
    if (coordinator && token) this.nativeCoordinatorTokens.add(token)
    return token
  }

  revokeToken(token: string): boolean {
    return this.revoke(token)
  }

  async invokeDirect(token: string, method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const claim = this.claimForToken(token)
    const now = Date.now()
    if (!claim || claim.expiresAt <= now) {
      this.revoke(token)
      throw new Error('Capability expired')
    }
    signal?.throwIfAborted()
    // Both entry points charge the same claim's rate window.
    if (now - claim.windowStartedAt >= 60_000) {
      claim.windowStartedAt = now
      claim.requests = 0
    }
    if (++claim.requests > this.rateLimit) throw new Error(this.rateLimitError)
    return this.dispatch(method, params, claim, signal)
  }

  protected onClaimRevoked(claim: CapabilityClaim): void {
    const { token } = claim
    this.sourcesByToken.delete(token)
    this.nativeCoordinatorTokens.delete(token)
    this.activeWaitsByToken.delete(token)
    for (const cancel of this.waitCancellations.get(token) ?? []) cancel()
    this.waitCancellations.delete(token)
    const queue = this.creationQueues.get(token)
    if (queue) {
      for (const entry of queue.pending.splice(0)) entry.reject(new Error('Capability expired'))
      if (!queue.active) this.creationQueues.delete(token)
    }
    for (const key of this.activeWaitTargets) if (key.startsWith(`${token}:`)) this.activeWaitTargets.delete(key)
    for (const [runtimeId, pendingToken] of this.pendingRuntimeTokens) {
      if (pendingToken === token) this.pendingRuntimeTokens.delete(runtimeId)
    }
  }

  bindSession(token: string | undefined, sessionFile: string | undefined, runtimeId?: string): void {
    if (!token) return
    const claim = this.claimForToken(token)
    if (!claim) {
      if (runtimeId) this.pendingRuntimeTokens.delete(runtimeId)
      return
    }
    if (runtimeId && !sessionFile) this.pendingRuntimeTokens.set(runtimeId, token)
    if (!sessionFile) return
    if (!claim.sessionPath) claim.sessionPath = sessionFile
    if (runtimeId) this.pendingRuntimeTokens.delete(runtimeId)
  }

  private bindRuntimeSession(runtimeId: string, sessionFile: string): void {
    const token = this.pendingRuntimeTokens.get(runtimeId)
    if (token) this.bindSession(token, sessionFile, runtimeId)
  }

  protected async dispatch(method: string, params: Record<string, unknown>, claim: CapabilityClaim, signal?: AbortSignal): Promise<unknown> {
    const source = await this.sourceFor(claim)
    if (source.globalCoordinator && ['send', 'steer', 'stop', 'create'].includes(method) && await this.options.handoffs?.coordinating(source.session.id)) {
      throw new Error('The Chief is coordinating a reviewed handoff. Propose each assignment with apex_handoff_propose. Direct dispatch resumes when the handoff is ready or closed.')
    }
    if (method === 'handoff_propose' || method === 'handoff_update' || method === 'handoff_list') {
      if (!this.options.handoffs) throw new Error('Handoffs are unavailable in this runtime.')
      const global = source.globalCoordinator
      return this.options.handoffs.agentAction(source.session, method, params, async () => {
        const refreshed = await this.sourceFor(claim)
        if (refreshed.globalCoordinator !== global || signal?.aborted) throw new Error('The collaboration authority changed')
      })
    }
    if (method === 'watch' || method === 'unwatch' || method === 'list_watches') {
      const watches = this.options.watches
      const scopeId = watches?.scopeFor(source.session.filePath, source.projectId)
      if (!watches || !scopeId) throw new Error('Only an authorized Chief of Staff can manage watches')
      const verify = async () => {
        const current = await this.sourceFor(claim)
        if (signal?.aborted || watches.scopeFor(current.session.filePath, current.projectId) !== scopeId) throw new Error('The collaboration authority changed')
      }
      return watches.agentAction(scopeId, method, params, verify)
    }
    if (method === 'list' || method === 'projects') {
      const wasGlobal = source.globalCoordinator
      const result = method === 'list' ? await this.listPeers(source, params.offset) : await this.listProjects(source)
      await this.sourceFor(claim)
      if (wasGlobal !== source.globalCoordinator) throw new Error('The collaboration authority changed')
      return result
    }
    if (method === 'models') return this.listModels(params.query)
    if (method === 'create') return this.withCreationAdmission(claim, async () => this.create(await this.sourceFor(claim), params, claim))
    if (method === 'wait') {
      const many = params.target_session_ids !== undefined
      if (many && (params.target_session_id !== undefined || params.after_cursor !== undefined)) throw new TypeError('Use either target_session_ids or a single target_session_id with after_cursor')
      const rawIds = many ? params.target_session_ids : [params.target_session_id]
      if (!Array.isArray(rawIds) || rawIds.length < 1 || rawIds.length > MAX_WAIT_TARGETS) throw new TypeError('target_session_ids must contain 1 to 16 session IDs')
      const ids = rawIds.map((id) => requireSessionId(id, 'target_session_id'))
      if (new Set(ids).size !== ids.length) throw new TypeError('Duplicate wait targets are not allowed')
      return this.withWaitAdmission(claim, ids, async () => {
        const targets = await Promise.all(ids.map((id) => this.targetFor(source, id)))
        const result = await this.wait(targets, params.after_cursor, params.timeout_ms, claim, signal)
        await Promise.all(ids.map((id) => this.targetFor(source, id)))
        await this.sourceFor(claim)
        if (this.claimForToken(claim.token) !== claim || signal?.aborted) throw new Error('Capability expired or request disconnected')
        return many ? result : { ...result.snapshots[0], timed_out: result.timed_out }
      })
    }
    const targetId = requireSessionId(params.target_session_id, 'target_session_id')
    const target = await this.targetFor(source, targetId, method === 'send')
    if (method === 'read') {
      const snapshot = await this.snapshot(target)
      await this.sourceFor(claim)
      await this.targetFor(source, targetId)
      return snapshot
    }
    if (method === 'send' || method === 'steer') return this.withDeliveryLock(target, () => this.send(source, target, params.message, claim, method === 'steer'))
    if (method === 'stop') return this.withDeliveryLock(target, async () => {
      await this.sourceFor(claim)
      await this.targetFor(source, targetId)
      if (this.claimForToken(claim.token) !== claim) throw new Error('Capability expired')
      const runtime = target.manager.getForSession(target.session.filePath)
      if (!runtime) return { stopped: false, target_session_id: targetId }
      const response = await target.manager.command(runtime.runtimeId, { type: 'abort' })
      if (response.success === false) throw new Error('The target rejected the stop request')
      return { stopped: true, target_session_id: targetId }
    })
    throw new TypeError(`Unsupported collaboration method ${method}`)
  }

  private async sourceFor(claim: CapabilityClaim): Promise<CollaborationTarget> {
    const { harness, sessionPath } = claim
    const service = harness && this.options.sessions[harness]
    const manager = harness && this.options.agents[harness]
    if (!service || !manager || !sessionPath) throw new Error('Session collaboration is not available yet for this thread; try again in a moment')
    let source = this.sourcesByToken.get(claim.token)
    if (!source) {
      const sessions = await service.list(undefined, true, true)
      const session = sessions.find((candidate) => candidate.harness === harness && normalizeSessionPath(candidate.filePath) === normalizeSessionPath(sessionPath))
      if (!session) throw new Error('The current collaboration session was not found')
      if (session.depth !== 0) throw new Error('Session collaboration is available only to top-level sessions')
      source = { cwd: claim.cwd, session, service, manager }
    }
    if (this.options.projects) {
      const claimed = await this.options.projects.collaborationScope(claim.cwd)
      const recorded = await this.options.projects.collaborationScope(source.session.projectPath)
      if (claimed.projectId !== recorded.projectId || (source.projectId && source.projectId !== claimed.projectId)) throw new Error('The collaboration project grant changed')
      source.projectId = claimed.projectId
    } else if (resolve(claim.cwd) !== resolve(source.session.projectPath)) {
      throw new Error('The session does not belong to its runtime working directory')
    }
    if (this.claimForToken(claim.token) !== claim || claim.expiresAt <= Date.now()) throw new Error('Capability expired')
    const globalPath = harness === 'native' ? this.options.nativeGlobalCoordinatorPath?.() : this.options.globalCoordinatorPath?.()
    const global = Boolean(globalPath && normalizeSessionPath(globalPath) === normalizeSessionPath(sessionPath))
    if (harness === 'native' && !this.nativeCoordinatorTokens.has(claim.token) && (global || source.session.role === 'coordinator' || this.options.watches?.scopeFor(sessionPath, source.projectId))) {
      throw new Error('This runtime does not have coordinator authority')
    }
    source.globalCoordinator = global
    this.sourcesByToken.set(claim.token, source)
    return source
  }

  private chiefScope(session: SessionRecord, projectId?: string) {
    const path = session.harness === 'native' ? this.options.nativeGlobalCoordinatorPath?.() : this.options.globalCoordinatorPath?.()
    if (path && normalizeSessionPath(path) === normalizeSessionPath(session.filePath)) return 'global'
    return this.options.watches?.scopeFor(session.filePath, projectId)
  }

  private grantKey(worker: SessionRecord, chief: SessionRecord) {
    return JSON.stringify([worker, chief].map(({ harness, filePath, id }) => [harness, normalizeSessionPath(filePath), id]))
  }

  private grantReply(worker: SessionRecord, chief: SessionRecord) {
    this.replyGrants.add(this.grantKey(worker, chief))
    if (this.replyGrants.size > 4096) this.replyGrants.delete(this.replyGrants.values().next().value!)
  }

  private async peersFor(source: CollaborationTarget, lookup?: { id: string; send: boolean }): Promise<CollaborationTarget[]> {
    const peers: CollaborationTarget[] = []
    const scope = this.options.projects ? await this.options.projects.collaborationScope(source.cwd) : undefined
    if (scope && source.projectId && scope.projectId !== source.projectId) throw new Error('The collaboration project grant changed')
    let explicitUserRef: boolean | undefined
    for (const harness of ['pi', 'native'] as const) {
      const service = this.options.sessions[harness]
      const manager = this.options.agents[harness]
      if (!service || !manager) continue
      const sessions = await service.list(scope || lookup ? undefined : source.session.projectPath, false, true)
      for (const session of sessions) {
        if (lookup && lookup.id !== session.id) continue
        if (session.harness !== harness || session.id === source.session.id || session.depth !== 0 || session.archived) continue
        let projectId: string | undefined
        if (scope && this.options.projects) {
          try {
            projectId = (await this.options.projects.collaborationScope(session.projectPath)).projectId
          } catch { continue }
        }
        const local = scope ? projectId === scope.projectId : resolve(session.projectPath) === resolve(source.session.projectPath)
        const inScope = local || (scope && source.globalCoordinator)
        const chief = this.chiefScope(session, projectId)
        if (chief && !lookup?.send) continue
        if (!inScope) {
          if (chief === 'global' && lookup?.send) {
            peers.push({ cwd: session.projectPath, projectId, session, service, manager, replyOnly: true })
            continue
          }
          if (!lookup || chief) continue
          explicitUserRef ??= await hasExplicitUserSessionReference(source, lookup.id)
          if (!explicitUserRef) continue
          peers.push({ cwd: session.projectPath, projectId, session, service, manager, replyOnly: false })
          continue
        }
        peers.push({ cwd: session.projectPath, projectId, session, service, manager, replyOnly: Boolean(chief) })
      }
    }
    return peers.sort((left, right) => Date.parse(right.session.updatedAt) - Date.parse(left.session.updatedAt))
  }

  private async listPeers(source: CollaborationTarget, offsetValue?: unknown): Promise<Array<Record<string, unknown>>> {
    const offset = offsetValue === undefined ? 0 : requireInteger(offsetValue, 'offset', 0, 1_000_000)
    const peers = (await this.peersFor(source)).filter(({ session }) => session.role !== 'coordinator')
    const scopeId = this.options.watches?.scopeFor(source.session.filePath, source.projectId)
    const watched = new Set(scopeId ? this.options.watches?.list(scopeId).filter((row) => row.state !== 'resolved').map((row) => row.targetSessionId) : [])
    // Keep attached runtimes ahead of newer saved history, without treating attachment as activity.
    peers.sort((left, right) => Number(Boolean(right.manager.getForSession(right.session.filePath))) - Number(Boolean(left.manager.getForSession(left.session.filePath))))
    return peers.slice(offset, offset + MAX_LISTED_SESSIONS).map(({ session, manager, projectId, cwd }) => {
      const runtime = manager.getForSession(session.filePath)
      const waiting = waitingForUser(manager, runtime)
      const lastError = this.lastErrors.get(normalizeSessionPath(session.filePath))
      const busy = runtime && (runtime.isStreaming || runtime.isCompacting || runtime.sessionActions?.active || (runtime.sessionActions?.queuedCount ?? 0) > 0)
      let status = session.status
      if (runtime && session.harness === 'pi') status = 'idle'
      if (busy) status = 'running'
      if (lastError && session.harness === 'native') status = 'failed'
      if (waiting) status = 'waiting'
      return {
        id: session.id,
        watched: watched.has(session.id),
        project_id: projectId,
        cwd,
        harness: session.harness,
        title: session.title,
        status,
        status_source: runtime ? 'runtime' : 'saved',
        updated_at: session.updatedAt,
        live: Boolean(runtime),
        waiting_for_user: waiting,
        last_error: lastError,
      }
    })
  }

  private async listProjects(source: CollaborationTarget): Promise<Array<{ id: string; name: string; cwd: string }>> {
    if (!source.globalCoordinator || !this.options.projects) throw new Error('Project listing is available only to the Activity coordinator')
    const projects: Array<{ id: string; name: string; cwd: string }> = []
    for (const project of this.options.authorizedProjects?.() ?? []) {
      if (project.readOnly) continue
      try {
        const scope = await this.options.projects.collaborationScope(project.primaryFolder)
        if (scope.projectId === project.id) projects.push({ id: project.id, name: project.name, cwd: project.primaryFolder })
      } catch { /* Exclude revoked or ambiguous grants. */ }
    }
    return projects
  }

  private async modelsFor(): Promise<ApexModelDescriptor[]> {
    const { catalogs, disabledProviders, disabledModels } = this.options
    const models = [availableModels(catalogs.pi, disabledProviders.pi(), disabledModels.pi())]
    if (catalogs.native && disabledProviders.native && disabledModels.native) {
      models.push(availableModels(catalogs.native, disabledProviders.native(), disabledModels.native()))
    }
    return (await Promise.all(models)).flat()
  }

  private async listModels(rawQuery: unknown): Promise<Record<string, unknown>> {
    const query = rawQuery === undefined ? '' : requireString(rawQuery, 'query', { max: 256, trim: true })
    const available = await this.modelsFor()
    const matches = query ? rankedModelMatches(query, available) : available
    const models = matches.slice(0, 100).map((model) => ({
      key: model.key,
      name: model.name,
      provider: model.provider,
      reasoning_levels: model.availableThinkingLevels,
    }))
    return { models, matched: matches.length, returned: models.length, truncated: matches.length > models.length }
  }

  private async create(source: CollaborationTarget, params: Record<string, unknown>, claim: CapabilityClaim): Promise<Record<string, unknown>> {
    const prompt = requireString(params.prompt, 'prompt', { min: 1, max: MAX_CREATE_PROMPT_CHARS, trim: true })
    assertNoMcpAuthenticationCommand(prompt, source.session.harness)
    const title = params.title === undefined ? undefined : requireString(params.title, 'title', { min: 1, max: 200, trim: true })
    const modelQuery = params.model === undefined ? undefined : requireString(params.model, 'model', { min: 1, max: 512, trim: true })
    const reasoningQuery = params.reasoning === undefined ? undefined : requireString(params.reasoning, 'reasoning', { min: 1, max: 64, trim: true })
    const fast = params.fast === undefined ? undefined : requireBoolean(params.fast, 'fast')
    const selectedModel = modelQuery ? resolveModel(modelQuery, await this.modelsFor()) : undefined
    const selectedReasoning = selectedModel && reasoningQuery
      ? resolveReasoning(reasoningQuery, selectedModel.availableThinkingLevels)
      : undefined
    if (source.globalCoordinator && params.cwd === undefined) throw new TypeError('cwd is required for the Activity coordinator')
    const requestedCwd = params.cwd === undefined ? source.cwd : requireString(params.cwd, 'cwd', { min: 1, max: 4096, trim: true })
    let cwd = source.cwd
    let targetProjectId: string | undefined
    if (this.options.projects) {
      const sourceScope = await this.options.projects.collaborationScope(source.cwd)
      const targetScope = await this.options.projects.collaborationScope(requestedCwd)
      targetProjectId = targetScope.projectId
      if (!source.globalCoordinator && sourceScope.projectId !== targetScope.projectId) throw new TypeError('cwd must belong to the source project')
      // Resolve the exact cwd only after checking its project identity.
      cwd = await requireExistingDirectory(requestedCwd, 'cwd')
      const finalScope = await this.options.projects.collaborationScope(cwd)
      if (targetScope.projectId !== finalScope.projectId) throw new TypeError('cwd project grant changed')
    } else if (resolve(requestedCwd) !== resolve(source.cwd)) {
      throw new TypeError('cwd must match the source working directory')
    }
    const harness = selectedModel ? (nativeEngineForModelKey(selectedModel.key) ? 'native' : 'pi') : source.session.harness
    const manager = this.options.agents[harness]
    const service = this.options.sessions[harness]
    if (!manager || !service) throw new Error('The selected session harness is unavailable')
    assertNoMcpAuthenticationCommand(prompt, harness)
    // Without an explicit model, keep callers on their own engine. The default engine needs no hint.
    const sourceEngine = harness === 'native' ? nativeEngineForProvider(source.session.provider) : undefined
    const model = selectedModel?.key ?? (sourceEngine && sourceEngine !== DEFAULT_NATIVE_ENGINE && source.session.model ? `${nativeEngineDescriptor(sourceEngine).provider}/${source.session.model}` : undefined)
    const runtime = await manager.start({
      cwd,
      ...(model ? { model } : {}),
      ...(selectedReasoning ? { thinking: selectedReasoning } : {}),
      ...(fast !== undefined ? { fast } : {}),
    })
    let appliedReasoning = selectedReasoning
    try {
      if (!selectedModel && reasoningQuery) {
        appliedReasoning = resolveReasoning(reasoningQuery, runtime.availableThinkingLevels ?? [])
        await manager.command(runtime.runtimeId, { type: 'set_thinking_level', level: appliedReasoning })
      }
      await this.sourceFor(claim)
      if (this.options.projects) {
        const finalScope = await this.options.projects.collaborationScope(cwd)
        if (finalScope.projectId !== targetProjectId || (!source.globalCoordinator && finalScope.projectId !== source.projectId)) throw new Error('The collaboration project grant changed')
      }
      if (this.claimForToken(claim.token) !== claim || claim.expiresAt <= Date.now()) throw new Error('Capability expired')
      const response = await manager.command(runtime.runtimeId, {
        type: 'prompt',
        message: encodeApexAgentMessage({ fromSessionId: source.session.id, text: prompt }),
        streamingBehavior: streamingBehaviorForIntent('queue'),
      })
      if (response.success === false) throw new Error('The target rejected the prompt')
      if (title) await manager.command(runtime.runtimeId, { type: 'set_session_name', name: title }).catch(() => undefined)
      await manager.command(runtime.runtimeId, { type: 'get_state' })
    } catch (error) {
      this.pendingRuntimeTokens.delete(runtime.runtimeId)
      await manager.stop(runtime.runtimeId).catch(() => false)
      throw error
    }
    const current = manager.list().find((candidate) => candidate.runtimeId === runtime.runtimeId) ?? runtime
    if (!current.sessionFile) {
      this.pendingRuntimeTokens.delete(runtime.runtimeId)
      await manager.stop(runtime.runtimeId).catch(() => false)
      throw new Error('The harness accepted the prompt but did not create a visible session. The session was not reported as created.')
    }
    this.bindRuntimeSession(current.runtimeId, current.sessionFile)
    const sessionPath = normalizeSessionPath(current.sessionFile)
    const created = (await service.list(cwd, false, true))
      .find((candidate) => candidate.depth === 0 && normalizeSessionPath(candidate.filePath) === sessionPath)
    if (!created) {
      this.pendingRuntimeTokens.delete(runtime.runtimeId)
      await manager.stop(runtime.runtimeId).catch(() => false)
      throw new Error('The harness created a runtime but its session is not yet readable from Apex')
    }
    if (this.chiefScope(source.session, source.projectId)) this.grantReply(created, source.session)
    await this.options.onSessionCreated?.(source.session.filePath, created, targetProjectId)
    return {
      created: true,
      session: {
        id: created.id,
        harness: created.harness,
        title: created.title,
        status: created.status,
        updated_at: created.updatedAt,
        live: true,
      },
      runtime_id: current.runtimeId,
      ...(selectedModel ? { model: { key: selectedModel.key, name: selectedModel.name, provider: selectedModel.provider } } : {}),
      ...(appliedReasoning ? { reasoning: appliedReasoning } : {}),
      ...(fast !== undefined ? {
        fast_mode: {
          requested: fast,
          enabled: current.serviceTier === 'priority',
          available: current.fastModeAvailable ?? current.fastModeSupported ?? false,
        },
      } : {}),
    }
  }

  private async targetFor(source: CollaborationTarget, targetId: string, send = false): Promise<CollaborationTarget> {
    const matches = await this.peersFor(source, { id: targetId, send })
    if (matches.length === 0) throw new Error('The target session was not found in this working directory')
    if (matches.length > 1) throw new Error('The target session id is ambiguous in this catalog')
    const target = matches[0]
    if (target.replyOnly && !this.replyGrants.has(this.grantKey(source.session, target.session))) {
      if (!await hasDirectMessage(source, targetId).catch(() => false)) throw new Error('The target session was not found in this working directory')
      this.grantReply(source.session, target.session)
    }
    return target
  }

  private async snapshot(target: CollaborationTarget, tokenLimit = MAX_CONTEXT_TOKENS, operationLimit = 6_000): Promise<CollaborationSnapshot> {
    const transcript = await target.service.read(target.session.filePath)
    const refreshed = (await target.service.list(target.session.projectPath, true, false))
      .find((candidate) => candidate.id === target.session.id) ?? target.session
    target.session = refreshed
    return AgentCollaborationBridge.collaborationSnapshot(refreshed, transcript, target.manager, this.lastErrors.get(normalizeSessionPath(refreshed.filePath)), tokenLimit, operationLimit)
  }

  static collaborationSnapshot(refreshed: SessionRecord, transcript: TranscriptMessage[], manager: Pick<CollaborationAgentManager, 'sessionSnapshot' | 'getForSession'>, runtimeError?: string, tokenLimit = MAX_CONTEXT_TOKENS, operationLimit = 6_000): CollaborationSnapshot {
    const context = boundedMessages(transcript, tokenLimit * TOKEN_ESTIMATE_CHARS)
    const operations = recentOperations(transcript, operationLimit)
    const runtime = manager.getForSession(refreshed.filePath)
    const waiting = waitingForUser(manager, runtime)
    const error = runtimeError ?? transcript.at(-1)?.errorMessage
    const lastError = typeof error === 'string' ? error.slice(0, 2_000) : undefined
    const busy = runtime && (runtime.isStreaming || runtime.isCompacting || runtime.sessionActions?.active || (runtime.sessionActions?.queuedCount ?? 0) > 0)
    let status = refreshed.status
    if (waiting) status = 'waiting'
    else if (lastError) status = 'failed'
    else if (busy) status = 'running'
    else if (runtime && status === 'running') status = 'complete'
    const session = { id: refreshed.id, harness: refreshed.harness, title: refreshed.title, status, updatedAt: refreshed.updatedAt }
    const live = Boolean(runtime)
    return {
      session,
      cursor: cursorFor({ ...refreshed, status }, context.messages, live, [waiting, lastError, operations]),
      live,
      estimated_tokens: context.estimatedTokens,
      token_limit: tokenLimit,
      truncated: context.truncated,
      messages: context.messages,
      waiting_for_user: waiting,
      last_error: lastError,
      operations,
    }
  }

  private async send(source: CollaborationTarget, target: CollaborationTarget, rawMessage: unknown, claim: CapabilityClaim, steer = false): Promise<Record<string, unknown>> {
    const message = requireString(rawMessage, 'message', { min: 1, max: MAX_SEND_CHARS, trim: true })
    assertNoMcpAuthenticationCommand(message, source.session.harness)
    if (target.replyOnly) {
      await this.sourceFor(claim)
      if (!this.chiefScope(target.session, target.projectId)) throw new Error('The collaboration authority changed')
    }
    const existing = target.manager.getForSession(target.session.filePath)
    const runtime = existing ?? await this.wake(target)
    if (target.replyOnly && (!runtime.sessionFile || normalizeSessionPath(runtime.sessionFile) !== normalizeSessionPath(target.session.filePath))) {
      throw new Error('The runtime did not attach to the target session')
    }
    const before = target.replyOnly ? undefined : await this.snapshot(target)
    const attribution = encodeApexAgentMessage({
      fromSessionId: source.session.id,
      text: message,
    })
    await this.sourceFor(claim)
    const current = await this.targetFor(source, target.session.id, !steer)
    if (targetKey(current) !== targetKey(target) || current.replyOnly !== target.replyOnly) throw new Error('The collaboration authority changed')
    if (this.claimForToken(claim.token) !== claim || claim.expiresAt <= Date.now()) throw new Error('Capability expired')
    const busy = runtime.isStreaming || runtime.isCompacting || runtime.sessionActions?.active
    let type = 'prompt'
    if (busy) type = steer ? 'steer' : 'follow_up'
    const response = await target.manager.command(runtime.runtimeId, { type, message: attribution })
    if (response.success === false) throw new Error('The target rejected the message')
    if (this.chiefScope(source.session, source.projectId)) this.grantReply(target.session, source.session)
    if (target.replyOnly) return { delivered: true, target_session_id: target.session.id }
    return { delivered: true, target_session_id: target.session.id, awakened: !existing, queued: Boolean(busy), cursor_before: before?.cursor }
  }

  private async wake(target: CollaborationTarget): Promise<RuntimeInfo> {
    const key = targetKey(target)
    const existing = this.waking.get(key)
    if (existing) return existing
    const pending = target.manager.start({ cwd: target.session.projectPath, sessionPath: target.session.filePath })
    this.waking.set(key, pending)
    try { return await pending }
    finally { if (this.waking.get(key) === pending) this.waking.delete(key) }
  }

  private async withDeliveryLock<T>(target: CollaborationTarget, action: () => Promise<T>): Promise<T> {
    const key = targetKey(target)
    const previous = this.deliveries.get(key) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolveCurrent) => { release = resolveCurrent })
    this.deliveries.set(key, current)
    await previous.catch(() => undefined)
    try { return await action() }
    finally {
      release()
      if (this.deliveries.get(key) === current) this.deliveries.delete(key)
    }
  }

  private async withWaitAdmission<T>(claim: CapabilityClaim, targetIds: string[], action: () => Promise<T>): Promise<T> {
    if (this.claimForToken(claim.token) !== claim) throw new Error('Capability expired')
    const keys = targetIds.map((id) => `${claim.token}:${claim.harness}:${id}`)
    const active = this.activeWaitsByToken.get(claim.token) ?? 0
    if (active >= MAX_ACTIVE_WAITS_PER_TOKEN) throw new Error('Too many session waits are active for this runtime')
    if (keys.some((key) => this.activeWaitTargets.has(key))) throw new Error('A wait for this target session is already active')
    this.activeWaitsByToken.set(claim.token, active + 1)
    for (const key of keys) this.activeWaitTargets.add(key)
    try { return await action() }
    finally {
      for (const key of keys) this.activeWaitTargets.delete(key)
      const remaining = (this.activeWaitsByToken.get(claim.token) ?? 1) - 1
      if (remaining > 0) this.activeWaitsByToken.set(claim.token, remaining)
      else this.activeWaitsByToken.delete(claim.token)
    }
  }

  private withCreationAdmission<T>(claim: CapabilityClaim, action: () => Promise<T>): Promise<T> {
    if (this.claimForToken(claim.token) !== claim || claim.expiresAt <= Date.now()) return Promise.reject(new Error('Capability expired'))
    let queue = this.creationQueues.get(claim.token)
    if (!queue) {
      queue = { active: false, pending: [] }
      this.creationQueues.set(claim.token, queue)
    }
    if (queue.active && queue.pending.length >= 4) return Promise.reject(new Error('Too many session creations are queued for this runtime'))
    const currentQueue = queue
    return new Promise<T>((resolveResult, reject) => {
      const run = () => {
        currentQueue.active = true
        void (async () => {
          if (this.claimForToken(claim.token) !== claim || claim.expiresAt <= Date.now()) throw new Error('Capability expired')
          return action()
        })().then(resolveResult, reject).finally(() => {
          currentQueue.active = false
          const next = currentQueue.pending.shift()
          if (next) next.run()
          else if (this.creationQueues.get(claim.token) === currentQueue) this.creationQueues.delete(claim.token)
        })
      }
      if (currentQueue.active) currentQueue.pending.push({ run, reject })
      else run()
    })
  }

  private wait(targets: CollaborationTarget[], rawCursor: unknown, rawTimeout: unknown, claim: CapabilityClaim, signal?: AbortSignal): Promise<{ snapshots: CollaborationSnapshot[]; changed_session_ids: string[]; timed_out: boolean }> {
    const afterCursor = rawCursor === undefined ? undefined : requireString(rawCursor, 'after_cursor', { min: 1, max: 128, trim: true })
    const timeoutMs = rawTimeout === undefined ? 15_000 : requireInteger(rawTimeout, 'timeout_ms', 0, MAX_WAIT_MS)
    const deadline = this.waitClock.now() + timeoutMs
    return new Promise((resolveWait, rejectWait) => {
      let done = false
      let checking = false
      let dirty = false
      let expired = timeoutMs === 0
      let baseline: CollaborationSnapshot[] | undefined
      let timer: { unref(): void } | undefined
      const subscriptions: Array<() => void> = []
      const cancellations = this.waitCancellations.get(claim.token) ?? new Set<() => void>()
      this.waitCancellations.set(claim.token, cancellations)
      const finish = (error?: Error, result?: { snapshots: CollaborationSnapshot[]; changed_session_ids: string[]; timed_out: boolean }) => {
        if (done) return
        done = true
        if (timer) this.waitClock.clearTimeout(timer)
        for (const unsubscribe of subscriptions) unsubscribe()
        cancellations.delete(cancel)
        if (!cancellations.size) this.waitCancellations.delete(claim.token)
        signal?.removeEventListener('abort', disconnect)
        if (error) rejectWait(error)
        else if (result) resolveWait(result)
      }
      const cancel = () => finish(new Error('Capability expired'))
      const disconnect = () => finish(new Error('Request disconnected'))
      const check = async () => {
        if (done) return
        if (checking) { dirty = true; return }
        checking = true
        try {
          do {
            dirty = false
            const deadlineSnapshot = expired
            const snapshots = await Promise.all(targets.map((target) => this.snapshot(target, Math.floor(MAX_CONTEXT_TOKENS / targets.length), Math.floor(6_000 / targets.length))))
            if (done) return
            if (expired && !deadlineSnapshot) { dirty = true; continue }
            if (this.claimForToken(claim.token) !== claim || claim.expiresAt <= Date.now()) { cancel(); return }
            const changed = snapshots.filter((snapshot, index) => {
              const previous = afterCursor ?? baseline?.[index]?.cursor
              const runtime = targets[index].manager.getForSession(targets[index].session.filePath)
              const idle = !runtime || (!runtime.isStreaming && !runtime.isCompacting && !runtime.sessionActions?.active && !(runtime.sessionActions?.queuedCount ?? 0))
              return Boolean(snapshot.waiting_for_user || snapshot.last_error || (previous !== undefined ? snapshot.cursor !== previous : idle))
            }).map((snapshot) => snapshot.session.id)
            baseline ??= snapshots
            if (changed.length || expired) {
              finish(undefined, { snapshots, changed_session_ids: changed, timed_out: !changed.length })
              return
            }
          } while (dirty && !done)
        } catch (error) { finish(error instanceof Error ? error : new Error(String(error))) }
        finally { checking = false }
      }
      const notify = () => { void check() }
      const relevant = new Set(['agent_start', 'agent_end', 'error', 'transport_error', 'extension_error', 'extension_ui_request', 'extension_ui_resolved', 'runtime_exit', 'tool_execution_end', 'message_end', 'desktop_user_message', 'session_persisted', 'desktop_session_revoked'])
      cancellations.add(cancel)
      signal?.addEventListener('abort', disconnect, { once: true })
      for (const manager of new Set(targets.map((target) => target.manager))) {
        subscriptions.push(manager.subscribe(({ runtimeId, event }) => {
          if (relevant.has(String(event.type)) && targets.some((target) => target.manager === manager && (manager.getForSession(target.session.filePath)?.runtimeId === runtimeId || (event.type === 'runtime_exit' && event.sessionFile === target.session.filePath)))) notify()
        }))
      }
      for (const service of new Set(targets.map((target) => target.service))) {
        if (service.onDidChange) subscriptions.push(service.onDidChange(notify))
      }
      const armDeadline = () => {
        timer = this.waitClock.setTimeout(() => {
          if (this.waitClock.now() < deadline) armDeadline()
          else { expired = true; notify() }
        }, Math.max(0, deadline - this.waitClock.now()))
        timer.unref()
      }
      if (signal?.aborted) disconnect()
      else if (this.claimForToken(claim.token) !== claim) cancel()
      else { if (!expired) armDeadline(); notify() }
    })
  }
}

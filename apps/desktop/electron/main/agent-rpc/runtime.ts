import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import type { ApexContextUsage, ApexEventEnvelope, ApexModelDescriptor, ApexServiceTier, RuntimeInfo } from '../../../src/types/api'
import { emptySessionActionSnapshot, parseSessionActionSnapshot } from '../../../src/lib/session-actions'
import { blockingExtensionUiRequestId } from '../../../src/lib/extension-ui'
import { RPC_READ_FRAME_LIMIT_BYTES } from 'apex-core/jsonl-limits'
import { killProcessTree, prepareExecutableSpawn, rootRuntimeEnvironment, waitForProcessExit } from '../process-utils'
import { canonicalSessionPath } from 'apex-core/session-paths'
import { errorMessage, isRecord } from 'apex-core/validation'
import { redactedStderrTail } from '../lib/process-detail'
import { AgentEventForwarder } from './events'
import { PI_RPC_ADAPTER, parseContextUsage, parseSessionUsage, type HarnessRpcAdapter } from './harness-adapter'
import { LiveContextUsageTracker, withLiveContextUsage } from './context-usage'
import { FramedRpcTransport, type QueuedRpcWrite } from './transport'
import { activityEventFromFrame, compactingActivity, createRuntimeActivityActor, streamingActivity, syntheticCompactionOpen, watchdogArmed } from './runtimeActivityMachine'
import { createRpcRuntimeLifecycle } from './rpcRuntimeLifecycleMachine'
import type { RpcObject } from './types'

export class RpcCommandRejectedError extends Error {}

interface PendingRequest {
  resolve(value: RpcObject): void
  reject(error: Error): void
  timer: NodeJS.Timeout
  bytes: number
  command: string
}

export interface CompactionWatchdogTimings {
  /** How often to poll get_state for the compacting flag while the runtime is active. */
  pollIntervalMs: number
  /** How long to wait for the agent's own compaction_end after a poll reports the compaction over. */
  endGraceMs: number
  /** How long after the last agent activity polling keeps running on an idle runtime. */
  idleWindowMs: number
}

const DEFAULT_COMPACTION_WATCHDOG_TIMINGS: CompactionWatchdogTimings = {
  pollIntervalMs: 2_000,
  endGraceMs: 4_000,
  idleWindowMs: 30_000,
}

interface ChunkAssembly {
  count: number
  nextIndex: number
  bytes: number
  parts: Buffer[]
  expiresAt: number
}

export interface RpcChunkAssemblyTimer {
  unref(): void
}

export interface RpcChunkAssemblyTiming {
  /** Monotonic elapsed time; wall-clock adjustments must not affect expiry. */
  now(): number
  schedule(callback: () => void, delayMs: number): RpcChunkAssemblyTimer
  cancel(timer: RpcChunkAssemblyTimer): void
}

interface ContextUsageRefreshRequest {
  generation: number
  sessionId?: string
  activityTokens?: number
}

const MAX_RPC_CHUNK_COUNT = 4096
const MAX_CONCURRENT_RPC_CHUNK_IDS = 4
export const RPC_CHUNK_ASSEMBLY_INACTIVITY_MS = 30_000
const DEFAULT_RPC_CHUNK_ASSEMBLY_TIMING: RpcChunkAssemblyTiming = {
  now: () => performance.now(),
  schedule: (callback, delayMs) => setTimeout(callback, delayMs),
  cancel: (timer) => clearTimeout(timer as NodeJS.Timeout),
}

export class RpcRuntime {
  readonly runtimeId = randomUUID()
  private readonly pending = new Map<string, PendingRequest>()
  private readonly uncertainDeliveries = new Set<string>()
  // Pi answers an extension command's prompt only after its dialogs close, so
  // a pending prompt's deadline holds while one awaits the user (id -> expiry).
  private readonly blockingUiRequests = new Map<string, number>()
  // Active background work reported by Pi extensions (e.g. async-tasks, bg-jobs)
  // keeps an otherwise non-streaming runtime from being idle-evicted.
  private readonly activeBackgroundWork = new Set<string>()
  private pendingBytes = 0
  private readonly lifecycle = createRpcRuntimeLifecycle()
  private readonly child: ChildProcessWithoutNullStreams
  private readonly transport: FramedRpcTransport
  private readonly eventForwarder: AgentEventForwarder
  private firstPromptNeedsPersistence = false
  private readOnly = false
  enforceReadOnly(): void { this.readOnly = true }
  isReadOnlySide(): boolean { return this.readOnly }
  private internalEventListener: (event: RpcObject) => void = () => undefined
  setInternalEventListener(listener: (event: RpcObject) => void): void { this.internalEventListener = listener }

  persistFirstPrompt(): void {
    this.firstPromptNeedsPersistence = true
  }

  private async persistStartedSession(message: Record<string, unknown>): Promise<void> {
    try {
      const state = await this.request({ type: 'get_state' }, 60_000)
      this.updateFromState(state.data)
      const content = Array.isArray(message.content) ? message.content : []
      const text = typeof message.content === 'string' ? message.content
        : content.filter(isRecord).filter((part) => part.type === 'text' && typeof part.text === 'string').map((part) => part.text).join(' ')
      const title = text.replace(/\s+/g, ' ').trim()
      const existingName = isRecord(state.data) && typeof state.data.sessionName === 'string' ? state.data.sessionName : ''
      // This request runs in the child after message_end's synchronous append.
      // A session_info entry also flushes Pi's buffered first user message.
      await this.request({ type: 'set_session_name', name: existingName || (title.length > 100 ? `${title.slice(0, 99)}…` : title) || 'New session' }, 60_000)
      this.emit({ type: 'session_persisted', sessionFile: this.info.sessionFile, harness: this.adapter.id })
    } catch (error) {
      this.emit({ type: 'error', error: `The first prompt was accepted, but saving the session failed: ${errorMessage(error)}` })
    }
  }
  private info: Omit<RuntimeInfo, 'isStreaming' | 'isCompacting'>
  private requestedServiceTier: ApexServiceTier = 'default'
  private contextUsageRefresh: Promise<void> | null = null
  private contextUsageRefreshRequest: ContextUsageRefreshRequest | null = null
  private readonly liveContextUsage = new LiveContextUsageTracker()
  private authoritativeContextUsage: ApexContextUsage | undefined
  private contextUsageActivityBaseline = 0
  private contextUsageGeneration = 0
  private contextUsageEmitTimer: NodeJS.Timeout | null = null
  private lastContextUsageEmitAt = 0
  // Turn, retry, continuation, and compaction activity; busy flags derive from it.
  private readonly activity: ReturnType<typeof createRuntimeActivityActor>
  // Compaction watchdog: some Pi event paths buffer compaction_start
  // until the surrounding RPC command settles, so the desktop would learn
  // about a compaction only after it finished. get_state responses are never
  // buffered, so polling the compacting flag while the runtime is active lets
  // the desktop synthesize the missing lifecycle events; real events take
  // precedence and duplicates are swallowed.
  private readonly watchdogTimings: CompactionWatchdogTimings
  private compactionPollTimer: NodeJS.Timeout | null = null
  private compactionPollInFlight = false
  private lastActivityAt = Date.now()
  private lastRealEventAt = 0
  // v2 chunked frames: base64 rpc_chunk sequences reassembled per chunkId,
  // bounded by the shared read frame limit and small concurrency caps.
  private readonly chunkAssemblies = new Map<string, ChunkAssembly>()
  private chunkAssemblySweepTimer: RpcChunkAssemblyTimer | null = null

  constructor(
    executable: string,
    args: string[],
    cwd: string,
    onEvent: (envelope: ApexEventEnvelope) => void,
    private readonly onExit: (runtime: RpcRuntime) => void,
    extraEnvironment: NodeJS.ProcessEnv = {},
    watchdogTimings: Partial<CompactionWatchdogTimings> = {},
    private readonly adapter: HarnessRpcAdapter = PI_RPC_ADAPTER,
    private readonly chunkAssemblyTiming: RpcChunkAssemblyTiming = DEFAULT_RPC_CHUNK_ASSEMBLY_TIMING,
  ) {
    this.watchdogTimings = { ...DEFAULT_COMPACTION_WATCHDOG_TIMINGS, ...watchdogTimings }
    this.info = { runtimeId: this.runtimeId, harness: this.adapter.id, cwd, sessionActions: emptySessionActionSnapshot() }
    this.eventForwarder = new AgentEventForwarder(this.runtimeId, onEvent)
    this.activity = createRuntimeActivityActor({
      endGraceMs: this.watchdogTimings.endGraceMs,
      continuationBoundMs: this.watchdogTimings.idleWindowMs,
      emit: (event) => this.emit(event),
      refreshContextUsage: () => { void this.refreshContextUsage() },
    })
    // Every harness child is spawned with the authorized cwd as its working
    // directory. Adapters that declare spawnsInCwd (pi has no --cwd flag and
    // buckets its sessions by the process working directory) depend on this.
    const invocation = prepareExecutableSpawn(executable, args, rootRuntimeEnvironment(extraEnvironment))
    this.child = spawn(invocation.file, invocation.args, { cwd, env: invocation.env, shell: false, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' })
    this.transport = new FramedRpcTransport(
      this.child,
      (line) => this.handleLine(line),
      (error) => this.failTransport(error),
      () => !this.lifecycle.getSnapshot().context.inputClosed,
    )
    this.child.stdin.on('error', (error) => this.fail(error))
    this.child.once('error', (error) => this.fail(error))
    this.child.once('close', (code, signal) => {
      const { inputClosed, receivedFrame } = this.lifecycle.getSnapshot().context
      this.lifecycle.send({ type: 'PROCESS_EXITED' })
      this.disposeCompactionWatchdog()
      this.disposeContextUsage()
      const detail = code !== 0 && code !== null && !inputClosed && !receivedFrame ? redactedStderrTail(this.transport.stderrTail()) : ''
      this.fail(new Error(`${this.adapter.agentName} RPC exited (${code ?? signal ?? 'unknown'})${detail ? `: ${detail}` : ''}`))
      this.emit({ type: 'runtime_exit', code, signal, expected: inputClosed })
      this.onExit(this)
    })
    this.scheduleCompactionPoll()
  }

  /** Frozen shallow copy: nested state is replaced wholesale on update, and the IPC boundary clones for the renderer. */
  snapshot(): RuntimeInfo {
    const activity = this.activity.getSnapshot()
    return Object.freeze({ ...this.info, isStreaming: streamingActivity(activity), isCompacting: compactingActivity(activity) })
  }
  hasActiveBackgroundWork(): boolean { return this.activeBackgroundWork.size > 0 }
  childPid(): number | undefined { return this.child.pid }
  async handshake(): Promise<RuntimeInfo> {
    // Harnesses with a versioned protocol must agree on the version before any
    // other request; unsolicited frames (ready, available_commands_update) may
    // arrive before or after this and are simply forwarded.
    if (this.adapter.negotiateProtocolVersion !== undefined) {
      try {
        await this.request({ type: 'negotiate_protocol', protocolVersion: this.adapter.negotiateProtocolVersion }, 60_000)
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        throw new Error(`${this.adapter.agentName} does not support RPC protocol v${this.adapter.negotiateProtocolVersion} (${reason}). Update the ${this.adapter.agentName} CLI and try again.`)
      }
    }
    const response = await this.request({ type: 'get_state' }, 60_000)
    this.updateFromState(response.data)
    // Context usage is display data, not a prerequisite for prompt admission.
    void this.refreshContextUsage()
    return this.snapshot()
  }

  applyCapabilities(model: ApexModelDescriptor | undefined): void {
    this.info.availableThinkingLevels = model?.availableThinkingLevels ?? ['off']
    this.info.fastModeSupported = model?.fastModeSupported ?? false
    this.info.imageInputSupported = model ? model.input.includes('image') : undefined
    if (!this.info.fastModeSupported) {
      this.requestedServiceTier = 'default'
      this.info.serviceTier = 'default'
    }
  }

  async setServiceTier(serviceTier: 'default' | 'priority', probe = false): Promise<boolean> {
    const buildServiceTierCommand = this.adapter.buildServiceTierCommand
    if (!buildServiceTierCommand) {
      // The harness has no service-tier command at all; nothing goes on the
      // wire, and a direct request fails with a per-harness error.
      this.requestedServiceTier = 'default'
      this.info.serviceTier = 'default'
      this.info.fastModeAvailable = false
      if (probe) return false
      throw new Error(`Service tier is not supported by the ${this.adapter.agentName} harness`)
    }
    if (serviceTier === 'priority' && !this.info.fastModeSupported) {
      this.requestedServiceTier = 'default'
      this.info.serviceTier = 'default'
      return false
    }
    try {
      await this.request(buildServiceTierCommand(serviceTier), 10_000)
      this.requestedServiceTier = serviceTier
      this.info.serviceTier = serviceTier
      this.info.fastModeAvailable = true
      return true
    } catch (error) {
      this.info.fastModeAvailable = false
      this.info.serviceTier = 'default'
      if (!probe) throw error
      return false
    }
  }

  serviceTierPreference(): 'default' | 'priority' { return this.requestedServiceTier === 'priority' ? 'priority' : 'default' }

  async command(command: RpcObject): Promise<RpcObject> {
    if (this.readOnly && command.type === 'extension_ui_response') throw new Error('Read-only side conversation blocks extension commands')
    this.lastActivityAt = Date.now()
    if (command.type === 'abort') this.activity.send({ type: 'CANCEL' })
    if (command.type === 'extension_ui_response') {
      await this.transport.enqueue(`${JSON.stringify(command)}\n`).done
      if (typeof command.id === 'string' && this.blockingUiRequests.delete(command.id) && this.blockingUiRequests.size === 0) {
        // The extension resumes now, so its prompt gets a full deadline from here.
        for (const pending of this.pending.values()) if (pending.command === 'prompt') pending.timer.refresh()
      }
      return { type: 'response', command: 'extension_ui_response', success: true }
    }
    // Compaction and user `!` commands legitimately outlast an ordinary RPC round trip.
    const timeout = command.type === 'compact' || command.type === 'bash' ? 10 * 60_000 : 60_000
    const response = await this.request(command, timeout)
    if (command.type === 'abort' && response.success === true) this.activity.send({ type: 'CANCEL' })
    if (command.type === 'get_state') this.updateFromState(response.data)
    if (response.success === true && ['set_model', 'cycle_model', 'set_thinking_level', 'cycle_thinking_level'].includes(String(command.type))) {
      const state = await this.request({ type: 'get_state' }, 60_000)
      this.updateFromState(state.data)
      void this.refreshContextUsage()
    } else if (response.success === true && command.type === 'prompt') {
      // get_state discovers the new session file promptly. Its mid-stream
      // context snapshot does not include the active assistant message, so a
      // usage refresh waits for message/tool boundaries below.
      void this.request({ type: 'get_state' }, 60_000).then((state) => this.updateFromState(state.data)).catch(() => undefined)
    } else if (response.success === true && ['new_session', 'switch_session', 'clone', 'fork', 'branch'].includes(String(command.type))) {
      const state = await this.request({ type: 'get_state' }, 60_000)
      this.updateFromState(state.data)
      void this.refreshContextUsage()
    }
    return response
  }

  stop(): Promise<boolean> {
    const snap = this.lifecycle.getSnapshot()
    if (snap.context.stopPromise) return snap.context.stopPromise
    if (snap.matches('exited')) return Promise.resolve(true)
    const { isStreaming, isCompacting } = this.snapshot()
    this.activity.send({ type: 'CANCEL' })
    let resolveStop!: (value: boolean) => void
    const promise = new Promise<boolean>((resolve) => { resolveStop = resolve })
    this.lifecycle.send({ type: 'STOP_REQUESTED', stopPromise: promise })
    this.disposeChunkAssemblies()
    void this.performStop(Boolean(isStreaming || isCompacting)).then(resolveStop)
    return promise
  }

  private async performStop(shouldAbort: boolean): Promise<boolean> {
    this.disposeCompactionWatchdog()
    this.disposeChunkAssemblies()
    // A continuation window reports streaming, so Stop there must still abort.
    if (shouldAbort) {
      try { await this.request({ type: 'abort' }, 5_000) } catch { /* close stdin and escalate below */ }
    }
    this.lifecycle.send({ type: 'CLOSE_SETTLED' })
    this.transport.endInput()
    if (await this.waitForExit(750)) return true
    return this.killTree()
  }

  private killTree(): Promise<boolean> {
    if (!this.child.pid) return this.waitForExit(3_500)
    return killProcessTree(this.child.pid, {
      ladder: [{ signal: 'SIGTERM', waitMs: 2_000 }, { signal: 'SIGKILL', waitMs: 1_500 }],
      hasExited: () => this.child.exitCode !== null || this.child.signalCode !== null,
      waitForExit: (timeoutMs) => this.waitForExit(timeoutMs),
      signalDirect: (signal) => this.child.kill(signal),
    })
  }

  private waitForExit(timeoutMs: number): Promise<boolean> {
    return waitForProcessExit(this.child, timeoutMs)
  }

  private failTransport(reason: unknown): void {
    const { transportFailed, stopPromise } = this.lifecycle.getSnapshot().context
    if (transportFailed) return
    const error = reason instanceof Error ? reason : new Error(errorMessage(reason))
    this.emit({ type: 'transport_error', error: errorMessage(error) })
    this.transport.pauseOutput()
    this.fail(error)
    const promise = stopPromise ?? this.performTransportStop()
    this.lifecycle.send({ type: 'TRANSPORT_FAILED', stopPromise: promise })
  }

  private performTransportStop(): Promise<boolean> {
    this.disposeCompactionWatchdog()
    this.transport.destroyInput()
    return this.killTree()
  }

  private scheduleCompactionPoll(): void {
    if (!watchdogArmed(this.activity.getSnapshot()) || this.compactionPollTimer) return
    this.compactionPollTimer = setTimeout(() => {
      this.compactionPollTimer = null
      void this.pollCompactionState().finally(() => this.scheduleCompactionPoll())
    }, this.watchdogTimings.pollIntervalMs)
    this.compactionPollTimer.unref()
  }

  private async pollCompactionState(): Promise<void> {
    if (!watchdogArmed(this.activity.getSnapshot()) || this.compactionPollInFlight || !this.shouldPollCompaction()) return
    this.compactionPollInFlight = true
    const requestedAt = Date.now()
    try {
      const response = await this.request({ type: 'get_state' }, 5_000)
      const raw = isRecord(response.data) ? response.data : null
      // A poll issued before the latest real activity event answers with
      // stale state; only responses newer than that event are trusted.
      if (raw && requestedAt > this.lastRealEventAt && watchdogArmed(this.activity.getSnapshot())) {
        // Only a continuation window consumes the turn report, so it can close once the harness reports idle.
        if (typeof raw.isStreaming === 'boolean' && this.activity.getSnapshot().matches({ continuation: 'pending' })) {
          this.activity.send({ type: raw.isStreaming ? 'REPORTED_STREAMING' : 'REPORTED_IDLE' })
        }
        if (typeof raw.isCompacting === 'boolean') this.observePolledCompaction(raw.isCompacting)
      }
    } catch { /* transient poll failures are ignored; the next tick retries */ }
    finally { this.compactionPollInFlight = false }
  }

  private shouldPollCompaction(): boolean {
    if (!this.transport.writable()) return false
    const activity = this.activity.getSnapshot()
    if (streamingActivity(activity) || compactingActivity(activity)) return true
    return Date.now() - this.lastActivityAt < this.watchdogTimings.idleWindowMs
  }

  private observePolledCompaction(isCompacting: boolean): void {
    this.activity.send({ type: isCompacting ? 'POLLED_COMPACTING' : 'POLLED_NOT_COMPACTING' })
  }

  private disposeCompactionWatchdog(): void {
    this.activity.send({ type: 'WATCHDOG_DISPOSED' })
    if (this.compactionPollTimer) {
      clearTimeout(this.compactionPollTimer)
      this.compactionPollTimer = null
    }
  }

  private request(command: RpcObject, timeoutMs: number): Promise<RpcObject> {
    if (this.readOnly) {
      const allowed = new Set(['get_state', 'get_entries', 'get_fork_messages', 'get_session_stats', 'get_messages', 'get_commands', 'get_available_models', 'get_available_thinking_levels', 'get_last_assistant_text', 'prompt', 'steer', 'follow_up', 'abort', 'abort_retry', 'clear_queue', 'set_session_name', 'set_model', 'cycle_model', 'set_thinking_level', 'cycle_thinking_level', 'set_steering_mode', 'set_follow_up_mode', 'set_auto_compaction', 'set_auto_retry', 'compact'])
      if (!allowed.has(String(command.type))) return Promise.reject(new Error(`Read-only side conversation blocks RPC command ${String(command.type)}`))
      if (['prompt', 'steer', 'follow_up'].includes(String(command.type)) && typeof command.message === 'string' && /^[!/]/.test(command.message.trimStart())) return Promise.reject(new Error('Read-only side conversation blocks shell and slash commands'))
    }
    if (!this.transport.writable()) return Promise.reject(new Error('Runtime is not available'))
    if (this.pending.size >= 32) return Promise.reject(new Error('Too many pending RPC requests'))
    const commandType = String(command.type)
    const id = randomUUID()
    const line = `${JSON.stringify({ ...command, id })}\n`
    const bytes = Buffer.byteLength(line)
    if (this.pendingBytes + bytes > 32 * 1024 * 1024) return Promise.reject(new Error('RPC in-flight byte budget exceeded'))
    this.pendingBytes += bytes
    return new Promise((resolveRequest, reject) => {
      let write: QueuedRpcWrite | null = null
      const timer = setTimeout(() => {
        const pending = this.pending.get(id)
        if (!pending) return
        if (pending.command === 'prompt' && this.awaitingBlockingUi()) {
          timer.refresh()
          return
        }
        this.pendingBytes -= pending.bytes
        this.pending.delete(id)
        this.forgetBlockingUiWithoutPrompt()
        if (write?.cancel() !== 'flushed') {
          // The line never reached the child: the command cannot execute, so
          // a retry is safe.
          pending.reject(new Error(`RPC command ${commandType} timed out before it was sent`))
          return
        }
        // The line reached the child, which may still execute the command. A
        // late response must be consumed silently rather than reported as an
        // orphan, and the caller must not retry automatically.
        this.rememberUncertainDelivery(id)
        pending.reject(new Error(`RPC command ${commandType} timed out after delivery; the agent may still run it — do not retry automatically`))
      }, timeoutMs)
      timer.unref()
      this.pending.set(id, { resolve: resolveRequest, reject, timer, bytes, command: commandType })
      const failWrite = (error: unknown) => {
        const pending = this.pending.get(id)
        if (!pending) return
        clearTimeout(pending.timer)
        this.pendingBytes -= pending.bytes
        this.pending.delete(id)
        this.forgetBlockingUiWithoutPrompt()
        pending.reject(error instanceof Error ? error : new Error(errorMessage(error)))
      }
      write = this.transport.enqueue(line)
      void write.done.catch(failWrite)
    })
  }

  private handleLine(line: string): void {
    let value: unknown
    try { value = JSON.parse(line) } catch {
      this.disposeChunkAssemblies()
      this.emit({ type: 'transport_error', error: `${this.adapter.agentName} emitted malformed JSON` })
      return
    }
    this.handleFrame(value)
  }

  private handleFrame(raw: unknown): void {
    if (!isRecord(raw) || typeof raw.type !== 'string') return
    this.lifecycle.send({ type: 'FRAME_RECEIVED' })
    if (raw.type !== 'response') this.lastActivityAt = Date.now()
    if (raw.type === 'response' && typeof raw.id === 'string') {
      const pending = this.pending.get(raw.id)
      if (!pending) {
        // A late answer to a request that timed out after its write flushed
        // is consumed, not surfaced as an orphan.
        if (this.uncertainDeliveries.delete(raw.id)) return
        this.emit({ type: 'orphan_response', command: raw.command })
        return
      }
      clearTimeout(pending.timer)
      this.pendingBytes -= pending.bytes
      this.pending.delete(raw.id)
      this.forgetBlockingUiWithoutPrompt()
      if (raw.command !== pending.command) {
        pending.reject(new Error(`${this.adapter.agentName} returned a mismatched response for ${pending.command}`))
        this.emit({ type: 'transport_error', error: `${this.adapter.agentName} returned a mismatched RPC response` })
        return
      }
      if (raw.success !== true) {
        const detail = typeof raw.error === 'string' && raw.error.trim() ? raw.error.trim().slice(0, 4_000) : `RPC command ${pending.command} failed`
        pending.reject(new RpcCommandRejectedError(detail))
        return
      }
      pending.resolve(raw)
      return
    }
    if (this.adapter.chunkedFrames && raw.type === 'rpc_chunk') {
      if (!this.lifecycle.getSnapshot().context.acceptingChunkFrames) return
      this.handleChunkFrame(raw)
      return
    }
    const value = this.adapter.normalizeEvent(raw)
    if (!value) return
    if (this.firstPromptNeedsPersistence && value.type === 'message_end' && isRecord(value.message) && value.message.role === 'user') {
      this.firstPromptNeedsPersistence = false
      void this.persistStartedSession(value.message)
    }
    const blockingUiId = blockingExtensionUiRequestId(value)
    if (blockingUiId && this.hasPendingPrompt()) {
      // A dialog's own timeout resolves it in the extension without a reply.
      const timeout = typeof value.timeout === 'number' && Number.isFinite(value.timeout) && value.timeout > 0 ? value.timeout : Infinity
      this.blockingUiRequests.set(blockingUiId, Date.now() + timeout)
    }
    const liveUsageUpdate = this.liveContextUsage.handleEvent(value)
    if (liveUsageUpdate.reset) {
      this.contextUsageActivityBaseline = 0
      this.contextUsageGeneration += 1
    }
    if (value.type === 'session_action_update') {
      const actions = parseSessionActionSnapshot(value.actions)
      if (actions) this.info.sessionActions = actions
    }
    if (value.type === 'extension_ui_request' && value.method === 'setStatus'
      && (value.statusKey === 'async-tasks' || value.statusKey === 'bg-jobs')) {
      if (typeof value.statusText === 'string' && value.statusText.trim()) this.activeBackgroundWork.add(value.statusKey)
      else this.activeBackgroundWork.delete(value.statusKey)
    }
    // The activity machine applies the turn, retry, continuation, and compaction
    // transitions; its actions emit any synthetic row closes ahead of this frame.
    const isCompactionStart = value.type === 'compaction_start'
    // A late real start after the watchdog already announced this compaction
    // would open a duplicate row in the renderer; the real end still flows.
    const duplicateStart = isCompactionStart && syntheticCompactionOpen(this.activity.getSnapshot())
    const activityEvent = activityEventFromFrame(value)
    if (activityEvent) {
      this.activity.send(activityEvent)
      this.lastRealEventAt = Date.now()
    }
    if (duplicateStart) return
    if (value.type === 'agent_end') this.bakeLiveContextUsage()
    this.emit(value)
    if (liveUsageUpdate.changed || liveUsageUpdate.reset) this.publishLiveContextUsage(value.type === 'message_end')
    if (value.type === 'message_end'
      || value.type === 'tool_execution_end'
      || value.type === 'turn_end'
      || value.type === 'agent_end') {
      void this.refreshContextUsage(this.liveContextUsage.tokens)
    } else if (value.type === 'compaction_end') void this.refreshContextUsage()
  }

  private handleChunkFrame(frame: RpcObject): void {
    const chunkId = frame.chunkId
    if (typeof chunkId !== 'string' || !chunkId || chunkId.length > 128) {
      this.failChunkReassembly(undefined, 'chunked frame carried an invalid chunkId')
      return
    }
    const index = frame.index
    const count = frame.count
    if (!Number.isSafeInteger(index) || Number(index) < 0
      || !Number.isSafeInteger(count) || Number(count) < 1 || Number(count) > MAX_RPC_CHUNK_COUNT
      || typeof frame.data !== 'string') {
      this.failChunkReassembly(chunkId, 'chunked frame carried invalid sequencing')
      return
    }
    if (this.expireChunkAssemblies(chunkId) && index !== 0) return
    const assembly = this.chunkAssemblies.get(chunkId)
    if (!assembly) {
      if (index !== 0) {
        this.failChunkReassembly(chunkId, 'chunk indices arrived out of order')
        return
      }
      if (this.chunkAssemblies.size >= MAX_CONCURRENT_RPC_CHUNK_IDS) {
        this.failChunkReassembly(chunkId, 'too many concurrent chunk reassemblies')
        return
      }
    } else if (index !== assembly.nextIndex || count !== assembly.count) {
      this.failChunkReassembly(chunkId, 'chunk indices arrived out of order')
      return
    }
    if (frame.data.length % 4 !== 0 || !/^[A-Za-z\d+/]*={0,2}$/.test(frame.data)) {
      this.failChunkReassembly(chunkId, 'chunk data was not valid base64')
      return
    }
    const decoded = Buffer.from(frame.data, 'base64')
    if (frame.byteLength !== undefined && frame.byteLength !== decoded.length) {
      this.failChunkReassembly(chunkId, 'chunk byteLength did not match its data')
      return
    }
    const current = assembly ?? { count: Number(count), nextIndex: 0, bytes: 0, parts: [], expiresAt: 0 }
    if (current.bytes + decoded.length > RPC_READ_FRAME_LIMIT_BYTES) {
      this.failChunkReassembly(chunkId, 'chunked frame exceeded the maximum frame size')
      return
    }
    current.bytes += decoded.length
    current.parts.push(decoded)
    current.nextIndex += 1
    // A new prefix always needs an initial deadline, including an empty first
    // chunk. Once admitted, only retained-byte progress extends its lifetime.
    if (!assembly || decoded.length > 0) current.expiresAt = this.chunkAssemblyTiming.now() + RPC_CHUNK_ASSEMBLY_INACTIVITY_MS
    if (current.nextIndex < current.count) {
      this.chunkAssemblies.set(chunkId, current)
      this.rescheduleChunkAssemblySweep()
      return
    }
    this.chunkAssemblies.delete(chunkId)
    this.rescheduleChunkAssemblySweep()
    let value: unknown
    try { value = JSON.parse(Buffer.concat(current.parts).toString('utf8')) } catch {
      this.disposeChunkAssemblies()
      this.emit({ type: 'transport_error', error: `${this.adapter.agentName} emitted a malformed chunked frame` })
      return
    }
    this.handleFrame(value)
  }

  /** A broken reassembly is dropped without killing the runtime: the agent is still running, so the renderer reconciles from disk. */
  private failChunkReassembly(chunkId: string | undefined, error: string): void {
    if (chunkId !== undefined) {
      this.chunkAssemblies.delete(chunkId)
      this.rescheduleChunkAssemblySweep()
    }
    this.emit({ type: 'transport_limit', kind: 'chunk', error })
  }

  /** Keeps one unref'd timer aimed at the earliest inactivity deadline across the bounded assembly map. */
  private rescheduleChunkAssemblySweep(): void {
    if (this.chunkAssemblySweepTimer) this.chunkAssemblyTiming.cancel(this.chunkAssemblySweepTimer)
    this.chunkAssemblySweepTimer = null
    const { inputClosed, transportFailed } = this.lifecycle.getSnapshot().context
    if (this.chunkAssemblies.size === 0 || inputClosed || transportFailed) return
    const deadline = Math.min(...[...this.chunkAssemblies.values()].map((assembly) => assembly.expiresAt))
    const timer = this.chunkAssemblyTiming.schedule(() => {
      if (this.chunkAssemblySweepTimer !== timer) return
      this.chunkAssemblySweepTimer = null
      this.expireChunkAssemblies()
    }, Math.max(0, deadline - this.chunkAssemblyTiming.now()))
    timer.unref()
    this.chunkAssemblySweepTimer = timer
  }

  private expireChunkAssemblies(wantedChunkId?: string): boolean {
    const now = this.chunkAssemblyTiming.now()
    let expiredAny = false
    let wantedExpired = false
    for (const [chunkId, assembly] of this.chunkAssemblies) {
      if (assembly.expiresAt > now) continue
      this.chunkAssemblies.delete(chunkId)
      expiredAny = true
      if (chunkId === wantedChunkId) wantedExpired = true
      this.emit({
        type: 'transport_limit',
        kind: 'chunk',
        error: 'RPC chunk assembly expired after inactivity',
      })
    }
    if (expiredAny || this.chunkAssemblySweepTimer === null) this.rescheduleChunkAssemblySweep()
    return wantedExpired
  }

  private disposeChunkAssemblies(): void {
    if (this.chunkAssemblySweepTimer) this.chunkAssemblyTiming.cancel(this.chunkAssemblySweepTimer)
    this.chunkAssemblySweepTimer = null
    this.chunkAssemblies.clear()
  }

  private refreshContextUsage(activityTokens?: number): Promise<void> {
    if (this.lifecycle.getSnapshot().context.inputClosed) return Promise.resolve()
    const request: ContextUsageRefreshRequest = {
      generation: this.contextUsageGeneration,
      sessionId: this.info.sessionId,
      ...(activityTokens === undefined ? {} : { activityTokens }),
    }
    const queued = this.contextUsageRefreshRequest
    if (!queued || queued.generation !== request.generation || queued.sessionId !== request.sessionId) {
      this.contextUsageRefreshRequest = request
    } else if (activityTokens !== undefined) {
      queued.activityTokens = Math.max(queued.activityTokens ?? 0, activityTokens)
    }
    this.contextUsageRefresh ??= this.drainContextUsageRefreshes()
    return this.contextUsageRefresh
  }

  private async drainContextUsageRefreshes(): Promise<void> {
    try {
      while (!this.lifecycle.getSnapshot().context.inputClosed && this.contextUsageRefreshRequest) {
        const request = this.contextUsageRefreshRequest
        this.contextUsageRefreshRequest = null
        await this.performContextUsageRefresh(request)
      }
    } finally {
      // Clearing inside the drain closes the old single-flight race: a request
      // queued by agent_end while an earlier stats RPC is in flight is observed
      // by the loop before this promise can become idle.
      this.contextUsageRefresh = null
    }
  }

  private async performContextUsageRefresh(request: ContextUsageRefreshRequest): Promise<void> {
    try {
      const response = await this.request({ type: 'get_session_stats' }, 10_000)
      const usage = isRecord(response.data) ? parseContextUsage(response.data.contextUsage) : null
      const sessionUsage = parseSessionUsage(response.data)
      if (request.generation !== this.contextUsageGeneration || request.sessionId !== this.info.sessionId) return
      if (sessionUsage && !this.lifecycle.getSnapshot().context.inputClosed) {
        this.info.sessionUsage = sessionUsage
        this.emit({ type: 'session_usage', sessionUsage })
      }
      if (usage) this.applyAuthoritativeContextUsage(usage, request.activityTokens)
    } catch { /* older Pi versions may not expose session stats */ }
  }

  private applyAuthoritativeContextUsage(usage: ApexContextUsage, activityTokens?: number): void {
    if (activityTokens !== undefined) {
      const previous = this.authoritativeContextUsage
      const activityDelta = Math.max(0, activityTokens - this.contextUsageActivityBaseline)
      // A message_end event is forwarded just before persistence. If a very
      // fast stats response still reflects the preceding message, keep its
      // activity live and let the guaranteed trailing refresh absorb it.
      const includesActivity = activityDelta === 0
        || previous === undefined
        || previous?.tokens === null
        || usage.tokens === null
        || (previous?.tokens !== undefined && usage.tokens >= previous.tokens + activityDelta)
      if (includesActivity) this.contextUsageActivityBaseline = Math.max(this.contextUsageActivityBaseline, activityTokens)
    }
    this.authoritativeContextUsage = usage
    this.publishLiveContextUsage(true)
  }

  private bakeLiveContextUsage(): void {
    if (!this.authoritativeContextUsage) return
    this.authoritativeContextUsage = withLiveContextUsage(
      this.authoritativeContextUsage,
      this.liveContextUsage.tokens,
      this.contextUsageActivityBaseline,
    )
    this.contextUsageActivityBaseline = this.liveContextUsage.tokens
    this.publishLiveContextUsage(true)
  }

  private publishLiveContextUsage(immediate = false): void {
    const snapshot = this.authoritativeContextUsage
    if (!snapshot) return
    const usage = withLiveContextUsage(snapshot, this.liveContextUsage.tokens, this.contextUsageActivityBaseline)
    const current = this.info.contextUsage
    const changed = !current
      || current.tokens !== usage.tokens
      || current.contextWindow !== usage.contextWindow
      || current.percent !== usage.percent
    this.info.contextUsage = usage
    if (!changed) return

    const elapsed = Date.now() - this.lastContextUsageEmitAt
    if (immediate || elapsed >= 100) {
      this.emitContextUsageNow()
      return
    }
    if (this.contextUsageEmitTimer) return
    this.contextUsageEmitTimer = setTimeout(() => {
      this.contextUsageEmitTimer = null
      this.emitContextUsageNow()
    }, 100 - elapsed)
    this.contextUsageEmitTimer.unref()
  }

  private emitContextUsageNow(): void {
    if (this.contextUsageEmitTimer) {
      clearTimeout(this.contextUsageEmitTimer)
      this.contextUsageEmitTimer = null
    }
    const usage = this.info.contextUsage
    if (!usage || this.lifecycle.getSnapshot().context.inputClosed) return
    this.lastContextUsageEmitAt = Date.now()
    this.emit({ type: 'context_usage', contextUsage: usage })
  }

  private disposeContextUsage(): void {
    if (this.contextUsageEmitTimer) clearTimeout(this.contextUsageEmitTimer)
    this.contextUsageEmitTimer = null
    this.contextUsageRefreshRequest = null
  }

  private sessionFileListener: (path: string | null) => void = () => undefined

  setSessionFileListener(listener: (path: string | null) => void): void { this.sessionFileListener = listener }

  private updateFromState(raw: unknown): void {
    if (!isRecord(raw)) return
    if (typeof raw.sessionId === 'string') {
      if (this.info.sessionId !== undefined && raw.sessionId !== this.info.sessionId) {
        this.liveContextUsage.reset()
        this.contextUsageActivityBaseline = 0
        this.contextUsageGeneration += 1
        this.authoritativeContextUsage = undefined
        delete this.info.contextUsage
        delete this.info.sessionUsage
      }
      this.info.sessionId = raw.sessionId
    }
    // Canonicalize once at the boundary (cached): every later comparison
    // against catalog and validator paths uses the canonical form.
    if (typeof raw.sessionFile === 'string' || raw.sessionFile === null) {
      const path = typeof raw.sessionFile === 'string' ? canonicalSessionPath(raw.sessionFile) : null
      this.sessionFileListener(path)
      if (path) this.info.sessionFile = path
      else delete this.info.sessionFile
    }
    if (typeof raw.isStreaming === 'boolean') this.activity.send({ type: raw.isStreaming ? 'REPORTED_STREAMING' : 'REPORTED_IDLE' })
    if (typeof raw.isCompacting === 'boolean') this.activity.send({ type: raw.isCompacting ? 'REPORTED_COMPACTING' : 'REPORTED_NOT_COMPACTING' })
    if (typeof raw.thinkingLevel === 'string') this.info.thinkingLevel = raw.thinkingLevel
    const reading = this.adapter.readState(raw)
    if (reading.serviceTier) {
      this.info.serviceTier = reading.serviceTier
      this.info.fastModeAvailable = true
      this.requestedServiceTier = reading.serviceTier
    }
    if (reading.contextUsage) {
      // Harnesses that report usage inside get_state feed the same authoritative
      // path as the get_session_stats refresh.
      this.applyAuthoritativeContextUsage(reading.contextUsage)
    }
    const sessionActions = parseSessionActionSnapshot(raw.sessionActions) ?? null
    if (sessionActions) this.info.sessionActions = sessionActions
    if (isRecord(raw.model)) {
      this.info.model = {
        provider: typeof raw.model.provider === 'string' ? raw.model.provider : undefined,
        id: typeof raw.model.id === 'string' ? raw.model.id : undefined,
        name: typeof raw.model.name === 'string' ? raw.model.name : undefined,
      }
    } else if (raw.model === null) this.info.model = null
  }

  private emit(event: RpcObject): void {
    try { this.internalEventListener(event) } catch (error) { console.error('[run-receipts] event handling failed:', error) }
    this.eventForwarder.emit(event)
  }

  private rememberUncertainDelivery(id: string): void {
    this.uncertainDeliveries.add(id)
    if (this.uncertainDeliveries.size <= 64) return
    const oldest = this.uncertainDeliveries.values().next().value
    if (oldest !== undefined) this.uncertainDeliveries.delete(oldest)
  }

  private fail(error: Error): void {
    this.disposeChunkAssemblies()
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error) }
    this.pending.clear()
    this.uncertainDeliveries.clear()
    this.blockingUiRequests.clear()
    this.pendingBytes = 0
  }

  /**
   * True while a dialog may still await the user. Dialogs past their own
   * timeout are dropped, but this check still holds once more so the resumed
   * prompt gets a full deadline.
   */
  private awaitingBlockingUi(): boolean {
    if (this.blockingUiRequests.size === 0) return false
    const now = Date.now()
    for (const [id, expiresAt] of this.blockingUiRequests) if (expiresAt <= now) this.blockingUiRequests.delete(id)
    return true
  }

  /** Dialogs only hold prompt deadlines; with no prompt pending they are stale. */
  private forgetBlockingUiWithoutPrompt(): void {
    if (!this.hasPendingPrompt()) this.blockingUiRequests.clear()
  }

  private hasPendingPrompt(): boolean {
    for (const pending of this.pending.values()) if (pending.command === 'prompt') return true
    return false
  }
}

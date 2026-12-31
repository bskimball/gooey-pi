import { randomUUID } from 'node:crypto'
import type { EffortLevel, Options, PermissionResult, Query, SDKMessage, SDKResultMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type { ApexContextUsage, ApexEventEnvelope, NativePermissionMode, RuntimeInfo } from 'apex-core/types/api'
import { NATIVE_ENGINES } from 'apex-core/native-engines'
import { createActor } from 'xstate'
import { createClaudeTranslation, finishClaudeTools, translateClaudeMessage } from './claude-messages'
import { claudeSessionMachine } from './claudeSessionMachine'
import { MCP_TOOL_TIMEOUT_MS } from './child-environment'
import { readOnlyApex } from './codex-app-server'
import { predictionText } from './prompt-prediction'

export type ClaudeSdk = Pick<typeof import('@anthropic-ai/claude-agent-sdk'), 'query' | 'listSessions' | 'getSessionInfo' | 'getSessionMessages'>
type ApexEvent = ApexEventEnvelope['event']
type ClaudeModels = Awaited<ReturnType<Query['supportedModels']>>
export interface ClaudeImage { data: string; mimeType: string }

const { provider } = NATIVE_ENGINES['claude-agent-sdk']
const OPEN_TIMEOUT_MS = 30_000
const INTERRUPT_TIMEOUT_MS = 10_000
const IDLE_MS = 15 * 60_000
const APPROVAL_DETAIL_LIMIT = 4_000

/**
 * Apex owns delegation, and has no UI for Claude Code's question, plan and worktree prompts.
 * Worktree tools would also move the session out of the workspace the user authorized.
 */
const DISALLOWED_TOOLS = ['Agent', 'Task', 'Workflow', 'AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode', 'EnterWorktree', 'ExitWorktree']

export interface ClaudeSessionOptions {
  sdk: ClaudeSdk
  executable: string
  env: Record<string, string>
  settingSources: Options['settingSources']
  cwd: string
  sessionId: string
  /** The conversation already exists on disk. */
  resume: boolean
  model: string
  thinking?: string
  fast?: boolean
  permissionMode: NativePermissionMode
  instructions: string
  mcp: { url: string; token: string }
  /** Servers the Apex MCP hub already offers. */
  hubServers: readonly string[]
  predictions?: () => boolean
  onEvent: (event: ApexEvent) => void
  idleMs?: number
}

export function claudeEffort(level: string | undefined): EffortLevel | undefined {
  switch (level) {
    case 'off': case 'minimal': case 'low': return 'low'
    case 'medium': case 'high': case 'xhigh': case 'max': return level
    default: return undefined
  }
}

/** The SDK reads prompts from an async iterable that stays open for the life of the process. */
export class PromptStream implements AsyncIterable<SDKUserMessage> {
  private readonly pending: SDKUserMessage[] = []
  private wake?: () => void
  private ended = false

  push(message: SDKUserMessage) { this.pending.push(message); this.wake?.() }
  end() { this.ended = true; this.wake?.() }

  async *[Symbol.asyncIterator]() {
    for (;;) {
      const next = this.pending.shift()
      if (next) yield next
      else if (this.ended) return
      else await new Promise<void>((resolve) => { this.wake = resolve })
    }
  }
}

interface ClaudeProcess { query: Query; prompts: PromptStream; done: Promise<void>; stderr: { tail: string }; predictions: boolean; hasCanUseTool: boolean }

function userMessage(text: string, images: readonly ClaudeImage[] = [], priority?: SDKUserMessage['priority']): SDKUserMessage & { uuid: string } {
  type Content = Exclude<SDKUserMessage['message']['content'], string>
  type MediaType = Extract<Extract<Content[number], { type: 'image' }>['source'], { type: 'base64' }>['media_type']
  const content: Content = [
    ...images.map(({ data, mimeType }) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: mimeType as MediaType, data } })),
    ...(text ? [{ type: 'text' as const, text }] : []),
  ]
  return { type: 'user', uuid: randomUUID(), parent_tool_use_id: null, message: { role: 'user', content: images.length ? content : text }, ...(priority ? { priority } : {}) }
}

function approvalDetail(input: Record<string, unknown>, cwd: string): string {
  const detail = typeof input.command === 'string' ? input.command : JSON.stringify(input, null, 2)
  const shown = detail.length > APPROVAL_DETAIL_LIMIT ? `${detail.slice(0, APPROVAL_DETAIL_LIMIT)}\n… ${detail.length - APPROVAL_DETAIL_LIMIT} more characters not shown` : detail
  return `${shown}\n${cwd}`
}

export const withTimeout = async <T>(work: Promise<T>, ms: number, message: string): Promise<T> => {
  // Prevent an unhandled rejection if `work` fails after the timeout settles the race.
  work.catch(() => undefined)
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms) })])
  } finally { clearTimeout(timer) }
}

/** One Claude conversation. Its process starts on demand and is let go when idle; `resume` brings it back. */
export class ClaudeSession {
  readonly runtimeId: string
  private readonly lifecycle = createActor(claudeSessionMachine)
  private readonly dialogs = new Map<string, (approved: boolean) => void>()
  /** Messages Claude holds, by uuid, until a turn takes them. */
  private readonly sent = new Map<string, 'queued' | 'started'>()
  /** Steers that outlived an interrupt. Their turns must not run. */
  private readonly doomed = new Set<string>()
  private followUps: SDKUserMessage[] = []
  private translation = createClaudeTranslation()
  private process?: ClaudeProcess
  private opening?: Promise<ClaudeProcess>
  private models: ClaudeModels = []
  /** The user's own slash commands and skills. */
  commands: Array<{ name: string; description: string }> = []
  private contextUsage?: ApexContextUsage
  private persisted: boolean
  private backgroundTasks = 0
  private idleTimer?: ReturnType<typeof setTimeout>
  private settled: Array<() => void> = []

  constructor(private readonly options: ClaudeSessionOptions) {
    this.runtimeId = `${provider}:${options.sessionId}`
    this.persisted = options.resume
    this.lifecycle.start()
  }

  get cwd() { return this.options.cwd }
  get lastError() { return this.lifecycle.getSnapshot().context.lastError }
  get streaming() { return this.is('running') || this.is('aborting') }

  private get predictions() { return this.options.predictions?.() ?? false }

  private is(state: 'idle' | 'running' | 'aborting' | 'closed') { return this.lifecycle.getSnapshot().value === state }

  info(): RuntimeInfo {
    const { model, sessionId, cwd, permissionMode, thinking } = this.options
    const entry = this.models.find(({ value }) => value === model)
    return {
      runtimeId: this.runtimeId, harness: 'native', sessionId, cwd, permissionMode, isStreaming: this.streaming,
      model: { provider, id: model, name: entry?.displayName ?? model },
      thinkingLevel: thinking, availableThinkingLevels: [...entry?.supportedEffortLevels ?? []],
      imageInputSupported: true, fastModeSupported: entry?.supportsFastMode === true, contextUsage: this.contextUsage,
    }
  }

  open(): Promise<ClaudeProcess> {
    if (this.is('closed')) return Promise.reject(new Error('Claude session is closed'))
    if (this.opening) return this.opening
    if (this.process) return Promise.resolve(this.process)
    this.opening = this.launch().finally(() => { this.opening = undefined })
    return this.opening
  }

  private async launch(): Promise<ClaudeProcess> {
    const { sdk, cwd, sessionId, model, thinking, fast, permissionMode, mcp, hubServers } = this.options
    const prompts = new PromptStream()
    const stderr = { tail: '' }
    const effort = claudeEffort(thinking)
    const predictions = this.predictions
    const hasCanUseTool = permissionMode === 'supervised'
    const query = sdk.query({
      prompt: prompts,
      options: {
        cwd, model, env: this.options.env, pathToClaudeCodeExecutable: this.options.executable,
        ...(this.persisted ? { resume: sessionId } : { sessionId }),
        ...(effort ? { effort } : {}),
        thinking: { type: 'adaptive', display: 'summarized' },
        systemPrompt: { type: 'preset', preset: 'claude_code', append: this.options.instructions },
        settingSources: this.options.settingSources,
        // Over stdin: the default puts settings on a command line other users of the machine can read.
        settingsDelivery: 'initialize',
        settings: {
          ...(fast !== undefined ? { fastMode: fast } : {}),
          deniedMcpServers: hubServers.filter((name) => name !== 'apex').map((serverName) => ({ serverName })),
        },
        mcpServers: { apex: { type: 'http', url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` }, timeout: MCP_TOOL_TIMEOUT_MS } },
        disallowedTools: DISALLOWED_TOOLS,
        // The flag only permits switching to full access later; the mode decides.
        permissionMode: permissionMode === 'full' ? 'bypassPermissions' : 'default',
        allowDangerouslySkipPermissions: true,
        ...(hasCanUseTool && { canUseTool: (name, input, context) => this.approve(name, input, context) }),
        includePartialMessages: true,
        promptSuggestions: predictions,
        stderr: (data) => { stderr.tail = (stderr.tail + data).slice(-2_000) },
      },
    })
    const child: ClaudeProcess = { query, prompts, stderr, predictions, hasCanUseTool, done: Promise.resolve() }
    child.done = this.pump(child)
    try {
      const exited = child.done.then(() => { throw new Error(this.exitMessage(child)) })
      exited.catch(() => undefined)
      const { models, commands } = await withTimeout(Promise.race([query.initializationResult(), exited]), OPEN_TIMEOUT_MS, 'Claude Code did not start in time')
      if (this.is('closed')) throw new Error('Claude session is closed')
      this.models = models
      this.commands = commands.filter(({ builtin }) => !builtin).map(({ name, description }) => ({ name, description }))
      this.process = child
      return child
    } catch (error) {
      this.release(child)
      throw error
    }
  }

  private exitMessage(child: ClaudeProcess) {
    const detail = child.stderr.tail.trim().split('\n').at(-1)?.trim() || 'Claude Code exited unexpectedly'
    return /unknown option/i.test(detail) ? 'This version of Claude Code is too old for Apex. Run `claude update`, then try again.' : detail
  }

  private release(child: ClaudeProcess) {
    if (this.process === child) {
      this.process = undefined
      this.sent.clear()
      this.doomed.clear()
      this.backgroundTasks = 0
    }
    child.prompts.end()
    child.query.close()
  }

  /** Claude Code takes the predictions switch only at launch, so a change needs a new process, which resumes the conversation. */
  private releaseOutdated() {
    const child = this.process
    if (!child || child.predictions === this.predictions) return
    // Closing the process would also stop background tasks and drop messages it still holds.
    if (!this.backgroundTasks && !this.doomed.size && !this.sent.size) this.release(child)
  }

  private async pump(child: ClaudeProcess) {
    let failure: string | undefined
    try {
      for await (const message of child.query) if (this.process === child || this.opening) this.receive(message)
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error)
    }
    if (this.process !== child) return
    this.release(child)
    // The conversation is on disk, so the next prompt resumes it in a new process.
    if (this.streaming) this.endTurn({ error: child.stderr.tail.trim() ? this.exitMessage(child) : failure ?? this.exitMessage(child) })
  }

  private receive(raw: SDKMessage | { type: 'command_lifecycle'; command_uuid?: unknown; state?: unknown }) {
    if (raw.type === 'command_lifecycle') return this.trackMessage(raw.command_uuid, raw.state)
    if (raw.type === 'system' && raw.subtype === 'init') {
      this.persisted = true
      if (this.is('idle') && !this.doomed.size) this.beginTurn()
    } else if (raw.type === 'system' && raw.subtype === 'background_tasks_changed') this.backgroundTasks = raw.tasks.length
    else if (raw.type === 'result') this.finishTurn(raw)
    else if (raw.type === 'prompt_suggestion') {
      const text = this.is('idle') && this.predictions ? predictionText(raw.suggestion) : undefined
      if (text) this.options.onEvent({ type: 'prompt_prediction', text })
    } else if (this.is('running')) for (const event of translateClaudeMessage(raw, this.translation)) this.options.onEvent(event)
  }

  private trackMessage(uuid: unknown, state: unknown) {
    if (typeof uuid !== 'string') return
    if (state === 'started' && this.doomed.has(uuid)) void this.process?.query.interrupt().catch(() => undefined)
    if (state === 'completed' || state === 'cancelled') {
      this.sent.delete(uuid)
      this.doomed.delete(uuid)
    } else if (state === 'started' && this.sent.has(uuid)) this.sent.set(uuid, 'started')
  }

  private beginTurn() {
    clearTimeout(this.idleTimer)
    this.translation = createClaudeTranslation()
    this.lifecycle.send({ type: 'RUN' })
    this.options.onEvent({ type: 'agent_start' })
    this.options.onEvent({ type: 'turn_start' })
  }

  private send(message: SDKUserMessage & { uuid?: string }, child = this.process) {
    if (message.uuid) this.sent.set(message.uuid, 'queued')
    child?.prompts.push(message)
  }

  private finishTurn(result: SDKResultMessage) {
    for (const [uuid, state] of this.sent) if (state === 'started') this.sent.delete(uuid)
    if (this.is('aborting')) return this.endTurn({ aborted: true })
    if (!this.is('running')) return
    const failed = result.is_error || result.subtype !== 'success'
    if (failed) {
      const detail = result.subtype === 'success' ? result.result : result.errors.join('\n')
      this.followUps = []
      return this.endTurn({ error: /\/login|authenticat|not logged in/i.test(detail) ? 'Claude Code is not signed in, or its sign-in expired. Run `claude auth login` in a terminal, then try again.' : detail || 'Claude could not finish this turn' })
    }
    // A steer that found no tool call to ride on, or a follow-up, continues the same run.
    const next = this.followUps.shift()
    if (next || this.sent.size) {
      this.emitAll(finishClaudeTools(this.translation))
      this.options.onEvent({ type: 'message_end', message: { role: 'assistant', stopReason: result.stop_reason ?? 'end_turn' }, usage: result.usage })
      this.translation = createClaudeTranslation()
      if (next) this.send(next)
      return
    }
    this.endTurn({ stopReason: result.stop_reason ?? 'end_turn', usage: result.usage })
  }

  private emitAll(events: readonly ApexEvent[]) { for (const event of events) this.options.onEvent(event) }

  private endTurn({ stopReason = 'end_turn', usage, error, aborted }: { stopReason?: string; usage?: unknown; error?: string; aborted?: boolean }) {
    const reason = aborted ? 'aborted' : error ? 'error' : stopReason
    this.denyDialogs()
    this.emitAll(finishClaudeTools(this.translation))
    this.lifecycle.send({ type: 'SETTLED', ...(error && !aborted ? { error } : {}) })
    const errorMessage = aborted ? {} : error ? { errorMessage: error } : {}
    this.options.onEvent({ type: 'message_end', message: { role: 'assistant', stopReason: reason, ...errorMessage }, ...(usage ? { usage } : {}) })
    this.options.onEvent({ type: 'agent_end', stopReason: reason, ...errorMessage })
    for (const resolve of this.settled.splice(0)) resolve()
    void this.refreshContextUsage()
    this.scheduleIdle()
  }

  private async refreshContextUsage() {
    try {
      const usage = await this.process?.query.getContextUsage({ detail: 'summary' })
      if (!usage || this.is('closed')) return
      const tokens = usage.totalTokens, contextWindow = usage.maxTokens
      const percent = contextWindow > 0 ? Math.min(100, Math.round((tokens / contextWindow) * 1000) / 10) : null
      this.contextUsage = { tokens, contextWindow, percent }
      this.options.onEvent({ type: 'context_usage', tokens, contextWindow, percent, contextUsage: this.contextUsage })
    } catch { /* The meter keeps its last value. */ }
  }

  private scheduleIdle() {
    clearTimeout(this.idleTimer)
    if (this.is('closed')) return
    this.idleTimer = setTimeout(() => {
      // Closing the process would kill a dev server or watcher Claude left running.
      if (this.backgroundTasks || this.doomed.size || this.sent.size) return this.scheduleIdle()
      if (this.is('idle') && this.process) this.release(this.process)
    }, this.options.idleMs ?? IDLE_MS)
    this.idleTimer.unref?.()
  }

  async prompt(text: string, images?: readonly ClaudeImage[]) {
    if (!this.is('idle')) throw new Error('Claude is already working on a turn')
    // Claimed before the process is up, so a second prompt cannot slip in while it starts.
    this.releaseOutdated()
    this.beginTurn()
    let child: ClaudeProcess
    try {
      child = await this.open()
      if (this.options.permissionMode === 'supervised' && !child.hasCanUseTool) {
        if (this.process === child) this.release(child)
        child = await this.open()
      }
    } catch (error) {
      if (!this.is('closed')) this.endTurn(this.is('aborting') ? { aborted: true } : { error: error instanceof Error ? error.message : String(error) })
      throw error
    }
    if (this.is('running')) this.send(userMessage(text, images), child)
    else if (this.is('aborting')) this.endTurn({ aborted: true })
    return { accepted: true }
  }

  steer(text: string, images?: readonly ClaudeImage[]) {
    if (!this.is('running') || !this.process) return { accepted: false }
    this.send(userMessage(text, images, 'next'))
    return { accepted: true }
  }

  async followUp(text: string, images?: readonly ClaudeImage[]) {
    if (this.is('idle')) return this.prompt(text, images)
    if (!this.is('running')) return { accepted: false }
    this.followUps.push(userMessage(text, images))
    return { accepted: true }
  }

  async abort(waitForEnd = false) {
    if (!this.is('running')) return
    const ended = new Promise<void>((resolve) => { this.settled.push(resolve) })
    this.lifecycle.send({ type: 'ABORT' })
    this.followUps = []
    this.denyDialogs()
    this.emitAll(finishClaudeTools(this.translation))
    const child = this.process
    // Without a process the prompt has not been sent yet, and `prompt` ends the turn itself.
    if (child) {
      const interrupted = async () => {
        const receipt = await child.query.interrupt()
        for (const uuid of receipt?.still_queued ?? []) if (this.sent.has(uuid)) this.doomed.add(uuid)
        await ended
      }
      const stopped = withTimeout(interrupted(), INTERRUPT_TIMEOUT_MS, 'Claude did not stop in time').catch(() => {
        // A new process resumes the conversation, so a wedged one can simply go.
        this.release(child)
        if (this.is('aborting')) this.endTurn({ aborted: true })
      })
      if (waitForEnd) await stopped
    } else if (waitForEnd) await ended
  }

  async setModel(model: string) {
    await this.process?.query.setModel(model)
    this.options.model = model
  }

  async setThinking(level: string) {
    await this.process?.query.applyFlagSettings({ effortLevel: claudeEffort(level) ?? null })
    this.options.thinking = level
  }

  async setFast(fast: boolean) {
    await this.process?.query.applyFlagSettings({ fastMode: fast })
    this.options.fast = fast
  }

  async setPermissionMode(mode: NativePermissionMode) {
    // The SDK only accepts the approval callback at launch.
    if (mode === 'supervised' && this.streaming && !this.process?.hasCanUseTool) {
      throw new Error('Wait for the Claude turn to finish before switching to supervised mode')
    }
    // Await the same promise as prompt() so a later prompt cannot overtake this switch.
    if (this.opening) {
      try { await this.opening } catch { /* The next launch still needs the requested mode. */ }
    }
    if (this.process && mode === 'supervised' && !this.process.hasCanUseTool) {
      this.release(this.process)
    } else if (this.process) {
      await this.process.query.setPermissionMode(mode === 'full' ? 'bypassPermissions' : 'default')
    }
    this.options.permissionMode = mode
  }

  /** Claude asks only when its own rules and the current mode leave the call undecided. */
  private approve(name: string, input: Record<string, unknown>, { signal, displayName, decisionReason }: { signal: AbortSignal; displayName?: string; decisionReason?: string }): Promise<PermissionResult> {
    const apexTool = /^mcp__apex__(.+)$/.exec(name)?.[1]
    if (apexTool && readOnlyApex.has(apexTool)) return Promise.resolve({ behavior: 'allow', updatedInput: input })
    if (!this.is('running') || signal.aborted) return Promise.resolve({ behavior: 'deny', message: 'The turn was stopped' })
    const id = randomUUID()
    return new Promise((resolve) => {
      const settle = (approved: boolean) => {
        if (!this.dialogs.delete(id)) return
        signal.removeEventListener('abort', deny)
        this.options.onEvent({ type: 'extension_ui_resolved', id })
        resolve(approved ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'The user declined this action' })
      }
      const deny = () => settle(false)
      this.dialogs.set(id, settle)
      signal.addEventListener('abort', deny, { once: true })
      const message = [approvalDetail(input, this.options.cwd), decisionReason].filter(Boolean).join('\n')
      this.options.onEvent({ type: 'extension_ui_request', method: 'confirm', id, title: `Allow ${displayName || name}?`, message })
    })
  }

  respond(id: string, approved: boolean): boolean {
    const settle = this.dialogs.get(id)
    settle?.(approved)
    return Boolean(settle)
  }

  private denyDialogs() { for (const settle of [...this.dialogs.values()]) settle(false) }

  async close() {
    if (this.is('closed')) return
    clearTimeout(this.idleTimer)
    const child = this.process
    this.denyDialogs()
    this.lifecycle.send({ type: 'CLOSE' })
    for (const resolve of this.settled.splice(0)) resolve()
    if (!child) return
    this.release(child)
    await withTimeout(child.done, 2_000, 'Claude did not exit in time').catch(() => undefined)
  }
}

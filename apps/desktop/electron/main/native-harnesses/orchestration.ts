import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { ApexEventEnvelope, ApexModelCatalog, NativeExternalEngineId as Engine, RuntimeInfo } from 'apex-core/types/api'
import * as S from 'effect/Schema'
import { createActor, createMachine } from 'xstate'

export function buildNativeOrchestrationInstructions(engine: Engine, options?: { isSubagent?: boolean }): string {
  const computerUse = engine === 'codex-app-server' ? 'Use native Computer Use first. Only use the computer-use MCP server if Apex exposes it as a fallback. Never switch tools to bypass a denial.\n' : ''
  if (options?.isSubagent) return computerUse + 'You are a delegated sub-agent working on a bounded task for a parent session. Do the work yourself; do not start further sub-agents unless your task explicitly requires it. For Design artboards, write HTML files and relative assets inside .apex/designs/<slug>/. Return a concise, evidence-backed report.'
  const codex = engine === 'codex-app-server'
  return `${computerUse}Ordinary coding needs no orchestration. For same-engine, same-model delegation without isolation, prefer ${codex ? 'spawn_agent' : 'start_subagent'} for native caching and allowance.
For another model, provider or isolated worktree, always call apex_orchestrator_capabilities first (once per thread). Never guess or substitute models; report unavailable ones. Use apex_delegate_task with exact model key, task, optional role, thinking (match requested reasoning to live levels), isolation (shared/worktree), wait (default true).
For parallel tasks use wait:false then apex_task_wait with taskId or taskIds. Never poll with sleep or apex_task_status. Stop unused tasks with apex_task_cancel.
For MCP server add/update/test/enable/disable/remove, call apex_mcp_manage directly (stdio or Streamable HTTP; global by default, project for project-only). Ask only for missing URL, command or key. Discover and use global/project MCP Hub tools via apex_mcp_search → apex_mcp_describe → apex_mcp_call.
- For visual designs, prototypes or artboards, use apex_design_list to find the workspace root. Keep HTML artboards (<meta name="apex-artboard" content="WxH" data-label="Label">, :root tokens) and relative assets together in one .apex/designs/<slug>/ folder. Call apex_design_open when asked to show the Design tab. Use apex_design_status for selection and pins, apex_design_export for HTML/PNG/PDF, apex_design_clear_pins to clear feedback and apex_design_close to close the view.
- Use apex_browser_* to inspect and interact with Apex Browser and Preview tabs, apex_terminal_read for the active terminal, and apex_desktop_ui_get / apex_desktop_ui_set for Apex layout and tabs.`
}

export function nativeCapabilities({ providers, models }: ApexModelCatalog) {
  return { providers: providers.map(({ id, name }) => ({
    id, name, models: models.filter((m) => m.provider === id).map((m) => ({
      key: m.key, name: m.name, thinkingLevels: Array.from<string>(m.availableThinkingLevels), fastModeSupported: m.fastModeSupported,
    })),
  })) }
}

export class NativeToolError extends Error {}

type Parent = { cwd: string; runtimeId?: string; threadFile?: string; engine: Engine; permissionMode?: 'full' | 'supervised' }
export const timeoutSec = S.optional(S.Finite.check(S.isGreaterThanOrEqualTo(0)))
export const delegationArgs = S.Struct({
  model: S.optional(S.NonEmptyString), provider: S.optional(S.Literals(['codex', 'antigravity'])),
  task: S.NonEmptyString, role: S.optional(S.NonEmptyString), thinking: S.optional(S.NonEmptyString),
  isolation: S.optional(S.Literals(['shared', 'worktree'])), wait: S.optional(S.Boolean), timeoutSec,
})

interface Dependencies {
  getCapabilities(): Promise<ReturnType<typeof nativeCapabilities>>
  startChild(options: { permissionMode?: 'full' | 'supervised'; cwd: string; threadFile?: string; engine: Engine; model?: string; thinking?: string; parentRuntimeId?: string; parentTurnId?: string }): Promise<RuntimeInfo>
  sendPrompt(runtimeId: string, message: string): Promise<unknown>
  sendCommand?(runtimeId: string, command: { type: 'steer' | 'prompt'; message: string }): Promise<unknown>
  stopChild(runtimeId: string): Promise<void>
  subscribeEvents(listener: (envelope: ApexEventEnvelope) => void): () => void
  createWorktree?(repoCwd: string, taskId: string): Promise<string>
  removeWorktree?(repoCwd: string, worktreePath: string): Promise<void>
}

export interface NativeMcpOrchestrator {
  capabilities(): Promise<ReturnType<typeof nativeCapabilities>>
  delegate(parent: Parent, input: typeof delegationArgs.Type): Promise<unknown>
  status(taskId: string, parent?: Parent): unknown
  wait(taskIds: string[], timeoutSec?: number, parent?: Parent): Promise<unknown>
  cancel(taskId: string, parent?: Parent): Promise<unknown>
}

const exec = promisify(execFile)
function git(cwd: string, args: string[]) {
  return exec('git', ['-c', `core.hooksPath=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`,
    '-c', 'core.fsmonitor=false', '-c', 'credential.helper=', '-c', 'protocol.ext.allow=never', ...args], {
    cwd, windowsHide: true, timeout: 30_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  })
}

async function validateTree(path: string) {
  if (dirname(path) !== await realpath(tmpdir()) || !/^apex-native-wt-ntask_[a-f0-9-]{12}-\w{6}$/.test(basename(path)) || await realpath(path) !== path) {
    throw new NativeToolError('Invalid isolated worktree path.')
  }
}

async function createWorktree(cwd: string, id: string) {
  const path = await mkdtemp(join(await realpath(tmpdir()), `apex-native-wt-${id}-`))
  try {
    await validateTree(path)
    await git(cwd, ['worktree', 'add', '--detach', path, 'HEAD'])
    await validateTree(path)
    return path
  } catch {
    await rmdir(path).catch(() => undefined)
    throw new NativeToolError('Could not create an isolated worktree. Use a Git repository with a committed HEAD.')
  }
}

async function removeWorktree(cwd: string, path: string) {
  // Preserve detached commits, ignored files and edits. Never force removal.
  await validateTree(path)
  const head = (cwd: string) => git(cwd, ['rev-parse', 'HEAD']).then(({ stdout }) => stdout)
  if (await head(cwd) !== await head(path)) return
  if ((await git(path, ['status', '--porcelain', '--ignored'])).stdout) return
  await validateTree(path)
  await git(cwd, ['worktree', 'remove', path])
}

const lifecycle = createMachine({
  initial: 'running',
  states: {
    running: { on: { complete: 'completed', fail: 'failed', cancel: 'cancelled' } },
    completed: { type: 'final' }, failed: { type: 'final' }, cancelled: { type: 'final' },
  },
})
const next = 'Use apex_task_wait with this taskId when you need the result.'
const delta = S.is(S.Struct({ type: S.Literal('text_delta'), delta: S.String }))
const assistant = S.is(S.Struct({ role: S.Literal('assistant'), content: S.optional(S.Unknown), stopReason: S.optional(S.String), errorMessage: S.optional(S.String) }))
const text = S.is(S.Struct({ type: S.Literal('text'), text: S.String }))
const rejected = S.is(S.Struct({ success: S.Literal(false) }))

class ChildTask {
  readonly actor = createActor(lifecycle).start()
  readonly startedAt = Date.now()
  readonly done = new Promise<void>((resolve) => this.actor.subscribe({ complete: resolve }))
  readonly parentRuntimeId?: string
  readonly parentThreadFile?: string
  readonly engine: Engine
  cwd: string
  model?: string
  thinking?: string
  childRuntimeId?: string
  childThreadFile?: string
  report = ''
  error?: string
  endedAt?: number
  unsubscribe?: () => void
  startup?: Promise<void>
  stopping?: Promise<void>

  constructor(readonly taskId: string, readonly parent: Parent, readonly input: typeof delegationArgs.Type) {
    this.cwd = parent.cwd
    this.model = input.model
    this.thinking = input.thinking
    this.parentRuntimeId = parent.runtimeId
    this.parentThreadFile = parent.threadFile
    this.engine = input.model?.startsWith('antigravity/') || input.provider === 'antigravity' ? 'antigravity-acp'
      : input.model?.startsWith('codex/') || input.provider === 'codex' ? 'codex-app-server' : parent.engine
  }

  get running() { return this.actor.getSnapshot().matches('running') }

  snapshot() {
    const { taskId, engine, cwd, childThreadFile, report, error, model, thinking, input: { role } } = this
    return { taskId, status: this.actor.getSnapshot().value, engine, model, thinking, role, cwd, childThreadFile,
      elapsedMs: (this.endedAt ?? Date.now()) - this.startedAt, report, error }
  }

  finish(type: 'complete' | 'fail' | 'cancel', error?: string) {
    if (!this.running) return
    this.endedAt = Date.now()
    this.error = error ?? this.error
    this.unsubscribe?.()
    this.actor.send({ type })
  }

  receive = ({ runtimeId, event }: ApexEventEnvelope) => {
    if (runtimeId !== this.childRuntimeId || !this.running) return
    const { type, message, assistantMessageEvent } = event
    const chunk = type === 'message_update' ? assistantMessageEvent : event
    if (delta(chunk)) this.report += chunk.delta
    if (type === 'message_end' && assistant(message)) {
      const content = message.content
      const final = typeof content === 'string' ? content : Array.isArray(content) ? content.filter(text).map((part) => part.text).join('') : ''
      if (final) this.report = final
      if (message.stopReason === 'error' || message.errorMessage) this.error = message.errorMessage || 'Child turn failed.'
    }
    if (type === 'error' || (type === 'agent_end' && (event.error || event.stopReason === 'error'))) {
      this.error = (typeof event.error === 'string' && event.error) || this.error || 'Child turn failed.'
    }
    if (type === 'agent_end') this.finish(this.error ? 'fail' : 'complete')
    if (type === 'runtime_exit') this.finish('fail', this.error ?? 'Child runtime exited before completing the task.')
  }
}

export class NativeDelegationRegistry implements NativeMcpOrchestrator {
  private readonly completed = new Set<string>()
  private disposed = false
  private readonly tasks = new Map<string, ChildTask>()
  private readonly trees = new Map<string, string>()

  constructor(private readonly deps: Dependencies) {}

  capabilities() { return this.deps.getCapabilities() }

  private lookup(id: string, parent?: Parent) {
    const task = this.tasks.get(id)
    if (!task || (parent && (!parent.threadFile || task.parentThreadFile !== parent.threadFile))) throw new NativeToolError('Unknown taskId for this session.')
    return task
  }

  private async launch(task: ChildTask, followUp?: string) {
    const { input, engine, parentRuntimeId } = task
    if (!task.childThreadFile && input.isolation === 'worktree') {
      task.cwd = await (this.deps.createWorktree ?? createWorktree)(task.parent.cwd, task.taskId)
      this.trees.set(task.cwd, task.parent.cwd)
    }
    if (!task.running) return
    const child = await this.deps.startChild({ permissionMode: task.parent.permissionMode, cwd: task.cwd, engine, model: task.model, thinking: task.thinking, parentRuntimeId, threadFile: task.childThreadFile })
    task.model ??= child.model?.id
    task.thinking ??= child.thinkingLevel
    task.childRuntimeId = child.runtimeId
    task.childThreadFile ??= child.sessionFile
    if (!task.running) return
    task.unsubscribe = this.deps.subscribeEvents(task.receive)
    const prompt = followUp ?? (input.role ? `Role: ${input.role}\n\n${input.task}` : input.task)
    // ACP resolves the prompt RPC only after agent_end. Never block async delegation on it.
    void this.deps.sendPrompt(child.runtimeId, prompt).then((reply) => {
      if (rejected(reply)) task.finish('fail', 'Child rejected the prompt.')
    }).catch(() => task.finish('fail', 'Child prompt failed.'))
  }

  private normalizeThinking(rawThinking: string | undefined, supported?: readonly string[]): string | undefined {
    const raw = rawThinking?.trim().toLowerCase()
    if (!raw) return undefined
    const alias =
      raw === 'none' || raw === 'disabled' ? 'off'
        : raw === 'extra high' || raw === 'extra_high' || raw === 'extra-high' || raw === 'x-high' ? 'xhigh'
          : raw === 'med' ? 'medium'
            : raw
    if (!supported?.length) return alias
    const exact = supported.find((level) => level.toLowerCase() === alias)
    if (exact) return exact
    if (alias === 'max' || alias === 'maximum' || alias === 'highest') {
      return supported[supported.length - 1]
    }
    throw new NativeToolError(
      `Unsupported thinking level "${rawThinking}". Supported levels for this model: ${supported.join(', ')}.`,
    )
  }

  private async resolveInput(input: typeof delegationArgs.Type): Promise<typeof delegationArgs.Type> {
    if (!input.model) {
      return input.thinking ? { ...input, thinking: this.normalizeThinking(input.thinking) } : input
    }
    const caps = await this.deps.getCapabilities().catch(() => ({ providers: [] }))
    const all = caps.providers.flatMap((provider) =>
      provider.models.map((model) => ({ providerId: provider.id, key: model.key, name: model.name, thinkingLevels: model.thinkingLevels })),
    )
    if (!all.length) {
      return input.thinking ? { ...input, thinking: this.normalizeThinking(input.thinking) } : input
    }
    const requested = input.model.trim()
    const lower = requested.toLowerCase()
    const finish = (matched: (typeof all)[number]) => ({
      ...input,
      model: matched.key,
      ...(input.thinking ? { thinking: this.normalizeThinking(input.thinking, matched.thinkingLevels) } : {}),
    })
    const exactKey = all.find((m) => m.key.toLowerCase() === lower)
    if (exactKey) return finish(exactKey)
    if (!requested.includes('/')) {
      const byId = all.filter((m) => m.key.slice(m.key.indexOf('/') + 1).toLowerCase() === lower)
      if (byId.length === 1) return finish(byId[0]!)
      const byToken = all.filter((m) => m.key.toLowerCase().includes(lower) || m.name.toLowerCase().includes(lower))
      if (byToken.length === 1) return finish(byToken[0]!)
      if (byToken.length > 1) {
        throw new NativeToolError(`Ambiguous model "${requested}". Matching keys: ${byToken.map((m) => m.key).join(', ')}.`)
      }
    }
    throw new NativeToolError(
      `Unknown model "${requested}". Call apex_orchestrator_capabilities and use an exact key: ${all.map((m) => m.key).join(', ')}.`,
    )
  }

  async delegate(parent: Parent, rawInput: typeof delegationArgs.Type) {
    if (this.disposed) throw new NativeToolError('Delegation is shutting down.')
    const input = await this.resolveInput(rawInput)
    const task = new ChildTask(`ntask_${randomUUID().slice(0, 12)}`, parent, input)
    await this.run(task)
    if (input.wait !== false) await this.wait([task.taskId], input.timeoutSec)
    if (!task.running) return task.snapshot()
    const { taskId, engine, childThreadFile, cwd } = task
    return { taskId, engine, childThreadFile, cwd, model: task.model, thinking: task.thinking, role: input.role, status: 'running', next,
      ...(input.wait !== false ? { timedOut: true } : {}) }
  }

  private async run(task: ChildTask, followUp?: string) {
    const { parent } = task
    this.completed.delete(task.taskId)
    this.tasks.set(task.taskId, task)
    task.startup = this.launch(task, followUp)
    task.stopping = task.done.then(async () => {
      this.completed.add(task.taskId)
      for (const id of this.completed) {
        if (this.completed.size <= 200) break
        this.completed.delete(id)
        this.tasks.delete(id)
      }
      await task.startup?.catch(() => undefined)
      if (task.childRuntimeId) await this.deps.stopChild(task.childRuntimeId)
    }).catch(() => process.emitWarning('Could not stop a native child runtime.'))
    try {
      await task.startup
    } catch (error) {
      task.finish('fail', 'Could not start child runtime.')
      if (!task.childThreadFile && !task.childRuntimeId && this.trees.delete(task.cwd)) {
        await (this.deps.removeWorktree ?? removeWorktree)(parent.cwd, task.cwd).catch(() => this.trees.set(task.cwd, parent.cwd))
      }
      throw error
    }
  }

  async sendMessage(taskId: string, message: string, scope?: { parentThreadFile?: string; childThreadFile?: string; permissionMode?: 'full' | 'supervised' }): Promise<{ ok: boolean; status: string; error?: string }> {
    const task = this.tasks.get(taskId)
    if (!task || this.disposed || (scope?.parentThreadFile !== undefined && scope.parentThreadFile !== task.parentThreadFile) ||
      (scope?.childThreadFile !== undefined && scope.childThreadFile !== task.childThreadFile)) return { ok: false, status: 'not_found', error: 'Unknown delegated task.' }
    try {
      if (task.running) {
        await task.startup
        if (task.running && task.childRuntimeId) {
          const id = task.childRuntimeId
          const result = await this.deps.sendCommand?.(id, { type: 'steer', message }).catch(error => {
            if (error instanceof Error && /no active .*turn|idle/i.test(error.message)) return { accepted: false }
            throw error
          })
          if (!this.deps.sendCommand || S.is(S.Struct({ accepted: S.Literal(false) }))(result) || rejected(result)) {
            if (rejected(await this.deps.sendPrompt(id, message))) throw new NativeToolError('Child rejected the prompt.')
          }
          return { ok: true, status: 'steered' }
        }
      }
      if (!task.childThreadFile) throw new NativeToolError('No child thread to resume.')
      await task.stopping
      if (this.disposed || this.tasks.get(taskId) !== task) throw new NativeToolError('Task is no longer available.')
      const resumedParent = scope?.permissionMode ? { ...task.parent, permissionMode: scope.permissionMode } : task.parent
      const resumed = new ChildTask(taskId, resumedParent, task.input)
      resumed.cwd = task.cwd
      resumed.model = task.model
      resumed.childThreadFile = task.childThreadFile
      await this.run(resumed, message)
      await resumed.stopping
      if (!resumed.actor.getSnapshot().matches('completed')) return { ok: false, status: String(resumed.snapshot().status), error: resumed.error }
      return { ok: true, status: 'sent' }
    } catch (error) {
      return { ok: false, status: 'failed', error: error instanceof Error ? error.message : 'Could not message child.' }
    }
  }

  status(taskId: string, parent?: Parent) { return this.lookup(taskId, parent).snapshot() }

  async wait(taskIds: string[], seconds = 300, parent?: Parent) {
    if (!taskIds.length) throw new NativeToolError('Provide taskId or taskIds.')
    const tasks = [...new Set(taskIds)].map((id) => this.lookup(id, parent))
    if (tasks.every((task) => task.running)) {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([...tasks.map((task) => task.done), new Promise<void>((resolve) => {
          timer = setTimeout(resolve, Math.min(seconds, 900) * 1000)
        })])
      } finally { clearTimeout(timer) }
    }
    return { settled: tasks.filter((task) => !task.running).map((task) => task.snapshot()),
      stillRunning: tasks.filter((task) => task.running).map((task) => task.taskId) }
  }

  async cancel(taskId: string, parent?: Parent) {
    const task = this.lookup(taskId, parent)
    task.finish('cancel')
    await task.stopping
    return { taskId, status: task.actor.getSnapshot().value }
  }

  async cancelChildrenOf(parentRuntimeId: string) {
    await Promise.all([...this.tasks.values()].filter((task) => task.parentRuntimeId === parentRuntimeId && task.running)
      .map((task) => this.cancel(task.taskId)))
  }

  async dispose() {
    this.disposed = true
    await Promise.all([...this.tasks.keys()].map((id) => this.cancel(id)))
    await Promise.allSettled([...this.trees].map(([path, repo]) => (this.deps.removeWorktree ?? removeWorktree)(repo, path)))
    this.trees.clear()
    this.tasks.clear()
  }
}

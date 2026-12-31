import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, mkdtemp, readdir, readFile, readlink, realpath, rm, rmdir, stat, symlink, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { ApexEventEnvelope, ApexModelCatalog, NativeRetryRequest, SpecialistRosterEntry, NativeExternalEngineId as Engine, RuntimeInfo } from 'apex-core/types/api'
import { CHAT_CARD_GUIDANCE } from '../../../assets/extensions/apex-visual-previews'
import { workspaceKey } from './session-store'
import { CustomAcpEngineSchema } from './custom-acp-store'
import { nativeEngineDescriptor, NATIVE_PROVIDER_IDS, nativeEngineForModelKey, nativeEngineForProvider, reconcileNativeEngines } from 'apex-core/native-engines'
import * as S from 'effect/Schema'
import { createActor, createMachine } from 'xstate'
import { formatMcpHubServerGuidance, type McpHubPromptServer } from '../mcp-hub/service'

export interface NativeBundledSkillPromptEntry {
  readonly name: string
  readonly description: string
  readonly path: string
  readonly subagentVisible?: boolean
}

function formatBundledSkillGuidance(
  skills: readonly NativeBundledSkillPromptEntry[] | undefined,
  isSubagent: boolean,
): string {
  if (!skills || skills.length === 0) return ''
  const visible = isSubagent ? skills.filter((skill) => skill.subagentVisible === true) : skills
  if (visible.length === 0) return ''
  const sharedRoot = visible.length > 1
    && visible.every((skill) => basename(skill.path) === 'SKILL.md' && basename(dirname(skill.path)) === skill.name)
    ? dirname(dirname(visible[0].path))
    : undefined
  if (sharedRoot && visible.every((skill) => dirname(dirname(skill.path)) === sharedRoot)) {
    return `Bundled skills in ${sharedRoot} (read <name>/SKILL.md when relevant):\n${visible.map((skill) => `- ${skill.name}: ${skill.description}`).join('\n')}`
  }
  return `Bundled skills (read SKILL.md when relevant):\n${visible.map((skill) => `- ${skill.name} (${skill.path}): ${skill.description}`).join('\n')}`
}

export function buildNativeOrchestrationInstructions(
  engine: Engine,
  options?: {
    isSubagent?: boolean
    platform?: NodeJS.Platform
    mcpServers?: readonly McpHubPromptServer[]
    bundledSkills?: readonly NativeBundledSkillPromptEntry[]
  },
): string {
  const { nativeComputerUse, subagentTools, windowsPowerShell } = nativeEngineDescriptor(engine)
  const isWin32 = (options?.platform ?? process.platform) === 'win32'
  const shell = windowsPowerShell && isWin32
    ? 'Windows PowerShell 5.1: avoid &&, || and POSIX flags. Use ; and check $LASTEXITCODE.\n'
    : ''
  const agyCommands = engine === 'antigravity-acp'
    ? `Set NotificationTimeoutSeconds on run_command calls that may background${isWin32 ? '; avoid piping multiline stdin to Windows CLIs (use --base64 or temp files)' : ''}.\n`
    : ''
  const computerUse = nativeComputerUse ? 'Use apex_browser_* for web pages, Preview tabs, and shared browser tabs. For native desktop apps outside the browser, use native Computer Use first; if missing, try apex_mcp_search({"server":"computer-use"}). Never bypass a denial.\n' : ''
  const mcpServerGuidance = formatMcpHubServerGuidance(options?.mcpServers)
  const bundledSkillGuidance = formatBundledSkillGuidance(options?.bundledSkills, Boolean(options?.isSubagent))
  if (options?.isSubagent) {
    return `${computerUse}${shell}${agyCommands}You are a delegated sub-agent working on a bounded task for a parent session. Do the work yourself; do not start further sub-agents unless your task explicitly requires it. For Design artboards, read the design-tab skill and write self-contained offline HTML (<meta name="apex-artboard" content="WxH" data-label="Label">, :root tokens, complete static first-paint, no external URLs/CDN/fetch/storage) + relative assets inside .apex/designs/<slug>/, then verify with apex_design_export(format:"png"). Return a concise, evidence-backed report.${bundledSkillGuidance ? `\n${bundledSkillGuidance}` : ''}${mcpServerGuidance ? `\n${mcpServerGuidance}` : ''}`
  }
  const mcpDiscovery = mcpServerGuidance || 'MCP Hub: apex_mcp_search, apex_mcp_describe, apex_mcp_call.'
  return `${computerUse}${shell}${agyCommands}Work directly by default. Always use apex_delegate_task for sub-agents (never ${subagentTools}).
First call apex_orchestrator_capabilities once/thread. Use live keys only, no substitutions. Args: model, task, role, thinking (live, default medium), isolation (shared/worktree), wait (default true).
${engine === 'antigravity-acp' ? 'Blocking waits cap at 150s. For multi-minute sub-agents or parallel work, prefer' : 'Parallel:'} wait: false then apex_task_wait(taskId or taskIds). Never poll via sleep or apex_task_status. Cancel: apex_task_cancel.
Drive tasks to resolution and recover stalled subagents. Verify UI/editor fixes via live browser or dev:inspect. Use Design tab artboards for UI redesign options.${bundledSkillGuidance ? `\n${bundledSkillGuidance}` : ''}
Servers: apex_mcp_manage (stdio/Streamable HTTP, global unless project-only). ${mcpDiscovery}
Read design-tab for .apex/designs/<slug>/ offline HTML, local assets and board drawing. Verify diagnostics and PNG export. Preview (R). Use apex_design_capture for Apex window snapshots. apex_design_list, apex_design_open, apex_design_status, apex_design_clear_pins, apex_design_export, apex_design_close.
${CHAT_CARD_GUIDANCE}
Inline chat: ![alt](relative/path.png) for workspace images/videos (.mp4, .webm). Adjacent media form a carousel. \`\`\`html (interactive, draft via parent.postMessage({ type: 'apex:feedback', text }, '*')), \`\`\`apex-preview JSON {title,url} (verified live loopback dev server).
${nativeComputerUse ? '' : 'Browser/Preview: apex_browser_*. '}VS Code: apex_editor_*. apex_terminal_read. apex_desktop_ui_get, apex_desktop_ui_set.`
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
  model: S.optional(S.NonEmptyString), provider: S.optional(S.Union([S.Literals(NATIVE_PROVIDER_IDS), CustomAcpEngineSchema])),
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
  onTaskChange?(parentThreadFile: string): void
  isChildLive?(runtimeId: string): boolean
  createWorktree?(repoCwd: string, taskId: string): Promise<string>
  removeWorktree?(repoCwd: string, worktreePath: string): Promise<void>
}

export interface NativeMcpOrchestrator {
  capabilities(): Promise<ReturnType<typeof nativeCapabilities>>
  delegate(parent: Parent, input: typeof delegationArgs.Type, signal?: AbortSignal): Promise<unknown>
  status(taskId: string, parent?: Parent): unknown
  wait(taskIds: string[], timeoutSec?: number, parent?: Parent, signal?: AbortSignal): Promise<unknown>
  cancel(taskId: string, parent?: Parent): Promise<unknown>
}

const exec = promisify(execFile)
function git(cwd: string, args: string[]) {
  return exec('git', ['-c', `core.hooksPath=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`,
    '-c', 'core.fsmonitor=false', '-c', 'credential.helper=', '-c', 'protocol.ext.allow=never', ...args], {
    cwd, windowsHide: true, timeout: 30_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  })
}

const treeName = /^apex-native-wt-ntask_[a-f0-9-]{12}-\w{6}$/

async function validateTree(path: string) {
  if (dirname(path) !== await realpath(tmpdir()) || !treeName.test(basename(path)) || await realpath(path) !== path) {
    throw new NativeToolError('Invalid isolated worktree path.')
  }
}

const MAX_GIT_LINK_BYTES = 8192
const UNC_OR_DEVICE_PATH = /^[\\/]{2}/

async function worktreeRepo(path: string) {
  // A temp directory can contain an arbitrary gitfile. Require Git's reciprocal link.
  const file = join(path, '.git')
  const fileStat = await lstat(file)
  if (!fileStat.isFile() || fileStat.size > MAX_GIT_LINK_BYTES) return
  const target = /^gitdir: (.+)$/.exec((await readFile(file, 'utf8')).trimEnd())?.[1]
  if (!target || !isAbsolute(target) || UNC_OR_DEVICE_PATH.test(target) || target.split(/[\\/]/).includes('..')) return
  const admin = resolve(target)
  if (UNC_OR_DEVICE_PATH.test(admin)) return
  const common = dirname(dirname(admin))
  if (basename(dirname(admin)) !== 'worktrees' || basename(common) !== '.git' ||
    await realpath(admin) !== admin || !(await lstat(admin)).isDirectory()) return
  const backlink = join(admin, 'gitdir')
  const backlinkStat = await lstat(backlink)
  if (!backlinkStat.isFile() || backlinkStat.size > MAX_GIT_LINK_BYTES || resolve((await readFile(backlink, 'utf8')).trimEnd()) !== file) return
  return dirname(common)
}

export async function pruneOrphanedWorktrees(options: {
  maxAgeMs?: number
  activePaths?: ReadonlySet<string>
  isActive?: (path: string) => boolean
  onClaim?: (path: string) => void
} = {}) {
  const removed: string[] = []
  let skipped = 0
  const age = options.maxAgeMs ?? 24 * 60 * 60 * 1000
  if (!Number.isFinite(age) || age < 0) return { removed, skipped }
  const cutoff = Date.now() - age
  const root = await realpath(tmpdir()).catch(() => undefined)
  if (!root) return { removed, skipped }
  for (const name of await readdir(root).catch(() => [])) {
    if (!treeName.test(name)) continue
    const path = join(root, name)
    try {
      const initial = await lstat(path)
      const active = () => options.activePaths?.has(path) || options.isActive?.(path)
      if (!initial.isDirectory() || initial.mtimeMs > cutoff || active()) { skipped++; continue }
      await validateTree(path)
      const repo = await worktreeRepo(path).catch(() => undefined)
      // Unlinking dependencies and partial Git cleanup can both change mtime.
      // Check age before claiming the tree, then verify identity before fallback.
      const current = await lstat(path)
      if (!current.isDirectory() || current.ino !== initial.ino || current.mtimeMs > cutoff || active()) { skipped++; continue }
      options.onClaim?.(path)
      if (repo) {
        await detachDependencies(path)
        try {
          await git(repo, ['worktree', 'remove', '--force', path])
          if (!await lstatIfPresent(path)) {
            removed.push(path)
            continue
          }
        } catch {
          // Git may have only partially removed the tree.
        }
      }
      await validateTree(path)
      if ((await lstat(path)).ino !== initial.ino || active()) { skipped++; continue }
      await detachDependencies(path)
      await rm(path, { recursive: true, force: true })
      removed.push(path)
      if (repo) await git(repo, ['worktree', 'prune']).catch(() => undefined)
    } catch {
      skipped++
    }
  }
  return { removed, skipped }
}

async function linkDependencies(cwd: string, path: string) {
  const target = resolve(cwd, 'node_modules')
  if ((await stat(target)).isDirectory()) {
    // symlink fails atomically if the checkout already supplies node_modules.
    await symlink(target, join(path, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  }
}

async function lstatIfPresent(path: string) {
  try { return await lstat(path) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  }
}

async function detachDependencies(path: string, cwd?: string) {
  const link = join(path, 'node_modules')
  if (!(await lstatIfPresent(link))?.isSymbolicLink()) return false
  // Normal cleanup preserves replacement links. Orphan pruning detaches any link.
  if (cwd && workspaceKey(resolve(path, await readlink(link))) !== workspaceKey(resolve(cwd, 'node_modules'))) return false
  try {
    await unlink(link)
  } catch (error) {
    if (process.platform !== 'win32' || !(await lstat(link)).isSymbolicLink()) throw error
    await rmdir(link)
  }
  return true
}

async function createWorktree(cwd: string, id: string) {
  const path = await mkdtemp(join(await realpath(tmpdir()), `apex-native-wt-${id}-`))
  try {
    await validateTree(path)
    await git(cwd, ['worktree', 'add', '--detach', path, 'HEAD'])
    await validateTree(path)
    await linkDependencies(cwd, path).catch(() => undefined)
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
  if (await head(cwd) !== await head(path)) return false
  const detached = await detachDependencies(path, cwd)
  try {
    if ((await git(path, ['status', '--porcelain', '--ignored', '--untracked-files=normal'])).stdout) return false
    await validateTree(path)
    await git(cwd, ['worktree', 'remove', path])
    return true
  } finally {
    if (detached) await validateTree(path).then(() => linkDependencies(cwd, path)).catch(() => undefined)
  }
}

const lifecycle = createMachine({
  initial: 'running',
  states: {
    running: { on: { complete: 'completed', fail: 'failed', cancel: 'cancelled' } },
    completed: { type: 'final' }, failed: { type: 'final' }, cancelled: { type: 'final' },
  },
})
const next = 'Task is still running. Call apex_task_wait with this taskId (do not poll with apex_task_status).'
const delta = S.is(S.Struct({ type: S.Literal('text_delta'), delta: S.String }))
const assistant = S.is(S.Struct({ role: S.Literal('assistant'), content: S.optional(S.Unknown), stopReason: S.optional(S.String), errorMessage: S.optional(S.String) }))
const text = S.is(S.Struct({ type: S.Literal('text'), text: S.String }))
const rejected = S.is(S.Struct({ success: S.Literal(false) }))

async function boundedWait(pending: Promise<void>[], seconds = 300, signal?: AbortSignal) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let release!: () => void
  const deadline = new Promise<void>((resolve) => {
    release = resolve
    timer = setTimeout(resolve, Math.min(seconds, 900) * 1000)
  })
  signal?.addEventListener('abort', release, { once: true })
  try {
    if (signal?.aborted) release()
    await Promise.race([...pending, deadline])
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', release)
  }
}

class ChildTask {
  readonly actor = createActor(lifecycle).start()
  readonly startedAt = Date.now()
  lastActivityAt = this.startedAt
  retriedBy?: string
  retryOf?: string
  readonly done = new Promise<void>((resolve) => this.actor.subscribe({ complete: resolve }))
  readonly parentRuntimeId?: string
  readonly parentThreadFile?: string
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
  fallbackUnsupportedThinking = false

  constructor(readonly taskId: string, readonly parent: Parent, readonly input: typeof delegationArgs.Type) {
    this.cwd = parent.cwd
    this.model = input.model
    this.thinking = input.thinking
    this.parentRuntimeId = parent.runtimeId
    this.parentThreadFile = parent.threadFile
  }

  get engine(): Engine {
    const { model, input, parent } = this
    return reconcileNativeEngines(nativeEngineForModelKey(model), nativeEngineForProvider(input.provider)) ?? parent.engine
  }

  get running() { return this.actor.getSnapshot().matches('running') }

  snapshot() {
    const { taskId, engine, cwd, childThreadFile, report, error, model, thinking, input: { role } } = this
    return { taskId, status: this.actor.getSnapshot().value, engine, model, thinking, role, cwd, childThreadFile,
      elapsedMs: (this.endedAt ?? Date.now()) - this.startedAt, report, error }
  }

  finish(type: 'complete' | 'fail' | 'cancel', error?: string) {
    if (!this.running) return
    this.lastActivityAt = this.endedAt = Date.now()
    this.error = error
    this.unsubscribe?.()
    this.actor.send({ type })
  }

  receive = ({ runtimeId, event }: ApexEventEnvelope) => {
    if (runtimeId !== this.childRuntimeId || !this.running) return
    this.lastActivityAt = Date.now()
    const { type, message, assistantMessageEvent } = event
    const chunk = type === 'message_update' ? assistantMessageEvent : event
    if (delta(chunk)) this.report += chunk.delta
    const ended = type === 'message_end' && assistant(message) ? message : undefined
    if (ended) {
      const content = ended.content
      const final = typeof content === 'string' ? content : Array.isArray(content) ? content.filter(text).map((part) => part.text).join('') : ''
      if (final) this.report = final
    }
    if (type === 'runtime_exit') return this.finish('fail', 'Child runtime exited before completing the task.')
    if (!ended && type !== 'agent_end' && type !== 'error' && type !== 'transport_error') return
    const reason = ended?.stopReason ?? event.stopReason
    const error = ended?.errorMessage || event.errorMessage || event.error
    if (reason === 'aborted' || reason === 'cancelled' || reason === 'interrupted') return this.finish('cancel')
    if (type === 'error' || type === 'transport_error' || error || reason === 'error' || reason === 'failed' || reason === 'max_tokens') {
      return this.finish('fail', typeof error === 'string' && error ? error : 'Child turn failed.')
    }
    if (type === 'agent_end') this.finish('complete')
  }
}

export class NativeDelegationRegistry implements NativeMcpOrchestrator {
  private readonly completed = new Set<string>()
  private disposed = false
  private readonly tasks = new Map<string, ChildTask>()
  private readonly trees = new Map<string, string>()
  // A run (through stopChild and cleanup) and each concurrent message hold separate entries.
  private readonly busy = new Set<{ task: ChildTask }>()
  private readonly pruning = new Set<string>()

  constructor(private readonly deps: Dependencies) {}

  capabilities() { return this.deps.getCapabilities() }

  async pruneOrphanedWorktrees(maxAgeMs?: number) {
    const claimed = new Set<string>()
    try {
      const result = await pruneOrphanedWorktrees({
        maxAgeMs,
        isActive: path => (this.pruning.has(path) && !claimed.has(path)) ||
          [...this.busy].some(({ task }) => workspaceKey(task.cwd) === workspaceKey(path)),
        onClaim: path => {
          this.pruning.add(path)
          claimed.add(path)
        },
      })
      for (const path of result.removed) this.trees.delete(path)
      return result
    } finally {
      for (const path of claimed) this.pruning.delete(path)
    }
  }

  private lookup(id: string, parent?: Parent) {
    const task = this.tasks.get(id)
    if (!task || (parent && (!parent.threadFile || task.parentThreadFile !== parent.threadFile))) throw new NativeToolError('Unknown taskId for this session.')
    return task
  }

  private async launch(task: ChildTask, followUp?: string) {
    if (followUp === undefined) {
      const resolved = await this.resolveInput(task.input, { fallbackUnsupportedThinking: task.fallbackUnsupportedThinking })
      if (!task.running) return
      task.model = resolved.model
      task.thinking = resolved.thinking
    }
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
    if (task.parentThreadFile) this.deps.onTaskChange?.(task.parentThreadFile)
    const prompt = followUp ?? (input.role ? `Role: ${input.role}\n\n${input.task}` : input.task)
    // ACP resolves the prompt RPC only after agent_end. Never block async delegation on it.
    void this.deps.sendPrompt(child.runtimeId, prompt).then((reply) => {
      if (rejected(reply)) task.finish('fail', 'Child rejected the prompt.')
    }).catch(() => task.finish('fail', 'Child prompt failed.'))
  }

  private normalizeThinking(rawThinking: string | undefined, supported?: readonly string[], fallbackUnsupported = false): string | undefined {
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
    if (fallbackUnsupported) {
      return supported.find((level) => level.toLowerCase() === 'medium') ?? supported[supported.length - 1]
    }
    throw new NativeToolError(
      `Unsupported thinking level "${rawThinking}". Supported levels for this model: ${supported.join(', ')}.`,
    )
  }

  private async resolveInput(
    input: typeof delegationArgs.Type,
    options?: { fallbackUnsupportedThinking?: boolean },
  ): Promise<typeof delegationArgs.Type> {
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
    const finish = (matched: (typeof all)[number]) => {
      const thinking = input.thinking
        ? this.normalizeThinking(input.thinking, matched.thinkingLevels, options?.fallbackUnsupportedThinking)
        : matched.thinkingLevels.find((level) => level.toLowerCase() === 'medium')
      return {
        ...input,
        model: matched.key,
        ...(thinking ? { thinking } : {}),
      }
    }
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

  async delegate(parent: Parent, input: typeof delegationArgs.Type, signal?: AbortSignal) {
    if (this.disposed) throw new NativeToolError('Delegation is shutting down.')
    signal?.throwIfAborted()
    // Register before model lookup so parent abort and the MCP deadline cover startup too.
    const task = new ChildTask(`ntask_${randomUUID().slice(0, 12)}`, parent, input)
    const cancel = () => task.finish('cancel')
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      const started = this.run(task)
      await boundedWait([input.wait === false ? started : started.then(() => task.done)], input.timeoutSec)
    } finally {
      signal?.removeEventListener('abort', cancel)
    }
    if (!task.running) return task.snapshot()
    const { taskId, engine, childThreadFile, cwd } = task
    return { taskId, engine, childThreadFile, cwd, model: task.model, thinking: task.thinking, role: input.role, status: 'running', next,
      ...(input.wait !== false ? { timedOut: true } : {}) }
  }

  private async run(task: ChildTask, followUp?: string) {
    const { parent } = task
    this.completed.delete(task.taskId)
    this.tasks.set(task.taskId, task)
    const operation = { task }
    this.busy.add(operation)
    task.startup = this.launch(task, followUp)
    task.stopping = task.done.then(async () => {
      if (task.parentThreadFile) this.deps.onTaskChange?.(task.parentThreadFile)
      this.completed.add(task.taskId)
      for (const id of this.completed) {
        if (this.completed.size <= 200) break
        this.completed.delete(id)
        this.tasks.delete(id)
      }
      await task.startup?.catch(() => undefined)
      if (task.childRuntimeId) await this.deps.stopChild(task.childRuntimeId)
      const unused = !task.childRuntimeId && !task.childThreadFile
      const state = task.actor.getSnapshot()
      if ((unused || state.matches('cancelled') || state.matches('completed')) && task.cwd !== parent.cwd && this.trees.has(task.cwd)) {
        const removed = await (this.deps.removeWorktree ?? removeWorktree)(parent.cwd, task.cwd).catch(() => false)
        if (removed !== false) this.trees.delete(task.cwd)
      }
    }).catch(() => process.emitWarning('Could not stop a native child runtime.'))
      .finally(() => this.busy.delete(operation))
    try {
      await Promise.race([task.startup, task.done])
    } catch (error) {
      task.finish('fail', 'Could not start child runtime.')
      throw error
    }
  }

  private confirmed(task: ChildTask) {
    return !task.running || Boolean(task.childRuntimeId ? (this.deps.isChildLive?.(task.childRuntimeId) ?? true) : task.startup)
  }

  reconcile(parentFile: string, receipts: SpecialistRosterEntry[]): SpecialistRosterEntry[] {
    const scoped = new Map([...this.tasks].filter(([, task]) => task.parentThreadFile === parentFile))
    const project = (task: ChildTask, receipt?: SpecialistRosterEntry): SpecialistRosterEntry => {
      const activity = task.error ?? (task.running ? receipt?.activity : undefined)
      return {
        id: receipt?.id ?? task.taskId, taskId: task.taskId,
        agent: receipt?.agent ?? task.input.role ?? 'Agent',
        mission: receipt?.mission ?? task.input.task.slice(0, 120),
        status: task.running ? 'running' : task.actor.getSnapshot().matches('failed') ? 'error'
          : task.actor.getSnapshot().matches('cancelled') ? 'stopped' : 'done',
        ...(activity !== undefined ? { activity } : {}),
        lastActivityAt: task.lastActivityAt, nativeConfirmed: this.confirmed(task),
        ...(task.model ? { model: task.model } : {}),
        ...(task.thinking ? { thinking: task.thinking } : {}),
        ...(task.cwd ? { cwd: task.cwd } : {}),
        ...(task.childThreadFile ? { sessionFile: task.childThreadFile } : {}),
        ...(task.retriedBy ? { retriedBy: task.retriedBy } : {}),
        ...(task.retryOf ? { retryOf: task.retryOf } : {}),
      }
    }
    const result = receipts.map((entry) => {
      const task = entry.taskId && scoped.get(entry.taskId)
      if (task) {
        scoped.delete(task.taskId)
        return project(task, entry)
      }
      const delegated = entry.taskId && (entry.taskId.startsWith('ntask_') || entry.sessionFile?.startsWith('native://'))
      return delegated ? { ...entry, nativeConfirmed: false } : entry
    })
    // UI retries have no tool call in the parent transcript.
    for (const task of scoped.values()) if (task.retryOf) result.push(project(task))
    return result
  }

  check(taskId: string, parentFile: string) {
    const task = this.tasks.get(taskId)
    return { confirmed: Boolean(task && task.parentThreadFile === parentFile && this.confirmed(task)) }
  }

  async stop(taskId: string, parentFile: string) {
    const task = this.tasks.get(taskId)
    if (!task || task.parentThreadFile !== parentFile) throw new NativeToolError('Status unconfirmed. Refresh status to check again.')
    task.finish('cancel')
    await task.stopping
  }

  async retry(request: NativeRetryRequest, liveParent?: RuntimeInfo) {
    const original = this.tasks.get(request.taskId)
    if (!original || original.parentThreadFile !== request.parentSessionFile || this.disposed) {
      throw new NativeToolError('The original assignment is unavailable for this session.')
    }
    if (original.running || original.actor.getSnapshot().matches('completed') || original.retriedBy) {
      throw new NativeToolError('Only failed or stopped assignments can be retried.')
    }
    const parent = {
      ...original.parent,
      runtimeId: liveParent?.runtimeId ?? original.parentRuntimeId,
      permissionMode: liveParent?.permissionMode ?? original.parent.permissionMode,
    }
    const input = {
      ...original.input, wait: false,
      model: request.modelOverride ?? original.input.model,
      thinking: request.thinkingOverride ?? original.input.thinking ?? (request.modelOverride ? original.thinking : undefined),
      ...(request.modelOverride ? { provider: undefined } : {}),
    }
    const task = new ChildTask(`ntask_${randomUUID().slice(0, 12)}`, parent, input)
    task.fallbackUnsupportedThinking = Boolean(request.modelOverride && !request.thinkingOverride)
    original.retriedBy = task.taskId
    task.retryOf = original.taskId
    try {
      await this.run(task)
      return { taskId: task.taskId }
    } catch (error) {
      original.retriedBy = undefined
      this.tasks.delete(task.taskId)
      throw error
    }
  }

  async sendMessage(taskId: string, message: string, scope?: { parentThreadFile?: string; childThreadFile?: string; permissionMode?: 'full' | 'supervised' }): Promise<{ ok: boolean; status: string; error?: string }> {
    const task = this.tasks.get(taskId)
    if (!task || this.disposed || (scope?.parentThreadFile !== undefined && scope.parentThreadFile !== task.parentThreadFile) ||
      (scope?.childThreadFile !== undefined && scope.childThreadFile !== task.childThreadFile)) return { ok: false, status: 'not_found', error: 'Unknown delegated task.' }
    if (this.pruning.has(task.cwd)) return { ok: false, status: 'failed', error: 'Isolated worktree is being removed.' }
    const operation = { task }
    this.busy.add(operation)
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
      if (task.input.isolation === 'worktree' && !this.trees.has(task.cwd)) throw new NativeToolError('Isolated worktree was removed.')
      if (this.disposed || this.tasks.get(taskId) !== task) throw new NativeToolError('Task is no longer available.')
      const resumedParent = scope?.permissionMode ? { ...task.parent, permissionMode: scope.permissionMode } : task.parent
      const resumed = new ChildTask(taskId, resumedParent, task.input)
      resumed.retryOf = task.retryOf
      resumed.cwd = task.cwd
      resumed.model = task.model
      resumed.thinking = task.thinking
      resumed.childThreadFile = task.childThreadFile
      await this.run(resumed, message)
      await resumed.stopping
      if (!resumed.actor.getSnapshot().matches('completed')) return { ok: false, status: String(resumed.snapshot().status), error: resumed.error }
      return { ok: true, status: 'sent' }
    } catch (error) {
      return { ok: false, status: 'failed', error: error instanceof Error ? error.message : 'Could not message child.' }
    } finally {
      this.busy.delete(operation)
    }
  }

  status(taskId: string, parent?: Parent) { return this.lookup(taskId, parent).snapshot() }

  async wait(taskIds: string[], seconds = 300, parent?: Parent, signal?: AbortSignal) {
    if (!taskIds.length) throw new NativeToolError('Provide taskId or taskIds.')
    const tasks = [...new Set(taskIds)].map((id) => this.lookup(id, parent))
    if (tasks.every((task) => task.running)) {
      await boundedWait(tasks.map((task) => task.done), seconds, signal)
    }
    const stillRunning = tasks.filter((task) => task.running).map((task) => task.taskId)
    return {
      settled: tasks.filter((task) => !task.running).map((task) => task.snapshot()),
      stillRunning,
      ...(stillRunning.length ? { hint: 'Call apex_task_wait again with taskIds set to stillRunning. Do not restart these tasks.' } : {}),
    }
  }

  async cancel(taskId: string, parent?: Parent) {
    const task = this.lookup(taskId, parent)
    task.finish('cancel')
    return { taskId, status: task.actor.getSnapshot().value }
  }

  async cancelChildrenOf(parentRuntimeId: string) {
    const stopping: Promise<void>[] = []
    for (const task of this.tasks.values()) {
      if (task.parentRuntimeId === parentRuntimeId) {
        task.finish('cancel')
        if (task.stopping) stopping.push(task.stopping)
      }
    }
    if (stopping.length) await boundedWait([Promise.allSettled(stopping).then(() => undefined)], 5)
  }

  async dispose() {
    this.disposed = true
    for (const task of this.tasks.values()) task.finish('cancel')
    await Promise.all([...this.tasks.values()].map(task => task.stopping))
    await Promise.allSettled([...this.trees].map(([path, repo]) => (this.deps.removeWorktree ?? removeWorktree)(repo, path)))
    this.trees.clear()
    this.tasks.clear()
  }
}

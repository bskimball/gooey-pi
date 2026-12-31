import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import * as Schema from 'effect/Schema'
import {
  classifyCheckoutChanges,
  LiveHarnessRollbackNotice,
  type LiveHarnessApplyResult,
  type LiveHarnessChangeKind,
  type LiveHarnessReloadSkillsResult,
  type LiveHarnessStatus,
} from 'apex-core/live-harness'
import { listNativeBundledSkillRecords } from '../native-harnesses/bundled-skills'
import { createLiveHarnessActor } from './liveHarnessMachine'

interface CommandResult {
  code: number | null
  stdout?: string
  stderr?: string
}

type RestartOptions = { resumeSessionId?: string }
type GitStatus = { head?: string; files: string[] }

export interface LiveHarnessServiceOptions {
  isPackaged: boolean
  checkoutRoot?: string
  supervised?: boolean
  isPreviewClone?: boolean
  buildId?: string
  resumeSessionId?: string
  stateFilePath?: string
  logPath?: string
  skillsRoots?: readonly string[]
  runCommand?: (command: string, args: string[], cwd: string) => Promise<CommandResult | void>
  reloadRenderers?: () => Promise<void> | void
  onSkillsReloaded?: () => Promise<number> | number
  requestSupervisorRestart?: (options: RestartOptions) => Promise<void> | void
  gitStatus?: (cwd: string) => Promise<GitStatus>
}

const unavailable: LiveHarnessApplyResult = {
  ok: false,
  action: 'none',
  changedFiles: [],
  message: 'Live harness controls are only available in local checkout builds.',
}
const diagnosticLimit = 4096
const exec = promisify(execFile)

async function checkoutStatus(cwd: string): Promise<GitStatus> {
  const options = { cwd, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }
  const { stdout } = await exec('git', ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'], options)
  const head = await exec('git', ['rev-parse', '--verify', 'HEAD'], options).then(
    (result) => result.stdout.trim(),
    () => undefined,
  )
  return {
    head,
    files: stdout
      .split('\0')
      .filter(Boolean)
      .map((entry) => entry.slice(3)),
  }
}

function runCommand(command: string, args: string[], cwd: string): Promise<CommandResult> {
  return new Promise((resolveCommand, reject) => {
    const child = spawn(command, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let tail = ''
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8')
      stream.on('data', (chunk: string) => {
        tail = (tail + chunk).slice(-diagnosticLimit)
      })
    }
    child.once('error', reject)
    child.once('close', (code) => resolveCommand({ code, stderr: tail }))
  })
}

const decodeState = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))
const decodeNotice = Schema.decodeUnknownOption(LiveHarnessRollbackNotice)

function readState(path: string): Record<string, unknown> {
  return existsSync(path) ? decodeState(readFileSync(path, 'utf8')) : {}
}

function updateState(path: string, update: (state: Record<string, unknown>) => void) {
  const state = readState(path)
  update(state)
  mkdirSync(dirname(path), { recursive: true })
  const temp = path + '.' + process.pid + '.tmp'
  try {
    writeFileSync(temp, JSON.stringify(state, null, 2), { mode: 0o600 })
    renameSync(temp, path)
  } finally {
    rmSync(temp, { force: true })
  }
}

export class LiveHarnessService {
  private readonly actor = createLiveHarnessActor()
  private readonly watchers: FSWatcher[] = []
  private timer?: NodeJS.Timeout
  private sink: ((status: LiveHarnessStatus) => void) | null = null
  private readonly root: string
  private readonly enabled: boolean
  private readonly skillsRoots: readonly string[]
  private readonly bootTime = Date.now()
  // An unrelated reload must never acknowledge a pending main-process change.
  private readonly applied = new Map<LiveHarnessChangeKind, number>()
  private deleted = new Set<string>()
  private readonly acknowledgedDeletions = new Set<string>()
  private pendingResumeSession: string | undefined

  constructor(private readonly options: LiveHarnessServiceOptions) {
    this.enabled = !options.isPackaged && Boolean(options.checkoutRoot)
    this.root = options.checkoutRoot ? resolve(options.checkoutRoot) : ''
    this.skillsRoots = options.skillsRoots ?? [join(this.root, 'apps/desktop/assets/skills')]
    this.pendingResumeSession = options.resumeSessionId
    this.actor.subscribe(() => this.sink?.(this.getStatus()))
  }

  async start(): Promise<void> {
    if (!this.enabled || !this.active || this.watchers.length) return
    if (this.options.stateFilePath) {
      try {
        const state = readState(this.options.stateFilePath)
        const notice = decodeNotice(state.rollbackNotice ?? state)
        if (notice._tag === 'Some' && notice.value.rolledBack) {
          this.actor.send({ type: 'SET_ROLLBACK', notice: notice.value })
        }
      } catch {
        // A damaged supervisor file must not prevent local change detection.
      }
    }
    const paths = new Set([join(this.root, 'apps/desktop/assets/skills'), ...this.skillsRoots, join(this.root, 'apps/desktop/src'), join(this.root, 'apps/desktop/electron')])
    for (const path of paths) {
      for (const recursive of [true, false]) {
        try {
          const watcher = watch(path, { recursive, persistent: false }, () => this.scheduleCheck())
          watcher.on('error', () => watcher.close())
          this.watchers.push(watcher)
          break
        } catch {
          // Recursive watching is platform dependent, and some roots may be absent.
        }
      }
    }
    await this.checkChanges()
  }

  private scheduleCheck() {
    if (!this.active) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      if (this.actor.getSnapshot().can({ type: 'CHECK_START' })) void this.checkChanges()
      else this.scheduleCheck()
    }, 400)
    this.timer.unref()
  }

  dispose(): void {
    this.sink = null
    this.actor.stop()
    clearTimeout(this.timer)
    for (const watcher of this.watchers.splice(0)) watcher.close()
  }

  private get active() {
    return this.actor.getSnapshot().status === 'active'
  }

  setEventSink(sink: ((status: LiveHarnessStatus) => void) | null): void {
    this.sink = sink
  }

  getStatus(): LiveHarnessStatus {
    const { value, context } = this.actor.getSnapshot()
    return {
      enabled: this.enabled && this.active,
      supervised: this.options.supervised ?? false,
      isPreviewClone: this.options.isPreviewClone ?? false,
      checkoutRoot: this.root || undefined,
      buildId: this.options.buildId,
      resumeSessionId: this.pendingResumeSession,
      logPath: this.options.logPath,
      phase: value,
      ...context,
      changedFiles: [...context.changedFiles],
    }
  }

  isTenantAuthorizedForSelfApply(tenantCwd: string): boolean {
    if (!this.enabled || !this.active || this.options.isPackaged || !tenantCwd) return false
    try {
      const tenant = realpathSync(tenantCwd)
      if (!statSync(tenant).isDirectory()) return false
      const path = relative(realpathSync(this.root), tenant)
      return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
    } catch {
      return false
    }
  }

  private failure(message: string, cause: unknown): LiveHarnessApplyResult {
    const detail = (cause instanceof Error ? cause.message : String(cause)).slice(-diagnosticLimit)
    if (this.active) this.actor.send({ type: 'FAIL', error: message + ' ' + detail })
    return { ok: false, action: 'none', changedFiles: this.getStatus().changedFiles, message, detail }
  }

  private blocked(): LiveHarnessApplyResult | undefined {
    if (!this.enabled || !this.active) return unavailable
    if (!this.actor.getSnapshot().can({ type: 'CHECK_START' })) {
      return { ok: false, action: 'none', changedFiles: this.getStatus().changedFiles, message: 'Live harness is busy.' }
    }
  }

  async checkChanges(): Promise<LiveHarnessStatus> {
    if (this.blocked()) return this.getStatus()
    this.actor.send({ type: 'CHECK_START' })
    try {
      const { head, files } = await (this.options.gitStatus ?? checkoutStatus)(this.root)
      const pending: string[] = []
      const deleted = new Set<string>()
      for (const file of files) {
        const kind = classifyCheckoutChanges([file])
        if (kind === 'clean') continue
        const info = await lstat(join(this.root, file)).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error
          return undefined
        })
        if (info) {
          if (info.mtimeMs < (this.applied.get(kind) ?? this.bootTime)) continue
        } else {
          deleted.add(file)
          if (this.acknowledgedDeletions.has(file)) continue
        }
        pending.push(file)
      }
      this.deleted = deleted
      for (const file of this.acknowledgedDeletions) {
        if (!deleted.has(file)) this.acknowledgedDeletions.delete(file)
      }
      if (this.active) this.actor.send({ type: 'CHECK_DONE', files: pending, head })
    } catch (error) {
      this.failure('Could not check checkout changes.', error)
    }
    return this.getStatus()
  }

  private acknowledge(kind: LiveHarnessChangeKind, started: number) {
    this.applied.set(kind, started)
    for (const file of this.deleted) {
      if (classifyCheckoutChanges([file]) === kind) this.acknowledgedDeletions.add(file)
    }
  }

  async reloadSkills(): Promise<LiveHarnessReloadSkillsResult> {
    const blocked = this.blocked()
    if (blocked) return { ...blocked, reloadedAt: '', skillCount: 0 }
    const started = Date.now()
    this.actor.send({ type: 'RELOAD_SKILLS_START' })
    try {
      const skillCount = this.options.onSkillsReloaded ? await this.options.onSkillsReloaded() : this.skillsRoots.reduce((count, root) => count + listNativeBundledSkillRecords(root).length, 0)
      const reloadedAt = new Date().toISOString()
      this.acknowledge('assets', started)
      if (this.active) this.actor.send({ type: 'RELOAD_SKILLS_DONE', at: reloadedAt })
      return { ok: true, reloadedAt, skillCount, message: 'Reloaded bundled skills.' }
    } catch (error) {
      return { ...this.failure('Skill reload failed.', error), reloadedAt: '', skillCount: 0 }
    }
  }

  private async run(...args: string[]) {
    const result = await (this.options.runCommand ?? runCommand)('node', args, this.root)
    if (!this.active) throw new Error('Live harness disposed.')
    if (result && result.code !== 0) {
      throw new Error([result.stdout, result.stderr].filter(Boolean).join('\n') || 'Command failed with exit code ' + result.code)
    }
  }

  async applyUi(): Promise<LiveHarnessApplyResult> {
    const blocked = this.blocked()
    if (blocked) return blocked
    const { changedFiles } = this.getStatus()
    const started = Date.now()
    this.actor.send({ type: 'APPLY_UI_START' })
    try {
      await this.run('scripts/run-parallel.mjs', '--electron-target=renderer')
      if (!this.options.reloadRenderers) throw new Error('Renderer reload is unavailable.')
      await this.options.reloadRenderers()
      this.acknowledge('ui', started)
      if (this.active) this.actor.send({ type: 'APPLY_UI_DONE', at: new Date().toISOString() })
      return { ok: true, action: 'reloaded-ui', changedFiles, message: 'Reloaded the desktop UI.' }
    } catch (error) {
      return this.failure('UI build or reload failed.', error)
    }
  }

  consumeResumeSession(): void {
    this.pendingResumeSession = undefined
  }

  clearPendingResumeSession(): void {
    if (!this.options.stateFilePath) return
    try {
      updateState(this.options.stateFilePath, (state) => {
        delete state.pendingResumeSessionId
      })
    } catch {
      // Best-effort cleanup after a cancelled restart.
    }
  }

  async rebuildAndRestart(options: RestartOptions = {}): Promise<LiveHarnessApplyResult> {
    const blocked = this.blocked()
    if (blocked) return blocked
    const { changedFiles } = this.getStatus()
    this.actor.send({ type: 'RESTART_START' })
    try {
      await this.run('scripts/typecheck.mjs')
      if (!this.options.supervised) {
        await this.run('scripts/run-parallel.mjs', '--bundle-only')
        this.actor.send({ type: 'RESTART_DONE' })
        return { ok: true, action: 'restart-required', changedFiles, message: 'Build complete. Restart the app to apply changes.' }
      }
      if (!this.options.requestSupervisorRestart) throw new Error('Supervisor restart is unavailable.')
      const { resumeSessionId } = options
      if (this.options.stateFilePath) {
        updateState(this.options.stateFilePath, (state) => {
          if (resumeSessionId) state.pendingResumeSessionId = resumeSessionId
          else delete state.pendingResumeSessionId
        })
      }
      // In supervised mode, scripts/apex-live.mjs owns snapshotting the untouched
      // known-good `out/` and building the candidate bundle after exit code 75.
      // Do not acknowledge changes here: if the user cancels the active-work close
      // confirmation, pending changes must remain visible; a successful restart boots fresh.
      await this.options.requestSupervisorRestart({ resumeSessionId })
      if (this.active) this.actor.send({ type: 'RESTART_DONE' })
      return { ok: true, action: 'restarting', changedFiles, message: 'Restarting the desktop app.' }
    } catch (error) {
      return this.failure('Typecheck, build or restart failed.', error)
    }
  }

  async applyAuto(options: RestartOptions & { allowRestart?: boolean } = {}): Promise<LiveHarnessApplyResult> {
    const blocked = this.blocked()
    if (blocked) return blocked
    const { changeKind, changedFiles, lastError } = await this.checkChanges()
    if (lastError) return { ok: false, action: 'none', changedFiles, message: lastError }
    switch (changeKind) {
      case 'clean':
        return { ok: true, action: 'none', changedFiles, message: 'No changes to apply.' }
      case 'assets': {
        const { ok, message } = await this.reloadSkills()
        return { ok, action: ok ? 'reloaded-skills' : 'none', changedFiles, message }
      }
      case 'ui':
        return this.applyUi()
      case 'main':
        if (options.allowRestart) return this.rebuildAndRestart(options)
        return { ok: false, action: 'restart-required', changedFiles, message: 'Main-process files changed; pass allowRestart: true or click Rebuild & Restart.' }
    }
  }

  async dismissRollback(): Promise<LiveHarnessStatus> {
    const blocked = this.blocked()
    if (blocked) return { ...this.getStatus(), ...blocked }
    try {
      if (this.options.stateFilePath && existsSync(this.options.stateFilePath)) {
        updateState(this.options.stateFilePath, (state) => {
          delete state.rolledBack
          delete state.rollbackNotice
        })
      }
      this.actor.send({ type: 'DISMISS_ROLLBACK' })
    } catch (error) {
      this.failure('Could not dismiss rollback.', error)
    }
    return this.getStatus()
  }
}

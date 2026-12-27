import { watch } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { SessionChangeEvent, SpecialistRosterEntry, TranscriptMessage } from '../../src/types/api'
import { extractPiSpecialistSessions } from 'apex-core/specialists/records'
import { applySpecialistTransition, isLiveSpecialist, specialistLifecycleEvent } from 'apex-core/specialists/status'
import { isPathWithin } from 'apex-core/validation'

/** Bounds keep one window from turning the registry into an unbounded set of reads or watchers. */
export const MAX_TRACKED_SESSIONS = 64
export const MAX_WATCHED_WORKERS = 8
const MAX_WATCHED_SIDECARS = 32
const MAX_SIDECAR_BYTES = 64 * 1024
const ROSTER_DEBOUNCE_MS = 250
const WORKER_DEBOUNCE_MS = 150
const SAFE_INSTANCE_ID = /^[a-zA-Z0-9_-]{1,128}$/

export interface SpecialistWatcher {
  close(): void
  on(event: 'error', listener: (error: Error) => void): SpecialistWatcher
}

export type SpecialistWatchFactory = (path: string, listener: () => void) => SpecialistWatcher

const watchDirectory: SpecialistWatchFactory = (path, listener) => watch(path, { persistent: false }, () => listener())

export interface WorkerSidecarSnapshot {
  instanceId: string
  lifecycle: string
  generation?: number
  closed?: boolean
  pid?: number
  parentPid?: number
}

export type WorkerSidecarReader = (workerDir: string, sessionsRoot: string) => Promise<WorkerSidecarSnapshot | undefined>
export type ProcessLivenessCheck = (pid: number) => boolean

const LIVE_SIDECAR_LIFECYCLES = new Set(['running', 'starting', 'retrying', 'waiting'])

function defaultIsProcessAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  if (pid === process.pid) return true
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function resolveSidecarLifecycle(
  sidecar: WorkerSidecarSnapshot,
  isProcessAlive: ProcessLivenessCheck,
): string {
  if (!LIVE_SIDECAR_LIFECYCLES.has(sidecar.lifecycle.toLowerCase())) return sidecar.lifecycle
  if (sidecar.closed) return 'closed'
  if (sidecar.pid !== undefined && !isProcessAlive(sidecar.pid)) return 'aborted'
  if (sidecar.parentPid !== undefined && !isProcessAlive(sidecar.parentPid)) return 'aborted'
  return sidecar.lifecycle
}

async function defaultReadWorkerSidecar(workerDir: string, sessionsRoot: string): Promise<WorkerSidecarSnapshot | undefined> {
  try {
    const [rootReal, dirReal] = await Promise.all([realpath(sessionsRoot), realpath(workerDir)])
    if (!isPathWithin(rootReal, dirReal)) return undefined
    const filePath = join(dirReal, 'worker.json')
    const fileReal = await realpath(filePath)
    if (!isPathWithin(dirReal, fileReal)) return undefined
    const info = await stat(fileReal)
    if (!info.isFile() || info.size > MAX_SIDECAR_BYTES) return undefined
    const parsed: unknown = JSON.parse(await readFile(fileReal, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    const record = parsed as Record<string, unknown>
    if (record.version !== 1 || typeof record.instanceId !== 'string' || typeof record.lifecycle !== 'string') return undefined
    return {
      instanceId: record.instanceId,
      lifecycle: record.lifecycle,
      ...(typeof record.generation === 'number' && Number.isSafeInteger(record.generation) && record.generation > 0 ? { generation: record.generation } : {}),
      ...(typeof record.closed === 'boolean' ? { closed: record.closed } : {}),
      ...(typeof record.pid === 'number' && Number.isSafeInteger(record.pid) && record.pid > 0 ? { pid: record.pid } : {}),
      ...(typeof record.parentPid === 'number' && Number.isSafeInteger(record.parentPid) && record.parentPid > 0 ? { parentPid: record.parentPid } : {}),
    }
  } catch {
    return undefined
  }
}

export interface SpecialistRegistryDeps {
  /** Reads a session transcript through the session service's path authorization. */
  read(filePath: string): Promise<TranscriptMessage[]>
  /** Canonical, authorized session path; throws for anything outside the session root. */
  requireSessionPath(filePath: string): Promise<string>
  reconcileNative?(parent: string, receipts: SpecialistRosterEntry[]): SpecialistRosterEntry[]
  watchDirectory?: SpecialistWatchFactory
  readWorkerSidecar?: WorkerSidecarReader
  isProcessAlive?: ProcessLivenessCheck
}

export type SpecialistPush =
  | { channel: 'specialists:changed'; payload: { filePath: string; specialists: SpecialistRosterEntry[] } }
  | { channel: 'specialists:worker-changed'; payload: { workerFile: string } }

interface WorkerWatch { canonical: string; watcher: SpecialistWatcher | null; timer: NodeJS.Timeout | null }
interface SidecarWatch { sessions: Set<string>; watcher: SpecialistWatcher | null }

interface Subscriber {
  send(push: SpecialistPush): void
  /** Requested path → canonical path, so pushes echo the path the window asked for. */
  sessions: Map<string, string>
  workers: Map<string, WorkerWatch>
  /** Each replace call bumps these, so a slower earlier call cannot overwrite a newer one. */
  trackGeneration: number
  workerGeneration: number
}

export function rosterFromMessages(messages: TranscriptMessage[]): SpecialistRosterEntry[] {
  return extractPiSpecialistSessions(messages).map((specialist) => ({
    id: specialist.id,
    ...(specialist.taskId ? { taskId: specialist.taskId } : {}),
    agent: specialist.agent,
    mission: specialist.mission,
    status: specialist.status,
    ...(specialist.lastActivityAt ? { lastActivityAt: specialist.lastActivityAt } : {}),
    ...(specialist.generation !== undefined ? { generation: specialist.generation } : {}),
    ...(specialist.activity ? { activity: specialist.activity } : {}),
    ...(specialist.model ? { model: specialist.model } : {}),
    ...(specialist.sessionFile ? { sessionFile: specialist.sessionFile } : {}),
    ...(specialist.instanceId ? { instanceId: specialist.instanceId } : {}),
  }))
}

/** Session events and authorized paths can differ in drive-letter case on Windows. */
const pathKey = (path: string) => path.startsWith('native://') ? path
  : process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path)

const signature = (roster: readonly SpecialistRosterEntry[]) => JSON.stringify(roster)

function requirePathList(value: unknown, max: number, label: string): string[] {
  if (!Array.isArray(value)) throw new TypeError(`${label} must be an array`)
  if (value.length > max) throw new RangeError(`${label} may hold at most ${max} paths`)
  return [...new Set(value.map((item) => {
    if (typeof item !== 'string' || !item || item.length > 4096) throw new TypeError(`${label} must contain session paths`)
    return item
  }))]
}

/**
 * The sub-agents each session delegated to, owned by the main process. Rosters come from the
 * parent's saved task_* receipts reconciled with live worker.json sidecars through XState's
 * specialistMachine, and are pushed whenever a tracked session or live worker sidecar changes.
 */
export class SpecialistRegistry {
  private readonly subscribers = new Map<number, Subscriber>()
  private readonly rosters = new Map<string, string>()
  private readonly rosterTimers = new Map<string, NodeJS.Timeout>()
  private readonly sidecarWatches = new Map<string, SidecarWatch>()
  private readonly watchDirectory: SpecialistWatchFactory
  private readonly readWorkerSidecar: WorkerSidecarReader
  private readonly isProcessAlive: ProcessLivenessCheck

  constructor(private readonly deps: SpecialistRegistryDeps) {
    this.watchDirectory = deps.watchDirectory ?? watchDirectory
    this.readWorkerSidecar = deps.readWorkerSidecar ?? defaultReadWorkerSidecar
    this.isProcessAlive = deps.isProcessAlive ?? defaultIsProcessAlive
  }

  async list(filePath: unknown): Promise<SpecialistRosterEntry[]> {
    if (typeof filePath !== 'string') throw new TypeError('filePath must be a string')
    const canonical = await this.deps.requireSessionPath(filePath)
    const roster = await this.loadRoster(canonical)
    this.rosters.set(canonical, signature(roster))
    return roster
  }

  /** Replaces the subscriber's tracked sessions and returns their current rosters keyed by requested path. */
  async track(subscriberId: number, send: Subscriber['send'], value: unknown): Promise<Record<string, SpecialistRosterEntry[]>> {
    const requested = requirePathList(value, MAX_TRACKED_SESSIONS, 'sessionFiles')
    const subscriber = this.subscriber(subscriberId, send)
    const generation = ++subscriber.trackGeneration
    const resolved = await Promise.all(requested.map(async (path) => {
      try { return [path, await this.deps.requireSessionPath(path)] as const } catch { return null }
    }))
    if (subscriber.trackGeneration !== generation || this.subscribers.get(subscriberId) !== subscriber) return {}
    subscriber.sessions = new Map(resolved.filter((entry): entry is readonly [string, string] => entry !== null))
    this.pruneSidecarWatches()
    const rosters: Record<string, SpecialistRosterEntry[]> = {}
    await Promise.all([...subscriber.sessions].map(async ([path, canonical]) => {
      try { rosters[path] = await this.list(canonical) } catch { /* Unreadable sessions simply have no roster. */ }
    }))
    return rosters
  }

  /** Replaces the worker transcripts the subscriber is showing. */
  async watchWorkers(subscriberId: number, send: Subscriber['send'], value: unknown): Promise<void> {
    const requested = requirePathList(value, MAX_WATCHED_WORKERS, 'workerFiles')
    const subscriber = this.subscriber(subscriberId, send)
    const generation = ++subscriber.workerGeneration
    const wanted = new Set(requested)
    for (const [path, worker] of subscriber.workers) {
      if (wanted.has(path)) continue
      this.closeWorker(worker)
      subscriber.workers.delete(path)
    }
    for (const path of requested) {
      if (subscriber.workers.has(path)) continue
      let canonical: string
      try { canonical = await this.deps.requireSessionPath(path) } catch { continue }
      if (subscriber.workerGeneration !== generation || this.subscribers.get(subscriberId) !== subscriber) return
      if (subscriber.workers.has(path)) continue
      const worker: WorkerWatch = { canonical, watcher: null, timer: null }
      const notify = () => {
        if (worker.timer) return
        worker.timer = setTimeout(() => {
          worker.timer = null
          if (subscriber.workers.get(path) === worker) subscriber.send({ channel: 'specialists:worker-changed', payload: { workerFile: path } })
        }, WORKER_DEBOUNCE_MS)
        worker.timer.unref?.()
      }
      try {
        // Workers rotate to a newer JSONL in the same directory, so watch the directory.
        const watcher = this.watchDirectory(dirname(canonical), notify)
        watcher.on('error', () => {
          watcher.close()
          if (worker.watcher === watcher) worker.watcher = null
          notify()
        })
        worker.watcher = watcher
      } catch { /* A missing worker directory leaves the window on its last read. */ }
      subscriber.workers.set(path, worker)
    }
  }

  release(subscriberId: number): void {
    const subscriber = this.subscribers.get(subscriberId)
    if (!subscriber) return
    for (const worker of subscriber.workers.values()) this.closeWorker(worker)
    this.subscribers.delete(subscriberId)
    this.pruneSidecarWatches()
  }

  dispose(): void {
    for (const id of [...this.subscribers.keys()]) this.release(id)
    for (const watchEntry of this.sidecarWatches.values()) watchEntry.watcher?.close()
    this.sidecarWatches.clear()
    for (const timer of this.rosterTimers.values()) clearTimeout(timer)
    this.rosterTimers.clear()
    this.rosters.clear()
  }

  private subscriber(id: number, send: Subscriber['send']): Subscriber {
    let subscriber = this.subscribers.get(id)
    if (!subscriber) {
      subscriber = { send, sessions: new Map(), workers: new Map(), trackGeneration: 0, workerGeneration: 0 }
      this.subscribers.set(id, subscriber)
    } else subscriber.send = send
    return subscriber
  }

  private closeWorker(worker: WorkerWatch): void {
    worker.watcher?.close()
    worker.watcher = null
    if (worker.timer) clearTimeout(worker.timer)
    worker.timer = null
  }

  private isTracked(canonical: string): boolean {
    for (const subscriber of this.subscribers.values()) for (const tracked of subscriber.sessions.values()) if (pathKey(tracked) === pathKey(canonical)) return true
    return false
  }

  private async resolveSidecarDir(canonicalSessionPath: string, entry: SpecialistRosterEntry): Promise<{ workerDir: string; sessionsRoot: string } | undefined> {
    const sessionsRoot = dirname(dirname(canonicalSessionPath))
    if (entry.sessionFile) {
      try {
        const canonicalWorker = await this.deps.requireSessionPath(entry.sessionFile)
        return { workerDir: dirname(canonicalWorker), sessionsRoot }
      } catch {
        // Fall through to instanceId lookup if the recorded session file is absent or rotated.
      }
    }
    if (!entry.instanceId || !SAFE_INSTANCE_ID.test(entry.instanceId)) return undefined
    const candidate = resolve(sessionsRoot, 'rpc-workers', entry.instanceId)
    return isPathWithin(sessionsRoot, candidate) ? { workerDir: candidate, sessionsRoot } : undefined
  }

  private async loadRoster(canonical: string): Promise<SpecialistRosterEntry[]> {
    const roster = rosterFromMessages(await this.deps.read(canonical))
    if (canonical.startsWith('native://') && this.deps.reconcileNative) return this.deps.reconcileNative(canonical, roster)
    const liveSidecarDirs = new Set<string>()
    await Promise.all(roster.map(async (entry) => {
      if (!isLiveSpecialist(entry.status)) return
      const target = await this.resolveSidecarDir(canonical, entry)
      if (!target) return
      const sidecar = await this.readWorkerSidecar(target.workerDir, target.sessionsRoot)
      if (sidecar && (!entry.instanceId || sidecar.instanceId === entry.instanceId)) {
        const lifecycle = resolveSidecarLifecycle(sidecar, this.isProcessAlive)
        const event = specialistLifecycleEvent(lifecycle, sidecar.generation)
        if (event) {
          const next = applySpecialistTransition({ status: entry.status, generation: entry.generation }, [event])
          entry.status = next.status
          if (next.generation !== undefined) entry.generation = next.generation
          if (!isLiveSpecialist(entry.status)) delete entry.activity
        }
      }
      if (isLiveSpecialist(entry.status)) liveSidecarDirs.add(target.workerDir)
    }))
    if (this.isTracked(canonical)) this.syncSidecarWatches(canonical, liveSidecarDirs)
    return roster
  }

  private syncSidecarWatches(canonical: string, liveDirs: ReadonlySet<string>): void {
    const wantedKeys = new Set([...liveDirs].map(pathKey))
    for (const [key, entry] of this.sidecarWatches) {
      if (wantedKeys.has(key)) continue
      entry.sessions.delete(canonical)
      if (entry.sessions.size === 0) {
        entry.watcher?.close()
        this.sidecarWatches.delete(key)
      }
    }
    for (const dir of liveDirs) {
      const key = pathKey(dir)
      const existing = this.sidecarWatches.get(key)
      if (existing) {
        existing.sessions.add(canonical)
        continue
      }
      if (this.sidecarWatches.size >= MAX_WATCHED_SIDECARS) break
      const watchEntry: SidecarWatch = { sessions: new Set([canonical]), watcher: null }
      try {
        const watcher = this.watchDirectory(dir, () => {
          for (const sessionPath of watchEntry.sessions) this.scheduleRoster(sessionPath)
        })
        watcher.on('error', () => {
          watcher.close()
          if (watchEntry.watcher === watcher) watchEntry.watcher = null
          for (const sessionPath of watchEntry.sessions) this.scheduleRoster(sessionPath)
        })
        watchEntry.watcher = watcher
      } catch {
        // Missing worker directory: skip watching until a later session change creates it.
        continue
      }
      this.sidecarWatches.set(key, watchEntry)
    }
  }

  private pruneSidecarWatches(): void {
    for (const [key, entry] of this.sidecarWatches) {
      for (const sessionPath of entry.sessions) {
        if (!this.isTracked(sessionPath)) entry.sessions.delete(sessionPath)
      }
      if (entry.sessions.size === 0) {
        entry.watcher?.close()
        this.sidecarWatches.delete(key)
      }
    }
  }

  /** Fed from the session service's change stream, which the IPC layer already listens to. */
  notifySessionChange(event: SessionChangeEvent): void {
    const changed = event.filePath
    if (!changed) {
      // Catalog-wide refreshes cannot name a file, so recheck every tracked session.
      for (const subscriber of this.subscribers.values()) for (const canonical of subscriber.sessions.values()) this.scheduleRoster(canonical)
      return
    }
    for (const subscriber of this.subscribers.values()) for (const canonical of subscriber.sessions.values()) if (pathKey(canonical) === pathKey(changed)) { this.scheduleRoster(canonical); return }
  }

  private scheduleRoster(canonical: string): void {
    if (this.rosterTimers.has(canonical)) return
    const timer = setTimeout(() => {
      this.rosterTimers.delete(canonical)
      void this.refreshRoster(canonical)
    }, ROSTER_DEBOUNCE_MS)
    timer.unref?.()
    this.rosterTimers.set(canonical, timer)
  }

  async refreshRoster(canonical: string, force = false): Promise<void> {
    if (!this.isTracked(canonical)) return
    let roster: SpecialistRosterEntry[]
    try { roster = await this.loadRoster(canonical) } catch { return }
    const next = signature(roster)
    if (!force && this.rosters.get(canonical) === next) return
    this.rosters.set(canonical, next)
    for (const subscriber of this.subscribers.values()) {
      for (const [path, tracked] of subscriber.sessions) {
        if (pathKey(tracked) === pathKey(canonical)) subscriber.send({ channel: 'specialists:changed', payload: { filePath: path, specialists: roster } })
      }
    }
  }
}

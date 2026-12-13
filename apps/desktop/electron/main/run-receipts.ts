import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { strictJsonLines } from 'apex-core/jsonl'
import { canonicalSessionPath } from 'apex-core/session-paths'
import { isRecord, requireId, requireString } from 'apex-core/validation'
import type { RunHistoricalContent, RunHistoricalFile, RunReceipt } from '../../src/types/api'
import { CheckoutSnapshotStore, type RestorePreview, type SnapshotEntry } from './checkout-snapshots'
import { RpcCommandRejectedError, type RpcRuntime } from './agent-rpc/runtime'
import type { RpcObject } from './agent-rpc/types'

interface StoredReceipt extends RunReceipt { checkout: string; before?: string; after?: string; baselineLeaf?: string | null }
interface OpenRun { receipt: StoredReceipt; generation: number; admissions: number; hinted: boolean; settled: boolean; retrying: boolean }
interface RawState { sessionId: string; sessionFile?: string; idle: boolean }
interface ReceiptEntry { parentId: string | null; user: boolean }
interface ReceiptBranch { leafId: string | null; entries: Map<string, ReceiptEntry> }

function rawState(response: RpcObject): RawState {
  const data = response.data
  if (response.success !== true || !isRecord(data) || typeof data.sessionId !== 'string' || typeof data.isStreaming !== 'boolean' || typeof data.isCompacting !== 'boolean' || typeof data.pendingMessageCount !== 'number' || !Number.isSafeInteger(data.pendingMessageCount) || data.pendingMessageCount < 0) throw new Error('Pi did not provide a complete run state')
  return { sessionId: data.sessionId, sessionFile: typeof data.sessionFile === 'string' ? data.sessionFile : undefined, idle: !data.isStreaming && !data.isCompacting && data.pendingMessageCount === 0 }
}
function userEntries(branch: ReceiptBranch, baseline: string | null): string[] {
  const result: string[] = []
  let id = branch.leafId
  const seen = new Set<string>()
  while (id !== baseline) {
    if (!id || seen.has(id)) throw new Error('Unable to reconcile run transcript entries')
    seen.add(id)
    const entry = branch.entries.get(id)
    if (!entry) throw new Error('Unable to reconcile run transcript entries')
    if (entry.user) result.push(id)
    id = entry.parentId
  }
  result.reverse()
  if (!result.length) throw new Error('No persisted user entry found for run')
  return result
}
function content(entry: SnapshotEntry | undefined): RunHistoricalContent {
  if (!entry) return null
  if (entry.kind === 'symlink') return { kind: 'symlink', target: entry.target }
  const bytes = Buffer.from(entry.data, 'base64')
  return { kind: 'file', base64: entry.data, binary: bytes.includes(0) || !Buffer.from(bytes.toString('utf8')).equals(bytes), size: bytes.length }
}

export class RunReceipts {
  private readonly snapshots: CheckoutSnapshotStore
  private readonly receiptsDir: string
  private readonly queues = new Map<string, Promise<void>>()
  private readonly open = new Map<string, OpenRun>()
  private readonly activity = new Map<string, number>()
  constructor(directory: string, private readonly validateSession: (path: string) => Promise<string>, private readonly onTerminalChange: (sessionFile: string) => void = () => {}) {
    this.receiptsDir = join(directory, 'receipts')
    mkdirSync(this.receiptsDir, { recursive: true, mode: 0o700 })
    this.snapshots = new CheckoutSnapshotStore(join(directory, 'snapshots'))
  }
  private async readBranch(runtime: RpcRuntime, state: RawState): Promise<ReceiptBranch | undefined> {
    if (!state.sessionFile) throw new Error('Session file is unavailable')
    const entries = new Map<string, ReceiptEntry>()
    let file: Awaited<ReturnType<typeof open>>
    try {
      file = await open(await this.validateSession(state.sessionFile), 'r')
    } catch (error) {
      if (isRecord(error) && error.code === 'ENOENT') return undefined
      throw error
    }
    let lastId: string | null = null
    try {
      const stat = await file.stat()
      if (!stat.isFile() || stat.size === 0 || stat.size > 256 * 1024 * 1024) throw new Error('Session file is unavailable or too large for run capture')
      let header = true
      for await (const line of strictJsonLines(file.createReadStream({ end: stat.size - 1, autoClose: false }))) {
        if (!line) continue
        const entry: unknown = JSON.parse(line)
        if (header) {
          if (!isRecord(entry) || entry.type !== 'session' || entry.id !== state.sessionId) throw new Error('Session file does not match the running session')
          header = false
          continue
        }
        if (!isRecord(entry) || typeof entry.id !== 'string' || entry.id.length > 1024 || !(entry.parentId === null || (typeof entry.parentId === 'string' && entry.parentId.length <= 1024)) || entries.has(entry.id)) throw new Error('Invalid persisted session entry')
        if (entries.size >= 200_000) throw new Error('Session file has too many entries for run capture')
        lastId = entry.id
        entries.set(entry.id, { parentId: entry.parentId, user: entry.type === 'message' && isRecord(entry.message) && entry.message.role === 'user' })
      }
      if (header) throw new Error('Session header is unavailable')
    } finally { await file.close() }
    if (!lastId) return undefined
    // Navigation can move Pi's live leaf without appending to the file. Ask
    // Pi for that pointer, using the file tail as a cursor to avoid replaying
    // the transcript in a single RPC frame. Reject if entries appeared since the scan.
    const { data } = await runtime.command({ type: 'get_entries', since: lastId })
    if (!isRecord(data) || !Array.isArray(data.entries) || data.entries.length !== 0 || !(data.leafId === null || (typeof data.leafId === 'string' && entries.has(data.leafId)))) throw new Error('Persisted session entries changed during run capture')
    return { leafId: data.leafId, entries }
  }
  private save(receipt: StoredReceipt): void {
    const file = join(this.receiptsDir, `${receipt.id}.json`)
    const temp = `${file}.${randomUUID()}.tmp`
    writeFileSync(temp, JSON.stringify(receipt), { flag: 'wx', mode: 0o600 })
    renameSync(temp, file)
  }
  private notifyTerminal(receipt: StoredReceipt): void {
    if (receipt.sessionFile) this.onTerminalChange(receipt.sessionFile)
  }
  private boundary<T>(id: string, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(id) ?? Promise.resolve()
    const current = previous.then(task, task)
    const tail = current.then(() => undefined, () => undefined)
    this.queues.set(id, tail)
    void tail.then(() => { if (this.queues.get(id) === tail) this.queues.delete(id) })
    return current
  }
  async admit(runtime: RpcRuntime, command: RpcObject, forward: (command: RpcObject) => Promise<RpcObject>): Promise<RpcObject> {
    const id = runtime.runtimeId
    const admitted = await this.boundary(id, async () => {
      let run = this.open.get(id)
      if (!run) {
        const initial = runtime.snapshot()
        const generation = this.activity.get(id) ?? 0
        const receipt: StoredReceipt = { id: randomUUID(), sessionId: initial.sessionId ?? '', sessionFile: initial.sessionFile, checkout: initial.cwd, startedAt: new Date().toISOString(), state: 'open', memberUserEntryIds: [], inputs: [], attribution: 'observed-checkout' }
        try {
          const state = rawState(await runtime.command({ type: 'get_state' }))
          receipt.sessionId = state.sessionId
          receipt.sessionFile = state.sessionFile
          if (!state.idle) throw new Error('Run started while Pi was already busy')
          const branch = await this.readBranch(runtime, state)
          if (!branch) {
            // Pi can buffer setup and shell output before persisting a session.
            // Use the all-branch user count to prove there is no earlier prompt.
            const { data } = await runtime.command({ type: 'get_session_stats' })
            if (!isRecord(data) || data.sessionId !== state.sessionId || data.sessionFile !== state.sessionFile || data.userMessages !== 0) throw new Error('Cannot establish a run baseline without persisted session entries')
          }
          receipt.before = this.snapshots.capture(receipt.checkout)
          const confirmed = rawState(await runtime.command({ type: 'get_state' }))
          if (!confirmed.idle || confirmed.sessionId !== state.sessionId || confirmed.sessionFile !== state.sessionFile || (this.activity.get(id) ?? 0) !== generation) throw new Error('Session or activity changed during pre-run capture')
          receipt.baselineLeaf = branch?.leafId ?? null
        } catch (error) { receipt.error = error instanceof Error ? error.message : String(error) }
        this.save(receipt)
        run = { receipt, generation: 0, admissions: 0, hinted: false, settled: false, retrying: false }
        this.open.set(id, run)
      }
      if (command.type === 'attached_prompt') {
        command.type = run.admissions || run.generation ? command.intent === 'steer' ? 'steer' : 'follow_up' : 'prompt'
        delete command.intent
      }
      run.generation++
      run.admissions++
      run.settled = false
      const kind = command.type === 'steer' ? 'steer' : command.type === 'follow_up' ? 'follow_up' : 'prompt'
      const input: RunReceipt['inputs'][number] = { kind, disposition: 'pending' }
      run.receipt.inputs.push(input)
      this.save(run.receipt)
      const response = forward(command)
      return { run, response, input }
    })
    try {
      const response = await admitted.response
      const disposition = isRecord(response.data) ? response.data.disposition : undefined
      admitted.input.disposition = response.success !== true ? 'rejected' : disposition === 'started' || disposition === 'queued' || disposition === 'handled' ? disposition : 'uncertain'
      if (admitted.input.disposition === 'uncertain') admitted.run.receipt.error = 'Prompt delivery disposition is uncertain'
      return response
    } catch (error) {
      admitted.input.disposition = error instanceof RpcCommandRejectedError ? 'rejected' : 'uncertain'
      if (admitted.input.disposition === 'uncertain') admitted.run.receipt.error = 'Prompt delivery is uncertain'
      throw error
    } finally {
      admitted.run.admissions--
      const wasOpen = this.open.get(id) === admitted.run
      if (wasOpen && !admitted.run.admissions && !admitted.run.receipt.inputs.some((input) => input.disposition === 'started' || input.disposition === 'queued')) {
        admitted.run.receipt.state = 'incomplete'
        admitted.run.receipt.error ??= 'No confirmed agent run was started'
        admitted.run.receipt.finishedAt = new Date().toISOString()
        if (this.open.get(id) === admitted.run) this.open.delete(id)
      }
      try {
        this.save(admitted.run.receipt)
        if (wasOpen && admitted.run.receipt.state === 'incomplete') this.notifyTerminal(admitted.run.receipt)
      } catch (error) {
        console.error('Could not finalize run receipt after prompt delivery:', error)
      }
      if (admitted.run.hinted) this.schedule(runtime)
    }
  }
  async mutate(runtime: RpcRuntime, forward: () => Promise<RpcObject>): Promise<RpcObject> {
    const dispatched = await this.boundary(runtime.runtimeId, async () => {
      const run = this.open.get(runtime.runtimeId)
      if (run) {
        run.receipt.state = 'incomplete'
        run.receipt.error = 'Session or checkout mutation interrupted run observation'
        run.receipt.finishedAt = new Date().toISOString()
        this.save(run.receipt)
        this.open.delete(runtime.runtimeId)
        this.notifyTerminal(run.receipt)
      }
      return { response: forward() }
    })
    return dispatched.response
  }
  event(runtime: RpcRuntime, event: RpcObject): void {
    const activity = ['agent_start', 'turn_start', 'message_start', 'tool_execution_start', 'auto_compaction_start'].includes(String(event.type))
    if (activity) this.activity.set(runtime.runtimeId, (this.activity.get(runtime.runtimeId) ?? 0) + 1)
    const run = this.open.get(runtime.runtimeId)
    if (!run) { if (event.type === 'runtime_exit') this.activity.delete(runtime.runtimeId); return }
    const sessionFile = runtime.snapshot().sessionFile
    if (sessionFile && !run.receipt.sessionFile) { run.receipt.sessionFile = sessionFile; this.save(run.receipt) }
    if (event.type === 'runtime_exit' || event.type === 'transport_error') {
      run.receipt.state = 'incomplete'; run.receipt.error = 'Runtime exited before run capture completed'; run.receipt.finishedAt = new Date().toISOString()
      this.save(run.receipt); this.open.delete(runtime.runtimeId); this.activity.delete(runtime.runtimeId); this.notifyTerminal(run.receipt); return
    }
    if (event.type === 'agent_end' || event.type === 'agent_settled') { run.hinted = true; if (event.type === 'agent_settled') run.settled = true; this.schedule(runtime) }
    else if (activity) { run.generation++; run.settled = false }
  }
  private schedule(runtime: RpcRuntime): void {
    void this.boundary(runtime.runtimeId, async () => {
      const run = this.open.get(runtime.runtimeId)
      if (!run || run.admissions || !run.settled) return
      run.hinted = false
      try {
        const { baselineLeaf, before, error } = run.receipt
        if (baselineLeaf === undefined || !before || error) throw new Error(error ?? 'Pre-run snapshot unavailable')
        const state = rawState(await runtime.command({ type: 'get_state' }))
        if (!state.idle) {
          if (!run.retrying) {
            run.retrying = true
            const timer = setTimeout(() => { run.retrying = false; if (this.open.get(runtime.runtimeId) === run) this.schedule(runtime) }, 250)
            timer.unref()
          }
          return
        }
        if (state.sessionId !== run.receipt.sessionId) throw new Error('Session changed during run')
        const generation = run.generation
        const after = this.snapshots.capture(run.receipt.checkout)
        const transcript = await this.readBranch(runtime, state)
        if (!transcript) throw new Error('Persisted session entries are unavailable')
        const final = rawState(await runtime.command({ type: 'get_state' }))
        if (!final.idle || final.sessionId !== state.sessionId || final.sessionFile !== state.sessionFile || run.generation !== generation || run.admissions) throw new Error('Run changed during post-run capture')
        if (run.receipt.sessionFile && final.sessionFile && canonicalSessionPath(run.receipt.sessionFile) !== canonicalSessionPath(final.sessionFile)) throw new Error('Session file changed during run')
        run.receipt.sessionFile = final.sessionFile
        if (!run.receipt.sessionFile) throw new Error('Session file is unavailable')
        const members = userEntries(transcript, baselineLeaf)
        const changes = this.snapshots.diff(before, after)
        if (run.receipt.error) throw new Error(run.receipt.error)
        run.receipt.memberUserEntryIds = members
        run.receipt.anchorUserEntryId = members[0]
        run.receipt.after = after
        run.receipt.changes = changes
        run.receipt.state = 'complete'
      } catch (error) {
        run.receipt.state = 'incomplete'; run.receipt.error = error instanceof Error ? error.message : String(error)
      }
      if (this.open.get(runtime.runtimeId) !== run) return
      run.receipt.finishedAt = new Date().toISOString()
      this.save(run.receipt)
      this.open.delete(runtime.runtimeId)
      this.notifyTerminal(run.receipt)
    }).catch((error) => console.error('[run-receipts] completion failed:', error))
  }
  private async forSession(path: string): Promise<StoredReceipt[]> {
    const session = canonicalSessionPath(await this.validateSession(requireString(path, 'session path', { min: 1, max: 4096 })))
    return readdirSync(this.receiptsDir).filter((name) => /^[0-9a-f-]{36}\.json$/.test(name)).map((name) => {
      const receipt: StoredReceipt = JSON.parse(readFileSync(join(this.receiptsDir, name), 'utf8'))
      return receipt
    }).filter((receipt) => receipt.sessionFile && canonicalSessionPath(receipt.sessionFile) === session)
  }
  async list(path: string): Promise<RunReceipt[]> {
    const active = new Set([...this.open.values()].map((run) => run.receipt.id))
    return (await this.forSession(path)).map(({ checkout: _checkout, before: _before, after: _after, baselineLeaf: _baseline, ...receipt }): RunReceipt =>
      receipt.state === 'open' && !active.has(receipt.id)
        ? { ...receipt, state: 'incomplete', error: 'Run observation was interrupted before completion' }
        : receipt)
  }
  async checkpoint(session: string, entryId: string): Promise<{ receipt: RunReceipt; before: string } | undefined> {
    requireId(entryId, 'user entry id')
    const receipt = (await this.forSession(session)).find((item) => item.state === 'complete' && item.memberUserEntryIds.includes(entryId))
    if (!receipt || !receipt.before || !receipt.anchorUserEntryId) return undefined
    const { before, after: _after, checkout: _checkout, baselineLeaf: _baseline, ...publicReceipt } = receipt
    return { receipt: publicReceipt, before }
  }
  previewCheckpoint(checkout: string, before: string): RestorePreview {
    return this.snapshots.previewRestore(checkout, before)
  }
  restoreCheckpoint(checkout: string, preview: RestorePreview): void {
    this.snapshots.restore(checkout, preview, 'restore')
  }
  async file(session: string, entryId: string, path: string): Promise<RunHistoricalFile> {
    requireId(entryId, 'user entry id')
    requireString(path, 'path', { min: 1, max: 4096 })
    const receipt = (await this.forSession(session)).find((item) => item.state === 'complete' && item.memberUserEntryIds.includes(entryId))
    if (!receipt || !receipt.before || !receipt.after || !receipt.changes?.some((change) => change.path === path)) throw new Error('Historical run file is unavailable')
    return { before: content(this.snapshots.content(receipt.before, path)), after: content(this.snapshots.content(receipt.after, path)) }
  }
}

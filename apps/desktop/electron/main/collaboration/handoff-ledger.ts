import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { HandoffBrief, HandoffEndpoint, HandoffRecord, PromptDeliveryIntent } from 'apex-core/types/api'
import * as Schema from 'effect/Schema'
import { isNativeSessionFile } from '../native-harnesses/session-store'
import { isActiveHandoff, nextHandoffStatus, type DeliveryOutcome } from './handoffLifecycleMachine'

const maxBytes = 8 * 1024 * 1024
const maxRecords = 1000
const failed = 'Delivery could not be confirmed. Check the destination before sending again.'
const interrupted = 'Delivery was interrupted. Check the destination before sending again.'

const text = (limit: number) =>
  Schema.String.check(
    Schema.isMaxLength(limit),
    Schema.makeFilter((s) => !s.includes('\0') && s.trim().length > 0),
  )
const timestamp = Schema.String.check(Schema.makeFilter((s) => Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s))
const idSchema = Schema.String.check(Schema.isUUID())
const endpoint = Schema.Struct({
  // Legacy saves can have a non-UUID session key. Routing still requires one exact catalog match.
  sessionId: text(128).check(Schema.makeFilter((id) => /^[A-Za-z0-9_.:@-]+$/.test(id) || isNativeSessionFile(id))),
  projectId: text(256).check(Schema.isPattern(/^[A-Za-z0-9_.:@-]+$/)),
  projectName: text(1024),
  title: text(4096),
  kind: Schema.Literals(['session', 'chief']),
})
const draft = Schema.Struct({
  target: endpoint,
  intent: Schema.Literals(['queue', 'steer']),
  assignment: text(4000),
  context: Schema.optional(text(8000)),
  deliverable: Schema.optional(text(2000)),
  due: Schema.optional(text(100)),
  sourceLabel: Schema.optional(text(200)),
})
const replySchema = text(8000)
const recordSchema = Schema.Struct({
  ...draft.fields,
  id: idSchema,
  source: endpoint,
  status: Schema.Literals(['proposed', 'sending', 'queued', 'delivered', 'working', 'needs_user', 'ready', 'closed', 'failed']),
  parentId: Schema.optionalKey(idSchema),
  createdAt: timestamp,
  updatedAt: timestamp,
  reply: Schema.optionalKey(replySchema),
  error: Schema.optionalKey(Schema.Literals([failed, interrupted])),
  returnedAt: Schema.optionalKey(timestamp),
})
const decodeLedger = Schema.decodeUnknownSync(Schema.Struct({ version: Schema.Literal(1), records: Schema.Array(recordSchema).check(Schema.isMaxLength(maxRecords)) }))
const decodeDraft = Schema.decodeUnknownSync(draft)
const decodeEndpoint = Schema.decodeUnknownOption(endpoint)
const validReply = Schema.is(replySchema)

function parseDraft(target: HandoffEndpoint, brief: HandoffBrief, intent: PromptDeliveryIntent) {
  // Project only the approved fields. A tool draft cannot supply record state or authority.
  try {
    const { assignment, context, deliverable, due, sourceLabel } = brief
    return decodeDraft({ target, intent, assignment, context, deliverable, due, sourceLabel })
  } catch {
    throw new Error('Invalid handoff brief or destination')
  }
}

function matchesChief(parent: HandoffRecord, source: HandoffEndpoint): boolean {
  return parent.target.kind === 'chief' && source.kind === 'chief' && parent.target.sessionId === source.sessionId && parent.target.projectId === source.projectId
}

function checkRecords(records: readonly HandoffRecord[]): void {
  // Append order means a parent must precede its children, ruling out cycles.
  const seen = new Map<string, HandoffRecord>()
  for (const item of records) {
    const parent = item.parentId && seen.get(item.parentId)
    if (seen.has(item.id) || (item.parentId && (!parent || !matchesChief(parent, item.source)))) throw new Error('Invalid handoff link')
    if (item.source.sessionId === 'chief') throw new Error('The handoff source must be a real session')
    if (item.target.sessionId === 'chief' && (item.target.kind !== 'chief' || item.target.projectId !== 'global' || !['proposed', 'closed'].includes(item.status))) {
      throw new Error('Resolve the Chief session before delivery')
    }
    if (item.source.sessionId === item.target.sessionId) throw new Error('Cannot hand off to the same session')
    if ((item.status === 'needs_user' || item.status === 'ready') && !item.reply) throw new Error('Missing reply')
    if (item.reply && ['proposed', 'queued', 'delivered'].includes(item.status)) throw new Error('Unexpected reply')
    if (item.returnedAt && (!item.reply || (item.status !== 'ready' && item.status !== 'closed'))) throw new Error('Unexpected return')
    if (item.status === 'failed' ? !item.error : item.error && item.status !== 'closed') throw new Error('Invalid delivery failure')
    seen.set(item.id, item)
  }
}

async function readLedger(path: string): Promise<HandoffRecord[]> {
  const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
  if (!stat) return []
  if (!stat.isFile() || stat.size > maxBytes) throw new Error('Handoff ledger is not a regular file within the size limit')
  const bytes = await readFile(path)
  try {
    const json: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    const { records } = decodeLedger(json, { onExcessProperty: 'error' })
    checkRecords(records)
    return [...records]
  } catch {
    throw new Error('Handoff ledger is invalid or unsupported. The file was left unchanged.')
  }
}

async function writeLedger(path: string, records: HandoffRecord[]): Promise<void> {
  const data = JSON.stringify({ version: 1, records })
  // Leave room for every in-flight attempt to persist its outcome, including a failure message.
  const reserve = records.filter((row) => row.status === 'sending').length * 128
  if (records.length > maxRecords || Buffer.byteLength(data) + reserve > maxBytes) throw new Error('Handoff ledger is full')
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temp = `${path}.${randomUUID()}.tmp`
  const file = await open(temp, 'wx', 0o600)
  try {
    try {
      await file.writeFile(data)
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(temp, path)
    if (process.platform !== 'win32') {
      const directory = await open(dirname(path), 'r')
      try {
        await directory.sync()
      } finally {
        await directory.close()
      }
    }
  } finally {
    await unlink(temp).catch(() => {})
  }
}

function find(records: HandoffRecord[], id: string): HandoffRecord {
  const record = records.find((row) => row.id === id)
  if (!record) throw new Error('Handoff not found')
  return record
}

function checkRoute(records: HandoffRecord[], source: HandoffEndpoint, link?: string | { ifActive: string }): string | undefined {
  if (link === undefined) return
  const id = typeof link === 'string' ? link : link.ifActive
  const parent = records.find((row) => row.id === id)
  if (parent && matchesChief(parent, source) && isActiveHandoff(parent)) return id
  if (typeof link === 'string') throw new Error('Only the receiving Chief can route an active handoff')
}

// Apex has one main process. Serialize disk transactions per file, never the delivery callbacks.
const transactions = new Map<string, Promise<unknown>>()
const inFlight = new Set<string>()

export class HandoffLedger {
  private readonly path: string

  constructor(
    filePath: string,
    private readonly onChanged: () => void,
  ) {
    this.path = resolve(filePath)
  }

  private async save(records: HandoffRecord[]): Promise<void> {
    await writeLedger(this.path, records)
    try {
      this.onChanged()
    } catch {
      // A disconnected listener cannot undo a committed transition.
    }
  }

  private async access<T>(run: (records: HandoffRecord[]) => T | Promise<T>): Promise<T> {
    const execute = async () => {
      const records = await readLedger(this.path)
      let recovered = false
      for (const row of records) {
        if (row.status !== 'sending' || inFlight.has(`${this.path}\0${row.id}`)) continue
        row.status = nextHandoffStatus(row, { type: 'RECOVER_INTERRUPTED' })
        row.error = interrupted
        row.updatedAt = new Date().toISOString()
        recovered = true
      }
      if (recovered) await this.save(records)
      return run(records)
    }
    const task = (transactions.get(this.path) ?? Promise.resolve()).then(execute, execute)
    transactions.set(this.path, task)
    try {
      return await task
    } finally {
      if (transactions.get(this.path) === task) transactions.delete(this.path)
    }
  }

  private change(transform: (records: HandoffRecord[]) => HandoffRecord): Promise<HandoffRecord> {
    return this.access(async (records) => {
      const next = transform(records)
      const index = records.findIndex((row) => row.id === next.id)
      if (index === -1) records.push(next)
      else records[index] = next
      checkRecords(records)
      await this.save(records)
      if (next.status === 'sending') inFlight.add(`${this.path}\0${next.id}`)
      return next
    })
  }

  list(): Promise<HandoffRecord[]> {
    return this.access((records) => records.reverse())
  }

  get(id: string): Promise<HandoffRecord> {
    return this.access((records) => find(records, id))
  }

  async propose(source: HandoffEndpoint, target: HandoffEndpoint, brief: HandoffBrief, intent: PromptDeliveryIntent, link?: string | { ifActive: string }): Promise<HandoffRecord> {
    const fields = parseDraft(target, brief, intent)
    const decoded = decodeEndpoint(source)
    if (decoded._tag === 'None') throw new Error('Invalid handoff source')
    const origin = decoded.value
    return this.change((records) => {
      const parentId = checkRoute(records, origin, link)
      const now = new Date().toISOString()
      return { ...fields, id: randomUUID(), source: origin, status: 'proposed', parentId, createdAt: now, updatedAt: now }
    })
  }

  async revise(id: string, target: HandoffEndpoint, brief: HandoffBrief, intent: PromptDeliveryIntent): Promise<HandoffRecord> {
    const fields = parseDraft(target, brief, intent)
    return this.change((records) => {
      const row = find(records, id)
      const status = nextHandoffStatus(row, { type: 'REVISE' })
      checkRoute(records, row.source, row.parentId)
      return { ...row, ...fields, status, updatedAt: new Date().toISOString() }
    })
  }

  send(id: string, deliver: (record: HandoffRecord) => Promise<'queued' | 'delivered'>): Promise<HandoffRecord> {
    return this.dispatch(id, 'send', deliver)
  }

  returnReply(id: string, deliver: (record: HandoffRecord) => Promise<void>): Promise<HandoffRecord> {
    return this.dispatch(id, 'return', deliver)
  }

  tryAutoReturnReply(id: string, deliver: (record: HandoffRecord) => Promise<void>): Promise<HandoffRecord> {
    return this.dispatch(id, 'autoReturn', deliver)
  }

  private async dispatch(id: string, action: 'send' | 'return' | 'autoReturn', deliver: (record: HandoffRecord) => Promise<'queued' | 'delivered' | void>): Promise<HandoffRecord> {
    const claim = await this.change((records) => {
      const row = find(records, id)
      const status = nextHandoffStatus(row, { type: action === 'send' ? 'BEGIN_SEND' : 'BEGIN_RETURN' })
      if (action === 'send') checkRoute(records, row.source, row.parentId)
      if (action === 'autoReturn' && (!row.parentId || row.source.kind !== 'chief')) throw new Error('Only linked Chief replies can return automatically')
      return { ...row, status, updatedAt: new Date().toISOString() }
    })
    try {
      let outcome: DeliveryOutcome
      try {
        const result = await deliver(structuredClone(claim))
        if (action !== 'send') outcome = { type: 'DELIVERY_SUCCEEDED', status: 'ready', returnedAt: new Date().toISOString() }
        else if (result === 'queued' || result === 'delivered') outcome = { type: 'DELIVERY_SUCCEEDED', status: result }
        else throw new Error('Unknown delivery outcome')
      } catch {
        outcome = { type: action === 'autoReturn' ? 'DELIVERY_DEFERRED' : 'DELIVERY_FAILED' }
      }
      return await this.change((records) => {
        const row = find(records, id)
        if (!isDeepStrictEqual(row, claim)) throw new Error('Handoff changed during delivery')
        const status = nextHandoffStatus(row, outcome)
        const details = outcome.type === 'DELIVERY_FAILED' ? { error: failed } : 'returnedAt' in outcome ? { returnedAt: outcome.returnedAt } : {}
        return { ...row, status, ...details, updatedAt: new Date().toISOString() }
      })
    } finally {
      inFlight.delete(`${this.path}\0${id}`)
    }
  }

  update(id: string, actorSessionId: string, status: 'working' | 'needs_user' | 'ready', reply?: string): Promise<HandoffRecord> {
    return this.change((records) => {
      const row = records.find((item) => item.id === id && item.target.sessionId === actorSessionId)
      if (!row) throw new Error('Handoff not found')
      const next = nextHandoffStatus(row, { type: 'UPDATE_PROGRESS', status })
      if (status === 'ready' && records.some((child) => child.parentId === id && child.status !== 'closed' && !child.returnedAt)) {
        throw new Error('Wait for child results or close unresolved child handoffs before completing this assignment.')
      }
      if ((status !== 'working' || reply !== undefined) && !validReply(reply)) throw new Error('A non-empty handoff reply is required')
      return { ...row, status: next, reply, updatedAt: new Date().toISOString() }
    })
  }

  close(id: string): Promise<HandoffRecord> {
    return this.change((records) => {
      const row = find(records, id)
      const status = nextHandoffStatus(row, { type: 'CLOSE' })
      const updatedAt = new Date().toISOString()
      for (const child of records) {
        if (child.parentId === row.id && child.status === 'proposed') {
          child.status = nextHandoffStatus(child, { type: 'CLOSE' })
          child.updatedAt = updatedAt
        }
      }
      return { ...row, status, updatedAt }
    })
  }
}

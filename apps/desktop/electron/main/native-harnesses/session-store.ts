import { createHash, randomUUID } from 'node:crypto'
import { parseApexAgentMessage } from 'apex-core/collaboration/message-envelope'
import { nativeEngineDescriptor, nativeEngineForProvider } from 'apex-core/native-engines'
import { BuiltinEngineSchema, CustomAcpEngineSchema, NativeEngineIdSchema as engineSchema } from './custom-acp-store'
import type { MessagePart, NativeExternalEngineId, TranscriptMessage } from 'apex-core/types/api'
import { readFileSync, renameSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import * as Schema from 'effect/Schema'

const dateMillis = Schema.Finite.check(Schema.isBetween({ minimum: -8.64e15, maximum: 8.64e15 }))
const bindingSchema = Schema.Struct({
  sessionId: Schema.NonEmptyString,
  syncedMessageCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
})
const recordSchema = Schema.Struct({
  engine: engineSchema,
  activeEngine: Schema.optional(engineSchema),
  bindings: Schema.optional(Schema.StructWithRest(
    Schema.Record(BuiltinEngineSchema, Schema.optionalKey(bindingSchema)),
    [Schema.Record(CustomAcpEngineSchema, bindingSchema)],
  )),
  cwd: Schema.NonEmptyString,
  nativeSessionId: Schema.NonEmptyString,
  model: Schema.optional(Schema.String),
  thinking: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  firstPrompt: Schema.optional(Schema.String),
  archived: Schema.optional(Schema.Boolean),
  isSubagent: Schema.optional(Schema.Boolean),
  coordinator: Schema.optional(Schema.Struct({
    permissionMode: Schema.Literals(['supervised', 'full']),
    retiredBackends: Schema.optional(Schema.Array(Schema.String.check(Schema.makeFilter(isNativeSessionFile)))),
  })),
  importedFrom: Schema.optional(Schema.String),
  createdAt: Schema.optional(dateMillis),
  messageCount: Schema.optional(Schema.Finite),
  updatedAt: dateMillis,
})
export type NativeSessionRecord = typeof recordSchema.Type

export function isEmptySession(record: NativeSessionRecord): boolean {
  return !record.coordinator && !record.isSubagent && (record.messageCount ?? 0) === 0 && !record.title?.trim() && !record.firstPrompt?.trim()
}

type Engine = NativeSessionRecord['engine']
const decodeRecord = Schema.decodeUnknownSync(recordSchema)
const decodeFile = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(recordSchema)))

export function bindingEngines(record: NativeSessionRecord | undefined) {
  return Object.keys(record?.bindings ?? {}) as NativeExternalEngineId[]
}

/** Rebase both cursors when a reopened transcript only contains the retained tail. */
export function transcriptBindings(record: NativeSessionRecord | undefined, count: number) {
  const dropped = Math.max(0, (record?.messageCount ?? count) - count)
  const bindings = { ...record?.bindings }
  if (dropped) {
    for (const engine of bindingEngines(record)) {
      const binding = bindings[engine]
      if (binding) bindings[engine] = { ...binding, syncedMessageCount: Math.max(0, binding.syncedMessageCount - dropped) }
    }
  }
  return bindings
}

export function toNativeSessionFile(engine: Engine, nativeSessionId: string): string {
  return `native://${nativeEngineDescriptor(engine).provider}/${encodeURIComponent(nativeSessionId)}`
}

export function parseNativeSessionFile(value: unknown): { engine: Engine; nativeSessionId: string } | null {
  const match = typeof value !== 'string' ? null : /^native:\/\/([a-z0-9-]+)\/([^/?#]+)$/.exec(value)
  const engine = nativeEngineForProvider(match?.[1])
  if (!match || !engine) return null
  try {
    const nativeSessionId = decodeURIComponent(match[2])
    return toNativeSessionFile(engine, nativeSessionId) === value ? { engine, nativeSessionId } : null
  } catch {
    return null
  }
}

export function isNativeSessionFile(value: unknown): value is string {
  return parseNativeSessionFile(value) !== null
}

const text = Schema.optional(Schema.String)
const flag = Schema.optional(Schema.Boolean)
const time = Schema.optional(Schema.Union([Schema.String, Schema.Finite]))
const image = Schema.Struct({ type: Schema.Literal('image'), partId: text, mimeType: text, data: text, dataTruncated: flag })
const part = Schema.Union([
  image,
  Schema.Struct({ type: Schema.Literals(['text', 'thinking', 'agentMessage']), partId: text, text: Schema.String, agentName: text }),
  Schema.Struct({ type: Schema.Literal('toolCall'), partId: text, id: text, name: Schema.String, args: Schema.optional(Schema.Unknown), title: text, startedAt: Schema.optional(Schema.Finite) }),
  Schema.Struct({
    type: Schema.Literal('toolResult'), partId: text, toolCallId: text, name: text, text: Schema.String,
    images: Schema.optional(Schema.mutable(Schema.Array(image))), isError: flag, streaming: flag, interrupted: flag,
    details: Schema.optional(Schema.Unknown), completedAt: Schema.optional(Schema.Finite), durationMs: Schema.optional(Schema.Finite),
  }),
  Schema.Struct({
    type: Schema.Literal('compaction'), partId: text, status: Schema.Literals(['running', 'done', 'failed', 'cancelled']),
    reason: Schema.optional(Schema.Literals(['manual', 'threshold', 'overflow', 'requested'])),
    outcome: Schema.optional(Schema.Literals(['failed', 'cancelled', 'skipped'])), tokensBefore: Schema.optional(Schema.Finite),
    firstKeptEntryId: text, summary: text, error: text, customInstructions: text, willRetry: flag,
  }),
])
const decodeTranscript = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.Struct({
  id: Schema.String, role: Schema.Literals(['user', 'assistant', 'agent', 'goal', 'tool', 'system']),
  timestamp: time, agentName: text, fromSessionId: text, handoffId: text, isHandoffReply: flag,
  startedAt: time, completedAt: time, errorMessage: text, streaming: flag,
  parts: Schema.mutable(Schema.Array(part)),
}))))

/** Normalize legacy persisted native user messages that carry signed Apex agent/handoff envelopes. */
function normalizeNativeTranscriptMessages(messages: readonly TranscriptMessage[]): TranscriptMessage[] {
  return messages.map((message) => {
    if (message.role !== 'user' || !message.parts.length || !message.parts.every((p) => p.type === 'text')) return message
    const joined = message.parts.map((p) => (p.type === 'text' ? p.text : '')).join('\n')
    const parsed = parseApexAgentMessage(joined)
    if (!parsed) return message
    return {
      ...message,
      role: 'agent',
      ...(parsed.fromTitle ? { agentName: parsed.fromTitle } : {}),
      fromSessionId: parsed.fromSessionId,
      ...(parsed.handoffId ? { handoffId: parsed.handoffId } : {}),
      ...(parsed.isHandoffReply !== undefined ? { isHandoffReply: parsed.isHandoffReply } : {}),
      parts: [{ type: 'text', text: parsed.text }],
    }
  })
}

const headChars = 24_576
const tailChars = 8_192
const storageLimit = headChars + tailChars
const jsonSmallStringLimit = 512

function truncateStorageText(value: string, head: number, tail: number, suffix: string): string {
  const omitted = value.length - (head + tail)
  if (omitted <= 0) return value
  return `${value.slice(0, head)}\n…[truncated ${omitted} chars${suffix}]…\n${value.slice(-tail)}`
}

function measureLongStrings(value: unknown, threshold: number): { count: number; totalLen: number; maxLen: number } {
  if (typeof value === 'string') {
    return value.length > threshold ? { count: 1, totalLen: value.length, maxLen: value.length } : { count: 0, totalLen: 0, maxLen: 0 }
  }
  if (Array.isArray(value)) {
    let count = 0
    let totalLen = 0
    let maxLen = 0
    for (const item of value) {
      const m = measureLongStrings(item, threshold)
      count += m.count
      totalLen += m.totalLen
      if (m.maxLen > maxLen) maxLen = m.maxLen
    }
    return { count, totalLen, maxLen }
  }
  if (value && typeof value === 'object') {
    let count = 0
    let totalLen = 0
    let maxLen = 0
    for (const item of Object.values(value)) {
      const m = measureLongStrings(item, threshold)
      count += m.count
      totalLen += m.totalLen
      if (m.maxLen > maxLen) maxLen = m.maxLen
    }
    return { count, totalLen, maxLen }
  }
  return { count: 0, totalLen: 0, maxLen: 0 }
}

function compactJsonTree(value: unknown, maxStringChars: number, suffix: string, depth = 0): unknown {
  if (typeof value === 'string') {
    if (value.length <= maxStringChars) return value
    if (depth < 4) {
      const nested = compactJsonText(value, maxStringChars, suffix, depth + 1)
      if (nested !== undefined) return nested
    }
    const head = Math.max(64, Math.floor(maxStringChars * 0.75))
    const tail = Math.max(32, maxStringChars - head)
    return truncateStorageText(value, head, tail, suffix)
  }
  if (Array.isArray(value)) {
    let changed = false
    const next = value.map((item) => {
      const compact = compactJsonTree(item, maxStringChars, suffix, depth + 1)
      if (compact !== item) changed = true
      return compact
    })
    return changed ? next : value
  }
  if (value && typeof value === 'object') {
    let changed = false
    const next: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      const compact = compactJsonTree(item, maxStringChars, suffix, depth + 1)
      if (compact !== item) changed = true
      next[key] = compact
    }
    return changed ? next : value
  }
  return value
}

/**
 * Compacts an oversized JSON object/array string by truncating its long string leaves
 * while keeping the JSON structure and short metadata fields valid and parseable.
 */
export function compactJsonText(
  raw: string,
  limit = storageLimit,
  suffix = ' for transcript storage',
  depth = 0,
): string | undefined {
  const trimmed = raw.trim()
  if (
    !((trimmed.startsWith('{') && trimmed.endsWith('}'))
      || (trimmed.startsWith('[') && trimmed.endsWith(']')))
  ) {
    return undefined
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return undefined
  }
  if (!parsed || typeof parsed !== 'object') return undefined
  const { count, totalLen, maxLen } = measureLongStrings(parsed, jsonSmallStringLimit)
  if (count === 0) return undefined
  const nonLongOverhead = Math.max(0, trimmed.length - totalLen)
  const available = Math.max(256, limit - nonLongOverhead)
  let perStringBudget = Math.max(
    256,
    Math.min(maxLen > 256 ? maxLen - 1 : 256, Math.floor((available * 0.85) / count)),
  )
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const compacted = compactJsonTree(parsed, perStringBudget, suffix, depth)
    const serialized = JSON.stringify(compacted)
    if (serialized.length <= limit) return serialized
    const nextBudget = Math.floor(perStringBudget * (limit / serialized.length) * 0.85)
    if (nextBudget >= perStringBudget || nextBudget < 128) {
      const minimal = JSON.stringify(compactJsonTree(parsed, 128, suffix, depth))
      return minimal.length <= limit ? minimal : undefined
    }
    perStringBudget = nextBudget
  }
  return undefined
}

function compactPayload(value: unknown) {
  if (value === undefined) return value
  try {
    const originalChars = JSON.stringify(value)?.length
    return originalChars > storageLimit ? { truncated: true, originalChars } : value
  } catch {
    // Circular objects and BigInts cannot be persisted as JSON.
    return { truncated: true }
  }
}

function compactPart(part: MessagePart): MessagePart {
  if (part.type === 'image' && part.data && part.data.length > 65_536) {
    return { ...part, data: undefined, dataTruncated: true }
  }
  if (part.type === 'toolCall') {
    const args = compactPayload(part.args)
    return args === part.args ? part : { ...part, args }
  }
  if (part.type !== 'toolResult') return part
  const images = part.images?.some(image => image.data)
    ? part.images.map(image => image.data ? { ...image, data: undefined, dataTruncated: true } : image)
    : part.images
  const details = compactPayload(part.details)
  const omitted = part.text.length - storageLimit
  if (omitted <= 0 && details === part.details && images === part.images) return part
  const text = omitted > 0
    ? (compactJsonText(part.text) ?? truncateStorageText(part.text, headChars, tailChars, ' for transcript storage'))
    : part.text
  return { ...part, text, ...(details !== part.details && { details }), ...(images !== part.images && { images }) }
}

export function compactTranscriptForStorage(messages: readonly TranscriptMessage[]): readonly TranscriptMessage[] {
  let result = messages.length > 500 ? messages.slice(-500) : undefined
  const recent = result ?? messages
  recent.forEach((message, messageIndex) => {
    let parts: MessagePart[] | undefined
    message.parts.forEach((part, index) => {
      const compact = compactPart(part)
      if (compact === part) return
      parts ??= message.parts.slice()
      parts[index] = compact
    })
    if (parts) {
      result ??= messages.slice()
      result[messageIndex] = { ...message, parts }
    }
  })
  return result ?? messages
}

function quarantine(file: string) {
  const backup = `${file}.corrupt.${Date.now()}`
  renameSync(file, backup)
  process.emitWarning(`Invalid native session data moved to ${backup}`)
}

async function writeAtomic(file: string, value: unknown) {
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(temp, JSON.stringify(value), { flag: 'wx', mode: 0o600 })
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}

async function removeEmptyTranscript(file: string) {
  try {
    const json = await readFile(file, 'utf8')
    if (!json.trim() || /^\s*\[\s*\]\s*$/.test(json)) await rm(file, { force: true })
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
  }
}

function newestFirst(records: readonly NativeSessionRecord[]) {
  return [...records].sort((a, b) => b.updatedAt - a.updatedAt)
}

export function workspaceKey(cwd: string) {
  const path = resolve(cwd)
  return process.platform === 'win32' ? path.toLowerCase() : path
}

// A deletion must run behind any in-flight write to the same transcript.
type PendingWrite = readonly TranscriptMessage[] | NativeSessionRecord[] | null

/** One main-process owner per file. Readers see queued snapshots until atomic rename. */
export class NativeSessionStore {
  private records: NativeSessionRecord[] = []
  private readonly pending = new Map<string, PendingWrite>()
  private readonly writers = new Map<string, Promise<void>>()
  private readonly failures = new Map<string, unknown>()

  private queue(file: string, value: PendingWrite) {
    this.pending.set(file, value)
    if (this.writers.has(file)) return
    const writer = Promise.resolve().then(async () => {
      try {
        while (this.pending.has(file)) {
          const snapshot = this.pending.get(file)
          if (snapshot === null) await removeEmptyTranscript(file)
          else await writeAtomic(file, snapshot)
          this.failures.delete(file)
          if (this.pending.get(file) === snapshot) this.pending.delete(file)
        }
      } catch (error) {
        this.failures.set(file, error)
        process.emitWarning(`Could not save native session: ${String(error)}`)
      } finally {
        this.writers.delete(file)
      }
    })
    this.writers.set(file, writer)
  }

  async flush(): Promise<void> {
    while (this.writers.size) await Promise.all(this.writers.values())
    if (this.failures.size) throw new AggregateError(this.failures.values(), 'Could not save native session data')
  }

  constructor(private readonly filePath?: string) {
    if (!filePath) return
    let json: string
    try {
      json = readFileSync(filePath, 'utf8')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return
      throw error
    }
    const decoded = decodeFile(json)
    if (decoded._tag === 'Some') this.records = newestFirst(decoded.value)
    else quarantine(filePath)
  }

  getLatest(engine: Engine, cwd: string): NativeSessionRecord | undefined {
    const key = workspaceKey(cwd)
    return this.records.find((record) => record.engine === engine && !record.isSubagent && !record.archived && workspaceKey(record.cwd) === key)
  }

  list(engine?: Engine): NativeSessionRecord[] {
    return this.records.filter((record) => !record.isSubagent && (engine === undefined || record.engine === engine))
  }

  upsert(record: NativeSessionRecord): void {
    const entry = decodeRecord(record)
    this.commit(newestFirst([entry, ...this.without(entry.engine, entry.nativeSessionId)]))
  }

  remove(engine: Engine, nativeSessionId: string): void {
    const next = this.without(engine, nativeSessionId)
    if (next.length !== this.records.length) this.commit(next)
  }

  pruneEmpty(isActive: (record: NativeSessionRecord) => boolean): number {
    const retained = this.records.filter(record => {
      if (!isEmptySession(record) || isActive(record)) return true
      const file = this.transcriptPath(record.engine, record.nativeSessionId)
      if (file && !this.pending.get(file)?.length) this.queue(file, null)
      return false
    })
    const removed = this.records.length - retained.length
    if (removed) this.commit(retained)
    return removed
  }

  private without(engine: Engine, nativeSessionId: string) {
    return this.records.filter((record) => record.engine !== engine || record.nativeSessionId !== nativeSessionId)
  }

  get(engine: Engine, nativeSessionId: string) {
    return this.records.find((record) => record.engine === engine && record.nativeSessionId === nativeSessionId)
  }

  getByFilePath(filePath: string): NativeSessionRecord | undefined {
    const parsed = parseNativeSessionFile(filePath)
    return parsed ? this.get(parsed.engine, parsed.nativeSessionId) : undefined
  }

  rename(engine: Engine, nativeSessionId: string, title: string): boolean {
    const record = this.get(engine, nativeSessionId)
    if (!record) return false
    this.upsert({ ...record, title })
    return true
  }

  setArchived(engine: Engine, nativeSessionId: string, archived: boolean): boolean {
    const record = this.get(engine, nativeSessionId)
    if (!record) return false
    this.upsert({ ...record, archived })
    return true
  }

  private transcriptPath(engine: Engine, nativeSessionId: string) {
    // Opaque IDs can contain delimiters, reserved Windows names or differ only by case.
    const key = createHash('sha256').update(nativeSessionId).digest('hex')
    return this.filePath && resolve(dirname(this.filePath), 'native-transcripts', engine, `${key}.json`)
  }

  saveTranscript(engine: Engine, nativeSessionId: string, messages: readonly TranscriptMessage[]): void {
    const file = this.transcriptPath(engine, nativeSessionId)
    if (file) this.queue(file, compactTranscriptForStorage(messages))
  }

  readTranscript(engine: Engine, nativeSessionId: string): TranscriptMessage[] {
    const file = this.transcriptPath(engine, nativeSessionId)
    if (!file) return []
    const queued = this.pending.get(file)
    if (queued) return normalizeNativeTranscriptMessages(queued.filter((row): row is TranscriptMessage => 'parts' in row))
    let json: string
    try {
      json = readFileSync(file, 'utf8')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []
      throw error
    }
    const decoded = decodeTranscript(json)
    if (decoded._tag === 'Some') return normalizeNativeTranscriptMessages(decoded.value.slice(-500))
    quarantine(file)
    throw new Error('Corrupt native transcript quarantined')
  }

  async readTranscriptAsync(engine: Engine, nativeSessionId: string): Promise<TranscriptMessage[]> {
    const file = this.transcriptPath(engine, nativeSessionId)
    if (!file) return []
    const queued = this.pending.get(file)
    if (queued) return normalizeNativeTranscriptMessages(queued.filter((row): row is TranscriptMessage => 'parts' in row))
    let json: string
    try {
      json = await readFile(file, 'utf8')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []
      throw error
    }
    const decoded = decodeTranscript(json)
    if (decoded._tag === 'Some') return normalizeNativeTranscriptMessages(decoded.value.slice(-500))
    const backup = `${file}.corrupt.${Date.now()}`
    try {
      await rename(file, backup)
      process.emitWarning(`Invalid native session data moved to ${backup}`)
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
    }
    throw new Error('Corrupt native transcript quarantined')
  }

  private commit(next: NativeSessionRecord[]) {
    if (this.filePath) this.queue(this.filePath, next)
    this.records = next
  }
}

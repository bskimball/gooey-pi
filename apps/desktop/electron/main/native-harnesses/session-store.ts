import { createHash, randomUUID } from 'node:crypto'
import type { TranscriptMessage } from 'apex-core/types/api'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import * as Schema from 'effect/Schema'

const dateMillis = Schema.Finite.check(Schema.isBetween({ minimum: -8.64e15, maximum: 8.64e15 }))
const engineSchema = Schema.Literals(['codex-app-server', 'antigravity-acp'])
const bindingSchema = Schema.Struct({
  sessionId: Schema.NonEmptyString,
  syncedMessageCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
})
const recordSchema = Schema.Struct({
  engine: engineSchema,
  activeEngine: Schema.optional(engineSchema),
  bindings: Schema.optional(Schema.Struct({
    'codex-app-server': Schema.optional(bindingSchema),
    'antigravity-acp': Schema.optional(bindingSchema),
  })),
  cwd: Schema.NonEmptyString,
  nativeSessionId: Schema.NonEmptyString,
  model: Schema.optional(Schema.String),
  thinking: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  firstPrompt: Schema.optional(Schema.String),
  archived: Schema.optional(Schema.Boolean),
  isSubagent: Schema.optional(Schema.Boolean),
  importedFrom: Schema.optional(Schema.String),
  createdAt: Schema.optional(dateMillis),
  messageCount: Schema.optional(Schema.Finite),
  updatedAt: dateMillis,
})
export type NativeSessionRecord = typeof recordSchema.Type
type Engine = NativeSessionRecord['engine']
const decodeRecord = Schema.decodeUnknownSync(recordSchema)
const decodeFile = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(recordSchema)))

/** Rebase both cursors when a reopened transcript only contains the retained tail. */
export function transcriptBindings(record: NativeSessionRecord | undefined, count: number) {
  const dropped = Math.max(0, (record?.messageCount ?? count) - count)
  const bindings = { ...record?.bindings }
  if (dropped) {
    for (const engine of ['codex-app-server', 'antigravity-acp'] as const) {
      const binding = bindings[engine]
      if (binding) bindings[engine] = { ...binding, syncedMessageCount: Math.max(0, binding.syncedMessageCount - dropped) }
    }
  }
  return bindings
}

export function toNativeSessionFile(engine: Engine, nativeSessionId: string): string {
  return `native://${engine === 'codex-app-server' ? 'codex' : 'antigravity'}/${encodeURIComponent(nativeSessionId)}`
}

export function parseNativeSessionFile(value: unknown): { engine: Engine; nativeSessionId: string } | null {
  const match = typeof value === 'string' && /^native:\/\/(codex|antigravity)\/([^/?#]+)$/.exec(value)
  if (!match) return null
  try {
    const engine = match[1] === 'codex' ? 'codex-app-server' : 'antigravity-acp'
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
  Schema.Struct({ type: Schema.Literal('toolCall'), partId: text, id: text, name: Schema.String, args: Schema.optional(Schema.Unknown), title: text }),
  Schema.Struct({
    type: Schema.Literal('toolResult'), partId: text, toolCallId: text, name: text, text: Schema.String,
    images: Schema.optional(Schema.mutable(Schema.Array(image))), isError: flag, streaming: flag, interrupted: flag,
    details: Schema.optional(Schema.Unknown),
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
  timestamp: time, agentName: text, startedAt: time, completedAt: time, errorMessage: text, streaming: flag,
  parts: Schema.mutable(Schema.Array(part)),
}))))

function writeAtomic(file: string, value: unknown) {
  mkdirSync(dirname(file), { recursive: true })
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    writeFileSync(temp, JSON.stringify(value), { flag: 'wx', mode: 0o600 })
    renameSync(temp, file)
  } finally {
    rmSync(temp, { force: true })
  }
}

function newestFirst(records: readonly NativeSessionRecord[]) {
  return [...records].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 500)
}

export function workspaceKey(cwd: string) {
  const path = resolve(cwd)
  return process.platform === 'win32' ? path.toLowerCase() : path
}

/** One main-process owner per file. Publish each mutation only after the rename succeeds. */
export class NativeSessionStore {
  private records: NativeSessionRecord[] = []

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
  }

  getLatest(engine: Engine, cwd: string): NativeSessionRecord | undefined {
    const key = workspaceKey(cwd)
    return this.records.find((record) => record.engine === engine && !record.archived && workspaceKey(record.cwd) === key)
  }

  list(engine?: Engine): NativeSessionRecord[] {
    return this.records.filter((record) => engine === undefined || record.engine === engine)
  }

  upsert(record: NativeSessionRecord): void {
    const entry = decodeRecord(record)
    this.commit(newestFirst([entry, ...this.without(entry.engine, entry.nativeSessionId)]))
  }

  remove(engine: Engine, nativeSessionId: string): void {
    const next = this.without(engine, nativeSessionId)
    if (next.length !== this.records.length) this.commit(next)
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
    if (file) writeAtomic(file, messages.slice(-500))
  }

  readTranscript(engine: Engine, nativeSessionId: string): TranscriptMessage[] {
    const file = this.transcriptPath(engine, nativeSessionId)
    if (!file) return []
    try {
      const decoded = decodeTranscript(readFileSync(file, 'utf8'))
      return decoded._tag === 'Some' ? decoded.value.slice(-500) : []
    } catch {
      return []
    }
  }

  private commit(next: NativeSessionRecord[]) {
    if (this.filePath) writeAtomic(this.filePath, next)
    this.records = next
  }
}

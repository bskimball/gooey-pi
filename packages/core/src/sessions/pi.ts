import { randomBytes, randomUUID } from 'node:crypto'
import { appendFileSync, closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { mkdir, readdir, realpath, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import type { MessagePart, TranscriptMessage } from '../types/api'
import { isPathWithin, isRecord } from '../validation'
import { createBranchSummaryTranscriptReader, createBucketedCatalogIo, createBucketedMetadataParser, isBucketedSessionPath, timestampFromBucketedSessionName } from './bucketed'
import type { SessionCatalogIo } from './catalog'
import { createIncrementalMetadataReader, nodeMetadataReaderIo, type SessionMetadataReader, type SessionMetadataReaderIo } from './metadata'
import type { TranscriptFileReader } from './transcript'

/**
 * Pi session JSONL v3 layout under `~/.pi/agent/sessions/<bucket>/`:
 * - Line 1 is the `{"type":"session","version":3,...}` header
 *   everything after it is append-only entries with `id`/`parentId`
 *   forming a branch tree. The project path comes from the header `cwd` —
 *   decoding the bucket directory name is lossy for paths containing dashes.
 * - The display name rides `session_info` entries (`name`); the latest one in
 *   file order wins. There is no `title_change` entry and no in-place rewrite.
 * - File names are `<ISO timestamp with dashes>_<uuid>.jsonl`; ordering derives
 *   from the name prefix, not UUIDv7 bits.
 *
 * Everything except the display-name and `model_change` record shapes is shared
 * through `./bucketed`.
 */
export function piSessionRoot(): string {
  return join(homedir(), '.pi', 'agent', 'sessions')
}

export function piSessionBucketDir(cwd: string, root = piSessionRoot()): string {
  return join(root, `--${cwd.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`)
}

export async function createPiSessionFile(sessionRoot: string, cwd: string, beforeWrite?: (filePath: string) => void): Promise<string> {
  const id = randomUUID()
  const timestamp = new Date().toISOString()
  const bucket = piSessionBucketDir(cwd, sessionRoot)
  await mkdir(bucket, { recursive: true })
  const root = await realpath(sessionRoot)
  const directory = await realpath(bucket)
  if (!isPathWithin(root, directory)) throw new Error('Session directory is outside the session root')
  const filePath = join(directory, `${timestamp.replace(/[:.]/g, '-')}_${id}.jsonl`)
  beforeWrite?.(filePath)
  await writeFile(filePath, `${JSON.stringify({ type: 'session', version: 3, id, timestamp, cwd })}\n`, { encoding: 'utf8', flag: 'wx' })
  return filePath
}

const MAX_IMPORT_MESSAGES = 200
const MAX_IMPORT_MESSAGE_CHARS = 32_000

function summarizeImportedParts(parts: readonly MessagePart[], role: 'user' | 'assistant'): string {
  const chunks: string[] = []
  const toolNames: string[] = []
  for (const part of parts) {
    if (part.type === 'text' && part.text.trim()) {
      chunks.push(part.text.trim())
    } else if (part.type === 'agentMessage' && part.text.trim()) {
      chunks.push(part.agentName ? `[${part.agentName}] ${part.text.trim()}` : part.text.trim())
    } else if (role === 'assistant' && part.type === 'toolCall' && part.name) {
      toolNames.push(part.name)
    }
  }
  if (role === 'assistant' && toolNames.length > 0) {
    const counts = new Map<string, number>()
    for (const name of toolNames) counts.set(name, (counts.get(name) ?? 0) + 1)
    const summary = [...counts.entries()].slice(0, 8).map(([name, count]) => (count > 1 ? `${name} ×${count}` : name)).join(', ')
    chunks.push(`[Tools used: ${summary}]`)
  }
  const combined = stripNativeRouting(chunks.join('\n\n'))
  if (!combined) return ''
  return combined.length > MAX_IMPORT_MESSAGE_CHARS
    ? `${combined.slice(0, MAX_IMPORT_MESSAGE_CHARS)}\n… [truncated]`
    : combined
}

export function stripNativeRouting(text: string): string {
  return text
    .replace(/===== BEGIN GOOEYPI CAPABILITY ROUTING =====[\s\S]*?(?:===== END GOOEYPI CAPABILITY ROUTING =====|$)/g, '')
    .replace(/===== BEGIN APEX MODEL ROUTING =====[\s\S]*?(?:===== END APEX MODEL ROUTING =====|$)/g, '')
    .replace(/<!--\s*apex:(capability|model)-routing\s*-->[\s\S]*?(?:<!--\s*(?:\/apex:\1-routing|apex:\1-routing:end|apex:end-\1-routing)\s*-->|$)/gi, '')
    .replace(/\[Delegation hint:[^\]\r\n]*\]/gi, '')
    .trim()
}

function isoTimestamp(value: string | number | undefined, fallback: string): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const d = new Date(value)
    if (Number.isFinite(d.getTime())) return d.toISOString()
  }
  if (typeof value === 'string' && Number.isFinite(Date.parse(value))) return new Date(value).toISOString()
  return fallback
}

export async function createPiSessionFileFromTranscript(
  sessionRoot: string,
  cwd: string,
  options: { title?: string; messages: readonly TranscriptMessage[]; sourceFile?: string },
  beforeWrite?: (filePath: string) => void,
): Promise<string> {
  const id = randomUUID()
  const nowIso = new Date().toISOString()
  const bucket = piSessionBucketDir(cwd, sessionRoot)
  await mkdir(bucket, { recursive: true })
  const root = await realpath(sessionRoot)
  const directory = await realpath(bucket)
  if (!isPathWithin(root, directory)) throw new Error('Session directory is outside the session root')
  const filePath = join(directory, `${nowIso.replace(/[:.]/g, '-')}_${id}.jsonl`)
  const lines: string[] = [
    JSON.stringify({ type: 'session', version: 3, id, timestamp: nowIso, cwd }),
  ]
  let parentId: string | null = null
  const pushEntry = (entry: Record<string, unknown>) => {
    const entryId = randomBytes(4).toString('hex')
    lines.push(JSON.stringify({ ...entry, id: entryId, parentId }))
    parentId = entryId
  }
  const title = stripNativeRouting(options.title ?? '').slice(0, 200)
  if (title) {
    pushEntry({ type: 'session_info', timestamp: nowIso, name: title })
  }
  if (options.sourceFile) {
    pushEntry({ type: 'custom', customType: 'apex-handoff-source', timestamp: nowIso, data: { sourceFile: stripNativeRouting(options.sourceFile).slice(0, 4096) } })
  }
  const retained = options.messages.slice(-MAX_IMPORT_MESSAGES)
  for (const msg of retained) {
    if (msg.role !== 'user' && msg.role !== 'assistant' && msg.role !== 'agent') continue
    const role: 'user' | 'assistant' = msg.role === 'user' ? 'user' : 'assistant'
    const text = summarizeImportedParts(msg.parts, role)
    if (!text) continue
    const tsIso = isoTimestamp(msg.timestamp ?? msg.completedAt ?? msg.startedAt, nowIso)
    const tsMs = Date.parse(tsIso) || Date.now()
    if (role === 'user') {
      pushEntry({
        type: 'message',
        timestamp: tsIso,
        message: { role: 'user', content: [{ type: 'text', text }], timestamp: tsMs },
      })
    } else {
      pushEntry({
        type: 'message',
        timestamp: tsIso,
        message: {
          role: 'assistant',
          content: [{ type: 'text', text }],
          api: 'apex-import',
          provider: 'apex',
          model: 'native-handoff',
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: 'stop',
          timestamp: tsMs,
        },
      })
    }
  }
  beforeWrite?.(filePath)
  await writeFile(filePath, `${lines.join('\n')}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
  return filePath
}

export const piTimestampFromSessionName = timestampFromBucketedSessionName

export function createPiCatalogIo(): SessionCatalogIo {
  return createBucketedCatalogIo()
}

export function isPiSessionPath(sessionRootRealPath: string, sessionRealPath: string): boolean {
  if (isBucketedSessionPath(sessionRootRealPath, sessionRealPath)) return true
  if (!isPathWithin(sessionRootRealPath, sessionRealPath) || !sessionRealPath.endsWith('.jsonl')) return false
  const segments = relative(sessionRootRealPath, sessionRealPath).split(sep)
  return segments.length === 3 && segments[0] === 'rpc-workers' && segments[1]!.length > 0 && !segments[1]!.startsWith('.') && segments[2]!.length > 0 && !segments[2]!.startsWith('.')
}

export async function resolvePiSessionCandidate(sessionRootRealPath: string, requestedPath: string): Promise<string> {
  if (!requestedPath.endsWith(`${sep}worker.jsonl`) && !requestedPath.endsWith('/worker.jsonl')) return requestedPath
  try {
    const workerDir = await realpath(dirname(requestedPath))
    const segments = relative(sessionRootRealPath, workerDir).split(sep)
    if (segments.length !== 2 || segments[0] !== 'rpc-workers' || !segments[1] || segments[1].startsWith('.')) return requestedPath
    const entries = (await readdir(workerDir, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl') && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort()
    const latest = entries.at(-1)
    return latest ? join(workerDir, latest) : requestedPath
  } catch {
    return requestedPath
  }
}

const piMetadataParser = createBucketedMetadataParser((state, value) => {
  if (value.type === 'model_change') {
    // Pi records split `provider` + `modelId` fields (Pi's shape), unlike
    // a combined provider/id string.
    if (typeof value.modelId === 'string') state.model = value.modelId
    if (typeof value.provider === 'string') state.provider = value.provider
  } else if (value.type === 'session_info' && typeof value.name === 'string') {
    // The latest session_info name wins; an empty name falls back to the prompt.
    state.displayName = value.name
  } else if (value.type === 'custom' && value.customType === 'behavior-mode' && isRecord(value.data)) {
    const mode = value.data.mode
    const hydra = value.data.hydra
    const hydraActive = hydra === 'standard' || hydra === 'high' || hydra === 'max'
    if (mode === 'pi' || mode === 'apex' || mode === 'apex-orchestrate' || mode === 'fusion' || mode === 'utopia' || mode === 'hydra' || mode === 'work') {
      state.behaviorMode = hydraActive ? `${mode === 'utopia' ? 'utopia' : 'hydra'}:${hydra}` : mode
      const choice =
        mode === 'fusion'
          ? isRecord(value.data.fusion) && isRecord(value.data.fusion.lead)
            ? value.data.fusion.lead
            : undefined
          : isRecord(value.data.models) && isRecord(value.data.models[mode])
            ? value.data.models[mode]
            : undefined
      if (choice && typeof choice.provider === 'string' && typeof choice.modelId === 'string') {
        state.provider = choice.provider
        state.model = choice.modelId
        if (typeof choice.thinking === 'string') state.thinkingLevel = choice.thinking
      }
    }
  } else if (value.type === 'custom' && value.customType === 'orchestrate-mode' && isRecord(value.data)) {
    state.behaviorMode = value.data.enabled === true ? 'apex-orchestrate' : 'apex'
  }
})

/**
 * Pi metadata reader: the file is append-only from byte zero (no mutable title
 * slot), so the shared incremental machinery covers the whole file.
 */
export function createPiSessionMetadataReader(io: SessionMetadataReaderIo = nodeMetadataReaderIo): SessionMetadataReader {
  return createIncrementalMetadataReader(piMetadataParser, io)
}
/**
 * Append a `session_info` record to a pi session file as a fallback rename
 * when no live runtime is available. Pi's metadata reader picks up the
 * latest `session_info` name in file order, so the new name takes effect
 * immediately on the next catalog scan.
 *
 * Pi v3 entries are an id/parentId branch tree; every fixture and the
 * header comment above carry both fields. Generate a short hex id and
 * parent it to the current leaf so a later pi resume can load the file.
 */
export function appendPiSessionInfo(filePath: string, title: string): boolean {
  try {
    const parentId = currentPiLeafId(filePath)
    const record = `${JSON.stringify({
      type: 'session_info',
      id: randomBytes(4).toString('hex'),
      parentId,
      timestamp: new Date().toISOString(),
      name: title,
    })}\n`
    appendFileSync(filePath, record, 'utf8')
    return true
  } catch {
    return false
  }
}

const LEAF_READ_CHUNK_BYTES = 64 * 1024

function parsePiLeafId(rawLine: string): string | null {
  const line = rawLine.trim()
  if (!line) return null
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch {
    return null
  }
  if (!isRecord(value) || value.type === 'session' || typeof value.id !== 'string' || !value.id.trim()) return null
  return value.id
}

function currentPiLeafId(filePath: string): string | null {
  const fd = openSync(filePath, 'r')
  try {
    let position = fstatSync(fd).size
    if (position === 0) return null
    let trailing: Buffer = Buffer.alloc(0)
    while (position > 0) {
      const readSize = Math.min(LEAF_READ_CHUNK_BYTES, position)
      position -= readSize
      const chunk = Buffer.allocUnsafe(readSize)
      let bytesRead = 0
      while (bytesRead < readSize) {
        const count = readSync(fd, chunk, bytesRead, readSize - bytesRead, position + bytesRead)
        if (count === 0) break
        bytesRead += count
      }
      const slice = bytesRead === readSize ? chunk : chunk.subarray(0, bytesRead)
      const combined = trailing.length > 0 ? Buffer.concat([slice, trailing]) : slice
      let lineEnd = combined.length
      while (lineEnd > 0) {
        const nl = combined.lastIndexOf(0x0a, lineEnd - 1)
        if (nl === -1) break
        const id = parsePiLeafId(combined.subarray(nl + 1, lineEnd).toString('utf8'))
        if (id !== null) return id
        lineEnd = nl
      }
      trailing = lineEnd > 0 ? combined.subarray(0, lineEnd) : Buffer.alloc(0)
    }
    if (trailing.length > 0) return parsePiLeafId(trailing.toString('utf8'))
    return null
  } finally {
    closeSync(fd)
  }
}
export const readPiTranscript: TranscriptFileReader = createBranchSummaryTranscriptReader()

/**
 * Fully wired SessionService options for a pi session root. Construct the
 * service with a null CLI path: pi has no `list` live overlay.
 */
export function piSessionServiceOptions(sessionRoot = piSessionRoot()) {
  return {
    harness: 'pi' as const,
    sessionRoot,
    catalogIo: createPiCatalogIo(),
    catalogNameTimestamp: piTimestampFromSessionName,
    metadataReader: createPiSessionMetadataReader(),
    transcriptReader: readPiTranscript,
    isSessionPathAuthorized: isPiSessionPath,
    resolveSessionCandidate: resolvePiSessionCandidate,
    // Session files sit one bucket directory below the root; bounded one-level
    // watchers keep catalog refresh behavior identical across platforms.
    recursiveWatch: true,
    renameFile: appendPiSessionInfo,
  }
}

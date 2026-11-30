import type { Dirent, Stats } from 'node:fs'
import { readdir, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { canonicalSessionPath } from 'apex-core/session-paths'
import { createPiSessionMetadataReader, isPiSessionPath, piSessionBucketDir, piSessionRoot, readPiTranscript, resolvePiSessionCandidate } from 'apex-core/sessions/pi'
import type { SessionMetadata } from 'apex-core/sessions/metadata'
import type { TranscriptMessage } from 'apex-core/types/api'
import type { SessionSummary, TranscriptOp } from './protocol'

export const sessionBucket = piSessionBucketDir

const SESSION_LIMIT = 50
/** Extra mtime-ordered candidates inspected beyond SESSION_LIMIT so slight mtime vs. record-timestamp skew still sorts accurately. */
const CANDIDATE_WINDOW = SESSION_LIMIT + 30
const IO_CONCURRENCY = 16

/** Shared incremental metadata reader so unchanged session files are served from cache and appended files only parse new bytes. */
const sharedMetadataReader = createPiSessionMetadataReader()

export function readSessionMetadata(path: string, knownStat?: Stats): Promise<SessionMetadata> {
  return sharedMetadataReader(canonicalSessionPath(path), knownStat)
}

async function mapConcurrent<T, R>(items: readonly T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = Array.from<R>({ length: items.length })
  let next = 0
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await fn(items[index]!)
    }
  })
  await Promise.all(workers)
  return results
}

/**
 * VS Code reports Windows drive letters lowercase (`c:\…`) while Pi and Apex record them uppercase,
 * and `canonicalSessionPath` preserves drive case, so workspace paths are normalized before comparing.
 */
export function workspacePath(fsPath: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? fsPath.replace(/^[a-z](?=:)/, (drive) => drive.toUpperCase()) : fsPath
}

export function isWorkspaceProject(projectPath: string, cwd: string): boolean {
  return canonicalSessionPath(workspacePath(projectPath)) === canonicalSessionPath(workspacePath(cwd))
}

export async function listSessions(cwd: string, root = piSessionRoot()): Promise<SessionSummary[]> {
  const directory = sessionBucket(workspacePath(cwd), root)
  let entries: Dirent[]
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl'))
    .map((entry) => ({ name: entry.name, path: canonicalSessionPath(join(directory, entry.name)) }))
  if (files.length === 0) return []

  const statted = (
    await mapConcurrent(files, IO_CONCURRENCY, async (file) => {
      try {
        return { ...file, fileStat: await stat(file.path) }
      } catch {
        return null
      }
    })
  ).filter((entry): entry is NonNullable<typeof entry> => entry !== null)

  // Newest-modified first; tie-break by filename descending (Pi filenames start with ISO timestamps).
  statted.sort((a, b) => b.fileStat.mtimeMs - a.fileStat.mtimeMs || b.name.localeCompare(a.name))

  const summaries: SessionSummary[] = []
  for (let offset = 0; offset < statted.length && summaries.length < CANDIDATE_WINDOW; offset += IO_CONCURRENCY) {
    const batch = statted.slice(offset, offset + IO_CONCURRENCY)
    const batchSummaries = await Promise.all(
      batch.map(async ({ path, fileStat }): Promise<SessionSummary | null> => {
        try {
          const metadata = await sharedMetadataReader(path, fileStat)
          if (!metadata.projectPath || !isWorkspaceProject(metadata.projectPath, cwd)) return null
          return {
            path,
            id: metadata.id,
            title: metadata.title,
            preview: metadata.firstUserPreview ?? metadata.preview ?? '',
            updatedAt: metadata.updatedAt,
            messageCount: metadata.messageCount ?? 0,
          }
        } catch {
          /* A concurrently removed or incomplete file is not a catalog entry. */
          return null
        }
      }),
    )
    for (const summary of batchSummaries) {
      if (summary) summaries.push(summary)
    }
  }
  return summaries.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || a.path.localeCompare(b.path)).slice(0, SESSION_LIMIT)
}

/** Saved rows are already reduced; live events cannot represent their identity or timestamps. */
export async function sessionTranscriptOps(path: string): Promise<TranscriptOp[]> {
  return (await readPiTranscript(path, false)).map((message) => ({ kind: 'saved', message }))
}

/** Reads an authorized saved or worker session transcript under the Pi session root. */
export async function readSessionTranscript(path: string, root = piSessionRoot()): Promise<TranscriptMessage[]> {
  if (!path || typeof path !== 'string' || path.length > 4096) throw new Error('Invalid session path.')
  const rootRealPath = await realpath(root)
  const candidate = await resolvePiSessionCandidate(rootRealPath, path)
  const targetRealPath = await realpath(candidate)
  if (!isPiSessionPath(rootRealPath, targetRealPath)) throw new Error('Session path is outside the Pi session directory.')
  return readPiTranscript(targetRealPath, false)
}

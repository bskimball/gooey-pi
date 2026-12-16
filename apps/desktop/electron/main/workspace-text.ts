import type { BigIntStats } from 'node:fs'
import { open, realpath, stat, writeFile } from 'node:fs/promises'
import { relative, resolve, sep } from 'node:path'
import { isPathWithin } from 'apex-core/validation'
import * as Schema from 'effect/Schema'
import type { ProjectService } from './projects'

export const MAX_WORKSPACE_TEXT_BYTES = 256 * 1024
const MAX_WRITE_BYTES = 2 * 1024 * 1024
export const MAX_EDITOR_TEXT_BYTES = MAX_WRITE_BYTES
const decodeReadOptions = Schema.decodeUnknownSync(Schema.Struct({
  maxBytes: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_WRITE_BYTES }))),
}))
const decodePath = Schema.decodeUnknownSync(Schema.NonEmptyString.check(Schema.isMaxLength(4096), Schema.makeFilter(value => !value.includes('\0'))))
const decodeText = Schema.decodeUnknownSync(Schema.String)
const decodeRevision = Schema.decodeUnknownSync(Schema.NonEmptyString)
const isMissingFile = Schema.is(Schema.Struct({ code: Schema.Literals(['ENOENT', 'ENOTDIR']) }))
const saving = new Set<string>()
const conflict = 'File changed on disk since it was opened. Reload before saving.'

function revision(info: BigIntStats): string {
  return `${info.mtimeNs}:${info.size}`
}

async function resolveFile(root: string, pathValue: unknown) {
  const candidate = resolve(root, decodePath(pathValue))
  if (!isPathWithin(root, candidate)) throw new Error('File path is outside the active workspace')
  const target = await realpath(candidate)
  if (!isPathWithin(root, target)) throw new Error('File path resolves outside the active workspace')
  return { candidate, target, path: relative(root, candidate).split(sep).join('/') }
}

/** Read a bounded current-file preview within the requested authorized workspace. */
export async function readWorkspaceText(projects: Pick<ProjectService, 'authorizeReadOnlyCwd'>, rootValue: unknown, pathValue: unknown, optionsValue?: unknown) {
  const { maxBytes = MAX_WORKSPACE_TEXT_BYTES } = decodeReadOptions(optionsValue === undefined ? {} : optionsValue)
  const root = await projects.authorizeReadOnlyCwd(decodePath(rootValue))
  const { candidate, target, path } = await resolveFile(root, pathValue)
  if (!(await stat(target)).isFile()) throw new Error('File path is not a regular file')
  const file = await open(target, 'r')
  try {
    const initial = await file.stat({ bigint: true })
    if (!initial.isFile()) throw new Error('File path is not a regular file')
    const verify = async (): Promise<void> => {
      const current = await realpath(candidate)
      if (!isPathWithin(root, current) || current !== target) throw new Error('File path changed while reading')
      const pathStat = await stat(current, { bigint: true })
      if (!pathStat.isFile() || initial.ino === 0n || pathStat.ino !== initial.ino || pathStat.dev !== initial.dev) throw new Error('File identity changed while reading')
      await projects.authorizeReadOnlyCwd(root)
    }
    await verify()
    const size = Math.min(Number(initial.size), maxBytes + 4)
    const buffer = Buffer.alloc(size)
    let length = 0
    while (length < size) {
      const { bytesRead } = await file.read(buffer, length, size - length, length)
      if (!bytesRead) throw new Error('File changed while reading')
      length += bytesRead
    }
    const final = await file.stat({ bigint: true })
    if (final.size !== initial.size || final.mtimeNs !== initial.mtimeNs) throw new Error('File changed while reading')
    await verify()
    if (buffer.includes(0)) throw new Error('Binary files cannot be previewed as text')
    const truncated = length > maxBytes
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    try {
      // Streaming holds back a partial character at the cutoff. Validate its continuation in the lookahead.
      const text = decoder.decode(truncated ? buffer.subarray(0, maxBytes) : buffer, { stream: truncated })
      if (truncated) decoder.decode(buffer.subarray(maxBytes), { stream: initial.size > BigInt(length) })
      return { path, text, truncated, revision: revision(initial) }
    } catch {
      throw new Error('File is not valid UTF-8 text')
    }
  } finally { await file.close() }
}

export async function writeWorkspaceText(
  projects: Pick<ProjectService, 'authorizeCwd'>,
  rootValue: unknown, pathValue: unknown, textValue: unknown, expectedRevisionValue: unknown,
): Promise<{ path: string; revision: string }> {
  const text = decodeText(textValue)
  const bytes = Buffer.byteLength(text, 'utf8')
  if (bytes > MAX_WRITE_BYTES) throw new Error('Workspace text exceeds 2 MiB')
  const expected = decodeRevision(expectedRevisionValue)
  const root = await projects.authorizeCwd(decodePath(rootValue))
  try {
    return await saveFile(projects, root, pathValue, text, bytes, expected)
  } catch (error) {
    if (isMissingFile(error)) throw new Error(conflict, { cause: error })
    throw error
  }
}

async function saveFile(
  projects: Pick<ProjectService, 'authorizeCwd'>,
  root: string, pathValue: unknown, text: string, bytes: number, expected: string,
) {
  const { candidate, target, path } = await resolveFile(root, pathValue)
  const initial = await stat(target, { bigint: true })
  const key = `${initial.dev}:${initial.ino}`
  if (!initial.isFile() || revision(initial) !== expected || saving.has(key)) throw new Error(conflict)
  saving.add(key)
  try {
    // Open without truncating. Keep the verified handle through the write to avoid following a replaced link.
    const file = await open(target, 'r+')
    try {
      await projects.authorizeCwd(root)
      const current = await realpath(candidate)
      if (current !== target || !isPathWithin(root, current)) throw new Error(conflict)
      for (const info of [await stat(current, { bigint: true }), await file.stat({ bigint: true })]) {
        if (!info.isFile() || !info.ino || info.dev !== initial.dev || info.ino !== initial.ino || revision(info) !== expected) throw new Error(conflict)
      }
      await writeFile(file, text, 'utf8')
      if (BigInt(bytes) < initial.size) await file.truncate(bytes)
      return { path, revision: revision(await file.stat({ bigint: true })) }
    } finally { await file.close() }
  } finally { saving.delete(key) }
}

import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import * as S from 'effect/Schema'
import { isProjectPreviewUrl } from 'apex-core/project-preview'

const MAX_BYTES = 256 * 1024

export function safeRepoPath(path: string): boolean {
  return !/^[\\/]|[:\0]/.test(path) && path.split(/[\\/]/).every((part) =>
    part !== '..' && !/^\.git[. ]*$/i.test(part) && (part === '.' || !/[. ]$/.test(part)))
}

const text = S.String.check(S.makeFilter((value) => !!value.trim() && !value.includes('\0')))
const schema = S.Struct({
  iconPath: S.optional(text.check(S.makeFilter(safeRepoPath))),
  defaultCheckoutStrategy: S.optional(S.Literals(['worktree', 'branch'])),
  worktree: S.optional(S.Struct({
    setup: S.optional(S.Array(text)),
    teardown: S.optional(S.Array(text)),
    include: S.optional(S.Array(text)),
  })),
  scripts: S.optional(S.Array(S.Struct({
    name: text,
    command: text,
    kind: S.optional(S.Literals(['run', 'task', 'service'])),
    runOnWorktreeCreate: S.optional(S.Boolean),
    previewUrl: S.optional(text.check(S.makeFilter(isProjectPreviewUrl))),
    autoOpenPreview: S.optional(S.Boolean),
  }))),
  ignorePaths: S.optional(S.Array(text)),
})

export type ApexConfig = typeof schema.Type
const decode = S.decodeUnknownSync(S.fromJsonString(schema))

export async function readRepoManifest(root: string, name: 'apex.json' | '.worktreeinclude'): Promise<string | undefined> {
  const path = join(root, name)
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
  if (!info) return undefined
  if (!info.isFile() || info.size > MAX_BYTES) throw new Error('Expected a regular file up to 256 KiB')
  const file = await open(path, 'r')
  try {
    const current = await file.stat()
    if (current.ino !== info.ino || current.dev !== info.dev) throw new Error('File changed during read')
    const buffer = Buffer.alloc(info.size + 1)
    const { bytesRead } = await file.read(buffer)
    if (bytesRead !== info.size) throw new Error('File changed during read')
    return buffer.toString('utf8', 0, bytesRead)
  } finally {
    await file.close()
  }
}

export async function readApexConfig(root: string): Promise<ApexConfig> {
  try {
    const raw = await readRepoManifest(root, 'apex.json')
    return raw === undefined ? {} : decode(raw)
  } catch {
    console.warn('Ignoring apex.json in %s. Expected a valid project configuration up to 256 KiB.', root)
    return {}
  }
}

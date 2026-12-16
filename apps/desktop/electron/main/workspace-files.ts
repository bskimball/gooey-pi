import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, open, readdir, realpath, rename, rm } from 'node:fs/promises'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import { isPathWithin } from 'apex-core/validation'
import * as Schema from 'effect/Schema'
import type { ProjectService } from './projects'

const MAX_WRITE_BYTES = 2 * 1024 * 1024
const decodePath = Schema.decodeUnknownSync(
  Schema.NonEmptyString.check(
    Schema.isMaxLength(4096),
    Schema.makeFilter((value) => !value.includes('\0') && value.trim().length > 0),
  ),
)
const decodeOptionalText = Schema.decodeUnknownSync(Schema.UndefinedOr(Schema.String))
const isMissingFile = Schema.is(Schema.Struct({ code: Schema.Literals(['ENOENT', 'ENOTDIR']) }))
const isExistingFile = Schema.is(Schema.Struct({ code: Schema.Literal('EEXIST') }))

function resolveWorkspaceTarget(root: string, pathValue: unknown) {
  const raw = decodePath(pathValue)
  const candidate = resolve(root, raw)
  if (!isPathWithin(root, candidate)) throw new Error('File path is outside the active workspace')
  const rel = relative(root, candidate)
  if (!rel) throw new Error('Cannot modify the workspace root directory')
  const path = rel.split(sep).join('/')
  if (path.split('/').some((segment) => segment.toLowerCase() === '.git')) {
    throw new Error('Cannot modify the .git directory')
  }
  return { candidate, path }
}

async function assertAncestorSafe(root: string, candidate: string): Promise<void> {
  let cursor = dirname(candidate)
  while (true) {
    try {
      const info = await lstat(cursor)
      if (info.isSymbolicLink()) {
        const real = await realpath(cursor).catch(() => '')
        if (!real || !isPathWithin(root, real)) {
          throw new Error('File path resolves outside the active workspace')
        }
      }
      const real = await realpath(cursor)
      if (!isPathWithin(root, real)) {
        throw new Error('File path resolves outside the active workspace')
      }
      if (!info.isDirectory() && !info.isSymbolicLink()) {
        throw new Error('Parent path is not a directory')
      }
      return
    } catch (error) {
      if (!isMissingFile(error)) throw error
      const parent = dirname(cursor)
      if (parent === cursor || !isPathWithin(root, parent)) {
        throw new Error('File path is outside the active workspace')
      }
      cursor = parent
    }
  }
}

async function pathExists(candidate: string): Promise<boolean> {
  try {
    await lstat(candidate)
    return true
  } catch (error) {
    if (isMissingFile(error)) return false
    throw error
  }
}

export async function createWorkspaceFile(
  projects: Pick<ProjectService, 'authorizeCwd'>,
  rootValue: unknown,
  pathValue: unknown,
  textValue?: unknown,
): Promise<{ path: string; fullPath: string; revision: string }> {
  const text = decodeOptionalText(textValue) ?? ''
  if (Buffer.byteLength(text, 'utf8') > MAX_WRITE_BYTES) {
    throw new Error('Workspace text exceeds 2 MiB')
  }
  const root = await projects.authorizeCwd(decodePath(rootValue))
  const { candidate, path } = resolveWorkspaceTarget(root, pathValue)
  await assertAncestorSafe(root, candidate)
  if (await pathExists(candidate)) {
    throw new Error('A file or folder already exists at that path')
  }
  const parentDir = dirname(candidate)
  if (parentDir !== root) {
    await mkdir(parentDir, { recursive: true })
  }
  const realParent = await realpath(parentDir)
  if (!isPathWithin(root, realParent)) {
    throw new Error('File path resolves outside the active workspace')
  }
  await projects.authorizeCwd(root)

  let handle
  try {
    handle = await open(candidate, 'wx')
  } catch (error) {
    if (isExistingFile(error)) {
      throw new Error('A file or folder already exists at that path', { cause: error })
    }
    throw error
  }
  try {
    if (text.length > 0) {
      await handle.writeFile(text, 'utf8')
    }
    const info = await handle.stat({ bigint: true })
    return { path, fullPath: candidate, revision: `${info.mtimeNs}:${info.size}` }
  } finally {
    await handle.close()
  }
}

export async function createWorkspaceDirectory(
  projects: Pick<ProjectService, 'authorizeCwd'>,
  rootValue: unknown,
  pathValue: unknown,
): Promise<{ path: string; fullPath: string }> {
  const root = await projects.authorizeCwd(decodePath(rootValue))
  const { candidate, path } = resolveWorkspaceTarget(root, pathValue)
  await assertAncestorSafe(root, candidate)
  if (await pathExists(candidate)) {
    throw new Error('A file or folder already exists at that path')
  }
  await projects.authorizeCwd(root)
  await mkdir(candidate, { recursive: true })
  const real = await realpath(candidate)
  if (!isPathWithin(root, real)) {
    throw new Error('File path resolves outside the active workspace')
  }
  return { path, fullPath: candidate }
}

export async function renameWorkspacePath(
  projects: Pick<ProjectService, 'authorizeCwd'>,
  rootValue: unknown,
  oldPathValue: unknown,
  newPathValue: unknown,
): Promise<{ oldPath: string; path: string; fullPath: string; type: 'file' | 'directory' }> {
  const root = await projects.authorizeCwd(decodePath(rootValue))
  const source = resolveWorkspaceTarget(root, oldPathValue)
  const target = resolveWorkspaceTarget(root, newPathValue)

  const realSourceParent = await realpath(dirname(source.candidate)).catch((error) => {
    if (isMissingFile(error)) throw new Error('File or folder does not exist', { cause: error })
    throw error
  })
  if (!isPathWithin(root, realSourceParent)) {
    throw new Error('File path resolves outside the active workspace')
  }

  const sourceStat = await lstat(source.candidate, { bigint: true }).catch((error) => {
    if (isMissingFile(error)) throw new Error('File or folder does not exist', { cause: error })
    throw error
  })
  if (sourceStat.isSymbolicLink()) {
    throw new Error('Symbolic links cannot be renamed here')
  }
  const realSource = await realpath(source.candidate)
  if (!isPathWithin(root, realSource)) {
    throw new Error('File path resolves outside the active workspace')
  }
  const type = sourceStat.isDirectory() ? 'directory' : sourceStat.isFile() ? 'file' : null
  if (!type) {
    throw new Error('Only regular files and folders can be renamed')
  }
  if (source.candidate === target.candidate) {
    return { oldPath: source.path, path: target.path, fullPath: target.candidate, type }
  }

  const caseOnlyRename = source.candidate.toLowerCase() === target.candidate.toLowerCase()
  if (type === 'directory' && !caseOnlyRename && isPathWithin(source.candidate, target.candidate)) {
    throw new Error('Cannot move a folder into itself')
  }

  await assertAncestorSafe(root, target.candidate)
  try {
    const targetStat = await lstat(target.candidate, { bigint: true })
    const sameEntry =
      caseOnlyRename &&
      ((sourceStat.ino !== 0n && targetStat.ino === sourceStat.ino && targetStat.dev === sourceStat.dev) ||
        process.platform === 'win32' ||
        process.platform === 'darwin')
    if (!sameEntry) {
      throw new Error('A file or folder already exists at that path')
    }
  } catch (error) {
    if (!isMissingFile(error)) throw error
  }

  const targetParent = dirname(target.candidate)
  if (targetParent !== root) {
    await mkdir(targetParent, { recursive: true })
  }
  const realTargetParent = await realpath(targetParent)
  if (!isPathWithin(root, realTargetParent)) {
    throw new Error('File path resolves outside the active workspace')
  }
  await projects.authorizeCwd(root)
  await rename(source.candidate, target.candidate)
  return { oldPath: source.path, path: target.path, fullPath: target.candidate, type }
}

// Both arguments must be canonical paths within the already authorized tree.
async function assertCopyPaths(source: string, parent: string): Promise<void> {
  const [realSource, realParent] = await Promise.all([realpath(source), realpath(parent)])
  if (relative(source, realSource) || relative(parent, realParent)) {
    throw new Error('File path changed while duplicating')
  }
}

async function copyDirectoryContents(source: string, target: string): Promise<void> {
  for (const name of await readdir(source)) {
    if (name.toLowerCase() === '.git') continue
    const from = join(source, name)
    const to = join(target, name)
    const info = await lstat(from)
    if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) continue
    await assertCopyPaths(from, target)
    if (info.isDirectory()) {
      await mkdir(to)
      await copyDirectoryContents(from, to)
    } else {
      await copyFile(from, to, constants.COPYFILE_EXCL)
    }
  }
}

export async function duplicateWorkspacePath(
  projects: Pick<ProjectService, 'authorizeCwd'>,
  rootValue: unknown,
  pathValue: unknown,
): Promise<{ sourcePath: string; path: string; fullPath: string; type: 'file' | 'directory' }> {
  const root = await projects.authorizeCwd(decodePath(rootValue))
  const source = resolveWorkspaceTarget(root, pathValue)
  await assertAncestorSafe(root, source.candidate)
  const info = await lstat(source.candidate)
  if (info.isSymbolicLink()) throw new Error('Symbolic links cannot be duplicated here')
  if (!info.isFile() && !info.isDirectory()) throw new Error('Only regular files and folders can be duplicated')
  const realSource = await realpath(source.candidate)
  // Check the canonical path too, including aliases into .git.
  resolveWorkspaceTarget(root, realSource)
  const type = info.isDirectory() ? 'directory' : 'file'
  const extension = info.isFile() ? extname(realSource) : ''
  const stem = basename(realSource, extension)
  for (let n = 1; ; n++) {
    const name = stem + (n === 1 ? ' copy' : ' copy ' + n) + extension
    const fullPath = join(dirname(realSource), name)
    if (await pathExists(fullPath)) continue
    await projects.authorizeCwd(root)
    await assertCopyPaths(realSource, dirname(fullPath))
    try {
      if (info.isDirectory()) await mkdir(fullPath)
      else await copyFile(realSource, fullPath, constants.COPYFILE_EXCL)
    } catch (error) {
      if (isExistingFile(error)) continue
      throw error
    }
    if (info.isDirectory()) await copyDirectoryContents(realSource, fullPath)
    const path = relative(root, join(dirname(source.candidate), name)).split(sep).join('/')
    return { sourcePath: source.path, path, fullPath, type }
  }
}

export async function deleteWorkspacePath(
  projects: Pick<ProjectService, 'authorizeCwd'>,
  rootValue: unknown,
  pathValue: unknown,
): Promise<{ path: string; type: 'file' | 'directory' }> {
  const root = await projects.authorizeCwd(decodePath(rootValue))
  const target = resolveWorkspaceTarget(root, pathValue)

  const realParent = await realpath(dirname(target.candidate)).catch((error) => {
    if (isMissingFile(error)) throw new Error('File or folder does not exist', { cause: error })
    throw error
  })
  if (!isPathWithin(root, realParent)) {
    throw new Error('File path resolves outside the active workspace')
  }

  const info = await lstat(target.candidate, { bigint: true }).catch((error) => {
    if (isMissingFile(error)) throw new Error('File or folder does not exist', { cause: error })
    throw error
  })
  if (info.isSymbolicLink()) {
    throw new Error('Symbolic links cannot be deleted here')
  }
  const realTarget = await realpath(target.candidate)
  if (!isPathWithin(root, realTarget) || realTarget === root) {
    throw new Error('File path resolves outside the active workspace')
  }
  const type = info.isDirectory() ? 'directory' : info.isFile() ? 'file' : null
  if (!type) {
    throw new Error('Only regular files and folders can be deleted')
  }

  await projects.authorizeCwd(root)
  await rm(target.candidate, { recursive: type === 'directory', force: false })
  return { path: target.path, type }
}

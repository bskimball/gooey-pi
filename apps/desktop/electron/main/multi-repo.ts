import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { basename, dirname, join, posix, relative, resolve, win32 } from 'node:path'
import { homedir } from 'node:os'
import * as S from 'effect/Schema'
import { parse, type ParseError } from 'jsonc-parser'
import { comparePaths } from 'apex-core/lib/async'
import type { ProjectRepositorySummary } from '../../src/types/api'

export const IGNORED_PROJECT_DIRECTORIES: ReadonlySet<string> = new Set([
  '.git', 'node_modules', 'vendor', 'out', 'dist', 'build', 'release', 'coverage', '.next', '.venv',
  '.turbo', '.cache', '.parcel-cache', '.vite', '.nuxt', '.output', '.svelte-kit', '.pytest_cache',
  '__pycache__', '.mypy_cache', '.ruff_cache', '.tox', 'target', '.gradle',
])

/** Filesystem roots too broad to grant as a project: volume/share roots and the user's home. */
export function isBroadProjectRoot(
  pathValue: string,
  options: { platform?: NodeJS.Platform; homePath?: string } = {},
): boolean {
  const platform = options.platform ?? process.platform
  const pathApi = platform === 'win32' ? win32 : posix
  const comparable = (path: string): string => {
    const normalized = pathApi.resolve(path)
    return platform === 'win32' ? normalized.toLowerCase() : normalized
  }
  const path = comparable(pathValue)
  const root = comparable(pathApi.parse(path).root)
  const home = comparable(options.homePath ?? homedir())
  // Node's win32 parser treats an extended-length UNC namespace as the root;
  // identify its server/share boundary explicitly as well.
  const extendedUncShareRoot = platform === 'win32' && /^\\\\\?\\unc\\[^\\]+\\[^\\]+\\?$/i.test(path)
  return path === root || path === home || extendedUncShareRoot
}

const workspace = S.decodeUnknownSync(S.Struct({
  folders: S.Array(S.Struct({ path: S.String, name: S.optional(S.String) })),
}))
const maxBytes = 256 * 1024
export const MAX_WORKSPACE_FOLDERS = 32

export async function parseCodeWorkspaceFile(filePath: string) {
  if (!/\.code-workspace$/i.test(filePath) || !(await lstat(filePath)).isFile()) {
    throw new TypeError('Choose a .code-workspace file')
  }
  const handle = await open(filePath, 'r')
  const buffer = Buffer.alloc(maxBytes + 1)
  let length = 0
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > maxBytes) throw new RangeError('Workspace must be at most 256 KiB')
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length > maxBytes) throw new RangeError('Workspace must be at most 256 KiB')
  } finally {
    await handle.close()
  }
  const errors: ParseError[] = []
  const value: unknown = parse(buffer.toString('utf8', 0, length).replace(/^\uFEFF/, ''), errors, { allowTrailingComma: true })
  if (errors.length) throw new TypeError('Invalid JSONC in workspace file')
  const { folders } = workspace(value)
  const accepted = new Set<string>()
  const homePath = await realpath(homedir()).catch(() => homedir())
  for (const folder of folders) {
    if (accepted.size === MAX_WORKSPACE_FOLDERS) break
    if (!folder.path.trim() || folder.path.length > 4096) continue
    const path = resolve(dirname(filePath), folder.path)
    try {
      if (!(await lstat(path)).isDirectory()) continue
      const canonical = await realpath(path)
      if (!isBroadProjectRoot(canonical, { homePath })) accepted.add(canonical)
    } catch { /* Missing and inaccessible folders do not grant access. */ }
  }
  const [primaryFolder, ...extraFolders] = accepted
  if (!primaryFolder) throw new TypeError('Workspace has no eligible project folders')
  const name = basename(filePath).replace(/\.code-workspace$/i, '') || basename(primaryFolder)
  return { name, primaryFolder, extraFolders, skipped: folders.length - accepted.size }
}

export async function discoverProjectRepositories(rootFolders: readonly string[], ignorePaths: readonly string[] = []) {
  const result: ProjectRepositorySummary[] = []
  const ignored = new Set(ignorePaths.map(path => path.replaceAll('\\', '/').replace(/^\.\//, '').replace(/(?:\/\*\*)?\/?$/, '')))
  const roots = [...new Set(rootFolders.map(path => resolve(path)))]
  const queue = roots.map(path => ({ path, root: path, depth: 0 }))
  const seen = new Set(roots)
  // Process explicit roots first, then each depth in stable tree order.
  for (let start = 0; start < queue.length && result.length < 64;) {
    const batch = queue.slice(start, start + 8)
    start += batch.length
    const scans = await Promise.all(batch.map(async ({ path, depth }) => {
      try {
        if (!(await lstat(path)).isDirectory() || await realpath(path) !== path) return
        const git = await lstat(join(path, '.git')).catch(() => undefined)
        if (git && !git.isDirectory()) return
        const children = depth === 2 || (git && depth > 0) ? [] : await readdir(path, { withFileTypes: true }).catch(() => [])
        return { repo: Boolean(git), children }
      } catch { return }
    }))
    for (const [index, scan] of scans.entries()) {
      if (!scan || result.length >= 64) continue
      const { path, root, depth } = batch[index]
      if (scan.repo) result.push({
        name: basename(path), path, relativePath: relative(root, path).replaceAll('\\', '/') || '.',
        isPrimary: path === roots[0], isExtraFolder: depth === 0 && path !== roots[0],
      })
      for (const child of scan.children.sort((a, b) => comparePaths(a.name, b.name))) {
        if (!child.isDirectory() || child.isSymbolicLink() || IGNORED_PROJECT_DIRECTORIES.has(child.name)) continue
        const next = join(path, child.name)
        if (seen.has(next) || ignored.has(child.name) || ignored.has(relative(root, next).replaceAll('\\', '/'))) continue
        seen.add(next)
        queue.push({ path: next, root, depth: depth + 1 })
      }
    }
  }
  return result
}

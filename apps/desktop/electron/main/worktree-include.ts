import { realpathSync, type Stats } from 'node:fs'
import { lstat, mkdir, open, readdir, unlink } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { readRepoManifest, safeRepoPath } from './apex-config'

const MAX_FILES = 200
const MAX_BYTES = 50 * 1024 * 1024

function inside(root: string, path: string) {
  const rel = relative(root, path)
  return rel !== '' && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}

function matches(name: string, pattern: string) {
  const parts = pattern.split('*')
  if (parts.length === 1) return name === pattern
  const first = parts.shift()!
  const last = parts.pop()!
  if (!name.startsWith(first) || !name.endsWith(last)) return false
  let index = first.length
  for (const part of parts) {
    index = name.indexOf(part, index)
    if (index < 0) return false
    index += part.length
  }
  return index <= name.length - last.length
}

async function destination(root: string, path: string) {
  const parts = path.split('/')
  const name = parts.pop()!
  let dir = root
  for (const part of parts) {
    dir = join(dir, part)
    const info = await lstat(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return undefined
    })
    if (!info) await mkdir(dir)
    else if (!info.isDirectory()) throw new Error('Unsafe destination directory')
    if (!inside(root, realpathSync(dir))) throw new Error('Outside destination')
  }
  const file = join(dir, name)
  if (!inside(root, file)) throw new Error('Outside destination')
  return file
}

export async function copyWorktreeIncludes(sourceRoot: string, targetRoot: string, include: readonly string[] = []) {
  const copied: string[] = []
  const skipped: Array<{ path: string; reason: string }> = []
  const skip = (path: string, reason: string) => { skipped.push({ path, reason }) }
  let source: string
  let target: string
  try {
    if (!(await lstat(sourceRoot)).isDirectory() || !(await lstat(targetRoot)).isDirectory()) throw new Error('Invalid root')
    source = realpathSync(sourceRoot)
    target = realpathSync(targetRoot)
  } catch {
    skip('.', 'Missing or unsafe worktree root')
    return { copied, skipped }
  }
  const manifest = await readRepoManifest(source, '.worktreeinclude').catch(() => {
    skip('.worktreeinclude', 'Cannot read include file safely')
    return undefined
  })
  const lines = manifest?.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#')) ?? []
  const patterns = new Set([...lines, ...include])
  if (!patterns.size) return { copied, skipped }
  const seen = new Set<string>()
  const visited = new Set<string>()
  let remaining = MAX_BYTES
  let limitReached = false

  async function copy(path: string, file: string, expected: Stats) {
    if (seen.has(path)) return
    seen.add(path)
    if (copied.length >= MAX_FILES) {
      limitReached = true
      return skip(path, '200 file limit reached. Remaining matches omitted')
    }
    const input = await open(file, 'r')
    try {
      const info = await input.stat()
      if (info.dev !== expected.dev || info.ino !== expected.ino || !inside(source, realpathSync(file))) return skip(path, 'Source changed')
      if (!info.isFile() || info.size > remaining) return skip(path, '50 MiB limit or invalid file')
      const dest = await destination(target, path)
      const output = await open(dest, 'wx', info.mode & 0o777)
      try {
        if (!inside(target, realpathSync(dest))) throw new Error('Outside destination')
        const buffer = Buffer.alloc(Math.min(info.size, 64 * 1024))
        for (let left = info.size; left > 0;) {
          const { bytesRead } = await input.read(buffer, 0, Math.min(left, buffer.length))
          if (!bytesRead) throw new Error('Source changed')
          await output.writeFile(buffer.subarray(0, bytesRead))
          left -= bytesRead
        }
      } catch (error) {
        await output.close()
        await unlink(dest)
        throw error
      }
      await output.close()
      remaining -= info.size
      copied.push(path)
    } finally {
      await input.close()
    }
  }

  async function walk(dir: string, parts: string[], glob: boolean): Promise<void> {
    if (visited.size >= 10_000) {
      limitReached = true
      skip(dir || '.', 'Directory scan limit reached')
      return
    }
    const key = dir + '\0' + parts.join('/')
    if (visited.has(key)) return
    visited.add(key)
    const [pattern, ...rest] = parts
    const recursive = pattern === '**'
    if (recursive && rest.length) await walk(dir, rest, glob)
    const names = pattern.includes('*') ? await readdir(join(source, dir)) : [pattern]
    for (const name of names) {
      if (limitReached) return
      if (pattern.includes('*') && name === 'node_modules') continue
      if (!matches(name, pattern)) continue
      const path = dir ? dir + '/' + name : name
      if (!safeRepoPath(path) || name.includes('\\')) {
        skip(path, 'Unsafe path')
        continue
      }
      try {
        const file = join(source, path)
        const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
          if (glob && error.code === 'ENOENT') return undefined
          throw error
        })
        if (!info) continue
        if (info.isSymbolicLink()) {
          skip(path, 'Symbolic link')
          continue
        }
        const real = realpathSync(file)
        if (!inside(source, real) || !safeRepoPath(relative(source, real)) || real === target || inside(target, real)) {
          skip(path, 'Outside source or inside destination')
          continue
        }
        if (info.isDirectory() && (recursive || rest.length)) await walk(path, recursive ? parts : rest, glob)
        else if (info.isFile() && !rest.length) await copy(path, real, info)
        else if (!recursive && !pattern.includes('*')) skip(path, 'Expected a regular file or matching directory')
      } catch (error) {
        skip(path, (error as NodeJS.ErrnoException).code === 'EEXIST' ? 'Destination exists' : 'Cannot safely read or copy path')
      }
    }
  }

  for (const pattern of patterns) {
    if (limitReached) break
    const parts = pattern.split(/[\\/]/).filter((part) => part && part !== '.')
    if (!safeRepoPath(pattern) || !parts.length || parts.length > 256) skip(pattern, 'Unsafe pattern')
    else await walk('', parts, pattern.includes('*')).catch(() => skip(pattern, 'Cannot list source'))
  }
  return { copied, skipped }
}

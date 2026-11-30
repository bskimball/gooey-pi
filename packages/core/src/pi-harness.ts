import { accessSync, closeSync, constants, openSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'

export type ExecutableSource = string | null | (() => string | null)
export type StoredHarnessId = 'pi' | 'prime' | 'omp'
export interface PiInvocation {
  file: string
  args: string[]
}

export const WINDOWS_ENTRYPOINTS = [
  ['@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js'],
  ['@earendil-works', 'pi-coding-agent', 'dist', 'cli.js'],
  ['@mariozechner', 'pi-coding-agent', 'dist', 'cli.js'],
]

export function managedPiBinDirs(platform: NodeJS.Platform, home: string, env: NodeJS.ProcessEnv): string[] {
  const path = platform === 'win32' ? win32 : posix
  const dirs = [path.join(home, '.pi', 'agent', 'bin')]
  if (env.PI_CODING_AGENT_DIR && path.isAbsolute(env.PI_CODING_AGENT_DIR)) dirs.unshift(path.join(env.PI_CODING_AGENT_DIR, 'bin'))
  return dirs
}

function canAccessFile(file: string, mode: number): boolean {
  try {
    accessSync(file, mode)
    return statSync(file).isFile()
  } catch {
    return false
  }
}

export function readWindowsPiShim(file: string): string {
  const fd = openSync(file, 'r')
  try {
    const buffer = Buffer.alloc(16 * 1024 + 1)
    const length = readSync(fd, buffer, 0, buffer.length, 0)
    if (length > 16 * 1024) throw new Error('Windows command shim exceeds the 16 KiB limit')
    return buffer.toString('utf8', 0, length)
  } finally {
    closeSync(fd)
  }
}

export function windowsPathDirs(env: NodeJS.ProcessEnv): string[] {
  // Windows permits a semicolon inside a quoted PATH entry.
  return [env.Path, env.PATH].flatMap((value) => value?.match(/(?:[^;"]|"[^"]*")+/gu) ?? []).map((dir) => dir.replace(/^"(.*)"$/u, '$1')).filter((dir) => win32.isAbsolute(dir))
}

function windowsNode(dirs: string[], env: NodeJS.ProcessEnv, canAccess = canAccessFile): string {
  const programFiles = env.ProgramFiles ?? env.PROGRAMFILES
  if (programFiles) dirs.push(win32.join(programFiles, 'nodejs'))
  if (env.LOCALAPPDATA) dirs.push(win32.join(env.LOCALAPPDATA, 'Programs', 'nodejs'))
  for (const dir of new Set(dirs.map((dir) => win32.normalize(dir)))) {
    const node = win32.join(dir, 'node.exe')
    if (win32.isAbsolute(dir) && canAccess(node, constants.X_OK)) return node
  }
  throw new Error('Node.js was not found for the Pi command shim')
}

const standaloneNode = '%LOCALAPPDATA%\\pi-node\\current\\node.exe'
const standaloneSetup = `IF EXIST "${standaloneNode}" SET "node=${standaloneNode}"`

/** Resolve official installer and npm shims without evaluating their batch commands. */
export function officialWindowsPiInvocation(file: string, shim: string, env: NodeJS.ProcessEnv, fallbackNodeDirs: string[], canAccess = canAccessFile): PiInvocation | null {
  const directory = win32.dirname(file)
  const npm = [...shim.matchAll(/"%_prog%"[ \t]+"%dp0%\\node_modules\\([^"\r\n]+)"[ \t]+%\*[ \t]*(?:\r?$)/gmu)]
  const managed = shim.match(/^"%node%"[ \t]+"%~dp0pi-launcher\.js"[ \t]+%\*[ \t]*\r?$/gmu) ?? []
  if (npm.length + managed.length === 0) return null
  const invalid = 'The Pi command shim does not point to an official Pi installation'
  if (npm.length + managed.length !== 1) throw new Error(invalid)
  const dirs = [directory, ...fallbackNodeDirs]
  let entrypoint: string
  if (managed.length) {
    if (!canAccess(win32.join(directory, '..', 'install', 'managed-install.json'), constants.F_OK)) throw new Error(invalid)
    // The launcher selects the current release and sets PI_MANAGED_INSTALL_ROOT.
    entrypoint = win32.join(directory, 'pi-launcher.js')
    dirs.unshift(...windowsPathDirs(env))
    if (env.LOCALAPPDATA && win32.isAbsolute(env.LOCALAPPDATA) && shim.split(/\r?\n/u).includes(standaloneSetup)) dirs.unshift(win32.join(env.LOCALAPPDATA, 'pi-node', 'current'))
  } else {
    const segments = WINDOWS_ENTRYPOINTS.find((entry) => entry.join('\\') === npm[0]?.[1])
    if (!segments) throw new Error(invalid)
    entrypoint = win32.join(directory, 'node_modules', ...segments)
  }
  if (!canAccess(entrypoint, constants.F_OK)) throw new Error(invalid)
  return { file: windowsNode(dirs, env, canAccess), args: [entrypoint] }
}

/** Resolve Pi for the VS Code extension host, whose PATH may predate the installer. */
export function resolvePiExecutable(configuredPath: string, cwd = process.cwd()): PiInvocation {
  const env = process.env
  const managed = managedPiBinDirs(process.platform, homedir(), env)
  if (process.platform !== 'win32') {
    if (configuredPath) return { file: configuredPath, args: [] }
    const dirs = [...(env.PATH ?? '/usr/bin:/bin').split(':').map((dir) => posix.resolve(cwd, dir)), ...managed]
    const file = dirs.map((dir) => posix.join(dir, 'pi')).find((file) => canAccessFile(file, constants.X_OK))
    return { file: file ?? 'pi', args: [] }
  }

  const pathDirs = windowsPathDirs(env)
  const dirs = [...pathDirs, ...managed]
  if (env.APPDATA) dirs.push(win32.join(env.APPDATA, 'npm'))
  const candidates = [configuredPath, ...dirs.flatMap((dir) => [win32.join(dir, 'pi.exe'), win32.join(dir, 'pi.cmd')])]
  const nodeDirs = [...pathDirs, ...[env.NVM_SYMLINK, env.NVM_HOME].filter((dir): dir is string => Boolean(dir))]
  let firstError: Error | undefined
  for (const file of new Set(candidates)) {
    if (!file || !win32.isAbsolute(file) || !canAccessFile(file, constants.F_OK)) continue
    try {
      const ext = win32.extname(file).toLowerCase()
      if (ext === '.exe') return { file, args: [] }
      if (ext === '.js') return { file: windowsNode([...nodeDirs], env), args: [file] }
      if (ext !== '.cmd') continue
      const shim = readWindowsPiShim(file)
      const invocation = officialWindowsPiInvocation(file, shim, env, nodeDirs)
      if (invocation) return invocation
      // Older npm and local node_modules/.bin shims use different relative paths.
      const dir = win32.dirname(file)
      const relative = /"%dp0%\\([^"]+\.js)"/.exec(shim)?.[1]
      const legacy = [...WINDOWS_ENTRYPOINTS.map((parts) => win32.join(dir, 'node_modules', ...parts)), ...(relative ? [win32.join(dir, relative)] : [])].find((path) => canAccessFile(path, constants.F_OK))
      if (legacy) return { file: windowsNode([dir, ...nodeDirs], env), args: [legacy] }
    } catch (error) {
      if (error instanceof Error) firstError ??= error
    }
  }
  throw firstError ?? new Error('Pi was not found. Install Pi from https://pi.dev or set `apex.piPath` to its executable.')
}

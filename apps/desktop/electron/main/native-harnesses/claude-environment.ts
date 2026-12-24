import { accessSync, constants, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path'
import * as S from 'effect/Schema'
import type { SettingSource } from '@anthropic-ai/claude-agent-sdk'
import { MCP_TOOL_TIMEOUT_MS, withLoopbackNoProxy } from './child-environment'

interface ClaudeLookupOptions {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  homeDir?: string
  cwd?: string
}

/** Markers of an enclosing Claude Code session. User configuration such as CLAUDE_CODE_USE_BEDROCK must survive. */
const INHERITED_SESSION = /^(?:CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|ELECTRON_RUN_AS_NODE|CLAUDE_AGENT_SDK.*|CLAUDE_CODE_(?:ENTRYPOINT|EXECPATH|SSE_PORT|CHILD_.*|SESSION_.*|MESSAGING_.*|STARTER_.*))$/

export function claudeEnvironment(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const child = withLoopbackNoProxy(env)
  for (const key of Object.keys(child)) {
    if (INHERITED_SESSION.test(key) || key.toUpperCase() === 'MCP_TOOL_TIMEOUT') delete child[key]
  }
  child.MCP_TOOL_TIMEOUT = String(MCP_TOOL_TIMEOUT_MS)
  return child
}

function isInside(root: string, candidate: string): boolean {
  const path = relative(root, candidate)
  return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`))
}

/** npm and WinGet put a .cmd shim on PATH, which the SDK cannot spawn. The native binary sits next to it. */
const WINDOWS_PACKAGES = [
  ['node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'],
  ['..', 'Packages', 'Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe', 'claude.exe'],
]

function projectWorkspace(cwd: string, homeDir: string, localBin: string): string | undefined {
  let workspace: string
  try { workspace = realpathSync(cwd) } catch { return undefined }
  if (dirname(workspace) === workspace) return undefined
  let bin = localBin
  try { bin = realpathSync(localBin) } catch {
    try { bin = join(realpathSync(homeDir), '.local', 'bin') } catch { /* The user may have installed elsewhere. */ }
  }
  return isInside(workspace, bin) ? undefined : workspace
}

/** Finds the user's own Claude Code install. Apex never bundles or downloads one. */
export function resolveClaudeExecutable(options: ClaudeLookupOptions = {}): string {
  const env = options.env ?? process.env
  const windows = (options.platform ?? process.platform) === 'win32'
  const name = windows ? 'claude.exe' : 'claude'
  const explicit = env.APEX_CLAUDE_BIN?.trim()
  const homeDir = options.homeDir ?? homedir()
  const localBin = join(homeDir, '.local', 'bin')
  const directories = [
    localBin,
    ...(env.PATH ?? env.Path ?? '').split(delimiter)
      .map((entry) => windows ? entry.trim().replace(/^"(.*)"$/, '$1').trim() : entry.trim())
      .filter(isAbsolute),
  ]
  const candidates = explicit ? [explicit] : directories.flatMap((directory) => [
    join(directory, name),
    ...(windows ? WINDOWS_PACKAGES.map((segments) => join(directory, ...segments)) : []),
  ])
  const workspace = options.cwd && !explicit ? projectWorkspace(options.cwd, homeDir, localBin) : undefined
  for (const candidate of candidates) {
    if (!isAbsolute(candidate)) continue
    try {
      const resolved = realpathSync(candidate)
      if (windows && !resolved.toLowerCase().endsWith('.exe')) continue
      if ((workspace && isInside(workspace, resolved)) || !statSync(resolved).isFile()) continue
      accessSync(resolved, constants.X_OK)
      return resolved
    } catch { /* Missing or not executable. */ }
  }
  throw new Error('Claude Code was not found. Install it, run `claude auth login`, or set APEX_CLAUDE_BIN to its absolute path.')
}

const decodeTrust = S.decodeUnknownOption(S.fromJsonString(S.Struct({
  projects: S.optional(S.Record(S.String, S.Struct({ hasTrustDialogAccepted: S.optional(S.Boolean) }))),
})))

/**
 * A folder's own settings can run hooks and pre-approve tools, so they load only where the user has
 * already accepted Claude Code's trust prompt. The user's own settings always load.
 */
export function claudeSettingSources(cwd: string, options: ClaudeLookupOptions = {}): SettingSource[] {
  const env = options.env ?? process.env
  const windows = (options.platform ?? process.platform) === 'win32'
  const key = (path: string) => {
    const normalized = path.replaceAll('\\', '/').replace(/(.)\/+$/, '$1')
    return windows ? normalized.toLowerCase() : normalized
  }
  let contents = ''
  try { contents = readFileSync(join(env.CLAUDE_CONFIG_DIR?.trim() || options.homeDir || homedir(), '.claude.json'), 'utf8') } catch { /* Claude Code has never run. */ }
  const decoded = decodeTrust(contents)
  const projects = decoded._tag === 'Some' ? decoded.value.projects ?? {} : {}
  const trusted = new Set(Object.entries(projects).filter(([, project]) => project.hasTrustDialogAccepted).map(([path]) => key(path)))
  for (let path = cwd; ; path = dirname(path)) {
    if (trusted.has(key(path))) return ['user', 'project', 'local']
    if (dirname(path) === path) return ['user']
  }
}

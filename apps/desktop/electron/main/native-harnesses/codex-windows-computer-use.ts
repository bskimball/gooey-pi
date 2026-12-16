import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { win32 } from 'node:path'
import { promisify } from 'node:util'
import * as S from 'effect/Schema'

const server = S.Struct({
  command: S.optional(S.String),
  enabled: S.optional(S.Boolean),
  env: S.optional(S.Record(S.String, S.String)),
})
const decode = S.decodeUnknownOption(
  S.Struct({
    config: S.Struct({
      mcp_servers: S.Struct({ node_repl: S.optional(server), cua_repl: S.optional(server) }),
      notify: S.optional(S.NullOr(S.Array(S.String))),
    }),
  }),
)

const packageRoot = /^[a-z]:\\(?:Program Files\\)?WindowsApps\\OpenAI\.Codex_\d+\.\d+\.\d+\.\d+_(?:x64|arm64|x86)__2p2nqsd0c76g0$/i
const bin = 'app\\resources\\cua_node\\bin'
const repl = win32.join(bin, 'node_repl.exe')
const notifyExe = win32.join(bin, 'node_modules', '@oai', 'sky', 'bin', 'windows', 'codex-computer-use.exe')
const pathVariables = ['NODE_REPL_NODE_PATH', 'NODE_REPL_NODE_MODULE_DIRS', 'NODE_REPL_TRUSTED_CODE_PATHS', 'CODEX_CLI_PATH']

async function installedPackage() {
  const powershell = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const { stdout } = await promisify(execFile)(
    powershell,
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "Get-AppxPackage -Name OpenAI.Codex | Where-Object { $_.PackageFamilyName -eq 'OpenAI.Codex_2p2nqsd0c76g0' -and $_.Status -eq 'Ok' } | Select-Object -ExpandProperty InstallLocation",
    ],
    { windowsHide: true, timeout: 4000, maxBuffer: 4096 },
  )
  return stdout.trim()
}

async function isFile(path: string) {
  try {
    return (await stat(path)).isFile()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

interface Overrides {
  servers?: Record<string, { command: string; env: Record<string, string> }>
  notify?: string[]
}

// Only patch existing registrations. Re-registering a plugin-owned server as a
// user server would lose its plugin identity and its enablement checks.
export async function windowsComputerUseOverrides(readConfig: () => Promise<unknown>, lookup = installedPackage, exists = isFile): Promise<Overrides> {
  try {
    const result = decode(await readConfig())
    if (result._tag === 'None') return {}
    const { mcp_servers, notify } = result.value.config
    const overrides: Overrides = {}
    let current: string | undefined
    for (const [name, registration] of Object.entries(mcp_servers)) {
      const command = registration?.command
      if (!command || registration.enabled === false || !command.toLowerCase().endsWith('\\' + repl)) continue
      const previous = command.slice(0, -repl.length - 1)
      if (!packageRoot.test(previous) || (await exists(command))) continue
      if (!current) {
        current = await lookup()
        if (!packageRoot.test(current) || !(await exists(win32.join(current, repl))) || !(await exists(win32.join(current, bin, 'node.exe')))) return {}
      }
      const env: Record<string, string> = {}
      for (const key of pathVariables) {
        const value = registration.env?.[key]
        if (!value) continue
        const updated = value
          .split(';')
          .map((path) => (path.toLowerCase().startsWith(previous.toLowerCase() + '\\') ? current + path.slice(previous.length) : path))
          .join(';')
        if (updated !== value) env[key] = updated
      }
      overrides.servers ??= {}
      overrides.servers[name] = { command: win32.join(current, repl), env }
      if (notify?.[0]?.toLowerCase() === win32.join(previous, notifyExe).toLowerCase() && (await exists(win32.join(current, notifyExe)))) {
        overrides.notify = [win32.join(current, notifyExe), ...notify.slice(1)]
      }
    }
    return overrides
  } catch {
    // Older app servers or unavailable Windows package services must not block a thread.
    return {}
  }
}

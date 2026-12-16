import { win32 } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { windowsComputerUseOverrides } from '../../apps/desktop/electron/main/native-harnesses/codex-windows-computer-use'

const old = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1201.5006.0_x64__2p2nqsd0c76g0'
const current = 'D:\\WindowsApps\\OpenAI.Codex_26.1212.4238.0_x64__2p2nqsd0c76g0'
const bin = (root: string) => win32.join(root, 'app', 'resources', 'cua_node', 'bin')
const command = (root: string) => win32.join(bin(root), 'node_repl.exe')
const notify = (root: string) => win32.join(bin(root), 'node_modules', '@oai', 'sky', 'bin', 'windows', 'codex-computer-use.exe')
const config = (root: string) => ({
  command: command(root),
  env: {
    NODE_REPL_NODE_PATH: win32.join(bin(root), 'node.exe'),
    NODE_REPL_NODE_MODULE_DIRS: win32.join(bin(root), 'node_modules'),
    NODE_REPL_TRUSTED_CODE_PATHS: ['C:\\Users\\test\\.codex', win32.join(bin(root), 'node_modules')].join(';'),
    CODEX_CLI_PATH: win32.join(root, 'app', 'resources', 'codex.exe'),
  },
})
const exists = async (path: string) => path.startsWith(current)

describe('Windows Store Computer Use updates', () => {
  it('repairs only stale package paths without copying secrets or replacing other server settings', async () => {
    const lookup = vi.fn(async () => current)
    const stale = config(old)
    const read = async () => ({
      config: {
        mcp_servers: {
          node_repl: { ...stale, enabled_tools: ['js'], env: { ...stale.env, OTHER: old } },
          cua_repl: stale,
          custom: stale,
        },
        notify: [notify(old), 'turn-ended'],
      },
    })
    expect(await windowsComputerUseOverrides(read, lookup, exists)).toEqual({
      servers: { node_repl: config(current), cua_repl: config(current) },
      notify: [notify(current), 'turn-ended'],
    })
    expect(lookup).toHaveBeenCalledOnce()
  })

  it('leaves plugin ownership, custom notification hooks and disabled servers intact', async () => {
    const read = async () => ({
      config: {
        mcp_servers: { node_repl: config(old), cua_repl: { ...config(old), enabled: false } },
        notify: ['custom.exe', notify(old)],
      },
    })
    expect(await windowsComputerUseOverrides(read, async () => current, exists)).toEqual({ servers: { node_repl: config(current) } })
  })

  it('skips Windows package discovery for healthy, unrelated, or missing registrations', async () => {
    const lookup = vi.fn(async () => current)
    for (const node_repl of [config(current), config('C:\\custom'), config(old.replace('2p2nqsd0c76g0', 'unknown')), undefined]) {
      expect(await windowsComputerUseOverrides(async () => ({ config: { mcp_servers: { node_repl } } }), lookup, exists)).toEqual({})
    }
    expect(lookup).not.toHaveBeenCalled()
  })

  it('keeps the original configuration when discovery fails or the new package is incomplete', async () => {
    const read = async () => ({ config: { mcp_servers: { node_repl: config(old) } } })
    expect(
      await windowsComputerUseOverrides(
        read,
        async () => 'C:\\untrusted',
        async (path) => path.startsWith('C:\\untrusted'),
      ),
    ).toEqual({})
    expect(
      await windowsComputerUseOverrides(
        read,
        async () => current,
        async (path) => path === command(current),
      ),
    ).toEqual({})
    expect(await windowsComputerUseOverrides(read, vi.fn().mockRejectedValue(new Error('timeout')), exists)).toEqual({})
    expect(await windowsComputerUseOverrides(vi.fn().mockRejectedValue(new Error('unsupported')))).toEqual({})
  })
})

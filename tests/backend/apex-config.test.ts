import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readApexConfig } from '../../apps/desktop/electron/main/apex-config'
import { collectWorktreeSetupCommands, discoverProjectScripts } from '../../apps/desktop/electron/main/project-scripts'
import { autoPreview, availableProjectScripts, scriptTarget } from '../../apps/desktop/src/lib/project-scripts'

let root: string
function config(value: unknown) {
  writeFileSync(join(root, 'apex.json'), JSON.stringify(value))
  return readApexConfig(root)
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'apex-config-'))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

describe('apex.json', () => {
  it('defaults silently when absent and warns on malformed or oversized files', async () => {
    expect(await readApexConfig(root)).toEqual({})
    expect(console.warn).not.toHaveBeenCalled()
    for (const raw of ['{', 'null', '[]', '{"scripts":false}', '{}'.padEnd(256 * 1024 + 1)]) {
      writeFileSync(join(root, 'apex.json'), raw)
      expect(await readApexConfig(root)).toEqual({})
    }
    expect(console.warn).toHaveBeenCalledTimes(5)
    writeFileSync(join(root, 'apex.json'), '{"ignorePaths":[]}'.padEnd(256 * 1024))
    expect(await readApexConfig(root)).toEqual({ ignorePaths: [] })
  })

  it.each(['../icon', 'a/../icon', '..\\icon', '/tmp/icon', 'C:\\icon', '\\\\server\\share', '.git/config'])('rejects icon path %s', async (iconPath) => {
    expect(await config({ iconPath })).toEqual({})
    expect(console.warn).toHaveBeenCalled()
  })

  it.each(['https://example.com', 'http://localhost.evil', 'http://localhost@evil.org', 'http://user@localhost',
    'file:///etc', 'javascript:alert(1)', 'ws://127.0.0.1', 'http://127.1', 'http://2130706433', 'http://0.0.0.0',
    'http://127.0.0.2', 'http://[::2]', 'http://localhost:99999', 'http://localhost\\@example.com'])('rejects preview %s at both boundaries', async (previewUrl) => {
    const script = { name: 'dev', command: 'serve', previewUrl, autoOpenPreview: true }
    expect(await config({ scripts: [script] })).toEqual({})
    expect(autoPreview(scriptTarget(script))).toBeUndefined()
  })

  it.each(['http://localhost:8080', 'https://127.0.0.1/foo?bar', 'http://[::1]:4000/'])('prioritizes configured scripts and preserves preview %s', async (previewUrl) => {
    const script = { name: 'dev', command: 'serve', kind: 'service', previewUrl, autoOpenPreview: true, runOnWorktreeCreate: true }
    const data = {
      iconPath: 'assets/logo.svg', defaultCheckoutStrategy: 'branch', ignorePaths: ['dist'],
      worktree: { setup: ['install'], teardown: ['stop'], include: ['.env'] },
      scripts: [script, { name: 'other', command: 'echo hello', kind: 'task' }],
    }
    const parsed = await config(data)
    expect(parsed).toEqual(data)
    expect(collectWorktreeSetupCommands(parsed)).toEqual(['install', 'serve'])
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { dev: 'other', build: 'build' } }))
    const scripts = await discoverProjectScripts(root)
    expect(scripts).toEqual([...data.scripts.map(item => ({ ...item, source: 'apex.json' })), { name: 'build', command: 'npm run build' }])
    expect(autoPreview(scriptTarget(scripts[0]))).toBe(previewUrl)
    expect(autoPreview({ previewUrl })).toBeUndefined()
  })

  it('offers manual setup and teardown only for granted projects', () => {
    const apexConfig = { worktreeSetupCommands: ['prepare'], worktreeTeardownCommands: ['cleanup'], ignorePaths: [] }
    expect(availableProjectScripts({ apexConfig }).map(script => scriptTarget(script).hookCommands)).toEqual([['prepare'], ['cleanup']])
    expect(availableProjectScripts({ apexConfig, inferred: true })).toEqual([])
    expect(availableProjectScripts({ apexConfig, readOnly: true })).toEqual([])
  })
})

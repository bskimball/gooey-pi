import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { copyWorktreeIncludes } from '../../apps/desktop/electron/main/worktree-include'

let root: string
let source: string
let target: string
function put(path: string, content = path) {
  const file = join(source, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'worktree-include-'))
  source = join(root, 'source')
  target = join(root, 'target')
  mkdirSync(source)
  mkdirSync(target)
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('worktree includes', () => {
  it('merges lists, handles recursive and segment globs, and copies each match once', async () => {
    expect(await copyWorktreeIncludes(source, target)).toEqual({ copied: [], skipped: [] })
    put('.worktreeinclude', '  # local files\r\n\r\n.env \n.env.*\ncerts/**')
    const expected = ['.env', '.env.local', 'certs/key', 'certs/dev/nested/key', 'config/a.local.json']
    for (const path of [...expected, 'config/a.json', 'config/deeper/a.local.json']) put(path)
    const result = await copyWorktreeIncludes(source, target, ['config/*.local.json', 'certs/**/key', '.env'])
    expect(result.copied.sort()).toEqual(expected.sort())
    expect(result.skipped).toEqual([])
    for (const path of expected) expect(readFileSync(join(target, path), 'utf8')).toBe(path)
  })

  it('rejects unsafe paths, skips Git metadata and preserves existing destinations', async () => {
    put('../outside')
    put('.git/config')
    put('tracked')
    writeFileSync(join(target, 'tracked'), 'keep')
    const result = await copyWorktreeIncludes(source, target, ['../outside', 'a/../../outside', '..\\outside', 'C:/outside', '/outside', '.git/config', '**'])
    expect(result.copied).toEqual([])
    expect(result.skipped.length).toBeGreaterThanOrEqual(8)
    expect(readFileSync(join(target, 'tracked'), 'utf8')).toBe('keep')
    expect(existsSync(join(target, '.git'))).toBe(false)
  })

  it('does not traverse source or destination links, including while making parents', async () => {
    const outside = join(root, 'outside')
    mkdirSync(outside)
    put('../outside/secret')
    put('dest/nested/file')
    symlinkSync(outside, join(source, 'src'), 'junction')
    symlinkSync(outside, join(target, 'dest'), 'junction')
    const result = await copyWorktreeIncludes(source, target, ['src/secret', 'dest/nested/file', '**'])
    expect(result.copied).toEqual([])
    expect(result.skipped.map(item => item.path)).toContain('dest/nested/file')
    expect(existsSync(join(outside, 'nested'))).toBe(false)
    expect(existsSync(join(target, 'src'))).toBe(false)
  })

  it('stops at 200 files', async () => {
    for (let i = 0; i < 201; i++) put('file-' + i)
    const result = await copyWorktreeIncludes(source, target, ['file-*'])
    expect(result.copied).toHaveLength(200)
    expect(result.skipped).toHaveLength(1)
  })

  it('enforces aggregate byte limits and preserves binary content across chunks', async () => {
    const data = Buffer.alloc(65537, 7)
    writeFileSync(join(source, 'small'), data)
    put('large')
    truncateSync(join(source, 'large'), 50 * 1024 * 1024)
    const result = await copyWorktreeIncludes(source, target, ['small', 'large'])
    expect(result.copied).toEqual(['small'])
    expect(result.skipped[0].reason).toContain('50 MiB')
    expect(readFileSync(join(target, 'small')).equals(data)).toBe(true)
    expect(existsSync(join(target, 'large'))).toBe(false)
  })
})

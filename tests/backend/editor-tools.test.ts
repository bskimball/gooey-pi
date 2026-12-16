import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as filesystem from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearEditorToolsCache,
  diagnoseWorkspaceFile,
  formatWorkspaceText,
  mapVsCodeDiagnostics,
  parseBiomeDiagnostics,
  parseEslintDiagnostics,
  parseOxlintDiagnostics,
  parseRuffDiagnostics,
} from '../../apps/desktop/electron/main/editor-tools'

vi.mock('node:fs/promises', async (importOriginal) => ({ ...await importOriginal<typeof import('node:fs/promises')>() }))

const dirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  clearEditorToolsCache()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function project(withTools = true) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'apex editor & tools-')))
  dirs.push(root)
  mkdirSync(join(root, 'src'))
  const path = join('src', 'file & test.ts')
  const target = join(root, path)
  writeFileSync(target, '/*é*/ const café = 1;\nif (true) {}\n')
  writeFileSync(join(root, '.oxlintrc.json'), JSON.stringify({ rules: { 'no-constant-condition': 'error', 'no-unused-vars': 'error' } }))
  if (withTools) symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'junction')
  const projects = { authorizeReadOnlyCwd: vi.fn(async () => root) }
  return { root, path, target, projects }
}

const vscodeItem = {
  message: 'Check the type',
  source: 'ts',
  severity: 'information',
  start: { line: 2, column: 3 },
  end: { line: 4, column: 5 },
}

function bridge() {
  const matchingWindow = { windowId: '1', appName: 'VS Code', workspaceFolders: [], activeFile: null, openFiles: [], tabCount: 0, updatedAt: '' }
  return {
    getState: vi.fn(async () => ({ connected: true, matchingWindow, windows: [matchingWindow] })),
    editorRequest: vi.fn(async () => ({ diagnostics: [vscodeItem] })),
  }
}

describe('workspace editor tools', () => {
  it('caches local tool searches per authorized root until expiry or reset', async () => {
    const { root, path, projects } = project(false)
    const access = vi.spyOn(filesystem, 'access')
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    await formatWorkspaceText(projects, root, path, '')
    expect(access).toHaveBeenCalled()
    access.mockClear()
    await formatWorkspaceText(projects, root, 'src/other.ts', '')
    expect(access).not.toHaveBeenCalled()
    clock.mockReturnValue(now + 15_001)
    await formatWorkspaceText(projects, root, path, '')
    expect(access).toHaveBeenCalled()
    access.mockClear()
    clearEditorToolsCache()
    await formatWorkspaceText(projects, root, path, '')
    expect(access).toHaveBeenCalled()
  })

  it('keys system tool lookups by PATH and executable name', async () => {
    const { root, projects } = project(false)
    const access = vi.spyOn(filesystem, 'access')
    vi.stubEnv('PATH', root)
    await formatWorkspaceText(projects, root, 'file.py', '')
    await formatWorkspaceText(projects, root, 'other.py', '')
    expect(access).toHaveBeenCalledTimes(1)
    await formatWorkspaceText(projects, root, 'file.go', '')
    expect(access).toHaveBeenCalledTimes(2)
    vi.stubEnv('PATH', join(root, 'src'))
    await formatWorkspaceText(projects, root, 'file.py', '')
    expect(access).toHaveBeenCalledTimes(3)
  })

  it('shares concurrent checks for one revision and rechecks after a save', async () => {
    const { root, path, projects, target } = project(false)
    const editor = bridge()
    let finish!: () => void
    const gate = new Promise<void>(resolve => { finish = resolve })
    editor.editorRequest.mockImplementationOnce(async () => {
      await gate
      return { diagnostics: [vscodeItem] }
    })
    const first = diagnoseWorkspaceFile(projects, editor, root, path)
    await vi.waitFor(() => expect(editor.editorRequest).toHaveBeenCalledOnce())
    const stat = vi.spyOn(filesystem, 'stat')
    const second = diagnoseWorkspaceFile(projects, editor, root, target)
    await vi.waitFor(() => expect(stat).toHaveBeenCalled())
    await stat.mock.results[0].value
    writeFileSync(target, 'export {}')
    await diagnoseWorkspaceFile(projects, editor, root, path)
    finish()
    expect(await first).toEqual(await second)
    expect(editor.editorRequest).toHaveBeenCalledTimes(2)
    expect(projects.authorizeReadOnlyCwd).toHaveBeenCalledTimes(3)
  })

  it('skips source reads for a clean oxlint report', async () => {
    const { root, path, projects, target } = project()
    writeFileSync(target, 'export const value = 1\n')
    const open = vi.spyOn(filesystem, 'open')
    expect(await diagnoseWorkspaceFile(projects, undefined, root, path)).toEqual({ source: 'oxlint', diagnostics: [] })
    expect(open).not.toHaveBeenCalled()
  })

  it('uses real oxfmt on stdin from a nested file without modifying disk', async () => {
    const { root, path, target, projects } = project()
    const original = readFileSync(target, 'utf8')
    const result = await formatWorkspaceText(projects, root, path, 'const   x=1')
    expect(projects.authorizeReadOnlyCwd).toHaveBeenCalledWith(root)
    expect(result).toMatchObject({ changed: true, formatter: 'oxfmt' })
    expect(result.text).toMatch(/^const x = 1;?\r?\n$/)
    expect(await formatWorkspaceText(projects, root, target, result.text)).toEqual({ ...result, changed: false })
    expect(readFileSync(target, 'utf8')).toBe(original)
  })

  it('preserves input on an oxfmt syntax error', async () => {
    const { root, path, projects } = project()
    const text = 'const ='
    expect(await formatWorkspaceText(projects, root, path, text)).toEqual({ text, changed: false, formatter: null })
  })

  it('preserves input when a formatter emits invalid UTF-8 with exit code zero', async () => {
    const { root, path, projects } = project(false)
    const bin = join(root, 'node_modules', '.bin')
    mkdirSync(bin, { recursive: true })
    let entry = join(bin, 'prettier')
    if (process.platform === 'win32') {
      writeFileSync(entry + '.cmd', '@exit /b 1')
      entry = join(root, 'node_modules', 'prettier', 'bin', 'prettier.cjs')
      mkdirSync(join(root, 'node_modules', 'prettier', 'bin'), { recursive: true })
    }
    writeFileSync(entry, '#!/usr/bin/env node\nprocess.stdout.write(process.argv[3])', { mode: 0o755 })
    const text = 'const  x=1'
    expect(await formatWorkspaceText(projects, root, path, text)).toEqual({ text: join(root, path), changed: true, formatter: 'prettier' })
    writeFileSync(entry, '#!/usr/bin/env node\nprocess.stdout.write(Buffer.from([255]))')
    expect(await formatWorkspaceText(projects, root, path, text)).toEqual({ text, changed: false, formatter: null })
  })

  it('stops discovery at the authorized root and skips absent tools', async () => {
    const { root, projects } = project()
    const nested = join(root, 'src')
    expect((await formatWorkspaceText(projects, root, 'src/new.ts', 'const x=1')).formatter).toBe('oxfmt')
    projects.authorizeReadOnlyCwd.mockResolvedValue(nested)
    const text = 'const  x=1'
    expect(await formatWorkspaceText(projects, nested, 'new.ts', text)).toEqual({ text, changed: false, formatter: null })
    expect(await diagnoseWorkspaceFile(projects, undefined, nested, 'file & test.ts')).toEqual({ source: 'none', diagnostics: [] })
  })

  it('falls back to real oxlint findings after a bridge error, including Unicode columns', async () => {
    const { root, path, projects } = project()
    const editor = bridge()
    editor.editorRequest.mockRejectedValueOnce(new Error('window closed'))
    const result = await diagnoseWorkspaceFile(projects, editor, root, path)
    expect(result.source).toBe('oxlint')
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ line: 1, column: 13, endColumn: 17, message: expect.stringContaining('café') }),
        expect.objectContaining({ line: 2, column: 5, endColumn: 9, severity: 'error' }),
      ]),
    )
  })

  it('prefers the matching VS Code window even for an empty report', async () => {
    const { root, path, projects, target } = project()
    const editor = bridge()
    expect(await diagnoseWorkspaceFile(projects, editor, root, path)).toEqual({ source: 'vscode', diagnostics: mapVsCodeDiagnostics({ diagnostics: [vscodeItem] }) })
    expect(editor.getState).toHaveBeenCalledWith(root)
    expect(editor.editorRequest).toHaveBeenCalledWith(root, 'editor.diagnostics', { path: target })
    editor.editorRequest.mockResolvedValueOnce({ diagnostics: [] })
    expect(await diagnoseWorkspaceFile(projects, editor, root, path)).toEqual({ source: 'vscode', diagnostics: [] })
  })

  it('rejects traversal, symlink escapes, NULs and oversized UTF-8 input before invoking tools', async () => {
    const { root, projects, path } = project(false)
    const external = project(false)
    symlinkSync(external.root, join(root, 'link'), 'junction')
    const editor = bridge()
    for (const invalid of ['../file.ts', external.target, join('link', path), 'bad\0.ts']) {
      await expect(formatWorkspaceText(projects, root, invalid, 'ok')).rejects.toThrow()
      await expect(diagnoseWorkspaceFile(projects, editor, root, invalid)).rejects.toThrow()
    }
    await expect(formatWorkspaceText(projects, root, path, 'é'.repeat(1024 * 1024 + 1))).rejects.toThrow(/2 MiB/)
    projects.authorizeReadOnlyCwd.mockRejectedValue(new Error('denied'))
    await expect(diagnoseWorkspaceFile(projects, editor, root, path)).rejects.toThrow('denied')
    expect(editor.getState).not.toHaveBeenCalled()
  })
})

describe('diagnostic adapters', () => {
  it('reads oxlint primary spans and warnings', () => {
    const item = { message: 'unused', severity: 'warning', labels: [{ span: { line: 2, column: 6, length: 4 } }] }
    expect(parseOxlintDiagnostics(JSON.stringify({ diagnostics: [item] }))).toEqual([{ source: 'oxlint', message: 'unused', severity: 'warning', line: 2, column: 6, endLine: 2, endColumn: 10 }])
  })

  it('maps ESLint numeric severity and defaults missing locations', () => {
    expect(
      parseEslintDiagnostics([
        {
          messages: [
            { message: 'a', severity: 2, line: 4, column: 1, endLine: 5, endColumn: 2 },
            { message: 'b', severity: 1 },
          ],
        },
      ]),
    ).toEqual([
      { source: 'eslint', message: 'a', severity: 'error', line: 4, column: 1, endLine: 5, endColumn: 2 },
      { source: 'eslint', message: 'b', severity: 'warning', line: 1, column: 1, endLine: 1, endColumn: 2 },
    ])
  })

  it('converts multiline Biome byte offsets to UTF-16 positions', () => {
    const item = { description: 'check', severity: 'warning', location: { sourceCode: 'é\n😀x\ny', span: [7, 10] } }
    expect(parseBiomeDiagnostics({ diagnostics: [item] })).toEqual([{ source: 'biome', message: 'check', severity: 'warning', line: 2, column: 3, endLine: 3, endColumn: 2 }])
  })

  it('reuses one UTF-8 buffer for repeated Biome source text, including out-of-order spans', () => {
    const sourceCode = 'é\n😀x\ny'
    const diagnostics = [[8, 9], [0, 2], [7, 8]].map(span => ({ description: 'check', severity: 'warning', location: { sourceCode, span } }))
    const from = vi.spyOn(Buffer, 'from')
    const results = parseBiomeDiagnostics({ diagnostics })
    const allocations = from.mock.calls.filter(([value]) => value === sourceCode)
    from.mockRestore()
    expect(allocations).toHaveLength(1)
    expect(results.map(({ line, column }) => [line, column])).toEqual([[2, 4], [1, 1], [2, 3]])
  })

  it('normalizes explicit Ruff severities and defaults to error', () => {
    const item = { message: 'unused', location: { row: 1, column: 8 }, end_location: { row: 1, column: 10 } }
    expect(parseRuffDiagnostics([{ ...item, severity: 'warn' }, { ...item, severity: 'hint' }, item]).map(d => d.severity)).toEqual(['warning', 'hint', 'error'])
  })

  it('maps Ruff row and column ranges', () => {
    expect(parseRuffDiagnostics([{ message: 'unused', location: { row: 1, column: 8 }, end_location: { row: 1, column: 10 } }])).toEqual([
      { source: 'ruff', message: 'unused', severity: 'error', line: 1, column: 8, endLine: 1, endColumn: 10 },
    ])
  })

  it('keeps bridge positions one-based, normalizes information and caps findings', () => {
    const diagnostics = mapVsCodeDiagnostics({ diagnostics: Array.from({ length: 201 }, () => ({ ...vscodeItem })) })
    expect(diagnostics).toHaveLength(200)
    expect(diagnostics[0]).toEqual({ source: 'ts', message: 'Check the type', severity: 'info', line: 2, column: 3, endLine: 4, endColumn: 5 })
  })
})

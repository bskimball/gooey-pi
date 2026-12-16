import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  diagnoseWorkspaceFile,
  formatWorkspaceText,
  mapVsCodeDiagnostics,
  parseBiomeDiagnostics,
  parseEslintDiagnostics,
  parseOxlintDiagnostics,
  parseRuffDiagnostics,
} from '../../apps/desktop/electron/main/editor-tools'

const dirs: string[] = []
afterEach(() => {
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

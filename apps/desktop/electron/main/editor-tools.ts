import { constants } from 'node:fs'
import { access, lstat, open, realpath, stat } from 'node:fs/promises'
import { basename, delimiter, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import type { EditorDiagnosticsResult, EditorFormatResult } from 'apex-core/types/api'
import { isPathWithin } from 'apex-core/validation'
import * as Schema from 'effect/Schema'
import type { EditorBridgeServer } from './editor-bridge'
import { mapVsCodeDiagnostics, parseBiomeDiagnostics, parseEslintDiagnostics, parseOxlintDiagnostics, parseRuffDiagnostics } from './editor-diagnostics'
import { runProcess } from './process-utils'
import type { ProjectService } from './projects'

export { mapVsCodeDiagnostics, parseBiomeDiagnostics, parseEslintDiagnostics, parseOxlintDiagnostics, parseRuffDiagnostics }

type Projects = Pick<ProjectService, 'authorizeReadOnlyCwd'>
type Bridge = Pick<EditorBridgeServer, 'getState' | 'editorRequest'>
const maxTextBytes = 2 * 1024 * 1024
const decodeText = Schema.decodeUnknownSync(Schema.String)
const decodePath = Schema.decodeUnknownSync(
  Schema.NonEmptyString.check(
    Schema.isMaxLength(4096),
    Schema.makeFilter((value) => !value.includes('\0')),
  ),
)
const missing = Schema.is(Schema.Struct({ code: Schema.Literal('ENOENT') }))
const javascript = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts'])
const web = new Set([...javascript, '.json', '.jsonc', '.css', '.scss', '.html', '.md', '.markdown', '.yaml', '.yml'])

async function workspaceFile(projects: Projects, rootValue: unknown, pathValue: unknown) {
  const root = await projects.authorizeReadOnlyCwd(decodePath(rootValue))
  const candidate = resolve(root, decodePath(pathValue))
  if (!isPathWithin(root, candidate)) throw new Error('File path is outside the active workspace')
  // A new buffer may lack a file. Resolve its parent, but never treat a dangling link as a new file.
  const entry = await lstat(candidate).catch((error) => {
    if (!missing(error)) throw error
    return null
  })
  const target = entry ? await realpath(candidate) : join(await realpath(dirname(candidate)), basename(candidate))
  if (!isPathWithin(root, target)) throw new Error('File path resolves outside the active workspace')
  if (entry && !(await stat(target)).isFile()) throw new Error('File path is not a regular file')
  return { root, target, extension: extname(target).toLowerCase(), exists: !!entry }
}

const nodeEntries = {
  oxfmt: ['oxfmt/bin/oxfmt'],
  oxlint: ['oxlint/bin/oxlint'],
  biome: ['@biomejs/biome/bin/biome'],
  prettier: ['prettier/bin/prettier.cjs', 'prettier/bin-prettier.js'],
  eslint: ['eslint/bin/eslint.js'],
}
type LocalTool = keyof typeof nodeEntries
const windows = process.platform === 'win32'

async function available(file: string) {
  try {
    await access(file, constants.X_OK)
    return (await stat(file)).isFile()
  } catch {
    return false
  }
}

// Resolve PATH explicitly so Windows never searches the workspace for node.exe or a system tool.
async function systemExecutable(name: string) {
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(directory)) continue
    const file = join(directory, windows ? name + '.exe' : name)
    if (await available(file)) return file
  }
  return null
}

async function localTool<T extends LocalTool>(root: string, target: string, names: readonly T[]) {
  for (let dir = dirname(target); isPathWithin(root, dir); dir = dirname(dir)) {
    const modules = join(dir, 'node_modules')
    for (const name of names) {
      const bin = join(modules, '.bin', name)
      const file = windows ? bin + '.exe' : bin
      if (await available(file)) return { name, file, prefix: [] }
      if (!windows || !(await available(bin + '.cmd'))) continue
      // npm's batch shims execute these package entry points. Skip cmd.exe entirely.
      for (const entry of nodeEntries[name]) {
        const script = join(modules, entry)
        if (!(await available(script))) continue
        const node = process.versions.electron ? await systemExecutable('node') : process.execPath
        if (node) return { name, file: node, prefix: [script] }
      }
    }
    if (dir === dirname(dir)) break
  }
  return null
}

async function systemTool<T extends 'ruff' | 'rustfmt' | 'gofmt'>(name: T) {
  const file = await systemExecutable(name)
  return file ? { name, file, prefix: [] } : null
}

const limits = { timeoutMs: 5000, maxBytes: 4 * 1024 * 1024, strictUtf8: true }

function formatter(root: string, target: string, extension: string) {
  if (web.has(extension)) return localTool(root, target, ['oxfmt', 'biome', 'prettier'])
  if (extension === '.py') return systemTool('ruff')
  if (extension === '.go') return systemTool('gofmt')
  if (extension === '.rs') return systemTool('rustfmt')
  return null
}

export async function formatWorkspaceText(projects: Projects, rootValue: unknown, pathValue: unknown, textValue: unknown): Promise<EditorFormatResult> {
  const text = decodeText(textValue)
  if (Buffer.byteLength(text) > maxTextBytes) throw new Error('Workspace text exceeds 2 MiB')
  const { root, target, extension } = await workspaceFile(projects, rootValue, pathValue)
  const unchanged = { text, changed: false, formatter: null }
  try {
    const tool = await formatter(root, target, extension)
    if (!tool) return unchanged
    const args = {
      oxfmt: ['--stdin-filepath', target],
      prettier: ['--stdin-filepath', target],
      biome: ['format', '--stdin-file-path', target],
      ruff: ['format', '--stdin-filename', target, '-'],
      gofmt: [],
      rustfmt: ['--emit', 'stdout'],
    }[tool.name]
    const result = await runProcess(tool.file, [...tool.prefix, ...args], { ...limits, cwd: root, input: text })
    if (result.timedOut || result.outputExceeded || result.code !== 0) return unchanged
    return { text: result.stdout, changed: result.stdout !== text, formatter: tool.name }
  } catch {
    return unchanged
  }
}

async function sourceBytes(target: string) {
  const file = await open(target, 'r')
  try {
    const size = (await file.stat()).size
    if (size > maxTextBytes) return undefined
    const buffer = Buffer.alloc(size)
    const { bytesRead } = await file.read(buffer)
    return bytesRead === size ? buffer : undefined
  } finally {
    await file.close()
  }
}

export async function diagnoseWorkspaceFile(projects: Projects, editorBridge: Bridge | undefined, rootValue: unknown, pathValue: unknown): Promise<EditorDiagnosticsResult> {
  const { root, target, extension, exists } = await workspaceFile(projects, rootValue, pathValue)
  if (editorBridge) {
    try {
      const state = await editorBridge.getState(root)
      if (state.connected && state.matchingWindow) {
        const result = await editorBridge.editorRequest(root, 'editor.diagnostics', { path: target })
        return { source: 'vscode', diagnostics: mapVsCodeDiagnostics(result) }
      }
    } catch {
      // A window can disconnect or switch projects after the state lookup.
    }
  }

  const none: EditorDiagnosticsResult = { source: 'none', diagnostics: [] }
  if (!exists) return none
  try {
    const tool = javascript.has(extension) ? await localTool(root, target, ['oxlint', 'biome', 'eslint']) : extension === '.py' ? await systemTool('ruff') : null
    if (!tool) return none
    const args = {
      oxlint: ['--format', 'json', target],
      eslint: ['--format', 'json', target],
      biome: ['lint', '--reporter', 'json', target],
      ruff: ['check', '--output-format', 'json', target],
    }[tool.name]
    const result = await runProcess(tool.file, [...tool.prefix, ...args], { ...limits, cwd: root })
    // Exit 1 also reports ordinary lint findings. Configuration and invocation failures are not findings.
    if (result.timedOut || result.outputExceeded || (result.code !== 0 && result.code !== 1)) return none
    const source = tool.name
    const parse = { oxlint: parseOxlintDiagnostics, biome: parseBiomeDiagnostics, eslint: parseEslintDiagnostics, ruff: parseRuffDiagnostics }[source]
    const bytes = source === 'oxlint' || source === 'biome' ? await sourceBytes(target) : undefined
    const diagnostics = parse(result.stdout, bytes)
    return result.code === 1 && !diagnostics.length ? none : { source, diagnostics }
  } catch {
    return none
  }
}

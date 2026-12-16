import { isAbsolute, relative, resolve, sep } from 'node:path'
import * as vscode from 'vscode'
import { desktopCanonicalPath } from 'apex-core/sessions/desktop-link'
import {
  decodeEditorBridgeDiagnosticsParams,
  decodeEditorBridgeOpenParams,
  decodeEditorBridgeReadParams,
  type EditorBridgeContext,
  type EditorBridgeDiagnosticsParams,
  type EditorBridgeOpenParams,
  type EditorBridgeReadParams,
  type EditorWorkspaceFolder,
} from 'apex-core/sessions/editor-bridge'
import { isPathWithin } from 'apex-core/validation'

const position = (value: vscode.Position) => ({ line: value.line + 1, column: value.character + 1 })
const range = (value: vscode.Range) => ({ start: position(value.start), end: position(value.end) })
const documentInfo = (document: vscode.TextDocument) => ({
  uri: document.uri.toString(),
  path: document.uri.fsPath,
  languageId: document.languageId,
  dirty: document.isDirty,
  version: document.version,
})

export function workspaceFoldersSnapshot(): EditorWorkspaceFolder[] {
  return (vscode.workspace.workspaceFolders ?? []).filter(({ uri }) => uri.scheme === 'file').map(({ name, uri }) => ({ name, uri: uri.toString(), path: uri.fsPath }))
}

async function openFolders(filter?: string) {
  const folders = await Promise.all(
    workspaceFoldersSnapshot().map(async (folder) => ({
      folder,
      root: await desktopCanonicalPath(folder.path).catch(() => null),
    })),
  )
  return folders.flatMap(({ folder, root }) => (root && (!filter || isPathWithin(root, filter)) ? [{ folder, root }] : []))
}

export async function editorContextSnapshot(rootFilter?: string): Promise<EditorBridgeContext> {
  const filter = rootFilter === undefined ? undefined : await desktopCanonicalPath(rootFilter)
  return contextForFolders(await openFolders(filter))
}

async function contextForFolders(folders: Awaited<ReturnType<typeof openFolders>>): Promise<EditorBridgeContext> {
  const roots = [...folders].sort((a, b) => b.root.length - a.root.length)
  async function scopedFile(uri: vscode.Uri) {
    if (uri.scheme !== 'file') return null
    const path = await desktopCanonicalPath(uri.fsPath).catch(() => null)
    if (!path) return null
    const match = roots.find(({ root }) => isPathWithin(root, path))
    if (!match) return null
    const relativePath = isPathWithin(match.folder.path, uri.fsPath) ? relative(match.folder.path, uri.fsPath) : relative(match.root, path)
    return { uri: uri.toString(), path: uri.fsPath, relativePath: relativePath.split(sep).join('/') }
  }

  const editor = vscode.window.activeTextEditor
  const activeFile = editor && (await scopedFile(editor.document.uri))
  const active =
    editor && activeFile && !editor.document.isClosed
      ? {
          ...documentInfo(editor.document),
          ...activeFile,
          cursor: position(editor.selection.active),
          selections: editor.selections.map((selection) => {
            const text = editor.document.getText(selection)
            return { ...range(selection), text: text.slice(0, 16000), truncated: text.length > 16000 }
          }),
        }
      : null
  const tabs = await Promise.all(
    vscode.window.tabGroups.all.flatMap((group) =>
      group.tabs.map(async (tab) => {
        const input = tab.input
        const uri = input instanceof vscode.TabInputText ? input.uri : input instanceof vscode.TabInputTextDiff ? input.modified : undefined
        const file = uri && (await scopedFile(uri))
        return file ? { ...file, active: group.isActive && tab.isActive, dirty: tab.isDirty, preview: tab.isPreview } : null
      }),
    ),
  )
  return {
    capturedAt: new Date().toISOString(),
    workspaceFolders: folders.map(({ folder }) => folder),
    active,
    tabs: tabs.filter((tab) => tab !== null),
  }
}

async function targetUri(root: string, params: EditorBridgeDiagnosticsParams) {
  if (params.path !== undefined && params.uri !== undefined) throw new TypeError('Specify either path or uri')
  const uri =
    params.uri !== undefined ? vscode.Uri.parse(params.uri, true) : params.path !== undefined ? vscode.Uri.file(resolve(params.cwd, params.path)) : vscode.window.activeTextEditor?.document.uri
  if (!uri || uri.scheme !== 'file' || !isAbsolute(uri.fsPath)) throw new TypeError('A local file is required')
  if (!isPathWithin(root, await desktopCanonicalPath(uri.fsPath))) throw new Error('Editor document is outside the requested workspace')
  return uri
}

function diagnostics(uri: vscode.Uri) {
  const items = vscode.languages.getDiagnostics(uri)
  return {
    uri: uri.toString(),
    total: items.length,
    diagnostics: items.slice(0, 200).map((item) => ({
      ...range(item.range),
      message: item.message,
      severity: ['error', 'warning', 'information', 'hint'][item.severity],
      source: item.source,
      code: typeof item.code === 'object' ? item.code.value : item.code,
    })),
    truncated: items.length > 200,
  }
}

function readDocument(document: vscode.TextDocument, { line = 1, limit = 200 }: EditorBridgeReadParams) {
  if (line > document.lineCount) throw new TypeError(`line exceeds document line count (${document.lineCount})`)
  const endLine = Math.min(document.lineCount, line + Math.min(limit, 1000) - 1)
  const text = document.getText(new vscode.Range(line - 1, 0, endLine - 1, document.lineAt(endLine - 1).text.length))
  return { ...documentInfo(document), line, endLine, lineCount: document.lineCount, text: text.slice(0, 50000), truncated: text.length > 50000 || endLine < document.lineCount }
}

async function revealDocument(document: vscode.TextDocument, params: EditorBridgeOpenParams) {
  const { line = 1, column = 1, endLine = line, endColumn = column, preserveFocus = false } = params
  if (endLine > document.lineCount || endLine < line || (endLine === line && endColumn < column)) throw new TypeError('Invalid end position')
  if (column > document.lineAt(line - 1).text.length + 1 || endColumn > document.lineAt(endLine - 1).text.length + 1) throw new TypeError('Column exceeds line length')
  const selection = new vscode.Range(line - 1, column - 1, endLine - 1, endColumn - 1)
  const editor = await vscode.window.showTextDocument(document, { selection, preview: true, preserveFocus })
  editor.revealRange(selection, vscode.TextEditorRevealType.InCenterIfOutsideViewport)
  return { ...documentInfo(document), range: range(selection) }
}

export async function scopedEditorRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
  const target = decodeEditorBridgeDiagnosticsParams(params)
  if (!isAbsolute(target.cwd)) throw new TypeError('An absolute workspace folder is required')
  const root = await desktopCanonicalPath(target.cwd)
  const folders = await openFolders(root)
  if (folders.length === 0) throw new Error('Workspace is not open in this VS Code window')
  switch (method) {
    case 'editor.context':
      return contextForFolders(folders)
    case 'editor.diagnostics':
      return diagnostics(await targetUri(root, target))
    case 'editor.read': {
      const read = decodeEditorBridgeReadParams(params)
      return readDocument(await vscode.workspace.openTextDocument(await targetUri(root, read)), read)
    }
    case 'editor.open': {
      const open = decodeEditorBridgeOpenParams(params)
      return revealDocument(await vscode.workspace.openTextDocument(await targetUri(root, open)), open)
    }
    default:
      throw new TypeError(`Unsupported editor method ${method}`)
  }
}

import * as vscode from 'vscode'
import type { EditorAskPayload } from 'apex-core/sessions/editor-bridge'
import { diagnosticPrompt, SELECTION_CHAR_LIMIT } from './editor-prompts'

const SEVERITIES = ['error', 'warning', 'information', 'hint']
const lastLine = (range: vscode.Range) => range.end.line + (range.end.character === 0 && !range.isEmpty ? 0 : 1)

export function buildAskPayload(prompt?: string, diagnosticRange?: vscode.Range): EditorAskPayload | null {
  const editor = vscode.window.activeTextEditor
  if (!editor || editor.document.uri.scheme !== 'file') return null
  const { document } = editor
  const folder = vscode.workspace.getWorkspaceFolder(document.uri)
  if (!folder || folder.uri.scheme !== 'file') return null
  const range = diagnosticRange ?? editor.selection
  return {
    path: document.uri.fsPath,
    relativePath: vscode.workspace.asRelativePath(document.uri, false),
    root: folder.uri.fsPath,
    languageId: document.languageId,
    startLine: range.start.line + 1,
    endLine: lastLine(range),
    selection: range.isEmpty ? '' : document.getText(range).slice(0, SELECTION_CHAR_LIMIT),
    prompt,
  }
}

export const FIX_DIAGNOSTIC_COMMAND = 'apex.fixDiagnostic'

export class DiagnosticActions implements vscode.CodeActionProvider {
  provideCodeActions(document: vscode.TextDocument, _range: vscode.Range, context: vscode.CodeActionContext): vscode.CodeAction[] {
    if (!vscode.workspace.getWorkspaceFolder(document.uri)) return []
    return context.diagnostics.map((diagnostic) => {
      const action = new vscode.CodeAction('Fix with Apex', vscode.CodeActionKind.QuickFix)
      const prompt = diagnosticPrompt({
        path: vscode.workspace.asRelativePath(document.uri, false),
        startLine: diagnostic.range.start.line + 1,
        endLine: lastLine(diagnostic.range),
        severity: SEVERITIES[diagnostic.severity] ?? 'problem',
        source: diagnostic.source,
        code: typeof diagnostic.code === 'object' ? diagnostic.code.value : diagnostic.code,
        message: diagnostic.message,
        lineText: document.lineAt(Math.min(diagnostic.range.start.line, document.lineCount - 1)).text,
      })
      action.diagnostics = [diagnostic]
      action.command = { command: FIX_DIAGNOSTIC_COMMAND, title: action.title, arguments: [prompt, diagnostic.range, document.uri.toString()] }
      return action
    })
  }
}

import * as stylex from '@stylexjs/stylex'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { lintGutter, setDiagnostics, type Diagnostic } from '@codemirror/lint'
import { search, searchKeymap } from '@codemirror/search'
import { Annotation, Compartment, EditorState, Transaction, type Extension } from '@codemirror/state'
import { EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import { useContext, useEffect, useLayoutEffect, useRef } from 'react'
import { useStableCallback } from '@/hooks/useStableCallback'
import type { EditorDiagnostic } from '@/types/api'
import { InspectorWindowContext } from '../InspectorWindow'
import { styles } from './editorPanel.stylex'
import { inlineAutocomplete, skipAutocompleteAnnotation, type InlineAutocompleteRequestParams } from './inlineAutocomplete'

export interface CodeEditorAutocomplete {
  enabled: boolean
  request(params: InlineAutocompleteRequestParams): Promise<string | null>
  cancel(requestId: string): void
}

export interface EditorSelection {
  fromLine: number
  toLine: number
  line: number
  column: number
  selectedText: string
}

interface CodeEditorProps {
  path: string
  value: string
  readOnly: boolean
  jumpToLine?: number
  jumpRequest?: { line: number; column: number }
  autocomplete?: CodeEditorAutocomplete
  diagnostics?: readonly EditorDiagnostic[]
  onChange(text: string): void
  onSave(): void
  onFormat?(): void
  onSelection(selection: EditorSelection): void
}

async function language(path: string): Promise<Extension> {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  if (/^[cm]?[jt]sx?$/.test(ext)) {
    return (await import('@codemirror/lang-javascript')).javascript({
      typescript: ext.includes('ts'),
      jsx: ext.endsWith('x'),
    })
  }
  switch (ext) {
    case 'json':
    case 'jsonc':
      return (await import('@codemirror/lang-json')).json()
    case 'md':
    case 'mdx':
    case 'markdown':
      return (await import('@codemirror/lang-markdown')).markdown()
    case 'css':
      return (await import('@codemirror/lang-css')).css()
    case 'htm':
    case 'html':
      return (await import('@codemirror/lang-html')).html()
    case 'py':
    case 'pyi':
      return (await import('@codemirror/lang-python')).python()
    case 'yml':
    case 'yaml':
      return (await import('@codemirror/lang-yaml')).yaml()
    case 'sql':
      return (await import('@codemirror/lang-sql')).sql()
    default:
      return []
  }
}

// CodeMirror installs its internal selectors into the view's current document.
const theme = EditorView.theme({
  '&': { height: '100%', color: 'var(--text)', backgroundColor: 'transparent' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-family-code)', fontSize: '12px', lineHeight: '1.62' },
  '.cm-content': { caretColor: 'var(--apex)', paddingTop: '8px', paddingBottom: '48px' },
  '.cm-gutters, .cm-panels': { backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)', borderColor: 'var(--border)' },
  '.cm-gutters': { borderRight: '1px solid var(--border-subtle)', backgroundColor: 'var(--canvas)' },
  '.cm-lineNumbers': { color: 'var(--text-tertiary)', fontVariantNumeric: 'tabular-nums' },
  '.cm-line': { paddingLeft: '10px' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'color-mix(in srgb, var(--apex) 6%, transparent)' },
  '.cm-activeLineGutter': { color: 'var(--text-secondary)' },
  '.cm-content ::selection, .cm-content::selection, .cm-searchMatch': { backgroundColor: 'var(--surface-selected)' },
  '&.cm-focused .cm-matchingBracket, .cm-searchMatch.cm-searchMatch-selected': { outline: '1px solid var(--apex)' },
  '.cm-textfield, .cm-button': { color: 'var(--text)', background: 'var(--surface)', borderColor: 'var(--border-strong)' },
  '.cm-lintRange-error': { backgroundImage: 'none', textDecoration: 'underline wavy var(--danger)', textUnderlineOffset: '2px' },
  '.cm-lintRange-warning': { backgroundImage: 'none', textDecoration: 'underline wavy var(--warning)', textUnderlineOffset: '2px' },
  '.cm-lintRange-info': { backgroundImage: 'none', textDecoration: 'underline wavy var(--apex)', textUnderlineOffset: '2px' },
  '.cm-diagnostic': { padding: '4px 8px', fontSize: 'var(--fs-meta)', color: 'var(--text)' },
  '.cm-diagnostic-error': { borderLeft: '3px solid var(--danger)' },
  '.cm-diagnostic-warning': { borderLeft: '3px solid var(--warning)' },
  '.cm-diagnostic-info': { borderLeft: '3px solid var(--apex)' },
  '.cm-tooltip-lint': { backgroundColor: 'var(--surface-raised)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', color: 'var(--text)' },
})
const highlighting = HighlightStyle.define([
  { tag: [tags.keyword, tags.heading, tags.tagName], color: 'light-dark(#6d28d9, #c4b5fd)' },
  { tag: [tags.string, tags.link, tags.regexp], color: 'light-dark(#0f766e, #86efac)' },
  { tag: [tags.number, tags.bool], color: 'var(--warning)' },
  { tag: [tags.typeName, tags.className], color: 'light-dark(#0369a1, #93c5fd)' },
  { tag: tags.propertyName, color: 'light-dark(#334155, #cbd5e1)' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: 'var(--apex)' },
  { tag: tags.comment, color: 'var(--text-tertiary)', fontStyle: 'italic' },
  { tag: tags.invalid, color: 'var(--danger)' },
])

function selection(state: EditorState): EditorSelection {
  const { head, from, to } = state.selection.main
  const cursor = state.doc.lineAt(head)
  return {
    fromLine: state.doc.lineAt(from).number,
    toLine: state.doc.lineAt(Math.max(from, to - 1)).number,
    line: cursor.number,
    column: head - cursor.from + 1,
    selectedText: state.sliceDoc(from, to),
  }
}

function mapDiagnostics(doc: EditorState['doc'], diagnostics?: readonly EditorDiagnostic[]): Diagnostic[] {
  if (!diagnostics?.length) return []
  return diagnostics.map((item) => {
    const startLineNum = Math.max(1, Math.min(doc.lines, Number.isFinite(item.line) ? Math.floor(item.line) : 1))
    const endLineNum = Math.max(1, Math.min(doc.lines, Number.isFinite(item.endLine) ? Math.floor(item.endLine) : startLineNum))
    const startLine = doc.line(startLineNum)
    const endLine = doc.line(endLineNum)
    const startCol = Math.max(0, Number.isFinite(item.column) ? Math.floor(item.column) - 1 : 0)
    const endCol = Math.max(0, Number.isFinite(item.endColumn) ? Math.floor(item.endColumn) - 1 : startCol)
    const from = Math.min(startLine.to, startLine.from + startCol)
    const rawTo = Math.min(endLine.to, endLine.from + endCol)
    const to = Math.max(from, rawTo)
    return {
      from,
      to,
      severity: item.severity,
      message: item.message,
      ...(item.source ? { source: item.source } : {}),
    }
  })
}

const externalValue = Annotation.define<boolean>()
const syntax = new Compartment()
const access = new Compartment()
const autocompleteCompartment = new Compartment()
const permissions = (readOnly: boolean) => [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]

export function CodeEditor({ path, value, readOnly, jumpToLine, jumpRequest, autocomplete, diagnostics, onChange, onSave, onFormat, onSelection }: CodeEditorProps) {
  const { popup } = useContext(InspectorWindowContext)
  const host = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const lastText = useRef(value)
  const autocompleteEnabled = Boolean(autocomplete?.enabled)
  const autocompleteActiveRef = useRef(autocompleteEnabled)
  const change = useStableCallback(onChange)
  const save = useStableCallback(onSave)
  const format = useStableCallback(() => {
    onFormat?.()
  })
  const report = useStableCallback(onSelection)
  const requestAutocomplete = useStableCallback((params: InlineAutocompleteRequestParams) => (autocomplete ? autocomplete.request(params) : Promise.resolve(null)))
  const cancelAutocomplete = useStableCallback((requestId: string) => {
    autocomplete?.cancel(requestId)
  })

  useLayoutEffect(() => {
    if (!host.current) return
    lastText.current = value
    autocompleteActiveRef.current = autocompleteEnabled
    const view = new EditorView({
      parent: host.current,
      doc: value,
      extensions: [
        theme,
        syntaxHighlighting(highlighting),
        syntax.of([]),
        access.of(permissions(readOnly)),
        autocompleteCompartment.of(
          autocompleteEnabled
            ? inlineAutocomplete({
                enabled: true,
                request: requestAutocomplete,
                cancel: cancelAutocomplete,
              })
            : [],
        ),
        EditorView.contentAttributes.of({ 'aria-label': path }),
        value.includes('\r\n') ? EditorState.lineSeparator.of('\r\n') : [],
        EditorView.scrollMargins.of(() => ({ bottom: 48 })),
        lineNumbers(),
        lintGutter(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        bracketMatching(),
        history(),
        search({ top: true }),
        keymap.of([
          {
            key: 'Mod-s',
            run: () => {
              save()
              return true
            },
          },
          {
            key: 'Shift-Alt-f',
            preventDefault: true,
            run: () => {
              format()
              return true
            },
          },
          indentWithTab,
          ...searchKeymap,
          ...historyKeymap,
          ...defaultKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !update.transactions.some((tr) => tr.annotation(externalValue))) {
            lastText.current = update.state.sliceDoc()
            change(lastText.current)
          }
          if (update.selectionSet || update.docChanged) report(selection(update.state))
        }),
      ],
    })
    viewRef.current = view
    report(selection(view.state))
    return () => {
      viewRef.current = null
      view.destroy()
    }
  }, [path, change, report, save, format, requestAutocomplete, cancelAutocomplete])

  useLayoutEffect(() => {
    viewRef.current?.setRoot(popup && !popup.closed ? popup.document : document)
  }, [popup, path])

  useEffect(() => {
    const view = viewRef.current
    void language(path).then(
      (extension) => {
        if (view && viewRef.current === view) view.dispatch({ effects: syntax.reconfigure(extension) })
      },
      () => {
        /* Plain text editing remains available offline. */
      },
    )
  }, [path])

  useLayoutEffect(() => {
    const view = viewRef.current
    if (view && view.state.readOnly !== readOnly) view.dispatch({ effects: access.reconfigure(permissions(readOnly)) })
  }, [readOnly])

  useLayoutEffect(() => {
    const view = viewRef.current
    if (!view || autocompleteActiveRef.current === autocompleteEnabled) return
    autocompleteActiveRef.current = autocompleteEnabled
    view.dispatch({
      effects: autocompleteCompartment.reconfigure(
        autocompleteEnabled
          ? inlineAutocomplete({
              enabled: true,
              request: requestAutocomplete,
              cancel: cancelAutocomplete,
            })
          : [],
      ),
    })
  }, [autocompleteEnabled, requestAutocomplete, cancelAutocomplete])

  useLayoutEffect(() => {
    const view = viewRef.current
    if (!view || value === lastText.current) return
    lastText.current = value
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: value },
      annotations: [externalValue.of(true), skipAutocompleteAnnotation.of(true), Transaction.addToHistory.of(false)],
    })
  }, [value])

  useLayoutEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch(setDiagnostics(view.state, mapDiagnostics(view.state.doc, diagnostics)))
  }, [diagnostics, value, path])

  useLayoutEffect(() => {
    const view = viewRef.current
    const number = jumpRequest?.line ?? jumpToLine
    if (!view || !number) return
    const line = view.state.doc.line(Math.max(1, Math.min(view.state.doc.lines, number)))
    const anchor = Math.min(line.to, line.from + Math.max(0, (jumpRequest?.column ?? 1) - 1))
    view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'center' }) })
    view.focus()
  }, [jumpToLine, jumpRequest, path])

  return <div ref={host} {...stylex.props(styles.code)} />
}

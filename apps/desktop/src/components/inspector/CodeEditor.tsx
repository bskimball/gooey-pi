import * as stylex from '@stylexjs/stylex'
import { acceptCompletion, autocompletion, completeAnyWord, type CompletionSource } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab, invertedEffects, isolateHistory } from '@codemirror/commands'
import { bracketMatching, foldGutter, foldKeymap, HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { lintGutter, setDiagnostics, type Diagnostic } from '@codemirror/lint'
import { gotoLine, openSearchPanel, search, searchKeymap } from '@codemirror/search'
import { Annotation, Compartment, EditorState, Prec, Text, Transaction, type Extension } from '@codemirror/state'
import { EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, tooltips } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import { useContext, useEffect, useImperativeHandle, useLayoutEffect, useRef, type Ref } from 'react'
import { useStableCallback } from '@/hooks/useStableCallback'
import type { EditorDiagnostic } from '@/types/api'
import { InspectorWindowContext } from '../InspectorWindow'
import { styles } from './editorPanel.stylex'
import { inlineAutocomplete, setGhostText, skipAutocompleteAnnotation, type InlineAutocompleteRequestParams } from './inlineAutocomplete'

export interface CodeEditorAutocomplete {
  enabled: boolean
  warm?(): void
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

export interface CodeEditorHandle {
  openSearch(): void
  openGotoLine(): void
}

interface CodeEditorProps {
  ref?: Ref<CodeEditorHandle>
  tabKey: object
  formatRevision: number
  resetRevision: number
  lineWrapping: boolean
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
  onSelection(selection: EditorSelection, restored?: boolean): void
}

async function language(path: string): Promise<Extension> {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  if (/^[cm]?[jt]sx?$/.test(ext)) {
    const { javascript, completionPath, scopeCompletionSource } = await import('@codemirror/lang-javascript')
    const support = javascript({
      typescript: ext.includes('ts'),
      jsx: ext.endsWith('x'),
    })
    // Offer common built-ins without exposing the renderer's window or preload bridge.
    const builtins = scopeCompletionSource({ __proto__: null, Array, Date, JSON, Map, Math, Number, Object, Promise, Set, String, console })
    const autocomplete: CompletionSource = context => {
      const target = completionPath(context)
      return target && target.path.length <= 1 ? builtins(context) : null
    }
    return [support, support.language.data.of({ autocomplete })]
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
  '&.cm-editor': { height: '100%', color: 'var(--text)', backgroundColor: 'transparent' },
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
  '.cm-tooltip.cm-tooltip-autocomplete': { zIndex: 100, backgroundColor: 'var(--surface-raised)', borderColor: 'var(--border)', color: 'var(--text)', fontFamily: 'var(--font-family-code)', fontSize: '12px' },
  '.cm-tooltip.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: 'var(--surface-selected)', color: 'var(--text)' },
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
const handlers = new Compartment()
const attributes = new Compartment()
const separator = new Compartment()
const preserveLineEndings = invertedEffects.of((transaction) => {
  if (!transaction.reconfigured || transaction.startState.lineBreak === transaction.state.lineBreak) return []
  return [separator.reconfigure(separator.get(transaction.startState) ?? [])]
})
const wrapping = new Compartment()
const access = new Compartment()
const autocompleteCompartment = new Compartment()
// An untyped fallback lets CodeMirror merge identical labels with typed locals.
const documentWords: CompletionSource = async context => {
  const result = await completeAnyWord(context)
  return result && { ...result, options: result.options.map(({ label }) => ({ label })) }
}
const localCompletions = [
  autocompletion({ selectOnOpen: false, interactionDelay: 0 }),
  // An explicit list selection wins. Otherwise Tab accepts ghost text or indents.
  Prec.highest(keymap.of([{ key: 'Tab', run: acceptCompletion }])),
  EditorState.languageData.of(() => [{ autocomplete: documentWords }]),
]
const permissions = (readOnly: boolean, parent: HTMLElement) => [
  EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly), tooltips({ parent }), readOnly ? [] : localCompletions,
]

interface CachedTab {
  state: EditorState
  scrollTop: number
  jumpToLine?: number
  jumpRequest?: CodeEditorProps['jumpRequest']
  text: string
  formatRevision: number
  resetRevision: number
}

// The file actor survives Inspector panel unmounts and renames. Closing the file releases the key.
const tabs = new WeakMap<object, CachedTab>()

function formatDiff(before: string, after: string) {
  let from = 0
  let to = before.length
  let end = after.length
  while (from < to && from < end && before[from] === after[from]) from++
  while (to > from && end > from && before[to - 1] === after[end - 1]) {
    to--
    end--
  }
  return { from, to, insert: Text.of(after.slice(from, end).split('\n')) }
}

export function CodeEditor({
  ref,
  tabKey,
  formatRevision,
  resetRevision,
  lineWrapping,
  path,
  value,
  readOnly,
  jumpToLine,
  jumpRequest,
  autocomplete,
  diagnostics,
  onChange,
  onSave,
  onFormat,
  onSelection,
}: CodeEditorProps) {
  const { popup } = useContext(InspectorWindowContext)
  const host = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const lastText = useRef(value)
  const previousFile = useRef({ tabKey, path })
  const lastJump = useRef<Pick<CachedTab, 'jumpToLine' | 'jumpRequest'>>({})
  const revisions = useRef({ formatRevision, resetRevision })
  const autocompleteEnabled = Boolean(autocomplete?.enabled && !readOnly)
  const warmAutocomplete = autocomplete?.warm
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

  useImperativeHandle(
    ref,
    () => ({
      openSearch() {
        if (viewRef.current) openSearchPanel(viewRef.current)
      },
      openGotoLine() {
        if (viewRef.current) gotoLine(viewRef.current)
      },
    }),
    [],
  )

  useLayoutEffect(() => {
    if (!host.current) return
    const cached = tabs.get(tabKey)
    tabs.delete(tabKey)
    lastJump.current = { jumpToLine: cached?.jumpToLine, jumpRequest: cached?.jumpRequest }
    lastText.current = cached?.text ?? value
    revisions.current = { formatRevision: cached?.formatRevision ?? formatRevision, resetRevision: cached?.resetRevision ?? resetRevision }
    const state =
      cached?.state ??
      EditorState.create({
        doc: value,
        extensions: [
          theme,
          syntaxHighlighting(highlighting),
          syntax.of([]),
          access.of([]),
          autocompleteCompartment.of([]),
          attributes.of([]),
          separator.of(value.includes('\r\n') ? EditorState.lineSeparator.of('\r\n') : []),
          wrapping.of([]),
          EditorView.scrollMargins.of(() => ({ bottom: 48 })),
          lineNumbers(),
          foldGutter(),
          lintGutter(),
          highlightActiveLine(),
          highlightActiveLineGutter(),
          bracketMatching(),
          history(),
          preserveLineEndings,
          search({ top: true }),
          handlers.of([]),
        ],
      })
    const active = state.update({
      effects: handlers.reconfigure([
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
          ...foldKeymap,
          ...searchKeymap,
          ...historyKeymap,
          ...defaultKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          const textChanged = update.docChanged || update.startState.lineBreak !== update.state.lineBreak
          if (textChanged && !update.transactions.some((tr) => tr.annotation(externalValue))) {
            lastText.current = update.state.sliceDoc()
            change(lastText.current)
          }
          if (update.selectionSet || textChanged) report(selection(update.state))
        }),
      ]),
    }).state
    const view = viewRef.current ?? new EditorView({ parent: host.current, state: active })
    if (viewRef.current) view.setState(active)
    viewRef.current = view
    view.scrollDOM.scrollTop = cached?.scrollTop ?? 0
    report(selection(active), Boolean(cached))
    return () => {
      // Detach callbacks and transient suggestions before caching an inactive document.
      const inactive = view.state.update({ effects: [handlers.reconfigure([]), access.reconfigure([]), autocompleteCompartment.reconfigure([])] }).state
      tabs.set(tabKey, { state: inactive, scrollTop: view.scrollDOM.scrollTop, text: lastText.current, ...revisions.current, ...lastJump.current })
    }
  }, [tabKey, change, report, save, format])

  useLayoutEffect(
    () => () => {
      viewRef.current?.destroy()
      viewRef.current = null
    },
    [],
  )

  useLayoutEffect(() => {
    const view = viewRef.current
    if (!view) return
    const renamed = previousFile.current.tabKey === tabKey && previousFile.current.path !== path
    previousFile.current = { tabKey, path }
    view.dispatch({ effects: [attributes.reconfigure(EditorView.contentAttributes.of({ 'aria-label': path })), syntax.reconfigure([])] })
    if (renamed && !view.state.selection.main.empty) report(selection(view.state))
  }, [path, tabKey, report])

  useLayoutEffect(() => {
    viewRef.current?.dispatch({ effects: wrapping.reconfigure(lineWrapping ? EditorView.lineWrapping : []) })
  }, [lineWrapping, tabKey])

  useLayoutEffect(() => {
    const view = viewRef.current
    if (!view) return
    const root = popup && !popup.closed ? popup.document : document
    view.setRoot(root)
    view.dispatch({ effects: access.reconfigure(permissions(readOnly, root.body)) })
  }, [popup, tabKey, readOnly])

  useEffect(() => {
    const view = viewRef.current
    let current = true
    void language(path).then(
      (extension) => {
        if (current && view && viewRef.current === view) view.dispatch({ effects: syntax.reconfigure(extension) })
      },
      () => {
        /* Plain text editing remains available offline. */
      },
    )
    return () => {
      current = false
    }
  }, [path, tabKey])

  useLayoutEffect(() => {
    const view = viewRef.current
    if (!view) return
    if (autocompleteEnabled) warmAutocomplete?.()
    view.dispatch({
      effects: [
        setGhostText.of(null),
        autocompleteCompartment.reconfigure(
          autocompleteEnabled
            ? [
                EditorView.domEventHandlers({ focus: () => { warmAutocomplete?.() } }),
                inlineAutocomplete({ enabled: true, request: requestAutocomplete, cancel: cancelAutocomplete }),
              ]
            : [],
        ),
      ],
    })
  }, [autocompleteEnabled, warmAutocomplete, requestAutocomplete, cancelAutocomplete, tabKey, path])

  useLayoutEffect(() => {
    const view = viewRef.current
    if (!view) return
    const formatted = revisions.current.formatRevision !== formatRevision && revisions.current.resetRevision === resetRevision
    revisions.current = { formatRevision, resetRevision }
    if (value === lastText.current) return
    lastText.current = value
    const doc = view.state.doc
    const normalized = value.replace(/\r\n?/g, '\n')
    view.dispatch({
      changes: formatted ? formatDiff(doc.toString(), normalized) : { from: 0, to: doc.length, insert: Text.of(normalized.split('\n')) },
      effects: separator.reconfigure(value.includes('\r\n') ? EditorState.lineSeparator.of('\r\n') : []),
      annotations: [externalValue.of(true), skipAutocompleteAnnotation.of(true), formatted ? isolateHistory.of('full') : Transaction.addToHistory.of(false)],
    })
  }, [value, formatRevision, resetRevision, tabKey])

  useLayoutEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch(setDiagnostics(view.state, mapDiagnostics(view.state.doc, diagnostics)))
  }, [diagnostics, path, tabKey, resetRevision])

  useLayoutEffect(() => {
    const view = viewRef.current
    if (lastJump.current.jumpRequest === jumpRequest && lastJump.current.jumpToLine === jumpToLine) return
    lastJump.current = { jumpRequest, jumpToLine }
    const number = jumpRequest?.line ?? jumpToLine
    if (!view || !number) return
    const line = view.state.doc.line(Math.max(1, Math.min(view.state.doc.lines, number)))
    const anchor = Math.min(line.to, line.from + Math.max(0, (jumpRequest?.column ?? 1) - 1))
    view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'center' }) })
    view.focus()
  }, [jumpToLine, jumpRequest, tabKey])

  return <div ref={host} {...stylex.props(styles.code)} />
}

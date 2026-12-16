import * as stylex from '@stylexjs/stylex'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { bracketMatching, HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { search, searchKeymap } from '@codemirror/search'
import { Annotation, Compartment, EditorState, Transaction, type Extension } from '@codemirror/state'
import { EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import { useContext, useEffect, useLayoutEffect, useRef } from 'react'
import { useStableCallback } from '@/hooks/useStableCallback'
import { InspectorWindowContext } from '../InspectorWindow'
import { styles } from './editorPanel.stylex'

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
  onChange(text: string): void
  onSave(): void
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
  '&': { height: '100%', color: 'var(--text)', backgroundColor: 'var(--surface)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-family-code)', fontSize: '12px', lineHeight: '1.6' },
  '.cm-content': { caretColor: 'var(--apex)' },
  '.cm-gutters, .cm-panels': { backgroundColor: 'var(--surface-subtle)', color: 'var(--text-secondary)', borderColor: 'var(--border)' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--surface-hover)' },
  '.cm-content ::selection, .cm-content::selection, .cm-searchMatch': { backgroundColor: 'var(--surface-selected)' },
  '&.cm-focused .cm-matchingBracket, .cm-searchMatch.cm-searchMatch-selected': { outline: '1px solid var(--apex)' },
  '.cm-textfield, .cm-button': { color: 'var(--text)', background: 'var(--surface)', borderColor: 'var(--border-strong)' },
})
const highlighting = HighlightStyle.define([
  { tag: [tags.keyword, tags.heading, tags.tagName], color: 'var(--apex)', fontWeight: '600' },
  { tag: [tags.string, tags.link, tags.regexp], color: 'var(--warning)' },
  { tag: [tags.number, tags.bool, tags.typeName], color: 'var(--apex)' },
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

const externalValue = Annotation.define<boolean>()
const syntax = new Compartment()
const access = new Compartment()
const permissions = (readOnly: boolean) => [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]

export function CodeEditor({ path, value, readOnly, jumpToLine, onChange, onSave, onSelection }: CodeEditorProps) {
  const { popup } = useContext(InspectorWindowContext)
  const host = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const lastText = useRef(value)
  const change = useStableCallback(onChange)
  const save = useStableCallback(onSave)
  const report = useStableCallback(onSelection)

  useLayoutEffect(() => {
    if (!host.current) return
    lastText.current = value
    const view = new EditorView({
      parent: host.current,
      doc: value,
      extensions: [
        theme,
        syntaxHighlighting(highlighting),
        syntax.of([]),
        access.of(permissions(readOnly)),
        EditorView.contentAttributes.of({ 'aria-label': path }),
        value.includes('\r\n') ? EditorState.lineSeparator.of('\r\n') : [],
        lineNumbers(),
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
  }, [path, change, report, save])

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
    if (!view || value === lastText.current) return
    lastText.current = value
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: value },
      annotations: [externalValue.of(true), Transaction.addToHistory.of(false)],
    })
  }, [value])

  useLayoutEffect(() => {
    const view = viewRef.current
    if (!view || !jumpToLine) return
    const anchor = view.state.doc.line(Math.max(1, Math.min(view.state.doc.lines, jumpToLine))).from
    view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'center' }) })
    view.focus()
  }, [jumpToLine, path])

  return <div ref={host} {...stylex.props(styles.code)} />
}

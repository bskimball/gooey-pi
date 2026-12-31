import * as stylex from '@stylexjs/stylex'
import { AnimatePresence } from 'motion/react'
import { useEffect, useMemo, useState } from 'react'
import {
  EDITOR_SELECTION_MAX_CHARS,
  editorSelectionLabel,
  singleLineExcerpt,
  type EditorSelectionContext,
} from '@/lib/editor-context'
import { PickerCaret, TrayItem, useInstantMotion } from './ContentMotion'
import { styles as composer } from './composer.stylex'
import { CaretDown, FileCode, X } from './icons'
import { ApexButton, IconButton } from './ui'
import { styles } from './vsCodeContextTray.stylex'

export function useEditorSelectionContext(editorSelection?: EditorSelectionContext | null) {
  const live = useMemo(() => {
    if (!editorSelection?.text) return undefined
    const signature = JSON.stringify([
      editorSelection.path,
      editorSelection.fullPath,
      editorSelection.startLine,
      editorSelection.endLine,
      editorSelection.text,
    ])
    return { signature, selection: editorSelection }
  }, [editorSelection])

  const [dismissed, setDismissed] = useState<string>()

  useEffect(() => {
    if (dismissed !== live?.signature) setDismissed(undefined)
  }, [dismissed, live?.signature])

  if (!live || dismissed === live.signature) return undefined

  return {
    ...live,
    dismiss: () => setDismissed(live.signature),
  }
}

export type EditorSelectionTrayState = NonNullable<ReturnType<typeof useEditorSelectionContext>>

export function EditorSelectionTray({ tray, open, onToggle, onDismiss }: {
  tray?: EditorSelectionTrayState
  open: boolean
  onToggle(): void
  onDismiss(): void
}) {
  const instant = useInstantMotion()
  const selection = tray?.selection
  const count = selection ? Math.max(1, selection.endLine - selection.startLine + 1) : 0
  const label = selection ? editorSelectionLabel(selection) : ''
  const excerpt = selection ? singleLineExcerpt(selection.text) : ''
  const title = excerpt ? `${label} — ${excerpt}` : label

  return (
    <AnimatePresence initial={false} mode="popLayout">
      {tray && selection && (
        <TrayItem key="editor-selection-chip" {...stylex.props(styles.row)}>
          <div {...stylex.props(composer.attachment, composer.terminalAttachment, styles.chip)}>
            <ApexButton
              variant="quiet"
              compact
              xstyle={composer.terminalExpand}
              icon={<FileCode size={12} />}
              title={title}
              aria-label={label}
              aria-expanded={open}
              onClick={onToggle}
              endIcon={<PickerCaret open={open} instant={instant}><CaretDown size={11} /></PickerCaret>}
            >
              <span {...stylex.props(composer.chipText)}>
                <span {...stylex.props(styles.label)}>{label}</span>
                <small {...stylex.props(composer.terminalSelected)}>
                  {count} {count === 1 ? 'line' : 'lines'}
                </small>
              </span>
            </ApexButton>
            <IconButton
              size="small"
              xstyle={composer.terminalClear}
              label="Dismiss editor selection"
              onClick={onDismiss}
            >
              <X size={12} />
            </IconButton>
          </div>
        </TrayItem>
      )}
    </AnimatePresence>
  )
}

export function EditorSelectionPreview({ selection }: { selection: EditorSelectionContext }) {
  return (
    <div {...stylex.props(styles.panel)} role="region" aria-label="Editor selection" tabIndex={0}>
      {(selection.truncated || selection.text.length > EDITOR_SELECTION_MAX_CHARS) && (
        <small {...stylex.props(composer.terminalTruncated)}>Selection truncated</small>
      )}
      <pre {...stylex.props(composer.terminalText)}>
        {selection.text.slice(0, EDITOR_SELECTION_MAX_CHARS)}
      </pre>
    </div>
  )
}

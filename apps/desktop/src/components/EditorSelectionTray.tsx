import * as stylex from '@stylexjs/stylex'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useMemo, useState } from 'react'
import {
  EDITOR_SELECTION_MAX_CHARS,
  editorSelectionLabel,
  singleLineExcerpt,
  type EditorSelectionContext,
} from '@/lib/editor-context'
import { arrivalMotionProps, collapseMotionProps, useInstantMotion } from './ContentMotion'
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
  const [previewOpen, setPreviewOpen] = useState(false)

  useEffect(() => {
    if (dismissed !== live?.signature) setDismissed(undefined)
  }, [dismissed, live?.signature])

  useEffect(() => {
    if (!live) setPreviewOpen(false)
  }, [live])

  if (!live || dismissed === live.signature) return undefined

  return {
    ...live,
    previewOpen,
    togglePreview: () => setPreviewOpen((open) => !open),
    dismiss: () => {
      setPreviewOpen(false)
      setDismissed(live.signature)
    },
  }
}

type EditorSelectionTrayState = NonNullable<ReturnType<typeof useEditorSelectionContext>>

export function EditorSelectionTray({ tray }: { tray?: EditorSelectionTrayState }) {
  const instant = useInstantMotion()
  const selection = tray?.selection
  const count = selection ? Math.max(1, selection.endLine - selection.startLine + 1) : 0
  const label = selection ? editorSelectionLabel(selection) : ''
  const excerpt = selection ? singleLineExcerpt(selection.text) : ''
  const title = excerpt ? `${label} — ${excerpt}` : label

  return (
    <AnimatePresence initial={false}>
      {tray && selection && (
        <motion.div key="editor-selection-chip" {...arrivalMotionProps(instant, true)} {...stylex.props(styles.row)}>
          <div {...stylex.props(composer.attachment, composer.terminalAttachment, styles.chip)}>
            <ApexButton
              variant="quiet"
              compact
              xstyle={composer.terminalExpand}
              icon={<FileCode size={12} />}
              title={title}
              aria-label={label}
              aria-expanded={tray.previewOpen}
              onClick={tray.togglePreview}
              endIcon={
                <CaretDown
                  size={11}
                  {...stylex.props(composer.fixedIcon, tray.previewOpen && composer.openCaret)}
                />
              }
            >
              <span {...stylex.props(styles.label)}>{label}</span>
              <small {...stylex.props(composer.terminalSelected)}>
                {count} {count === 1 ? 'line' : 'lines'}
              </small>
            </ApexButton>
            <IconButton
              size="small"
              xstyle={composer.terminalClear}
              label="Dismiss editor selection"
              onClick={tray.dismiss}
            >
              <X size={12} />
            </IconButton>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

export function EditorSelectionPreview({ tray }: { tray?: EditorSelectionTrayState }) {
  const instant = useInstantMotion()
  const selection = tray?.selection

  return (
    <AnimatePresence initial={false}>
      {tray?.previewOpen && selection && (
        <motion.div key="editor-selection-preview" {...collapseMotionProps(instant)}>
          <div {...stylex.props(styles.panel)} role="region" aria-label="Editor selection">
            {(selection.truncated || selection.text.length > EDITOR_SELECTION_MAX_CHARS) && (
              <small {...stylex.props(composer.terminalTruncated)}>Selection truncated</small>
            )}
            <pre {...stylex.props(composer.terminalText)}>
              {selection.text.slice(0, EDITOR_SELECTION_MAX_CHARS)}
            </pre>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

import * as stylex from '@stylexjs/stylex'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useMemo, useState } from 'react'
import { basename } from '@/lib/data'
import { singleLineExcerpt } from '@/lib/editor-context'
import { VSCODE_FILE_LIMIT, VSCODE_SELECTION_MAX_CHARS, vsCodeRange } from '@/lib/vscode-context'
import type { EditorBridgeWindowState } from '@/types/api'
import { arrivalMotionProps, collapseMotionProps, useInstantMotion } from './ContentMotion'
import { styles as composer } from './composer.stylex'
import { CaretDown, Code, FileCode, X } from './icons'
import { ApexButton, IconButton } from './ui'
import { styles } from './vsCodeContextTray.stylex'

export function useVsCodeContext(editorWindow?: EditorBridgeWindowState | null) {
  const live = useMemo(() => {
    const active = editorWindow?.activeFile
    const open = editorWindow?.openFiles ?? []
    if (!active && !open.length) return
    const files = active
      ? [{ path: active.path, relativePath: active.relativePath, dirty: active.dirty, active: true },
          ...open.filter(file => file.path !== active.path).map(file => ({ ...file, active: false }))]
      : open
    const selection = active?.selection?.text ? active.selection : undefined
    // Cursor moves, saves and bridge heartbeats must not undo a dismissal.
    const signature = JSON.stringify([active?.path, selection?.startLine, selection?.endLine, selection?.text,
      selection ? undefined : files.map(file => file.path).sort()])
    return { signature, selection, files, context: { activeFile: active, openFiles: files } }
  }, [editorWindow])
  const [excluded, setExcluded] = useState<string>()
  const [preview, setPreview] = useState<'selection' | 'files'>()
  useEffect(() => {
    if (excluded !== live?.signature) setExcluded(undefined)
  }, [excluded, live?.signature])
  useEffect(() => {
    if (!live || (!live.selection && preview === 'selection')) setPreview(undefined)
  }, [live, preview])
  if (!live) return
  return {
    ...live,
    excluded: excluded === live.signature,
    preview,
    toggle: (panel: 'selection' | 'files') => setPreview(preview === panel ? undefined : panel),
    exclude: () => { setPreview(undefined); setExcluded(live.signature) },
    include: () => setExcluded(undefined),
  }
}

type Tray = NonNullable<ReturnType<typeof useVsCodeContext>>

export function VsCodeContextTray({ tray }: { tray: Tray }) {
  const instant = useInstantMotion()
  const { selection, files, preview, toggle } = tray
  const current = files.find(file => file.active) ?? files[0]
  const panel = selection ? 'selection' : 'files'
  const count = selection && selection.endLine - selection.startLine + 1
  const label = selection
    ? `VS Code · ${current.relativePath}:${vsCodeRange(selection.startLine, selection.endLine)}`
    : `VS Code · ${basename(current.relativePath.replaceAll('\\', '/'))}${current.dirty ? ' •' : ''}${files.length > 1 ? ` +${files.length - 1}` : ''}`
  const excerpt = selection ? singleLineExcerpt(selection.text) : ''
  const title = selection && excerpt ? `${label} — ${excerpt}` : label
  const caret = (open: boolean) => <CaretDown size={11} {...stylex.props(composer.fixedIcon, open && composer.openCaret)} />
  return (
    <AnimatePresence initial={false}>
      {tray.excluded ? (
        <motion.div key="excluded" {...arrivalMotionProps(instant, true)} {...stylex.props(styles.row)}>
          <ApexButton variant="quiet" compact xstyle={styles.muted} icon={<Code size={12} />}
            aria-label="Include VS Code context" onClick={tray.include}>VS Code (off)</ApexButton>
        </motion.div>
      ) : (
        <motion.div key="included" {...arrivalMotionProps(instant, true)} {...stylex.props(styles.row)}>
          <div {...stylex.props(composer.attachment, composer.terminalAttachment, styles.chip)}>
            <ApexButton variant="quiet" compact xstyle={composer.terminalExpand} icon={<Code size={12} />}
              title={title} aria-label={label} aria-expanded={preview === panel} onClick={() => toggle(panel)}
              endIcon={caret(preview === panel)}>
              <span {...stylex.props(styles.label)}>{label}</span>
              {count ? <small {...stylex.props(composer.terminalSelected)}>{count} {count === 1 ? 'line' : 'lines'}</small> : null}
            </ApexButton>
            <IconButton size="small" xstyle={composer.terminalClear} label="Exclude VS Code context" onClick={tray.exclude}>
              <X size={12} />
            </IconButton>
          </div>
          {selection && (
            <ApexButton variant="quiet" compact xstyle={styles.files} aria-expanded={preview === 'files'}
              onClick={() => toggle('files')} endIcon={caret(preview === 'files')}>
              {`${files.length} open file${files.length === 1 ? '' : 's'}`}
            </ApexButton>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  )
}

export function VsCodeContextPreview({ tray, onOpenInEditor }: {
  tray?: Tray
  onOpenInEditor?(path: string, line?: number): void
}) {
  const instant = useInstantMotion()
  const selection = tray?.selection
  return (
    <AnimatePresence initial={false}>
      {tray?.preview && !tray.excluded && (
        <motion.div key={tray.preview} {...collapseMotionProps(instant)}>
          <div {...stylex.props(styles.panel)} role="region" aria-label="VS Code context">
            {tray.preview === 'selection' ? selection && (
              <>
                {(selection.truncated || selection.text.length > VSCODE_SELECTION_MAX_CHARS) &&
                  <small {...stylex.props(composer.terminalTruncated)}>Selection truncated</small>}
                <pre {...stylex.props(composer.terminalText)}>{selection.text.slice(0, VSCODE_SELECTION_MAX_CHARS)}</pre>
              </>
            ) : (
              <>
                {tray.files.length > VSCODE_FILE_LIMIT && <small>Only the first {VSCODE_FILE_LIMIT} files are included.</small>}
                {tray.files.map(file => (
                  <ApexButton key={file.path} variant="quiet" compact icon={<FileCode size={12} />}
                    xstyle={[styles.file, file.active && styles.active]} aria-current={file.active || undefined}
                    disabled={!onOpenInEditor} title={`Open ${file.relativePath} in Editor`}
                    onClick={() => onOpenInEditor?.(file.path, file.active ? tray.context.activeFile?.line : undefined)}>
                    {`${file.relativePath}${file.dirty ? ' •' : ''}`}
                  </ApexButton>
                ))}
              </>
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

import * as stylex from '@stylexjs/stylex'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import type { ComposerImage, ComposerUnsupportedFile } from '@/hooks/useComposerImages'
import { styles as taskStyles } from 'apex-ui/styles/task-workflows.stylex'
import type { TaskExcerpt } from '@/lib/task-context'
import type { TerminalPromptContext } from '@/types/api'
import { Collapse, FloatingPanel, PickerCaret, Reveal, TrayItem, useInstantMotion } from './ContentMotion'
import { EditorSelectionPreview, EditorSelectionTray, type EditorSelectionTrayState } from './EditorSelectionTray'
import { VsCodeContextPreview, VsCodeContextTray, type VsCodePreview, type VsCodeTray } from './VsCodeContextTray'
import { TranscriptImage } from './transcript/TranscriptImage'
import { ApexButton, IconButton } from './ui'
import { CaretDown, Image as ImageIcon, Paperclip, TerminalWindow, X } from './icons'
import { styles } from './composer.stylex'

export function ContextExcerpts({ items, onRemove }: {
  items: TaskExcerpt[]
  onRemove(id: string): void
}) {
  const instant = useInstantMotion()
  return (
    <Reveal instant={instant}>
      {items.length > 0 && (
        <div className={`task-context-tray ${stylex.props(taskStyles.taskContextTray, styles.excerpts).className}`}
          aria-label="Selected context attachments">
          <AnimatePresence initial={false}>
            {items.map(item => (
              <Collapse key={item.id} instant={instant}>
                <ContextExcerpt item={item} onRemove={() => onRemove(item.id)} />
              </Collapse>
            ))}
          </AnimatePresence>
        </div>
      )}
    </Reveal>
  )
}

function ContextExcerpt({ item, onRemove }: { item: TaskExcerpt; onRemove(): void }) {
  const [open, setOpen] = useState(false)
  const instant = useInstantMotion()
  const id = useId()
  const label = [item.source, item.path, item.range].filter(Boolean).join(' \u00b7 ')
  return (
    <div className={`task-context-tray__item ${stylex.props(taskStyles.taskContextTrayItem).className}`}>
      <div {...stylex.props(styles.excerpt)}>
        <ApexButton compact variant="quiet" xstyle={styles.excerptTrigger} title={label}
          aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(value => !value)}
          icon={<PickerCaret open={open} instant={instant} disclosure><CaretDown size={12} /></PickerCaret>}>
          {label}
        </ApexButton>
        <Reveal instant={instant}>
          {open && (
            <div id={id} {...stylex.props(styles.excerptText)}>
              {item.sessionFile && <small>{item.sessionFile}</small>}
              <pre {...stylex.props(styles.terminalText)}>{item.text}</pre>
            </div>
          )}
        </Reveal>
      </div>
      <IconButton size="small" label={`Remove context ${item.source}`} onClick={onRemove}><X size={12} /></IconButton>
    </div>
  )
}

interface ComposerAttachmentsProps {
  images: ComposerImage[]
  files: ComposerUnsupportedFile[]
  onRemove(id: string): void
  editor?: EditorSelectionTrayState
  vscode?: VsCodeTray
  onOpenFile?(path: string, line?: number): void
  terminal?: TerminalPromptContext
  onClearTerminal(): void
  textareaRef: RefObject<HTMLTextAreaElement | null>
}

type Preview = 'terminal' | 'editor' | VsCodePreview

export function ComposerAttachments({
  images, files, onRemove, editor, vscode, onOpenFile, terminal, onClearTerminal, textareaRef,
}: ComposerAttachmentsProps) {
  const instant = useInstantMotion()
  const [preview, setPreview] = useState<Preview>()
  const strip = useRef<HTMLDivElement>(null)
  const terminalPanel = useRef<HTMLDivElement>(null)
  const terminalId = useId()
  const toggle = (panel: Preview) => setPreview(current => current === panel ? undefined : panel)
  const focusInput = () => textareaRef.current?.focus({ preventScroll: true })
  const hasTerminal = Boolean(terminal?.text)
  const hasSelection = Boolean(vscode?.selection)
  const included = Boolean(vscode && !vscode.excluded)
  const hasEditor = Boolean(editor)
  const hasAttachments = Boolean(images.length || files.length || vscode || hasEditor || hasTerminal)

  const closeOnEscape = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!preview || event.key !== 'Escape' || event.nativeEvent.isComposing || event.defaultPrevented) return
    // Lightboxes bubble through the strip in React, but own their keyboard events.
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return
    event.preventDefault()
    event.stopPropagation()
    setPreview(undefined)
    strip.current?.querySelector<HTMLElement>('[aria-expanded="true"]')?.focus({ preventScroll: true })
  }

  useEffect(() => {
    const available = { terminal: hasTerminal, editor: hasEditor, files: included, selection: included && hasSelection }
    if (preview && !available[preview]) setPreview(undefined)
  }, [preview, hasTerminal, hasEditor, hasSelection, included])

  useEffect(() => {
    if (preview !== 'terminal') return
    const outside = (event: Event) => {
      const target = event.target
      if (target instanceof Node && !strip.current?.contains(target) && !terminalPanel.current?.contains(target)) {
        setPreview(undefined)
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
    }
  }, [preview])

  // Reveal the most recent attachment without moving the transcript or stealing the caret.
  const chips = useRef(new Map<string, HTMLDivElement>())
  const previous = useRef(new Set<string>())
  useLayoutEffect(() => {
    const attachments = [...images, ...files]
    const added = attachments.filter(item => !previous.current.has(item.id)).at(-1)
    previous.current = new Set(attachments.map(item => item.id))
    const row = strip.current
    const chip = added && chips.current.get(added.id)
    if (!row || !chip || row.scrollWidth <= row.clientWidth) return
    const right = chip.offsetLeft + chip.offsetWidth + 6
    const left = chip.offsetLeft - 6
    if (right > row.scrollLeft + row.clientWidth || left < row.scrollLeft) {
      row.scrollTo?.({ left: Math.max(0, right - row.clientWidth), behavior: instant ? 'instant' : 'smooth' })
    }
  }, [images, files, instant])

  const vsPreview = preview === 'selection' || preview === 'files' ? preview : undefined
  const inline = preview === 'editor' && editor
    ? <EditorSelectionPreview selection={editor.selection} />
    : vsPreview && vscode && included && (vsPreview === 'files' || hasSelection)
      ? <VsCodeContextPreview tray={vscode} preview={vsPreview} onOpenInEditor={onOpenFile} />
      : null

  return <>
    <Reveal instant={instant}>
      {hasAttachments && (
        <motion.div ref={strip} layoutScroll onKeyDown={closeOnEscape} {...stylex.props(baseStyles.scrollArea, styles.attachments)} aria-label="Attachments">
          <AnimatePresence initial={false}>
            {vscode && <VsCodeContextTray tray={vscode} preview={vsPreview} toggle={toggle}
              onExclude={() => { vscode.exclude(); focusInput() }} />}
          </AnimatePresence>
          <EditorSelectionTray tray={editor} open={preview === 'editor'} onToggle={() => toggle('editor')}
            onDismiss={() => { editor?.dismiss(); focusInput() }} />
          <AnimatePresence initial={false} mode="popLayout">
            {terminal?.text && (
              <TrayItem key="terminal" className={`composer-attachment composer-attachment--terminal ${stylex.props(styles.attachment, styles.terminalAttachment).className}`}>
                <ApexButton variant="quiet" compact xstyle={styles.terminalExpand}
                  aria-expanded={preview === 'terminal'} aria-controls={preview === 'terminal' ? terminalId : undefined}
                  aria-label={`Inspect selected text from ${terminal.label}`} title={`Selected text from ${terminal.label}`}
                  onClick={() => toggle('terminal')} icon={<TerminalWindow size={13} />}
                  endIcon={<PickerCaret open={preview === 'terminal'} instant={instant}><CaretDown size={11} /></PickerCaret>}>
                  <span {...stylex.props(styles.chipText)}>
                    <span {...stylex.props(styles.terminalLabel)}>{terminal.label}</span>
                    <small {...stylex.props(styles.terminalSelected)}>selected</small>
                  </span>
                </ApexButton>
                <IconButton size="small" xstyle={styles.terminalClear} label="Clear terminal selection"
                  onClick={() => { setPreview(undefined); onClearTerminal(); focusInput() }}>
                  <X size={12} />
                </IconButton>
              </TrayItem>
            )}
            {[...images, ...files].map(file => (
              <TrayItem key={file.id} title={file.name}
                ref={node => {
                  if (node) chips.current.set(file.id, node)
                  else chips.current.delete(file.id)
                }}
                className={`composer-attachment ${stylex.props(styles.attachment).className}`}>
                {'data' in file ? (
                  <TranscriptImage source={`data:${file.mimeType};base64,${file.data}`} alt={file.name}
                    previewLabel={`Preview ${file.name}`} placeholder={<ImageIcon size={14} />}
                    xstyle={styles.attachmentPreview} imageXstyle={styles.attachmentImage} />
                ) : <Paperclip {...stylex.props(styles.fixedIcon)} size={12} />}
                <span {...stylex.props(styles.attachmentLabel)}>{file.name}</span>
                <IconButton size="small" xstyle={styles.attachmentRemove} label={`Remove ${file.name}`}
                  onClick={() => { onRemove(file.id); focusInput() }}>
                  <X size={12} />
                </IconButton>
              </TrayItem>
            ))}
          </AnimatePresence>
        </motion.div>
      )}
    </Reveal>
    <AnimatePresence initial={false}>
      {inline && (
        <Collapse instant={instant} key={preview}>
          <div onKeyDown={closeOnEscape}>{inline}</div>
        </Collapse>
      )}
    </AnimatePresence>
    <AnimatePresence initial={false}>
      {preview === 'terminal' && terminal?.text && (
        <FloatingPanel ref={terminalPanel} onKeyDown={closeOnEscape} id={terminalId} tabIndex={0}
          className={`composer-terminal-selection ${stylex.props(styles.terminalSelection).className}`}
          role="region" aria-label="Selected terminal text">
          <div {...stylex.props(styles.terminalHeading)}>
            <TerminalWindow size={14} aria-hidden="true" />
            <strong {...stylex.props(styles.terminalHeadingLabel)}>{terminal.label}</strong>
            {terminal.truncated && <small {...stylex.props(styles.terminalTruncated)}>start truncated</small>}
          </div>
          <pre {...stylex.props(styles.terminalText)}>{terminal.text}</pre>
        </FloatingPanel>
      )}
    </AnimatePresence>
  </>
}

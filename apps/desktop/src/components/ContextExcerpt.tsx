import * as stylex from '@stylexjs/stylex'
import { Banner } from '@astryxdesign/core/Banner'
import { TextArea } from '@astryxdesign/core/TextArea'
import { styles as taskWorkflowsStyles } from 'apex-ui/styles/task-workflows.stylex'
import { useMachine } from '@xstate/react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { fromPromise, setup } from 'xstate'
import { writeClipboardText } from '@/lib/clipboard'
import { EXCERPT_LIMIT, useTaskWorkflowContext } from '@/lib/task-context'
import { useInstantMotion } from './ContentMotion'
import { ChatCircleDots, Check, Copy, NotePencil, X } from './icons'
import { ApexButton } from './ui'

interface FloatingCoords {
  top: number
  left: number
}

// Approximate toolbar widths, including dividers, used to keep it inside the excerpt.
const TOOLBAR_BASE_WIDTH = 180
const NEW_SESSION_WIDTH = 120
const BRING_BACK_WIDTH = 95

/** The clipboard fallback selects a temporary textarea, so put the reader's focus and selection back. */
async function copySelectedText(text: string): Promise<void> {
  const active = document.activeElement
  const selection = window.getSelection()
  const { anchorNode, anchorOffset = 0, focusNode, focusOffset = 0 } = selection ?? {}
  try {
    await writeClipboardText(text)
  } finally {
    if (active instanceof HTMLElement && active.isConnected && document.activeElement !== active) active.focus({ preventScroll: true })
    const ownsSelection = active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement
    if (!ownsSelection && selection && anchorNode?.isConnected && focusNode?.isConnected && (selection.anchorNode !== anchorNode || selection.focusNode !== focusNode)) {
      selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset)
    }
  }
}

const selectionCopyTypes: { input?: { text: string }; context?: { text: string }; events?: { type: 'COPY' } } = {}

const selectionCopyMachine = setup({
  types: selectionCopyTypes,
  actors: {
    copyText: fromPromise<void, { text: string }>(({ input }) => copySelectedText(input.text)),
  },
}).createMachine({
  id: 'selectionCopy',
  context: ({ input }) => ({ text: input.text }),
  initial: 'idle',
  states: {
    idle: { on: { COPY: 'copying' } },
    copying: {
      invoke: {
        src: 'copyText',
        input: ({ context }) => ({ text: context.text }),
        onDone: 'copied',
        onError: 'failed',
      },
    },
    copied: { after: { 1500: 'idle' }, on: { COPY: 'copying' } },
    failed: { after: { 1500: 'idle' }, on: { COPY: 'copying' } },
  },
})

/** Key by `text` so a new selection starts with fresh feedback. */
export function SelectionCopyButton({ text }: { text: string }) {
  const [state, send] = useMachine(selectionCopyMachine, { input: { text } })
  const copied = state.matches('copied')
  const failed = state.matches('failed')
  const Icon = copied ? Check : failed ? X : Copy
  return (
    <ApexButton
      compact
      variant="quiet"
      label={copied ? 'Copied selected text' : failed ? 'Copy failed' : 'Copy selected text'}
      icon={<Icon size={13} aria-hidden="true" />}
      disabled={!text.trim()}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => send({ type: 'COPY' })}
    >
      {copied ? 'Copied' : failed ? 'Failed' : 'Copy'}
    </ApexButton>
  )
}

/** Only the marked evidence region participates, never adjacent tool/thought UI. */
export function ContextExcerpt({ children, source, path, range, text, plainText = false }: { children: ReactNode; source: string; path?: string; range?: string; text: string; plainText?: boolean }) {
  const workflow = useTaskWorkflowContext()
  const instant = useInstantMotion()
  const container = useRef<HTMLDivElement>(null)
  const region = useRef<HTMLDivElement>(null)
  const [selected, setSelected] = useState('')
  const [selectedRange, setSelectedRange] = useState<string>()
  const [coords, setCoords] = useState<FloatingCoords | null>(null)
  const [manual, setManual] = useState(false)
  const [error, setError] = useState('')
  const [attached, setAttached] = useState(false)
  const canStartNewSession = Boolean(workflow?.startNewSession)
  const canBringBack = Boolean(workflow?.isSide && source.startsWith('Assistant'))

  useEffect(() => {
    if (!selected || manual) return
    const onSelectionChange = () => {
      const selection = window.getSelection()
      if (!selection || selection.isCollapsed || !region.current?.contains(selection.anchorNode) || !region.current.contains(selection.focusNode)) {
        setSelected('')
        setCoords(null)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSelected('')
        setCoords(null)
      }
    }
    const onPointerDown = (event: PointerEvent) => {
      if (container.current?.contains(event.target as Node)) return
      setSelected('')
      setCoords(null)
    }
    document.addEventListener('selectionchange', onSelectionChange)
    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange)
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [selected, manual])

  const clearSelection = () => {
    window.getSelection()?.removeAllRanges()
    setSelected('')
    setCoords(null)
    setManual(false)
    setError('')
  }

  const capture = () => {
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || !region.current?.contains(selection.anchorNode) || !region.current.contains(selection.focusNode)) {
      if (!manual && selected) {
        setSelected('')
        setCoords(null)
      }
      return
    }
    const selectedSpan = selection.getRangeAt(0)
    // Range text preserves the raw file's BOM and CRLF, unlike rendered selection text.
    const value = plainText ? selectedSpan.toString() : selection.toString()
    if (!value.trim()) return
    setAttached(false)
    if (value.length > EXCERPT_LIMIT) {
      setError('Select a shorter excerpt. The limit is 32,768 characters.')
      setSelected('')
      setCoords(null)
      return
    }
    const lineFor = (node: Node | null) => (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>('[data-context-line]')
    const startLine = lineFor(selectedSpan.startContainer)
    const endLine = lineFor(selectedSpan.endContainer)
    const start = Number(startLine?.dataset.contextLine)
    const end = Number(endLine?.dataset.contextLine)
    const label = startLine?.dataset.contextLineKind ?? 'lines'
    let resolvedRange = start > 0 && end > 0 ? `${label} ${start}–${end}` : undefined
    if (plainText && region.current.textContent === text) {
      const prefix = document.createRange()
      prefix.selectNodeContents(region.current)
      prefix.setEnd(selectedSpan.startContainer, selectedSpan.startOffset)
      const offset = prefix.toString().length
      if (text.slice(offset, offset + value.length) === value) {
        const lineAt = (position: number) => {
          let line = 1
          for (const newline of text.matchAll(/\r\n|\r|\n/g)) {
            if (newline.index + newline[0].length > position) break
            line += 1
          }
          return line
        }
        resolvedRange = `lines ${lineAt(offset)}–${lineAt(offset + Math.max(0, value.length - 1))}`
      }
    }
    const hostRect = container.current?.getBoundingClientRect()
    const rangeRect = typeof selectedSpan.getBoundingClientRect === 'function' ? selectedSpan.getBoundingClientRect() : null
    if (hostRect && rangeRect && (rangeRect.width > 0 || rangeRect.height > 0)) {
      const aboveTop = rangeRect.top - hostRect.top - 38
      const top = aboveTop >= 0 ? aboveTop : rangeRect.bottom - hostRect.top + 6
      const center = rangeRect.left - hostRect.left + rangeRect.width / 2
      const toolbarWidth = TOOLBAR_BASE_WIDTH + (canStartNewSession ? NEW_SESSION_WIDTH : 0) + (canBringBack ? BRING_BACK_WIDTH : 0)
      const left = Math.max(0, Math.min(hostRect.width - toolbarWidth, center - toolbarWidth / 2))
      setCoords({ top, left })
    } else {
      setCoords(null)
    }
    setSelectedRange(resolvedRange)
    setSelected(value)
    setError('')
  }

  const quote = () => {
    if (!selected.trim()) return
    workflow?.attach({ source, path, range: selectedRange ?? range, text: selected, sessionFile: workflow.sessionFile })
    clearSelection()
    setAttached(true)
  }

  const startNewSession = () => {
    if (!selected.trim()) return
    workflow?.startNewSession?.({ source, path, range: selectedRange ?? range, text: selected, sessionFile: workflow.sessionFile })
    clearSelection()
  }

  if (!workflow) return children
  const showFloating = Boolean(selected && !manual && coords)
  const showInline = Boolean(manual || (selected && !coords) || attached || error)

  const actionButtons = selected ? (
    <>
      {canStartNewSession ? (
        <ApexButton
          compact
          variant="quiet"
          icon={<NotePencil size={13} aria-hidden="true" />}
          onMouseDown={(event) => event.preventDefault()}
          onClick={startNewSession}
        >
          New session
        </ApexButton>
      ) : null}
      {canStartNewSession ? <span aria-hidden="true" {...stylex.props(taskWorkflowsStyles.contextExcerptDivider)} /> : null}
      <ApexButton
        compact
        variant="quiet"
        icon={<ChatCircleDots size={13} aria-hidden="true" />}
        onMouseDown={(event) => event.preventDefault()}
        onClick={quote}
      >
        Quote
      </ApexButton>
      <span aria-hidden="true" {...stylex.props(taskWorkflowsStyles.contextExcerptDivider)} />
      <SelectionCopyButton key={selected} text={selected} />
      {canBringBack ? (
        <>
          <span aria-hidden="true" {...stylex.props(taskWorkflowsStyles.contextExcerptDivider)} />
          <ApexButton
            compact
            variant="quiet"
            disabled={workflow.pending}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => workflow.bringBack(selected)}
          >
            Bring back
          </ApexButton>
        </>
      ) : null}
    </>
  ) : null

  return (
    <div ref={container} className={`context-excerpt ${stylex.props(taskWorkflowsStyles.contextExcerpt).className ?? ''}`}>
      <div ref={region} onMouseUp={capture} onKeyUp={capture}>{children}</div>
      {!selected && !manual ? (
        <span className={`context-excerpt__reveal ${stylex.props(taskWorkflowsStyles.contextExcerptReveal).className ?? ''}`}>
          <ApexButton compact variant="quiet" onClick={() => { setAttached(false); setManual(true) }}>Select excerpt…</ApexButton>
        </span>
      ) : null}
      <AnimatePresence initial={false}>
        {showFloating && coords ? (
          <motion.div
            key="floating-selection"
            role="toolbar"
            aria-label="Selection actions"
            className={`context-excerpt__floating ${stylex.props(taskWorkflowsStyles.contextExcerptFloating).className ?? ''}`}
            style={{ top: coords.top, left: coords.left }}
            initial={instant ? false : { opacity: 0, y: 4, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1, transition: instant ? { duration: 0 } : { duration: 0.14, ease: [0.23, 1, 0.32, 1] } }}
            exit={instant ? undefined : { opacity: 0, y: 2, scale: 0.97, transition: { duration: 0.1, ease: [0.2, 0, 0, 1] } }}
          >
            {actionButtons}
          </motion.div>
        ) : null}
      </AnimatePresence>
      {showInline ? (
        <div className={`context-excerpt__actions ${stylex.props(taskWorkflowsStyles.contextExcerptActions).className ?? ''}`}>
          {manual ? (
            <TextArea
              label="Select text with the keyboard, or enter an exact excerpt"
              aria-label="Exact excerpt"
              hasAutoFocus
              maxLength={EXCERPT_LIMIT}
              value={selected}
              containerClassName="field"
              onChange={(value) => {
                if (!value || text.includes(value)) {
                  setSelected(value)
                  setSelectedRange(undefined)
                  setError('')
                } else {
                  setError('Use an exact excerpt from this content.')
                }
              }}
            />
          ) : null}
          {actionButtons}
          {manual ? <ApexButton compact variant="quiet" onClick={clearSelection}>Cancel</ApexButton> : null}
          {attached ? <span role="status">Added to composer</span> : null}
          {error ? <Banner status="error" role="alert" title={error} /> : null}
        </div>
      ) : null}
    </div>
  )
}

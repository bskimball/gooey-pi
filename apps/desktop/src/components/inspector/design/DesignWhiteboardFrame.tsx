import { TextInput } from '@astryxdesign/core/TextInput'
import * as stylex from '@stylexjs/stylex'
import { useSelector } from '@xstate/react'
import { AnimatePresence, motion } from 'motion/react'
import { useContext, useState, useLayoutEffect, useEffect, useRef, type RefObject, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { createActor } from 'xstate'
import { formatBoardSummary, MAX_BOARD_ELEMENTS, MAX_STROKE_POINTS, roundBoardPoint, type DesignBoardBundle, type DesignBoardElement } from 'apex-core/design-board'
import { arrivalMotionProps, useInstantMotion } from '@/components/ContentMotion'
import { ApexButton, IconButton } from '@/components/ui'
import type { DesignWorkspaceApi } from '@/hooks/useDesignWorkspace'
import { InspectorWindowContext } from '../../InspectorWindow'
import { designWhiteboardMachine, inks, tools, type Tool } from './designWhiteboardMachine'
import { styles } from './designWhiteboard.stylex'
import { prepare, paint, erase, preview, type Gesture } from './whiteboardCanvas'

interface Props {
  board: DesignBoardBundle
  active: boolean
  panning?: boolean
  viewport: RefObject<HTMLDivElement | null>
  activate(): void
  save: DesignWorkspaceApi['applyBoardEdit']
  share: DesignWorkspaceApi['sendBoardToChat']
}

const names: Record<Tool, string> = { pen: 'Pen', rect: 'Box', arrow: 'Arrow', text: 'Text', eraser: 'Eraser' }
const toolKeys = Object.keys(tools) as Tool[]
function png(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG encoding failed'))), 'image/png'))
}

export default function DesignWhiteboardFrame({ board, active, panning, viewport, activate, save, share }: Props) {
  const { popup } = useContext(InspectorWindowContext)
  const ownerWindow = popup && !popup.closed ? popup : window
  const committed = useRef<HTMLCanvasElement>(null),
    live = useRef<HTMLCanvasElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const instant = useInstantMotion()
  // Let pending writes finish after the frame is unmounted.
  const [actor] = useState(() => createActor(designWhiteboardMachine, { input: { board, save } }))
  const state = useSelector(actor, (s) => s)
  const {
    board: { document: doc },
    tool,
    color,
    strokeWidth,
    editor,
    past,
    future,
    error,
    shareError,
  } = state.context
  const { send } = actor
  useLayoutEffect(() => {
    actor.start()
    const flush = () => send({ type: 'FLUSH' })
    ownerWindow.addEventListener('pagehide', flush)
    ownerWindow.addEventListener('blur', flush)
    return () => {
      ownerWindow.removeEventListener('pagehide', flush)
      ownerWindow.removeEventListener('blur', flush)
      flush()
      if (gesture.current) {
        ownerWindow.cancelAnimationFrame(gesture.current.raf)
        gesture.current = null
        live.current?.getContext('2d')?.clearRect(0, 0, live.current.width, live.current.height)
      }
    }
  }, [actor, send, ownerWindow])
  useEffect(() => {
    send({ type: 'EXTERNAL', board })
  }, [board, send])
  useLayoutEffect(() => {
    const canvas = committed.current!,
      overlay = live.current!
    let query: MediaQueryList | undefined
    const redraw = () => {
      const dpr = ownerWindow.devicePixelRatio
      query?.removeEventListener('change', redraw)
      query = ownerWindow.matchMedia?.(`(resolution: ${dpr}dppx)`)
      query?.addEventListener('change', redraw)
      const ctx = prepare(canvas, doc, dpr)
      prepare(overlay, doc, dpr)
      ctx.clearRect(0, 0, doc.width, doc.height)
      ctx.fillStyle = doc.background
      ctx.fillRect(0, 0, doc.width, doc.height)
      for (const element of doc.elements) paint(ctx, element)
    }
    redraw()
    return () => query?.removeEventListener('change', redraw)
  }, [doc, ownerWindow])

  useEffect(() => {
    if (!active) return
    function key(e: KeyboardEvent) {
      const target = e.target as HTMLElement
      if (e.defaultPrevented || e.altKey || e.isComposing || gesture.current || target?.closest?.('input,textarea,[contenteditable],dialog,[role=menu]')) return
      const root = viewport.current
      if (!root || root.closest('[inert]')) return
      if (target !== ownerWindow.document.body && target?.nodeType && !root.contains(target)) return
      const key = e.key.toUpperCase()
      const next = toolKeys.find((t) => tools[t] === key)
      if ((e.ctrlKey || e.metaKey) && key === 'D') send({ type: 'FLUSH' })
      if (e.ctrlKey || e.metaKey) {
        if (key !== 'Z' && key !== 'Y') return
        send({ type: key === 'Y' || e.shiftKey ? 'REDO' : 'UNDO' })
      } else if (next) send({ type: 'TOOL', tool: next })
      else return
      e.preventDefault()
    }
    ownerWindow.addEventListener('keydown', key, true)
    return () => ownerWindow.removeEventListener('keydown', key, true)
  }, [active, viewport, send, ownerWindow])

  function append(element: DesignBoardElement) {
    const current = actor.getSnapshot().context.board.document
    if (current.elements.length < MAX_BOARD_ELEMENTS) send({ type: 'COMMIT', elements: [...current.elements, element] })
  }
  function finishText(id?: string) {
    const edit = actor.getSnapshot().context.editor
    if (!edit || (id && edit.id !== id)) return
    send({ type: 'EDIT' })
    if (edit.text.trim()) append({ kind: 'text', id: crypto.randomUUID(), x: edit.x, y: edit.y, text: edit.text.trim(), fontSize: 24, color })
  }
  function collect(g: Gesture, e: globalThis.PointerEvent) {
    const { left, top, width, height } = g.bounds
    const x = roundBoardPoint(Math.max(0, Math.min(doc.width, ((e.clientX - left) * doc.width) / width)))
    const y = roundBoardPoint(Math.max(0, Math.min(doc.height, ((e.clientY - top) * doc.height) / height)))
    if (g.points.at(-2) === x && g.points.at(-1) === y) return
    // Bound the transient sample buffer even during very long continuous gestures.
    if (g.points.length >= 4 * MAX_STROKE_POINTS) {
      const unpainted = g.points.length - g.painted
      g.points = g.points.filter((_, i) => i % 4 < 2)
      g.painted = Math.max(0, g.points.length - unpainted)
    }
    g.points.push(x, y)
  }
  function schedule(g: Gesture) {
    if (g.raf) return
    g.raf = ownerWindow.requestAnimationFrame(() => {
      g.raf = 0
      const ctx = live.current!.getContext('2d')!
      if (g.tool === 'rect' || g.tool === 'arrow') ctx.clearRect(0, 0, doc.width, doc.height)
      paint(ctx, preview(g))
      g.painted = g.points.length - 2
    })
  }
  function down(e: PointerEvent<HTMLCanvasElement>) {
    if (panning || e.button !== 0 || gesture.current) return
    e.stopPropagation()
    if (tool === 'text') e.preventDefault()
    const bounds = e.currentTarget.getBoundingClientRect()
    if (!bounds.width || !bounds.height) return
    if (!active) activate()
    finishText()
    if (tool !== 'eraser' && actor.getSnapshot().context.board.document.elements.length >= MAX_BOARD_ELEMENTS) return
    const g: Gesture = { id: crypto.randomUUID(), pointer: e.pointerId, tool, strokeWidth, color, bounds, points: [], painted: 0, raf: 0 }
    collect(g, e.nativeEvent)
    if (tool === 'text') {
      send({ type: 'EDIT', editor: { id: g.id, x: g.points[0], y: g.points[1], text: '' } })
      return
    }
    e.currentTarget.focus({ preventScroll: true })
    e.currentTarget.setPointerCapture(e.pointerId)
    gesture.current = g
    schedule(g)
  }
  function move(e: PointerEvent<HTMLCanvasElement>) {
    const g = gesture.current
    if (!g || g.pointer !== e.pointerId) return
    const events = e.nativeEvent.getCoalescedEvents?.()
    if (events?.length) for (const sample of events) collect(g, sample)
    else collect(g, e.nativeEvent)
    schedule(g)
  }
  function finish(e: PointerEvent<HTMLCanvasElement>) {
    const g = gesture.current
    if (!g || g.pointer !== e.pointerId) return
    gesture.current = null
    ownerWindow.cancelAnimationFrame(g.raf)
    const ctx = e.currentTarget.getContext('2d')!
    ctx.clearRect(0, 0, doc.width, doc.height)
    if (e.type !== 'pointerup') return
    collect(g, e.nativeEvent)
    if (g.tool === 'eraser') {
      const elements = erase(ctx, doc, g.points)
      if (elements.length !== doc.elements.length) send({ type: 'COMMIT', elements })
    } else append(preview(g, true))
  }
  function sendSketch() {
    send({ type: 'FLUSH' })
    send({
      type: 'SHARE',
      run: async () => {
        const blob = await png(committed.current!)
        await share(board.file, new Uint8Array(await blob.arrayBuffer()), formatBoardSummary(doc))
      },
    })
  }
  const notice = error || shareError || (doc.elements.length >= MAX_BOARD_ELEMENTS ? 'Board full. Erase elements to continue.' : '')
  const toolbar = (
    <AnimatePresence initial={false}>
      {active && (
        <motion.div
          {...arrivalMotionProps(instant, true)}
          exit={instant ? undefined : { opacity: 0, transition: { duration: 0.1 } }}
          {...stylex.props(styles.toolbar)}
          role="toolbar"
          aria-label="Whiteboard"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div {...stylex.props(styles.group)}>
            {toolKeys.map((t) => (
              <ApexButton
                key={t}
                compact
                variant="quiet"
                title={names[t] + ' (' + tools[t] + ')'}
                aria-pressed={tool === t}
                xstyle={[styles.action, tool === t && styles.selected]}
                onClick={() => send({ type: 'TOOL', tool: t })}
              >
                {names[t]}
              </ApexButton>
            ))}
          </div>
          <div {...stylex.props(styles.group)}>
            {Object.entries(inks).map(([name, ink]) => (
              <IconButton key={ink} label={name} size="small" aria-pressed={ink === color} xstyle={[styles.swatch, ink === color && styles.selected]} onClick={() => send({ type: 'COLOR', color: ink })}>
                <span {...stylex.props(styles.dot)} style={{ backgroundColor: ink }} />
              </IconButton>
            ))}
          </div>
          <div {...stylex.props(styles.group)}>
            {[1, 3, 6].map((width) => (
              <IconButton
                key={width}
                size="small"
                label={width + ' px'}
                aria-pressed={width === strokeWidth}
                xstyle={[styles.swatch, width === strokeWidth && styles.selected]}
                onClick={() => send({ type: 'WIDTH', width })}
              >
                <span {...stylex.props(styles.dot)} style={{ width: width + 3, height: width + 3, backgroundColor: 'currentColor' }} />
              </IconButton>
            ))}
          </div>
          <div {...stylex.props(styles.group)}>
            <ApexButton compact xstyle={styles.action} variant="quiet" disabled={!past.length} onClick={() => send({ type: 'UNDO' })}>
              Undo
            </ApexButton>
            <ApexButton compact xstyle={styles.action} variant="quiet" disabled={!future.length} onClick={() => send({ type: 'REDO' })}>
              Redo
            </ApexButton>
            <ApexButton compact xstyle={styles.action} variant="quiet" disabled={!doc.elements.length} onClick={() => send({ type: 'COMMIT', elements: [] })}>
              Clear
            </ApexButton>
            <ApexButton compact xstyle={styles.action} disabled={state.matches({ sharing: 'sending' })} title="Send sketch to chat" onClick={sendSketch}>
              Send to chat
            </ApexButton>
          </div>
          {notice && (
            <span role="alert" title={notice} {...stylex.props(styles.error)}>
              {notice}
            </span>
          )}
          {error && (
            <>
              <ApexButton compact onClick={() => send({ type: 'FLUSH' })}>
                Retry
              </ApexButton>
              <ApexButton compact onClick={() => send({ type: 'RELOAD', board })}>
                Discard local edits
              </ApexButton>
            </>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  )
  return (
    <>
      <canvas ref={committed} aria-hidden {...stylex.props(styles.layer)} />
      <canvas
        ref={live}
        tabIndex={0}
        aria-label="Whiteboard drawing surface"
        {...stylex.props(styles.layer)}
        onBlur={() => send({ type: 'FLUSH' })}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={finish}
        onPointerCancel={finish}
        onLostPointerCapture={finish}
      />
      <AnimatePresence initial={false}>
        {editor && (
          <motion.div
            {...arrivalMotionProps(instant, true)}
            exit={instant ? undefined : { opacity: 0, transition: { duration: 0.1 } }}
            {...stylex.props(styles.editor)}
            style={{ left: 'min(' + (editor.x / doc.width) * 100 + '%, calc(100% - 240px))', top: 'min(' + (editor.y / doc.height) * 100 + '%, calc(100% - 42px))' }}
          >
            <TextInput
              key={editor.id}
              label="Whiteboard text"
              isLabelHidden
              hasAutoFocus
              value={editor.text}
              onChange={(text) => send({ type: 'EDIT', editor: { ...editor, text: text.slice(0, 4096) } })}
              onBlur={() => finishText(editor.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) finishText()
                if (e.key === 'Escape') send({ type: 'EDIT' })
              }}
            />
          </motion.div>
        )}
      </AnimatePresence>
      {viewport.current && createPortal(toolbar, viewport.current)}
    </>
  )
}

import * as stylex from '@stylexjs/stylex'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { splitAnnotationBlock } from '@/lib/browser-annotations'
import { splitCapabilityRouting } from '@/lib/capability-mentions'
import { stripModelRoutingNote } from '@/lib/model-mentions'
import { boundText } from '@/lib/render-bounds'
import { splitSessionRouting } from '@/lib/session-mentions'
import { splitSpaceContextBlock } from '@/lib/space-context'
import { splitTaskContext } from '@/lib/task-context'
import { splitEditorContextBlock } from '@/lib/editor-context'
import { splitVsCodeContextBlock } from '@/lib/vscode-context'
import { splitTerminalContextBlock } from '@/lib/terminal-context'
import { isWatchBatchMessage } from '@/lib/watch-batch'
import type { TranscriptMessage } from '@/types/api'
import { fadeMotionProps, prefersInstantMotion, SurfaceSwap, useInstantMotion } from '../ContentMotion'
import { firstPromptAt, prompts } from './turn-navigator'
import { styles } from './turn-minimap.stylex'

interface Turn {
  id: string
  index: number
  messageIndex: number
  preview: string
  visible: boolean
}

// History is immutable; don't reparse settled prompts on each streaming update.
const previews = new WeakMap<TranscriptMessage, string>()
function promptPreview(message: TranscriptMessage) {
  const cached = previews.get(message)
  if (cached !== undefined) return cached
  const text = (Array.isArray(message.parts) ? message.parts : [])
    .flatMap((part) => {
      if (!part || part.type !== 'text') return []
      const space = splitSpaceContextBlock(part.text)
      const editor = splitEditorContextBlock(splitVsCodeContextBlock(space.text).text)
      const terminal = splitTerminalContextBlock(splitTaskContext(editor.text).text)
      const capability = splitCapabilityRouting(stripModelRoutingNote(splitAnnotationBlock(terminal.text).text))
      return splitSessionRouting(capability.text).text
    })
    .join(' ')
    .trim()
    .replace(/\s+/g, ' ')
  const preview = boundText(text, 109, '…') || 'Attached context'
  previews.set(message, preview)
  return preview
}

interface Props {
  messages: TranscriptMessage[]
  hiddenCount: number
  pinned?: boolean
  live?: boolean
  scrollRef: RefObject<HTMLDivElement | null>
  onRevealOlder(messageIndex: number): void
}

function isPrompt(message: TranscriptMessage) {
  return message.role === 'user' && message.kind !== 'steer-read-marker' && !isWatchBatchMessage(message)
}

function sameMinimap(prev: Props, next: Props) {
  if (prev.pinned !== next.pinned || prev.live !== next.live) return false
  if (prev.scrollRef !== next.scrollRef || prev.onRevealOlder !== next.onRevealOlder || prev.hiddenCount !== next.hiddenCount) return false
  if (prev.messages === next.messages) return true
  if (prev.messages.length !== next.messages.length || prev.messages[prev.hiddenCount]?.id !== next.messages[next.hiddenCount]?.id) return false
  // Streaming replaces assistant rows. Only prompt identity and position affect the ticks.
  return prev.messages.every((message, i) => message === next.messages[i] || (!isPrompt(message) && !isPrompt(next.messages[i])))
}

export const TurnMinimap = memo(function TurnMinimap({ messages, hiddenCount, pinned, live, scrollRef, onRevealOlder }: Props) {
  const turns = useMemo(() => {
    const result: Turn[] = []
    messages.forEach((message, i) => {
      if (isPrompt(message)) {
        result.push({ id: message.id, index: result.length, messageIndex: i, preview: promptPreview(message), visible: i >= hiddenCount })
      }
    })
    return result
  }, [messages, hiddenCount])
  return <AnimatePresence initial={false}>
    {turns.length >= 2 && <TickRail turns={turns} following={Boolean(live && pinned)} scrollRef={scrollRef} onRevealOlder={onRevealOlder} firstMessageId={messages[hiddenCount]?.id} />}
  </AnimatePresence>
}, sameMinimap)

function TickRail({ turns, following, scrollRef, onRevealOlder, firstMessageId }: Pick<Props, 'scrollRef' | 'onRevealOlder'> & { turns: Turn[]; following: boolean; firstMessageId?: string }) {
  const instant = useInstantMotion()
  const present = useIsPresent()
  const railRef = useRef<HTMLDivElement>(null)
  const tooltipId = useId()
  const [current, setCurrent] = useState(following ? turns.length - 1 : 0)
  const [hovered, setHovered] = useState<number | null>(null)
  const [focused, setFocused] = useState<number | null>(null)
  const [previewTop, setPreviewTop] = useState<number | null>(null)
  const selected = hovered ?? focused
  const preview = selected === null ? undefined : turns[selected]
  const firstVisible = turns.findIndex((turn) => turn.visible)
  const hiddenTurns = firstVisible === -1 ? turns.length : firstVisible
  const startsWithPrompt = turns[firstVisible]?.id === firstMessageId
  const [pendingId, setPendingId] = useState<string | null>(null)
  const pending = pendingId === null ? undefined : turns.find((turn) => turn.id === pendingId && turn.visible)
  const pendingIndex = pending && pending.index - hiddenTurns

  useEffect(() => {
    // Transcript detects scrollback and unpins. Until then even scroll events from
    // auto-follow point to the last turn, so neither scroll nor resize needs a scan.
    if (following) {
      setCurrent(turns.length - 1)
      return
    }
    const scroller = scrollRef.current
    if (!scroller) return
    let frame = 0
    const update = () => {
      frame = 0
      const top = scroller.getBoundingClientRect().top
      const i = firstPromptAt(prompts(scroller), (y) => y >= top + 40) - 1
      setCurrent(Math.max(0, hiddenTurns + Math.max(startsWithPrompt ? 0 : -1, i)))
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule)
    resize?.observe(scroller)
    const inner = scroller.querySelector('.transcript__inner')
    if (inner) resize?.observe(inner)
    scroller.addEventListener('scroll', schedule, { passive: true })
    schedule()
    return () => {
      resize?.disconnect()
      scroller.removeEventListener('scroll', schedule)
      cancelAnimationFrame(frame)
    }
  }, [following, scrollRef, hiddenTurns, startsWithPrompt, turns.length, firstMessageId])

  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller || pendingIndex === undefined) return
    const frame = requestAnimationFrame(() => {
      prompts(scroller)[pendingIndex]?.scrollIntoView({ block: 'start', behavior: instant || prefersInstantMotion() ? 'auto' : 'smooth' })
      setPendingId(null)
    })
    return () => cancelAnimationFrame(frame)
  }, [pendingIndex, pendingId, scrollRef, instant])

  useLayoutEffect(() => {
    const rail = railRef.current
    const button = rail?.children[current]
    if (!rail || !(button instanceof HTMLElement) || rail.contains(document.activeElement) || rail.matches(':hover')) return
    const height = rail.clientHeight
    if (rail.scrollHeight <= height) return
    // Move only the rail; scrollIntoView here would also scroll the conversation pane.
    const top = button.offsetTop
    const scrollTop = rail.scrollTop
    if (top < scrollTop) rail.scrollTop = top
    else {
      const bottom = top + button.offsetHeight
      if (bottom > scrollTop + height) rail.scrollTop = bottom - height
    }
  }, [current])

  function positionPreview() {
    const rail = railRef.current
    const button = selected === null ? undefined : rail?.children[selected]
    if (rail && button instanceof HTMLElement) {
      const top = button.offsetTop - rail.scrollTop + button.offsetHeight / 2
      setPreviewTop(top < 0 || top > rail.clientHeight ? null : top)
    }
  }
  useLayoutEffect(positionPreview, [selected])

  return (
    <motion.nav
      inert={!present}
      aria-hidden={!present || undefined}
      {...fadeMotionProps(instant)}
      aria-label="Conversation turns" className={`turn-minimap ${stylex.props(styles.nav).className}`}>
      <div
        {...stylex.props(styles.rail)}
        ref={railRef}
        onScroll={() => {
          setHovered(null)
          positionPreview()
        }}
        onMouseLeave={() => setHovered(null)}
      >
        {turns.map((turn) => (
          <button
            key={turn.id}
            type="button"
            {...stylex.props(styles.button)}
            aria-label={`Turn ${turn.index + 1} of ${turns.length}: ${turn.preview}`}
            aria-current={current === turn.index ? 'true' : undefined}
            aria-describedby={selected === turn.index && previewTop !== null ? tooltipId : undefined}
            onMouseEnter={() => setHovered(turn.index)}
            onFocus={() => {
              setHovered(null)
              setFocused(turn.index)
            }}
            onBlur={() => setFocused(null)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setHovered(null)
                setFocused(null)
              }
            }}
            onClick={() => {
              if (!turn.visible) {
                setPendingId(turn.id)
                onRevealOlder(turn.messageIndex)
                return
              }
              setPendingId(null)
              const scroller = scrollRef.current
              if (scroller) prompts(scroller)[turn.index - hiddenTurns]?.scrollIntoView({ block: 'start', behavior: instant || prefersInstantMotion() ? 'auto' : 'smooth' })
            }}
          >
            <span {...stylex.props(styles.tick, selected === turn.index && styles.highlighted, current === turn.index && styles.current, instant && styles.instant)} />
          </button>
        ))}
      </div>
      <AnimatePresence initial={false}>
        {preview && previewTop !== null && (
          <motion.div {...stylex.props(styles.anchor)} initial={false} animate={{ top: previewTop }} transition={{ duration: instant ? 0 : 0.12, ease: [0.23, 1, 0.32, 1] }}>
            <motion.div
              id={tooltipId}
              role="tooltip"
              {...stylex.props(styles.preview)}
              initial={instant ? false : { opacity: 0, x: 3 }}
              animate={{ opacity: 1, x: 0 }}
              exit={instant ? undefined : { opacity: 0, transition: { duration: 0.09, ease: [0.2, 0, 0, 1] } }}
              transition={{ duration: instant ? 0 : 0.12, ease: [0.23, 1, 0.32, 1] }}
            >
              <SurfaceSwap contentKey={preview.id} instant={instant}>
                <div {...stylex.props(styles.details)}>
                  <span {...stylex.props(styles.count)}>
                    {preview.index + 1} / {turns.length}
                  </span>
                  <span {...stylex.props(styles.snippet)}>{preview.preview}</span>
                  {!preview.visible && <span {...stylex.props(styles.older)}>Older turn</span>}
                </div>
              </SurfaceSwap>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.nav>
  )
}

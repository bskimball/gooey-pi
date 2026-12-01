import { AnimatePresence, motion } from 'motion/react'
import { styles as transcriptStyles } from 'apex-ui/styles/transcript.stylex'
import { useEffect, useState, type RefObject } from 'react'
import * as stylex from '@stylexjs/stylex'
import { ArrowUp } from '../icons'
import { StatusMark } from '../activity/StatusMark'
import { useInstantMotion } from '../ContentMotion'
import { isOverlayOpen } from '@/lib/app-shortcuts'
import { shortcutLabel, detectRendererPlatform } from '@/lib/platform-shortcuts'

const EASE_OUT: [number, number, number, number] = [0.22, 1, 0.36, 1]
const EASE_EXIT: [number, number, number, number] = [0.4, 0, 1, 1]

const styles = stylex.create({
  inline: { display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, color: 'var(--text-secondary)' },
  noCssAnimation: { animationName: 'none' },
  prompt: { flex: '1 1 auto' },
  jump: { flexShrink: 0 },
})

interface CurrentTurn {
  index: number
  text: string
}

export function prompts(scroller: HTMLElement) {
  return scroller.querySelectorAll<HTMLElement>('.message--user')
}

// Prompts appear in vertical order. Only measure the rows needed to locate the viewport.
export function firstPromptAt(list: NodeListOf<HTMLElement>, reached: (top: number) => boolean): number {
  let start = 0
  let end = list.length
  while (start < end) {
    const middle = Math.floor((start + end) / 2)
    if (reached(list[middle].getBoundingClientRect().top)) end = middle
    else start = middle + 1
  }
  return start
}

function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || document.querySelector('.reduce-motion') !== null
}

/** Scrolls to the previous or next prompt relative to the top of the viewport. */
function jumpToTurn(scroller: HTMLElement, direction: -1 | 1): void {
  const top = scroller.getBoundingClientRect().top
  const list = prompts(scroller)
  const target = direction < 0
    ? list[firstPromptAt(list, (y) => y >= top - 4) - 1]
    // Past the scroll-margin a jump leaves, so a just-reached prompt is not re-selected.
    : list[firstPromptAt(list, (y) => y > top + 24)]
  target?.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
}

/**
 * Keeps the prompt that owns the visible output pinned above a long turn, and lets
 * Primary+Alt+Arrow keys step between prompts the way a terminal's scrollback marks do.
 */
export function TurnNavigator({ scrollRef, active, inline = false }: { scrollRef: RefObject<HTMLDivElement | null>; active: boolean; inline?: boolean }) {
  const [current, setCurrent] = useState<CurrentTurn | null>(null)
  const [isLast, setIsLast] = useState(false)

  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) return
    let frame = 0
    const update = () => {
      frame = 0
      const top = scroller.getBoundingClientRect().top
      const list = prompts(scroller)
      const index = firstPromptAt(list, (y) => y >= top + 40) - 1
      const prompt = list[index]
      // The header only stands in for a prompt that has scrolled fully out of view.
      if (!prompt || prompt.getBoundingClientRect().bottom > top + 8) {
        setCurrent(null)
        return
      }
      const text = prompt.querySelector('.user-bubble')?.textContent?.trim() ?? ''
      setIsLast(index === list.length - 1)
      setCurrent((previous) => previous?.index === index && previous.text === text ? previous : { index, text })
    }
    const schedule = () => { if (!frame) frame = window.requestAnimationFrame(update) }
    // Streaming output grows the turn without scrolling, so content resizes re-evaluate too.
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule)
    resize?.observe(scroller.querySelector('.transcript__inner') ?? scroller)
    scroller.addEventListener('scroll', schedule, { passive: true })
    schedule()
    return () => {
      scroller.removeEventListener('scroll', schedule)
      resize?.disconnect()
      window.cancelAnimationFrame(frame)
    }
  }, [scrollRef])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // Overlays and focused widgets that consumed the key keep it, matching the app shortcut contract.
      if (event.defaultPrevented || isOverlayOpen()) return
      const primary = detectRendererPlatform() === 'darwin' ? event.metaKey : event.ctrlKey
      if (!primary || !event.altKey || event.shiftKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
      const scroller = scrollRef.current
      if (!scroller || scroller.closest('[inert]')) return
      event.preventDefault()
      jumpToTurn(scroller, event.key === 'ArrowUp' ? -1 : 1)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [scrollRef])

  const instant = useInstantMotion()
  const platform = detectRendererPlatform()
  const mac = platform === 'darwin'
  const jumpHint = `${shortcutLabel(platform, ['Primary'])}${mac ? '⌥' : '+Alt+'}↑`
  const running = active && isLast
  return (
    <AnimatePresence initial={false}>
      {current ? (
        <motion.div
          key="turn-header"
          className={`${inline ? '' : 'turn-header'} ${stylex.props(inline ? styles.inline : [transcriptStyles.turnHeader, styles.noCssAnimation]).className}`}
          role="navigation"
          aria-label="Current turn"
          initial={instant ? false : { opacity: 0, transform: 'translateY(-12px)' }}
          animate={{ opacity: 1, transform: 'translateY(0px)' }}
          exit={instant ? undefined : { opacity: 0, transform: 'translateY(-12px)', transition: { duration: 0.14, ease: EASE_EXIT } }}
          transition={instant ? { duration: 0 } : { duration: 0.2, ease: EASE_OUT }}
        >
          <button
            type="button"
            className={`turn-header__jump ${stylex.props(transcriptStyles.turnHeaderJump, styles.jump).className}`}
            aria-label={`Scroll to this prompt (${jumpHint} for previous)`}
            title={`Scroll to this prompt · ${jumpHint} / ↓ steps between prompts`}
            onClick={() => {
              const prompt = scrollRef.current ? prompts(scrollRef.current)[current.index] : undefined
              prompt?.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
            }}
          >
            <ArrowUp size={12} />
          </button>
          <span className={`turn-header__prompt ${stylex.props(transcriptStyles.turnHeaderPrompt, styles.prompt).className}`} title={current.text}>{current.text}</span>
          {running ? <span className={`turn-header__state ${stylex.props(transcriptStyles.turnHeaderState).className}`}><StatusMark state="running" size={12} /> running</span> : null}
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}

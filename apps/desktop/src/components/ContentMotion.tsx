import * as stylex from '@stylexjs/stylex'
import { AnimatePresence, motion, useAnimate, useIsPresent, usePresenceData, type HTMLMotionProps } from 'motion/react'
import { useLayoutEffect, useRef, type ReactNode, type Ref } from 'react'
import { useInstantMotion } from 'apex-ui/ContentMotion'

export { Collapse, collapseMotionProps, prefersInstantMotion, Reveal, SurfaceSwap, useInstantMotion } from 'apex-ui/ContentMotion'

const EASE_OUT = [0.23, 1, 0.32, 1] as const
const EASE_EXIT = [0.2, 0, 0, 1] as const

const styles = stylex.create({
  text: { display: 'inline-block', maxWidth: '100%', verticalAlign: 'bottom', overflow: 'hidden', textOverflow: 'ellipsis' },
  shrink: { minWidth: 0, flexShrink: 1 },
  group: { display: 'inline-flex', alignItems: 'center', gap: 'inherit', flexShrink: 0, whiteSpace: 'nowrap' },
  inline: { display: 'inline-flex', alignItems: 'center', gap: 'inherit' },
})

/** Animate a new buffer in a single live editor without duplicating its state or focus. */
export function useContentArrival(identity: string | null, instant: boolean) {
  const [scope, animate] = useAnimate<HTMLDivElement>()
  const previous = useRef(identity)
  useLayoutEffect(() => {
    const changed = identity !== previous.current
    previous.current = identity
    if (!changed || identity === null || instant || !scope.current) return
    const animation = animate(scope.current, { opacity: [0, 1] }, { duration: 0.16, ease: EASE_OUT })
    return () => animation.complete()
  }, [animate, identity, instant, scope])
  return scope
}

export function arrivalMotionProps(instant: boolean, animateArrival: boolean) {
  return {
    initial: instant || !animateArrival ? (false as const) : { opacity: 0 },
    animate: { opacity: 1 },
    transition: instant ? { duration: 0 } : { duration: 0.15, ease: EASE_OUT },
  }
}

export function fadeMotionProps(instant: boolean) {
  return {
    initial: instant ? (false as const) : { opacity: 0 },
    animate: { opacity: 1 },
    exit: instant ? undefined : { opacity: 0, transition: { duration: 0.1, ease: EASE_EXIT } },
    transition: { duration: instant ? 0 : 0.16, ease: EASE_OUT },
  }
}

/** Crossfade overlapping panes without removing a live webview, editor, or terminal. */
export function paneMotionProps(active: boolean, instant: boolean, animateMount = false) {
  const shown = { opacity: 1, visibility: 'visible' as const }
  const hidden = { opacity: 0, visibility: 'hidden' as const }
  const leaving = {
    opacity: 0, transitionEnd: { visibility: 'hidden' as const },
    transition: { duration: 0.105, ease: EASE_EXIT },
  }
  return {
    initial: instant || !active || !animateMount ? (false as const) : { opacity: 0 },
    animate: active ? shown : instant ? hidden : leaving,
    exit: instant || !active || !animateMount ? undefined : leaving,
    transition: { duration: instant ? 0 : 0.17, ease: EASE_OUT },
  }
}

export function popMotionProps(instant: boolean, index = 0) {
  return {
    initial: instant ? (false as const) : { opacity: 0, scale: 0.95, y: 4 },
    animate: { opacity: 1, scale: 1, y: 0, transition: instant ? { duration: 0 } : { duration: 0.18, delay: Math.min(index, 5) * 0.014, ease: EASE_OUT } },
    exit: instant ? undefined : { opacity: 0, scale: 0.96, y: 2, transition: { duration: 0.105, ease: EASE_EXIT } },
    transition: instant ? { duration: 0 } : { duration: 0.18, ease: EASE_OUT },
  }
}

/** Removed tabs leave the focus order immediately while adjacent tabs slide over. */
export function AnimatedTab({ instant, ...props }: HTMLMotionProps<'div'> & { instant: boolean }) {
  const present = useIsPresent()
  const instantExit = usePresenceData() === true
  if (!present && instantExit) return null
  return (
    <motion.div
      {...props}
      inert={!present}
      aria-hidden={!present || undefined}
      layout={instant ? false : 'position'}
      initial={instant ? false : { opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.105, ease: EASE_EXIT } }}
      transition={{ duration: instant ? 0 : 0.16, ease: EASE_OUT }}
    />
  )
}

/** Keep a positioned overlay in place while it releases pointer and keyboard input. */
export function FloatingPanel({ children, ...props }: HTMLMotionProps<'div'>) {
  const instant = useInstantMotion()
  const present = useIsPresent()
  if (!present && instant) return null
  return (
    <motion.div {...props} inert={!present} aria-hidden={!present || undefined} {...popMotionProps(instant)}>
      {children}
    </motion.div>
  )
}

/** Pop removed items out of the flex row so their neighbours glide into place immediately. */
export function TrayItem({ children, className, index = 0, article, title, ref }: {
  children: ReactNode
  className?: string
  index?: number
  article?: boolean
  title?: string
  ref?: Ref<HTMLDivElement>
}) {
  const instant = useInstantMotion()
  const present = useIsPresent()
  const Item = article ? motion.article : motion.div
  return (
    <Item
      ref={ref}
      className={className}
      title={title}
      inert={!present}
      aria-hidden={!present || undefined}
      layout={instant ? false : 'position'}
      {...popMotionProps(instant, index)}
    >
      {children}
    </Item>
  )
}

function InlineGroup({ instant, children, shrink }: { instant: boolean; children: ReactNode; shrink?: boolean }) {
  const present = useIsPresent()
  const instantExit = usePresenceData() === true
  return (
    <motion.span
      {...stylex.props(styles.group, shrink && styles.shrink)}
      inert={!present}
      aria-hidden={!present || undefined}
      initial={instant ? false : { width: 0, opacity: 0, overflow: 'hidden' }}
      animate={{ width: 'auto', opacity: 1, overflow: 'hidden', transitionEnd: { overflow: 'visible' } }}
      exit={instantExit ? undefined : { width: 0, opacity: 0, overflow: 'hidden', transition: { duration: 0.12, ease: EASE_EXIT } }}
      transition={{ duration: instant ? 0 : 0.18, ease: EASE_OUT }}
    >
      {children}
    </motion.span>
  )
}

export function InlineReveal({ children, instant, shrink }: { children: ReactNode; instant: boolean; shrink?: boolean }) {
  return (
    <AnimatePresence initial={false} custom={instant}>
      {children && <InlineGroup instant={instant} shrink={shrink}>{children}</InlineGroup>}
    </AnimatePresence>
  )
}

export function PickerCaret({ open, instant, children, disclosure }: { open: boolean; instant: boolean; children: ReactNode; disclosure?: boolean }) {
  return (
    <motion.span
      {...stylex.props(styles.inline)}
      initial={false}
      animate={{ rotate: disclosure ? (open ? 0 : -90) : (open ? 180 : 0) }}
      transition={{ duration: instant ? 0 : 0.17, ease: open ? EASE_OUT : EASE_EXIT }}
    >
      {children}
    </motion.span>
  )
}

function InlineValue({ children, ref }: { children: ReactNode; ref?: Ref<HTMLSpanElement> }) {
  const present = useIsPresent()
  return (
    <motion.span
      ref={ref}
      inert={!present}
      aria-hidden={!present || undefined}
      {...stylex.props(typeof children === 'string' ? styles.text : styles.inline)}
      initial={{ opacity: 0, y: 5 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4, transition: { duration: 0.09, ease: EASE_EXIT } }}
      transition={{ duration: 0.15, ease: EASE_OUT }}
    >
      {children}
    </motion.span>
  )
}

export function MorphInline({ morphKey, instant, children }: { morphKey: string; instant: boolean; children: ReactNode }) {
  if (instant) return <>{children}</>
  return (
    <AnimatePresence mode="popLayout" initial={false}>
      <InlineValue key={morphKey}>{children}</InlineValue>
    </AnimatePresence>
  )
}

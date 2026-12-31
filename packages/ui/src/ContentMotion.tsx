import * as stylex from '@stylexjs/stylex'
import { AnimatePresence, motion, useIsPresent, usePresenceData, useReducedMotionConfig } from 'motion/react'
import type { ReactNode, Ref } from 'react'

const EASE_OUT = [0.23, 1, 0.32, 1] as const
const EASE_EXIT = [0.2, 0, 0, 1] as const

const styles = stylex.create({
  reveal: { display: 'flow-root', minWidth: 0 },
  stage: { position: 'relative', minWidth: 0 },
})

function Pane({ children, instant, ref }: { children: ReactNode; instant: boolean; ref?: Ref<HTMLDivElement> }) {
  const present = useIsPresent()
  // An outgoing pane still has the props from its last render, not the input that replaced it.
  const instantExit = usePresenceData() === true
  return (
    <motion.div
      ref={ref}
      inert={!present}
      aria-hidden={!present || undefined}
      initial={instant ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={instantExit ? undefined : { opacity: 0, y: -4, transition: { duration: 0.1, ease: EASE_EXIT } }}
      transition={{ duration: instant ? 0 : 0.21, ease: EASE_OUT }}
    >
      {children}
    </motion.div>
  )
}

export function SurfaceSwap({ contentKey, children, instant }: { contentKey: string; children: ReactNode; instant: boolean }) {
  return (
    <div {...stylex.props(styles.stage)}>
      <AnimatePresence initial={false} mode="popLayout" custom={instant}>
        <Pane key={contentKey} instant={instant}>
          {children}
        </Pane>
      </AnimatePresence>
    </div>
  )
}

export function prefersInstantMotion(): boolean {
  return (
    (typeof document !== 'undefined' && document.documentElement.classList.contains('reduce-motion')) ||
    (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) ||
    Boolean((globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT)
  )
}

export function useInstantMotion(): boolean {
  return Boolean(useReducedMotionConfig()) || prefersInstantMotion()
}

export function collapseMotionProps(instant: boolean) {
  return {
    initial: instant ? (false as const) : { height: 0, opacity: 0, overflow: 'hidden' as const },
    animate: { height: 'auto', opacity: 1, overflow: 'hidden' as const, transitionEnd: { overflow: 'visible' as const } },
    exit: instant ? undefined : { height: 0, opacity: 0, overflow: 'hidden' as const, transition: { duration: 0.125, ease: EASE_EXIT } },
    transition: instant ? { duration: 0 } : { duration: 0.18, ease: EASE_OUT },
  }
}

export function Collapse({ instant, children, className }: { instant: boolean; children: ReactNode; className?: string }) {
  const present = useIsPresent()
  return (
    <motion.div
      className={[className, stylex.props(styles.reveal).className].filter(Boolean).join(' ')}
      inert={!present}
      aria-hidden={!present || undefined}
      {...collapseMotionProps(instant)}
    >
      {children}
    </motion.div>
  )
}

/** Keep the entire region, including its padding and last item, through collapse. */
export function Reveal({ children, instant }: { children: ReactNode; instant: boolean }) {
  return (
    <AnimatePresence initial={false}>
      {children && <Collapse instant={instant}>{children}</Collapse>}
    </AnimatePresence>
  )
}

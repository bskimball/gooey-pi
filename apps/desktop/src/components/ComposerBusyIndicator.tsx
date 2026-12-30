import * as stylex from '@stylexjs/stylex'
import { shimmer } from 'apex-ui/styles/motion.stylex'
import { AnimatePresence, motion } from 'motion/react'
import { styles } from './composer.stylex'
import { BorderGlow } from './react-bits/BorderGlow'

const haloStyles = stylex.create({
  host: {
    position: 'absolute',
    inset: 0,
    borderRadius: 'inherit',
    pointerEvents: 'none',
    zIndex: 0,
  },
})

interface ComposerBusyIndicatorProps {
  busy: boolean
  admitting: boolean
  instant: boolean
}

export function ComposerBusyIndicator({ busy, admitting, instant }: ComposerBusyIndicatorProps) {
  const active = busy || admitting
  if (instant) {
    return active ? (
      <>
        <span aria-hidden="true" {...stylex.props(styles.busyEdge)} />
        <BorderGlow overlay active instant glowIntensity={0.35} />
      </>
    ) : null
  }

  return (
    <>
      <AnimatePresence initial={false}>
        {active && (
          <motion.span
            key="busy-edge"
            aria-hidden="true"
            {...stylex.props(styles.busyEdge, styles.busyReflection)}
            initial={{ opacity: 0, scaleX: 0.95 }}
            animate={{ opacity: 1, scaleX: 1 }}
            transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
            exit={{ opacity: 0, scaleX: 0.95, transition: { duration: 0.1, ease: [0.2, 0, 0, 1] } }}
          >
            <span {...stylex.props(shimmer.text, styles.busyGlint)} />
          </motion.span>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {active && (
          <motion.div
            key="busy-border-glow"
            aria-hidden="true"
            {...stylex.props(haloStyles.host)}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
            exit={{ opacity: 0, transition: { duration: 0.1, ease: [0.2, 0, 0, 1] } }}
          >
            <BorderGlow overlay active animated glowIntensity={0.45} />
          </motion.div>
        )}
      </AnimatePresence>
    </>
  )
}

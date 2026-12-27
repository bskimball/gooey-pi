import * as stylex from '@stylexjs/stylex'
import { AnimatePresence, motion, useIsPresent, type Transition } from 'motion/react'
import { useEffect, useState } from 'react'
import type { DictationState, useDictation } from '@/hooks/useDictation'
import { arrivalMotionProps } from './ContentMotion'
import { CircleNotch, Microphone, Square } from './icons'
import { styles } from './composer.stylex'

const labels = {
  idle: 'Start dictation',
  connecting: 'Connecting microphone',
  recording: 'Stop and transcribe dictation',
  transcribing: 'Transcribing dictation',
}

interface LevelProps {
  observeLevel: ReturnType<typeof useDictation>['observeLevel']
  instant: boolean
}

function LevelBars({ observeLevel, instant }: LevelProps) {
  const present = useIsPresent()
  const [levels, setLevels] = useState(() => Array<number>(12).fill(0))
  useEffect(() => {
    if (!present) return
    return observeLevel?.((level) => setLevels((history) => [...history.slice(1), level]))
  }, [observeLevel, present])

  // Reduced motion keeps the bars stationary and shows current volume by fill.
  const current = levels[levels.length - 1]!
  return levels.map((level, index) => (
    <span
      key={index}
      {...stylex.props(styles.level, instant && styles.stationaryLevel)}
      style={instant
        ? { opacity: current * levels.length > index ? 1 : 0.3 }
        : { transform: `scaleY(${0.16 + 0.84 * level})` }}
    />
  ))
}

export function DictationLevels({ observeLevel, instant }: LevelProps) {
  return (
    <AnimatePresence initial={false} mode="popLayout">
      {observeLevel && (
        <motion.span
          aria-hidden="true"
          {...stylex.props(styles.levels)}
          {...arrivalMotionProps(instant, true)}
          exit={instant ? undefined : { opacity: 0, transition: { duration: 0.1, ease: [0.2, 0, 0, 1] } }}
        >
          <LevelBars observeLevel={observeLevel} instant={instant} />
        </motion.span>
      )}
    </AnimatePresence>
  )
}

interface DictationButtonProps {
  state: DictationState
  disabled: boolean
  instant: boolean
  layoutDependency: string
  slideTransition: Transition
  onClick(): void
}

export function DictationButton({ state, disabled, instant, layoutDependency, slideTransition, onClick }: DictationButtonProps) {
  return (
    <motion.button
      type="button"
      layout={instant ? false : 'position'}
      layoutDependency={layoutDependency}
      transition={{ layout: slideTransition }}
      {...stylex.props(
        styles.actionSize,
        styles.dictation,
        state === 'recording' ? styles.stop : state === 'transcribing' ? styles.transcribing : styles.idleMic,
        state === 'transcribing' && !instant && styles.glow,
      )}
      aria-label={labels[state]}
      disabled={disabled || state === 'connecting' || state === 'transcribing'}
      onClick={onClick}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={state}
          initial={instant ? false : { scale: 0.95, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={instant ? { duration: 0 } : { duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
          exit={instant ? undefined : { scale: 0.95, opacity: 0, transition: { duration: 0.12, ease: [0.2, 0, 0, 1] } }}
          {...stylex.props(styles.dictationIcon)}
        >
          {state === 'recording' ? (
            <Square size={12} weight="fill" />
          ) : state === 'connecting' ? (
            <CircleNotch {...stylex.props(!instant && styles.spinning)} size={15} />
          ) : (
            <Microphone size={15} />
          )}
        </motion.span>
      </AnimatePresence>
    </motion.button>
  )
}

import * as stylex from '@stylexjs/stylex'
import { AnimatePresence, motion, type Transition } from 'motion/react'
import type { DictationState, useDictation } from '@/hooks/useDictation'
import { VoicePill } from './react-bits/VoicePill'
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

export function DictationLevels({ observeLevel, instant }: LevelProps) {
  return (
    <AnimatePresence initial={false} mode="popLayout">
      {observeLevel && <VoicePill observeLevel={observeLevel} instant={instant} />}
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

import * as stylex from '@stylexjs/stylex'
import { motion } from 'motion/react'
import type { MessageEnterAction, PromptDeliveryIntent } from '@/types/api'
import { detectRendererPlatform, shortcutLabel } from '@/lib/platform-shortcuts'
import { ArrowUp, Square } from './icons'
import { styles } from './composer.stylex'

interface ComposerSubmitProps {
  busy: boolean
  disabled: boolean
  instant: boolean
  enterAction: MessageEnterAction
  onSubmit(intent: PromptDeliveryIntent): void
  onStop(): void
}

const followUps = [
  { intent: 'queue', text: 'Queue', label: 'Queue message', description: 'Send after this run finishes' },
  { intent: 'steer', text: 'Steer', label: 'Steer this run', description: 'Send instructions to the current run' },
] as const

/** Keep both targets in the same place even when the user swaps the Enter preference. */
export function ComposerSubmit({ busy, disabled, instant, enterAction, onSubmit, onStop }: ComposerSubmitProps) {
  const press = instant || disabled ? undefined : { scale: 0.96 }
  if (!busy) {
    return (
      <motion.button type="button" {...stylex.props(styles.send)} aria-label="Send message" disabled={disabled}
        whileTap={press} onClick={() => onSubmit('queue')}>
        <ArrowUp size={16} />
      </motion.button>
    )
  }
  const alternate = shortcutLabel(detectRendererPlatform(), ['Primary', 'Enter'])
  return (
    <>
      {followUps.map(({ intent, text, label, description }) => {
        const primary = intent === enterAction
        return (
          <motion.button
            key={intent} type="button" disabled={disabled}
            {...stylex.props(styles.send, styles.followUp, !primary && styles.followUpSecondary)}
            aria-label={label} aria-description={description}
            aria-keyshortcuts={primary ? 'Enter' : 'Control+Enter Meta+Enter'}
            title={`${description} (${primary ? 'Enter' : alternate})`}
            whileTap={press} onClick={() => onSubmit(intent)}
          >
            {text}
            {primary ? <span aria-hidden="true" {...stylex.props(styles.enterHint)}>↵</span> : null}
          </motion.button>
        )
      })}
      <motion.button
        type="button" {...stylex.props(styles.send, styles.stop)}
        aria-label="Stop Pi" title="Stop this run"
        whileTap={instant ? undefined : { scale: 0.96 }} onClick={onStop}
      >
        <Square {...stylex.props(styles.stopIcon)} size={10} fill="currentColor" aria-hidden="true" />
      </motion.button>
    </>
  )
}

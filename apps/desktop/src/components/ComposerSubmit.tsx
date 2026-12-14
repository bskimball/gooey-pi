import * as stylex from '@stylexjs/stylex'
import { AnimatePresence, motion, type Transition } from 'motion/react'
import type { MessageEnterAction, PromptDeliveryIntent } from '@/types/api'
import { detectRendererPlatform, shortcutLabel } from '@/lib/platform-shortcuts'
import { ArrowUp, Square } from './icons'
import { styles } from './composer.stylex'

interface ComposerSubmitProps {
  busy: boolean
  disabled: boolean
  instant: boolean
  enterAction: MessageEnterAction
  slideTransition: Transition
  onSubmit(intent: PromptDeliveryIntent): void
  onStop(): void
}

interface ComposerShortcutHintProps {
  visible: boolean
  instant: boolean
  enterAction: MessageEnterAction
}

export function busyShortcutCopy(
  enterAction: MessageEnterAction,
  platform: NodeJS.Platform = detectRendererPlatform(),
) {
  const primaryIntent: PromptDeliveryIntent = enterAction
  const alternateIntent: PromptDeliveryIntent = enterAction === 'steer' ? 'queue' : 'steer'
  const alternateShortcut = shortcutLabel(platform, ['Primary', 'Enter'])
  const primaryLabel = enterAction === 'steer' ? 'Steer this run' : 'Queue message'
  const primaryDescription =
    enterAction === 'steer'
      ? 'Send instructions to the current run'
      : 'Send after this run finishes'
  return {
    primaryIntent,
    alternateIntent,
    alternateShortcut,
    primaryLabel,
    description: `Enter to ${primaryIntent}, ${alternateShortcut} to ${alternateIntent}.`,
    buttonTitle: `${primaryLabel} (Enter) · ${alternateShortcut} to ${alternateIntent}`,
    buttonDescription: `${primaryDescription}. Press ${alternateShortcut} to ${alternateIntent} instead.`,
  }
}

export function ComposerShortcutHint({ visible, instant, enterAction }: ComposerShortcutHintProps) {
  const { alternateShortcut, alternateIntent } = busyShortcutCopy(enterAction)
  return (
    <AnimatePresence mode="popLayout" initial={false} anchorX="right">
      {visible ? (
        <motion.span
          key="busy-shortcut-hint"
          className={`composer__shortcut-hint ${stylex.props(styles.shortcutHint).className}`}
          initial={instant ? false : { opacity: 0, x: 4 }}
          animate={{
            opacity: 1,
            x: 0,
            transition: instant ? { duration: 0 } : { duration: 0.16, ease: [0.23, 1, 0.32, 1], delay: 0.04 },
          }}
          exit={
            instant
              ? undefined
              : {
                  opacity: 0,
                  x: 4,
                  pointerEvents: 'none',
                  transition: { duration: 0.1, ease: [0.2, 0, 0, 1] },
                }
          }
        >
          <kbd {...stylex.props(styles.shortcutKey)}>{alternateShortcut}</kbd>
          {` to ${alternateIntent}`}
        </motion.span>
      ) : null}
    </AnimatePresence>
  )
}

/** Single animated Send/Steer action paired with a trailing Stop button while a run is busy. */
export function ComposerSubmit({
  busy,
  disabled,
  instant,
  enterAction,
  slideTransition,
  onSubmit,
  onStop,
}: ComposerSubmitProps) {
  const copy = busyShortcutCopy(enterAction)
  const submitIntent: PromptDeliveryIntent = busy ? copy.primaryIntent : 'queue'
  const press = instant || disabled ? undefined : { scale: 0.96 }
  return (
    <>
      <motion.button
        type="button"
        layout={instant ? false : 'position'}
        transition={{ layout: slideTransition, scale: { duration: 0.11, ease: 'easeOut' } }}
        whileTap={press}
        {...stylex.props(styles.actionSize, styles.send, busy && enterAction === 'steer' && styles.steer)}
        aria-label={busy ? copy.primaryLabel : 'Send message'}
        aria-description={busy ? copy.buttonDescription : undefined}
        aria-keyshortcuts={busy ? 'Enter' : undefined}
        title={busy ? copy.buttonTitle : undefined}
        disabled={disabled}
        onClick={() => onSubmit(submitIntent)}
      >
        <ArrowUp size={16} aria-hidden="true" />
      </motion.button>
      <AnimatePresence mode="popLayout" initial={false} anchorX="right">
        {busy ? (
          <motion.button
            key="stop-run"
            type="button"
            {...stylex.props(styles.actionSize, styles.send, styles.stop)}
            aria-label="Stop Pi"
            title="Stop this run"
            initial={instant ? false : { opacity: 0, scale: 0.72, x: 6 }}
            animate={{
              opacity: 1,
              scale: 1,
              x: 0,
              pointerEvents: 'auto',
              transition: instant ? { duration: 0 } : { type: 'spring', duration: 0.26, bounce: 0, delay: 0.04 },
            }}
            exit={
              instant
                ? undefined
                : {
                    opacity: 0,
                    scale: 0.72,
                    x: 0,
                    pointerEvents: 'none',
                    transition: { duration: 0.12, ease: [0.2, 0, 0, 1] },
                  }
            }
            whileTap={instant ? undefined : { scale: 0.96 }}
            onClick={onStop}
          >
            <Square {...stylex.props(styles.stopIcon)} size={10} fill="currentColor" aria-hidden="true" />
          </motion.button>
        ) : null}
      </AnimatePresence>
    </>
  )
}

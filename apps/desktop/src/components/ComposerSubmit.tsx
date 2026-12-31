import * as stylex from '@stylexjs/stylex'
import { animate, AnimatePresence, motion, useIsPresent, useMotionValue, useTransform, type Transition } from 'motion/react'
import { useLayoutEffect, type Ref } from 'react'
import type { MessageEnterAction, PromptDeliveryIntent } from '@/types/api'
import { detectRendererPlatform, shortcutLabel } from '@/lib/platform-shortcuts'
import { ArrowUp } from './icons'
import { styles } from './composer.stylex'

interface ComposerSubmitProps {
  busy: boolean
  admitting: boolean
  disabled: boolean
  instant: boolean
  enterAction: MessageEnterAction
  slideTransition: Transition
  onSubmit(intent: PromptDeliveryIntent): void
  onStop(): void
  onTranscribeAndSend?(): void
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

// In a 32px button the arrow's shoulders fold into the top edge while the shaft widens.
function submitPath(t: number) {
  const top = 10.5 + 2.25 * t
  const bottom = 21.5 - 2.25 * t
  const side = 4.5 - 1.25 * t
  const shoulder = 15 - 2.25 * t
  const joint = top + 1.6 * Math.sin(t * Math.PI)
  const width = 3.25 * (1 - (1 - t) ** 2)
  return `M16 ${top} L${16 + side} ${shoulder} L${16 + width} ${joint} V${bottom} H${16 - width} V${joint} L${16 - side} ${shoulder} Z`
}

function AnimatedSubmitPath({ target }: { target: number }) {
  const progress = useMotionValue<number>(target)
  const path = useTransform(progress, submitPath)
  useLayoutEffect(() => {
    const distance = Math.abs(target - progress.get())
    if (!distance) return
    const tween = animate(progress, target, { duration: 0.22 * distance, ease: [1 / 3, 0, 2 / 3, 1] })
    return () => tween.stop()
  }, [progress, target])
  return <motion.path d={path} />
}

function FollowUpButton({
  ref,
  disabled,
  instant,
  enterAction,
  slideTransition,
  onSubmit,
}: Omit<ComposerSubmitProps, 'busy' | 'admitting' | 'onStop'> & { ref?: Ref<HTMLButtonElement> }) {
  const copy = busyShortcutCopy(enterAction)
  const present = useIsPresent()
  return (
    <motion.button
      ref={ref}
      type="button"
      {...stylex.props(styles.actionSize, styles.send, disabled ? styles.sendDisabled : enterAction === 'steer' && styles.steer)}
      aria-label={copy.primaryLabel}
      aria-description={copy.buttonDescription}
      aria-keyshortcuts="Enter"
      title={copy.buttonTitle}
      inert={!present}
      disabled={disabled}
      initial={instant ? false : { opacity: 0, x: 32 }}
      animate={{ opacity: 1, x: 0 }}
      exit={instant ? undefined : { opacity: 0, x: 32 }}
      transition={{ x: slideTransition, opacity: { duration: instant ? 0 : 0.14, ease: [0.2, 0, 0, 1] } }}
      whileTap={instant || disabled ? undefined : { scale: 0.96 }}
      onClick={() => onSubmit(copy.primaryIntent)}
    >
      <ArrowUp size={16} aria-hidden="true" />
    </motion.button>
  )
}

export function ComposerSubmit({ busy, admitting, onStop, onTranscribeAndSend, ...props }: ComposerSubmitProps) {
  const { disabled, instant, onSubmit } = props
  const stopping = busy && !onTranscribeAndSend
  const unavailable = !busy && !onTranscribeAndSend && disabled
  const target = stopping ? 1 : 0
  return (
    <>
      <AnimatePresence mode="popLayout" initial={false} anchorX="right">
        {stopping ? <FollowUpButton key="follow-up" {...props} /> : null}
      </AnimatePresence>
      <motion.button
        type="button"
        transition={{ scale: { duration: 0.11, ease: 'easeOut' } }}
        whileTap={instant || unavailable ? undefined : { scale: 0.96 }}
        {...stylex.props(
          styles.actionSize,
          styles.send,
          styles.submit,
          unavailable && !admitting && styles.sendDisabled,
          stopping && styles.stop,
          instant && styles.instant,
        )}
        aria-label={onTranscribeAndSend ? 'Transcribe and send message' : stopping ? 'Stop Pi' : 'Send message'}
        title={stopping ? 'Stop this run' : undefined}
        disabled={unavailable}
        onClick={onTranscribeAndSend ?? (stopping ? onStop : () => onSubmit('queue'))}
      >
        <svg width="16" height="16" viewBox="8 8 16 16" fill="currentColor" stroke="currentColor" strokeLinejoin="round" aria-hidden="true">
          {instant ? <path d={submitPath(target)} /> : <AnimatedSubmitPath target={target} />}
        </svg>
      </motion.button>
    </>
  )
}

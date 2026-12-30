import * as stylex from '@stylexjs/stylex'
import { motion, useIsPresent } from 'motion/react'
import { useEffect, useEffectEvent, useRef } from 'react'
import { useMachine } from '@xstate/react'
import { assign, setup } from 'xstate'
import { useInstantMotion } from '@/components/ContentMotion'
import type { ToastAction } from '@/hooks/useToast'
import { X } from '@/components/icons'
import { ApexButton, IconButton } from '@/components/ui'

const styles = stylex.create({
  toastRegion: {
    position: 'fixed',
    zIndex: 300,
    left: 0,
    right: 0,
    bottom: 18,
    display: 'flex',
    justifyContent: 'center',
    pointerEvents: 'none',
  },
  fuse: { position: 'absolute', bottom: 0, insetInline: 0, height: 2, backgroundColor: 'var(--apex)', opacity: 0.65, transformOrigin: 'left' },
  toast: {
    position: 'relative',
    overflow: 'hidden',
    pointerEvents: 'auto',
    maxWidth: 'min(520px, calc(100% - 32px))',
    minHeight: 36,
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    paddingTop: 7,
    paddingRight: 8,
    paddingBottom: 7,
    paddingLeft: 12,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'var(--border-strong)',
    borderRadius: 'var(--radius-lg)',
    color: 'var(--text)',
    backgroundColor: 'var(--surface-raised)',
    boxShadow: 'var(--shadow-popover)',
    fontSize: 'var(--fs-ui)',
    lineHeight: 1.4,
  },
  message: {
    minWidth: 0,
    overflowWrap: 'anywhere',
  },
  action: {
    flexShrink: 0,
    minHeight: 0,
    paddingBlock: 3,
    paddingInline: 8,
    borderColor: 'color-mix(in srgb, var(--apex) 32%, var(--border))',
    backgroundColor: {
      default: 'color-mix(in srgb, var(--apex) 10%, transparent)',
      ':hover': 'color-mix(in srgb, var(--apex) 18%, transparent)',
    },
    color: 'var(--apex)',
    fontWeight: 600,
    lineHeight: 1.3,
  },
  dismiss: {
    width: 22,
    height: 22,
  },
})

const fuseMachine = setup({
  types: {
    input: {} as number,
    context: {} as { remaining: number; started: number },
    events: {} as { type: 'pause' | 'resume' | 'dismiss' },
  },
  delays: { timeout: ({ context }) => context.remaining },
}).createMachine({
  context: ({ input }) => ({ remaining: input, started: 0 }),
  initial: 'start',
  on: { dismiss: '.dismissed' },
  states: {
    start: { always: [{ guard: ({ context }) => context.remaining > 0, target: 'running' }, { target: 'persistent' }] },
    persistent: {},
    running: {
      entry: assign({ started: () => Date.now() }),
      after: { timeout: 'expired' },
      on: { pause: { target: 'paused', actions: assign({ remaining: ({ context }) => Math.max(0, context.remaining - (Date.now() - context.started)) }) } },
    },
    paused: { on: { resume: 'running' } },
    expired: { type: 'final' },
    dismissed: { type: 'final' },
  },
})

export interface SwipeToastProps {
  message: string
  action?: ToastAction
  durationMs?: number
  onDismiss(): void
}

export function SwipeToast({ message, action, durationMs = 0, onDismiss }: SwipeToastProps) {
  const instant = useInstantMotion()
  const present = useIsPresent()
  const hoveredRef = useRef(false)
  const focusedRef = useRef(false)
  const [state, send, actor] = useMachine(fuseMachine, { input: durationMs })
  const { remaining } = state.context
  const paused = state.matches('paused')
  const expired = state.matches('expired')
  const expire = useEffectEvent(onDismiss)
  useEffect(() => {
    if (present && expired) expire()
  }, [present, expired])

  function syncPause() {
    send({ type: hoveredRef.current || focusedRef.current ? 'pause' : 'resume' })
  }

  function dismiss(run?: () => void) {
    if (!present || actor.getSnapshot().status !== 'active') return
    send({ type: 'dismiss' })
    run?.()
    onDismiss()
  }
  const regionStylex = stylex.props(styles.toastRegion)
  const toastStylex = stylex.props(styles.toast)
  return (
    <div className={regionStylex.className} style={regionStylex.style}>
      <motion.div
        inert={!present}
        drag={instant ? false : 'y'}
        dragConstraints={{ top: 0, bottom: 0 }}
        dragElastic={{ top: 0.05, bottom: 0.85 }}
        dragMomentum={false}
        onDragEnd={(_, { offset, velocity }) => {
          if (offset.y > 42 || (offset.y > 10 && velocity.y > 500)) dismiss()
        }}
        onPointerEnter={() => {
          hoveredRef.current = true
          syncPause()
        }}
        onPointerLeave={() => {
          hoveredRef.current = false
          syncPause()
        }}
        onFocus={() => {
          focusedRef.current = true
          syncPause()
        }}
        onBlur={(event) => {
          if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
          focusedRef.current = false
          syncPause()
        }}
        className={`toast ${toastStylex.className ?? ''}`.trim()}
        style={toastStylex.style}
        role="status"
        initial={instant ? false : { opacity: 0, y: '100%', scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={instant ? undefined : { opacity: 0, y: '100%', scale: 0.97, transition: { duration: 0.14, ease: [0.2, 0, 0, 1] } }}
        transition={instant ? { duration: 0 } : { duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
      >
        <span {...stylex.props(styles.message)}>{message}</span>
        {action ? (
          <ApexButton
            compact
            className="toast__action"
            xstyle={styles.action}
            onClick={() => {
              dismiss(action.onAction)
            }}
          >
            {action.label}
          </ApexButton>
        ) : null}
        <IconButton size="small" label="Dismiss" xstyle={styles.dismiss} onClick={() => dismiss()}>
          <X size={13} />
        </IconButton>
        {!instant && durationMs > 0 && (
          <motion.span
            {...stylex.props(styles.fuse)}
            aria-hidden
            initial={{ scaleX: remaining / durationMs }}
            animate={{ scaleX: paused ? remaining / durationMs : 0 }}
            transition={{ duration: paused ? 0 : remaining / 1000, ease: 'linear' }}
          />
        )}
      </motion.div>
    </div>
  )
}

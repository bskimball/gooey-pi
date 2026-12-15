import * as stylex from '@stylexjs/stylex'
import { motion, useReducedMotion } from 'motion/react'
import type { ToastAction } from '@/hooks/useToast'
import { X } from './icons'
import { ApexButton, IconButton } from './ui'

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
  toast: {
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

export function AppToast({ message, action, onDismiss }: { message: string; action?: ToastAction; onDismiss(): void }) {
  const instant =
    Boolean(useReducedMotion()) ||
    (typeof document !== 'undefined' && document.documentElement.classList.contains('reduce-motion')) ||
    Boolean((globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT)
  const regionStylex = stylex.props(styles.toastRegion)
  const toastStylex = stylex.props(styles.toast)
  return (
    <div className={regionStylex.className} style={regionStylex.style}>
      <motion.div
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
              action.onAction()
              onDismiss()
            }}
          >
            {action.label}
          </ApexButton>
        ) : null}
        <IconButton size="small" label="Dismiss" xstyle={styles.dismiss} onClick={onDismiss}>
          <X size={13} />
        </IconButton>
      </motion.div>
    </div>
  )
}

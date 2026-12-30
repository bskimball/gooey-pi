import { memo, useEffect, useLayoutEffect, useState, type Dispatch } from 'react'
import * as stylex from '@stylexjs/stylex'
import { AnimatePresence, motion } from 'motion/react'
import type { TurnRecoveryEvent, TurnRecoveryFailure } from '@/app/turnRecoveryMachine'
import { collapseMotionProps, useInstantMotion } from './ContentMotion'
import { WarningCircle, X } from './icons'
import { ApexButton, IconButton } from './ui'

const styles = stylex.create({
  strip: {
    display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8,
    padding: 8, marginBottom: 6, borderRadius: 10, border: '1px solid var(--border-subtle)',
    backgroundColor: 'var(--surface)', fontSize: 12,
  },
  detail: { flex: '1 1 155px', minWidth: 0 },
  message: { overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', color: 'var(--text-muted)' },
  actions: { display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', marginLeft: 'auto' },
})

// Keep the deadline in App even when navigating away unmounts the dock.
export function useRetryTimer(retryAtMs: number | null, retry: () => void) {
  useLayoutEffect(() => {
    if (retryAtMs === null) return
    let timer: number
    const schedule = () => {
      const delay = retryAtMs - Date.now()
      timer = window.setTimeout(() => {
        if (Date.now() < retryAtMs) schedule()
        else retry()
      }, Math.min(delay, 2_147_483_647))
    }
    schedule()
    return () => window.clearTimeout(timer)
  }, [retryAtMs, retry])
}

function Countdown({ deadline }: { deadline: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000))
  return <span>{seconds <= 60 ? `Retrying in ${seconds}s…` : `Retrying at ${new Date(deadline).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}…`}</span>
}

interface Props {
  failure: TurnRecoveryFailure | null
  quotaResetAtMs?: number | null
  dispatch: Dispatch<TurnRecoveryEvent>
  onRetry(): void
  disabled?: boolean
}

export const TurnRecoveryBar = memo(function TurnRecoveryBar({ failure, quotaResetAtMs, dispatch, onRetry, disabled }: Props) {
  const instant = useInstantMotion()
  const delivery = failure?.kind === 'not-delivered'
  return <AnimatePresence initial={false}>
    {failure && <motion.div key="failure" {...collapseMotionProps(instant)}>
      <div {...stylex.props(styles.strip)}>
        <WarningCircle size={16} />
        <div role="status" {...stylex.props(styles.detail)}>
          <strong>{delivery ? 'Message not delivered' : 'Turn failed'}</strong>
          <div title={failure.message} {...stylex.props(styles.message)}>{failure.message}</div>
        </div>
        <div {...stylex.props(styles.actions)}>
          {failure.retryAtMs !== null ? <>
            <Countdown deadline={failure.retryAtMs} />
            <ApexButton compact variant="primary" disabled={disabled} onClick={onRetry}>Retry now</ApexButton>
            <ApexButton compact onClick={() => dispatch({ type: 'CANCEL_RETRY' })}>Cancel</ApexButton>
          </> : <>
            <ApexButton compact variant="primary" disabled={disabled} onClick={onRetry}>{delivery ? 'Resend' : 'Continue'}</ApexButton>
            {failure.quotaLimited && quotaResetAtMs != null && quotaResetAtMs > Date.now() &&
              <ApexButton compact disabled={disabled} onClick={() => dispatch({ type: 'ARM_RETRY', retryAtMs: quotaResetAtMs })}>Auto-retry at reset</ApexButton>}
            {failure.transient && !failure.quotaLimited &&
              <ApexButton compact disabled={disabled} onClick={() => dispatch({ type: 'ARM_RETRY', retryAtMs: Date.now() + 10_000 })}>Auto-retry (10s)</ApexButton>}
          </>}
          <IconButton size="small" label="Dismiss failure" onClick={() => dispatch({ type: 'DISMISS' })}><X size={14} /></IconButton>
        </div>
      </div>
    </motion.div>}
  </AnimatePresence>
})

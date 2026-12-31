import * as stylex from '@stylexjs/stylex'
import { styles as inspectorStyles } from 'apex-ui/styles/inspector.stylex'
import { useIsPresent } from 'motion/react'
import { useLayoutEffect, useRef, type RefObject } from 'react'
import { useStableCallback } from '@/hooks/useStableCallback'
import { FloatingPanel } from '../ContentMotion'
import { ClockCounterClockwise } from '../icons'
import { ApexButton } from '../ui'

const styles = stylex.create({
  row: { width: '100%', justifyContent: 'flex-start', minWidth: 0, height: 31 },
  empty: { padding: 7, color: 'var(--text-tertiary)', fontSize: 'var(--fs-meta)' },
})

interface Props {
  id: string
  trigger: RefObject<HTMLButtonElement | null>
  history: string[]
  onNavigate(url: string): void
  onClear(): void
  onClose(): void
}

export function BrowserHistory({ id, trigger, history, onNavigate, onClose, onClear }: Props) {
  const panel = useRef<HTMLDivElement>(null)
  const present = useIsPresent()
  const close = useStableCallback(onClose)
  useLayoutEffect(() => {
    const node = panel.current
    if (!present || !node) return
    const doc = node.ownerDocument
    const outside = (event: Event) => {
      const path = event.composedPath()
      if (!path.includes(node) && !(trigger.current && path.includes(trigger.current))) close()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      close()
      trigger.current?.focus({ preventScroll: true })
    }
    node.querySelector<HTMLButtonElement>('[data-recent-page]')?.focus({ preventScroll: true })
    doc.addEventListener('pointerdown', outside, true)
    doc.addEventListener('focusin', outside, true)
    doc.addEventListener('keydown', escape, true)
    return () => {
      doc.removeEventListener('pointerdown', outside, true)
      doc.removeEventListener('focusin', outside, true)
      doc.removeEventListener('keydown', escape, true)
    }
  }, [close, present, trigger])
  return (
    <FloatingPanel ref={panel} id={id} role="dialog" aria-label="Recent pages" className={`browser-history ${stylex.props(inspectorStyles.browserHistory).className}`}>
      <div>
        <strong>Recent pages</strong>
        <ApexButton compact variant="quiet" disabled={!history.length} onClick={onClear}>Clear</ApexButton>
      </div>
      {history.length === 0 && <p role="status" {...stylex.props(styles.empty)}>No recent pages</p>}
      {history.slice().reverse().map((url, index) => (
        <ApexButton
          key={`${history.length - index}-${url}`}
          compact variant="quiet" data-recent-page="" title={url} xstyle={styles.row}
          icon={<ClockCounterClockwise size={12} />}
          onClick={() => onNavigate(url)}
        >
          {url}
        </ApexButton>
      ))}
    </FloatingPanel>
  )
}

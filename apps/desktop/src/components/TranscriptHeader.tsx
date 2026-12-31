import * as stylex from '@stylexjs/stylex'
import { memo, type ReactNode, type RefObject } from 'react'
import { Reveal, useInstantMotion } from './ContentMotion'
import { TurnNavigator } from './transcript/turn-navigator'

const styles = stylex.create({
  // Sits above (not over) the transcript scroller. A translucent darkening tint separates the
  // chat header from the transcript while letting the shell's --canvas-glow wash read through.
  header: {
    position: 'relative', zIndex: 20, width: '100%', flexShrink: 0,
    backgroundColor: 'var(--transcript-header, transparent)', borderBottom: '1px solid var(--border-subtle)',
  },
  inner: {
    width: '100%', maxWidth: 'var(--transcript-measure)', marginInline: 'auto', display: 'flex', alignItems: 'center',
    gap: 12, paddingInline: { default: 28, '@media (max-width: 720px)': 24 }, paddingBlock: 4, minHeight: 36,
  },
  actions: { display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 },
  currentTurn: { flex: '1 1 auto', minWidth: 0, overflow: 'hidden' },
})

export const TranscriptHeader = memo(function TranscriptHeader({ scrollRef, active, loading, instant: instantProp, children }: {
  scrollRef: RefObject<HTMLDivElement | null>
  active: boolean
  loading?: boolean
  instant?: boolean
  children?: ReactNode
}) {
  const instant = useInstantMotion() || Boolean(instantProp)
  return (
    <div {...stylex.props(styles.header)}>
      <div {...stylex.props(styles.inner)}>
        <div {...stylex.props(styles.currentTurn)}>
          <Reveal instant={instant}>{!loading && <TurnNavigator scrollRef={scrollRef} active={active} inline />}</Reveal>
        </div>
        <div {...stylex.props(styles.actions)}>{children}</div>
      </div>
    </div>
  )
})

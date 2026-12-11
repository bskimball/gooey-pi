import { Button } from '@astryxdesign/core/Button'
import * as stylex from '@stylexjs/stylex'
import type { TranscriptMessage } from '@/types/api'
import { ArrowDown } from '../icons'
import { StatusMark } from '../activity/StatusMark'
import { useInstantMotion } from '../ContentMotion'
import { activeWorkLabel, liveWorkStatus } from './timeline'

const styles = stylex.create({
  row: {
    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12,
    width: '100%', maxWidth: 'var(--transcript-measure)', marginInline: 'auto',
    minWidth: 0, flexShrink: 0, paddingBlock: 4,
    paddingInline: { default: 28, '@container (max-width: 500px)': 16 },
    color: 'var(--text-secondary)', fontSize: 'var(--fs-meta)',
  },
  status: { display: 'flex', alignItems: 'center', minWidth: 0, gap: 6, flexGrow: 1 },
  label: { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
  jump: {
    flexShrink: 0, height: 30, paddingInline: 10, borderRadius: 'var(--radius-md)',
    fontWeight: 550, fontSize: 'var(--fs-meta)', color: 'var(--text)',
    backgroundColor: { default: 'var(--surface-selected)', ':hover': 'var(--surface-hover)' },
    backgroundImage: 'none', boxShadow: 'none',
  },
})

interface LatestOutputProps {
  latest?: TranscriptMessage
  live: boolean
  newOutput: boolean
  showTools: boolean
  showReasoning: boolean
  onJump(behavior: ScrollBehavior): void
}

function activityLabel({ latest, live, newOutput, showTools, showReasoning }: LatestOutputProps) {
  if (!live) return newOutput ? 'New output' : undefined
  if (latest?.role !== 'assistant') return 'Working'
  const tool = showTools && activeWorkLabel(latest.parts)
  if (tool) return tool
  if (latest.parts.at(-1)?.type === 'text') return 'Writing reply'
  return liveWorkStatus(latest.parts, showReasoning, showTools)
}

/** A sibling of the scroller, so even a long command never obscures the line being read. */
export function LatestOutput(props: LatestOutputProps) {
  const instant = useInstantMotion()
  const label = activityLabel(props)
  return (
    <div {...stylex.props(styles.row)}>
      {label ? (
        <span {...stylex.props(styles.status)}>
          <StatusMark state={props.live ? 'running' : 'pending'} size={13} />
          <span {...stylex.props(styles.label)} title={label}>{label}</span>
        </span>
      ) : null}
      <Button
        variant="ghost" size="sm" label="Jump to latest" icon={<ArrowDown size={14} />} xstyle={styles.jump}
        onClick={(event) => props.onJump(instant || props.live || event.detail === 0 ? 'instant' : 'smooth')}
      />
    </div>
  )
}

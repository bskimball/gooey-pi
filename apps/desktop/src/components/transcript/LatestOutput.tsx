import { Button } from '@astryxdesign/core/Button'
import * as stylex from '@stylexjs/stylex'
import { styles as transcriptStyles } from 'apex-ui/styles/transcript.stylex'
import type { TranscriptMessage } from '@/types/api'
import { ArrowDown } from '../icons'
import { StatusMark } from '../activity/StatusMark'
import { useInstantMotion } from '../ContentMotion'
import { LiveActivityText, toolIcon, useLiveActivity } from './timeline'

const styles = stylex.create({
  row: {
    display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) max-content minmax(0, 1fr)',
    alignItems: 'center', columnGap: 12,
    width: '100%', maxWidth: 'var(--transcript-measure)', marginInline: 'auto',
    minWidth: 0, flexShrink: 0, paddingBlock: 4,
    paddingInline: { default: 28, '@container (max-width: 500px)': 16 },
    color: 'var(--text-secondary)', fontSize: 'var(--fs-meta)',
  },
  status: { display: 'flex', alignItems: 'center', minWidth: 0, gap: 6, overflow: 'hidden' },
  label: { position: 'relative', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
  jump: {
    gridColumn: '2', height: 30, paddingInline: 10, borderRadius: 'var(--radius-md)',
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

/** A sibling of the scroller, so even a long command never obscures the line being read. */
export function LatestOutput(props: LatestOutputProps) {
  const instant = useInstantMotion()
  const activity = useLiveActivity(props.live ? props.latest : undefined, props.showReasoning, props.showTools)
  const { step } = activity
  const label = props.live ? activity.label : props.newOutput ? 'New output' : undefined
  return (
    <div {...stylex.props(styles.row)}>
      {label ? (
        <span {...stylex.props(styles.status)}>
          {step && <span {...stylex.props(transcriptStyles.activityLineIcon, transcriptStyles.activeTool)}>{toolIcon(step.kind, true)}</span>}
          {!props.live && <StatusMark state="pending" size={13} />}
          <span {...stylex.props(styles.label)} title={label}>
            {props.live ? <LiveActivityText activity={activity} instant={instant} /> : label}
          </span>
        </span>
      ) : null}
      <Button
        variant="ghost" size="sm" label="Jump to latest" icon={<ArrowDown size={14} />} xstyle={styles.jump}
        onClick={(event) => props.onJump(instant || props.live || event.detail === 0 ? 'instant' : 'smooth')}
      />
    </div>
  )
}

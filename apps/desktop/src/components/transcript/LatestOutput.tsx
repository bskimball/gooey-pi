import { Button } from '@astryxdesign/core/Button'
import * as stylex from '@stylexjs/stylex'
import { latestOutputMarker, styles as transcriptStyles } from 'apex-ui/styles/transcript.stylex'
import { useActorRef, useSelector } from '@xstate/react'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import { useEffect, type Ref } from 'react'
import { assign, setup } from 'xstate'
import type { TranscriptMessage } from '@/types/api'
import { ArrowDown } from '../icons'
import { StatusMark } from '../activity/StatusMark'
import { fadeMotionProps, popMotionProps, useInstantMotion } from '../ContentMotion'
import { LiveActivityText, type LiveActivity, toolIcon, useLiveActivity } from './timeline'

const JumpButton = motion.create(Button)

const styles = stylex.create({
  row: {
    display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) max-content minmax(0, 1fr)',
    gridTemplateRows: '30px', alignItems: 'center', columnGap: 12,
    width: '100%', maxWidth: 'var(--transcript-measure)', marginInline: 'auto',
    minWidth: 0, flexShrink: 0, paddingBlock: 4, boxSizing: 'border-box',
    paddingInline: { default: 28, '@media (max-width: 720px)': 15, '@container (max-width: 500px)': 15 },
    color: 'var(--text-secondary)', fontSize: 'var(--fs-meta)',
  },
  activity: { display: 'flex', alignItems: 'center', gap: 'inherit', minWidth: 0 },
  status: { position: 'relative', gridRow: '1', gridColumn: '1', display: 'flex', alignItems: 'center', minWidth: 0, gap: 6, overflow: 'hidden' },
  fullWidth: { gridColumn: '1 / -1' },
  label: { minWidth: 0, position: 'relative', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
  liveLabel: { fontSize: 'var(--fs-ui)', fontWeight: 550, lineHeight: '20px' },
  jump: {
    gridRow: '1', gridColumn: '2', height: 30, paddingInline: 10, borderRadius: 'var(--radius-md)',
    fontWeight: 550, fontSize: 'var(--fs-meta)', color: 'var(--text)',
    backgroundColor: { default: 'var(--surface-selected)', ':hover': 'var(--surface-hover)' },
    backgroundImage: 'none', boxShadow: 'none',
  },
})

interface LatestOutputProps {
  latest?: TranscriptMessage
  turnId?: string
  active: boolean
  showJump: boolean
  newOutput: boolean
  showTools: boolean
  onJump(behavior: ScrollBehavior): void
}

// Only the fallback waits. More empty deltas must never restart the grace period.
const activityMachine = setup({
  types: {
    context: {} as { previous?: LiveActivity },
    events: {} as { type: 'STEP'; activity: LiveActivity } | { type: 'GAP' },
  },
}).createMachine({
  initial: 'thinking',
  context: {},
  on: {
    STEP: { target: '.working', actions: assign({ previous: ({ event }) => event.activity }) },
  },
  states: {
    thinking: { entry: assign({ previous: undefined }) },
    working: { on: { GAP: 'grace' } },
    grace: { after: { 400: 'thinking' } },
  },
})

function LiveStatus({ latest, showTools, instant }: Pick<LatestOutputProps, 'latest' | 'showTools'> & { instant: boolean }) {
  const current = useLiveActivity(latest, showTools)
  const actor = useActorRef(activityMachine)
  const held = useSelector(actor, (state) => current ? undefined : state.context.previous)
  useEffect(() => {
    actor.send(current ? { type: 'STEP', activity: current } : { type: 'GAP' })
  }, [actor, current])

  const activity: LiveActivity = current ?? held ?? { label: 'Thinking' }
  // Keep the verb in place while arguments stream. Swap the icon and label
  // together only when the activity itself changes.
  const key = activity.step ? activity.step.tool ?? activity.step.key : activity.label
  const label = <ActivityLabel key={instant ? undefined : key} activity={activity} instant={instant} />
  return instant ? label : <AnimatePresence initial={false} mode="popLayout">{label}</AnimatePresence>
}

function ActivityLabel({ activity, instant, ref }: { activity: LiveActivity; instant: boolean; ref?: Ref<HTMLSpanElement> }) {
  const present = useIsPresent()
  return <motion.span ref={ref} {...stylex.props(styles.activity)} {...fadeMotionProps(instant)} aria-hidden={!present || undefined}>
    {activity.step && <span aria-hidden="true" {...stylex.props(transcriptStyles.activityLineIcon, transcriptStyles.activeTool)}>{toolIcon(activity.step.kind, true)}</span>}
    <span {...stylex.props(styles.label, styles.liveLabel)} title={activity.label}>
      <LiveActivityText activity={activity} instant={instant} />
    </span>
  </motion.span>
}

function Jump({ instant, active, onJump }: Pick<LatestOutputProps, 'active' | 'onJump'> & { instant: boolean }) {
  const present = useIsPresent()
  return (
    <JumpButton
      {...popMotionProps(instant)}
      variant="ghost" size="sm" label="Jump to latest" icon={<ArrowDown size={14} />} xstyle={styles.jump}
      isDisabled={!present}
      aria-hidden={!present || undefined}
      onClick={(event) => onJump(instant || active || event.detail === 0 ? 'instant' : 'smooth')}
    />
  )
}

function OutputRow({ active, showJump, turnId, latest, showTools, newOutput, onJump, instant }: LatestOutputProps & { instant: boolean }) {
  const present = useIsPresent()
  return (
    <motion.div
      {...stylex.props(latestOutputMarker, styles.row)}
      inert={!present}
      aria-hidden={!present || undefined}
      initial={instant ? false : { opacity: 0, y: 3 }}
      animate={{ opacity: 1, y: 0 }}
      exit={instant ? undefined : { opacity: 0, y: 2, transition: { duration: 0.1, ease: [0.2, 0, 0, 1] } }}
      transition={{ duration: instant ? 0 : 0.16, ease: [0.23, 1, 0.32, 1] }}
    >
      <AnimatePresence initial={false}>
        {active || newOutput ? (
          <motion.span
            role="status"
            className={`work-disclosure__status ${stylex.props(styles.status, !showJump && styles.fullWidth).className ?? ''}`}
            initial={instant ? false : { opacity: 0, y: 3 }}
            animate={{ opacity: 1, y: 0 }}
            exit={instant ? undefined : { opacity: 0, y: -2, transition: { duration: 0.1, ease: [0.2, 0, 0, 1] } }}
            transition={{ duration: instant ? 0 : 0.16, ease: [0.23, 1, 0.32, 1] }}
          >
            {active
              ? <LiveStatus key={`${turnId}:${showTools}`} latest={latest} showTools={showTools} instant={instant} />
              : <><StatusMark state="pending" size={13} /><span {...stylex.props(styles.label)}>New output</span></>}
          </motion.span>
        ) : null}
      </AnimatePresence>
      {instant
        ? showJump && <Jump instant active={active} onJump={onJump} />
        : <AnimatePresence initial={false}>{showJump && <Jump instant={false} active={active} onJump={onJump} />}</AnimatePresence>}
    </motion.div>
  )
}

/** The scroller and footer are siblings. Pinning changes the button, never a live row's height. */
export function LatestOutput(props: LatestOutputProps) {
  const instant = useInstantMotion()
  const row = props.active || props.showJump ? <OutputRow {...props} instant={instant} /> : null
  return instant ? row : <AnimatePresence initial={false}>{row}</AnimatePresence>
}

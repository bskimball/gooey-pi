import { Badge } from '@astryxdesign/core/Badge'
import { useDismissedFailures } from '@/hooks/useDismissedFailures'
import { SpecialistRecoveryBar } from './SpecialistRecoveryBar'
import * as stylex from '@stylexjs/stylex'
import { styles as agentsStyles } from 'apex-ui/styles/agents.stylex'
import { styles as inspectorStyles } from 'apex-ui/styles/inspector.stylex'
import { styles as transcriptStyles } from 'apex-ui/styles/transcript.stylex'
import { AnimatePresence, animate, motion, useInstantLayoutTransition, useMotionValue, type AnimationPlaybackControls, type Transition } from 'motion/react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { collapseMotionProps, prefersInstantMotion, useInstantMotion } from '../ContentMotion'
import { CaretRight } from '../icons'
import { SpecialistEngineMark } from './SpecialistEngineMark'
import type { PiSpecialistSummary } from './session-summary'
import { isLiveSpecialist, specialistStatusLabel } from '@/lib/specialist-status'

/** Finished agents listed before the rest collapse into a "+N" entry; the Agents tab holds them all. */
const FINISHED_LIMIT = 8
const TOKEN_DIAMETER = 24
const TOKEN_STEP = 19 // 24px token with fixed 5px overlap
const STACK_HORIZONTAL_PADDING = 8
const EASE_OUT: Transition['ease'] = [0.23, 1, 0.32, 1]
const EASE_IN: Transition['ease'] = [0.2, 0, 0, 1]
const DISCLOSURE_TRANSITION = { duration: 0.21, ease: EASE_OUT } as const
const runningPulse = stylex.keyframes({
  '50%': { boxShadow: '0 0 5px 2px color-mix(in srgb, var(--apex) 45%, transparent)' },
})
const styles = stylex.create({
  failed: { color: 'var(--danger)', fontSize: 'var(--fs-meta)', marginBlock: 6 },
  finishedTransition: { overflow: 'clip', overflowClipMargin: 4 },
  instantTransition: { transitionProperty: 'none' },
  heading: { justifyContent: 'flex-start', columnGap: 10 },
  name: { minWidth: 0, flexShrink: 1, maxWidth: '45%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  needsInput: { flex: '0 0 auto', marginLeft: 'auto', paddingLeft: 6, fontWeight: 550, fontSize: 'var(--fs-micro)', whiteSpace: 'nowrap' },
  liveTokenRunning: {
    borderTopColor: 'var(--apex)',
    borderRightColor: 'var(--apex)',
    borderBottomColor: 'var(--apex)',
    borderLeftColor: 'var(--apex)',
  },
  liveTokenPulse: {
    animationName: { default: runningPulse, '@media (prefers-reduced-motion: reduce)': 'none' },
    animationDuration: '2.4s',
    animationTimingFunction: 'ease-in-out',
    animationIterationCount: 'infinite',
  },
  liveTokenWaiting: {
    borderTopColor: 'var(--warning)',
    borderRightColor: 'var(--warning)',
    borderBottomColor: 'var(--warning)',
    borderLeftColor: 'var(--warning)',
  },
})

/** Computes how many 24px overlapped tokens fit inside `width` without horizontal scrolling. */
export function collapsedFinishedCapacity(width: number, total: number, max = FINISHED_LIMIT): number {
  const capped = Math.min(total, max)
  if (!Number.isFinite(width) || width <= 0) return capped
  const usable = width - STACK_HORIZONTAL_PADDING
  if (usable < TOKEN_DIAMETER) return Math.min(1, capped)
  const availableSlots = 1 + Math.floor((usable - TOKEN_DIAMETER) / TOKEN_STEP)
  if (total <= Math.min(max, availableSlots)) return total
  return Math.min(max, Math.max(1, availableSlots - 1))
}

interface FinishedItem {
  key: string
  index: number
  className: string
  avatar: ReactNode
  label: string
  title: string
  onClick(): void
  details: ReactNode
  rowClassName?: string
}

interface SummaryAgentsSectionProps {
  sessionKey?: string
  loading?: boolean
  specialists: readonly PiSpecialistSummary[]
  onOpenSpecialist(id: string): void
}

/** Overview Agents section: live workers stay on top; finished ones collapse into a horizontal strip of chips. */
export function SummaryAgentsSection({ specialists, onOpenSpecialist, sessionKey = '', loading = false }: SummaryAgentsSectionProps) {
  const skipMotion = useInstantMotion()
  const startInstantLayoutTransition = useInstantLayoutTransition()
  const [finishedCollapsed, setFinishedCollapsed] = useState(true)
  // Decided at click time from live preferences, so a stale render-time sample cannot snap a pointer toggle.
  const [instantToggle, setInstantToggle] = useState(true)
  const finishedListId = useId()
  // The finished block's height animates to its measured natural height so content below glides, not jumps.
  // An explicit motion value pins the pixel height from the first measure, so even the first toggle has a
  // starting height to tween from (a declarative `animate` from unset `auto` writes nothing until it changes).
  const finishedGridRef = useRef<HTMLDivElement>(null)
  const finishedListRef = useRef<HTMLDivElement>(null)
  const [stackWidth, setStackWidth] = useState(0)
  const finishedHeight = useMotionValue<number | 'auto'>('auto')
  const instantRef = useRef(instantToggle)
  instantRef.current = instantToggle || skipMotion
  const tweenRef = useRef<AnimationPlaybackControls | undefined>(undefined)
  const targetHeightRef = useRef<number | null>(null)
  const measureRef = useRef<(() => void) | undefined>(undefined)
  // While avatars travel between layouts, the strip's scroll clip is lifted so it cannot crop them.
  const [transitioning, setTransitioning] = useState(false)
  const { dismissed, dismiss } = useDismissedFailures(sessionKey, specialists, loading)
  const unresolved = (entry: PiSpecialistSummary) => entry.status === 'error' && !entry.retriedBy && !dismissed.has(entry.id)
  const failed = specialists.filter(unresolved)
  const finished = specialists.filter((entry) => !isLiveSpecialist(entry.status) && !unresolved(entry)).reverse()
  const hasFinished = finished.length > 0
  useLayoutEffect(() => {
    const node = finishedGridRef.current
    if (!node || typeof ResizeObserver === 'undefined') return
    const measure = () => {
      const next = node.offsetHeight
      const current = finishedHeight.get()
      if (!instantRef.current && tweenRef.current && targetHeightRef.current === next) return
      tweenRef.current?.stop()
      tweenRef.current = undefined
      targetHeightRef.current = next
      if (current === next) return setTransitioning(false)
      if (current === 'auto' || instantRef.current) {
        finishedHeight.set(next)
        if (node.parentElement) node.parentElement.style.height = `${next}px`
        return setTransitioning(false)
      }
      tweenRef.current = animate(finishedHeight, next, {
        ...DISCLOSURE_TRANSITION,
        onComplete: () => {
          tweenRef.current = undefined
          setTransitioning(false)
        },
      })
    }
    measureRef.current = measure
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => {
      measureRef.current = undefined
      observer.disconnect()
      tweenRef.current?.stop()
      tweenRef.current = undefined
      targetHeightRef.current = null
      finishedHeight.set('auto')
    }
  }, [hasFinished, finishedHeight])
  useLayoutEffect(() => {
    measureRef.current?.()
  }, [finishedCollapsed, instantToggle, skipMotion])
  useLayoutEffect(() => {
    const node = finishedListRef.current
    if (!finishedCollapsed || !node || typeof ResizeObserver === 'undefined') return
    const updateWidth = () => {
      const next = Math.floor(node.clientWidth)
      setStackWidth((prev) => (prev === next ? prev : next))
    }
    updateWidth()
    const observer = new ResizeObserver(updateWidth)
    observer.observe(node)
    return () => observer.disconnect()
  }, [finishedCollapsed, hasFinished])
  // Entry animations only for changes after the section first renders, not for opening the Overview tab.
  const mounted = useRef(false)
  useEffect(() => { mounted.current = true }, [])
  const animateEntry = mounted.current && !skipMotion

  const live = specialists.filter((specialist) => isLiveSpecialist(specialist.status))
  const runningCount = live.filter((specialist) => specialist.status === 'running').length
  const waitingCount = live.length - runningCount
  const visibleFinishedLimit = finishedCollapsed
    ? collapsedFinishedCapacity(stackWidth, finished.length, FINISHED_LIMIT)
    : FINISHED_LIMIT
  const shownFinished = finished.slice(0, visibleFinishedLimit)
  const hiddenFinished = finished.length - shownFinished.length
  if (!specialists.length) return null
  const liveLayout = JSON.stringify(live.map(({ id }) => id))
  const finishedLayout = JSON.stringify([live.length, finishedCollapsed, hiddenFinished, shownFinished.map(({ id }) => id)])

  const enter = (index: number): Transition => (skipMotion ? { duration: 0 } : { duration: 0.18, ease: EASE_OUT, delay: Math.min(index, 8) * 0.025 })
  const instant = instantToggle || skipMotion
  const disclosure: Transition = instant ? { duration: 0 } : DISCLOSURE_TRANSITION
  const exit = skipMotion ? undefined : { opacity: 0, transition: { duration: 0.1, ease: EASE_IN } }
  const row = (specialist: PiSpecialistSummary, index: number) => (
    <motion.button
      type="button"
      key={specialist.id}
      layout={skipMotion ? false : 'position'}
      layoutDependency={liveLayout}
      className={`is-${specialist.status}`}
      title={specialistStatusLabel[specialist.status]}
      onClick={() => onOpenSpecialist(specialist.id)}
      initial={animateEntry ? { opacity: 0, y: -4 } : false}
      animate={{ opacity: 1, y: 0 }}
      exit={exit}
      transition={enter(index)}
    >
      <span
        aria-hidden="true"
        data-status={specialist.status}
        className={`summary-agent-token is-${specialist.status} ${stylex.props(
          inspectorStyles.summaryAgentToken,
          specialist.status === 'running' && styles.liveTokenRunning,
          specialist.status === 'running' && !skipMotion && styles.liveTokenPulse,
          specialist.status === 'waiting' && styles.liveTokenWaiting,
        ).className ?? ''}`}
      >
        <SpecialistEngineMark specialist={specialist} neutral />
      </span>
      <strong {...stylex.props(styles.name)}>{specialist.agent}</strong>
      <span>{specialist.activity || specialist.mission}</span>
      {specialist.status === 'waiting' ? <span {...stylex.props(styles.needsInput, agentsStyles.waiting)}>Needs input</span> : null}
      <CaretRight size={11} aria-hidden="true" />
    </motion.button>
  )
  const moreLabel = `${hiddenFinished} more finished ${hiddenFinished === 1 ? 'agent' : 'agents'}`
  const openFirstHidden = () => { const next = finished[shownFinished.length]; if (next) onOpenSpecialist(next.id) }
  // Newest token sits on top of the overlap; CSS raises a hovered or focused token above all of them.
  const stackOrder = (index: number) => ({ '--stack-z': FINISHED_LIMIT + 1 - index }) as CSSProperties
  // Position-only layout moves avatars without scaling text. Layout is always registered, even if the previous
  // render sampled reduced motion, so the pre-click snapshot exists; keyboard and reduced-motion toggles snap
  // through the zero-duration `disclosure` transition instead.
  const spatial = 'position' as const
  const revealDetails = { initial: instant ? false : { opacity: 0 }, animate: { opacity: 1 }, transition: instant ? { duration: 0 } : { duration: 0.16, ease: EASE_OUT, delay: 0.06 } } as const
  const finishedItem = (item: FinishedItem) => (
    <motion.button
      type="button"
      role="listitem"
      key={item.key}
      layout={spatial}
      layoutDependency={finishedLayout}
      className={finishedCollapsed
        ? `summary-agent-item ${stylex.props(inspectorStyles.summaryAgentStackItem, instant && styles.instantTransition).className ?? ''}`
        : `summary-agent-item ${item.rowClassName ?? ''}`}
      style={stackOrder(item.index)}
      aria-label={item.label}
      title={item.title}
      onClick={item.onClick}
      initial={animateEntry ? { opacity: 0 } : false}
      animate={{ opacity: 1 }}
      exit={exit}
      transition={{ ...enter(item.index), layout: disclosure }}
    >
      <motion.span
        layout={spatial}
        layoutDependency={finishedLayout}
        transition={{ layout: disclosure }}
        aria-hidden="true"
        className={`summary-agent-token ${item.className} ${stylex.props(inspectorStyles.summaryAgentToken).className ?? ''}`}
      >
        {item.avatar}
      </motion.span>
      {finishedCollapsed ? null : item.details}
      {finishedCollapsed ? null : <CaretRight size={11} aria-hidden="true" />}
    </motion.button>
  )

  return (
    <section className={`summary-section summary-agents ${stylex.props(inspectorStyles.summarySection).className ?? ''}`}>
      <h3 className={`summary-agents__heading ${stylex.props(inspectorStyles.summaryAgentsHeading, styles.heading).className ?? ''}`}>
        <span>Agents</span>
        {failed.length ? <Badge variant="error" label={`${failed.length} failed`} /> : null}
        {runningCount ? <span className="summary-agents__count">{runningCount} running</span> : null}
        {waitingCount ? <span className={`summary-agents__count ${stylex.props(agentsStyles.waiting).className ?? ''}`}>{waitingCount} waiting</span> : null}
      </h3>
      {live.length ? (
        <div className={`summary-agent-list ${stylex.props(inspectorStyles.summaryAgentList).className ?? ''}`} aria-label={waitingCount ? (runningCount ? 'Running and waiting agents' : 'Waiting agents') : 'Running agents'}>
          <AnimatePresence initial={false} mode="popLayout">
            {live.map((specialist, index) => row(specialist, index))}
          </AnimatePresence>
        </div>
      ) : null}
      <AnimatePresence initial={false}>
        {failed.length ? (
          <motion.section key="failed" aria-label="Failed agents" {...collapseMotionProps(skipMotion)}>
            <h4 {...stylex.props(styles.failed)}>Failed</h4>
            <AnimatePresence initial={false}>
              {failed.map((entry) => (
                <motion.div key={entry.id} {...collapseMotionProps(skipMotion)}>
                  <SpecialistRecoveryBar
                    specialist={entry}
                    parentSessionFile={sessionKey}
                    overview={{ open: () => onOpenSpecialist(entry.id), dismiss: () => dismiss(entry.id) }}
                  />
                </motion.div>
              ))}
            </AnimatePresence>
          </motion.section>
        ) : null}
      </AnimatePresence>
      {finished.length ? (
        <motion.div
          className={stylex.props((live.length > 0 || failed.length > 0) && inspectorStyles.summaryAgentsFinishedAfterLive, transitioning && styles.finishedTransition).className}
          style={{ height: finishedHeight }}
        >
        <div ref={finishedGridRef} className={`summary-agents__finished ${stylex.props(inspectorStyles.summaryAgentsFinished).className ?? ''}`}>
          <button
            type="button"
            className={`summary-agents__toggle ${stylex.props(inspectorStyles.runConfigToggle, inspectorStyles.summaryAgentsFinishedToggle).className ?? ''}`}
            aria-expanded={!finishedCollapsed}
            aria-controls={finishedListId}
            onClick={(event) => {
              // Keyboard activation (detail 0) toggles instantly; pointer disclosure animates.
              const snap = skipMotion || event.detail === 0 || prefersInstantMotion()
              const apply = () => {
                setInstantToggle(snap)
                setTransitioning(!snap)
                setFinishedCollapsed((value) => !value)
              }
              if (snap) {
                let applied = false
                startInstantLayoutTransition(() => {
                  applied = true
                  apply()
                })
                if (!applied) apply()
              } else {
                apply()
              }
            }}
          >
            <CaretRight size={12} className={`disclosure-caret ${stylex.props(transcriptStyles.disclosureCaret, instant && styles.instantTransition).className ?? ''}`} aria-hidden="true" />
            <span>Finished</span>
            <span className="summary-agents__count">{finished.length}</span>
          </button>
          {/* One keyed collection: the same avatars slide between the inline stack and the vertical rows. */}
          <div
            ref={finishedListRef}
            id={finishedListId}
            role="list"
            aria-label="Finished agents"
            className={`${finishedCollapsed ? 'summary-agent-stack' : 'summary-agent-list'} ${stylex.props(inspectorStyles.summaryAgentsFinishedItems, finishedCollapsed ? inspectorStyles.summaryAgentStack : inspectorStyles.summaryAgentRows, finishedCollapsed && !transitioning && inspectorStyles.summaryAgentStackScroll).className ?? ''}`}
          >
            <AnimatePresence initial={false}>
              {shownFinished.map((specialist, index) => finishedItem({
                key: specialist.id,
                index,
                className: `is-${specialist.status}`,
                avatar: <SpecialistEngineMark specialist={specialist} neutral />,
                label: `${specialist.agent}: ${specialistStatusLabel[specialist.status]}. ${specialist.activity || specialist.mission}`,
                title: `${specialist.agent} · ${specialistStatusLabel[specialist.status]}\n${specialist.activity || specialist.mission}`,
                onClick: () => onOpenSpecialist(specialist.id),
                details: (
                  <>
                    <motion.strong {...revealDetails}>{specialist.agent}</motion.strong>
                    <motion.span {...revealDetails}>{specialist.activity || specialist.mission}</motion.span>
                  </>
                ),
              }))}
              {hiddenFinished > 0 ? finishedItem({
                key: 'more',
                index: shownFinished.length,
                className: 'summary-agent-token--more',
                avatar: `+${hiddenFinished}`,
                label: moreLabel,
                title: moreLabel,
                onClick: openFirstHidden,
                details: <motion.span {...revealDetails}>{moreLabel}</motion.span>,
                rowClassName: 'summary-agent-list__more',
              }) : null}
            </AnimatePresence>
          </div>
        </div>
        </motion.div>
      ) : null}
    </section>
  )
}

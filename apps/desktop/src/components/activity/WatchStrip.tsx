import * as stylex from '@stylexjs/stylex'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { isSessionRunning, isSessionWaiting } from '@/app/session-attention'
import type { SessionLiveMap } from '@/app/session-live'
import { collapseMotionProps, useInstantMotion } from '@/components/ContentMotion'
import { Bell, Check, X } from '@/components/icons'
import { ApexButton, IconButton } from '@/components/ui'
import type { SessionRecord, SessionWatchRecord } from '@/types/api'
import { styles } from './watch-strip.stylex'

const MAX_INLINE_PILLS = 4
const RESOLVED_HOLD_MS = 5_000

export type WatchVisualKind = 'running' | 'waiting' | 'failed' | 'resolved' | 'watching'

export function resolveWatchVisualKind(
  watch: SessionWatchRecord,
  session?: SessionRecord,
  liveBySession?: SessionLiveMap,
): WatchVisualKind {
  if (watch.state === 'resolved') return 'resolved'
  if (watch.lastEventKind === 'failed' || session?.status === 'failed' || watch.lastStatus === 'failed') return 'failed'
  const live = session ? liveBySession?.[session.filePath] : undefined
  if (
    watch.lastEventKind === 'waiting_for_user' ||
    (session && (isSessionWaiting(session) || Boolean(live?.pendingQuestion))) ||
    watch.lastStatus === 'waiting'
  ) {
    return 'waiting'
  }
  if ((session && isSessionRunning(session, live)) || watch.lastStatus === 'running') return 'running'
  if (watch.lastEventKind === 'completed') return 'resolved'
  return 'watching'
}

export function watchStatusLabel(kind: WatchVisualKind): string {
  switch (kind) {
    case 'running':
      return 'Running'
    case 'waiting':
      return 'Waiting for input'
    case 'failed':
      return 'Failed'
    case 'resolved':
      return 'Completed'
    default:
      return 'Watching'
  }
}

export interface WatchStripProps {
  watches: readonly SessionWatchRecord[]
  sessions: readonly SessionRecord[]
  liveBySession?: SessionLiveMap
  disabled?: boolean
  onOpenSession?(sessionId: string): void
  onUnwatch(sessionId: string): void
  onUnwatchAll(): void
}

function WatchGlyph({ kind }: { kind: WatchVisualKind }) {
  if (kind === 'resolved') {
    return (
      <span {...stylex.props(styles.glyph)} aria-hidden="true">
        <Check size={11} weight="bold" {...stylex.props(styles.checkResolved)} />
      </span>
    )
  }
  return (
    <span {...stylex.props(styles.glyph)} aria-hidden="true">
      <span
        {...stylex.props(
          styles.dot,
          kind === 'running' && styles.dotRunning,
          kind === 'waiting' && styles.dotWaiting,
          kind === 'failed' && styles.dotFailed,
        )}
      />
    </span>
  )
}

export function WatchStrip({
  watches,
  sessions,
  liveBySession,
  disabled = false,
  onOpenSession,
  onUnwatch,
  onUnwatchAll,
}: WatchStripProps) {
  const instant = useInstantMotion()
  const [overflowOpen, setOverflowOpen] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const resolvedSeenAtRef = useRef<Map<string, number>>(new Map())
  const overflowRef = useRef<HTMLDivElement>(null)

  const sessionsById = useMemo(() => new Map(sessions.map((session) => [session.id, session])), [sessions])

  // Record first-seen timestamps for resolved watches so they linger briefly before disappearing.
  const nextExpiryDelayMs = useMemo(() => {
    const activeIds = new Set(watches.map((watch) => watch.id))
    for (const id of resolvedSeenAtRef.current.keys()) {
      if (!activeIds.has(id)) resolvedSeenAtRef.current.delete(id)
    }
    let soonestRemaining = Infinity
    for (const watch of watches) {
      if (watch.state !== 'resolved') {
        resolvedSeenAtRef.current.delete(watch.id)
        continue
      }
      const parsed = Date.parse(watch.updatedAt)
      let baseline = resolvedSeenAtRef.current.get(watch.id)
      if (baseline === undefined) {
        baseline = Number.isFinite(parsed) ? parsed : now
        resolvedSeenAtRef.current.set(watch.id, baseline)
      }
      const remaining = baseline + RESOLVED_HOLD_MS - now
      if (remaining > 0 && remaining < soonestRemaining) {
        soonestRemaining = remaining
      }
    }
    return Number.isFinite(soonestRemaining) ? soonestRemaining : null
  }, [watches, now])

  useEffect(() => {
    if (nextExpiryDelayMs === null) return
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(16, nextExpiryDelayMs + 20))
    return () => window.clearTimeout(timer)
  }, [nextExpiryDelayMs])

  const visibleWatches = useMemo(() => {
    return watches.filter((watch) => {
      if (watch.state !== 'resolved') return true
      const baseline = resolvedSeenAtRef.current.get(watch.id)
      const parsed = Date.parse(watch.updatedAt)
      const stamp = baseline ?? (Number.isFinite(parsed) ? parsed : now)
      return now - stamp < RESOLVED_HOLD_MS
    })
  }, [watches, now])

  const inlineWatches = visibleWatches.slice(0, MAX_INLINE_PILLS)
  const overflowWatches = visibleWatches.slice(MAX_INLINE_PILLS)
  const hasRunning = visibleWatches.some((watch) =>
    resolveWatchVisualKind(watch, sessionsById.get(watch.targetSessionId), liveBySession) === 'running',
  )
  const activeWatchCount = visibleWatches.filter((watch) => watch.state !== 'resolved').length

  useEffect(() => {
    if (overflowWatches.length === 0 && overflowOpen) setOverflowOpen(false)
  }, [overflowWatches.length, overflowOpen])

  useEffect(() => {
    if (!overflowOpen) return
    const handlePointerDown = (event: PointerEvent) => {
      if (overflowRef.current && event.target instanceof Node && !overflowRef.current.contains(event.target)) {
        setOverflowOpen(false)
      }
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOverflowOpen(false)
      }
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [overflowOpen])

  const stripStylex = stylex.props(styles.strip)
  const collapseProps = collapseMotionProps(instant)

  return (
    <AnimatePresence initial={false}>
      {visibleWatches.length > 0 ? (
        <motion.div
          key="watch-strip"
          role="region"
          aria-label="Watched sessions"
          {...collapseProps}
          className={['watch-strip', stripStylex.className].filter(Boolean).join(' ')}
          style={{ ...collapseProps.style, ...stripStylex.style }}
        >
          <div {...stylex.props(styles.inner)}>
            <span {...stylex.props(styles.label)}>
              <Bell size={12} aria-hidden="true" {...stylex.props(hasRunning && styles.bellRunning, hasRunning && !instant && styles.bellGlow)} />
              <span>Watching</span>
            </span>
            {inlineWatches.map((watch) => {
              const kind = resolveWatchVisualKind(watch, sessionsById.get(watch.targetSessionId), liveBySession)
              const label = watchStatusLabel(kind)
              return (
                <div
                  key={watch.id}
                  data-watch-id={watch.id}
                  data-watch-kind={kind}
                  {...stylex.props(
                    styles.pill,
                    kind === 'waiting' && styles.pillWaiting,
                    kind === 'failed' && styles.pillFailed,
                    kind === 'resolved' && styles.pillResolved,
                  )}
                >
                  <WatchGlyph kind={kind} />
                  <ApexButton
                    variant="quiet"
                    compact
                    xstyle={styles.pillOpen}
                    title={`${watch.targetTitle} (${label})`}
                    aria-label={`Open ${watch.targetTitle} (${label})`}
                    onClick={() => onOpenSession?.(watch.targetSessionId)}
                  >
                    <span {...stylex.props(styles.pillTitle)}>{watch.targetTitle}</span>
                  </ApexButton>
                  <IconButton
                    size="small"
                    xstyle={styles.pillClose}
                    label={`Unwatch ${watch.targetTitle}`}
                    disabled={disabled}
                    onClick={() => onUnwatch(watch.targetSessionId)}
                  >
                    <X size={11} />
                  </IconButton>
                </div>
              )
            })}
            {overflowWatches.length > 0 ? (
              <div ref={overflowRef} {...stylex.props(styles.overflowWrap)}>
                <ApexButton
                  variant="quiet"
                  compact
                  xstyle={styles.overflowTrigger}
                  aria-expanded={overflowOpen}
                  aria-haspopup="dialog"
                  onClick={() => setOverflowOpen((open) => !open)}
                >
                  +{overflowWatches.length} watching
                </ApexButton>
                <AnimatePresence initial={false}>
                  {overflowOpen ? (
                    <motion.div
                      key="watch-overflow"
                      role="dialog"
                      aria-label="More watched sessions"
                      initial={instant ? false : { opacity: 0, scale: 0.96, y: -2 }}
                      animate={{ opacity: 1, scale: 1, y: 0 }}
                      exit={instant ? undefined : { opacity: 0, scale: 0.96, y: -2, transition: { duration: 0.1, ease: [0.2, 0, 0, 1] } }}
                      transition={instant ? { duration: 0 } : { duration: 0.14, ease: [0.23, 1, 0.32, 1] }}
                      {...stylex.props(styles.popover)}
                    >
                      {overflowWatches.map((watch) => {
                        const kind = resolveWatchVisualKind(watch, sessionsById.get(watch.targetSessionId), liveBySession)
                        const label = watchStatusLabel(kind)
                        return (
                          <div key={watch.id} {...stylex.props(styles.popoverRow)}>
                            <WatchGlyph kind={kind} />
                            <ApexButton
                              variant="quiet"
                              compact
                              xstyle={styles.popoverOpen}
                              title={`${watch.targetTitle} (${label})`}
                              aria-label={`Open ${watch.targetTitle} (${label})`}
                              onClick={() => {
                                setOverflowOpen(false)
                                onOpenSession?.(watch.targetSessionId)
                              }}
                            >
                              <span {...stylex.props(styles.popoverTitle)}>{watch.targetTitle}</span>
                            </ApexButton>
                            <IconButton
                              size="small"
                              xstyle={styles.pillClose}
                              label={`Unwatch ${watch.targetTitle}`}
                              disabled={disabled}
                              onClick={() => onUnwatch(watch.targetSessionId)}
                            >
                              <X size={11} />
                            </IconButton>
                          </div>
                        )
                      })}
                    </motion.div>
                  ) : null}
                </AnimatePresence>
              </div>
            ) : null}
            {activeWatchCount >= 2 ? (
              <ApexButton
                variant="quiet"
                compact
                xstyle={styles.unwatchAll}
                disabled={disabled}
                onClick={onUnwatchAll}
              >
                Unwatch all
              </ApexButton>
            ) : null}
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}

import { Badge } from '@astryxdesign/core/Badge'
import * as stylex from '@stylexjs/stylex'
import { styles as sidebarStyles } from 'apex-ui/styles/sidebar.stylex'
import type { ProjectRecord, SessionRecord, SpecialistRosterEntry, WorkspaceView } from '@/types/api'
import type { SpecialistRosters } from '@/hooks/useSpecialistRosters'
import { isSessionRunning, isSessionWaiting } from '@/app/session-attention'
import type { SessionLiveMap } from '@/app/session-live'
import type { SessionLive } from '@/app/sessionLiveMachine'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import { useId, useState } from 'react'
import { activityLabel } from '@/lib/session-discovery'
import { arrivalMotionProps, MorphInline, PickerCaret, popMotionProps, Reveal, useInstantMotion } from './ContentMotion'
import { CaretDown, Clock } from './icons'
import { SidebarPresenceRow, sidebarRowMotion, SidebarSelectionMark } from './SidebarMotion'
import { StatusMark } from './activity/StatusMark'

const dotStyles = stylex.create({
  attentionGroup: { display: 'flow-root' },
  toggle: {
    display: 'flex', alignItems: 'center', gap: 7, width: '100%', height: '100%',
    color: { default: 'var(--text-tertiary)', ':hover': 'var(--text)' },
    backgroundColor: 'transparent', borderWidth: 0, padding: 0,
    font: 'inherit', letterSpacing: 'inherit', textTransform: 'inherit', cursor: 'pointer',
  },
  count: { fontVariantNumeric: 'tabular-nums' },
  caret: { marginInlineStart: 'auto', display: 'inline-flex' },
  glyph: { display: 'inline-grid', placeItems: 'center' },
  text: { display: 'flex', flexDirection: 'column', minWidth: 0, flexGrow: 1, gap: 2 },
  detail: { display: 'flex', gap: 5, alignItems: 'center', minWidth: 0, lineHeight: 1.35, fontSize: 'var(--fs-micro)', color: 'var(--text-tertiary)' },
  phase: { flexShrink: 0, maxWidth: '58%', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
  workingDot: {
    width: '6px',
    height: '6px',
    borderRadius: '50%',
    backgroundColor: 'var(--apex)',
  },
  waitingClock: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    color: 'var(--warning)',
  },
})

export function WorkingDot() {
  return <span {...stylex.props(dotStyles.workingDot)} aria-hidden="true" />
}

/** Distinct amber clock icon for sessions paused waiting on user input. */
export function WaitingClockBadge() {
  return (
    <span
      className={`session-row__waiting ${stylex.props(dotStyles.waitingClock).className ?? ''}`}
      title="Waiting for your answer"
      aria-hidden="true"
    >
      <Clock size={13} weight="bold" aria-hidden="true" />
    </span>
  )
}

/**
 * Trailing status for a session row: a blue dot while running, an amber clock badge while waiting
 * on a question/approval, a crossed crest for a failure that still needs review, and an amber dot for
 * unread completed sessions. The wrapper always takes its slot so titles never shift.
 */
export function SessionStatusGlyph({ session, attention, live, specialists }: { session: SessionRecord; attention: boolean; live?: SessionLive; specialists?: readonly Pick<SpecialistRosterEntry, 'status'>[] }) {
  const waiting = isSessionWaiting(session) || Boolean(live?.pendingQuestion)
  const instant = useInstantMotion()
  const running = isSessionRunning(session, live, specialists)
  const state = running ? 'running' : waiting ? 'waiting' : attention ? session.status : 'idle'
  const mark = waiting ? <WaitingClockBadge />
      : session.status === 'failed' && attention ? <StatusMark state="failed" size={14} />
        : attention ? <span className={`session-row__dot ${stylex.props(sidebarStyles.sessionRowDot).className ?? ""}`} />
          : null
  return (
    <span className={`session-row__trail ${stylex.props(sidebarStyles.sessionRowTrail).className ?? ''}`} aria-hidden="true">
      <AnimatePresence initial={false} mode="popLayout">
        {running ? (
          <motion.span key="running" aria-hidden="true" {...stylex.props(dotStyles.workingDot)} {...popMotionProps(instant)} />
        ) : mark && <motion.span key={state} {...stylex.props(dotStyles.glyph)} {...popMotionProps(instant)}>{mark}</motion.span>}
      </AnimatePresence>
    </span>
  )
}

export function SessionDraftBadge({ visible, instant }: { visible: boolean; instant: boolean }) {
  return <AnimatePresence initial={false}>
    {visible && <motion.span key="draft" {...arrivalMotionProps(instant, true)} exit={instant ? undefined : { opacity: 0, transition: { duration: 0.1 } }}>
      <Badge label="Draft" />{' '}
    </motion.span>}
  </AnimatePresence>
}

interface SidebarAttentionGroupsProps {
  draftScopes?: ReadonlySet<string>
  attention: SessionRecord[]
  running: SessionRecord[]
  liveBySession?: SessionLiveMap
  specialistRosters?: SpecialistRosters
  projects: ProjectRecord[]
  activeSessionId?: string
  activeView: WorkspaceView
  onOpenSession(session: SessionRecord, projectId?: string): void
  onPeekSession?(session: SessionRecord): void
}

/** Cross-project groups shown above the project tree. Empty groups render nothing. */
export function SidebarAttentionGroups({ attention, running, ...shared }: SidebarAttentionGroupsProps) {
  const skipMotion = useInstantMotion()
  return (
    <AnimatePresence initial={false}>
      {attention.length ? <AttentionGroup key="needs-you" label="Needs you" sessions={attention} attention skipMotion={skipMotion} {...shared} /> : null}
      {running.length ? <AttentionGroup key="running" label="Running" sessions={running} attention={false} skipMotion={skipMotion} {...shared} /> : null}
    </AnimatePresence>
  )
}

/** Keep exiting rows inert until their fade and height collapse complete. */
function AttentionPresenceRow({ skipMotion, index, scope, instant, session, hasDraft, projectId, projectName, selected, attention, live, specialists, onOpenSession, onPeekSession }: {
  skipMotion: boolean
  index: number
  scope: string
  instant: boolean
  session: SessionRecord
  hasDraft: boolean
  projectId?: string
  projectName?: string
  selected: boolean
  attention: boolean
  live?: SessionLive
  specialists?: readonly Pick<SpecialistRosterEntry, 'status'>[]
  onOpenSession(session: SessionRecord, projectId?: string): void
  onPeekSession?(session: SessionRecord): void
}) {
  const isPresent = useIsPresent()
  const phase = activityLabel(session, live, specialists)
  return (
    <SidebarPresenceRow skipMotion={skipMotion} index={index}>
      <button
        type="button"
        data-sidebar-item=""
        title={session.title}
        aria-current={selected ? 'page' : undefined}
        className={[`sidebar-attention__row ${selected ? 'is-selected' : ''}`, stylex.props(sidebarStyles.sidebarAttentionRow, (selected) && sidebarStyles.sidebarAttentionRowIsSelected).className].filter(Boolean).join(' ')}
        onClick={(event) => {
          if (!isPresent) return
          if (event.altKey && onPeekSession) onPeekSession(session)
          else onOpenSession(session, projectId)
        }}
        onAuxClick={(event) => {
          if (!isPresent || event.button !== 1 || !onPeekSession) return
          event.preventDefault()
          onPeekSession(session)
        }}
      >
        {selected ? <SidebarSelectionMark scope={scope} instant={instant} /> : null}
        <span {...stylex.props(dotStyles.text)}>
          <span className={`sidebar-attention__title ${stylex.props(sidebarStyles.sidebarAttentionTitle).className ?? ""}`}><SessionDraftBadge visible={hasDraft} instant={skipMotion} />{session.title}</span>
          <span {...stylex.props(dotStyles.detail)}>
            <span className={`sidebar-attention__project ${stylex.props(sidebarStyles.sidebarAttentionProject).className ?? ""}`} title={projectName}>{projectName}</span>
            <span aria-hidden="true">·</span>
            <span {...stylex.props(dotStyles.phase)}><MorphInline morphKey={phase} instant={skipMotion}>{phase}</MorphInline></span>
          </span>
        </span>
        <SessionStatusGlyph session={session} attention={attention} live={live} specialists={specialists} />
      </button>
    </SidebarPresenceRow>
  )
}

type AttentionGroupProps = Omit<SidebarAttentionGroupsProps, 'attention' | 'running'> & {
  label: string
  sessions: SessionRecord[]
  attention: boolean
  skipMotion: boolean
}

function AttentionGroup({ label, draftScopes, sessions, attention, skipMotion, liveBySession, specialistRosters, projects, activeSessionId, activeView, onOpenSession, onPeekSession }: AttentionGroupProps) {
  const scope = useId()
  const [collapsed, setCollapsed] = useState(false)
  const isPresent = useIsPresent()
  return (
    <motion.section
      className={`sidebar-attention ${stylex.props(dotStyles.attentionGroup).className ?? ''}`}
      aria-label={label}
      inert={!isPresent}
      {...sidebarRowMotion(skipMotion)}
    >
      <h2 className={`sidebar__label ${stylex.props(sidebarStyles.sidebarLabel).className ?? ""}`}>
        <button type="button" {...stylex.props(dotStyles.toggle)} aria-expanded={!collapsed} aria-controls={collapsed ? undefined : scope} onClick={() => setCollapsed((value) => !value)}>
          {label} <span {...stylex.props(dotStyles.count)}>{sessions.length}</span>
          <span {...stylex.props(dotStyles.caret)}><PickerCaret open={!collapsed} instant={skipMotion} disclosure><CaretDown size={12} /></PickerCaret></span>
        </button>
      </h2>
      <Reveal instant={skipMotion}>
        {!collapsed && (
          <div id={scope}>
            <AnimatePresence initial={false}>
              {sessions.map((session, index) => {
                const project = projects.find((candidate) => candidate.path === session.projectPath || candidate.folders.includes(session.projectPath))
                const selected = activeSessionId === session.id && activeView === 'session'
                return (
                  <AttentionPresenceRow
                    key={session.id}
                    index={index}
                    scope={scope}
                    instant={skipMotion}
                    skipMotion={skipMotion}
                    session={session}
                    hasDraft={!!project && !!draftScopes?.has(`${project.id}:${session.id}`)}
                    projectId={project?.id}
                    projectName={project?.name ?? session.projectPath.split(/[\\/]/).pop()}
                    selected={selected}
                    attention={attention}
                    live={liveBySession?.[session.filePath]}
                    specialists={specialistRosters?.[session.filePath]}
                    onOpenSession={onOpenSession}
                    onPeekSession={onPeekSession}
                  />
                )
              })}
            </AnimatePresence>
          </div>
        )}
      </Reveal>
    </motion.section>
  )
}

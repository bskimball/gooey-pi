import * as stylex from '@stylexjs/stylex'
import { shimmer } from 'apex-ui/styles/motion.stylex'
import { styles as sidebarStyles } from 'apex-ui/styles/sidebar.stylex'
import { AnimatePresence, motion } from 'motion/react'
import { memo } from 'react'
import type { SessionRecord, SpecialistRosterEntry } from '@/types/api'
import { isLiveSpecialist, shortModelName, specialistStatusLabel } from '@/lib/specialist-status'
import { useFailureDismissals } from '@/hooks/useDismissedFailures'
import { useInstantMotion } from './ContentMotion'
import { NativeEngineLogo, nativeEngineForSpecialist } from './NativeEngineAvatar'

export const SIDEBAR_SUBAGENT_LIMIT = 4

/** Keep unresolved failures beside live workers even after their parent goes idle. */
export function sidebarSubagentRows(
  specialists: readonly SpecialistRosterEntry[],
  selected: boolean,
  limit = SIDEBAR_SUBAGENT_LIMIT,
  dismissed?: ReadonlySet<string>,
): { shown: SpecialistRosterEntry[]; hidden: SpecialistRosterEntry[] } {
  const live = specialists.filter((entry) => isLiveSpecialist(entry.status))
  const failures = specialists.filter((entry) => entry.status === 'error' && !entry.retriedBy && !dismissed?.has(entry.id))
  const finished = selected ? specialists.filter((entry) => !isLiveSpecialist(entry.status) && entry.status !== 'error').reverse() : []
  const ordered = [...live, ...failures, ...finished]
  return { shown: ordered.slice(0, limit), hidden: ordered.slice(limit) }
}

interface SidebarSubagentsProps {
  session: SessionRecord
  specialists: readonly SpecialistRosterEntry[]
  /** The session is the one open in the conversation pane. */
  selected: boolean
  dismissedIds?: ReadonlySet<string>
  /** Whether the user collapsed this session's sub-agent list. */
  collapsed?: boolean
  /** The sub-agent currently shown in the Agents panel, when this session is selected. */
  openSpecialistId?: string | null
  onOpen(session: SessionRecord, specialistId: string): void
}

export const SidebarSubagents = memo(function SidebarSubagents({ session, specialists, selected, dismissedIds, collapsed = false, openSpecialistId, onOpen }: SidebarSubagentsProps) {
  const skipMotion = useInstantMotion()
  const dismissed = useFailureDismissals()?.get(session.filePath)
  const { shown, hidden } = sidebarSubagentRows(specialists, selected, SIDEBAR_SUBAGENT_LIMIT, dismissedIds ?? dismissed)
  const firstHidden = hidden[0]
  const visible = !collapsed && shown.length > 0
  return (
    <AnimatePresence initial={false}>
      {visible ? (
        <motion.ul
          key="subagent-list"
          className={`session-subagents ${stylex.props(sidebarStyles.subagentList).className ?? ''}`}
          aria-label={`Sub-agents of ${session.title}`}
          initial={skipMotion ? false : { height: 0, opacity: 0, overflow: 'hidden' }}
          animate={skipMotion ? undefined : { height: 'auto', opacity: 1, overflow: 'hidden', transitionEnd: { overflow: 'visible' } }}
          exit={skipMotion ? undefined : { height: 0, opacity: 0, overflow: 'hidden', transition: { duration: 0.13, ease: [0.2, 0, 0, 1] } }}
          transition={skipMotion ? { duration: 0 } : { duration: 0.17, ease: [0.23, 1, 0.32, 1] }}
        >
          <AnimatePresence initial={false}>
            {shown.map((specialist, index) => {
              const status = specialistStatusLabel[specialist.status]
              const model = shortModelName(specialist.model)
              const nativeEngine = nativeEngineForSpecialist(specialist)
              const running = specialist.status === 'running'
              const animateRunning = running && !skipMotion
              const isOpen = selected && openSpecialistId === specialist.id
              const mission = specialist.mission || 'No task recorded'
              return (
                <motion.li
                  key={specialist.id}
                  initial={skipMotion ? false : { height: 0, opacity: 0, overflow: 'hidden' }}
                  animate={skipMotion ? undefined : { height: 'auto', opacity: 1, overflow: 'hidden', transitionEnd: { overflow: 'visible' } }}
                  exit={skipMotion ? undefined : { height: 0, opacity: 0, overflow: 'hidden', transition: { duration: 0.12, ease: [0.2, 0, 0, 1] } }}
                  transition={skipMotion ? { duration: 0 } : { duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
                >
                  <button
                    type="button"
                    className={`session-subagent is-${specialist.status}${isOpen ? ' is-open' : ''} ${stylex.props(sidebarStyles.subagentRow, isOpen && sidebarStyles.subagentRowSelected).className ?? ''}`}
                    aria-label={`${specialist.agent} ${specialist.taskId ?? specialist.id}: ${status}. ${mission}`}
                    aria-current={isOpen ? 'true' : undefined}
                    title={`${specialist.agent}${model ? ` · ${model}` : ''} · ${status}\n${mission}`}
                    onClick={() => onOpen(session, specialist.id)}
                  >
                    <span
                      data-tone="neutral"
                      data-status={specialist.status}
                      {...stylex.props(
                        sidebarStyles.subagentMark,
                        running && sidebarStyles.subagentMarkRunning,
                        animateRunning && sidebarStyles.subagentMarkGlow,
                        specialist.status === 'waiting' && sidebarStyles.subagentMarkWaiting,
                        specialist.status === 'done' && sidebarStyles.subagentMarkDone,
                        specialist.status === 'error' && sidebarStyles.subagentMarkError,
                        (specialist.status === 'stopped' || specialist.status === 'closed') && sidebarStyles.subagentMarkInactive,
                      )}
                      aria-hidden="true"
                    >
                      {nativeEngine ? <NativeEngineLogo engine={nativeEngine} size={11} /> : specialist.agent.trim().charAt(0).toUpperCase() || 'A'}
                    </span>
                    <span className={`session-subagent__agent ${stylex.props(
                      sidebarStyles.subagentAgent,
                      isOpen && sidebarStyles.subagentAgentSelected,
                      animateRunning && shimmer.text,
                      animateRunning && shimmer.agentName,
                      animateRunning && index % 2 === 1 && shimmer.staggered,
                    ).className ?? ''}`}>{specialist.agent}</span>
                    <span className={`session-subagent__mission ${stylex.props(sidebarStyles.subagentMission).className ?? ''}`}>{specialist.mission}</span>
                    {model ? <span className={`session-subagent__model ${stylex.props(sidebarStyles.subagentModel).className ?? ''}`}>{model}</span> : null}
                  </button>
                </motion.li>
              )
            })}
            {firstHidden ? (
              <motion.li
                key="subagent-more"
                initial={skipMotion ? false : { height: 0, opacity: 0, overflow: 'hidden' }}
                animate={skipMotion ? undefined : { height: 'auto', opacity: 1, overflow: 'hidden' }}
                exit={skipMotion ? undefined : { height: 0, opacity: 0, overflow: 'hidden', transition: { duration: 0.12, ease: [0.2, 0, 0, 1] } }}
                transition={skipMotion ? { duration: 0 } : { duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
              >
                <button
                  type="button"
                  className={`session-subagent session-subagent--more ${stylex.props(sidebarStyles.subagentRow, sidebarStyles.subagentMore).className ?? ''}`}
                  onClick={() => onOpen(session, firstHidden.id)}
                >
                  {hidden.length} more {hidden.length === 1 ? 'agent' : 'agents'}
                </button>
              </motion.li>
            ) : null}
          </AnimatePresence>
        </motion.ul>
      ) : null}
    </AnimatePresence>
  )
})

import type { DropdownMenuOption } from '@astryxdesign/core/DropdownMenu'
import { TransientMenu } from '../TransientMenu'
import * as stylex from '@stylexjs/stylex'
import { styles as agentsStyles } from 'apex-ui/styles/agents.stylex'
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import { styles as inspectorStyles } from 'apex-ui/styles/inspector.stylex'
import { shimmer } from 'apex-ui/styles/motion.stylex'
import { AnimatePresence, LayoutGroup, motion, useIsPresent, usePresenceData, type HTMLMotionProps } from 'motion/react'
import { type CSSProperties, memo, useEffect, useId, useMemo, useState } from 'react'
import { extractPiSpecialistSessions, type PiSpecialistSession } from '@/lib/specialist-records'
import { isLiveSpecialist, reconcileSpecialists, shortModelName, specialistStatusLabel } from '@/lib/specialist-status'
import type { ApexModelDescriptor, SpecialistRosterEntry, TranscriptMessage } from '@/types/api'
import { scrollTabStrip, useHorizontalTabStrip } from '../useHorizontalTabStrip'
import { Collapse, fadeMotionProps, prefersInstantMotion, useInstantMotion } from '../ContentMotion'
import { ArrowCounterClockwise, ArrowSquareOut, ArrowUpRight, Columns, Rows } from '../icons'
import { SpecialistEngineMark } from './SpecialistEngineMark'
import { SpecialistSessionView } from './SpecialistSessionView'

export { extractPiSpecialistSessions, type PiSpecialistSession } from '@/lib/specialist-records'

const TAB_SLIDE = { duration: 0.2, ease: [0.23, 1, 0.32, 1] } as const

const SPECIALIST_STATUS_RANK: Record<PiSpecialistSession['status'], number> = {
  waiting: 0,
  running: 1,
  error: 2,
  done: 3,
  stopped: 4,
  closed: 5,
}

const pillStyles = stylex.create({
  stripSlot: { flexShrink: 0 },
  stage: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minHeight: 0, minWidth: 0, gridTemplateRows: 'minmax(0, 1fr)', flexGrow: 1, flexBasis: 0 },
  pane: { gridArea: '1 / 1', display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0 },
  brokenOutPill: {
    borderStyle: 'dashed',
    borderTopColor: 'color-mix(in srgb, var(--apex) 48%, var(--border))',
    borderRightColor: 'color-mix(in srgb, var(--apex) 48%, var(--border))',
    borderBottomColor: 'color-mix(in srgb, var(--apex) 48%, var(--border))',
    borderLeftColor: 'color-mix(in srgb, var(--apex) 48%, var(--border))',
  },
  brokenOutMark: {
    color: 'var(--apex)',
    flexShrink: 0,
  },
  contextAnchor: {
    position: 'fixed',
    width: 1,
    height: 1,
    pointerEvents: 'none',
  },
})

/** Agents panel tab order: waiting -> running (start order), then error -> done -> stopped -> closed (most recent first within each status). */
export function orderSpecialistTabs<T extends { status: PiSpecialistSession['status'] }>(specialists: readonly T[]): T[] {
  return specialists
    .map((spec, index) => ({ spec, index }))
    .sort((a, b) => {
      const rankDiff = SPECIALIST_STATUS_RANK[a.spec.status] - SPECIALIST_STATUS_RANK[b.spec.status]
      if (rankDiff !== 0) return rankDiff
      return isLiveSpecialist(a.spec.status) ? a.index - b.index : b.index - a.index
    })
    .map(({ spec }) => spec)
}

export type SpecialistBreakOutMode = 'auto' | 'tab' | 'split-right' | 'split-down' | 'detach'

interface SpecialistsPanelProps {
  models?: readonly ApexModelDescriptor[]
  messages: TranscriptMessage[]
  trackedSpecialists?: readonly SpecialistRosterEntry[]
  selectedId: string | null
  onSelect(id: string): void
  homeDir?: string
  sessionKey?: string
  cwd?: string
  brokenOutIds?: ReadonlySet<string>
  onBreakOutSpecialist?(id: string, mode?: SpecialistBreakOutMode): void
  onFocusBrokenOutSpecialist?(id: string): void
  onRedockSpecialistToHub?(id: string): void
}

function SpecialistPill(props: HTMLMotionProps<'button'>) {
  const present = useIsPresent()
  return <motion.button {...props} aria-selected={present && props['aria-selected']} tabIndex={present ? props.tabIndex : -1}
    aria-hidden={!present || undefined} inert={!present} />
}

function AgentPane({ children, instant }: { children: React.ReactNode; instant: boolean }) {
  const present = useIsPresent()
  const skipExit = usePresenceData() === true
  if (!present && skipExit) return null
  return <motion.div {...stylex.props(pillStyles.pane)} {...fadeMotionProps(instant)} inert={!present} aria-hidden={!present || undefined}>
    {children}
  </motion.div>
}

export const SpecialistsPanel = memo(function SpecialistsPanel({
  messages,
  trackedSpecialists,
  models,
  selectedId,
  onSelect,
  homeDir,
  sessionKey,
  cwd,
  brokenOutIds,
  onBreakOutSpecialist,
  onFocusBrokenOutSpecialist,
  onRedockSpecialistToHub,
}: SpecialistsPanelProps) {
  const shouldReduceMotion = useInstantMotion()
  const tabLayoutId = useId()
  const [instantSelection, setInstantSelection] = useState<boolean | null>(null)
  const [contextMenu, setContextMenu] = useState<{ id: string; x: number; y: number; openedAt: number } | null>(null)
  const instantTabs = shouldReduceMotion || instantSelection === true
  const tabTransition = { layout: instantTabs ? { duration: 0 } : TAB_SLIDE, opacity: { duration: instantTabs ? 0 : 0.14 } }
  const parsedSpecialists = useMemo(() => extractPiSpecialistSessions(messages), [messages])
  const specialists = useMemo(() => reconcileSpecialists(parsedSpecialists, trackedSpecialists, (entry) => ({ ...entry, prompt: entry.mission, messages: [] })), [parsedSpecialists, trackedSpecialists])
  const tabs = useMemo(() => orderSpecialistTabs(specialists), [specialists])
  const liveTabCount = tabs.filter((spec) => isLiveSpecialist(spec.status)).length
  const active = useMemo(
    () => {
      const byHandle = selectedId ? specialists.filter((spec) => spec.taskId === selectedId) : []
      return specialists.find((spec) => spec.id === selectedId) ?? (byHandle.length === 1 ? byHandle[0] : undefined)
        ?? specialists.find((spec) => isLiveSpecialist(spec.status)) ?? specialists.at(-1)
    },
    [specialists, selectedId],
  )

  const tabstripRef = useHorizontalTabStrip(active?.id, JSON.stringify(tabs.map(tab => tab.id)))

  useEffect(() => {
    if (contextMenu && !specialists.some((spec) => spec.id === contextMenu.id)) {
      setContextMenu(null)
    }
  }, [contextMenu, specialists])

  const activeBrokenOut = Boolean(active && brokenOutIds?.has(active.id))
  const contextSpec = contextMenu ? specialists.find((spec) => spec.id === contextMenu.id) : undefined
  const contextMenuItems: DropdownMenuOption[] = []
  if (contextSpec) {
    const contextBrokenOut = Boolean(brokenOutIds?.has(contextSpec.id))
    if (contextBrokenOut) {
      if (onFocusBrokenOutSpecialist) {
        contextMenuItems.push({
          id: 'focus-tab',
          label: 'Focus Tab',
          icon: <ArrowUpRight size={14} aria-hidden="true" />,
          onClick: () => {
            setContextMenu(null)
            onFocusBrokenOutSpecialist(contextSpec.id)
          },
        })
      }
      if (onRedockSpecialistToHub) {
        contextMenuItems.push({
          id: 'return-hub',
          label: 'Return to Agents',
          icon: <ArrowCounterClockwise size={14} aria-hidden="true" />,
          onClick: () => {
            setContextMenu(null)
            onRedockSpecialistToHub(contextSpec.id)
          },
        })
      }
    } else if (onBreakOutSpecialist) {
      contextMenuItems.push(
        {
          id: 'break-out',
          label: 'Break Out to Tab',
          icon: <ArrowSquareOut size={14} aria-hidden="true" />,
          onClick: () => {
            setContextMenu(null)
            onBreakOutSpecialist(contextSpec.id, 'auto')
          },
        },
        {
          id: 'split-right',
          label: 'Open in Split Right',
          icon: <Columns size={14} aria-hidden="true" />,
          onClick: () => {
            setContextMenu(null)
            onBreakOutSpecialist(contextSpec.id, 'split-right')
          },
        },
        {
          id: 'split-down',
          label: 'Open in Split Down',
          icon: <Rows size={14} aria-hidden="true" />,
          onClick: () => {
            setContextMenu(null)
            onBreakOutSpecialist(contextSpec.id, 'split-down')
          },
        },
        {
          id: 'open-window',
          label: 'Open in New Window',
          icon: <ArrowSquareOut size={14} aria-hidden="true" />,
          onClick: () => {
            setContextMenu(null)
            onBreakOutSpecialist(contextSpec.id, 'detach')
          },
        },
      )
    }
  }

  return (
    <div className={`specialists-panel ${stylex.props(agentsStyles.specialistsPanel).className ?? ''}`}>
      <AnimatePresence initial={false}>
        {active && <Collapse instant={shouldReduceMotion} {...stylex.props(pillStyles.stripSlot)}>
          <motion.div
            layoutScroll
            ref={tabstripRef}
            className={`specialist-tabstrip scroll-area ${stylex.props(baseStyles.scrollArea, agentsStyles.specialistTabstrip).className ?? ''}`}
            role="tablist"
            aria-label="Session specialists"
            data-instant={instantTabs ? 'true' : undefined}
            onFocusCapture={(event) => {
              if (event.target instanceof Element && event.target.matches(':focus-visible')) {
                event.currentTarget.setAttribute('data-instant', 'true')
                setInstantSelection(true)
              }
            }}
            onPointerOverCapture={(event) => {
              if (prefersInstantMotion()) return
              event.currentTarget.removeAttribute('data-instant')
              setInstantSelection(false)
            }}
            onPointerDownCapture={event => {
              if (!prefersInstantMotion()) event.currentTarget.removeAttribute('data-instant')
              setInstantSelection(false)
            }}
            style={{ '--tab-z-front': tabs.length + 4 } as CSSProperties}
            onWheel={scrollTabStrip}
          >
            <LayoutGroup id={tabLayoutId}>
              <AnimatePresence initial={false} mode="popLayout">
                {tabs.flatMap((spec, index) => {
                  const isSelected = spec.id === active.id
                  const isBrokenOut = Boolean(brokenOutIds?.has(spec.id))
                  const status = specialistStatusLabel[spec.status]
                  const animateRunning = spec.status === 'running' && !shouldReduceMotion
                  const model = shortModelName(spec.model)
                  const nodes = []
                  if (index === liveTabCount && liveTabCount > 0) {
                    nodes.push(
                      <motion.span
                        key="specialist-tabstrip-divider"
                        layout="position"
                        initial={instantTabs ? false : { opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={tabTransition}
                        className={`specialist-tabstrip__divider ${stylex.props(agentsStyles.specialistTabDivider).className ?? ''}`}
                        aria-hidden="true"
                      />,
                    )
                  }

                  const hasContextActions = isBrokenOut
                    ? Boolean(onFocusBrokenOutSpecialist || onRedockSpecialistToHub)
                    : Boolean(onBreakOutSpecialist)

                  nodes.push(
                    <SpecialistPill
                      key={spec.id}
                      layout="position"
                      initial={instantTabs ? false : { opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0, pointerEvents: 'none', transition: { duration: instantTabs ? 0 : 0.11 } }}
                      transition={tabTransition}
                      type="button"
                      role="tab"
                      data-specialist-pill={spec.id}
                      data-broken-out={isBrokenOut ? 'true' : undefined}
                      aria-selected={isSelected}
                      aria-label={`${spec.agent} ${spec.taskId ?? spec.id}${model ? ` (${model})` : ''}: ${status}${isBrokenOut ? ' (open in its own tab)' : ''}. ${spec.mission || 'No task recorded'}`}
                      title={`${spec.mission} · ${model ? `${model} · ` : ''}${status}${isBrokenOut ? ' · Open in its own tab (double-click to focus)' : onBreakOutSpecialist ? ' · Double-click to break out into tab' : ''}`}
                      tabIndex={isSelected ? 0 : -1}
                      style={{ '--tab-z': isSelected ? tabs.length + 2 : tabs.length - index } as CSSProperties}
                      onKeyDown={(event) => {
                        const destinations: Record<string, number> = { ArrowRight: (index + 1) % tabs.length, ArrowDown: (index + 1) % tabs.length, ArrowLeft: (index - 1 + tabs.length) % tabs.length, ArrowUp: (index - 1 + tabs.length) % tabs.length, Home: 0, End: tabs.length - 1 }
                        const next = destinations[event.key]
                        if (next === undefined) return
                        event.preventDefault()
                        tabstripRef.current?.setAttribute('data-instant', 'true')
                        setInstantSelection(true)
                        onSelect(tabs[next].id)
                        const pills = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[data-specialist-pill]:not([inert])')
                        if (pills) Array.from(pills).find(button => button.dataset.specialistPill === tabs[next].id)?.focus({ preventScroll: true })
                      }}
                      className={[
                        `specialist-tabstrip__item ${isSelected ? 'is-active' : ''} is-${spec.status}`,
                        stylex.props(
                          agentsStyles.specialistTabstripItem,
                          isSelected && agentsStyles.specialistTabstripItemIsActive,
                          spec.status === 'running' && agentsStyles.specialistTabstripItemIsRunning,
                          spec.status === 'waiting' && agentsStyles.specialistTabstripItemIsWaiting,
                          spec.status === 'error' && agentsStyles.specialistTabstripItemIsError,
                          isBrokenOut && pillStyles.brokenOutPill,
                        ).className,
                      ].filter(Boolean).join(' ')}
                      onClick={(event) => {
                        setInstantSelection(event.detail === 0)
                        onSelect(spec.id)
                      }}
                      onDoubleClick={() => {
                        if (isBrokenOut) onFocusBrokenOutSpecialist?.(spec.id)
                        else onBreakOutSpecialist?.(spec.id, 'auto')
                      }}
                      onContextMenu={(event) => {
                        if (!hasContextActions) return
                        event.preventDefault()
                        event.currentTarget.focus({ preventScroll: true })
                        onSelect(spec.id)
                        setContextMenu({ id: spec.id, x: event.clientX, y: event.clientY, openedAt: event.timeStamp })
                      }}
                    >
                      <SpecialistEngineMark specialist={spec} glow={animateRunning} />
                      <strong {...stylex.props(
                        spec.status === 'running' && agentsStyles.running,
                        animateRunning && shimmer.text,
                        animateRunning && shimmer.agentName,
                        animateRunning && index % 2 === 1 && shimmer.staggered,
                      )}>{spec.agent}</strong>
                      {model ? <span>{model}</span> : spec.taskId ? <span>{spec.taskId}</span> : null}
                      {isBrokenOut ? <ArrowUpRight size={11} aria-hidden="true" {...stylex.props(pillStyles.brokenOutMark)} /> : null}
                    </SpecialistPill>,
                  )
                  return nodes
                })}
              </AnimatePresence>
            </LayoutGroup>
          </motion.div>
        </Collapse>}
      </AnimatePresence>

      <AnimatePresence initial={false}>
        {contextMenu && contextMenuItems.length > 0 ? (
          <TransientMenu key={contextMenu.openedAt}
            presentation="popover"
            placement="below"
            alignment="start"
            menuWidth={196}
            onOpenChange={(open) => {
              if (!open) setContextMenu(null)
            }}
            renderTrigger={(trigger) => (
              <span
                ref={trigger.ref}
                aria-hidden="true"
                {...stylex.props(pillStyles.contextAnchor)}
                style={{ left: contextMenu.x, top: contextMenu.y }}
              />
            )}
            items={contextMenuItems}
          />
        ) : null}
      </AnimatePresence>

      <div {...stylex.props(pillStyles.stage)}>
        <AnimatePresence initial={false} custom={instantTabs}>
          {active ? (
            <AgentPane key={sessionKey ?? 'session'} instant={instantTabs}>
              <SpecialistSessionView
                specialist={active}
                instantSwitch={instantTabs}
                models={models}
                onSelect={onSelect}
                homeDir={homeDir}
                sessionKey={sessionKey}
                cwd={cwd}
                presentation="hub"
                isBrokenOut={activeBrokenOut}
                onBreakOut={onBreakOutSpecialist ? (id) => onBreakOutSpecialist(id, 'auto') : undefined}
                onFocusBrokenOut={onFocusBrokenOutSpecialist}
                onRedockToHub={onRedockSpecialistToHub}
              />
            </AgentPane>
          ) : (
            <AgentPane key="empty-agents" instant={instantTabs}>
              <div className={`inspector-scroll scroll-area ${stylex.props(baseStyles.scrollArea, inspectorStyles.inspectorScroll).className ?? ''}`}>
                <div className={`specialists-empty ${stylex.props(agentsStyles.specialistsEmpty).className ?? ''}`}>
                  <p>No sub-agents have run in this session yet.</p>
                  <small>When an agent delegates work to sub-agents, each live session transcript appears here.</small>
                </div>
              </div>
            </AgentPane>
          )}
        </AnimatePresence>
      </div>
    </div>
  )
})

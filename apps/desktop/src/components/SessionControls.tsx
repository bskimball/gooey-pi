import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import * as stylex from '@stylexjs/stylex'
import { TextInput } from '@astryxdesign/core/TextInput'
import { AnimatePresence, motion } from 'motion/react'
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ProjectRecord, SessionRecord } from '@/types/api'
import { formatRelative } from '@/lib/data'
import { shortcutLabel } from '@/lib/platform-shortcuts'
import { isOverlayOpen } from '@/lib/app-shortcuts'
import { findProjectForSession } from '@/lib/workspace'
import { activityLabel, compareByLastUserMessage, matchesSession, projectSearchText, sessionGroup, type SessionGroup } from '@/lib/session-discovery'
import type { SessionLiveMap } from '@/app/session-live'
import type { SpecialistRosters } from '@/hooks/useSpecialistRosters'
import { useInstantMotion } from './ContentMotion'
import { ChatCircleDots, Check, ClockCounterClockwise, MagnifyingGlass, NotePencil } from './icons'
import { ApexButton, IconButton } from './ui'

const styles = stylex.create({
  root: {
    position: 'relative',
    display: 'flex',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 2,
    flexShrink: 0,
  },
  picker: { position: 'relative' },
  popover: {
    position: 'fixed',
    inset: 'auto',
    margin: 0,
    transformOrigin: 'top center',
    width: 'min(380px, calc(100vw - 24px))',
    color: 'var(--text)',
    maxHeight: 'min(460px, 60vh)',
    display: 'flex',
    flexDirection: 'column',
    padding: 6,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'var(--border)',
    borderRadius: 'var(--radius-lg)',
    backgroundColor: 'var(--surface-raised)',
    boxShadow: 'var(--shadow-popover)',
  },
  search: {
    display: 'flex', alignItems: 'center', gap: 7, marginInline: 5, paddingInline: 6,
    minHeight: 36, flexShrink: 0, color: 'var(--text-tertiary)',
    borderBottomWidth: 1, borderBottomStyle: 'solid',
    borderBottomColor: { default: 'var(--border-subtle)', ':focus-within': 'var(--focus)' },
  },
  input: { minWidth: 0, flex: 1 },
  searchControl: { paddingInline: 0, backgroundColor: 'transparent', borderWidth: 0, boxShadow: 'none' },
  filters: { display: 'flex', alignItems: 'center', gap: 3, paddingBlock: 6, flexShrink: 0 },
  filter: {
    minWidth: 0, height: 28, paddingInline: 7, borderRadius: 'var(--radius-sm)',
    fontSize: 'var(--fs-meta)', fontWeight: 500, color: 'var(--text-secondary)',
    backgroundColor: { default: 'transparent', ':hover': 'var(--surface-hover)' },
    backgroundImage: 'none', boxShadow: 'none',
  },
  activeFilter: { backgroundColor: 'var(--surface-selected)', color: 'var(--text)' },
  count: { marginInlineStart: 4, fontVariantNumeric: 'tabular-nums', fontSize: 'var(--fs-micro)' },
  list: { overflowY: 'auto', minHeight: 0, display: 'flex', flexDirection: 'column', gap: 2 },
  phase: { color: 'var(--interaction-accent, var(--text))' },
  attention: { color: 'var(--warning)' },
  item: {
    width: '100%',
    height: 'auto',
    minHeight: 52,
    flexShrink: 0,
    display: 'flex',
    justifyContent: 'flex-start',
    alignItems: 'flex-start',
    gap: 10,
    paddingBlock: 8,
    paddingInline: 10,
    borderWidth: 0,
    borderRadius: 'var(--radius-sm)',
    color: 'var(--text-secondary)',
    backgroundColor: { default: 'transparent', ':hover': 'var(--surface-hover)' },
    boxShadow: 'none',
    textAlign: 'left',
    cursor: 'pointer',
  },
  itemContent: { width: '100%', minWidth: 0, display: 'flex', alignItems: 'flex-start', gap: 10 },
  selected: { backgroundColor: 'var(--surface-selected)' },
  mark: { width: 16, paddingTop: 2, flexShrink: 0, color: 'var(--text-tertiary)' },
  activeMark: { color: 'var(--apex)' },
  text: { minWidth: 0, flexGrow: 1, display: 'flex', flexDirection: 'column', gap: 4 },
  title: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text)', fontSize: 'var(--fs-ui)', fontWeight: 550, lineHeight: 1.4 },
  preview: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text-secondary)', fontSize: 'var(--fs-meta)', fontWeight: 400, lineHeight: 1.4 },
  meta: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, color: 'var(--text-tertiary)', fontSize: 'var(--fs-micro)', fontWeight: 400, lineHeight: 1.4 },
  project: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  time: { flexShrink: 0, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' },
  empty: { paddingBlock: 8, paddingInline: 8, color: 'var(--text-tertiary)', fontSize: 'var(--fs-meta)' },
})

interface SessionControlsProps {
  projects: ProjectRecord[]
  sessions: SessionRecord[]
  liveBySession?: SessionLiveMap
  specialistRosters?: SpecialistRosters
  clearedAttention?: Readonly<Record<string, string>>
  activeSessionId?: string
  platform: NodeJS.Platform
  onNewSession(): void
  onSelectSession(session: SessionRecord): void
}

const filters = [
  { id: 'all', label: 'All' },
  { id: 'running', label: 'Running' },
  { id: 'attention', label: 'Needs you' },
] as const
const noAttention = {}

export const SessionControls = memo(function SessionControls({ projects, sessions, activeSessionId, liveBySession, specialistRosters, clearedAttention = noAttention, platform, onNewSession, onSelectSession }: SessionControlsProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | SessionGroup>('all')
  const [keyboard, setKeyboard] = useState(false)
  const skipMotion = useInstantMotion() || keyboard
  const searchRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const listId = useId()
  const popoverRef = useRef<HTMLDivElement>(null)

  // Use the top layer so history can extend beyond the sidebar without leaving its focus trap.
  useLayoutEffect(() => {
    const popover = popoverRef.current
    const trigger = triggerRef.current
    if (!open || !popover || !trigger) return
    if (popover.showPopover && !popover.matches(':popover-open')) popover.showPopover()
    const position = () => {
      const rect = trigger.getBoundingClientRect()
      popover.style.top = `${rect.bottom + 4}px`
      popover.style.left = `${Math.max(12, Math.min(rect.right - popover.offsetWidth, window.innerWidth - popover.offsetWidth - 12))}px`
    }
    position()
    window.addEventListener('resize', position)
    return () => window.removeEventListener('resize', position)
  }, [open])

  // Index and sort only while open. A live tool update or keystroke shouldn't re-sort the catalog.
  const history = useMemo(() => {
    if (!open) return []
    const projectText = new Map(projects.map((project) => [project.id, projectSearchText(project)]))
    return sessions.flatMap((session) => {
      if (session.archived || session.role === 'coordinator') return []
      const project = findProjectForSession(projects, session)
      return project ? [{ session, project, projectText: projectText.get(project.id) }] : []
    }).sort((a, b) => compareByLastUserMessage(a.session, b.session))
  }, [open, sessions, projects])
  const { results, counts } = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const counts = { all: 0, running: 0, attention: 0 }
    const results = history.flatMap(({ session, project, projectText }) => {
      if (terms.length && !matchesSession(session, terms, projectText)) return []
      const live = liveBySession?.[session.filePath]
      const agents = specialistRosters?.[session.filePath]
      const group = sessionGroup(session, live, agents, clearedAttention)
      counts.all++
      if (group) counts[group]++
      if (filter !== 'all' && filter !== group) return []
      return [{ session, project, group, phase: group && activityLabel(session, live, agents) }]
    })
    return { results, counts }
  }, [history, query, filter, liveBySession, specialistRosters, clearedAttention])
  useLayoutEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0
  }, [filter, query])

  useEffect(() => {
    if (!open) return
    const frame = requestAnimationFrame(() => searchRef.current?.focus())
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && !isOverlayOpen()) {
        // The enclosing sidebar also dismisses on Escape at document capture.
        event.preventDefault()
        event.stopPropagation()
        if (searchRef.current?.value) {
          setQuery('')
          searchRef.current.focus()
          return
        }
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  return (
    <div {...stylex.props(baseStyles.noDrag, styles.root)}>
      <div ref={rootRef} {...stylex.props(styles.picker)}>
        <IconButton ref={triggerRef} label="Session history" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? listId : undefined} onClick={(event) => {
          setKeyboard(event.detail === 0)
          setQuery('')
          setFilter('all')
          setOpen((value) => !value)
        }}>
          <ClockCounterClockwise size={17} />
        </IconButton>
        <AnimatePresence initial={false}>
        {open ? (
          <motion.div ref={popoverRef} popover="manual" id={listId} role="dialog" aria-label="Session history" className={stylex.props(styles.popover).className ?? ''} initial={skipMotion ? false : { opacity: 0, scale: 0.96, y: -3 }} animate={{ opacity: 1, scale: 1, y: 0, transition: skipMotion ? { duration: 0 } : { duration: 0.14, ease: [0.23, 1, 0.32, 1] } }} exit={skipMotion ? undefined : { opacity: 0, scale: 0.96, y: -2, transition: { duration: 0.10, ease: [0.2, 0, 0, 1] } }}>
            <div {...stylex.props(styles.search)}>
              <MagnifyingGlass size={14} aria-hidden="true" />
              <TextInput ref={searchRef} label="Search session history" isLabelHidden aria-label="Search session history"
                size="sm" containerXstyle={styles.input} controlXstyle={styles.searchControl} controlClassName="text-input--embedded"
                placeholder="Search sessions and projects" value={query} onChange={setQuery}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || !['ArrowUp', 'ArrowDown', 'Enter'].includes(event.key)) return
                  const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>('button')
                  if (!buttons?.length) return
                  event.preventDefault()
                  if (event.key === 'Enter') buttons[0].click()
                  else buttons[event.key === 'ArrowUp' ? buttons.length - 1 : 0].focus()
                }} />
            </div>
            <div {...stylex.props(styles.filters)} role="group" aria-label="Filter session history">
              {filters.map(({ id, label }) => (
                <ApexButton key={id} variant="quiet" compact aria-label={label} aria-pressed={id === filter} aria-description={`${counts[id]} sessions`}
                  xstyle={[styles.filter, id === filter && styles.activeFilter]} onClick={() => setFilter(id)}>
                  {label}<span {...stylex.props(styles.count)}>{counts[id]}</span>
                </ApexButton>
              ))}
            </div>
            <div
              ref={listRef}
              {...stylex.props(styles.list)}
              onKeyDown={(event) => {
                if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
                const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
                if (!buttons.length) return
                event.preventDefault()
                const current = buttons.findIndex((button) => button === document.activeElement)
                let next = 0
                if (event.key === 'End') next = buttons.length - 1
                else if (event.key === 'ArrowDown') next = (current + 1) % buttons.length
                else if (event.key === 'ArrowUp') next = current <= 0 ? buttons.length - 1 : current - 1
                buttons[next]?.focus()
              }}
            >
              {results.length === 0 ? (
                <div {...stylex.props(styles.empty)} role="status">{query.trim() ? 'No matching sessions' : filter === 'running' ? 'No running sessions' : filter === 'attention' ? 'Nothing needs your attention' : 'No saved sessions yet'}</div>
              ) : (
                results.map(({ session, project, group, phase }) => {
                  const selected = session.id === activeSessionId
                  return (
                    <ApexButton
                      key={session.filePath}
                      title={session.title || 'Untitled session'}
                      variant="quiet"
                      aria-current={selected ? 'true' : undefined}
                      xstyle={[styles.item, selected && styles.selected]}
                      onClick={() => {
                        setOpen(false)
                        triggerRef.current?.focus()
                        if (!selected) onSelectSession(session)
                      }}
                    >
                      <span {...stylex.props(styles.itemContent)}>
                      <span aria-hidden="true" {...stylex.props(styles.mark, selected && styles.activeMark)}>
                        {selected ? <Check size={15} /> : <ChatCircleDots size={15} />}
                      </span>
                      <span {...stylex.props(styles.text)}>
                        <span {...stylex.props(styles.title)}>{session.title || 'Untitled session'}</span>
                        {session.preview && session.preview !== session.title ? <span {...stylex.props(styles.preview)}>{session.preview}</span> : null}
                        <span {...stylex.props(styles.meta)}>
                          <span {...stylex.props(styles.project)}>
                            {project.name}
                            {selected && !phase ? ' · Current session' : ''}
                          </span>
                          <span {...stylex.props(styles.time, group === 'running' && styles.phase, group === 'attention' && styles.attention)}>{phase ?? formatRelative(session.updatedAt)}</span>
                        </span>
                      </span>
                      </span>
                    </ApexButton>
                  )
                })
              )}
            </div>
          </motion.div>
        ) : null}
        </AnimatePresence>
      </div>
      <IconButton label={`New session (${shortcutLabel(platform, ['Primary', 'N'])})`} onClick={() => onNewSession()}>
        <NotePencil size={16} />
      </IconButton>
    </div>
  )
})

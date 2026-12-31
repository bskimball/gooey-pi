import * as stylex from '@stylexjs/stylex'
import { discardComposerDraft, listComposerDraftScopes, subscribeComposerDrafts } from '@/lib/composer-draft'
import { TextInput } from '@astryxdesign/core/TextInput'
import { styles as sidebarStyles } from 'apex-ui/styles/sidebar.stylex'
import { styles as responsiveStyles } from 'apex-ui/styles/responsive.stylex'
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import { styles as taskWorkflowsStyles } from 'apex-ui/styles/task-workflows.stylex'
import {
  Archive, At, CaretDown, CaretRight, Check, ChatCircleDots, Copy, DotsThree, Eye, FolderPlus,
  FunnelSimple, Lightning, MagnifyingGlass, NotePencil, Robot, SidebarLeft, Trash, X,
} from './icons'
import { type ReactNode, memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion, useIsPresent, type Variants } from 'motion/react'
import { PROJECT_SORT_MODES, type HarnessId, type ProjectRecord, type ProjectSortMode, type RuntimeOwnerView, type SessionRecord, type SideConversation, type SpecialistRosterEntry, type WorkspaceView } from '@/types/api'
import { formatRelative } from '@/lib/data'
import { HARNESS_PRODUCT_NAMES } from '@/lib/harness'
import { compareByLastUserMessage, sessionGroup, sessionNeedsAttention, sidebarLibrary } from '@/lib/session-discovery'
import { navigateSidebar, useSidebarMenu } from './sidebar-navigation'
import { useI18n, type MessageKey } from '@/lib/i18n'
import { shortcutLabel } from '@/lib/platform-shortcuts'
import { isSessionRunning, isSessionWaiting } from '@/app/session-attention'
import type { SessionLiveMap } from '@/app/session-live'
import type { SessionLive } from '@/app/sessionLiveMachine'
import { ApexButton, EmptyState, IconButton, Modal, useFocusTrap } from './ui'
import { InlineReveal, MorphInline, PickerCaret, popMotionProps, prefersInstantMotion, useInstantMotion } from './ContentMotion'
import { ProjectSessionList, SidebarPresenceRow, SidebarRowMenu, SidebarSelectionMark } from './SidebarMotion'
import { SidebarProjectRow } from './SidebarProjectRow'
import { SessionDraftBadge, SessionStatusGlyph, SidebarAttentionGroups } from './SidebarAttention'
import type { SpecialistRosters } from '@/hooks/useSpecialistRosters'
import { SidebarSubagents, sidebarSubagentRows } from './SidebarSubagents'

const sidebarLayoutStyles = stylex.create({
  titleActions: { display: 'flex', alignItems: 'center', gap: 4, minWidth: 0, flexGrow: 1, justifyContent: 'flex-end' },
  heading: { fontSize: 15, fontWeight: 620, paddingLeft: 4 },
  macClearance: { flexBasis: 38, flexShrink: 0 },
  searchField: { flexGrow: 1, flexShrink: 1, minWidth: 0 },
  searchControl: { paddingInline: 0, backgroundColor: 'transparent', borderWidth: 0, boxShadow: 'none' },
  windowsOverlayTitlebar: { columnGap: 2 },
  sessionRowPeek: {
    position: 'absolute',
    top: '50%',
    transform: 'translateY(-50%)',
    display: 'inline-flex',
    color: 'var(--text-tertiary)',
    opacity: 0,
    pointerEvents: 'none',
    transition: 'opacity 120ms ease-out',
    right: '57px',
  },
  headingLabel: { position: 'relative' },
  projectToggle: {
    display: 'flex', alignItems: 'center', gap: 7, width: '100%', minHeight: 32,
    paddingInline: 8, borderRadius: 'var(--radius-sm)', borderWidth: 0,
    fontSize: 'var(--fs-meta)', fontWeight: 500,
    color: { default: 'var(--text-secondary)', ':hover': 'var(--text)' },
    backgroundColor: { default: 'transparent', ':hover': 'var(--surface-hover)' },
    cursor: 'pointer',
  },
  drafts: { flexShrink: 0, paddingInline: 6, fontSize: 'var(--fs-meta)' },
  draftSearch: { flexBasis: 0 },
  count: { fontVariantNumeric: 'tabular-nums', letterSpacing: 0 },
  dockedFrame: { height: '100%', flexGrow: 0, flexShrink: 0, minWidth: 0, minHeight: 0 },
  overlayFrame: { display: 'contents' },
  inlineRenameForm: {
    flex: '1 1 auto', minWidth: 0, display: 'flex', alignItems: 'center', gap: 4,
    paddingTop: 2, paddingBottom: 2, paddingLeft: 8, paddingRight: 4,
  },
  inlineRenameInput: {
    flex: '1 1 auto', minWidth: 0, height: 24,
    paddingTop: 0, paddingBottom: 0, paddingLeft: 6, paddingRight: 6,
    borderWidth: 1, borderStyle: 'solid', borderColor: 'var(--apex)', borderRadius: 'var(--radius-sm)',
    backgroundColor: 'var(--surface-raised)', color: 'var(--text)', fontSize: 'var(--fs-ui)', fontFamily: 'inherit', outline: 'none',
  },
  inlineRenameAction: {
    flexShrink: 0, width: 22, height: 22, display: 'inline-grid', placeItems: 'center',
    borderRadius: 'var(--radius-sm)', borderWidth: 0,
    backgroundColor: {
      default: 'transparent',
      ':hover': 'var(--surface-hover)',
    },
    color: 'var(--text-secondary)',
    cursor: 'pointer',
    padding: 0,
  },
  menuActionButton: {
    width: '100%',
    justifyContent: 'flex-start',
    borderWidth: 0,
    boxShadow: 'none',
    backgroundImage: 'none',
  },
})

const PROJECT_SORT_LABEL_KEYS = { recent: 'projects.sort.recent', alphabetical: 'projects.sort.alphabetical' } as const satisfies Record<ProjectSortMode, MessageKey>

export interface SidebarProps {
  projects: ProjectRecord[]
  sessions: SessionRecord[]
  loading?: boolean
  activeProjectId?: string
  activeSessionId?: string
  activeView: WorkspaceView
  activeHarness?: HarnessId
  sessionControls?: ReactNode
  clearedAttention?: Record<string, string>
  /** Live phase and pending questions keyed by session file path; running means live or stored status. */
  liveBySession?: SessionLiveMap
  /** Sub-agents per session file path, for the open session and sessions with live work. */
  specialistRosters?: SpecialistRosters
  /** The sub-agent the Agents panel is showing for the open session. */
  openSpecialistId?: string | null
  onOpenSpecialist?(session: SessionRecord, specialistId: string): void
  onSelectProject(project: ProjectRecord): void
  onSelectSession(session: SessionRecord): void
  onPeekSession?(session: SessionRecord): void
  onMentionSession?(session: SessionRecord): void
  onNewSession(project?: ProjectRecord): void
  onAddProject(): void
  onRemoveProject(project: ProjectRecord): void
  projectSortMode?: ProjectSortMode
  onSetProjectSortMode?(mode: ProjectSortMode): void
  onTogglePinProject?(project: ProjectRecord): void
  onClose(): void
  onRenameSession(session: SessionRecord, title: string): Promise<void>
  onArchiveSession(session: SessionRecord): Promise<void>
  /** Sessions held by another live Apex app, keyed by session file path. */
  runtimeOwners?: ReadonlyMap<string, RuntimeOwnerView>
  onOpenSessionInHarness?(session: SessionRecord, targetHarness: HarnessId): void
  finishedSessions?: ReadonlySet<string>
  taskActionPending?: boolean
  sideConversations?: readonly SideConversation[]
  onOpenSideConversation?(sessionFile: string): void
  overlay?: boolean
  /** Snap open without spring/opacity animation (e.g. keyboard toggle). */
  instant?: boolean
  platform?: NodeJS.Platform
}

const statusLabel: Record<SessionRecord['status'], string> = {
  idle: 'Idle', running: 'Running', waiting: 'Waiting for input', complete: 'Finished', failed: 'Failed', unknown: 'Unknown',
}

const NO_LIVE: SessionLiveMap = {}
const NO_ROSTERS: SpecialistRosters = {}

/** Concise meta text for a session row: live owner when idle/complete, otherwise narrow recency. */
function sessionRowMeta(session: SessionRecord, owner?: RuntimeOwnerView, live?: SessionLive, specialists?: readonly Pick<SpecialistRosterEntry, 'status'>[]): string {
  if (owner && !isSessionRunning(session, live, specialists) && !isSessionWaiting(session)) {
    return owner.app === 'vscode' ? 'In VS Code' : 'In Apex'
  }
  return formatRelative(session.updatedAt, 'narrow')
}

export const SIDEBAR_SESSION_LIMIT = 7
const COLLAPSED_PROJECTS_STORAGE_KEY = 'prime-work.sidebar-collapsed-projects'

function readCollapsedProjects(): Record<string, boolean> {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(COLLAPSED_PROJECTS_STORAGE_KEY) ?? '{}')
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {}
    return Object.fromEntries(Object.entries(saved).filter(([, value]) => typeof value === 'boolean'))
  } catch { return {} }
}

function saveCollapsedProjects(collapsed: Record<string, boolean>): void {
  try { window.localStorage.setItem(COLLAPSED_PROJECTS_STORAGE_KEY, JSON.stringify(collapsed)) } catch { /* Keep navigation usable when storage is unavailable. */ }
}

export interface SidebarIndexStats {
  projectPaths: number
  sessionScans: number
}

export function indexSidebarSessions(
  projects: ProjectRecord[],
  sessions: SessionRecord[],
  stats?: SidebarIndexStats,
): { activeSessions: SessionRecord[]; sessionsByProject: Map<string, SessionRecord[]> } {
  const activeSessions: SessionRecord[] = []
  const owners = new Map<string, string[]>()
  const sessionsByProject = new Map(projects.map((project) => [project.id, [] as SessionRecord[]]))
  for (const project of projects) for (const path of new Set([project.path, ...project.folders])) {
    if (stats) stats.projectPaths += 1
    const entries = owners.get(path) ?? []
    entries.push(project.id)
    owners.set(path, entries)
  }
  for (const session of sessions) {
    if (stats) stats.sessionScans += 1
    if (session.archived || session.role === 'coordinator') continue
    activeSessions.push(session)
    for (const projectId of owners.get(session.projectPath) ?? []) sessionsByProject.get(projectId)?.push(session)
  }
  activeSessions.sort(compareByLastUserMessage)
  for (const projectSessions of sessionsByProject.values()) projectSessions.sort(compareByLastUserMessage)
  return { activeSessions, sessionsByProject }
}

export function boundedSidebarSessions(sessions: SessionRecord[], { limit = SIDEBAR_SESSION_LIMIT, include = () => false }: { limit?: number; include?(session: SessionRecord): boolean } = {}): SessionRecord[] {
  return sessions.filter((session, index) => index < limit || include(session))
}


async function copySessionUuid(id: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(id)
      return
    } catch {
      // Fall back to the document copy command when clipboard permission is unavailable.
    }
  }
  const input = document.createElement('textarea')
  input.value = id
  input.style.position = 'fixed'
  input.style.opacity = '0'
  document.body.append(input)
  input.select()
  const copied = document.execCommand('copy')
  input.remove()
  if (!copied) throw new Error('Copy is unavailable')
}

const SIDEBAR_WIDTH_VAR = 'var(--sidebar-width, 252px)'
const SIDEBAR_DOCK_TRANSITION = { duration: 0.22, ease: [0.23, 1, 0.32, 1] } as const
const SIDEBAR_EXIT_TRANSITION = { duration: 0.17, ease: [0.2, 0, 0, 1] } as const
const SIDEBAR_OPACITY_TRANSITION = { duration: 0.14, ease: [0.23, 1, 0.32, 1] } as const

function SidebarView({ projects, sessions, loading = false, activeProjectId, activeSessionId, activeView, activeHarness = 'pi', sessionControls, clearedAttention = {}, liveBySession = NO_LIVE, specialistRosters = NO_ROSTERS, openSpecialistId = null, onOpenSpecialist, onSelectProject, onSelectSession, onPeekSession, onMentionSession, onNewSession, onAddProject, onRemoveProject, projectSortMode = 'recent', onSetProjectSortMode = () => undefined, onTogglePinProject = () => undefined, onClose, onRenameSession, onArchiveSession, runtimeOwners, onOpenSessionInHarness, finishedSessions, taskActionPending, sideConversations, onOpenSideConversation, overlay = false, instant = false, platform = 'darwin' }: SidebarProps) {
  const { t } = useI18n()
  const selectionScope = useId()
  const isPresent = useIsPresent()
  const skipMotion = useInstantMotion()
  const skipEnter = skipMotion || instant
  const frameVariants = useMemo<Variants>(() => ({
    exit: (customInstant?: boolean) => {
      const snap = Boolean(customInstant) || skipMotion || prefersInstantMotion()
      return {
        width: 0,
        overflow: 'hidden',
        transition: snap || overlay
          ? { duration: 0 }
          : { width: SIDEBAR_EXIT_TRANSITION, overflow: { duration: 0 } },
      }
    },
  }), [overlay, skipMotion])
  const asideVariants = useMemo<Variants>(() => ({
    exit: (customInstant?: boolean) => {
      const snap = Boolean(customInstant) || skipMotion || prefersInstantMotion()
      return {
        x: -16,
        opacity: 0,
        transition: snap
          ? { duration: 0 }
          : { x: SIDEBAR_EXIT_TRANSITION, opacity: SIDEBAR_EXIT_TRANSITION },
      }
    },
  }), [skipMotion])
  const [draftScopes, setDraftScopes] = useState(listComposerDraftScopes)
  const [draftsOnly, setDraftsOnly] = useState(false)
  useLayoutEffect(() => subscribeComposerDrafts(() => setDraftScopes(listComposerDraftScopes())), [])
  const [query, setQuery] = useState('')
  const [expandedProjects, setExpandedProjects] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [searchLimits, setSearchLimits] = useState<Record<string, number>>({})
  const clearSearch = () => {
    setQuery('')
    setSearchLimits({})
    searchRef.current?.focus()
  }
  const [sessionLimits, setSessionLimits] = useState<Record<string, number>>({})
  const [collapsed, setCollapsed] = useState(readCollapsedProjects)
  const [collapsedSubagents, setCollapsedSubagents] = useState<Record<string, boolean>>({})
  useEffect(() => saveCollapsedProjects(collapsed), [collapsed])
  const revealProject = (projectId: string) => {
    if (collapsed[projectId] === false) return
    const next = { ...collapsed, [projectId]: false }
    // Compact-layout selection unmounts the drawer before a state effect can persist this.
    saveCollapsedProjects(next)
    setCollapsed(next)
  }
  const menu = useSidebarMenu()
  const [renameTarget, setRenameTarget] = useState<SessionRecord | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const renameInputRef = useRef<HTMLInputElement>(null)
  const renamedRow = useRef<HTMLDivElement | null>(null)
  const [archiveTarget, setArchiveTarget] = useState<SessionRecord | null>(null)
  const [removeTarget, setRemoveTarget] = useState<ProjectRecord | null>(null)
  const sidebarRef = useFocusTrap<HTMLElement>(overlay && isPresent, () => {
    if (menu.active || archiveTarget || renameTarget || removeTarget) return
    if (query) clearSearch()
    else onClose()
  })
  const { activeSessions, sessionsByProject } = useMemo(() => indexSidebarSessions(projects, sessions), [projects, sessions])
  const isRunning = (session: SessionRecord) => isSessionRunning(session, liveBySession[session.filePath], specialistRosters[session.filePath])
  const needsAttention = (session: SessionRecord) => sessionNeedsAttention(session, clearedAttention)
  const { attentionSessions, runningSessions } = useMemo(() => {
    const attentionSessions: SessionRecord[] = []
    const runningSessions: SessionRecord[] = []
    for (const session of activeSessions) {
      const group = sessionGroup(session, liveBySession[session.filePath], specialistRosters[session.filePath], clearedAttention)
      if (group === 'running') runningSessions.push(session)
      if (group === 'attention') attentionSessions.push(session)
    }
    return { attentionSessions, runningSessions }
  }, [activeSessions, clearedAttention, liveBySession, specialistRosters])
  useEffect(() => {
    if (!renameTarget) return
    const frame = window.requestAnimationFrame(() => {
      renameInputRef.current?.focus()
      renameInputRef.current?.select()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [renameTarget?.id])
  useLayoutEffect(() => {
    if (renameTarget || !renamedRow.current) return
    renamedRow.current.querySelector<HTMLButtonElement>('.session-row')?.focus({ preventScroll: true })
    renamedRow.current = null
  }, [renameTarget])
  const commitInlineRename = () => {
    if (!renameTarget) return
    const target = renameTarget
    const trimmed = renameValue.trim()
    setRenameTarget(null)
    if (trimmed && trimmed !== target.title) void onRenameSession(target, trimmed)
  }
  const cancelInlineRename = () => {
    setRenameTarget(null)
  }
  const openSession = (session: SessionRecord, projectId?: string) => {
    menu.close()
    if (query) clearSearch()
    if (projectId) revealProject(projectId)
    onSelectSession(session)
  }
  const sidebarShortcut = shortcutLabel(platform, ['Primary', 'B'])
  useEffect(() => {
    if (!archiveTarget) return
    const dismiss = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest('[data-archive-confirming="true"]')) setArchiveTarget(null)
    }
    const dismissOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); setArchiveTarget(null) } }
    document.addEventListener('pointerdown', dismiss, true); document.addEventListener('keydown', dismissOnEscape, true)
    return () => { document.removeEventListener('pointerdown', dismiss, true); document.removeEventListener('keydown', dismissOnEscape, true) }
  }, [archiveTarget])
  const search = query.trim().toLowerCase()
  const filtering = draftsOnly || !!search
  useLayoutEffect(() => {
    // Enter opens the first match. Don't leave it offscreen after browsing a long project list.
    if (filtering && scrollRef.current) scrollRef.current.scrollTop = 0
  }, [filtering, search])
  const { projectSections, matchingSessions, resultCount, extraProjects } = useMemo(() => sidebarLibrary({
    projects, sessionsByProject, query: search, draftScopes: draftsOnly ? draftScopes : undefined, sort: projectSortMode, activeProjectId, expanded: expandedProjects,
  }), [projects, sessionsByProject, search, draftsOnly, draftScopes, projectSortMode, activeProjectId, expandedProjects])
  const sections = projectSections.filter((section) => section.projects.length > 0)

  return (
    <motion.div
      {...stylex.props(overlay ? sidebarLayoutStyles.overlayFrame : sidebarLayoutStyles.dockedFrame)}
      initial={skipEnter || overlay ? false : { width: 0, overflow: 'hidden' }}
      animate={overlay
        ? { width: 0, overflow: 'visible' }
        : {
            width: SIDEBAR_WIDTH_VAR,
            overflow: 'hidden',
            transitionEnd: { width: SIDEBAR_WIDTH_VAR, overflow: 'visible' },
          }}
      exit="exit"
      variants={frameVariants}
      transition={skipEnter || overlay
        ? { duration: 0 }
        : { width: SIDEBAR_DOCK_TRANSITION, overflow: { duration: 0 } }}
    >
      <motion.aside
        ref={sidebarRef}
        onKeyDown={(event) => navigateSidebar(event, searchRef.current, clearSearch)}
        inert={!isPresent}
        className={`sidebar ${stylex.props(sidebarStyles.sidebar, overlay && responsiveStyles.sidebar).className ?? ""}`}
        aria-label="Project and session navigation"
        tabIndex={overlay ? -1 : undefined}
        initial={skipEnter ? false : { x: -16, opacity: 0 }}
        animate={{ x: 0, opacity: 1 }}
        exit="exit"
        variants={asideVariants}
        transition={skipEnter
          ? { duration: 0 }
          : { x: SIDEBAR_DOCK_TRANSITION, opacity: SIDEBAR_OPACITY_TRANSITION }}
      >
      <span className="ink-bloom" aria-hidden="true" />
      <div className={`sidebar__titlebar drag-region ${stylex.props(baseStyles.dragRegion, sidebarStyles.sidebarTitlebar, overlay && platform === 'win32' && sidebarLayoutStyles.windowsOverlayTitlebar).className ?? ''}`}>
        {platform === 'darwin' && <div className={`traffic-light-clearance ${stylex.props(sidebarLayoutStyles.macClearance).className ?? ''}`} aria-hidden="true" />}
        {overlay && <IconButton className={`sidebar__toggle no-drag ${stylex.props(baseStyles.noDrag).className}`} label={`Hide sidebar (${sidebarShortcut})`} onClick={onClose}><SidebarLeft size={16} /></IconButton>}
        <strong {...stylex.props(sidebarLayoutStyles.heading)}>{t('nav.sessions')}</strong>
        <div className={`sidebar__title-actions ${stylex.props(sidebarLayoutStyles.titleActions).className ?? ''}`}>
          {sessionControls}
        </div>
      </div>
      <div className={`sidebar__primary ${stylex.props(sidebarStyles.sidebarPrimary).className ?? ''}`}>
        <div className={`sidebar-search ${stylex.props(sidebarStyles.sidebarSearch, sidebarLayoutStyles.searchField).className ?? ""}`}>
          <MagnifyingGlass size={13} />
          <TextInput id="session-search" ref={searchRef} value={query}
            size="sm" label="Search projects and sessions" isLabelHidden
            containerXstyle={[sidebarLayoutStyles.searchField, sidebarLayoutStyles.draftSearch]} controlXstyle={sidebarLayoutStyles.searchControl} controlClassName="text-input--embedded"
            onChange={(value) => { setQuery(value); setSearchLimits({}) }}
            placeholder="Search projects or chats" aria-label="Search projects and sessions"
            aria-description="Use the arrow keys to browse results and Enter to open. Escape clears the search." />
          <ApexButton compact xstyle={sidebarLayoutStyles.drafts} variant={draftsOnly ? 'secondary' : 'quiet'} aria-pressed={draftsOnly} onClick={() => setDraftsOnly(value => !value)}>Drafts</ApexButton>
          <InlineReveal instant={skipMotion}>
            {query && <IconButton size="small" label="Clear search" onClick={clearSearch}><X size={12} /></IconButton>}
          </InlineReveal>
        </div>
      </div>

      <motion.div ref={scrollRef} layoutScroll className={`sidebar__scroll scroll-area ${stylex.props(baseStyles.scrollArea, sidebarStyles.sidebarScroll).className ?? ""}`}>
        <SidebarAttentionGroups
          draftScopes={draftScopes}
          attention={filtering ? [] : attentionSessions}
          running={filtering ? [] : runningSessions}
          liveBySession={liveBySession}
          specialistRosters={specialistRosters}
          projects={projects}
          activeSessionId={activeSessionId}
          activeView={activeView}
          onOpenSession={openSession}
          onPeekSession={onPeekSession}
        />
        <div className={`sidebar__section-heading ${stylex.props(sidebarStyles.sidebarSectionHeading).className ?? ""}`}>
          <span {...stylex.props(sidebarLayoutStyles.headingLabel)}><MorphInline morphKey={filtering ? 'results' : 'projects'} instant={skipMotion}>{filtering ? 'Results' : 'Projects'}</MorphInline></span>
          <InlineReveal instant={skipMotion}>
            {filtering ? <span role="status" aria-label="Search results" {...stylex.props(sidebarLayoutStyles.count)}>{resultCount}</span> : null}
          </InlineReveal>
          <span className={`sidebar__section-heading-actions ${stylex.props(sidebarStyles.sidebarSectionHeadingActions).className ?? ''}`}>
            <InlineReveal instant={skipMotion}>
              {!filtering && <IconButton size="small" label="Collapse all projects" onClick={() => {
                menu.close()
                setCollapsed(Object.fromEntries(projects.map((project) => [project.id, true])))
              }}><CaretRight size={13} /></IconButton>}
            </InlineReveal>
            <IconButton xstyle={[projectSortMode !== 'recent' && sidebarStyles.sidebarSortToggleIsSorted]}
              size="small" className={`sidebar__sort-toggle ${projectSortMode !== 'recent' ? 'is-sorted' : ''}`}
              aria-haspopup="menu" aria-expanded={menu.active === 'sort'} aria-controls={menu.active === 'sort' ? menu.panelId : undefined}
              label={t('projects.sort')} onClick={() => menu.toggle('sort')}><FunnelSimple size={13} /></IconButton>
            <IconButton size="small" label="Add project" onClick={onAddProject}><FolderPlus size={14} /></IconButton>
            <AnimatePresence initial={false}>
              {menu.active === 'sort' && (
                <SidebarRowMenu id={menu.panelId} key="sort-menu" kind="sort" label={t('projects.sort.menu')} instant={skipMotion}>
                  <div className={`sidebar-menu__label ${stylex.props(sidebarStyles.sidebarMenuLabel).className ?? ''}`} aria-hidden="true">{t('projects.sort.menu')}</div>
                  {PROJECT_SORT_MODES.map((mode) => (
                    <button key={mode} type="button" role="menuitemradio" aria-checked={projectSortMode === mode}
                      className={projectSortMode === mode ? 'is-active' : ''} onClick={(event) => {
                        event.currentTarget.closest('.sidebar__section-heading')?.querySelector<HTMLButtonElement>('.sidebar__sort-toggle')?.focus({ preventScroll: true })
                        menu.close()
                        onSetProjectSortMode(mode)
                      }}>
                      {t(PROJECT_SORT_LABEL_KEYS[mode])}{projectSortMode === mode && <Check size={12} aria-hidden="true" />}
                    </button>
                  ))}
                </SidebarRowMenu>
              )}
            </AnimatePresence>
          </span>
        </div>
        <AnimatePresence initial={false} mode="popLayout">
          {loading || resultCount === 0 ? (
            <motion.div key={loading ? 'loading' : filtering ? 'no-matches' : 'empty'} className="compact-state" role={loading ? 'status' : undefined} {...popMotionProps(skipMotion)}>
              {loading ? <EmptyState title="Loading sessions…">{null}</EmptyState> : <EmptyState title={filtering ? 'No matching projects or sessions' : 'No projects yet'}>{null}</EmptyState>}
            </motion.div>
          ) : null}
        </AnimatePresence>
        {sections.map((section) => (
          <section key={section.id} className="sidebar__project-section" aria-label={section.label} data-matches={section.id === 'session-matches' || undefined}>
            {sections.length > 1 ? <h2 className={`sidebar__group-heading ${stylex.props(sidebarStyles.sidebarGroupHeading).className ?? ""}`}>{section.label}</h2> : null}
            <AnimatePresence initial={false}>
              {section.projects.map((project, projectIndex) => {
                const allSessions = sessionsByProject.get(project.id) ?? []
                const projectSessions = filtering ? matchingSessions.get(project.id) ?? [] : allSessions
                const isCollapsed = filtering ? section.id === 'project-matches' : collapsed[project.id] ?? true
                const limit = (filtering ? searchLimits : sessionLimits)[project.id] ?? SIDEBAR_SESSION_LIMIT
                const visibleSessions = filtering ? projectSessions.slice(0, limit) : boundedSidebarSessions(projectSessions, {
                  limit,
                  include: (session) => session.id === activeSessionId || isRunning(session) || needsAttention(session),
                })
                const remaining = projectSessions.length - visibleSessions.length
                const running = allSessions.some((session) => isRunning(session))
                const attentionCount = allSessions.filter(needsAttention).length
                const rowId = `project:${section.id}:${project.id}` as const
                return (
                  <SidebarPresenceRow index={projectIndex} menuOpen={menu.active === rowId} skipMotion={skipMotion || filtering} className={`project-group ${stylex.props(sidebarStyles.projectGroup).className ?? ""}`} key={project.id}>
                    <SidebarProjectRow
                      project={project} rowId={rowId} menu={menu}
                      current={activeProjectId === project.id && activeView === 'session'}
                      collapsed={isCollapsed} running={running} attentionCount={attentionCount}
                      matches={section.id === 'session-matches'}
                      onToggle={filtering ? undefined : () => {
                        menu.close()
                        setCollapsed(value => ({ ...value, [project.id]: !isCollapsed }))
                      }}
                      onSelect={() => { menu.close(); if (query) clearSearch(); revealProject(project.id); onSelectProject(project) }}
                      onNew={() => { menu.close(); onNewSession(project) }}
                      onPin={() => { menu.close(); onTogglePinProject(project) }}
                      onRemove={() => { menu.close(); setRemoveTarget(project) }}
                    />
                    <AnimatePresence initial={false}>
                      {!isCollapsed ? (
                        <ProjectSessionList key="session-list" instant={skipMotion}>
                          <AnimatePresence initial={false}>
                            {visibleSessions.map((session, index) => {
                              const isSelected = activeSessionId === session.id && activeView === 'session'
                              const hasAttn = needsAttention(session)
                              const sessionSpecialists = specialistRosters[session.filePath]
                              const sessionRunning = isRunning(session)
                              const effectiveStatus = sessionRunning ? 'running' : liveBySession[session.filePath]?.pendingQuestion ? 'waiting' : session.status
                              const hasSubagents = Boolean(sessionSpecialists?.length && onOpenSpecialist && sidebarSubagentRows(sessionSpecialists, isSelected).shown.length > 0)
                              const subagentsCollapsed = Boolean(collapsedSubagents[session.id])
                              const draftScope = `${project.id}:${session.id}`
                              const hasDraft = draftScopes.has(draftScope)
                              const sessionKey = `session:${session.id}` as const
                              const menuOpen = menu.active === sessionKey
                              return (
                                <SidebarPresenceRow key={session.id} index={index} skipMotion={skipMotion || Boolean(filtering)} menuOpen={menuOpen}>
                                  <div className={[`session-row-wrap session-row-wrap--${effectiveStatus} ${hasAttn ? 'has-attention' : ''} ${isSelected ? 'is-selected' : ''} ${menuOpen ? 'is-menu-open' : ''}`, stylex.props(sidebarStyles.sessionRowWrap, menuOpen && sidebarStyles.sessionRowWrapIsMenuOpen, isSelected && sidebarStyles.sessionRowWrapIsSelected).className].filter(Boolean).join(' ')}>
                                    {isSelected ? <SidebarSelectionMark scope={`${selectionScope}-${section.id}-session`} instant={skipMotion} /> : null}
                                    {hasSubagents ? (
                                      <button
                                        type="button"
                                        className={`session-row__collapse ${stylex.props(sidebarStyles.sessionRowCollapse).className ?? ""}`}
                                        aria-expanded={!subagentsCollapsed}
                                        aria-label={`${subagentsCollapsed ? 'Expand' : 'Collapse'} sub-agents for ${session.title}`}
                                        title={`${subagentsCollapsed ? 'Expand' : 'Collapse'} sub-agents`}
                                        onClick={() => setCollapsedSubagents((prev) => ({ ...prev, [session.id]: !subagentsCollapsed }))}
                                      >
                                        <CaretDown size={11} />
                                      </button>
                                    ) : null}
                                    {renameTarget?.id === session.id ? (
                                      <motion.form
                                        initial={skipMotion ? false : { opacity: 0, x: -4 }}
                                        animate={{ opacity: 1, x: 0 }}
                                        transition={{ duration: skipMotion ? 0 : 0.15, ease: [0.23, 1, 0.32, 1] }}
                                        onBlur={(event) => {
                                          if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
                                          commitInlineRename()
                                        }}
                                        onKeyDown={(event) => {
                                          if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
                                          event.preventDefault()
                                          event.stopPropagation()
                                          renamedRow.current = event.currentTarget.closest('.session-row-wrap')
                                          cancelInlineRename()
                                        }}
                                        className={`session-row__rename ${stylex.props(sidebarLayoutStyles.inlineRenameForm).className ?? ""}`}
                                        onSubmit={(event) => {
                                          event.preventDefault()
                                          renamedRow.current = event.currentTarget.closest('.session-row-wrap')
                                          commitInlineRename()
                                        }}
                                      >
                                        <TextInput
                                          ref={renameInputRef}
                                          label="Rename session" isLabelHidden size="sm"
                                          aria-label="Rename session"
                                          containerXstyle={sidebarLayoutStyles.searchField}
                                          controlClassName="session-row__rename-input text-input--embedded"
                                          controlXstyle={sidebarLayoutStyles.inlineRenameInput}
                                          value={renameValue}
                                          {...{ maxLength: 200 }}
                                          onChange={(value) => setRenameValue(value.slice(0, 200))}
                                        />
                                        <IconButton
                                          type="submit" size="small" label="Save session name"
                                          disabled={!renameValue.trim()}
                                          xstyle={sidebarLayoutStyles.inlineRenameAction}
                                          onMouseDown={event => event.preventDefault()}
                                        >
                                          <Check size={12} />
                                        </IconButton>
                                        <IconButton
                                          size="small" label="Cancel rename"
                                          xstyle={sidebarLayoutStyles.inlineRenameAction}
                                          onMouseDown={event => event.preventDefault()}
                                          onClick={event => {
                                            renamedRow.current = event.currentTarget.closest('.session-row-wrap')
                                            cancelInlineRename()
                                          }}
                                        >
                                          <X size={12} />
                                        </IconButton>
                                      </motion.form>
                                    ) : (
                                      <>
                                        <button type="button" data-sidebar-item="session" title={session.title} aria-current={isSelected ? 'page' : undefined} className={`session-row ${stylex.props(sidebarStyles.sessionRow, hasSubagents && sidebarStyles.sessionRowHasSubagents).className ?? ""}`} onClick={(event) => event.altKey && onPeekSession ? onPeekSession(session) : openSession(session, project.id)}
                                          onAuxClick={(event) => { if (event.button === 1 && onPeekSession) { event.preventDefault(); onPeekSession(session) } }} onContextMenu={(event) => { event.preventDefault(); menu.open(sessionKey) }}>
                                          <span className={`sr-only ${stylex.props(baseStyles.srOnly).className ?? ""}`}>{statusLabel[effectiveStatus]}: </span>
                                          <span className={`session-row__text ${stylex.props(sidebarStyles.sessionRowText).className ?? ""}`}><span className={`session-row__title ${stylex.props(sidebarStyles.sessionRowTitle).className ?? ""}`}><SessionDraftBadge visible={hasDraft} instant={skipMotion} />{session.title}{finishedSessions?.has(session.filePath) ? <span className={`task-finished-badge ${stylex.props(taskWorkflowsStyles.taskFinishedBadge).className ?? ""}`}>Finished</span> : null}</span><span className={`session-row__meta ${stylex.props(sidebarStyles.sessionRowMeta).className ?? ""}`} title={formatRelative(session.updatedAt)}>{sessionRowMeta(session, runtimeOwners?.get(session.filePath), liveBySession[session.filePath], sessionSpecialists)}</span></span>
                                          <SessionStatusGlyph session={session} attention={hasAttn} live={liveBySession[session.filePath]} specialists={sessionSpecialists} />
                                        </button>
                                        {onPeekSession ? (
                                          <span className={`session-row__action session-row__action--peek ${stylex.props(sidebarLayoutStyles.sessionRowPeek).className ?? ''}`}>
                                            <IconButton
                                              size="small"
                                              className="session-row__peek"
                                              xstyle={[sidebarStyles.rowIconButton]}
                                              label={`Peek ${session.title} in Right Dock`}
                                              title="Open in Session Peek tab (Alt+Click)"
                                              onClick={() => {
                                                menu.close()
                                                onPeekSession(session)
                                              }}
                                            >
                                              <Eye size={13} />
                                            </IconButton>
                                          </span>
                                        ) : null}
                                        <span className={`session-row__action session-row__action--archive ${archiveTarget?.id === session.id ? 'is-confirming' : ''} ${stylex.props(sidebarStyles.sessionRowArchive).className ?? ''}`}>
                                          <IconButton size="small"
                                            className={`session-row__archive ${archiveTarget?.id === session.id ? 'is-confirming' : ''}`}
                                            xstyle={[sidebarStyles.rowIconButton, archiveTarget?.id === session.id && sidebarStyles.sessionRowArchiveIsConfirming]}
                                            label={archiveTarget?.id === session.id ? `Confirm archive ${session.title}` : `Archive ${session.title}`}
                                            data-archive-confirming={archiveTarget?.id === session.id}
                                            onClick={() => {
                                              menu.close()
                                              if (archiveTarget?.id !== session.id) { setArchiveTarget(session); return }
                                              setArchiveTarget(null)
                                              void onArchiveSession(session)
                                            }}
                                          ><MorphInline instant={skipMotion} morphKey={archiveTarget?.id === session.id ? "confirm" : "archive"}>{archiveTarget?.id === session.id ? <Check size={13} /> : <Archive size={13}/>}</MorphInline></IconButton>
                                        </span>
                                        <span className={`session-row__action session-row__action--more ${stylex.props(sidebarStyles.sessionRowMore).className ?? ''}`}>
                                          <IconButton size="small" className="session-row__more" xstyle={[sidebarStyles.rowIconButton]}
                                            aria-expanded={menuOpen} aria-controls={menuOpen ? menu.panelId : undefined} label={`Session options for ${session.title}`}
                                            onClick={() => menu.toggle(sessionKey)}>
                                            <DotsThree size={13} />
                                          </IconButton>
                                        </span>
                                        <AnimatePresence initial={false}>{menuOpen ? <SidebarRowMenu id={menu.panelId} key="session-menu" kind="session" label="Session options" instant={skipMotion}>
                                          {hasDraft && <ApexButton variant="quiet" compact icon={<Trash size={12} />} xstyle={sidebarLayoutStyles.menuActionButton}
                                            onClick={() => { menu.close(); discardComposerDraft(draftScope) }}>Discard draft</ApexButton>}
                                          {onPeekSession && <ApexButton variant="quiet" compact icon={<Eye size={12} />} xstyle={sidebarLayoutStyles.menuActionButton}
                                            onClick={() => { menu.close(); onPeekSession(session) }}>Peek in Right Dock</ApexButton>}
                                          <button type="button" onClick={() => { void copySessionUuid(session.id); menu.close() }}><Copy size={12}/> Copy session UUID</button>
                                          {onMentionSession && activeView === 'session' && activeSessionId !== session.id && !session.archived && session.depth === 0 ? (
                                            <ApexButton variant="quiet" compact icon={<At size={12} />} xstyle={sidebarLayoutStyles.menuActionButton}
                                              onClick={() => { menu.close(); onMentionSession(session) }}>
                                              Mention in current chat
                                            </ApexButton>
                                          ) : null}
                                          <button type="button" onClick={() => { setRenameTarget(session); setRenameValue(session.title); menu.close() }}><NotePencil size={12}/> Rename</button>
                                          {onOpenSessionInHarness && session.role !== 'coordinator' ? (() => {
                                            const sourceHarness: HarnessId = session.harness ?? (session.filePath.startsWith('native://') ? 'native' : 'pi')
                                            const targetHarness: HarnessId = sourceHarness === 'native' ? 'pi' : 'native'
                                            return (
                                              <ApexButton
                                                variant="quiet"
                                                compact
                                                icon={targetHarness === 'native' ? <Lightning size={12} /> : <Robot size={12} />}
                                                xstyle={sidebarLayoutStyles.menuActionButton}
                                                onClick={() => { menu.close(); onOpenSessionInHarness(session, targetHarness) }}
                                              >
                                                {targetHarness === 'native' ? 'Open in Native' : 'Open in Pi'}
                                              </ApexButton>
                                            )
                                          })() : null}
                                          {activeSessionId === session.id && onOpenSideConversation ? sideConversations?.map((side, index) => <button key={side.sessionFile} type="button" disabled={taskActionPending} onClick={() => { menu.close(); onOpenSideConversation(side.sessionFile) }}><ChatCircleDots size={12} /> Open side conversation {index + 1}</button>) : null}
                                        </SidebarRowMenu> : null}</AnimatePresence>
                                      </>
                                    )}
                                  </div>
                                  {sessionSpecialists?.length && onOpenSpecialist ? <SidebarSubagents session={session} specialists={sessionSpecialists} selected={isSelected} collapsed={subagentsCollapsed} openSpecialistId={isSelected ? openSpecialistId : null} onOpen={onOpenSpecialist} /> : null}
                                </SidebarPresenceRow>
                              )
                            })}
                            {projectSessions.length === 0 ? <SidebarPresenceRow key={`empty:${project.id}`} skipMotion={skipMotion}><button type="button" title={`New session in ${project.name}`} className={`session-row session-row--empty ${stylex.props(sidebarStyles.sessionRow, sidebarStyles.sessionRowEmpty).className ?? ""}`} onClick={() => { menu.close(); onNewSession(project) }}><NotePencil size={12} /> New session</button></SidebarPresenceRow> : null}
                          </AnimatePresence>
                          <AnimatePresence initial={false}>
                            {remaining > 0 ? <SidebarPresenceRow key="older-sessions" skipMotion={skipMotion}><button type="button" data-sidebar-item="" className={`session-row session-row--empty ${stylex.props(sidebarStyles.sessionRow, sidebarStyles.sessionRowEmpty).className ?? ""}`} onClick={() => (filtering ? setSearchLimits : setSessionLimits)((limits) => ({ ...limits, [project.id]: limit + SIDEBAR_SESSION_LIMIT }))}>{filtering ? `Show more matches (${remaining} remaining)` : `Show older sessions (${remaining})`}</button></SidebarPresenceRow> : null}
                          </AnimatePresence>
                        </ProjectSessionList>
                      ) : null}
                    </AnimatePresence>
                  </SidebarPresenceRow>
                )
              })}
            </AnimatePresence>
          </section>
        ))}
        <AnimatePresence initial={false}>
          {extraProjects > 0 ? (
            <SidebarPresenceRow key="more-projects" skipMotion={skipMotion}>
              <button type="button" data-sidebar-item="" {...stylex.props(sidebarLayoutStyles.projectToggle)}
                aria-expanded={expandedProjects} onClick={() => setExpandedProjects((value) => !value)}>
                <PickerCaret open={expandedProjects} instant={skipMotion}><CaretDown size={13} /></PickerCaret>
                <MorphInline instant={skipMotion} morphKey={String(expandedProjects)}>{expandedProjects ? 'Show fewer projects' : `Show ${extraProjects} more project${extraProjects === 1 ? '' : 's'}`}</MorphInline>
              </button>
            </SidebarPresenceRow>
          ) : null}
        </AnimatePresence>
      </motion.div>

      <AnimatePresence initial={false}>
        {removeTarget ? <Modal key="remove-project" title="Remove project" onClose={() => setRemoveTarget(null)} footer={<><ApexButton variant="quiet" onClick={() => setRemoveTarget(null)}>Cancel</ApexButton><ApexButton variant="danger" onClick={() => { const target = removeTarget; setRemoveTarget(null); onRemoveProject(target) }}>Remove</ApexButton></>}><p>Remove “{removeTarget.name}” from {HARNESS_PRODUCT_NAMES[activeHarness]}? The folder and saved sessions will not be deleted.</p></Modal> : null}
      </AnimatePresence>
      </motion.aside>
    </motion.div>
  )
}

export function areSidebarPropsEqual(previous: SidebarProps, next: SidebarProps): boolean {
  return previous.projects === next.projects
    && previous.sessions === next.sessions
    && previous.loading === next.loading
    && previous.activeProjectId === next.activeProjectId
    && previous.activeSessionId === next.activeSessionId
    && previous.activeView === next.activeView
    && previous.activeHarness === next.activeHarness
    && previous.sessionControls === next.sessionControls
    && previous.clearedAttention === next.clearedAttention
    && previous.liveBySession === next.liveBySession
    && previous.specialistRosters === next.specialistRosters
    && previous.openSpecialistId === next.openSpecialistId
    && previous.onOpenSpecialist === next.onOpenSpecialist
    && previous.onSelectProject === next.onSelectProject
    && previous.onSelectSession === next.onSelectSession
    && previous.onPeekSession === next.onPeekSession
    && previous.onMentionSession === next.onMentionSession
    && previous.onNewSession === next.onNewSession
    && previous.onAddProject === next.onAddProject
    && previous.onRemoveProject === next.onRemoveProject
    && previous.projectSortMode === next.projectSortMode
    && previous.onSetProjectSortMode === next.onSetProjectSortMode
    && previous.onTogglePinProject === next.onTogglePinProject
    && previous.onClose === next.onClose
    && previous.onRenameSession === next.onRenameSession
    && previous.onArchiveSession === next.onArchiveSession
    && previous.runtimeOwners === next.runtimeOwners
    && previous.onOpenSessionInHarness === next.onOpenSessionInHarness
    && previous.finishedSessions === next.finishedSessions
    && previous.taskActionPending === next.taskActionPending
    && previous.sideConversations === next.sideConversations
    && previous.onOpenSideConversation === next.onOpenSideConversation
    && previous.overlay === next.overlay
    && previous.instant === next.instant
    && previous.platform === next.platform
}

export const Sidebar = memo(SidebarView, areSidebarPropsEqual)

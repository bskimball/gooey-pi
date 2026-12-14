import { styles as responsiveLayoutStyles } from 'apex-ui/styles/responsive-layout.stylex';
import * as stylex from '@stylexjs/stylex'
import { TextInput } from '@astryxdesign/core/TextInput'
import { styles as sidebarStyles } from 'apex-ui/styles/sidebar.stylex'
import { styles as responsiveStyles } from 'apex-ui/styles/responsive.stylex'
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import { styles as workbenchStyles } from 'apex-ui/styles/workbench.stylex'
import { styles as taskWorkflowsStyles } from 'apex-ui/styles/task-workflows.stylex'
import {
  Archive,
  Stack,
  CalendarDots,
  CaretDown,
  CaretRight,
  Check,
  ChatCircleDots,
  Code,
  Copy,
  DotsThree,
  Folder,
  FolderPlus,
  FunnelSimple,
  Gauge,
  Lightning,
  MagnifyingGlass,
  NotePencil,
  Package,
  PushPin,
  Robot,
  SidebarLeft,
  Trash,
  X,
} from './icons'
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion, useIsPresent, type Variants } from 'motion/react'
import { PROJECT_SORT_MODES, type HarnessId, type ProjectRecord, type ProjectSortMode, type RuntimeOwnerView, type SessionRecord, type SideConversation, type SpecialistRosterEntry, type WorkspaceView } from '@/types/api'
import { formatRelative } from '@/lib/data'
import { HARNESS_PRODUCT_NAMES } from '@/lib/harness'
import { compareByLastUserMessage, sessionGroup, sessionNeedsAttention, sidebarLibrary } from '@/lib/session-discovery'
import { navigateSidebar } from './sidebar-navigation'
import { useI18n, type MessageKey } from '@/lib/i18n'
import { shortcutLabel } from '@/lib/platform-shortcuts'
import { isSessionRunning, isSessionWaiting } from '@/app/session-attention'
import type { SessionLiveMap } from '@/app/session-live'
import type { SessionLive } from '@/app/sessionLiveMachine'
import { ApexButton, EmptyState, IconButton, Modal, Segmented, useFocusTrap } from './ui'
import { prefersInstantMotion, useInstantMotion } from './ContentMotion'
import { ProjectSessionList, SidebarPresenceRow, SidebarRowMenu, SidebarSelectionMark, SIDEBAR_SELECTION_TRANSITION } from './SidebarMotion'
import { SessionStatusGlyph, SidebarAttentionGroups, WorkingDot } from './SidebarAttention'
import type { SpecialistRosters } from '@/hooks/useSpecialistRosters'
import { SidebarSubagents, sidebarSubagentRows } from './SidebarSubagents'

const sidebarLayoutStyles = stylex.create({
  titleActions: { display: 'flex', alignItems: 'center', gap: 4, minWidth: 0, flexGrow: 1, justifyContent: 'flex-end' },
  inlineTitleActions: { display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 },
  collapsedTitlebar: { height: 0, flexBasis: 0, overflow: 'hidden' },
  topPrimary: { paddingTop: 8 },
  harnessSwitcher: { display: 'grid', width: '100%' },
  harnessFooter: {
    flexShrink: 0,
    paddingTop: 6,
    paddingBottom: 10,
    paddingInline: 10,
  },
  searchRow: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 },
  searchField: { flexGrow: 1, flexShrink: 1, minWidth: 0 },
  searchControl: { paddingInline: 0, backgroundColor: 'transparent', borderWidth: 0, boxShadow: 'none' },
  instantDestination: { '::before': { transition: 'none' } },
  nativeDestinations: {
    gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
    '::before': { width: 'calc((100% - 4px) / 4)' },
  },
  quotaSelected: { '--i': '4' },
  navCountUrgent: {
    color: 'var(--warning)',
    backgroundColor: 'var(--warning-soft)',
    borderTopColor: 'color-mix(in srgb, var(--warning) 30%, transparent)',
    borderRightColor: 'color-mix(in srgb, var(--warning) 30%, transparent)',
    borderBottomColor: 'color-mix(in srgb, var(--warning) 30%, transparent)',
    borderLeftColor: 'color-mix(in srgb, var(--warning) 30%, transparent)',
  },
  windowsOverlayTitlebar: { columnGap: 2 },
  projectToggle: {
    display: 'flex', alignItems: 'center', gap: 7, width: '100%', minHeight: 32,
    paddingInline: 8, borderRadius: 'var(--radius-sm)', borderWidth: 0,
    fontSize: 'var(--fs-meta)', fontWeight: 500,
    color: { default: 'var(--text-secondary)', ':hover': 'var(--text)' },
    backgroundColor: { default: 'transparent', ':hover': 'var(--surface-hover)' },
    cursor: 'pointer',
  },
  expanded: { transform: 'rotate(180deg)' },
  count: { fontVariantNumeric: 'tabular-nums', letterSpacing: 0 },
  dockedFrame: {
    height: '100%',
    flexGrow: 0,
    flexShrink: 0,
    minWidth: 0,
    minHeight: 0,
  },
  overlayFrame: {
    display: 'contents',
  },
  inlineRenameForm: {
    flex: '1 1 auto',
    minWidth: 0,
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    paddingTop: 2,
    paddingBottom: 2,
    paddingLeft: 8,
    paddingRight: 4,
  },
  inlineRenameInput: {
    flex: '1 1 auto',
    minWidth: 0,
    height: 24,
    paddingTop: 0,
    paddingBottom: 0,
    paddingLeft: 6,
    paddingRight: 6,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'var(--apex)',
    borderRadius: 'var(--radius-sm)',
    backgroundColor: 'var(--surface-raised)',
    color: 'var(--text)',
    fontSize: 'var(--fs-ui)',
    fontFamily: 'inherit',
    outline: 'none',
  },
  inlineRenameAction: {
    flexShrink: 0,
    width: 22,
    height: 22,
    display: 'inline-grid',
    placeItems: 'center',
    borderRadius: 'var(--radius-sm)',
    borderWidth: 0,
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
const HARNESS_SWITCHER_OPTIONS: Array<{ value: HarnessId; label: string }> = [
  { value: 'pi', label: 'Pi' },
  { value: 'native', label: 'Native' },
]

export interface SidebarProps {
  projects: ProjectRecord[]
  sessions: SessionRecord[]
  loading?: boolean
  activeProjectId?: string
  activeSessionId?: string
  activeView: WorkspaceView
  activeHarness?: HarnessId
  onSwitchHarness?(harness: HarnessId): void
  activityAlertCount?: number
  activityAlertUrgent?: boolean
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
  onNavigate(view: WorkspaceView): void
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
  onContinueInVsCode?(session: SessionRecord): void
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
const SIDEBAR_DOCK_TRANSITION = { duration: 0.22, ease: [0.32, 0.72, 0, 1] } as const
const SIDEBAR_OPACITY_TRANSITION = { duration: 0.14, ease: [0.23, 1, 0.32, 1] } as const

function SidebarView({ projects, sessions, loading = false, activeProjectId, activeSessionId, activeView, activeHarness = 'pi', onSwitchHarness, activityAlertCount = 0, activityAlertUrgent = false, clearedAttention = {}, liveBySession = NO_LIVE, specialistRosters = NO_ROSTERS, openSpecialistId = null, onOpenSpecialist, onSelectProject, onSelectSession, onNavigate, onNewSession, onAddProject, onRemoveProject, projectSortMode = 'recent', onSetProjectSortMode = () => undefined, onTogglePinProject = () => undefined, onClose, onRenameSession, onArchiveSession, runtimeOwners, onContinueInVsCode, onOpenSessionInHarness, finishedSessions, taskActionPending, sideConversations, onOpenSideConversation, overlay = false, instant = false, platform = 'darwin' }: SidebarProps) {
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
          : { width: SIDEBAR_DOCK_TRANSITION, overflow: { duration: 0 } },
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
          : { x: SIDEBAR_DOCK_TRANSITION, opacity: SIDEBAR_OPACITY_TRANSITION },
      }
    },
  }), [skipMotion])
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
  const [projectMenu, setProjectMenu] = useState<string | null>(null)
  const [projectSortMenuOpen, setProjectSortMenuOpen] = useState(false)
  const [sessionMenu, setSessionMenu] = useState<string | null>(null)
  const [renameTarget, setRenameTarget] = useState<SessionRecord | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const renameInputRef = useRef<HTMLInputElement>(null)
  const renameActionRef = useRef(false)
  const [archiveTarget, setArchiveTarget] = useState<SessionRecord | null>(null)
  const [removeTarget, setRemoveTarget] = useState<ProjectRecord | null>(null)
  const sidebarRef = useFocusTrap<HTMLElement>(overlay && isPresent, () => {
    if (projectMenu || sessionMenu || projectSortMenuOpen || archiveTarget || renameTarget) return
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
    setSessionMenu(null)
    if (query) clearSearch()
    if (projectId) revealProject(projectId)
    onSelectSession(session)
  }
  const sidebarShortcut = shortcutLabel(platform, ['Primary', 'B'])
  useEffect(() => {
    if (!projectMenu) return
    const dismiss = (event: PointerEvent) => { if (!(event.target instanceof Element) || !event.target.closest('.project-group')) setProjectMenu(null) }
    const dismissOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); setProjectMenu(null) } }
    document.addEventListener('pointerdown', dismiss, true); document.addEventListener('keydown', dismissOnEscape, true)
    return () => { document.removeEventListener('pointerdown', dismiss, true); document.removeEventListener('keydown', dismissOnEscape, true) }
  }, [projectMenu])
  useEffect(() => {
    if (!projectSortMenuOpen) return
    const dismiss = (event: PointerEvent) => { if (!(event.target instanceof Element) || !event.target.closest('.sidebar__sort-menu, .sidebar__sort-toggle')) setProjectSortMenuOpen(false) }
    const dismissOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); setProjectSortMenuOpen(false) } }
    document.addEventListener('pointerdown', dismiss, true); document.addEventListener('keydown', dismissOnEscape, true)
    return () => { document.removeEventListener('pointerdown', dismiss, true); document.removeEventListener('keydown', dismissOnEscape, true) }
  }, [projectSortMenuOpen])
  useEffect(() => {
    if (!sessionMenu) return
    const dismiss = (event: PointerEvent) => { if (!(event.target instanceof Element) || !event.target.closest('.session-row-wrap')) setSessionMenu(null) }
    const dismissOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); setSessionMenu(null) } }
    document.addEventListener('pointerdown', dismiss, true); document.addEventListener('keydown', dismissOnEscape, true)
    return () => { document.removeEventListener('pointerdown', dismiss, true); document.removeEventListener('keydown', dismissOnEscape, true) }
  }, [sessionMenu])
  useEffect(() => {
    if (!archiveTarget) return
    const dismiss = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest('[data-archive-confirming="true"]')) setArchiveTarget(null)
    }
    const dismissOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); setArchiveTarget(null) } }
    document.addEventListener('pointerdown', dismiss, true); document.addEventListener('keydown', dismissOnEscape, true)
    return () => { document.removeEventListener('pointerdown', dismiss, true); document.removeEventListener('keydown', dismissOnEscape, true) }
  }, [archiveTarget])
  const normalized = query.trim().toLowerCase()
  useLayoutEffect(() => {
    // Enter opens the first match. Don't leave it offscreen after browsing a long project list.
    if (normalized && scrollRef.current) scrollRef.current.scrollTop = 0
  }, [normalized])
  const { projectSections, matchingSessions, resultCount, extraProjects } = useMemo(() => sidebarLibrary({
    projects, sessionsByProject, query: normalized, sort: projectSortMode, activeProjectId, expanded: expandedProjects,
  }), [projects, sessionsByProject, normalized, projectSortMode, activeProjectId, expandedProjects])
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
        className={`sidebar ${stylex.props(sidebarStyles.sidebar, [responsiveStyles.sidebar, responsiveLayoutStyles.sidebar]).className ?? ""}`}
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
      {(() => {
        const showNewSession = activeView !== 'session' && projects.length > 0
        const collapseTitlebar = !overlay && platform !== 'darwin'
        const newSessionButton = showNewSession ? (
          <IconButton className={stylex.props(baseStyles.noDrag).className} label={`New session (${shortcutLabel(platform, ['Primary', 'N'])})`} onClick={() => onNewSession()}><NotePencil size={16} /></IconButton>
        ) : null
        return (
          <>
            <div className={`sidebar__titlebar drag-region ${stylex.props(baseStyles.dragRegion, sidebarStyles.sidebarTitlebar, overlay && platform === 'win32' && sidebarLayoutStyles.windowsOverlayTitlebar, collapseTitlebar && sidebarLayoutStyles.collapsedTitlebar).className ?? ""}`}>
              <div className={`traffic-light-clearance ${stylex.props(workbenchStyles.trafficLightClearance).className ?? ""}`} aria-hidden="true" />
              {/* Compact navigation also provides a close button within its focus trap. */}
              {overlay ? <IconButton className={`sidebar__toggle no-drag ${stylex.props(baseStyles.noDrag).className}`}  label={`Hide sidebar (${sidebarShortcut})`} onClick={onClose}><SidebarLeft size={16} /></IconButton> : null}
              {!collapseTitlebar ? (
                <div className={`sidebar__title-actions ${stylex.props(sidebarLayoutStyles.titleActions).className ?? ''}`}>
                  {newSessionButton}
                </div>
              ) : null}
            </div>

            <nav className={`sidebar__primary ${stylex.props(sidebarStyles.sidebarPrimary, collapseTitlebar && sidebarLayoutStyles.topPrimary).className ?? ""}`} aria-label="Primary">
              <div {...stylex.props(sidebarLayoutStyles.searchRow)}>
                <div className={`sidebar-search ${stylex.props(sidebarStyles.sidebarSearch, sidebarLayoutStyles.searchField).className ?? ""}`}>
                  <MagnifyingGlass size={13} />
                  <TextInput id="session-search" ref={searchRef} value={query}
                    size="sm" label="Search projects and sessions" isLabelHidden
                    containerXstyle={sidebarLayoutStyles.searchField} controlXstyle={sidebarLayoutStyles.searchControl} controlClassName="text-input--embedded"
                    onChange={(value) => { setQuery(value); setSearchLimits({}) }}
                    placeholder="Search projects and sessions" aria-label="Search projects and sessions"
                    aria-description="Use the arrow keys to browse results and Enter to open. Escape clears the search." />
                  {query ? <IconButton size="small" label="Clear search" onClick={clearSearch}><X size={12} /></IconButton> : null}
                </div>
                {collapseTitlebar && newSessionButton ? (
                  <div className={`sidebar__title-actions ${stylex.props(sidebarLayoutStyles.inlineTitleActions).className ?? ''}`}>
                    {newSessionButton}
                  </div>
                ) : null}
              </div>
              <div className={`sidebar__destinations ${stylex.props(sidebarStyles.sidebarDestinations, activeHarness === 'native' && sidebarLayoutStyles.nativeDestinations, skipEnter && sidebarLayoutStyles.instantDestination, activeHarness !== 'native' && activeView === 'quota' && sidebarLayoutStyles.quotaSelected).className ?? ""}`}>
                <button type="button" title={t('nav.projects')} aria-current={activeView === 'projects' ? 'page' : undefined} className={`${activeView === 'projects' ? 'is-active' : ''} ${stylex.props(sidebarStyles.destinationButton).className ?? ""}`} onClick={() => onNavigate('projects')}><Folder size={16} /><span className={`sr-only ${stylex.props(baseStyles.srOnly).className ?? ""}`}>{t('nav.projects')}</span></button>
                <button type="button" title={t('nav.activity')} aria-current={activeView === 'activity' ? 'page' : undefined} className={`${activeView === 'activity' ? 'is-active' : ''} ${stylex.props(sidebarStyles.destinationButton).className ?? ""}`} onClick={() => onNavigate('activity')}>
                  <Stack size={16} />
                  {activityAlertCount > 0 ? (
                    <span
                      className={`nav-count ${activityAlertUrgent ? 'nav-count--urgent' : ''} ${stylex.props(sidebarStyles.navCount, activityAlertUrgent && sidebarLayoutStyles.navCountUrgent).className ?? ""}`}
                      aria-label={`${activityAlertCount} unread Chief of Staff ${activityAlertCount === 1 ? 'alert' : 'alerts'}`}
                    >
                      {activityAlertCount > 99 ? '99+' : activityAlertCount}
                    </span>
                  ) : null}
                  <span className={`sr-only ${stylex.props(baseStyles.srOnly).className ?? ""}`}>{t('nav.activity')}</span>
                </button>
                {activeHarness !== 'native' ? (
                  <button type="button" title={t('nav.scheduled')} aria-current={activeView === 'scheduled' ? 'page' : undefined} className={`${activeView === 'scheduled' ? 'is-active' : ''} ${stylex.props(sidebarStyles.destinationButton).className ?? ""}`} onClick={() => onNavigate('scheduled')}><CalendarDots size={16} /><span className={`sr-only ${stylex.props(baseStyles.srOnly).className ?? ""}`}>{t('nav.scheduled')}</span></button>
                ) : null}
                <button type="button" title={activeHarness === 'native' ? 'Skills & MCP' : t('nav.capabilities')} aria-current={activeView === 'plugins' ? 'page' : undefined} className={`${activeView === 'plugins' ? 'is-active' : ''} ${stylex.props(sidebarStyles.destinationButton).className ?? ""}`} onClick={() => onNavigate('plugins')}><Package size={16} /><span className={`sr-only ${stylex.props(baseStyles.srOnly).className ?? ""}`}>{activeHarness === 'native' ? 'Skills & MCP' : t('nav.capabilities')}</span></button>
                <button type="button" title={t('nav.quota')} aria-current={activeView === 'quota' ? 'page' : undefined} className={`${activeView === 'quota' ? 'is-active' : ''} ${stylex.props(sidebarStyles.destinationButton).className ?? ""}`} onClick={() => onNavigate('quota')}><Gauge size={16} /><span className={`sr-only ${stylex.props(baseStyles.srOnly).className ?? ""}`}>{t('nav.quota')}</span></button>
              </div>
            </nav>
          </>
        )
      })()}

      <motion.div ref={scrollRef} layoutScroll className={`sidebar__scroll scroll-area ${stylex.props(baseStyles.scrollArea, sidebarStyles.sidebarScroll).className ?? ""}`}>
        {normalized ? null : (
          <SidebarAttentionGroups
            instant={instant}
            attention={attentionSessions}
            running={runningSessions}
            liveBySession={liveBySession}
            specialistRosters={specialistRosters}
            projects={projects}
            activeSessionId={activeSessionId}
            activeView={activeView}
            onOpenSession={openSession}
          />
        )}
        <div className={`sidebar__section-heading ${stylex.props(sidebarStyles.sidebarSectionHeading).className ?? ""}`}>
          <span>{normalized ? 'Results' : 'Projects'}</span>
          {normalized ? <span role="status" aria-label="Search results" {...stylex.props(sidebarLayoutStyles.count)}>{resultCount}</span> : null}
          <span className={`sidebar__section-heading-actions ${stylex.props(sidebarStyles.sidebarSectionHeadingActions).className ?? ""}`}>{!normalized ? <IconButton size="small" label="Collapse all projects" onClick={() => { setProjectMenu(null); setCollapsed(Object.fromEntries(projects.map((project) => [project.id, true]))) }}><CaretRight size={13} /></IconButton> : null}<IconButton xstyle={[(projectSortMode !== 'recent') && sidebarStyles.sidebarSortToggleIsSorted]} size="small" className={`sidebar__sort-toggle ${projectSortMode !== 'recent' ? 'is-sorted' : ''}`} aria-haspopup="menu" aria-expanded={projectSortMenuOpen} label={t('projects.sort')} onClick={() => setProjectSortMenuOpen((open) => !open)}><FunnelSimple size={13} /></IconButton><IconButton size="small" label="Add project" onClick={onAddProject}><FolderPlus size={13} /></IconButton><AnimatePresence initial={false}>{projectSortMenuOpen ? <motion.div key="sort-menu" className={`sidebar__sort-menu ${stylex.props(sidebarStyles.sidebarSortMenu).className ?? ""}`} role="menu" aria-label={t('projects.sort.menu')} style={{ transformOrigin: 'top right' }} initial={skipMotion ? false : { opacity: 0, scale: 0.96, y: -2 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={skipMotion ? undefined : { opacity: 0, scale: 0.96, y: -2, transition: { duration: 0.1, ease: [0.2, 0, 0, 1] } }} transition={skipMotion ? { duration: 0 } : { duration: 0.14, ease: [0.23, 1, 0.32, 1] }}><div className={`sidebar-menu__label ${stylex.props(sidebarStyles.sidebarMenuLabel).className ?? ""}`} aria-hidden="true">{t('projects.sort.menu')}</div>{PROJECT_SORT_MODES.map((mode) => <button key={mode} type="button" role="menuitemradio" aria-checked={projectSortMode === mode} className={projectSortMode === mode ? 'is-active' : ''} onClick={() => { setProjectSortMenuOpen(false); onSetProjectSortMode(mode) }}>{t(PROJECT_SORT_LABEL_KEYS[mode])}{projectSortMode === mode ? <Check size={12} aria-hidden="true" /> : null}</button>)}</motion.div> : null}</AnimatePresence></span></div>
        {loading ? <div className="compact-state" role="status"><EmptyState title="Loading sessions…">{null}</EmptyState></div> : null}
        {!loading && resultCount === 0 ? <div className="compact-state"><EmptyState title={normalized ? 'No matching projects or sessions' : 'No projects yet'}>{null}</EmptyState></div> : null}
        {sections.map((section) => (
          <section key={section.id} className="sidebar__project-section" aria-label={section.label} data-matches={section.id === 'session-matches' || undefined}>
            {sections.length > 1 ? <h2 className={`sidebar__group-heading ${stylex.props(sidebarStyles.sidebarGroupHeading).className ?? ""}`}>{section.label}</h2> : null}
            {section.projects.map((project, projectIndex) => {
              const allSessions = sessionsByProject.get(project.id) ?? []
              const projectSessions = normalized ? matchingSessions.get(project.id) ?? [] : allSessions
              const isCollapsed = normalized ? section.id === 'project-matches' : collapsed[project.id] ?? true
              const limit = (normalized ? searchLimits : sessionLimits)[project.id] ?? SIDEBAR_SESSION_LIMIT
              const visibleSessions = normalized ? projectSessions.slice(0, limit) : boundedSidebarSessions(projectSessions, {
                limit,
                include: (session) => session.id === activeSessionId || isRunning(session) || needsAttention(session),
              })
              const remaining = projectSessions.length - visibleSessions.length
              const running = allSessions.some((session) => isRunning(session))
              const attentionCount = allSessions.filter(needsAttention).length
              const rowId = `${section.id}:${project.id}`
              return (
                <motion.div layout={skipEnter || normalized ? false : 'position'} layoutDependency={projectIndex} transition={{ layout: SIDEBAR_SELECTION_TRANSITION }} className={`project-group ${stylex.props(sidebarStyles.projectGroup).className ?? ""}`} key={project.id}>
                  <div
                    className={[`project-row ${activeProjectId === project.id && activeView === 'session' ? 'is-selected' : ''} ${projectMenu === rowId ? 'is-menu-open' : ''}`, stylex.props(sidebarStyles.projectRow, (projectMenu === rowId) && sidebarStyles.projectRowIsMenuOpen).className].filter(Boolean).join(' ')}
                    onContextMenu={(event) => { event.preventDefault(); setProjectMenu(rowId) }}
                  >
                    {!normalized ? <button className={`project-row__collapse ${stylex.props(sidebarStyles.projectRowCollapse).className ?? ""}`} type="button" aria-expanded={!isCollapsed} aria-label={`${isCollapsed ? 'Expand' : 'Collapse'} ${project.name}`} title={`${isCollapsed ? 'Expand' : 'Collapse'} ${project.name}`} onClick={() => { setProjectMenu(null); setCollapsed((value) => ({ ...value, [project.id]: !isCollapsed })) }}>
                      <CaretDown size={12} />
                    </button> : null}
                    <button data-sidebar-item={section.id === 'session-matches' ? undefined : 'project'} className={`project-row__main ${stylex.props(sidebarStyles.projectRowMain).className ?? ""}`} type="button" onClick={() => { setProjectMenu(null); if (query) clearSearch(); revealProject(project.id); onSelectProject(project) }} title={project.path}>
                      <span>{project.name}</span>
                    </button>
                    <IconButton size="small" className="project-row__more row-action" xstyle={sidebarStyles.rowAction} label={`Manage project ${project.name}`} aria-haspopup="menu" aria-expanded={projectMenu === rowId} onClick={() => setProjectMenu((current) => current === rowId ? null : rowId)}><DotsThree size={14} /></IconButton>
                    <IconButton xstyle={[sidebarStyles.rowAction, sidebarStyles.projectRowNewSession]} size="small" className="project-row__new-session row-action" label={`New session in ${project.name}`} onClick={() => { setProjectMenu(null); onNewSession(project) }}><NotePencil size={13} /></IconButton>
                    {running ? <span className={`project-working ${stylex.props(sidebarStyles.projectWorking).className ?? ""}`} role="img" aria-label="Agent working" title="Agent working"><WorkingDot /></span> : null}
                    {attentionCount ? <span className={`project-attention ${stylex.props(sidebarStyles.projectAttention).className ?? ""}`} role="img" aria-label={`${attentionCount} sessions need attention`} title={`${attentionCount} sessions need attention`}>{attentionCount}</span> : null}
                    {project.pinned ? <PushPin className={`project-row__pin ${stylex.props(sidebarStyles.projectRowPin).className ?? ""}`} size={11} /> : null}
                    <AnimatePresence initial={false}>{projectMenu === rowId ? <SidebarRowMenu key="project-menu" kind="project" label={`Project options for ${project.name}`} instant={skipEnter}>
                      {!project.inferred ? <button type="button" role="menuitem" onClick={() => { setProjectMenu(null); onTogglePinProject(project) }}><PushPin size={12} /> {t(project.pinned ? 'projects.unpin' : 'projects.pin')}</button> : null}
                      <button type="button" role="menuitem" className="is-danger" onClick={() => { setProjectMenu(null); setRemoveTarget(project) }}><Trash size={12} /> Remove project</button>
                    </SidebarRowMenu> : null}</AnimatePresence>
                  </div>
                  <AnimatePresence initial={false}>
                    {!isCollapsed ? (
                      <ProjectSessionList key="session-list" instant={skipEnter}>
                        <AnimatePresence initial={false}>
                          {visibleSessions.map((session, index) => {
                            const isSelected = activeSessionId === session.id && activeView === 'session'
                            const hasAttn = needsAttention(session)
                            const sessionSpecialists = specialistRosters[session.filePath]
                            const sessionRunning = isRunning(session)
                            const effectiveStatus = sessionRunning ? 'running' : liveBySession[session.filePath]?.pendingQuestion ? 'waiting' : session.status
                            const hasSubagents = Boolean(sessionSpecialists?.length && onOpenSpecialist && sidebarSubagentRows(sessionSpecialists, isSelected).shown.length > 0)
                            const subagentsCollapsed = Boolean(collapsedSubagents[session.id])
                            const menuOpen = sessionMenu === session.id
                            return (
                              <SidebarPresenceRow key={session.id} index={index} skipMotion={skipMotion || Boolean(normalized)} menuOpen={menuOpen}>
                                <div className={[`session-row-wrap session-row-wrap--${effectiveStatus} ${hasAttn ? 'has-attention' : ''} ${isSelected ? 'is-selected' : ''} ${menuOpen ? 'is-menu-open' : ''}`, stylex.props(sidebarStyles.sessionRowWrap, menuOpen && sidebarStyles.sessionRowWrapIsMenuOpen, isSelected && sidebarStyles.sessionRowWrapIsSelected).className].filter(Boolean).join(' ')}>
                                  {isSelected ? <SidebarSelectionMark scope={`${selectionScope}-${section.id}-session`} instant={skipEnter} /> : null}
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
                                    <form
                                      className={`session-row__rename ${stylex.props(sidebarLayoutStyles.inlineRenameForm).className ?? ""}`}
                                      onSubmit={(event) => {
                                        event.preventDefault()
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
                                        onKeyDown={(event) => {
                                          if (event.key === 'Escape') {
                                            event.preventDefault()
                                            cancelInlineRename()
                                          }
                                        }}
                                        onBlur={() => {
                                          if (renameActionRef.current) {
                                            renameActionRef.current = false
                                            return
                                          }
                                          commitInlineRename()
                                        }}
                                      />
                                      <IconButton
                                        type="submit" size="small" label="Save session name"
                                        disabled={!renameValue.trim()}
                                        xstyle={sidebarLayoutStyles.inlineRenameAction}
                                        onMouseDown={() => { renameActionRef.current = true }}
                                      >
                                        <Check size={12} />
                                      </IconButton>
                                      <IconButton
                                        size="small" label="Cancel rename"
                                        xstyle={sidebarLayoutStyles.inlineRenameAction}
                                        onMouseDown={() => { renameActionRef.current = true }}
                                        onClick={cancelInlineRename}
                                      >
                                        <X size={12} />
                                      </IconButton>
                                    </form>
                                  ) : (
                                    <>
                                      <button type="button" data-sidebar-item="session" title={session.title} aria-current={isSelected ? 'page' : undefined} className={`session-row ${stylex.props(sidebarStyles.sessionRow, hasSubagents && sidebarStyles.sessionRowHasSubagents).className ?? ""}`} onClick={() => openSession(session, project.id)} onContextMenu={(event) => { event.preventDefault(); setSessionMenu(session.id) }}>
                                        <span className={`sr-only ${stylex.props(baseStyles.srOnly).className ?? ""}`}>{statusLabel[effectiveStatus]}: </span>
                                        <span className={`session-row__text ${stylex.props(sidebarStyles.sessionRowText).className ?? ""}`}><span className={`session-row__title ${stylex.props(sidebarStyles.sessionRowTitle).className ?? ""}`}>{session.title}{finishedSessions?.has(session.filePath) ? <span className={`task-finished-badge ${stylex.props(taskWorkflowsStyles.taskFinishedBadge).className ?? ""}`}>Finished</span> : null}</span><span className={`session-row__meta ${stylex.props(sidebarStyles.sessionRowMeta).className ?? ""}`} title={formatRelative(session.updatedAt)}>{sessionRowMeta(session, runtimeOwners?.get(session.filePath), liveBySession[session.filePath], sessionSpecialists)}</span></span>
                                        <SessionStatusGlyph session={session} attention={hasAttn} live={liveBySession[session.filePath]} specialists={sessionSpecialists} />
                                      </button>
                                      <span className={`session-row__action session-row__action--archive ${archiveTarget?.id === session.id ? 'is-confirming' : ''} ${stylex.props(sidebarStyles.sessionRowArchive).className ?? ''}`}>
                                        <IconButton size="small"
                                          className={`session-row__archive ${archiveTarget?.id === session.id ? 'is-confirming' : ''}`}
                                          xstyle={[sidebarStyles.rowIconButton, archiveTarget?.id === session.id && sidebarStyles.sessionRowArchiveIsConfirming]}
                                          label={archiveTarget?.id === session.id ? `Confirm archive ${session.title}` : `Archive ${session.title}`}
                                          data-archive-confirming={archiveTarget?.id === session.id}
                                          onClick={() => {
                                            setSessionMenu(null)
                                            if (archiveTarget?.id !== session.id) { setArchiveTarget(session); return }
                                            setArchiveTarget(null)
                                            void onArchiveSession(session)
                                          }}
                                        >{archiveTarget?.id === session.id ? <Check size={13} /> : <Archive size={13}/>}</IconButton>
                                      </span>
                                      <span className={`session-row__action session-row__action--more ${stylex.props(sidebarStyles.sessionRowMore).className ?? ''}`}>
                                        <IconButton size="small" className="session-row__more" xstyle={[sidebarStyles.rowIconButton]}
                                          aria-expanded={menuOpen} label={`Session options for ${session.title}`}
                                          onClick={() => setSessionMenu((current) => current === session.id ? null : session.id)}>
                                          <DotsThree size={13} />
                                        </IconButton>
                                      </span>
                                      <AnimatePresence initial={false}>{menuOpen ? <SidebarRowMenu key="session-menu" kind="session" label="Session options" instant={skipEnter}>
                                        <button type="button" onClick={() => { void copySessionUuid(session.id); setSessionMenu(null) }}><Copy size={12}/> Copy session UUID</button>
                                        <button type="button" onClick={() => { setRenameTarget(session); setRenameValue(session.title); setSessionMenu(null) }}><NotePencil size={12}/> Rename</button>
                                        {onOpenSessionInHarness && session.role !== 'coordinator' ? (() => {
                                          const sourceHarness: HarnessId = session.harness ?? (session.filePath.startsWith('native://') ? 'native' : 'pi')
                                          const targetHarness: HarnessId = sourceHarness === 'native' ? 'pi' : 'native'
                                          return (
                                            <ApexButton
                                              variant="quiet"
                                              compact
                                              icon={targetHarness === 'native' ? <Lightning size={12} /> : <Robot size={12} />}
                                              xstyle={sidebarLayoutStyles.menuActionButton}
                                              onClick={() => { setSessionMenu(null); onOpenSessionInHarness(session, targetHarness) }}
                                            >
                                              {targetHarness === 'native' ? 'Open in Native' : 'Open in Pi'}
                                            </ApexButton>
                                          )
                                        })() : null}
                                        {onContinueInVsCode && !session.filePath.startsWith('native://') && session.harness !== 'native' && !runtimeOwners?.has(session.filePath) ? <button
                                          type="button"
                                          disabled={sessionRunning || effectiveStatus === 'waiting'}
                                          title={sessionRunning || effectiveStatus === 'waiting' ? 'Stop the current run before continuing in VS Code.' : 'Move this session to VS Code. You can close Desktop afterward.'}
                                          onClick={() => { setSessionMenu(null); onContinueInVsCode(session) }}
                                        ><Code size={12}/> Continue in VS Code</button> : null}
                                        {activeSessionId === session.id && onOpenSideConversation ? sideConversations?.map((side, index) => <button key={side.sessionFile} type="button" disabled={taskActionPending} onClick={() => { setSessionMenu(null); onOpenSideConversation(side.sessionFile) }}><ChatCircleDots size={12} /> Open side conversation {index + 1}</button>) : null}
                                      </SidebarRowMenu> : null}</AnimatePresence>
                                    </>
                                  )}
                                </div>
                                {sessionSpecialists?.length && onOpenSpecialist ? <SidebarSubagents session={session} specialists={sessionSpecialists} selected={isSelected} collapsed={subagentsCollapsed} openSpecialistId={isSelected ? openSpecialistId : null} onOpen={onOpenSpecialist} /> : null}
                              </SidebarPresenceRow>
                            )
                          })}
                          {projectSessions.length === 0 ? <SidebarPresenceRow key={`empty:${project.id}`} skipMotion={skipMotion}><button type="button" title={`New session in ${project.name}`} className={`session-row session-row--empty ${stylex.props(sidebarStyles.sessionRow, sidebarStyles.sessionRowEmpty).className ?? ""}`} onClick={() => { setProjectMenu(null); onNewSession(project) }}><NotePencil size={12} /> New session</button></SidebarPresenceRow> : null}
                        </AnimatePresence>
                        {remaining > 0 ? <button type="button" data-sidebar-item="" className={`session-row session-row--empty ${stylex.props(sidebarStyles.sessionRow, sidebarStyles.sessionRowEmpty).className ?? ""}`} onClick={() => (normalized ? setSearchLimits : setSessionLimits)((limits) => ({ ...limits, [project.id]: limit + SIDEBAR_SESSION_LIMIT }))}>{normalized ? `Show more matches (${remaining} remaining)` : `Show older sessions (${remaining})`}</button> : null}
                      </ProjectSessionList>
                    ) : null}
                  </AnimatePresence>
                </motion.div>
              )
            })}
          </section>
        ))}
        {extraProjects > 0 ? (
          <button type="button" data-sidebar-item="" {...stylex.props(sidebarLayoutStyles.projectToggle)}
            aria-expanded={expandedProjects} onClick={() => setExpandedProjects((value) => !value)}>
            <CaretDown size={13} {...stylex.props(expandedProjects && sidebarLayoutStyles.expanded)} />
            {expandedProjects ? 'Show fewer projects' : `Show ${extraProjects} more project${extraProjects === 1 ? '' : 's'}`}
          </button>
        ) : null}
      </motion.div>

      {onSwitchHarness ? (
        <div className={`sidebar__footer ${stylex.props(sidebarLayoutStyles.harnessFooter).className ?? ''}`}>
          <div {...stylex.props(sidebarLayoutStyles.harnessSwitcher)}>
            <Segmented<HarnessId>
              label="Workspace harness"
              value={activeHarness}
              options={HARNESS_SWITCHER_OPTIONS}
              onChange={onSwitchHarness}
            />
          </div>
        </div>
      ) : null}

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
    && previous.onSwitchHarness === next.onSwitchHarness
    && previous.activityAlertCount === next.activityAlertCount
    && previous.activityAlertUrgent === next.activityAlertUrgent
    && previous.clearedAttention === next.clearedAttention
    && previous.liveBySession === next.liveBySession
    && previous.specialistRosters === next.specialistRosters
    && previous.openSpecialistId === next.openSpecialistId
    && previous.onOpenSpecialist === next.onOpenSpecialist
    && previous.onSelectProject === next.onSelectProject
    && previous.onSelectSession === next.onSelectSession
    && previous.onNavigate === next.onNavigate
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
    && previous.onContinueInVsCode === next.onContinueInVsCode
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

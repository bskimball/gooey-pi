import { flushSync } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import {
  foldRightDockColumns,
  getSpecialistIdFromDockTab,
  isSpecialistDockTabId,
  isStaticRightDockTabId,
  makeSpecialistDockTabId,
  type RightDockTabId,
} from 'apex-core/right-dock-layout'
import { getVisibleRightDockTabs } from '@/hooks/rightDockMachine'
import { useRightDock } from '@/hooks/useRightDock'
import { styles as responsiveLayoutStyles } from 'apex-ui/styles/responsive-layout.stylex';
import * as stylex from '@stylexjs/stylex'
import { styles as pagesStyles } from 'apex-ui/styles/pages.stylex'
import { styles as responsiveStyles } from 'apex-ui/styles/responsive.stylex'
import { styles as workbenchStyles } from 'apex-ui/styles/workbench.stylex'
import { createRef, lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'
import { PanelScrim } from '@/components/PanelScrim'
import { AnimatePresence, MotionConfig } from 'motion/react'
import type { CSSProperties, Dispatch, SetStateAction } from 'react'
import { DOCKED_INSPECTOR_WINDOW, InspectorWindowContext, useDetachedRightDockTabs, useInspectorWindow } from '@/components/InspectorWindow'
import { Sidebar } from '@/components/Sidebar'
import { prefersInstantMotion, Reveal, useContentArrival, useInstantMotion } from '@/components/ContentMotion'
import { transitionWorkspace, WorkspaceTransition } from '@/components/WorkspaceTransition'
import { ChiefOfStaffOpening } from '@/components/activity/ChiefOfStaffOpening'
import { useTaskWorkflowCommands } from '@/hooks/useTaskWorkflowCommands'
import { useEditorBridge } from '@/hooks/useEditorBridge'
import type { EditorSelectionContext } from '@/lib/editor-context'
import type { DesignPin, EditorBridgeAskEvent } from '@/types/api'
import { linkedTarget } from '@/components/inspector/linkedTarget'
import type { EditorRequest, EditorTarget } from '@/components/inspector/editorPanelMachine'
import { EXCERPT_LIMIT, TaskWorkflowContext } from '@/lib/task-context'
import { TaskWorkflowFinished, TaskWorkflowNotice } from '@/components/TaskWorkflowChrome'
import { ControlTooltips } from '@/components/react-bits/WarmTooltip'
import { AppRail } from '@/components/AppRail'
import { TitleToolbar } from '@/components/TitleToolbar'
import { LiveHarnessChip } from '@/components/LiveHarnessChip'
import { SessionControls } from '@/components/SessionControls'
import type { ProjectScriptKind, ProjectScriptTarget } from '@/components/ProjectRunControl'
import { BrowserFocusBar, RestoreComposer, focusStyles, useBrowserFocus } from '@/components/BrowserFocus'
import { Composer } from '@/components/Composer'
import { ChatParticleBackdrop } from '@/components/react-bits'
import { ExtensionWidgetStrip } from '@/components/ExtensionWidgetStrip'
import { TranscriptHeader } from '@/components/TranscriptHeader'
import { SessionHistoryTransition } from '@/components/SessionHistoryTransition'
import { InteractiveChatProvider } from '@/components/InteractiveChatContext'
import type { RightDockWorkspaceProps } from '@/components/right-dock/RightDockWorkspace'
import { getRightDockTabMeta } from '@/components/right-dock/rightDockTabs'
import type { SpecialistBreakOutMode } from '@/components/inspector/SpecialistsPanel'
import type { TerminalCommandOutcome, TerminalDrawerHandle } from '@/components/TerminalDrawer'
import { ResizeHandle } from '@/components/ResizeHandle'
import { ActivityWorkspace } from '@/components/ActivityWorkspace'
import { HandoffCards, HandoffHub } from '@/components/handoffs/HandoffHub'
import type { HandoffApi, HandoffEndpoint, HandoffOpenAlertPayload, NativePermissionMode, SkillStateInput } from '@/types/api'
import { AppToast, ToastDuration } from '@/components/AppToast'
import { useAppShortcuts, usePreviousSession } from '@/hooks/useAppShortcuts'
import { useSessionHistory } from '@/hooks/sessionHistoryMachine'
import { RuntimeOwnerNotice, useRuntimeOwners } from '@/components/RuntimeOwnerNotice'
import { detectRendererPlatform } from '@/lib/platform-shortcuts'
import { readClearedAttention, sessionCompanionNotificationSignature } from '@/app/session-attention'
import { errorMessage } from '@/lib/errors'
import { I18nProvider } from '@/lib/i18n'
import { openExternalUrl, openInVsCode, revealPath } from '@/lib/desktop-actions'
import { findProjectForSession, gitStatusForWorkspace, shouldRefreshGitOnSessionTransition, workspaceCwd } from '@/lib/workspace'
import { isAgentBusy, isSubmissionAdmitting, QUEUE_FLUSH_RETRY_MS, useAgentTurn } from '@/app/agentTurnMachine'
import { indexSessionProjects } from '@/lib/session-projects'
import { waitForVoiceSession } from '@/lib/voice'
import { ApexButton, Modal } from '@/components/ui'
import { TurnRecoveryBar, useRetryTimer } from '@/components/TurnRecoveryBar'
import { initialTurnRecovery, nextQuotaResetMs, turnRecoveryTransition } from '@/app/turnRecoveryMachine'
import { autoPreview, activeProjectScriptKind, ProjectScriptBusyError, setupNeedsRun } from '@/lib/project-scripts'
import { isProjectScriptBusy, projectScriptFinishEvent, projectScriptMachine, type ProjectScriptEvent, type ProjectScriptRun, type ProjectScriptSnapshot } from '@/components/projectScriptMachine'
import { initialTransition, transition } from 'xstate'
import { SAMPLE_GIT, SAMPLE_PROJECTS, SAMPLE_SCHEDULES, SAMPLE_SESSIONS, SAMPLE_SKILLS, SAMPLE_TRANSCRIPT } from '@/lib/data'
import { HARNESS_AGENT_NAMES, HARNESS_PRODUCT_NAMES, HARNESS_SHORT_NAMES } from '@/lib/harness'
import { AgentBrowserLayer, type AgentSlotRect } from '@/components/AgentBrowserLayer'
import { useAgentBrowserTabs } from '@/hooks/useAgentBrowserTabs'
import { useAgentDesktopUi } from '@/hooks/useAgentDesktopUi'
import { jobInFolder, sameSessionPath, useBackgroundJobs } from '@/hooks/useBackgroundJobs'
import { useAgentEvents } from '@/hooks/useAgentEvents'
import { useAppSettings } from '@/hooks/useAppSettings'
import { useAppUpdates } from '@/hooks/useAppUpdates'
import { useBootstrap } from '@/hooks/useBootstrap'
import { useSidebarCatalog } from '@/hooks/useSidebarCatalog'
import { useRuntimePrewarm } from '@/hooks/useRuntimePrewarm'
import { useBrowserAnnotations } from '@/hooks/useBrowserAnnotations'
import { useDesignWorkspace } from '@/hooks/useDesignWorkspace'
import { useWidgetWorkspace } from '@/hooks/useWidgetWorkspace'
import type { BrowserReference } from '@/lib/browser-annotations'
import { useExtensionUi } from '@/hooks/useExtensionUi'
import { useActivityControls } from '@/hooks/useActivityControls'
import { useSessionLive } from '@/hooks/useSessionLive'
import { SIDEBAR_DEFAULT, SIDEBAR_MIN, usePanelLayout } from '@/hooks/usePanelLayout'
import { usePluginSkills } from '@/hooks/usePluginSkills'
import { useLiveHarness } from '@/hooks/useLiveHarness'
import { useProviderCatalog } from '@/hooks/useProviderCatalog'
import { useSidebarActions } from '@/hooks/useSidebarActions'
import { useCoordinatorAlerts } from '@/hooks/useCoordinatorAlerts'
import { useStableCallback } from '@/hooks/useStableCallback'
import { useToast } from '@/hooks/useToast'
import { useComposerCommands } from '@/hooks/useComposerCommands'
import type { SettingsSection } from '@/pages/settings/contracts'
import { useWorkspaceActions } from '@/hooks/useWorkspaceActions'
import { useWorkspaceRuntime } from '@/hooks/useWorkspaceRuntime'
import { createSessionSummarySelector } from '@/components/inspector/session-summary'
import { FailureDismissals } from '@/hooks/useDismissedFailures'
import { type SpecialistRosters, nextLiveSpecialistId, useOpenSessionSpecialist, useSpecialistRosters } from '@/hooks/useSpecialistRosters'
import { reconcileSpecialists } from '@/lib/specialist-status'
import { HARNESS_IDS, type CheckoutAction, type CheckoutCatalog, type GitStatus, type HarnessId, type InspectorTab, type ApexModelDescriptor, type ApexProviderDescriptor, type ProjectRecord, type AutomationScheduleRecord, type QueuedPrompt, type ScheduleTiming, type SessionRecord, type TerminalPromptContext, type TranscriptMessage, type VoiceTaskStarted, type WorkspaceView } from '@/types/api'
import { extractRecentComposerTurns } from '@/hooks/useComposerTypeahead'
import { DEFAULT_NATIVE_ENGINE, isCustomAcpEngine, firstNativeEngine, nativeEngineForModelKey } from 'apex-core/native-engines'
import { engineForModelKey, isNativeModelKey, PROMPT_PREDICTION_SETTINGS, type ResolvedEngineId } from '@/lib/native-engine'

const TaskWorkflowDialogs = lazy(() => import('@/components/TaskWorkflowDialogs').then((module) => ({ default: module.TaskWorkflowDialogs })))
const Transcript = lazy(() => import('@/components/Transcript').then((module) => ({ default: module.Transcript })))
const RightDockWorkspace = lazy(() => import('@/components/right-dock/RightDockWorkspace').then(module => ({ default: module.RightDockWorkspace })))
const CommandPalette = lazy(() => import('@/components/CommandPalette').then((module) => ({ default: module.CommandPalette })))
const NoHarnessPrompt = lazy(() => import('@/components/NoHarnessPrompt').then((module) => ({ default: module.NoHarnessPrompt })))
const ExtensionUiModal = lazy(() => import('@/components/ExtensionUiModal').then((module) => ({ default: module.ExtensionUiModal })))
const VoiceOrb = lazy(() => import('@/components/VoiceOrb').then((module) => ({ default: module.VoiceOrb })))
const DesktopPet = lazy(() => import('@/components/DesktopPet').then((module) => ({ default: module.DesktopPet })))
const ProjectsPage = lazy(() => import('@/pages/ProjectsPage').then((module) => ({ default: module.ProjectsPage })))
const ActivityPage = lazy(() => import('@/pages/ActivityPage').then((module) => ({ default: module.ActivityPage })))
const ScheduledPage = lazy(() => import('@/pages/ScheduledPage').then((module) => ({ default: module.ScheduledPage })))
const QuotaPage = lazy(() => import('@/pages/QuotaPage').then((module) => ({ default: module.QuotaPage })))
const PluginsPage = lazy(() => import('@/pages/PluginsPage').then((module) => ({ default: module.PluginsPage })))
const SettingsPage = lazy(() => import('@/pages/SettingsPage').then((module) => ({ default: module.SettingsPage })))

const hasBridge = () => typeof window !== 'undefined' && typeof window.apex !== 'undefined'
// Stable fallback identities keep memoized children from re-rendering while the catalog loads.
const EMPTY_MODELS: ApexModelDescriptor[] = []
const EMPTY_PROVIDERS: ApexProviderDescriptor[] = []
const EMPTY_MESSAGES: TranscriptMessage[] = []
const HARNESS_PROVIDER_DOCS: Record<HarnessId, string> = {
  pi: 'https://pi.dev',
  native: 'https://developers.openai.com/codex',
}
const LoadingPanel = ({ label }: { label: string }) => <div className={`empty-state ${stylex.props(pagesStyles.emptyState).className ?? ""}`} role="status">Loading {label}…</div>

interface TerminalSessionMount {
  id: string
  workspaceKey: string
  projectId: string
  cwd?: string
  sessionPath?: string
  initialCommand?: { id: string; command: string; label: string; onExit(outcome: TerminalCommandOutcome): void }
  startEmpty?: boolean
}


// Overview and Agents need task boundaries, tool results and settled messages.
// Drop only the streaming assistant's prose and reasoning, keeping immutable
// tool parts by identity so a changed result still invalidates both panels.
function createInspectorMessagesSelector() {
  let previous = EMPTY_MESSAGES
  return (messages: TranscriptMessage[]) => {
    let next: TranscriptMessage[] | undefined
    for (let index = 0; index < messages.length; index++) {
      const message = messages[index]
      const prior = previous[index]
      if (message === prior) continue
      let row = message
      if (message.streaming && message.role === 'assistant') {
        const parts = message.parts.filter(part => part.type !== 'text' && part.type !== 'thinking')
        if (prior?.streaming && prior.id === message.id && prior.role === message.role
          && prior.parts.length === parts.length && prior.parts.every((part, i) => part === parts[i])) continue
        row = { ...message, parts }
      }
      next ??= previous.slice(0, messages.length)
      next[index] = row
    }
    if (next) previous = next
    else if (previous.length !== messages.length) previous = previous.slice(0, messages.length)
    return previous
  }
}

// Both hooks subscribe on mount, including for an empty scope. Mount them
// with the selected workspace so their first requests use real targets.
const WorkspaceSubscriptions = memo(function WorkspaceSubscriptions({
  cwd, sessions, activeSessionId, liveBySession, onEditor, onRosters,
}: {
  cwd?: string
  sessions: SessionRecord[]
  activeSessionId?: string
  liveBySession: ReturnType<typeof useSessionLive>
  onEditor(state: ReturnType<typeof useEditorBridge>): void
  onRosters(rosters: SpecialistRosters): void
}) {
  const editor = useEditorBridge(cwd)
  const rosters = useSpecialistRosters(sessions, activeSessionId, liveBySession)
  useLayoutEffect(() => onEditor(editor), [editor, onEditor])
  useLayoutEffect(() => onRosters(rosters), [rosters, onRosters])
  return null
})

const hookStyles = stylex.create({
  commands: { maxHeight: '40vh', overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
})

export default function App() {
  const [panelKeyboard, setPanelKeyboard] = useState(true)
  useEffect(() => {
    const pointer = () => setPanelKeyboard(false)
    const keyboard = () => setPanelKeyboard(true)
    const activation = (event: MouseEvent) => { if (event.detail === 0) setPanelKeyboard(true) }
    window.addEventListener('pointerdown', pointer, true)
    window.addEventListener('keydown', keyboard, true)
    window.addEventListener('click', activation, true)
    return () => {
      window.removeEventListener('pointerdown', pointer, true)
      window.removeEventListener('keydown', keyboard, true)
      window.removeEventListener('click', activation, true)
    }
  }, [])
  const bridge = hasBridge() ? window.apex : null
  const initialProject = bridge ? undefined : SAMPLE_PROJECTS[0]
  const initialSession = bridge ? undefined : SAMPLE_SESSIONS[0]
  const [clearedAttention, setClearedAttention] = useState<Record<string, string>>(() => readClearedAttention())
  const [schedules, setSchedules] = useState<AutomationScheduleRecord[]>(() => bridge ? [] : SAMPLE_SCHEDULES)
  const [scheduleFocusId, setScheduleFocusId] = useState<string | null>(null)
  const [selectedSpecialist, setSelectedSpecialist] = useState<{ sessionKey: string; id: string } | null>(null)
  const [scheduleError, setScheduleError] = useState('')
  const [gitSnapshot, setGitSnapshot] = useState(() => ({ cwd: bridge ? undefined : SAMPLE_PROJECTS[0]?.primaryFolder, status: bridge ? { isRepo: false, files: [] } as GitStatus : SAMPLE_GIT }))
  const [checkoutCatalog, setCheckoutCatalog] = useState<CheckoutCatalog>()
  const [checkoutsLoading, setCheckoutsLoading] = useState(false)
  const [view, commitView] = useState<WorkspaceView>('session')
  const [settingsSectionRequest, setSettingsSectionRequest] = useState<{ section: SettingsSection; id: number }>({ section: 'general', id: 0 })
  const [noHarnessPromptDismissed, setNoHarnessPromptDismissed] = useState(false)
  const [browserGeneration, setBrowserGeneration] = useState(0)
  const [browserNavigationRequest, setBrowserNavigationRequest] = useState<{ id: number; url: string }>()
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [voiceOrbOpen, setVoiceOrbOpen] = useState(false)
  const [focusPetVoiceControl, setFocusPetVoiceControl] = useState(false)
  const [restorePetVoiceFocus, setRestorePetVoiceFocus] = useState(false)
  const [submittingGeneration, setSubmittingGeneration] = useState<number | null>(null)
  const { toast, setToast } = useToast({ autoDismiss: false })
  const queuedFlushRef = useRef(false)
  const gitRequestRef = useRef(0)
  const checkoutRequestRef = useRef(0)
  const scheduleRequestRef = useRef(0)
  const demoTimerRef = useRef<number[]>([])
  const [projectScript, setProjectScript] = useState(() => initialTransition(projectScriptMachine)[0])
  const projectScriptRef = useRef<ProjectScriptSnapshot>(projectScript)
  const sendProjectScript = useCallback((event: ProjectScriptEvent) => {
    const [next] = transition(projectScriptMachine, projectScriptRef.current, event)
    projectScriptRef.current = next
    setProjectScript(next)
  }, [])
  const activeProjectScriptRun = projectScript.context.run

  const reportError = useCallback((error: unknown) => {
    setToast(errorMessage(error))
  }, [])
  const settingsState = useAppSettings({ bridge, reportError })
  const instant = useInstantMotion() || settingsState.settings.reduceMotion
  const panelInstant = instant || panelKeyboard
  const setView = useStableCallback((next: SetStateAction<WorkspaceView>) => {
    if (panelInstant || prefersInstantMotion()) commitView(next)
    else transitionWorkspace(() => commitView(next), next === 'session')
  })
  const activeHarness = settingsState.settings.activeHarness
  const otherHarness: HarnessId = activeHarness === 'pi' ? 'native' : 'pi'
  const { queryClient, projects, sessions, setProjects, setSessions } = useSidebarCatalog(activeHarness, bridge ? [] : SAMPLE_PROJECTS, bridge ? [] : SAMPLE_SESSIONS)
  const [otherHarnessSessions, setOtherHarnessSessions] = useState<SessionRecord[]>([])
  const pendingHarnessSessionRef = useRef<{ harness: HarnessId; session: SessionRecord } | null>(null)
  const chatSessions = useMemo(() => sessions.filter((session) => session.role !== 'coordinator'), [sessions])
  const sidebarSessions = useMemo(() => {
    if (!otherHarnessSessions.length) return chatSessions
    const byPath = new Map<string, SessionRecord>()
    for (const session of chatSessions) byPath.set(session.filePath, session)
    for (const session of otherHarnessSessions) {
      if (session.role !== 'coordinator' && !byPath.has(session.filePath)) byPath.set(session.filePath, session)
    }
    return [...byPath.values()].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
  }, [chatSessions, otherHarnessSessions])
  // The shell handlers answer with false instead of rejecting, so the refusal
  // reaches the user as a toast rather than disappearing into a dropped result.
  const openExternal = useCallback((url: string) => {
    if (!bridge) return
    void openExternalUrl(bridge.app, url).then((failure) => { if (failure) setToast(failure) })
  }, [bridge])
  const revealInFileManager = useCallback((path: string) => {
    if (!bridge) return
    void revealPath(bridge.app, path).then((failure) => { if (failure) setToast(failure) })
  }, [bridge])
  const openPathInVsCode = useCallback((path: string, line?: number, column?: number) => { if (bridge) void openInVsCode(bridge.app, path, line, column).then((failure) => { if (failure) setToast(failure) }) }, [bridge])
  const appUpdates = useAppUpdates(bridge, reportError)
  useEffect(() => {
    window.localStorage.setItem('prime-work.cleared-session-attention', JSON.stringify(clearedAttention))
  }, [clearedAttention])
  const clearSessionAttention = useCallback((session: SessionRecord) => {
    const signature = sessionCompanionNotificationSignature(session)
    if (!signature) return
    setClearedAttention((current) => current[session.id] === signature ? current : { ...current, [session.id]: signature })
  }, [])
  const workspace = useWorkspaceRuntime({
    bridge, harness: activeHarness, initialProject, initialSession, sessions: chatSessions,
    initialMessages: bridge ? [] : SAMPLE_TRANSCRIPT, reportError,
  })
  // Unsent text survives a visit to another page, but each workspace switch starts empty.
  const unsentText = useMemo(() => ({ current: '' }), [workspace.workspaceGeneration])
  const submitting = submittingGeneration === workspace.workspaceGeneration
  const setSubmitting = useCallback<Dispatch<SetStateAction<boolean>>>((next) => setSubmittingGeneration((current) => {
    const generation = workspace.workspaceRef.current.generation
    return (typeof next === 'function' ? next(current === generation) : next) ? generation : null
  }), [workspace.workspaceRef])
  const [agentTurn, sendAgentTurn, agentTurnHandle] = useAgentTurn(workspace.runtime?.runtimeId, Boolean(workspace.runtime?.isStreaming), workspace.workspaceGeneration)
  const syncProviderRuntime = useCallback(async (runtimeId: string) => {
    if (!bridge) return
    const generation = workspace.workspaceRef.current.generation
    const next = (await bridge.agent.list()).find((candidate) => candidate.runtimeId === runtimeId)
    if (next && workspace.workspaceRef.current.generation === generation) workspace.attachRuntime(next, generation)
  }, [bridge, workspace.attachRuntime, workspace.workspaceRef])
  const rememberSelectedModel = useCallback((modelKey: string) => {
    void settingsState.updateSettings({
      lastSelectedModels: { ...settingsState.settings.lastSelectedModels, [activeHarness]: modelKey },
    })
  }, [activeHarness, settingsState.settings.lastSelectedModels, settingsState.updateSettings])
  const activeSession = useMemo(() => sessions.find((session) => session.id === workspace.activeSessionId), [sessions, workspace.activeSessionId])
  const activeProject = useMemo(() => findProjectForSession(projects, activeSession)
    ?? projects.find((project) => project.id === workspace.activeProjectId)
    ?? projects[0], [projects, activeSession, workspace.activeProjectId])
  const busy = Boolean(isAgentBusy(agentTurn) || workspace.runtime?.isCompacting || workspace.messages.some((message) => message.streaming))
  const [preferredPermissionMode, setPreferredPermissionMode] = useState<NativePermissionMode>('full')
  const effectivePermissionMode: NativePermissionMode = workspace.runtime?.permissionMode ?? preferredPermissionMode
  useEffect(() => {
    if (workspace.runtime?.permissionMode) {
      setPreferredPermissionMode(workspace.runtime.permissionMode)
    }
  }, [workspace.runtime?.permissionMode, workspace.runtime?.runtimeId])
  const handleChangePermissionMode = useStableCallback(async (mode: NativePermissionMode) => {
    const previous = effectivePermissionMode
    setPreferredPermissionMode(mode)
    const currentRuntime = workspace.runtime
    const generation = workspace.workspaceRef.current.generation
    if (!bridge || !currentRuntime?.runtimeId) return
    try {
      const response = await bridge.agent.command(currentRuntime.runtimeId, { type: 'set_permission_mode', mode })
      if (response.success === false) {
        throw new Error(typeof response.error === 'string' ? response.error : 'Could not update permission mode.')
      }
      if (workspace.workspaceRef.current.generation === generation) {
        workspace.attachRuntime({ ...currentRuntime, permissionMode: mode }, generation)
      }
    } catch (error) {
      setPreferredPermissionMode(previous)
      reportError(error)
    }
  })
  const handleCrossEngineModelSwitch = useStableCallback((_targetEngine: ResolvedEngineId) => {
    const currentRuntime = workspace.runtime
    // Never wipe or start a new chat; if a turn is currently streaming, let it finish and apply on next turn.
    if (!currentRuntime || currentRuntime.isStreaming) return
    // Detach the idle runtime from the previous native engine while keeping the exact same thread & transcript intact.
    workspace.attachRuntime(undefined, workspace.workspaceRef.current.generation)
  })
  const provider = useProviderCatalog({
    bridge,
    ready: settingsState.initialized,
    harness: activeHarness,
    runtime: workspace.runtime,
    turnActive: busy,
    workspaceGeneration: workspace.workspaceGeneration,
    activeSession,
    setSessions,
    lastSelectedModel: settingsState.settings.lastSelectedModels[activeHarness],
    // The hidden chat runtime must not write its model back over the Chief's selection.
    rememberModel: view === 'activity' && activeHarness === 'native' ? undefined : rememberSelectedModel,
    onCrossEngineModelSwitch: handleCrossEngineModelSwitch,
    syncRuntime: syncProviderRuntime,
    reportError,
  })
  const activeCwd = workspaceCwd(activeProject, activeSession)
  const [editorBridge, setEditorBridge] = useState<ReturnType<typeof useEditorBridge>>({ connected: false, matchingWindow: null, windows: [] })
  const sessionProjects = useMemo(() => indexSessionProjects(projects, activeCwd), [projects, activeCwd])
  const mentionableSessions = useMemo(() => sidebarSessions.filter((session) => !session.archived
    && session.depth === 0 && session.id !== activeSession?.id), [activeSession?.id, sidebarSessions])
  const resumeSessions = useMemo(() => chatSessions.filter((session) => !session.archived
    && session.depth === 0
    && session.id !== activeSession?.id
    && session.projectPath === activeCwd), [activeCwd, activeSession?.id, chatSessions])
  const terminalSessionKey = workspace.activeSessionId
    ? `${activeProject?.id ?? 'no-project'}:${workspace.activeSessionId}`
    : `${activeProject?.id ?? 'no-project'}:new:${workspace.workspaceGeneration}`
  const browserAnnotations = useBrowserAnnotations(`${terminalSessionKey}:${activeCwd ?? ''}`)
  const activeTerminalSessionPath = workspace.runtime?.sessionFile ?? activeSession?.filePath
  // Terminals belong to a project folder, not a session, so a dev process
  // keeps running and stays visible across every session in that folder.
  const terminalWorkspaceKey = `${activeProject?.id ?? 'no-project'}:${activeCwd ?? ''}`
  const [terminalSessions, setTerminalSessions] = useState<TerminalSessionMount[]>([])
  const [terminalDrawerRevision, setTerminalDrawerRevision] = useState(0)
  const pendingTerminalCloseRef = useRef<string | null>(null)
  const workspaceTerminal = terminalSessions.find((terminal) => terminal.workspaceKey === terminalWorkspaceKey)
  const rightDock = useRightDock({
    projectId: activeProject?.id, settings: settingsState.settings, persistSettings: settingsState.persistSettings,
    setToast, initialized: settingsState.initialized,
  })
  const [peekSessionPath, setPeekSessionPath] = useState<string | null>(null)
  const revealDock = useStableCallback(() => {
    setView('session')
    layout.setSidebarDrawerOpen(false)
    if (!settingsState.inspectorOpen) settingsState.setInspectorOpen(true)
    if (fullWidth) focus.send({ type: 'EXIT' })
  })
  const showTerminalDock = useStableCallback(() => {
    pendingTerminalCloseRef.current = null
    if (detachedTabs.focusTab('terminal')) return
    revealDock()
    rightDock.openTerminalDock()
  })
  const backgroundJobs = useBackgroundJobs(bridge, (job) => {
    if (!activeProject || !activeCwd || !sameSessionPath(job.sessionFile, activeTerminalSessionPath) || !jobInFolder(job, activeCwd)) return
    pendingTerminalCloseRef.current = null
    if (!rightDock.detachedTabs.includes('terminal')) {
      rightDock.openTerminalDock()
      if (view === 'session' && !settingsState.inspectorOpen) settingsState.setInspectorOpen(true)
    }
    setTerminalSessions((current) => current.some((terminal) => terminal.workspaceKey === terminalWorkspaceKey) ? current : [...current, { id: crypto.randomUUID(), projectId: activeProject.id, workspaceKey: terminalWorkspaceKey, cwd: activeCwd, sessionPath: activeTerminalSessionPath, startEmpty: true }])
  })
  const git = gitStatusForWorkspace(gitSnapshot, activeCwd)
  const sessionInspectorTitle = view === 'session' ? (activeSession?.title ?? activeProject?.name ?? 'Apex') : null
  const activityInspectorTitle = view === 'activity' ? 'Space details' : null
  const restoreInspector = useStableCallback(() => {
    layout.setSidebarDrawerOpen(false)
  })
  const restoreDetachedTab = useStableCallback((tab: RightDockTabId, activate: boolean, openSidebar: boolean) => {
    if (tab === 'terminal') pendingTerminalCloseRef.current = null
    rightDock.dockTab(tab, undefined, activate)
    if (!openSidebar) return
    layout.setSidebarDrawerOpen(false)
    if (!settingsState.inspectorOpen) settingsState.setInspectorOpen(true)
  })
  const restoreAllDetachedTabs = useStableCallback(() => {
    pendingTerminalCloseRef.current = null
    rightDock.dockAllTabs(true)
    layout.setSidebarDrawerOpen(false)
    if (!settingsState.inspectorOpen) settingsState.setInspectorOpen(true)
  })
  const handleCloseDetachedTab = useStableCallback((tab: RightDockTabId) => {
    rightDock.closeDetachedTab(tab)
    if (tab === 'terminal' && pendingTerminalCloseRef.current) {
      const closingId = pendingTerminalCloseRef.current
      pendingTerminalCloseRef.current = null
      closeTerminal(closingId)
    }
  })
  const specialistLabelByTabRef = useRef<Map<RightDockTabId, string>>(new Map())
  const activityWindow = useInspectorWindow(bridge?.app, settingsState.inspectorOpen ? activityInspectorTitle : null, restoreInspector, reportError)
  const detachedTabs = useDetachedRightDockTabs({
    app: bridge?.app,
    sessionTitle: sessionInspectorTitle,
    openTabs: rightDock.allOpenTabs,
    detachedTabs: rightDock.detachedTabs,
    getTabLabel: (tab) => specialistLabelByTabRef.current.get(tab) ?? getRightDockTabMeta(tab).label,
    onDetachTab: rightDock.detachTab,
    onDockTab: restoreDetachedTab,
    onDockAll: restoreAllDetachedTabs,
    onCloseDetachedTab: handleCloseDetachedTab,
    reportError,
  })
  const allSessionTabsDetached = view === 'session' && rightDock.dockedTabs.length === 0 && rightDock.detachedTabs.length > 0
  const activityDetached = view === 'activity' && Boolean(activityWindow.popup)
  const inspectorDetached = activityDetached || allSessionTabsDetached
  const browserDetached = view === 'session' && Boolean(detachedTabs.popups.browser)
  const browserWindowContext = useMemo(
    () => ({ popup: detachedTabs.popups.browser ?? null, toggle: undefined }),
    [detachedTabs.popups.browser],
  )
  const layout = usePanelLayout({
    instant: panelInstant,
    onWindowMaximizedChange: bridge?.app.onWindowMaximizedChange,
    inspectorDetached,
    sidebarOpen: settingsState.sidebarOpen,
    inspectorOpen: settingsState.inspectorOpen && (view !== 'session' || rightDock.dockedTabs.length > 0),
    rightDockMultiColumn: rightDock.hasMultiColumn, terminalOpen: false, view,
  })
  const { sidebarVisible, inspectorVisible } = layout
  const visibleTabs = useMemo(() => !layout.canFitTwoColumns && rightDock.hasMultiColumn && !rightDock.layout.maximizedPaneId
    ? getVisibleRightDockTabs(foldRightDockColumns(rightDock.layout), rightDock.detachedTabs)
    : rightDock.visibleTabs, [layout.canFitTwoColumns, rightDock])
  const toolVisible = (tab: RightDockTabId) => view === 'session' && (rightDock.detachedTabs.includes(tab) || (inspectorVisible && visibleTabs.includes(tab)))
  const closeTool = useStableCallback((tab: RightDockTabId, paneId?: string) => {
    if (detachedTabs.popups[tab]) detachedTabs.closeTab(tab)
    else rightDock.closeTab(tab, paneId)
  })
  useLayoutEffect(() => {
    if (view === 'session' && !rightDock.dockedTabs.length && !rightDock.detachedTabs.length && settingsState.inspectorOpen) settingsState.setInspectorOpen(false)
  }, [view, rightDock.dockedTabs.length, rightDock.detachedTabs.length, settingsState.inspectorOpen, settingsState.setInspectorOpen])
  const inspectorDocked = inspectorVisible && !inspectorDetached
  const focus = useBrowserFocus(view === 'session' && inspectorDocked && !(layout.sidebarOverlay && sidebarVisible) && !browserDetached && visibleTabs.includes('browser'))
  const fullWidth = focus.active
  const terminalOpen = toolVisible('terminal') && (!fullWidth || rightDock.detachedTabs.includes('terminal'))
  const activeTerminalSession = terminalOpen ? workspaceTerminal : undefined
  const inspectorDrawer = layout.compactLayout && inspectorDocked && !fullWidth
  const dockResize = useMemo(() => inspectorDocked && !fullWidth ? {
    value: layout.inspectorWidth, min: layout.inspectorMin, max: layout.inspectorMax,
    defaultValue: layout.inspectorDefaultWidth, onChange: layout.setInspectorWidth,
  } : undefined, [inspectorDocked, fullWidth, layout.inspectorWidth, layout.inspectorMin, layout.inspectorMax, layout.inspectorDefaultWidth, layout.setInspectorWidth])
  const [inspectorPresent, setInspectorPresent] = useState(inspectorVisible)
  const inspectorVisibleRef = useRef(inspectorVisible)
  inspectorVisibleRef.current = inspectorVisible
  useLayoutEffect(() => { if (inspectorVisible) setInspectorPresent(true) }, [inspectorVisible])
  const inspectorMotionComplete = useCallback(() => {
    if (!inspectorVisibleRef.current) setInspectorPresent(false)
  }, [])
  const extension = useExtensionUi({
    bridge, activeRuntimeId: workspace.runtime?.runtimeId, activeSessionFile: activeSession?.filePath ?? workspace.runtime?.sessionFile, activeSessionMode: activeSession?.behaviorMode, runtimeSessionsRef: workspace.runtimeSessionsRef,
    setSessions, setRuntime: workspace.setRuntime, reportError, agentTurn: agentTurnHandle,
  })
  const liveBySession = useSessionLive({
    bridge, harness: activeHarness, runtimeSessionsRef: workspace.runtimeSessionsRef, runtimeIdRef: workspace.runtimeIdRef,
    workspaceRef: workspace.workspaceRef, activeRuntime: workspace.runtime, pendingByRuntime: extension.pendingByRuntime,
  })
  const { owners: runtimeOwners, activeOwner } = useRuntimeOwners(bridge, activeSession?.filePath)
  // Stable identity: the harness-switch reset lives inside the bootstrap
  // effect, and an unstable callback would re-run the whole bootstrap.
  // Shared views stay in place while their harness-scoped data refreshes.
  const onHarnessSwitch = useCallback(() => {
    setOtherHarnessSessions([])
    setScheduleFocusId(null)
  }, [])
  const { meta, initialized, startupReady, catalogLoading, refreshHarnesses } = useBootstrap({
    bridge, queryClient, ready: settingsState.initialized, harness: activeHarness, setProjects, setSessions, setSchedules, setScheduleError,
    runtimeSessionsRef: workspace.runtimeSessionsRef, workspaceRef: workspace.workspaceRef,
    activateWorkspace: workspace.activateWorkspace, attachRuntime: workspace.attachRuntime,
    sessionHasOpenExtensionUi: extension.hasOpenRequestForSession, onHarnessSwitch, pendingSessionRef: pendingHarnessSessionRef, reportError,
  })
  const catalogReady = settingsState.initialized && initialized && !catalogLoading
  useEffect(() => {
    if (!bridge || !catalogReady) return
    let cancelled = false
    let requestSeq = 0
    let timer: number | undefined
    const fetchOther = () => {
      const seq = ++requestSeq
      void bridge.sessions.list(undefined, true, otherHarness).then((records) => {
        if (!cancelled && seq === requestSeq) {
          setOtherHarnessSessions(records.filter((session) => session.role !== 'coordinator'))
        }
      }).catch(() => undefined)
    }
    const scheduleRefresh = () => {
      if (timer !== undefined) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        timer = undefined
        fetchOther()
      }, 120)
    }
    scheduleRefresh()
    const unsubscribe = bridge.sessions.onChanged((event) => {
      if (event.harness === otherHarness) scheduleRefresh()
    })
    return () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
      unsubscribe()
    }
  }, [bridge, catalogReady, otherHarness])
  useRuntimePrewarm({
    bridge, ready: catalogReady && view === 'session' && !submitting,
    harness: activeHarness, generation: workspace.workspaceGeneration, workspaceRef: workspace.workspaceRef,
    runtimeId: workspace.runtime?.runtimeId, sessionStatus: activeSession?.status, sessionFile: workspace.workspaceRef.current.sessionFile,
    model: provider.model, thinking: provider.effort, fast: provider.fast, permissionMode: effectivePermissionMode, attachRuntime: workspace.attachRuntime,
  })
  const platform = meta?.platform ?? detectRendererPlatform()
  const detectedHarnesses = useMemo(
    () => meta ? HARNESS_IDS.filter((harness) => Boolean(meta.harnesses[harness].path)) : [],
    [meta],
  )
  const refreshDetectedHarnesses = useCallback(async () => {
    const result = await settingsState.reconcileExternalSettings(refreshHarnesses)
    if (!result) return
    if (result.settings.activeHarness === activeHarness && result.meta.harnesses[activeHarness].path) {
      await provider.refresh(true)
    }
  }, [activeHarness, provider.refresh, refreshHarnesses, settingsState.reconcileExternalSettings])
  useEffect(() => {
    if (detectedHarnesses.length) setNoHarnessPromptDismissed(false)
  }, [detectedHarnesses.length])
  useEffect(() => {
    if (view !== 'settings') {
      setSettingsSectionRequest((current) => current.section === 'general' ? current : { section: 'general', id: current.id + 1 })
    }
  }, [view])

  const refreshGit = useCallback(async () => {
    const requestId = ++gitRequestRef.current
    const cwd = activeCwd
    if (!bridge || !cwd) { setGitSnapshot({ cwd, status: { isRepo: false, files: [] } }); return }
    try {
      const next = await bridge.git.status(cwd)
      if (gitRequestRef.current === requestId && (workspace.workspaceRef.current.cwd ?? activeCwd) === cwd) setGitSnapshot({ cwd, status: next })
    } catch (error) { if (gitRequestRef.current === requestId && (workspace.workspaceRef.current.cwd ?? activeCwd) === cwd) reportError(error) }
  }, [activeCwd, bridge, reportError, workspace.workspaceRef])

  const predictionEngine = firstNativeEngine(engineForModelKey(provider.model)) ?? DEFAULT_NATIVE_ENGINE
  const predictionsEnabled = !isCustomAcpEngine(predictionEngine) && settingsState.settings[PROMPT_PREDICTION_SETTINGS[predictionEngine]]
  const [recovery, recover] = useReducer(turnRecoveryTransition, undefined, initialTurnRecovery)
  const { failure, quotaResetAtMs } = recovery.context
  const onTurnFailure = useCallback((message: string) => recover({ type: 'RECORD_TURN_FAILURE', message }), [])
  const onTurnStarted = useCallback(() => recover({ type: 'TURN_STARTED' }), [])
  useLayoutEffect(() => { recover({ type: 'WORKSPACE_CHANGED' }) }, [workspace.workspaceGeneration])
  useEffect(() => {
    if (!failure?.quotaLimited || quotaResetAtMs !== undefined || !bridge?.quota) return
    void bridge.quota.getOverview().then(
      snapshot => recover({ type: 'QUOTA_RESOLVED', failure, quotaResetAtMs: nextQuotaResetMs(snapshot, provider.model) }),
      () => recover({ type: 'QUOTA_RESOLVED', failure, quotaResetAtMs: null }),
    )
  }, [bridge, failure, quotaResetAtMs, provider.model])
  const { prediction, dismissPrediction } = useAgentEvents({
    onTurnFailure, onTurnStarted,
    bridge, runtimeIdRef: workspace.runtimeIdRef, runtimeSessionsRef: workspace.runtimeSessionsRef,
    runtimeOwnerRef: workspace.runtimeOwnerRef, workspaceRef: workspace.workspaceRef,
    setSessions, setRuntime: workspace.setRuntime, promoteStartedSession: workspace.promoteStartedSession, reconcileQueuedPrompts: workspace.reconcileQueuedPrompts,
    clearQueuedPromptFlushFailures: workspace.clearQueuedPromptFlushFailures,
    clearQueuedPrompts: workspace.clearQueuedPrompts, queueAgentEvent: workspace.queueAgentEvent,
    queueBackgroundEvent: workspace.queueBackgroundEvent, reconcileTranscriptForEvent: workspace.reconcileTranscriptForEvent,
    showExtensionUi: extension.showExtensionUi, clearExtensionUi: extension.clearExtensionUi,
    refreshGit, refreshGitOnTerminalEvent: Boolean(activeCwd),
    activeSessionVisible: view === 'session',
  })

  useEffect(() => { void refreshGit(); return () => { gitRequestRef.current += 1 } }, [refreshGit])
  const refreshCheckouts = useCallback(async () => {
    const requestId = ++checkoutRequestRef.current
    if (!bridge || !activeProject || activeProject.inferred) { setCheckoutCatalog(undefined); setCheckoutsLoading(false); return }
    setCheckoutsLoading(true)
    try {
      const next = await bridge.projects.listCheckouts(activeProject.id, activeProject.harness)
      if (checkoutRequestRef.current === requestId) setCheckoutCatalog(next)
    } catch (error) {
      if (checkoutRequestRef.current === requestId) { setCheckoutCatalog(undefined); reportError(error) }
    } finally {
      if (checkoutRequestRef.current === requestId) setCheckoutsLoading(false)
    }
  }, [activeProject, bridge, reportError, settingsState.settings.checkoutStrategy])
  useEffect(() => { void refreshCheckouts(); return () => { checkoutRequestRef.current += 1 } }, [refreshCheckouts])
  const previousSessionStatusRef = useRef<SessionRecord['status'] | undefined>(undefined)
  const activeSessionStatus = activeSession?.status
  const locallyOwnedActiveSession = Boolean(activeSession && workspace.runtime?.sessionFile === activeSession.filePath)
  useEffect(() => {
    const previousStatus = previousSessionStatusRef.current
    previousSessionStatusRef.current = activeSessionStatus
    if (shouldRefreshGitOnSessionTransition(previousStatus, activeSessionStatus, locallyOwnedActiveSession)) void refreshGit()
  }, [activeSessionStatus, locallyOwnedActiveSession, refreshGit])
  const terminalDrawerRefs = useRef(new Map<string, TerminalDrawerHandle>())
  const [terminalSelection, setTerminalSelection] = useState<TerminalPromptContext>()
  const [editorSelection, setEditorSelection] = useState<EditorSelectionContext | null>(null)
  const [agentSlotRect, setAgentSlotRect] = useState<AgentSlotRect | null>(null)
  const activeRuntimeSessionFile = workspace.runtime?.sessionFile
  const activeSessionFilePath = activeSession?.filePath
  // Key by workspaceGeneration rather than activeSessionFilePath so promoting a newly started
  // session to its persisted file never remounts the live transcript or resets its scroll.
  const historyKey = `${workspace.workspaceGeneration}:${activeProject?.id ?? 'no-session'}`
  const composerDock = useContentArrival(historyKey, panelInstant)
  const sendSessionFeedback = useCallback(async (text: string) => {
    if (!bridge || !activeSessionFilePath) throw new Error('Open a session to send feedback.')
    if (!await bridge.sessions.followUp(activeSessionFilePath, text, 'queue')) throw new Error('The session did not accept feedback.')
  }, [bridge, activeSessionFilePath])
  const transcriptScrollRef = useMemo(() => createRef<HTMLDivElement>(), [historyKey])
  const agentBrowser = useAgentBrowserTabs({ bridge: startupReady ? bridge : null, sessionKey: activeRuntimeSessionFile ?? activeSessionFilePath ?? null, reportError })
  const pluginScope = activeProject?.primaryFolder && !activeProject.inferred ? activeProject.primaryFolder : undefined
  const pluginSkills = usePluginSkills({ bridge, ready: catalogReady, harness: activeHarness, scope: pluginScope, generation: workspace.workspaceGeneration, initialSkills: bridge ? [] : SAMPLE_SKILLS, reportError })
  const liveHarness = useLiveHarness({
    bridge: bridge?.liveHarness ?? null,
    resumeSessionId: activeSession?.filePath,
    onSkillsReloaded: () => { void pluginSkills.refresh() },
    onNotify: ({ title, detail }) => setToast(detail ? `${title}: ${detail}` : title),
  })
  const liveHarnessSlot = useMemo(() => (
    liveHarness.status && (liveHarness.status.enabled || liveHarness.status.isPreviewClone) ? (
      <LiveHarnessChip
        status={liveHarness.status}
        busy={liveHarness.busy}
        onCheckChanges={liveHarness.checkChanges}
        onApplyUi={liveHarness.applyUi}
        onRebuildAndRestart={liveHarness.rebuildAndRestart}
        onReloadSkills={liveHarness.reloadSkills}
        onDismissRollback={liveHarness.dismissRollback}
        onRevealPath={bridge ? revealInFileManager : undefined}
      />
    ) : null
  ), [liveHarness.status, liveHarness.busy, liveHarness.checkChanges, liveHarness.applyUi, liveHarness.rebuildAndRestart, liveHarness.reloadSkills, liveHarness.dismissRollback, bridge, revealInFileManager])
  useEffect(() => () => { demoTimerRef.current.forEach(window.clearTimeout) }, [])

  const refreshSchedules = useCallback(async () => {
    if (!bridge) return
    const requestId = ++scheduleRequestRef.current
    try {
      const next = await bridge.schedules.list(activeHarness)
      if (scheduleRequestRef.current === requestId) { setSchedules(next); setScheduleError('') }
    } catch (error) {
      if (scheduleRequestRef.current === requestId) setScheduleError(errorMessage(error))
      reportError(error)
    }
  }, [activeHarness, bridge, reportError])
  useEffect(() => {
    if (!bridge) return
    return bridge.schedules.onChanged(() => { void refreshSchedules() })
  }, [bridge, refreshSchedules])
  const patchProjectScripts = useCallback((projectId: string, scripts: NonNullable<ProjectRecord['scripts']>) => {
    setProjects((current) => current.map((project) => project.id === projectId ? { ...project, scripts } : project))
  }, [])
  const finishProjectScriptRun = useCallback((run: ProjectScriptRun, outcome: TerminalCommandOutcome) => {
    if (projectScriptRef.current.context.run?.requestId !== run.requestId) return
    sendProjectScript(projectScriptFinishEvent(outcome))
    if (!('exitCode' in outcome)) return
    const message = outcome.exitCode === 0 ? `${run.kind === 'setup' ? 'Setup' : 'Run'} completed.` : `${run.kind === 'setup' ? 'Setup' : 'Run'} exited with code ${outcome.exitCode}.`
    if (run.kind === 'setup' && bridge) {
      void bridge.projects.finishSetup(run.projectId, run.command, outcome.exitCode, run.harness)
        .then((scripts) => {
          if (!scripts) return
          patchProjectScripts(run.projectId, scripts)
          setToast(message)
        })
        .catch(reportError)
      return
    }
    setToast(message)
  }, [bridge, patchProjectScripts, reportError, sendProjectScript])

  const closeTerminal = useCallback((id: string) => {
    const projectRun = projectScriptRef.current.context.run
    if (projectRun?.drawerId === id) finishProjectScriptRun(projectRun, { cancelled: true })
    terminalDrawerRefs.current.delete(id)
    setTerminalSessions((current) => current.filter((terminal) => terminal.id !== id))
    if (activeTerminalSession?.id === id) setTerminalSelection(undefined)
  }, [activeTerminalSession?.id, finishProjectScriptRun])

  const {
    toggleSidebar, toggleInspector, grantProject, reloadRuntime,
    selectProject, selectSession, openSessionInHarness, newSession, navigate, renameSession, setSessionArchived,
    addProject, removeProject, togglePinProject, setProjectSortMode, sendPrompt, stopRuntime, installSkill, installExtension, setMcpSupport, connectMcp, setMcpEnabled, mutateCapability,
    createSchedule, updateSchedule, mutateSchedule, openScheduledSession,
    openBrowser, openChanges, openInspectorTab,
  } = useWorkspaceActions({
    onTurnFailure,
    onDeliveryFailure: info => recover({ type: 'RECORD_DELIVERY_FAILURE', ...info }),
    bridge, initialized, projects, sessions: chatSessions, activeProject,
    workspace, settingsState, layout, provider, pluginSkills,
    permissionMode: effectivePermissionMode,
    agentTurn: agentTurnHandle, liveBySession, gitRequestRef, demoTimerRef,
    setProjects, setSessions, setGitSnapshot, setView, setPaletteOpen, setToast, setSubmitting,
    refreshSchedules,
    onProjectRemoved: (projectId) => {
      for (const terminal of terminalSessions) if (terminal.projectId === projectId) closeTerminal(terminal.id)
    },
    onSwitchHarnessForSession: (targetHarness, session) => {
      pendingHarnessSessionRef.current = { harness: targetHarness, session }
    },
    resetBrowserView: () => setBrowserGeneration((value) => value + 1),
    rightDock, focusDetachedInspectorTab: tab => {
      if (detachedTabs.focusTab(tab)) return true
      if (fullWidth && tab !== 'browser') focus.send({ type: 'EXIT' })
      return false
    },
    clearSessionAttention, reportError,
  })
  const retryDisabled = busy || submitting || workspace.loadingSession || Boolean(activeOwner) || !activeProject
  const retryTurn = useStableCallback(() => {
    if (!failure || workspace.workspaceRef.current.generation !== workspace.workspaceGeneration) return
    if (retryDisabled) {
      recover({ type: 'CANCEL_RETRY' })
      return
    }
    recover({ type: 'RETRY_EXECUTED' })
    const request = failure.kind === 'not-delivered'
      ? sendPrompt(failure.prompt!, failure.images)
      : sendPrompt('Continue from where you left off.')
    void request.catch(reportError)
  })
  useRetryTimer(failure?.retryAtMs ?? null, retryTurn)
  const selectSpecialist = useStableCallback((id: string) => setSelectedSpecialist({ sessionKey: terminalSessionKey, id }))
  const focusBrokenOutSpecialist = useStableCallback((id: string) => {
    const tab = makeSpecialistDockTabId(id)
    if (detachedTabs.focusTab(tab)) return true
    if (!rightDock.dockedTabs.includes(tab)) return false
    revealDock()
    rightDock.selectTab(tab)
    return true
  })
  const breakOutSpecialist = useStableCallback((id: string, mode: SpecialistBreakOutMode = 'auto') => {
    agentDesktopUi.noteUserLayoutAction()
    selectSpecialist(id)
    const tab = makeSpecialistDockTabId(id)
    if (mode === 'detach') {
      handleUserDetachInspectorTab(tab)
      return
    }
    if (detachedTabs.focusTab(tab)) return
    revealDock()
    rightDock.breakOutSpecialist(id, { mode, canSplitX: layout.canFitTwoColumns })
  })
  const redockSpecialistToHub = useStableCallback((id: string) => {
    agentDesktopUi.noteUserLayoutAction()
    const tab = makeSpecialistDockTabId(id)
    if (detachedTabs.popups[tab]) detachedTabs.closeTab(tab)
    selectSpecialist(id)
    revealDock()
    rightDock.redockSpecialistToHub(id)
  })
  const showSpecialist = useStableCallback((id: string, source: 'overview' | 'transcript' | 'sidebar') => {
    selectSpecialist(id)
    if (focusBrokenOutSpecialist(id)) return
    if (detachedTabs.focusTab('specialists')) return
    revealDock()
    const height = document.querySelector('[data-right-dock-root]')?.getBoundingClientRect().height
    rightDock.openAgentsForSubagent(source, source === 'overview' && (height ? height >= 640 : window.innerHeight >= 700))
  })
  const openSpecialist = useStableCallback((id: string) => showSpecialist(id, 'transcript'))
  const openOverviewSpecialist = useStableCallback((id: string) => showSpecialist(id, 'overview'))
  const openSidebarSpecialist = useStableCallback((id: string) => showSpecialist(id, 'sidebar'))
  const [trackedRosters, setTrackedRosters] = useState<SpecialistRosters>({})
  const activeTrackedSpecialists = activeSessionFilePath ? trackedRosters[activeSessionFilePath] : undefined
  const [selectInspectorMessages] = useState(createInspectorMessagesSelector)
  const inspectorMessages = useMemo(() => selectInspectorMessages(workspace.messages), [selectInspectorMessages, workspace.messages])
  const [selectActiveSummary] = useState(createSessionSummarySelector)
  const { specialists } = useMemo(() => selectActiveSummary(inspectorMessages), [selectActiveSummary, inspectorMessages])
  const activeSpecialists = useMemo(
    () => reconcileSpecialists(specialists, activeTrackedSpecialists),
    [specialists, activeTrackedSpecialists],
  )
  const activeAgentTabs = useMemo(() => {
    const keys = new Set<string>()
    if (activeRuntimeSessionFile) keys.add(activeRuntimeSessionFile)
    if (activeSessionFilePath) keys.add(activeSessionFilePath)
    for (const spec of activeSpecialists) {
      if (spec.sessionFile) keys.add(spec.sessionFile)
    }
    return agentBrowser.tabs.filter((tab) => keys.has(tab.sessionFile))
  }, [agentBrowser.tabs, activeRuntimeSessionFile, activeSessionFilePath, activeSpecialists])
  const extensionTabs = useMemo(() => activeAgentTabs.filter((tab) => tab.backend === 'extension'), [activeAgentTabs])
  const activeAgentTabId = activeAgentTabs.find((tab) => tab.active)?.tabId ?? activeAgentTabs[0]?.tabId ?? null
  const browserSession = activeRuntimeSessionFile ?? activeSessionFilePath
  const [agentViews, setAgentViews] = useState<ReadonlySet<string>>(() => new Set())
  const agentPreviewSelected = !browserSession || !agentViews.has(browserSession)
  const setAgentPreviewSelected = useStableCallback((preview: boolean) => {
    if (!browserSession) return
    setAgentViews(current => {
      if (current.has(browserSession) === !preview) return current
      const next = new Set(current)
      if (preview) next.delete(browserSession)
      else next.add(browserSession)
      return next
    })
  })
  useEffect(() => {
    if (!activeAgentTabs.length) setAgentPreviewSelected(true)
  }, [browserSession, activeAgentTabs.length, setAgentPreviewSelected])
  const seenAgentTabsRef = useRef<{ session: string | undefined; ids: Set<string> }>({ session: browserSession, ids: new Set() })
  useEffect(() => {
    const inAppIds = activeAgentTabs.filter((tab) => tab.backend !== 'extension').map((tab) => tab.tabId)
    if (seenAgentTabsRef.current.session !== browserSession) {
      seenAgentTabsRef.current = { session: browserSession, ids: new Set(inAppIds) }
      return
    }
    const added = inAppIds.filter((id) => !seenAgentTabsRef.current.ids.has(id))
    for (const id of inAppIds) seenAgentTabsRef.current.ids.add(id)
    if (!added.length || view !== 'session') return
    setAgentPreviewSelected(false)
    if (!visibleTabs.includes('browser') && !browserDetached) openBrowser()
  }, [activeAgentTabs, browserDetached, browserSession, openBrowser, setAgentPreviewSelected, view, visibleTabs])
  const agentTabVisible = view === 'session' && (browserDetached || (visibleTabs.includes('browser') && (inspectorVisible || inspectorPresent))) && agentSlotRect !== null && !agentPreviewSelected && activeAgentTabId !== null
  const specialistLabels = new Map<RightDockTabId, string>()
  for (const spec of activeSpecialists) specialistLabels.set(makeSpecialistDockTabId(spec.id), spec.agent)
  specialistLabelByTabRef.current = specialistLabels
  const specialistRosters = useMemo(() => {
    if (!activeSessionFilePath || workspace.loadingSession) return trackedRosters
    if (!activeSpecialists.length && !activeTrackedSpecialists?.length) return trackedRosters
    return { ...trackedRosters, [activeSessionFilePath]: activeSpecialists }
  }, [activeSessionFilePath, workspace.loadingSession, trackedRosters, activeSpecialists, activeTrackedSpecialists])
  const prevSpecialistSessionKeyRef = useRef(terminalSessionKey)
  useEffect(() => {
    if (prevSpecialistSessionKeyRef.current === terminalSessionKey) return
    prevSpecialistSessionKeyRef.current = terminalSessionKey
    for (const tab of rightDock.detachedTabs) {
      if (isSpecialistDockTabId(tab) && detachedTabs.popups[tab]) detachedTabs.closeTab(tab)
    }
    rightDock.clearSpecialistTabs()
  }, [terminalSessionKey, rightDock.clearSpecialistTabs, rightDock.detachedTabs, detachedTabs])
  useEffect(() => {
    if (!workspace.loadingSession && activeSpecialists.length === 0) rightDock.collapseEphemeralAgents()
  }, [terminalSessionKey, workspace.loadingSession, activeSpecialists.length, rightDock.collapseEphemeralAgents])
  const openSessionSpecialist = useOpenSessionSpecialist({ activeSessionId: workspace.activeSessionId, loadingSession: workspace.loadingSession, isSessionView: view === 'session', selectSession, openSpecialist: openSidebarSpecialist })
  const designWorkspace = useDesignWorkspace({
    sessionKey: terminalSessionKey,
    onBoardDraft: (text) => setReferenceDraft({ id: --referenceDraftId.current, text }),
    bridge,
    cwd: activeCwd,
    sessionFile: activeRuntimeSessionFile ?? activeSessionFilePath,
    isOpen: toolVisible('design'),
    onOpenDesignTab: () => {
      setView('session')
      openInspectorTab('design')
    },
    onCloseDesignTab: () => {
      closeTool('design')
    },
    onToast: setToast,
  })
  const widgetWorkspace = useWidgetWorkspace({
    bridge,
    cwd: activeCwd,
    sessionFile: activeRuntimeSessionFile ?? activeSessionFilePath,
    isVisible: toolVisible('widgets'),
    onOpenWidgetsTab: () => {
      setView('session')
      openInspectorTab('widgets')
    },
    onCloseWidgetsTab: () => {
      closeTool('widgets')
    },
    onToast: setToast,
  })
  const composerCommands = useComposerCommands({
    bridge,
    harness: activeHarness,
    engine: workspace.runtime?.engine ?? (activeHarness === 'native' ? nativeEngineForModelKey(provider.model) ?? DEFAULT_NATIVE_ENGINE : 'pi'),
    runtimeId: workspace.runtime?.runtimeId, projectId: activeProject?.id, activeSession, sessions: chatSessions, messages: workspace.messages,
    newSession: () => newSession(), selectSession, renameSession, openInspectorTab, setToast,
    openDesign: (slug, close) => {
      if (close) {
        closeTool('design')
        return
      }
      setView('session')
      openInspectorTab('design')
      if (slug) void designWorkspace.openWorkspace(slug)
    },
    openSettings: (section) => { setSettingsSectionRequest((current) => ({ section, id: current.id + 1 })); navigate('settings') },
  })
  const openTerminalLink = useCallback((url: string, external: boolean) => {
    if (external) {
      openExternal(url)
      return
    }
    setAgentPreviewSelected(true)
    setBrowserNavigationRequest((current) => ({ id: (current?.id ?? 0) + 1, url }))
    openBrowser()
  }, [openBrowser, openExternal, setAgentPreviewSelected])
  const handleBrowserNavigationRequest = useCallback((id: number) => {
    setBrowserNavigationRequest((current) => current?.id === id ? undefined : current)
  }, [])
  useEffect(() => {
    const onOpenSettings = bridge?.app.onOpenSettings
    if (!onOpenSettings) return
    return onOpenSettings(() => {
      setSettingsSectionRequest((current) => ({ section: 'general', id: current.id + 1 }))
      navigate('settings')
    })
  }, [bridge, navigate])
  const handleVoiceTaskStarted = useCallback(async (task: VoiceTaskStarted) => {
    if (!bridge) return
    const projectCatalog = task.harness === activeHarness ? projects : await bridge.projects.list(task.harness)
    const project = projectCatalog.find((candidate) => candidate.id === task.projectId && candidate.harness === task.harness)
    if (!project) {
      const error = new Error('The voice task started, but its project is no longer available.')
      reportError(error)
      throw error
    }
    try {
      const [runtime, sessionResolution] = await Promise.all([
        bridge.agent.list().then((items) => items.find((candidate) => candidate.runtimeId === task.runtimeId)),
        waitForVoiceSession(task.sessionFile, task.sessionId, (force) => bridge.sessions.list(project.primaryFolder, true, task.harness, force)),
      ])
      if (!sessionResolution) throw new Error('The voice task started, but its saved session did not appear in the project catalog.')
      const { session, sessions: sessionCatalog } = sessionResolution
      if (task.harness !== activeHarness) await settingsState.updateSettings({ activeHarness: task.harness })
      setProjects(projectCatalog)
      setSessions(sessionCatalog)
      workspace.activateWorkspace(project, session, runtime)
      setView('session')
      setPaletteOpen(false)
      setToast(`Started “${session.title}” in ${project.name} with ${HARNESS_SHORT_NAMES[task.harness]}.`)
    } catch (error) { reportError(error); throw error }
  }, [activeHarness, bridge, projects, reportError, settingsState.updateSettings, workspace.activateWorkspace])
  const addOrReplaceProject = useCallback((project: ProjectRecord) => {
    setProjects((current) => {
      const absorbed = new Set([project.path, project.primaryFolder, ...project.folders])
      const kept = current.filter((item) => item.id === project.id || !absorbed.has(item.path) && !absorbed.has(item.primaryFolder))
      const existing = kept.findIndex((item) => item.id === project.id)
      if (existing < 0) return [...kept, project]
      return kept.map((item, index) => index === existing ? project : item)
    })
  }, [])
  const reviewHook = useStableCallback((project: ProjectRecord, commands: string[], label: string) => {
    if (project.inferred || project.readOnly || project.id !== activeProject?.id || project.harness !== activeProject.harness ||
        activeProject.readOnly || activeProject.inferred || activeCwd !== project.primaryFolder || activeProject.primaryFolder !== activeCwd) {
      setToast('Open the granted worktree before running its commands.')
      return
    }
    if (isProjectScriptBusy(projectScriptRef.current)) return reportError(new ProjectScriptBusyError())
    sendProjectScript({ type: 'REVIEW', review: { projectId: project.id, harness: project.harness, cwd: activeCwd, commands, label } })
  })
  const executeCheckout = useCallback(async (action: CheckoutAction) => {
    if (!bridge || !activeProject) return
    try {
      const result = await bridge.projects.executeCheckout(activeProject.id, action, activeProject.harness)
      if (result.kind === 'refused') throw new Error(result.message)
      if (result.kind !== 'applied') return
      addOrReplaceProject(result.project)
      newSession(result.project)
      const setup = result.worktreeSetup
      if (setup && (setup.copiedFiles.length || setup.skippedFiles.length || setup.setupCommands.length)) {
        const canReview = setup.setupCommands.length && !result.project.inferred && !result.project.readOnly
        setToast({
          message: `Worktree created. Copied ${setup.copiedFiles.length} files, skipped ${setup.skippedFiles.length}. ${setup.setupCommands.length} setup commands.`,
          action: canReview ? { label: 'Review setup', onAction: () => reviewHook(result.project, setup.setupCommands, 'Worktree setup') } : undefined,
        })
      }
    } catch (error) { reportError(error); throw error }
  }, [activeProject, addOrReplaceProject, bridge, newSession, reportError, reviewHook, setToast])

  const ensureWorkspaceTerminal = useCallback(async (allowGrant = false) => {
    if (workspaceTerminal || (!allowGrant && activeProject?.inferred)) return
    if (!activeProject || !activeCwd) return
    if (activeProject.inferred) {
      try { await grantProject(activeProject) } catch (error) { reportError(error); return }
    }
    setTerminalSessions((current) => {
      if (current.some((terminal) => terminal.workspaceKey === terminalWorkspaceKey)) return current
      return [...current, { id: crypto.randomUUID(), projectId: activeProject.id, workspaceKey: terminalWorkspaceKey, cwd: activeCwd, sessionPath: activeTerminalSessionPath }]
    })
  }, [activeCwd, activeProject, activeTerminalSessionPath, grantProject, reportError, terminalWorkspaceKey, workspaceTerminal])
  useEffect(() => {
    if (terminalOpen && !pendingTerminalCloseRef.current) void ensureWorkspaceTerminal(false)
  }, [terminalOpen, ensureWorkspaceTerminal])
  const toggleTerminal = useStableCallback(() => {
    if (terminalOpen && workspaceTerminal) closeTool('terminal')
    else {
      showTerminalDock()
      void ensureWorkspaceTerminal(true)
    }
  })
  useEffect(() => {
    settingsState.setTerminalOpen(terminalOpen)
  }, [settingsState.setTerminalOpen, terminalOpen])
  const setAgentTerminalOpen = useCallback((open: boolean) => {
    if (open === terminalOpen) return
    if (open) showTerminalDock()
    else closeTool('terminal')
  }, [terminalOpen, showTerminalDock, closeTool])
  const openAgentSettingsSection = useCallback((section: SettingsSection) => {
    setSettingsSectionRequest((current) => ({ section, id: current.id + 1 }))
  }, [])
  const selectOrFocusInspectorTab = useStableCallback((tab: InspectorTab) => {
    if (detachedTabs.focusTab(tab)) return
    if (fullWidth && tab !== 'browser') focus.send({ type: 'EXIT' })
    rightDock.selectTab(tab)
  })
  const setAgentInspectorOpen = useStableCallback((open: boolean) => {
    if (open && !rightDock.dockedTabs.length) rightDock.selectTab('summary')
    settingsState.setInspectorOpen(open)
  })
  // The desktop bridge still represents Terminal separately and has no Peek tab.
  const inspectorTab = [rightDock.focusedTab, ...visibleTabs].find((tab): tab is InspectorTab =>
    tab !== undefined && isStaticRightDockTabId(tab) && tab !== 'terminal' && tab !== 'peek') ?? 'summary'
  const agentDesktopUi = useAgentDesktopUi({
    bridge,
    view,
    activeSessionFilePath,
    activeRuntimeSessionFile,
    inspectorOpen: inspectorVisible,
    inspectorTab,
    inspectorExpanded: layout.inspectorExpanded,
    sidebarOpen: sidebarVisible,
    terminalOpen,
    settingsSection: settingsSectionRequest.section,
    compactLayout: layout.compactLayout,
    inspectorDetached,
    isInspectorTabDetached: (tab) => rightDock.detachedTabs.includes(tab),
    navigate,
    setInspectorTab: selectOrFocusInspectorTab,
    setInspectorOpen: setAgentInspectorOpen,
    setInspectorExpanded: layout.setInspectorExpanded,
    needsSidebarOverlay: layout.needsSidebarOverlay,
    setSidebarDrawerOpen: layout.setSidebarDrawerOpen,
    setSidebarOpen: settingsState.setSidebarOpen,
    setTerminalOpen: setAgentTerminalOpen,
    openSettingsSection: openAgentSettingsSection,
    setToast,
  })
  useEffect(() => {
    if (fullWidth) agentDesktopUi.noteUserLayoutAction()
  }, [fullWidth, agentDesktopUi.noteUserLayoutAction])
  const handleUserInspectorTabChange = useStableCallback((tab: RightDockTabId, paneId?: string) => {
    agentDesktopUi.noteUserLayoutAction()
    if (detachedTabs.focusTab(tab)) return
    revealDock()
    if (tab === 'terminal') void ensureWorkspaceTerminal(true)
    rightDock.selectTab(tab, paneId)
  })
  const handleUserCloseInspectorTab = useStableCallback((tab: RightDockTabId, paneId?: string) => {
    agentDesktopUi.noteUserLayoutAction()
    closeTool(tab, paneId)
  })
  const handleUserDetachInspectorTab = useStableCallback((tab: RightDockTabId) => {
    agentDesktopUi.noteUserLayoutAction()
    if (!rightDock.allOpenTabs.includes(tab)) {
      flushSync(() => rightDock.selectTab(tab))
    }
    void detachedTabs.detachTab?.(tab)
  })
  const handleUserDockInspectorTab = useStableCallback((tab: RightDockTabId) => {
    agentDesktopUi.noteUserLayoutAction()
    detachedTabs.dockTab(tab)
  })
  const handleUserDockAllInspectorTabs = useStableCallback(() => {
    agentDesktopUi.noteUserLayoutAction()
    detachedTabs.dockAll()
  })
  const handleUserToggleSidebar = useCallback(() => {
    agentDesktopUi.noteUserLayoutAction()
    if (fullWidth) {
      focus.send({ type: 'EXIT' })
      if (sidebarVisible) return
    }
    toggleSidebar()
  }, [agentDesktopUi.noteUserLayoutAction, toggleSidebar, fullWidth, focus.send, sidebarVisible])
  const handleUserToggleInspector = useStableCallback(() => {
    agentDesktopUi.noteUserLayoutAction()
    if (view === 'session' && !rightDock.dockedTabs.length) rightDock.selectTab('summary')
    toggleInspector()
  })
  useEffect(() => {
    if (!activeTerminalSession) { setTerminalSelection(undefined); return }
    // The shared terminal follows the visible session so only that session's
    // agent can read it; an unsaved new session unbinds it.
    setTerminalSessions((current) => current.map((terminal) => {
      if (terminal.id !== activeTerminalSession.id || terminal.sessionPath === activeTerminalSessionPath) return terminal
      return { ...terminal, sessionPath: activeTerminalSessionPath }
    }))
    setTerminalSelection(terminalDrawerRefs.current.get(activeTerminalSession.id)?.readSelectionContext())
  }, [activeTerminalSession?.id, activeTerminalSessionPath])
  // Stable identities keep the memoized Inspector and Composer from
  // re-rendering at streaming-frame rate; useStableCallback always dispatches
  // to the latest render's closures.
  const inspectorAutomations = useMemo(
    () => activeSession ? schedules.filter((task) => task.harness === activeHarness && task.target.kind === 'session' && task.target.sessionId === activeSession.id) : [],
    [activeHarness, activeSession, schedules],
  )
  const openAutomation = useCallback((id: string) => {
    setScheduleFocusId(id)
    setView('scheduled')
  }, [])
  const selectAgentTab = useStableCallback((tabId: string) => { setAgentPreviewSelected(false); agentBrowser.select(tabId) })
  const showBrowserPreview = useCallback(() => setAgentPreviewSelected(true), [setAgentPreviewSelected])
  const revealBrowserReference = useStableCallback(async (reference: BrowserReference) => {
    const sessionKey = activeRuntimeSessionFile ?? activeSessionFilePath
    if (!bridge || !sessionKey) return
    const tab = activeAgentTabs.find((item) => item.tabId === reference.tabId) ?? activeAgentTabs.find((item) => item.url === reference.pageUrl)
    if (tab?.backend !== 'extension') {
      setAgentPreviewSelected(!tab)
      if (tab) agentBrowser.select(tab.tabId)
      if (!detachedTabs.focusTab('browser')) {
        settingsState.setInspectorOpen(true)
        rightDock.selectTab('browser')
      }
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    }
    try {
      if (!await bridge.browser.revealSelection(sessionKey, tab?.tabId ?? 'preview', reference.pageUrl, reference.selector)) setToast('That element is no longer available on the current page.')
    } catch (error) { reportError(error) }
  })
  const previewContext = useStableCallback((webContentsId: number | null, sessionFile: string | null) => {
    if (bridge) void bridge.browser.setPreviewContext(webContentsId, sessionFile).catch(() => undefined)
  })
  const navigateAgentTab = useStableCallback((tabId: string, action: 'back' | 'forward' | 'reload') => {
    if (bridge) void bridge.browser.navigateTab(tabId, action).catch(reportError)
  })
  const grantActiveProject = useStableCallback(() => activeProject ? grantProject(activeProject).then(() => undefined).catch(reportError) : undefined)
  const removeQueuedMessage = useStableCallback((message: QueuedPrompt) => workspace.removeQueuedPrompt(message.id))
  const clearTerminalSelection = useStableCallback(() => {
    if (activeTerminalSession) terminalDrawerRefs.current.get(activeTerminalSession.id)?.clearSelection()
  })
  const handleOpenSessionReference = useStableCallback((sessionId: string, harness?: HarnessId) => {
    const session = sidebarSessions.find((candidate) => candidate.id === sessionId && (!harness || candidate.harness === harness) && !candidate.archived && candidate.depth === 0)
    if (session) void selectSession(session)
    else setToast('That referenced session is archived or no longer available.')
  })
  const [activeActivityScope, setActiveActivityScope] = useState<string>(() => {
    try {
      return window.localStorage.getItem('apex.activity.selected-space') || 'global'
    } catch {
      return 'global'
    }
  })
  const [activityScopeRequest, setActivityScopeRequest] = useState<{ scopeId: string; token: number }>()
  const navigateActivityScope = useStableCallback((scopeId: string) => {
    const resolved = scopeId || 'global'
    try {
      window.localStorage.setItem('apex.activity.selected-space', resolved)
    } catch {
      /* storage is optional */
    }
    setActiveActivityScope(resolved)
    setActivityScopeRequest((previous) => ({ scopeId: resolved, token: (previous?.token ?? 0) + 1 }))
    navigate('activity')
  })
  const switchHarness = useStableCallback((nextHarness: HarnessId) => {
    if (nextHarness === activeHarness) return
    pendingHarnessSessionRef.current = null
    if (nextHarness === 'native' && view === 'scheduled') navigate('session')
    void settingsState.updateSettings({ activeHarness: nextHarness })
  })
  const openHandoff = useStableCallback((endpoint: HandoffEndpoint) => {
    if (endpoint.kind === 'chief') {
      if (endpoint.sessionId !== 'chief') switchHarness(endpoint.sessionId.startsWith('native://') ? 'native' : 'pi')
      navigateActivityScope('global')
    } else handleOpenSessionReference(endpoint.sessionId)
  })
  const activitySessions = useMemo(() => {
    if (!otherHarnessSessions.length) return sessions
    const byPath = new Map<string, SessionRecord>()
    for (const session of sessions) byPath.set(session.filePath, session)
    for (const session of otherHarnessSessions) {
      if (!byPath.has(session.filePath)) byPath.set(session.filePath, session)
    }
    return [...byPath.values()]
  }, [otherHarnessSessions, sessions])
  const openAlertSession = useStableCallback((sessionId: string) => {
    const target = sidebarSessions.find((candidate) => candidate.id === sessionId && !candidate.archived)
    if (target) void selectSession(target)
    else handleOpenSessionReference(sessionId, sessionId.startsWith('native://') ? 'native' : 'pi')
  })
  const pendingLiveResumeRef = useRef<string | null>(null)
  const resumedLiveSessionRef = useRef<string | null>(null)
  useEffect(() => {
    if (liveHarness.status?.resumeSessionId && !pendingLiveResumeRef.current) {
      pendingLiveResumeRef.current = liveHarness.status.resumeSessionId
    }
    const targetId = pendingLiveResumeRef.current
    if (!targetId || resumedLiveSessionRef.current === targetId || !sidebarSessions.length) return
    const target = sidebarSessions.find((candidate) => !candidate.archived && (candidate.filePath === targetId || candidate.id === targetId))
    if (!target) return
    resumedLiveSessionRef.current = targetId
    pendingLiveResumeRef.current = null
    void selectSession(target)
  }, [liveHarness.status?.resumeSessionId, selectSession, sidebarSessions])
  const coordinatorAlerts = useCoordinatorAlerts({
    bridge,
    view,
    activeScopeId: activeActivityScope,
    activeSessionId: workspace.activeSessionId,
    sessions: sidebarSessions,
    liveBySession,
    onNavigateActivity: navigateActivityScope,
    onOpenSession: openAlertSession,
    setToast,
  })
  const startProjectScript = useCallback(async (target: ProjectScriptTarget) => {
    if (!bridge || !activeProject || !activeCwd) throw new Error('Project scripts are available in the desktop app for an active project.')
    if (isProjectScriptBusy(projectScriptRef.current)) throw new ProjectScriptBusyError()
    sendProjectScript({ type: 'REQUEST' })
    try {
      const project = activeProject.inferred ? await grantProject(activeProject) : activeProject
      const kind: ProjectScriptKind = typeof target === 'string' ? target : 'run'
      const command = typeof target === 'string' ? (project.scripts?.[target]?.trim() ?? '') : target.command.trim()
      const label = typeof target === 'string' ? (target === 'setup' ? 'Setup' : 'Run') : (target.label?.trim() || 'Run')
      if (!command) throw new Error(`Configure a ${kind} command first.`)
      if (kind === 'setup') {
        const scripts = await bridge.projects.markSetupStarted(project.id, command, project.harness)
        patchProjectScripts(project.id, scripts)
      }
      const run: ProjectScriptRun = { requestId: crypto.randomUUID(), projectId: project.id, harness: project.harness, kind, command }
      showTerminalDock()
      const existing = terminalSessions.find((terminal) => terminal.workspaceKey === terminalWorkspaceKey)
      if (existing) {
        sendProjectScript({ type: 'START', run: { ...run, drawerId: existing.id } })
      } else {
        const drawerId = crypto.randomUUID()
        const tabId = crypto.randomUUID()
        const started = { ...run, drawerId, tabId }
        sendProjectScript({ type: 'START', run: started })
        setTerminalSessions((current) => [...current, {
          id: drawerId,
          projectId: project.id,
          workspaceKey: terminalWorkspaceKey,
          cwd: activeCwd,
          sessionPath: activeTerminalSessionPath,
          initialCommand: {
            id: tabId,
            command,
            label,
            onExit: (outcome) => finishProjectScriptRun(started, outcome),
          },
        }])
      }
    } catch (error) {
      sendProjectScript({ type: 'ABORT' })
      throw error
    }
  }, [activeCwd, activeProject, activeTerminalSessionPath, bridge, finishProjectScriptRun, grantProject, patchProjectScripts, sendProjectScript, showTerminalDock, terminalWorkspaceKey, terminalSessions])
  const runToolbarScript = useStableCallback((target: ProjectScriptTarget) => {
    if (typeof target !== 'string' && target.hookCommands && activeProject) {
      return reviewHook(activeProject, target.hookCommands, target.label ?? 'Worktree commands')
    }
    void startProjectScript(target).then(() => {
      const url = typeof target === 'string' ? undefined : autoPreview(target)
      if (url) openTerminalLink(url, false)
    }).catch(reportError)
  })
  const review = projectScript.context.review
  const closeReview = () => sendProjectScript({ type: 'CANCEL' })
  const confirmReview = () => {
    if (!review || projectScriptRef.current.context.review !== review) return
    closeReview()
    if (activeProject?.id !== review.projectId || activeProject.harness !== review.harness || activeProject.readOnly ||
        activeProject.inferred || activeCwd !== review.cwd || activeProject.primaryFolder !== review.cwd) {
      setToast('Worktree changed. Commands were not started.')
      return
    }
    const separator = /cmd\.exe$/i.test(settingsState.settings.terminalShell) ? ' && ' : '\n'
    runToolbarScript({ command: review.commands.join(separator), label: review.label })
  }
  const stopProjectScript = useCallback(() => {
    const run = projectScriptRef.current.context.run
    if (!run) return
    finishProjectScriptRun(run, { cancelled: true })
    if (!run.drawerId || !run.tabId) return
    const drawer = terminalDrawerRefs.current.get(run.drawerId)
    if (drawer) drawer.stopCommand(run.tabId)
    else setTerminalSessions((current) => current.filter((terminal) => terminal.id !== run.drawerId))
  }, [finishProjectScriptRun])
  useEffect(() => {
    const run = activeProjectScriptRun
    if (!run || run.tabId || !run.drawerId) return
    const drawer = terminalDrawerRefs.current.get(run.drawerId)
    if (!drawer) return
    try {
      const tabId = drawer.runCommand(run.command, run.kind === 'setup' ? 'Setup' : 'Run', (outcome) => finishProjectScriptRun(run, outcome))
      sendProjectScript({ type: 'TAB_STARTED', tabId })
    } catch (error) {
      finishProjectScriptRun(run, { error: error instanceof Error ? error.message : 'Unable to start terminal' })
      reportError(error)
    }
  }, [activeProjectScriptRun, finishProjectScriptRun, reportError, sendProjectScript, terminalDrawerRevision])
  useEffect(() => {
    const scripts = activeProject?.scripts
    if (!activeProject || !scripts || !setupNeedsRun(scripts) || isProjectScriptBusy(projectScriptRef.current)) return
    void startProjectScript('setup').catch((error: unknown) => {
      if (!(error instanceof ProjectScriptBusyError)) reportError(error)
    })
  }, [activeProject?.id, activeProject?.scripts, activeProjectScriptRun, reportError, startProjectScript])
  const toggleVoice = useCallback(() => {
    const nextOpen = !voiceOrbOpen
    setFocusPetVoiceControl(nextOpen)
    setRestorePetVoiceFocus(false)
    setVoiceOrbOpen(nextOpen)
  }, [voiceOrbOpen])
  const handleToggleVoice = useCallback(() => {
    if (layout.sidebarOverlay && sidebarVisible && !voiceOrbOpen) toggleSidebar()
    toggleVoice()
  }, [layout.sidebarOverlay, sidebarVisible, voiceOrbOpen, toggleSidebar, toggleVoice])
  const revealSession = () => {
    if (layout.compactLayout && inspectorDocked) toggleInspector()
    navigate('session')
  }
  const returnToComposer = useRef(false)
  const backToSession = useStableCallback(() => {
    agentDesktopUi.noteUserLayoutAction()
    returnToComposer.current = true
    revealSession()
  })
  useEffect(() => {
    if (view !== 'session' || !returnToComposer.current) return
    returnToComposer.current = false
    // The terminal refits and focuses on its first frame. An explicit Back targets the draft instead.
    const frame = requestAnimationFrame(() => browserAnnotations.focusComposer?.())
    return () => cancelAnimationFrame(frame)
  }, [view, browserAnnotations.focusComposer])
  const handleUserToggleTerminal = useStableCallback(() => {
    agentDesktopUi.noteUserLayoutAction()
    if (fullWidth) focus.send({ type: 'EXIT' })
    if (terminalOpen) browserAnnotations.focusComposer?.()
    toggleTerminal()
  })
  const setSkillEnabled = useStableCallback(async (input: SkillStateInput) => {
    if (!bridge?.plugins.setSkillEnabled) {
      return { ok: false, output: 'Skill toggles are only available in the desktop app.' }
    }
    try {
      return await bridge.plugins.setSkillEnabled(input, activeHarness)
    } catch (error) {
      return { ok: false, output: errorMessage(error) }
    }
  })
  const openMcpHubSettings = useStableCallback(() => {
    setSettingsSectionRequest((current) => ({ section: 'agent', id: current.id + 1 }))
    setView('settings')
  })
  const sidebarActions = useSidebarActions({
    onPeekSession: session => {
      setPeekSessionPath(session.filePath)
      setView('session')
      handleUserInspectorTabChange('peek')
    },
    onSelectProject: selectProject, onSelectSession: selectSession, onNewSession: newSession,
    onAddProject: () => { void addProject() }, onRemoveProject: (project) => { void removeProject(project) },
    onSetProjectSortMode: setProjectSortMode, onTogglePinProject: (project) => { void togglePinProject(project) },
    onClose: toggleSidebar,
    onRenameSession: renameSession, onArchiveSession: (session) => setSessionArchived(session, true),
    onOpenSessionInHarness: (session, targetHarness) => { void openSessionInHarness(session, targetHarness) },
    onOpenInVsCode: openPathInVsCode,
  })

  const selectPreviousSession = usePreviousSession(workspace.activeSessionId, chatSessions, (session) => void selectSession(session), () => setToast('There is no previous session to return to yet.'))
  const sessionHistory = useSessionHistory({
    activeSessionId: workspace.activeSessionId,
    sessions: chatSessions,
    onSelectSession: (session) => { void selectSession(session) },
    onMissing: (direction) => setToast(direction === 'back' ? 'No earlier session in history.' : 'No newer session in history.'),
  })
  const [editorRequest, setEditorRequest] = useState<EditorRequest | null>(null)
  const editorRequestId = useRef(0)
  const handleOpenFileInEditor = useStableCallback((target: EditorTarget) => {
    setEditorRequest({ ...target, id: ++editorRequestId.current })
    openInspectorTab('editor')
  })
  const handleOpenVsCodeFile = useStableCallback((path: string, line?: number) => {
    const target = linkedTarget({ path, line }, editorBridge.matchingWindow, activeProject, activeCwd, activeHarness)
    if (target) handleOpenFileInEditor(target)
    else openPathInVsCode(path, line)
  })
  const handleEditorRequest = useCallback((id: number) => {
    setEditorRequest(current => current?.id === id ? null : current)
  }, [])
  const autocompleteEngine = firstNativeEngine(engineForModelKey(provider.model), workspace.runtime?.engine) ?? DEFAULT_NATIVE_ENGINE
  const getRecentComposerTurns = useStableCallback(() => extractRecentComposerTurns(workspace.messages))
  const typeaheadEnabled = !isCustomAcpEngine(autocompleteEngine) && Boolean(settingsState.settings.composerAutocomplete && isNativeModelKey(provider.model) && activeCwd)
  const composerTypeahead = useMemo(() => ({
    enabled: typeaheadEnabled,
    engine: autocompleteEngine,
    cwd: activeCwd,
    getRecentTurns: getRecentComposerTurns,
  }), [typeaheadEnabled, autocompleteEngine, activeCwd, getRecentComposerTurns])
  const handleDraftInserted = useStableCallback((id: string | number) => {
    if (typeof id === 'string') extension.consumeEditorDraft(id)
    else if (seededSessionDraft?.id === id) setSeededSessionDraft(undefined)
    else if (referenceDraft?.id === id) setReferenceDraft(undefined)
    else taskWorkflow.draftInserted(id)
  })
  const clearDesignPins = useStableCallback(() => designWorkspace.clearPins())
  const focusDesignPin = useStableCallback((pin: DesignPin) => {
    setView('session')
    openInspectorTab('design')
    designWorkspace.setActiveFile(pin.file)
  })
  const handleToggleEditorAutocomplete = useCallback((enabled: boolean) => {
    void settingsState.updateSettings({ editorAutocomplete: enabled })
  }, [settingsState.updateSettings])
  const showInspectorTab = (tab: InspectorTab) => { setView('session'); openInspectorTab(tab) }
  // With the Agents panel already showing, its shortcut steps through the live agents.
  const showAgentsOrNextLive = () => {
    const specialistsVisible = toolVisible('specialists')
    const next = view === 'session' && specialistsVisible && activeSessionFilePath
      ? nextLiveSpecialistId(specialistRosters[activeSessionFilePath] ?? [], selectedSpecialist?.sessionKey === terminalSessionKey ? selectedSpecialist.id : null)
      : undefined
    if (next) openSpecialist(next)
    else showInspectorTab('specialists')
  }
  const activeColumn = rightDock.layout.columns.find(column => column.rows.some(row => row.pane.id === rightDock.activePaneId))
  const canSplitX = layout.canFitTwoColumns && !rightDock.hasMultiColumn
  const canSplitY = (activeColumn?.rows.length ?? 0) < 2
  const changeDockLayout = useStableCallback((change: () => void) => {
    agentDesktopUi.noteUserLayoutAction()
    revealDock()
    change()
  })
  const dockCommand = useStableCallback((action: 'split-right' | 'split-down' | 'equalize' | 'reset') => {
    changeDockLayout(() => {
      if (action === 'reset') return rightDock.resetDefaultLayout()
      if (!rightDock.dockedTabs.length) rightDock.selectTab('summary')
      if (action === 'equalize') return rightDock.equalizeAll()
      if (action === 'split-right' ? !canSplitX : !canSplitY) return setToast('There is no room for another pane in that direction.')
      rightDock.splitPane(rightDock.activePaneId || 'dock-main', action === 'split-right' ? 'horizontal' : 'vertical')
    })
  })
  useAppShortcuts({
    'split-right': () => dockCommand('split-right'), 'split-down': () => dockCommand('split-down'),
    'navigate-back': sessionHistory.onGoBack, 'navigate-forward': sessionHistory.onGoForward,
    'open-palette': () => setPaletteOpen(true),
    'new-session': () => newSession(),
    'open-browser': () => openBrowser(),
    'toggle-sidebar': handleUserToggleSidebar,
    'toggle-terminal': handleUserToggleTerminal,
    'open-settings': () => navigate('settings'),
    'close-palette': () => setPaletteOpen(false),
    'back-to-session': backToSession,
    'previous-session': selectPreviousSession,
    'inspector-changes': () => showInspectorTab('changes'), 'inspector-summary': () => showInspectorTab('summary'), 'inspector-specialists': showAgentsOrNextLive, 'inspector-files': () => showInspectorTab('files'), 'inspector-browser': () => openBrowser(), 'inspector-design': () => showInspectorTab('design'),
  }, view, platform)

  const externalSessionRunning = Boolean(activeSession?.status === 'running' && workspace.runtime?.sessionFile !== activeSession.filePath)
  const queuedMessages = useMemo<QueuedPrompt[]>(
    () => workspace.pendingQueuedPrompts.filter((pending) => pending.intent === 'queue'),
    [workspace.pendingQueuedPrompts],
  )
  useEffect(() => {
    if (!bridge || workspace.loadingSession || busy || workspace.runtime?.isStreaming || externalSessionRunning || submitting || queuedFlushRef.current || queuedMessages.length === 0) return
    const next = queuedMessages[0]
    // Idle failures never reach agent_end, so a failed head retries on a timer.
    if (next.flushAttemptFailed || agentTurn.matches({ queue: 'failed' })) {
      const retry = window.setTimeout(() => { workspace.clearQueuedPromptFlushFailures(); sendAgentTurn({ type: 'FLUSH_RETRY' }) }, QUEUE_FLUSH_RETRY_MS)
      return () => window.clearTimeout(retry)
    }
    queuedFlushRef.current = true; sendAgentTurn({ type: 'FLUSH_START' })
    void sendPrompt(next.text, [], 'queue', next.id).then(() => sendAgentTurn({ type: 'FLUSH_DONE' }), () => sendAgentTurn({ type: 'FLUSH_FAILED' })).finally(() => { queuedFlushRef.current = false })
  }, [agentTurn, bridge, busy, externalSessionRunning, queuedMessages, sendAgentTurn, sendPrompt, submitting, workspace.clearQueuedPromptFlushFailures, workspace.loadingSession, workspace.runtime?.isStreaming])

  const [referenceDraft, setReferenceDraft] = useState<{ id: number; text: string } | { id: number; session: SessionRecord }>()
  const referenceDraftId = useRef(0)
  const mentionFile = useCallback((path: string) => setReferenceDraft({ id: --referenceDraftId.current, text: `@${path}` }), [])
  const handleWidgetFeedback = useCallback((text: string) => {
    const trimmed = text.trim()
    if (!trimmed) return
    setReferenceDraft({ id: --referenceDraftId.current, text: trimmed })
  }, [])
  const mentionSession = useStableCallback((session: SessionRecord) => {
    if (layout.sidebarOverlay) layout.setSidebarDrawerOpen(false)
    setReferenceDraft({ id: --referenceDraftId.current, session })
  })
  const peekSession =
    (peekSessionPath
      ? sidebarSessions.find((session) => session.filePath === peekSessionPath)
        ?? sessions.find((session) => session.filePath === peekSessionPath)
      : null) ?? null
  const peekStatus = peekSession ? liveBySession[peekSession.filePath]?.phase : undefined
  const peekHistory = useQuery({
    queryKey: ['session-peek', peekSession?.filePath, peekSession?.updatedAt, peekStatus],
    queryFn: () => bridge && peekSession ? bridge.sessions.read(peekSession.filePath) : EMPTY_MESSAGES,
    enabled: Boolean(bridge && peekSession && toolVisible('peek')),
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === peekSession?.filePath ? previous : undefined,
    networkMode: 'always', refetchOnWindowFocus: false, refetchOnReconnect: false,
  }, queryClient)
  useEffect(() => { if (peekHistory.error) reportError(peekHistory.error) }, [peekHistory.error, reportError])
  const quoteToMain = useStableCallback((text: string, session: SessionRecord) => {
    const quote = text.trim().split(/\r?\n/).map(line => '> ' + line).join('\n')
    setReferenceDraft({ id: --referenceDraftId.current, text: session.title + '\n' + quote + '\n\n' })
  })
  const canMentionSession = view === 'session' && activeProject && !activeOwner && !workspace.loadingSession
    && !(layout.compactLayout && inspectorDocked)
  const canMentionPeekSession = Boolean(
    canMentionSession && peekSession && !peekSession.archived && peekSession.depth === 0 && peekSession.id !== activeSession?.id,
  )
  const activityControls = useActivityControls({ bridge, compactLayout: layout.compactLayout, workspace, pendingByRuntime: extension.pendingByRuntime, respondForRuntime: extension.respondForRuntime, openForRuntime: extension.openForRuntime, showExtensionUi: extension.showExtensionUi, sendPrompt, setSessions, reportError })
  const handlePeekReply = useStableCallback(async (session: SessionRecord, text: string, mode: 'steer' | 'follow-up', runtimeId?: string) => {
    await activityControls.onSendReply?.(session, text, mode, runtimeId)
    void queryClient.invalidateQueries({ queryKey: ['session-peek', session.filePath] })
  })
  const peekIsLive = Boolean(peekSession && (liveBySession[peekSession.filePath] || workspace.activeSessionId === peekSession.id))
  const peekCanFollowUp = Boolean(
    bridge && peekSession && !peekSession.archived && peekSession.depth === 0 && (peekSession.harness !== 'native' || peekIsLive),
  )
  const peek = useMemo(() => rightDock.allOpenTabs.includes('peek') ? {
    session: peekSession, liveStatus: peekStatus, messages: peekHistory.data ?? EMPTY_MESSAGES, loading: peekHistory.isLoading,
    canFollowUp: peekCanFollowUp, onSendReply: bridge ? handlePeekReply : undefined,
    sessions: sidebarSessions, activeSessionId: workspace.activeSessionId, onSelectSession: (session: SessionRecord) => setPeekSessionPath(session.filePath),
    onSwapToMain: selectSession, onMentionSession: canMentionPeekSession ? mentionSession : undefined, onQuoteToMain: quoteToMain,
    onClose: () => handleUserCloseInspectorTab('peek'),
  } : undefined, [rightDock.allOpenTabs, peekSession, peekStatus, peekHistory.data, peekHistory.isLoading, peekCanFollowUp, bridge, handlePeekReply, sidebarSessions, workspace.activeSessionId, selectSession, canMentionPeekSession, mentionSession, quoteToMain, handleUserCloseInspectorTab])
  const [seededSessionDraft, setSeededSessionDraft] = useState<{ id: number; text: string }>()
  const handleStartSessionFromExcerpt = useStableCallback((excerpt: { source: string; text: string; path?: string; range?: string }) => {
    const trimmed = excerpt.text.trim()
    if (!trimmed) return
    const header = excerpt.path ? `> From \`${excerpt.path}\`${excerpt.range ? ` (${excerpt.range})` : ''}:\n` : ''
    const quoted = trimmed.split(/\r?\n/).map((line) => `> ${line}`).join('\n')
    newSession()
    setSeededSessionDraft({ id: Date.now(), text: `${header}${quoted}\n\n` })
  })
  const taskWorkflow = useTaskWorkflowCommands({ bridge: catalogReady ? bridge : null, takeSelectionRead: workspace.takeSelectionRead, session: activeSession, runtime: workspace.runtime, busy: busy || submitting || externalSessionRunning, loading: workspace.loadingSession, setSessions, selectSession, onStartSessionFromExcerpt: handleStartSessionFromExcerpt, reportError, workspaceRef: workspace.workspaceRef, onSend: sendPrompt })
  const editorDraft = useMemo(() => extension.editorDraft && { ...extension.editorDraft, prepend: true as const }, [extension.editorDraft])
  const sessionActions = useMemo(() => <TaskWorkflowFinished workflow={taskWorkflow} />, [taskWorkflow])
  const sessionControls = useMemo(() => (
    <SessionControls projects={projects} sessions={sidebarSessions} liveBySession={liveBySession} specialistRosters={specialistRosters} clearedAttention={clearedAttention} activeSessionId={view === 'session' ? workspace.activeSessionId : undefined} platform={platform} onNewSession={newSession} onSelectSession={selectSession} />
  ), [projects, sidebarSessions, liveBySession, specialistRosters, clearedAttention, workspace.activeSessionId, view, platform, newSession, selectSession])
  const handleEditorAsk = useStableCallback((event: EditorBridgeAskEvent) => {
    const activeSessionFile = taskWorkflow.context.sessionFile
    if (!activeSessionFile) return setToast('Open a chat before attaching a selection from VS Code.')
    if (!event.selection.trim() || event.selection.length > EXCERPT_LIMIT) return setToast('Select 1 to 32,768 characters in VS Code.')
    taskWorkflow.context.attach({
      source: 'VS Code', path: event.relativePath, range: `L${event.startLine}-L${event.endLine}`,
      text: event.selection, sessionFile: activeSessionFile,
    })
    setToast(`Attached ${event.relativePath}:${event.startLine}-${event.endLine} from VS Code`)
  })
  useEffect(() => window.apex?.editorBridge?.onAsk(handleEditorAsk), [handleEditorAsk])
  const dockedQuestion = view === 'session' && !activeOwner && extension.extensionUi?.request.method === 'questionnaire'
    && extension.extensionUi.runtimeId === workspace.runtime?.runtimeId ? extension.extensionUi : null
  const page = view === 'projects' ? <ProjectsPage harness={activeHarness} onProjectsChanged={setProjects} projects={projects} sortMode={settingsState.settings.projectSortMode} onSortChange={setProjectSortMode} onAdd={() => void addProject()} onOpen={selectProject} onRemove={(project) => void removeProject(project)} onTogglePin={(project) => void togglePinProject(project)} />

    : view === 'scheduled' ? <ScheduledPage harness={activeHarness} schedules={schedules} projects={projects} sessions={chatSessions} models={provider.catalog?.models ?? EMPTY_MODELS} lastSelectedModel={provider.model} error={scheduleError} initialProjectId={activeProject?.id} initialSessionId={activeSession?.id} selectedScheduleId={scheduleFocusId} onCreate={createSchedule} onUpdate={updateSchedule} onPause={(id: string) => mutateSchedule(() => bridge!.schedules.pause(id))} onResume={(id: string) => mutateSchedule(() => bridge!.schedules.resume(id))} onDelete={(id: string) => mutateSchedule(() => bridge!.schedules.delete(id))} onRunNow={(id: string) => mutateSchedule(() => bridge!.schedules.runNow(id))} onPreview={async (timing: ScheduleTiming) => bridge ? bridge.schedules.preview(timing, 3) : { timing, occurrences: [] }} onOpenSession={openScheduledSession} />
    : view === 'quota' ? <QuotaPage quota={bridge?.quota ?? null} onOpenExternal={openExternal} />
    : view === 'plugins' ? <PluginsPage harness={activeHarness} skills={pluginSkills.skills} warnings={pluginSkills.warnings} loading={pluginSkills.loading} activeProjectPath={activeProject?.primaryFolder} askUserEnabled={settingsState.settings.askUserEnabled} onSetAskUserEnabled={(enabled) => settingsState.updateSettings({ askUserEnabled: enabled })} browserEnabled={settingsState.settings.browserEnabled} onSetBrowserEnabled={(enabled) => settingsState.updateSettings({ browserEnabled: enabled })} computerUseEnabled={settingsState.settings.computerUseEnabled} onSetComputerUseEnabled={(enabled) => settingsState.updateSettings({ computerUseEnabled: enabled })} onOpenExternal={openExternal} onRefresh={pluginSkills.refresh} onInstall={installSkill} onInstallExtension={installExtension} onSetMcpSupport={setMcpSupport} onConnectMcp={connectMcp} onSetMcpEnabled={setMcpEnabled} onSetSkillEnabled={setSkillEnabled} onOpenMcpHub={openMcpHubSettings} onMutateCapability={mutateCapability} />
    : view === 'settings' ? <SettingsPage initialSection={settingsSectionRequest.section} initialSectionRequestId={settingsSectionRequest.id} settings={settingsState.settings} meta={meta} projects={projects} activeProjectPath={activeProject?.primaryFolder} providerCatalog={provider.catalog} voice={bridge?.voice ?? null} pets={bridge?.pets ?? null} updateState={appUpdates.state} onCheckForUpdates={appUpdates.check} onUpdate={settingsState.updateSettings} onSwitchHarness={switchHarness} onRefreshHarnesses={refreshDetectedHarnesses} onReloadRuntime={reloadRuntime} reloadRuntimeDisabled={busy || submitting || !bridge} onRefreshProviders={() => provider.refresh(true)} onSetProviderEnabled={provider.setEnabled} onSetAllProvidersEnabled={provider.setAllEnabled} onSetAllProvidersDisabled={provider.setAllDisabled} onSetModelEnabled={provider.setModelEnabled} onResetBrowser={async () => {
        if (!bridge) throw new Error('Browser data can only be cleared in the desktop app.')
        if (!await bridge.settings.resetBrowserData()) { const error = new Error('Apex could not clear all browser data. Close active downloads and try again.'); reportError(error); throw error }
        setBrowserGeneration((value) => value + 1)
      }} onOpenDocs={() => openExternal(HARNESS_PROVIDER_DOCS[activeHarness])} /> : null

  const sendSuggestion = useStableCallback((prompt: string) => { void sendPrompt(prompt).catch(() => undefined) })
  const handleOpenSessionInHarness = useStableCallback((session: SessionRecord, targetHarness: HarnessId) => { void openSessionInHarness(session, targetHarness) })
  const transcriptActive = busy || activeSession?.status === 'running'
  // Delay the first handoff list until project grants are known, but keep a
  // notification click received while the window is starting up.
  const pendingHandoff = useRef<HandoffOpenAlertPayload | undefined>(undefined)
  useEffect(() => {
    if (!initialized) return bridge?.handoffs?.onOpenAlert?.(payload => { pendingHandoff.current = payload })
  }, [bridge, initialized])
  const handoffs = useMemo<HandoffApi | undefined>(() => {
    const api = bridge?.handoffs
    if (!initialized || !api) return
    if (!api.onOpenAlert) return api
    const subscribe = api.onOpenAlert
    return {
      ...api,
      onOpenAlert(listener) {
        if (pendingHandoff.current) {
          listener(pendingHandoff.current)
          pendingHandoff.current = undefined
        }
        return subscribe(listener)
      },
    }
  }, [bridge, initialized])
  const handoffSessionId = handoffs && activeSession?.depth === 0 && !activeSession.archived && !activeOwner && !workspace.loadingSession && activeProject && !activeProject.inferred && !activeProject.readOnly ? activeSession.id : undefined
  const grantKey = useMemo(() => JSON.stringify(projects.map(p => [p.id, p.folders, p.readOnly]).sort()), [projects])
  const terminals = useMemo<RightDockWorkspaceProps['terminals']>(() => terminalSessions.map(terminal => ({
    id: terminal.id, visible: terminal.id === activeTerminalSession?.id,
    ref: handle => {
      if (handle) terminalDrawerRefs.current.set(terminal.id, handle)
      else terminalDrawerRefs.current.delete(terminal.id)
    },
    cwd: terminal.cwd, sessionPath: terminal.sessionPath, shell: settingsState.settings.terminalShell,
    initialCommand: terminal.initialCommand, startEmpty: terminal.startEmpty,
    jobs: backgroundJobs.jobs.filter(job => jobInFolder(job, terminal.cwd)), jobOutput: backgroundJobs.output,
    onStopJob: key => { void bridge?.backgroundJobs.stop(key).catch(reportError) },
    onDismissJob: key => { void bridge?.backgroundJobs.dismiss(key).catch(reportError) },
    onClose: () => {
      if (detachedTabs.popups.terminal) {
        pendingTerminalCloseRef.current = terminal.id
        detachedTabs.closeTab('terminal')
      } else {
        closeTool('terminal')
        closeTerminal(terminal.id)
      }
    },
    onError: reportError, onOpenLink: openTerminalLink,
    onReady: () => setTerminalDrawerRevision(revision => revision + 1),
    onInitialCommandConsumed: () => setTerminalSessions(current => current.map(item => item.id === terminal.id ? { ...item, initialCommand: undefined } : item)),
    onSelectionChange: selection => { if (terminal.id === activeTerminalSession?.id) setTerminalSelection(selection) },
  })), [terminalSessions, activeTerminalSession?.id, settingsState.settings.terminalShell, backgroundJobs.jobs,
    backgroundJobs.output, bridge, reportError, closeTool, closeTerminal, openTerminalLink])
  return <MotionConfig reducedMotion={settingsState.settings.reduceMotion ? 'always' : 'user'}><FailureDismissals><I18nProvider preference={settingsState.settings.locale}><InspectorWindowContext value={view === 'activity' ? activityWindow : DOCKED_INSPECTOR_WINDOW}><TaskWorkflowContext.Provider value={taskWorkflow.context}><HandoffHub api={handoffs} open={openHandoff} notify={setToast} grantKey={grantKey}><div className={`app-shell ${stylex.props(workbenchStyles.appShell).className ?? ""}`} style={{ '--sidebar-width': `${layout.sidebarWidth}px` } as CSSProperties} aria-busy={!initialized} data-platform={platform} data-ready={initialized ? 'true' : 'false'}>
    {startupReady && <WorkspaceSubscriptions cwd={activeCwd} sessions={chatSessions} activeSessionId={workspace.activeSessionId} liveBySession={liveBySession} onEditor={setEditorBridge} onRosters={setTrackedRosters} />}
    <div {...stylex.props(fullWidth ? focusStyles.hidden : focusStyles.contents)}>
    <ControlTooltips />
    <AppRail instant={panelInstant} view={view} activeHarness={activeHarness} platform={platform} onNavigate={navigate} activityAlertCount={coordinatorAlerts.totalUnreadCount} activityAlertUrgent={coordinatorAlerts.hasUrgentUnread} sidebarOpen={sidebarVisible} onToggleSidebar={handleUserToggleSidebar} />
    <AnimatePresence initial={false} custom={panelInstant} presenceAffectsLayout={false}>
    {sidebarVisible ? <Sidebar key="sidebar" onMentionSession={canMentionSession ? mentionSession : undefined} instant={panelInstant} finishedSessions={taskWorkflow.context.finished} taskActionPending={taskWorkflow.pending} sideConversations={taskWorkflow.children} onOpenSideConversation={taskWorkflow.navigate} projects={projects} sessions={sidebarSessions} loading={catalogLoading} clearedAttention={clearedAttention} liveBySession={liveBySession} specialistRosters={specialistRosters} openSpecialistId={((rightDock.focusedTab && getSpecialistIdFromDockTab(rightDock.focusedTab)) ?? (selectedSpecialist?.sessionKey === terminalSessionKey && toolVisible('specialists') ? selectedSpecialist.id : null))} onOpenSpecialist={openSessionSpecialist} activeProjectId={activeProject?.id} activeSessionId={workspace.activeSessionId} activeView={view} activeHarness={activeHarness} projectSortMode={settingsState.settings.projectSortMode} {...sidebarActions} runtimeOwners={runtimeOwners} overlay={layout.sidebarOverlay} platform={platform} /> : null}
    </AnimatePresence>
    {sidebarVisible && !layout.sidebarOverlay ? <ResizeHandle orientation="vertical" edge="end" cssVariable="--sidebar-width" scopeSelector=".app-shell" label="Resize sidebar" value={layout.sidebarWidth} min={SIDEBAR_MIN} max={layout.sidebarMax} defaultValue={SIDEBAR_DEFAULT} onChange={layout.setSidebarWidth} /> : null}
    <PanelScrim panel="sidebar" visible={sidebarVisible && layout.sidebarOverlay} instant={panelInstant} onClose={toggleSidebar} />
    </div>
    <div className={`workbench ${stylex.props(workbenchStyles.workbench).className ?? ""}`} inert={layout.sidebarOverlay && sidebarVisible ? true : undefined}>
      <TitleToolbar navigationHistory={sessionHistory} browserFocused={fullWidth} instant={panelInstant} sidebarOpen={sidebarVisible}
        activeHarness={activeHarness} vscodeLinked={Boolean(editorBridge.matchingWindow)} activeProjectScriptKind={activeProjectScriptKind(activeProjectScriptRun, activeProject?.id)}
        onRunProjectScript={runToolbarScript} onStopProjectScript={stopProjectScript} onOpenInVsCode={bridge ? sidebarActions.onOpenInVsCode : undefined}
        onBackToSession={backToSession} sessionActions={sessionActions} liveHarnessSlot={liveHarnessSlot} project={view === 'session' ? activeProject : undefined} sessionTitle={activeSession?.title} gitBranch={git.branch} view={view} productName={HARNESS_PRODUCT_NAMES[activeHarness]} inspectorOpen={inspectorVisible} inspectorDetached={inspectorDetached} onToggleInspector={activityDetached ? activityWindow.toggle : allSessionTabsDetached ? handleUserDockAllInspectorTabs : handleUserToggleInspector} platform={platform} />
      <WorkspaceTransition><div className={`workbench__content ${stylex.props(workbenchStyles.workbenchContent).className ?? ""}`}>
      {/* Keep the terminal host mounted across pages. Unmounting a terminal ends its shell. */}
      {view === 'session' || terminalSessions.length > 0 ? <div ref={view === 'session' ? layout.workspaceRowRef : null} hidden={view !== 'session'} className={`session-workspace ${stylex.props(workbenchStyles.sessionWorkspace, fullWidth && focusStyles.workspace, view !== 'session' && workbenchStyles.hiddenWorkspace).className ?? ""}`} style={{ '--inspector-width': fullWidth ? '100vw' : `${layout.inspectorWidth}px` } as CSSProperties}>
        <div ref={view === 'session' ? layout.sessionWorkspaceRef : null} inert={inspectorDrawer || undefined} className={`conversation-column ${stylex.props(workbenchStyles.conversationColumn, fullWidth && focusStyles.overlay).className ?? ""}`}>
          {view === 'session' ? <>
          {!fullWidth && <TaskWorkflowNotice workflow={taskWorkflow} />}
          <main className={`${fullWidth ? 'browser-focus-pane' : 'conversation-pane'} ${stylex.props(workbenchStyles.conversationPane, [responsiveStyles.conversationPane, responsiveLayoutStyles.conversationPane], fullWidth && focusStyles.pane).className ?? ""}`}>
            {!fullWidth ? <ChatParticleBackdrop active={workspace.messages.length > 0} /> : null}
            <div {...stylex.props(fullWidth ? focusStyles.hidden : focusStyles.contents)}>
            <Suspense fallback={<LoadingPanel label="conversation" />}>
              <TranscriptHeader instant={panelInstant} scrollRef={transcriptScrollRef} active={transcriptActive} loading={workspace.loadingSession}>{sessionControls}</TranscriptHeader>
              <SessionHistoryTransition sessionKey={historyKey} instant={panelInstant}>
                {/* The outgoing transcript keeps its own task state during its exit. */}
                <TaskWorkflowContext.Provider value={taskWorkflow.context}>
                  <InteractiveChatProvider sessionKey={activeSession?.filePath ?? 'no-session'} disabled={!bridge || !activeSession || workspace.loadingSession || Boolean(activeOwner)} onSendFeedback={sendSessionFeedback} onPinWidget={bridge?.widgets ? widgetWorkspace.pinWidget : undefined}>
                    <Transcript instantSession={panelInstant} projectPath={activeProject?.primaryFolder} promptShortcuts={settingsState.settings.promptShortcuts}
                      onUpdatePromptShortcuts={settingsState.initialized ? settingsState.updatePromptShortcuts : undefined}
                      externalScrollRef={transcriptScrollRef} messages={workspace.messages} trackedSpecialists={activeTrackedSpecialists} git={git} cwd={activeCwd} onRevealBrowserReference={revealBrowserReference} harness={activeHarness} loading={workspace.loadingSession} active={transcriptActive} showReasoning={settingsState.settings.showReasoningSummaries} showTools={settingsState.settings.showToolCalls} onOpenChanges={openChanges} onOpenSpecialist={openSpecialist} onSuggestion={sendSuggestion} suggestionsDisabled={!activeProject || workspace.loadingSession || submitting} showPinnedChanges={false} queuedMessageCount={queuedMessages.length} onOpenSessionReference={handleOpenSessionReference} />
                  </InteractiveChatProvider>
                </TaskWorkflowContext.Provider>
              </SessionHistoryTransition>
            </Suspense>
            </div>
            <AnimatePresence initial={false}>
              {focus.minimized && !dockedQuestion && <RestoreComposer restore={() => { focus.send({ type: 'RESTORE' }); browserAnnotations.focusComposer?.() }} />}
            </AnimatePresence>
            <div ref={composerDock} className={`conversation-bottom-dock ${stylex.props(workbenchStyles.conversationBottomDock, [responsiveStyles.conversationBottomDock, responsiveLayoutStyles.conversationBottomDock], fullWidth && focusStyles.dock, (focus.minimized || focus.selecting) && !dockedQuestion && focusStyles.hidden).className ?? ""}`}>
              <Reveal instant={instant}>{fullWidth && !dockedQuestion && <BrowserFocusBar messages={workspace.messages} busy={transcriptActive} open={focus.reply} send={focus.send} name={HARNESS_SHORT_NAMES[activeHarness]} />}</Reveal>
              <Reveal instant={instant}>{activeOwner ? <RuntimeOwnerNotice owner={activeOwner} /> : null}</Reveal>
              <Reveal instant={instant}>
                {dockedQuestion ? <Suspense fallback={<LoadingPanel label="request" />}><ExtensionUiModal presentation="inline" request={dockedQuestion.request} deadline={dockedQuestion.deadline} onRespond={(response) => void extension.respondToExtensionUi(response, dockedQuestion.runtimeId)} platform={platform} /></Suspense> : null}
              </Reveal>
              {handoffSessionId ? <HandoffCards key={handoffSessionId} sessionId={handoffSessionId} /> : null}
              <ExtensionWidgetStrip statuses={extension.extensionStatuses} widgets={extension.extensionWidgets} />
              <TurnRecoveryBar failure={failure} quotaResetAtMs={quotaResetAtMs} dispatch={recover} onRetry={retryTurn} disabled={retryDisabled} />
              <Composer floating={fullWidth} projectPath={activeProject?.primaryFolder} promptShortcuts={settingsState.settings.promptShortcuts} voiceOpen={voiceOrbOpen} onToggleVoice={bridge ? handleToggleVoice : undefined} typeahead={composerTypeahead} vscodeWindow={editorBridge.matchingWindow} editorSelection={editorSelection} onOpenVsCodeFile={handleOpenVsCodeFile} activeSession={activeSession} onOpenSessionInHarness={bridge && !fullWidth ? handleOpenSessionInHarness : undefined} promptPrediction={predictionsEnabled && prediction && prediction.runtimeId === workspace.runtime?.runtimeId ? prediction.text : undefined} onDismissPrediction={dismissPrediction} handoffSessionId={handoffSessionId} runtimeId={workspace.runtime?.runtimeId} permissionMode={effectivePermissionMode} onChangePermissionMode={handleChangePermissionMode} onCreateSide={taskWorkflow.createSideWithQuestion} onReviewFinish={taskWorkflow.reviewFinish} insertDraft={editorDraft ?? seededSessionDraft ?? referenceDraft ?? taskWorkflow.insertDraft} onDraftInserted={handleDraftInserted} key={workspace.workspaceGeneration} draftKey={workspace.activeSessionId ? `${activeProject?.id ?? 'no-project'}:${workspace.activeSessionId}` : `${activeProject?.id ?? 'no-project'}:new`} unsentText={unsentText} busy={busy} admitting={submitting || isSubmissionAdmitting(agentTurn)} loading={workspace.loadingSession} disabled={!activeProject || Boolean(activeOwner)} messageEnterAction={settingsState.settings.messageEnterAction} voice={bridge?.voice} transcriptionProvider={settingsState.settings.voiceTranscriptionProvider} model={provider.model} effort={provider.effort} modelsByProvider={provider.modelsByProvider} providers={provider.catalog?.providers ?? EMPTY_PROVIDERS} reasoningLevels={provider.reasoningLevels} fast={provider.fast} fastSupported={provider.selectedModel?.fastModeSupported ?? false} fastAvailable={workspace.runtime?.fastModeAvailable !== false} agentName={HARNESS_AGENT_NAMES[activeHarness]} shortName={HARNESS_SHORT_NAMES[activeHarness]} harness={activeHarness} imageInputSupported={Boolean(provider.selectedModel?.input.includes('image'))} skills={pluginSkills.skills} sessions={mentionableSessions} resumeSessions={resumeSessions} sessionProjects={sessionProjects} fileRoot={activeCwd} runtimeCommands={composerCommands.runtimeCommands} onCommand={composerCommands.runCommand} annotations={browserAnnotations.annotations} designPins={designWorkspace.pins} designWorkspacePath={designWorkspace.activeWorkspace?.path} designSendSignal={designWorkspace.sendSignal} onRemoveDesignPin={designWorkspace.removePin} onClearDesignPins={clearDesignPins} onFocusDesignPin={focusDesignPin} focusSignal={browserAnnotations.focusSignal} onRevealBrowserReference={revealBrowserReference} extensionTabs={extensionTabs} browserExtension={agentBrowser.extension} terminalSelection={terminalSelection} queuedMessages={queuedMessages} onDeleteQueuedMessage={removeQueuedMessage} onEditQueuedMessage={removeQueuedMessage} sendSignal={browserAnnotations.sendSignal} onModelChange={provider.changeModel} onEffortChange={provider.changeEffort} onFastChange={provider.changeFast} contextUsage={workspace.runtime?.contextUsage} sessionUsage={workspace.runtime?.sessionUsage} executingModel={workspace.runtime?.executingModel} checkoutCatalog={checkoutCatalog} checkoutLabel={git.branch ?? activeProject?.gitBranch} checkoutsLoading={checkoutsLoading} onExecuteCheckout={bridge && activeProject && !activeProject.inferred && checkoutCatalog ? executeCheckout : undefined} onSend={sendPrompt} onStop={stopRuntime} onRemoveAnnotation={browserAnnotations.remove} onClearAnnotations={browserAnnotations.clear} onClearTerminalSelection={clearTerminalSelection} />
            </div>
          </main>
          </> : null}
        </div>
        <Suspense fallback={inspectorVisible ? <LoadingPanel label="inspector" /> : null}>
          <RightDockWorkspace
            dock={rightDock} visibleTabs={visibleTabs} canFitTwoColumns={layout.canFitTwoColumns}
            browserGeneration={browserGeneration} onOpenOverviewSpecialist={openOverviewSpecialist}
            onBreakOutSpecialist={breakOutSpecialist}
            onFocusBrokenOutSpecialist={focusBrokenOutSpecialist}
            onRedockSpecialistToHub={redockSpecialistToHub}
            terminals={terminals} peek={peek} onLayoutAction={agentDesktopUi.noteUserLayoutAction}
            browserFocus={focus.controls} resize={dockResize} onMentionInChat={mentionFile} onNotify={setToast}
            editorBridge={editorBridge} editorFileRequest={editorRequest} onEditorFileRequestHandled={handleEditorRequest}
            editorAutocompleteEnabled={settingsState.settings.editorAutocomplete} editorAutocompleteModels={settingsState.settings.editorAutocompleteModels}
            editorAutocompleteEngine={autocompleteEngine} editorFormatOnSave={settingsState.settings.editorFormatOnSave} onToggleEditorAutocomplete={handleToggleEditorAutocomplete}
            onSelectionChange={setEditorSelection} onOpenInEditor={handleOpenFileInEditor} onOpenInVsCode={bridge ? openPathInVsCode : undefined}
            visible={view === 'session' && inspectorVisible} harness={activeHarness} instantShell={panelInstant} onShellMotionComplete={inspectorMotionComplete}
            browserActive={Boolean(busy && agentBrowser.activityEvent && (agentBrowser.activityEvent.sessionFile === activeRuntimeSessionFile || agentBrowser.activityEvent.sessionFile === activeSessionFilePath))}
            selectedSpecialistId={selectedSpecialist?.sessionKey === terminalSessionKey ? selectedSpecialist.id : null} onSelectSpecialist={selectSpecialist}
            models={provider.catalog?.models} trackedSpecialists={activeTrackedSpecialists}
            detachedPopups={detachedTabs.popups} onTabChange={handleUserInspectorTabChange} onCloseTab={handleUserCloseInspectorTab}
            onDetachTab={detachedTabs.detachTab ? handleUserDetachInspectorTab : undefined} onDockTab={handleUserDockInspectorTab} onClose={handleUserToggleInspector}
            agentName={HARNESS_AGENT_NAMES[activeHarness]} shortName={HARNESS_SHORT_NAMES[activeHarness]}
            project={activeProject} cwd={activeCwd} runtime={workspace.runtime} behaviorMode={activeSession?.behaviorMode} loading={workspace.loadingSession}
            messages={visibleTabs.includes('summary') || visibleTabs.includes('specialists') || visibleTabs.some(isSpecialistDockTabId) || rightDock.detachedTabs.includes('summary') || rightDock.detachedTabs.includes('specialists') || rightDock.detachedTabs.some(isSpecialistDockTabId) ? inspectorMessages : EMPTY_MESSAGES}
            git={git} automations={inspectorAutomations} onOpenAutomation={openAutomation}
            browserHome={settingsState.settings.browserHome} browserNavigationRequest={browserNavigationRequest}
            onBrowserNavigationRequestHandled={handleBrowserNavigationRequest} browserAnnotations={browserAnnotations}
            design={designWorkspace} widgets={widgetWorkspace} onWidgetFeedback={handleWidgetFeedback}
            agentBrowserTabs={activeAgentTabs} activeAgentTabId={activeAgentTabId}
            agentPreviewSelected={agentPreviewSelected} onSelectAgentTab={selectAgentTab} onCloseAgentTab={agentBrowser.close} onShowBrowserPreview={showBrowserPreview}
            onAgentSlotRect={setAgentSlotRect} agentSessionKey={activeRuntimeSessionFile ?? activeSessionFilePath} onPreviewContext={previewContext}
            previewPointerEvent={agentBrowser.pointerEvent?.tabId === 'preview' ? agentBrowser.pointerEvent : null}
            onNavigateAgentTab={navigateAgentTab} agentBrowserExtension={agentBrowser.extension}
            onRefreshGit={refreshGit} onOpenExternal={openExternal} onRevealPath={revealInFileManager}
            onGrantProject={grantActiveProject} overlay={layout.compactLayout && !inspectorDetached && !fullWidth} platform={platform} homeDir={meta?.homeDir}
          />
        </Suspense>
      </div> : null}
      {/* Keep the boundary stable so a pointer transition captures the loaded page, not its fallback. */}
      <Suspense fallback={<LoadingPanel label={view} />}>
      {view === 'activity' ? <ActivityWorkspace rowRef={layout.workspaceRowRef} inspectorVisible={inspectorVisible} instant={panelInstant} compact={layout.compactLayout} width={layout.inspectorWidth} maxWidth={layout.inspectorMax} defaultWidth={layout.inspectorDefaultWidth} expanded={layout.inspectorExpanded} onWidthChange={layout.setInspectorWidth} onToggleExpanded={layout.toggleInspectorExpanded} onClose={toggleInspector}>{(renderInspector) => <Suspense fallback={<ChiefOfStaffOpening />}><ActivityPage promptShortcuts={settingsState.settings.promptShortcuts}
        onUpdatePromptShortcuts={settingsState.initialized ? settingsState.updatePromptShortcuts : undefined}
        harness={activeHarness} lastSelectedModel={settingsState.settings.lastSelectedModels[activeHarness]} rememberModel={rememberSelectedModel} messageEnterAction={settingsState.settings.messageEnterAction} contentInert={layout.compactLayout && inspectorDocked} contentRef={layout.sessionWorkspaceRef} renderInspector={renderInspector} showReasoning={settingsState.settings.showReasoningSummaries} showTools={settingsState.settings.showToolCalls} bridge={bridge} sessions={activitySessions} projects={projects} controls={activityControls} liveBySession={liveBySession} onOpenSession={selectSession} onOpenSessionReference={handleOpenSessionReference} selectedScopeId={activityScopeRequest?.scopeId} scopeRequestToken={activityScopeRequest?.token} onSelectedScopeChange={setActiveActivityScope} unreadByScope={coordinatorAlerts.unreadByScope} /></Suspense>}</ActivityWorkspace> : page ? <div key={view} {...stylex.props(workbenchStyles.workspacePage)}><MotionConfig reducedMotion={panelInstant ? 'always' : 'user'}>{page}</MotionConfig></div> : null}
      </Suspense>
      </div></WorkspaceTransition>
    </div>
    <AnimatePresence initial={false}>
      {voiceOrbOpen && bridge ? <Suspense key="voice" fallback={null}><VoiceOrb voice={bridge.voice} harness={activeHarness} onClose={() => { setFocusPetVoiceControl(false); setVoiceOrbOpen(false); setRestorePetVoiceFocus(settingsState.settings.petEnabled) }} onTaskStarted={handleVoiceTaskStarted} pet={{ pets: bridge.pets, petId: settingsState.settings.petId, petSize: settingsState.settings.petSize, agentBusy: busy, reduceMotion: settingsState.settings.reduceMotion }} focusPetControl={focusPetVoiceControl} onPetControlFocused={() => setFocusPetVoiceControl(false)} /></Suspense> : null}
      {settingsState.settings.petEnabled && bridge && !voiceOrbOpen && !fullWidth ? <Suspense key="pet" fallback={null}><DesktopPet instantLayout={panelInstant} defaultToRail={view === 'session' && (layout.compactLayout || !inspectorDocked)} pets={bridge.pets} petId={settingsState.settings.petId} petSize={settingsState.settings.petSize} agentBusy={busy} voiceActive={false} reduceMotion={settingsState.settings.reduceMotion} focusVoiceControl={restorePetVoiceFocus} onVoiceControlFocused={() => setRestorePetVoiceFocus(false)} onDismiss={() => { setRestorePetVoiceFocus(false); void settingsState.updateSettings({ petEnabled: false }) }} onOpenVoice={() => { setRestorePetVoiceFocus(false); setFocusPetVoiceControl(true); setVoiceOrbOpen(true) }} /></Suspense> : null}
    </AnimatePresence>
    <AnimatePresence initial={false}>
      {review && <Modal title={review.label} onClose={closeReview} footer={<ApexButton variant="primary" onClick={confirmReview}>Run in terminal</ApexButton>}>
        <p>Review these commands from apex.json before running them in {review.cwd}.</p>
        <pre {...stylex.props(hookStyles.commands)}>{review.commands.join('\n')}</pre>
      </Modal>}
    </AnimatePresence>
    {paletteOpen ? <Suspense fallback={null}><CommandPalette open onDockCommand={dockCommand} liveBySession={liveBySession} onClose={() => setPaletteOpen(false)} onNavigate={navigate} onNewSession={newSession} onPreviousSession={selectPreviousSession} onNavigateBack={sessionHistory.canGoBack ? sessionHistory.onGoBack : undefined} onNavigateForward={sessionHistory.canGoForward ? sessionHistory.onGoForward : undefined} onBackToSession={view === 'session' ? undefined : backToSession} onToggleSidebar={handleUserToggleSidebar} onToggleTerminal={handleUserToggleTerminal} onOpenBrowser={openBrowser} onOpenInspectorTab={showInspectorTab} harness={activeHarness} projects={projects} sessions={sidebarSessions} activeProject={activeProject} activeSessionId={workspace.activeSessionId} onSelectSession={(session) => void selectSession(session)} onSelectProject={selectProject} onOpenFile={bridge ? openPathInVsCode : undefined} platform={platform} /></Suspense> : null}
    <AnimatePresence initial={false}>{extension.extensionUi && !dockedQuestion ? <Suspense key={`${extension.extensionUi.runtimeId}:${extension.extensionUi.request.id}`} fallback={<LoadingPanel label="request" />}><ExtensionUiModal request={extension.extensionUi.request} deadline={extension.extensionUi.deadline} onRespond={(response) => void extension.respondToExtensionUi(response)} platform={platform} /></Suspense> : null}</AnimatePresence>
    <AnimatePresence initial={false}>{meta && !detectedHarnesses.length && !noHarnessPromptDismissed ? (
      <Suspense key="no-harness-prompt" fallback={null}><NoHarnessPrompt
        onClose={() => setNoHarnessPromptDismissed(true)}
        onOpenHarnessSettings={() => {
          setNoHarnessPromptDismissed(true)
          setSettingsSectionRequest((current) => ({ section: 'agent', id: current.id + 1 }))
          setView('settings')
        }}
      /></Suspense>
    ) : null}</AnimatePresence>
    <AnimatePresence initial={false}>
      {toast ? <ToastDuration key={toast.id} value={toast.durationMs}><AppToast message={toast.message} action={toast.action} onDismiss={() => setToast(null)} /></ToastDuration> : null}
    </AnimatePresence>
    {bridge ? <InspectorWindowContext value={browserWindowContext}><AgentBrowserLayer instant={panelInstant} tabs={agentBrowser.tabs} visibleTabId={agentTabVisible ? activeAgentTabId : null} interactive={browserDetached || toolVisible('browser')} rect={agentTabVisible ? agentSlotRect : null} pointerEvent={agentBrowser.pointerEvent} onAttach={agentBrowser.attach} /></InspectorWindowContext> : null}
    <Suspense fallback={taskWorkflow.dialog ? <LoadingPanel label="task review" /> : null}><TaskWorkflowDialogs workflow={taskWorkflow} /></Suspense>
  </div></HandoffHub></TaskWorkflowContext.Provider></InspectorWindowContext></I18nProvider></FailureDismissals></MotionConfig>
}

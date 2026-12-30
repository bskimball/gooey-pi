import { useCallback, useEffect, useRef } from 'react'
import { sameSessionPath } from '@/hooks/useBackgroundJobs'
import type { SettingsSection } from '@/pages/settings/contracts'
import type {
  ApexApi,
  DesktopUiCommand,
  DesktopUiLayoutSnapshot,
  InspectorTab,
  WorkspaceView,
} from '@/types/api'

export const USER_OVERRIDE_COOLDOWN_MS = 4_000

const VIEW_LABELS: Record<WorkspaceView, string> = {
  session: 'Session',
  projects: 'Projects',
  activity: 'Activity',
  scheduled: 'Scheduled',
  plugins: 'Plugins',
  settings: 'Settings',
  quota: 'Quota',
}

export interface UseAgentDesktopUiOptions {
  bridge: ApexApi | null
  view: WorkspaceView
  activeSessionFilePath?: string
  activeRuntimeSessionFile?: string
  inspectorOpen: boolean
  inspectorTab: InspectorTab
  inspectorExpanded: boolean
  sidebarOpen: boolean
  terminalOpen: boolean
  settingsSection?: SettingsSection
  compactLayout: boolean
  inspectorDetached: boolean
  isInspectorTabDetached?(tab: InspectorTab): boolean
  navigate(view: WorkspaceView): void
  setInspectorTab(tab: InspectorTab): void
  setInspectorOpen(open: boolean): void
  setInspectorExpanded(expanded: boolean): void
  needsSidebarOverlay(withInspector: boolean, detached?: boolean): boolean
  setSidebarDrawerOpen(open: boolean): void
  setSidebarOpen(open: boolean): void
  setTerminalOpen(open: boolean): void
  openSettingsSection(section: SettingsSection): void
  setToast(message: string): void
  now?: () => number
}

export function isSessionActiveInView(
  commandSessionFile: string | undefined,
  activeSessionFilePath: string | undefined,
  activeRuntimeSessionFile: string | undefined,
  view: WorkspaceView,
): boolean {
  if (view !== 'session' || !commandSessionFile) return false
  return sameSessionPath(commandSessionFile, activeRuntimeSessionFile)
    || sameSessionPath(commandSessionFile, activeSessionFilePath)
}

export function useAgentDesktopUi(options: UseAgentDesktopUiOptions) {
  const optionsRef = useRef(options)
  optionsRef.current = options
  const lastUserOverrideAtRef = useRef(0)

  const noteUserLayoutAction = useCallback(() => {
    const clock = optionsRef.current.now ?? Date.now
    lastUserOverrideAtRef.current = clock()
  }, [])

  useEffect(() => {
    const desktopUi = options.bridge?.desktopUi
    if (!desktopUi) return

    return desktopUi.onCommand((command: DesktopUiCommand) => {
      const current = optionsRef.current
      const clock = current.now ?? Date.now
      const activeSessionFile = current.activeRuntimeSessionFile ?? current.activeSessionFilePath
      const snapshot: DesktopUiLayoutSnapshot = {
        view: current.view,
        inspectorOpen: current.inspectorOpen,
        inspectorTab: current.inspectorTab,
        inspectorExpanded: current.inspectorExpanded,
        sidebarOpen: current.sidebarOpen,
        terminalOpen: current.terminalOpen,
        ...(current.view === 'settings' && current.settingsSection ? { settingsSection: current.settingsSection } : {}),
        ...(activeSessionFile ? { activeSessionFile } : {}),
      }

      const respond = (applied: boolean, reason?: string, layout: DesktopUiLayoutSnapshot = snapshot) => {
        void desktopUi.respond({
          requestId: command.requestId,
          applied,
          ...(reason ? { reason } : {}),
          layout,
        }).catch(() => undefined)
      }

      if (command.action === 'get') {
        const activeInView = isSessionActiveInView(
          command.sessionFile,
          current.activeSessionFilePath,
          current.activeRuntimeSessionFile,
          current.view,
        )
        const { activeSessionFile: _redacted, ...redactedSnapshot } = snapshot
        respond(true, activeInView ? undefined : 'session_not_active_in_view', activeInView ? snapshot : redactedSnapshot)
        return
      }

      if (!isSessionActiveInView(
        command.sessionFile,
        current.activeSessionFilePath,
        current.activeRuntimeSessionFile,
        current.view,
      )) {
        const { activeSessionFile: _redacted, ...redactedSnapshot } = snapshot
        respond(false, 'session_not_active_in_view', redactedSnapshot)
        return
      }

      if (lastUserOverrideAtRef.current > 0 && clock() - lastUserOverrideAtRef.current < USER_OVERRIDE_COOLDOWN_MS) {
        respond(false, 'user_recently_adjusted_layout', snapshot)
        return
      }

      let nextView = current.view
      let nextInspectorTab = current.inspectorTab
      let nextInspectorOpen = current.inspectorOpen
      let nextInspectorExpanded = current.inspectorExpanded
      let nextSidebarOpen = current.sidebarOpen
      let nextTerminalOpen = current.terminalOpen
      let nextSettingsSection = current.settingsSection

      let nextInspectorDetached = current.inspectorDetached
      if (command.inspectorTab !== undefined) {
        const targetDetached = current.isInspectorTabDetached?.(command.inspectorTab) ?? false
        if (!targetDetached) {
          nextInspectorDetached = false
          nextInspectorTab = command.inspectorTab
          if (command.inspectorOpen === undefined) {
            nextInspectorOpen = true
            current.setInspectorOpen(true)
          }
        }
      }

      if (command.inspectorOpen !== undefined) {
        nextInspectorOpen = command.inspectorOpen
        current.setInspectorOpen(command.inspectorOpen)
      }

      // Opening an empty dock can seed Overview. Apply the requested selection last.
      if (command.inspectorTab !== undefined) current.setInspectorTab(command.inspectorTab)

      if (command.inspectorExpanded !== undefined) {
        nextInspectorExpanded = command.inspectorExpanded
        current.setInspectorExpanded(command.inspectorExpanded)
      }

      const overlay = current.needsSidebarOverlay(nextInspectorOpen, nextInspectorDetached)
      if (command.sidebarOpen !== undefined) {
        nextSidebarOpen = command.sidebarOpen
        if (overlay) current.setSidebarDrawerOpen(nextSidebarOpen)
        else current.setSidebarOpen(nextSidebarOpen)
        if (nextSidebarOpen && current.compactLayout && !nextInspectorDetached) nextInspectorOpen = false
      } else if (overlay && nextInspectorOpen && !nextInspectorDetached) {
        nextSidebarOpen = false
        current.setSidebarDrawerOpen(false)
      }

      if (command.terminalOpen !== undefined) {
        nextTerminalOpen = command.terminalOpen
        current.setTerminalOpen(command.terminalOpen)
      }

      if (command.view !== undefined) {
        nextView = command.view
        if (command.view === 'settings' && command.settingsSection) {
          nextSettingsSection = command.settingsSection as SettingsSection
          current.openSettingsSection(nextSettingsSection)
        }
        current.navigate(command.view)
      } else if (command.settingsSection !== undefined) {
        nextView = 'settings'
        nextSettingsSection = command.settingsSection as SettingsSection
        current.openSettingsSection(nextSettingsSection)
        current.navigate('settings')
      }

      if (command.reason) {
        current.setToast(command.reason)
      } else if (nextView !== current.view) {
        current.setToast(`Switched view to ${VIEW_LABELS[nextView]}`)
      }

      const nextLayout: DesktopUiLayoutSnapshot = {
        view: nextView,
        inspectorOpen: nextInspectorOpen,
        inspectorTab: nextInspectorTab,
        inspectorExpanded: nextInspectorExpanded,
        sidebarOpen: nextSidebarOpen,
        terminalOpen: nextTerminalOpen,
        ...(nextView === 'settings' && nextSettingsSection ? { settingsSection: nextSettingsSection } : {}),
        ...(activeSessionFile ? { activeSessionFile } : {}),
      }

      respond(true, undefined, nextLayout)
    })
  }, [options.bridge])

  return { noteUserLayoutAction }
}

import { useCallback, useLayoutEffect, useMemo, useReducer, useRef } from 'react'
import * as Schema from 'effect/Schema'
import {
  BUILT_IN_RIGHT_DOCK_PRESETS, createDefaultRightDockLayout, decodeRightDockLayout, hasMultiColumnSplit,
  listRightDockPanes, listRightDockTabs, MAX_SAVED_RIGHT_DOCK_LAYOUTS, serializeRightDockLayout,
  stripDynamicRightDockTabs, stripEphemeralAndMaximized, type RightDockLayout,
  type RightDockNewSessionPolicy, type RightDockTabId, type SavedRightDockLayout,
} from 'apex-core/right-dock-layout'
import type { AppSettings } from '@/types/api'
import { errorMessage } from '@/lib/errors'
import {
  getAllOpenRightDockTabs, getFocusedRightDockTab, getVisibleRightDockTabs,
  initialRightDockState, reduceRightDock, type SplitPaneOptions,
} from './rightDockMachine'

export interface UseRightDockOptions {
  projectId?: string | null
  settings: AppSettings
  persistSettings(patch: Partial<AppSettings>): Promise<void>
  setToast(message: string): void
  initialized?: boolean
}

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))
const emptyLayout: RightDockLayout = { version: 1, columns: [], activePaneId: '' }
const standard = createDefaultRightDockLayout()
const noLayouts: SavedRightDockLayout[] = []

function readLayout(key: string, fallback: RightDockLayout) {
  try {
    const decoded = decodeJson(window.localStorage.getItem(key))
    if (decoded._tag === 'Some') {
      // The shared schema intentionally only accepts nonempty saved templates.
      if (decoded.value === null) return emptyLayout
      return decodeRightDockLayout(decoded.value) ?? fallback
    }
  } catch {
    // Storage can be disabled in a renderer.
  }
  return fallback
}

function useProjectDock(key: string, fallback: RightDockLayout, initialized: boolean) {
  const [state, send] = useReducer(reduceRightDock, key, storageKey =>
    reduceRightDock(initialRightDockState, { type: 'APPLY_LAYOUT', layout: readLayout(storageKey, fallback) }))
  const scope = useRef({ key, initialized, initial: state })
  const pending = useRef<(() => void) | undefined>(undefined)

  useLayoutEffect(() => {
    const flush = () => pending.current?.()
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [key])

  useLayoutEffect(() => {
    const previous = scope.current
    if (previous.key !== key || previous.initialized !== initialized) {
      scope.current = { key, initialized, initial: state }
      send({ type: 'APPLY_LAYOUT', layout: readLayout(key, fallback) })
      return
    }
    if (!initialized || previous.initial === state) return
    const write = () => {
      clearTimeout(timer)
      pending.current = undefined
      try {
        const persisted = stripDynamicRightDockTabs(state.context.layout, true)
        window.localStorage.setItem(key, JSON.stringify(persisted.columns.length ? persisted : null))
      } catch {
        // Local cache failures must not block dock operations.
      }
    }
    const timer = setTimeout(write, 200)
    pending.current = write
    return () => clearTimeout(timer)
  }, [key, state, fallback, initialized])
  return [state.context, send] as const
}

export function useRightDock({ projectId, settings, persistSettings, setToast, initialized = true }: UseRightDockOptions) {
  const key = 'apex.right-dock.v1.' + (projectId || 'global')
  const savedLayouts = settings.savedRightDockLayouts ?? noLayouts
  const defaultLayoutId = settings.defaultRightDockLayoutId ?? null
  const defaultLayout = savedLayouts.find(entry => entry.id === defaultLayoutId)?.layout ?? standard
  const newSessionPolicy = settings.rightDockNewSessionPolicy ?? 'keep'
  const [{ layout, detachedTabs }, send] = useProjectDock(key, defaultLayout, initialized)
  const panes = useMemo(() => listRightDockPanes(layout), [layout])
  const dockedTabs = useMemo(() => listRightDockTabs(layout), [layout])
  const visibleTabs = useMemo(() => getVisibleRightDockTabs(layout, detachedTabs), [layout, detachedTabs])
  const allOpenTabs = useMemo(() => getAllOpenRightDockTabs(layout, detachedTabs), [layout, detachedTabs])
  const isTabVisibleInDockedPane = useCallback((tab: RightDockTabId) => visibleTabs.includes(tab), [visibleTabs])
  const activeLayoutId = useMemo(() => {
    if (!layout.columns.length) return null
    const serialized = serializeRightDockLayout(layout)
    return [...savedLayouts, ...BUILT_IN_RIGHT_DOCK_PRESETS]
      .find(entry => serializeRightDockLayout(entry.layout) === serialized)?.id ?? null
  }, [layout, savedLayouts])

  const commands = useMemo(() => ({
    selectTab: (tab: RightDockTabId, paneId?: string) => send({ type: 'SELECT_TAB', tab, paneId }),
    openTabInPane: (tab: RightDockTabId, paneId: string, index?: number) =>
      send({ type: 'OPEN_TAB_IN_PANE', tab, paneId, index }),
    moveTab: (tab: RightDockTabId, targetPaneId: string, targetIndex?: number) =>
      send({ type: 'MOVE_TAB', tab, targetPaneId, targetIndex }),
    splitPane: (paneId: string, direction: 'horizontal' | 'vertical', options: SplitPaneOptions = {}) =>
      send({ type: 'SPLIT_PANE', paneId, direction, ...options }),
    splitDockEdge: (edge: 'left' | 'right', moveTab: RightDockTabId, ratio?: number) =>
      send({ type: 'SPLIT_DOCK_EDGE', edge, moveTab, ratio }),
    openAgentsForSubagent: (source: 'overview' | 'transcript' | 'sidebar', canSplitY: boolean) =>
      send({ type: 'OPEN_AGENTS_FOR_SUBAGENT', source, canSplitY }),
    breakOutSpecialist: (
      specialistId: string,
      options?: { mode?: 'auto' | 'tab' | 'split-right' | 'split-down'; sourcePaneId?: string; canSplitX?: boolean },
    ) => send({ type: 'BREAK_OUT_SPECIALIST', specialistId, ...options }),
    redockSpecialistToHub: (specialistId: string) => send({ type: 'REDOCK_SPECIALIST_TO_HUB', specialistId }),
    clearSpecialistTabs: (keepIds?: readonly string[]) => send({ type: 'CLEAR_SPECIALIST_TABS', keepIds }),
    collapseEphemeralAgents: () => send({ type: 'COLLAPSE_EPHEMERAL_AGENTS' }),
    promoteEphemeralPane: (paneId: string) => send({ type: 'PROMOTE_EPHEMERAL_PANE', paneId }),
    openTerminalDock: () => send({ type: 'OPEN_TERMINAL_DOCK' }),
    closeTab: (tab: RightDockTabId, paneId?: string) => send({ type: 'CLOSE_TAB', tab, paneId }),
    closeOtherTabs: (paneId: string, keepTab: RightDockTabId) => send({ type: 'CLOSE_OTHER_TABS', paneId, keepTab }),
    closePane: (paneId: string) => send({ type: 'CLOSE_PANE', paneId }),
    resizeColumns: (sizes: number[]) => send({ type: 'RESIZE_COLUMNS', sizes }),
    resizeRows: (columnId: string, sizes: number[]) => send({ type: 'RESIZE_ROWS', columnId, sizes }),
    equalizeAll: () => send({ type: 'EQUALIZE_ALL' }),
    focusPane: (paneId: string) => send({ type: 'FOCUS_PANE', paneId }),
    toggleMaximizePane: (paneId: string) => send({ type: 'TOGGLE_MAXIMIZE_PANE', paneId }),
    detachTab: (tab: RightDockTabId) => send({ type: 'DETACH_TAB', tab }),
    dockTab: (tab: RightDockTabId, targetPaneId?: string, activate = true) =>
      send({ type: 'DOCK_TAB', tab, targetPaneId, activate }),
    closeDetachedTab: (tab: RightDockTabId) => send({ type: 'CLOSE_DETACHED_TAB', tab }),
    dockAllTabs: (activate = true) => send({ type: 'DOCK_ALL_TABS', activate }),
  }), [send])

  const apply = useCallback((entry?: { layout: RightDockLayout }) => {
    if (entry) send({ type: 'APPLY_LAYOUT', layout: entry.layout })
  }, [send])
  const saveCurrentLayout = useCallback(async (name: string, makeDefault = false) => {
    const trimmed = name.trim()
    if (!trimmed || trimmed.length > 80) throw new Error('Enter a layout name of 1 to 80 characters.')
    if (!layout.columns.length) throw new Error('Open a dock tab before saving a layout.')
    if (savedLayouts.length >= MAX_SAVED_RIGHT_DOCK_LAYOUTS) throw new Error('Delete a saved layout to make room.')
    const entry: SavedRightDockLayout = {
      id: crypto.randomUUID(), name: trimmed, updatedAt: new Date().toISOString(),
      layout: stripEphemeralAndMaximized(layout),
    }
    await persistSettings({
      savedRightDockLayouts: [...savedLayouts, entry],
      ...(makeDefault ? { defaultRightDockLayoutId: entry.id } : {}),
    })
    return entry
  }, [layout, savedLayouts, persistSettings])

  const persistOrToast = useCallback(async (patch: Partial<AppSettings>) => {
    try {
      await persistSettings(patch)
    } catch (error) {
      setToast(errorMessage(error))
    }
  }, [persistSettings, setToast])

  return useMemo(() => ({
    layout, detachedTabs, panes, dockedTabs, allOpenTabs, visibleTabs, focusedTab: getFocusedRightDockTab(layout),
    hasMultiColumn: hasMultiColumnSplit(layout), activePaneId: layout.activePaneId,
    savedLayouts, defaultLayoutId, activeLayoutId, newSessionPolicy, isTabVisibleInDockedPane,
    ...commands,
    applyPreset: (id: string) => apply(BUILT_IN_RIGHT_DOCK_PRESETS.find(entry => entry.id === id)),
    applySavedLayout: (id: string) => apply(savedLayouts.find(entry => entry.id === id)),
    saveCurrentLayout,
    setDefaultLayout: (id: string | null) => persistOrToast({ defaultRightDockLayoutId: id }),
    deleteSavedLayout: (id: string) => persistOrToast({
      savedRightDockLayouts: savedLayouts.filter(entry => entry.id !== id),
      ...(defaultLayoutId === id ? { defaultRightDockLayoutId: null } : {}),
    }),
    setNewSessionPolicy: (policy: RightDockNewSessionPolicy) => persistOrToast({ rightDockNewSessionPolicy: policy }),
    resetDefaultLayout: () => apply({ layout: defaultLayout }),
    handleNewSession: () => {
      send({ type: 'HANDLE_NEW_SESSION', policy: newSessionPolicy, defaultLayout })
    },
  }), [layout, detachedTabs, panes, dockedTabs, allOpenTabs, visibleTabs, savedLayouts, defaultLayoutId,
    activeLayoutId, newSessionPolicy, isTabVisibleInDockedPane, commands, apply, saveCurrentLayout,
    persistOrToast, defaultLayout, send])
}

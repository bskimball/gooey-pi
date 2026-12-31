import { animate } from 'motion/react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  RIGHT_DOCK_DEFAULT_MULTI_RATIO, RIGHT_DOCK_DEFAULT_SINGLE_RATIO, RIGHT_DOCK_MAIN_SESSION_MIN_PX,
  RIGHT_DOCK_MIN_COLUMN_PX, RIGHT_DOCK_MULTI_COL_MIN_PX,
} from 'apex-core/right-dock-layout'
import { useInstantMotion } from '@/components/ContentMotion'
import type { ApexApi, InspectorTab, WorkspaceView } from '@/types/api'

export const INSPECTOR_MIN = 280
export const INSPECTOR_DEFAULT = 400
export const SIDEBAR_MIN = 200
export const SIDEBAR_DEFAULT = 232
export const TERMINAL_MIN = 170
export const TERMINAL_DEFAULT = 310
export const WORKSPACE_ROW_MIN = 220
const RAIL_WIDTH = 50
const SIDEBAR_DIVIDER = 1
const CHAT_MIN = RIGHT_DOCK_MAIN_SESSION_MIN_PX
const SINGLE_MIN = Math.max(320, RIGHT_DOCK_MIN_COLUMN_PX)
const DOCK_MIN = CHAT_MIN + 360

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
const readSavedPanelSize = (key: string): number | undefined => {
  if (typeof window === 'undefined') return undefined
  const value = Number(window.localStorage.getItem(key))
  return Number.isFinite(value) && value > 0 ? value : undefined
}

function usePreferredWidth(key: string) {
  const [preferred, setPreferred] = useState(() => readSavedPanelSize(key))
  const save = useCallback((width?: number) => {
    setPreferred(width)
    if (width === undefined) window.localStorage.removeItem(key)
    else window.localStorage.setItem(key, String(width))
  }, [key])
  return [preferred, save] as const
}

export function inspectorBounds(row: number, drawer: boolean, browser: boolean, maximized = false) {
  // At the minimum window size, interface scaling can leave less than 336 CSS pixels.
  // Reduce the exposed margin before taking away the drawer’s drag range.
  const margin = clamp(row - INSPECTOR_MIN - 32, 16, 56)
  const normalMax = Math.min(Math.floor(row / 2), row - CHAT_MIN)
  const expanded = Math.max(INSPECTOR_MIN, row - (drawer ? 12 : 360))
  const max = drawer ? Math.min(480, row - margin) : maximized ? expanded : normalMax
  const initial = drawer
    ? Math.min(360, Math.round(row * 0.46))
    : browser ? normalMax : clamp(Math.round(row * 0.36), 320, INSPECTOR_DEFAULT)
  return {
    max: Math.max(INSPECTOR_MIN, max),
    initial: clamp(initial, INSPECTOR_MIN, max),
    expanded,
  }
}

interface UsePanelLayoutOptions {
  instant?: boolean
  onWindowMaximizedChange?: ApexApi['app']['onWindowMaximizedChange']
  sidebarOpen: boolean
  inspectorOpen: boolean
  inspectorDetached?: boolean
  rightDockMultiColumn?: boolean
  inspectorTab?: InspectorTab
  terminalOpen: boolean
  view: WorkspaceView
}

export function usePanelLayout({ instant = false, onWindowMaximizedChange, sidebarOpen, inspectorOpen, inspectorDetached = false, rightDockMultiColumn, inspectorTab, terminalOpen, view }: UsePanelLayoutOptions) {
  const [maximized, setMaximized] = useState(false)
  useEffect(() => onWindowMaximizedChange?.(setMaximized), [onWindowMaximizedChange])
  const [viewport, setViewport] = useState(() => window.innerWidth)
  const [sidebarDrawerOpen, setSidebarDrawerOpen] = useState(false)
  const [inspectorExpanded, setInspectorExpanded] = useState(false)
  const [terminalHeight, setTerminalHeight] = useState(() => readSavedPanelSize('prime-work.terminal-height') ?? TERMINAL_DEFAULT)
  const [terminalMax, setTerminalMax] = useState(520)
  const workspaceRowRef = useRef<HTMLDivElement>(null)
  const sessionWorkspaceRef = useRef<HTMLDivElement>(null)
  const [rowWidth, setRowWidth] = useState(0)
  const [sidebarPreference, setSidebarWidth] = usePreferredWidth('prime-work.sidebar-width')
  const multiColWidth = usePreferredWidth('apex.right-dock.multiColWidth')
  const singleColWidth = usePreferredWidth('prime-work.inspector-width')
  const browser = usePreferredWidth('prime-work.browser-width')
  const drawer = usePreferredWidth('prime-work.inspector-drawer-width')

  const space = viewport - RAIL_WIDTH
  const compactLayout = space < DOCK_MIN
  const hasInspector = (view === 'session' || view === 'activity') && inspectorOpen && !inspectorDetached
  const sidebarLimit = Math.min(480, Math.round(viewport * 0.4))
  const sidebarSpace = (withInspector: boolean) => space - SIDEBAR_DIVIDER - (withInspector ? DOCK_MIN : CHAT_MIN)
  const sidebarRoom = sidebarSpace(hasInspector)
  const sidebarWidth = clamp(sidebarPreference ?? SIDEBAR_DEFAULT, SIDEBAR_MIN, sidebarLimit)
  const needsSidebarOverlay = (withInspector: boolean, detached = inspectorDetached) => sidebarSpace(withInspector && !detached) < sidebarWidth
  const sidebarOverlay = needsSidebarOverlay(hasInspector)
  const sidebarVisible = sidebarOverlay ? sidebarDrawerOpen : sidebarOpen
  const sidebarMax = Math.max(SIDEBAR_MIN, Math.min(sidebarLimit, sidebarRoom))
  const inspectorVisible = inspectorOpen && !(compactLayout && sidebarOverlay && sidebarVisible && !inspectorDetached)

  // Folding the project tree must not overwrite the user's docked layout.
  useLayoutEffect(() => {
    if (!sidebarOverlay) setSidebarDrawerOpen(false)
  }, [sidebarOverlay])

  useLayoutEffect(() => {
    if (!inspectorOpen) setInspectorExpanded(false)
  }, [inspectorOpen])

  useEffect(() => {
    const sync = () => setViewport(window.innerWidth)
    window.addEventListener('resize', sync)
    return () => window.removeEventListener('resize', sync)
  }, [])

  useLayoutEffect(() => {
    const row = workspaceRowRef.current
    if (!row) return
    const workspace = sessionWorkspaceRef.current ?? row
    const syncBounds = () => {
      setRowWidth(row.clientWidth)
      setTerminalMax(Math.max(TERMINAL_MIN, workspace.clientHeight - WORKSPACE_ROW_MIN))
    }
    syncBounds()
    const observer = new ResizeObserver(syncBounds)
    observer.observe(row)
    if (row !== workspace) observer.observe(workspace)
    return () => observer.disconnect()
  }, [inspectorOpen, terminalOpen, view, sidebarVisible, sidebarOverlay])

  const browserSelected = view === 'session' && rightDockMultiColumn === undefined && inspectorTab === 'browser'
  const sessionDock = view === 'session' && !compactLayout
  const multi = sessionDock && rightDockMultiColumn === true
  const [preferred, saveWidth] = compactLayout ? drawer : multi ? multiColWidth : browserSelected ? browser : singleColWidth
  const room = compactLayout ? space : rowWidth || space - (sidebarVisible && !sidebarOverlay ? sidebarWidth + SIDEBAR_DIVIDER : 0)
  const canFitTwoColumns = room >= CHAT_MIN + RIGHT_DOCK_MULTI_COL_MIN_PX
  const rightDockMaxWidth = Math.max(SINGLE_MIN, room - CHAT_MIN)
  const min = sessionDock ? multi && canFitTwoColumns ? RIGHT_DOCK_MULTI_COL_MIN_PX : SINGLE_MIN : INSPECTOR_MIN
  const initial = multi
    ? Math.max(RIGHT_DOCK_MULTI_COL_MIN_PX, Math.round(room * RIGHT_DOCK_DEFAULT_MULTI_RATIO))
    : clamp(Math.round(room * RIGHT_DOCK_DEFAULT_SINGLE_RATIO), SINGLE_MIN, 640)
  const bounds = sessionDock
    ? { initial: Math.min(initial, rightDockMaxWidth), max: rightDockMaxWidth, expanded: rightDockMaxWidth }
    : inspectorBounds(room, compactLayout, browserSelected, maximized)
  useLayoutEffect(() => { setInspectorExpanded(false) }, [multi])
  const inspectorWidth = inspectorExpanded ? bounds.expanded : clamp(preferred ?? bounds.initial, min, bounds.max)
  const skipMotion = useInstantMotion() || instant
  const resizeFrom = useRef<string | undefined>(undefined)
  const rememberWidth = useCallback(() => {
    resizeFrom.current = workspaceRowRef.current?.style.getPropertyValue('--inspector-width')
  }, [])
  const setInspectorWidth = useCallback((width?: number) => {
    if (width === undefined && (preferred !== undefined || inspectorExpanded)) rememberWidth()
    setInspectorExpanded(false)
    saveWidth(width)
  }, [saveWidth, preferred, inspectorExpanded, rememberWidth])
  const toggleInspectorExpanded = useCallback(() => {
    rememberWidth()
    setInspectorExpanded((value) => !value)
  }, [rememberWidth])

  // Only expand, restore and reset tween. Pointer drags and window resizes stay 1:1.
  useLayoutEffect(() => {
    const row = workspaceRowRef.current
    const from = resizeFrom.current
    resizeFrom.current = undefined
    const to = `${inspectorWidth}px`
    if (skipMotion || !inspectorVisible || !row || !from || from === to || row.style.getPropertyValue('--inspector-width') !== to) return
    let current = from
    row.style.setProperty('--inspector-width', current)
    const animation = animate(Number.parseFloat(from), inspectorWidth, {
      duration: 0.2, ease: [0.23, 1, 0.32, 1],
      onUpdate(value) {
        current = `${value}px`
        row.style.setProperty('--inspector-width', current)
      },
    })
    const finish = () => {
      animation.stop()
      if (row.style.getPropertyValue('--inspector-width') === current) row.style.setProperty('--inspector-width', to)
    }
    row.addEventListener('pointerdown', finish, { capture: true, once: true })
    return () => {
      row.removeEventListener('pointerdown', finish, true)
      finish()
    }
  }, [inspectorWidth, inspectorExpanded, preferred, inspectorVisible, skipMotion, view])


  useEffect(() => setTerminalHeight((value) => clamp(value, TERMINAL_MIN, terminalMax)), [terminalMax])
  useEffect(() => { window.localStorage.setItem('prime-work.terminal-height', String(terminalHeight)) }, [terminalHeight])

  return {
    compactLayout, inspectorDetached, sidebarOverlay, sidebarVisible, setSidebarDrawerOpen, needsSidebarOverlay,
    sidebarWidth, setSidebarWidth, sidebarMax, inspectorVisible,
    canFitTwoColumns, rightDockMaxWidth,
    inspectorWidth,
    setInspectorWidth,
    inspectorMin: min, inspectorDefaultWidth: bounds.initial,
    inspectorExpanded, setInspectorExpanded, toggleInspectorExpanded,
    terminalHeight, setTerminalHeight, inspectorMax: bounds.max, terminalMax,
    workspaceRowRef, sessionWorkspaceRef,
  }
}

import * as stylex from '@stylexjs/stylex'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { styles as inspectorStyles } from 'apex-ui/styles/inspector.stylex'
import { useStableCallback } from '@/hooks/useStableCallback'
import type { ApexApi, InspectorTab } from '@/types/api'
import {
  extractOpenPopups,
  initialDetachedTabWindows,
  reduceDetachedTabWindows,
  type DetachedTabSlot,
  type DetachedTabId,
  type DetachedTabWindowEvent,
} from './detachedTabWindowMachine'
import { ArrowSquareOut, SidebarRight } from './icons'
import { getRightDockTabMeta } from './right-dock/rightDockTabs'
import { IconButton, ModalContainerContext } from './ui'

const detachedTabStyles = stylex.create({
  window: {
    width: '100%',
    minWidth: 0,
    flexBasis: 'auto',
    height: '100vh',
    boxShadow: 'none',
  },
  header: {
    alignItems: 'center',
    fontSize: 12,
  },
  title: {
    minWidth: 0,
    display: 'flex',
    alignItems: 'center',
    columnGap: 6,
  },
  label: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
})

function tabLabel(tab: DetachedTabId, getTabLabel?: (tab: DetachedTabId) => string): string {
  return getTabLabel?.(tab) ?? getRightDockTabMeta(tab).label
}

function mirrorAppearance(popup: Window) {
  const doc = popup.document
  doc.body.style.setProperty('--inspector-width', '100vw')
  const syncTheme = () => {
    for (const name of ['class', 'lang', 'dir', 'style', 'data-theme', 'data-astryx-theme']) {
      const value = document.documentElement.getAttribute(name)
      if (value === null) doc.documentElement.removeAttribute(name)
      else doc.documentElement.setAttribute(name, value)
    }
  }
  let lastStyleSignature = ''
  const syncStyles = () => {
    const sources = Array.from(document.head.querySelectorAll('style, link[rel="stylesheet"]')).filter((source) => {
      // Transient Motion popLayout rules target main-window coordinates and must not
      // leak absolute positioning or trigger stylesheet reloads in detached popups.
      return !(source instanceof HTMLStyleElement && source.textContent?.includes('data-motion-pop-id'))
    })
    const signature = sources
      .map((source) => (source instanceof HTMLLinkElement ? `L:${source.href}` : `S:${source.textContent ?? ''}`))
      .join('\0')
    if (signature === lastStyleSignature) return
    lastStyleSignature = signature
    const copies = sources.map((source) => {
      const copy = doc.importNode(source, true)
      if (source instanceof HTMLLinkElement) copy.setAttribute('href', source.href)
      return copy
    })
    doc.head.querySelectorAll('style, link[rel="stylesheet"]').forEach((node) => node.remove())
    doc.head.append(...copies)
  }
  syncTheme()
  syncStyles()
  const theme = new MutationObserver(syncTheme)
  theme.observe(document.documentElement, { attributes: true })
  const styles = new MutationObserver(syncStyles)
  styles.observe(document.head, { childList: true, subtree: true, characterData: true })
  return () => { theme.disconnect(); styles.disconnect() }
}

export function useInspectorWindow(app: ApexApi['app'] | undefined, title: string | null, onDock: () => void, reportError: (error: unknown) => void) {
  const [popup, setPopup] = useState<Window | null>(null)
  const current = useRef<Window | null>(null)
  const opening = useRef(false)
  const active = useRef(title !== null)
  useLayoutEffect(() => {
    active.current = title !== null
    if (popup && !popup.closed) {
      if (title) popup.document.title = title
      else popup.close()
    }
    return () => { active.current = false }
  }, [popup, title])
  useEffect(() => () => { current.current?.close() }, [])

  const toggle = useCallback(async () => {
    if (current.current && !current.current.closed) { current.current.close(); return }
    if (!app || opening.current) return
    opening.current = true
    let child: Window | null = null
    try {
      const name = await app.prepareInspectorWindow()
      if (!active.current) return
      child = window.open('about:blank', name)
      if (!child) throw new Error('The inspector window could not be opened.')
      const cleanup = mirrorAppearance(child)
      current.current = child
      child.addEventListener('pagehide', () => {
        cleanup()
        current.current = null
        // Chromium discards listeners owned by the closing document after pagehide.
        // Move the live panel back while both documents are still available.
        flushSync(() => {
          if (active.current) onDock()
          setPopup(null)
        })
      }, { once: true })
      setPopup(child)
    } catch (error) {
      child?.close()
      reportError(error)
    } finally {
      opening.current = false
    }
  }, [app, onDock, reportError])
  return useMemo(() => ({ popup, toggle: app?.prepareInspectorWindow ? toggle : undefined }), [app, popup, toggle])
}

export type DetachedTabPopups = Partial<Record<DetachedTabId, Window>>

export interface UseDetachedInspectorTabsOptions<Tab extends DetachedTabId = DetachedTabId> {
  app: ApexApi['app'] | undefined
  sessionTitle: string | null
  openTabs: readonly Tab[]
  detachedTabs: readonly Tab[]
  getTabLabel?(tab: Tab): string
  onDetachTab(tab: Tab): void
  onDockTab(tab: Tab, activate: boolean, openSidebar: boolean): void
  onDockAll(): void
  onCloseDetachedTab(tab: Tab): void
  reportError(error: unknown): void
}

export function useDetachedInspectorTabs(options: UseDetachedInspectorTabsOptions<InspectorTab>) {
  return useDetachedRightDockTabs(options)
}

export function useDetachedRightDockTabs({
  app,
  sessionTitle,
  openTabs,
  detachedTabs,
  getTabLabel,
  onDetachTab,
  onDockTab,
  onDockAll,
  onCloseDetachedTab,
  reportError,
}: UseDetachedInspectorTabsOptions) {
  const [windowState, setWindowState] = useState(initialDetachedTabWindows)
  const stateRef = useRef(windowState)
  const cleanupsRef = useRef(new WeakMap<Window, () => void>())
  const inLifecycleRef = useRef(false)
  const activeRef = useRef(sessionTitle !== null)
  const titleRef = useRef(sessionTitle)
  titleRef.current = sessionTitle
  const openTabsRef = useRef(openTabs)
  openTabsRef.current = openTabs
  const detachedTabsRef = useRef(detachedTabs)
  detachedTabsRef.current = detachedTabs
  const resolveTabLabel = useStableCallback((tab: DetachedTabId) => tabLabel(tab, getTabLabel))
  const handleDetach = useStableCallback(onDetachTab)
  const handleDock = useStableCallback(onDockTab)
  const handleDockAll = useStableCallback(onDockAll)
  const handleCloseDetached = useStableCallback(onCloseDetachedTab)
  const handleError = useStableCallback(reportError)

  const dispatch = useCallback((event: DetachedTabWindowEvent) => {
    const next = reduceDetachedTabWindows(stateRef.current, event)
    stateRef.current = next
    setWindowState(next)
    return next
  }, [])

  const finalizeClosedWindow = useCallback((tab: DetachedTabId, child: Window, synchronous: boolean) => {
    const slot = stateRef.current.context.slots[tab]
    if (slot?.status !== 'open' || slot.window !== child) return
    cleanupsRef.current.get(child)?.()
    cleanupsRef.current.delete(child)
    const intent = slot.intent
    const apply = () => {
      dispatch({ type: 'WINDOW_CLOSED', tab, window: child })
      if (intent === 'close') {
        handleCloseDetached(tab)
      } else if (intent === 'dockSilent') {
        handleDock(tab, false, activeRef.current)
      } else {
        const restore = intent === 'dock' && activeRef.current
        handleDock(tab, restore, restore)
      }
    }
    if (synchronous && !inLifecycleRef.current) flushSync(apply)
    else apply()
  }, [dispatch, handleCloseDetached, handleDock])

  // Invalidate pending detach requests if their tab was closed before IPC resolved.
  useLayoutEffect(() => {
    for (const [tab, slot] of Object.entries(stateRef.current.context.slots) as [DetachedTabId, DetachedTabSlot | undefined][]) {
      if (slot?.status === 'preparing' && !openTabs.includes(tab)) {
        dispatch({ type: 'INVALIDATE_TAB', tab })
      }
    }
  }, [dispatch, openTabs])

  useLayoutEffect(() => {
    activeRef.current = sessionTitle !== null
    const entries = Object.entries(stateRef.current.context.slots) as [DetachedTabId, DetachedTabSlot | undefined][]
    if (!sessionTitle) {
      dispatch({ type: 'SESSION_DEACTIVATED' })
      inLifecycleRef.current = true
      try {
        for (const [tab, slot] of entries) {
          if (slot?.status !== 'open') continue
          if (slot.window.closed) finalizeClosedWindow(tab, slot.window, false)
          else slot.window.close()
        }
      } finally {
        inLifecycleRef.current = false
      }
      return
    }
    for (const [tab, slot] of entries) {
      if (slot?.status !== 'open') continue
      if (slot.window.closed) {
        finalizeClosedWindow(tab, slot.window, false)
      } else {
        slot.window.document.title = `${resolveTabLabel(tab)} - ${sessionTitle}`
      }
    }
  }, [dispatch, finalizeClosedWindow, sessionTitle])

  useEffect(() => () => {
    activeRef.current = false
    const entries = Object.entries(stateRef.current.context.slots) as [DetachedTabId, DetachedTabSlot | undefined][]
    stateRef.current = reduceDetachedTabWindows(stateRef.current, { type: 'SESSION_DEACTIVATED' })
    inLifecycleRef.current = true
    try {
      for (const [, slot] of entries) {
        if (slot?.status === 'open' && !slot.window.closed) slot.window.close()
      }
    } finally {
      inLifecycleRef.current = false
    }
  }, [])

  const detachTab = useCallback(async (tab: DetachedTabId) => {
    const existing = stateRef.current.context.slots[tab]
    if (existing?.status === 'open') {
      if (!existing.window.closed) {
        existing.window.focus()
        return
      }
      finalizeClosedWindow(tab, existing.window, false)
    } else if (existing?.status === 'preparing') {
      return
    }
    if (!app?.prepareInspectorWindow || !activeRef.current || !openTabsRef.current.includes(tab)) return
    const requested = dispatch({ type: 'REQUEST_OPEN', tab })
    const slot = requested.context.slots[tab]
    if (slot?.status !== 'preparing') return
    const { requestId, epoch } = slot
    let child: Window | null = null
    try {
      const name = await app.prepareInspectorWindow()
      const currentSlot = stateRef.current.context.slots[tab]
      const stillValid =
        activeRef.current &&
        openTabsRef.current.includes(tab) &&
        stateRef.current.context.epoch === epoch &&
        currentSlot?.status === 'preparing' &&
        currentSlot.requestId === requestId
      if (!stillValid) {
        dispatch({ type: 'OPEN_FAILED', tab, requestId })
        return
      }
      child = window.open('about:blank', name)
      if (!child) throw new Error('The inspector window could not be opened.')
      if (titleRef.current) child.document.title = `${resolveTabLabel(tab)} - ${titleRef.current}`
      const cleanup = mirrorAppearance(child)
      cleanupsRef.current.set(child, cleanup)
      const opened = dispatch({ type: 'OPEN_SUCCEEDED', tab, requestId, window: child })
      const accepted = opened.context.slots[tab]
      if (accepted?.status !== 'open' || accepted.window !== child) {
        cleanup()
        cleanupsRef.current.delete(child)
        child.close()
        return
      }
      const openedWindow = child
      openedWindow.addEventListener('pagehide', () => {
        // Chromium discards listeners owned by the closing document after pagehide.
        // Move the live panel back while both documents are still available.
        finalizeClosedWindow(tab, openedWindow, true)
      }, { once: true })
      handleDetach(tab)
    } catch (error) {
      dispatch({ type: 'OPEN_FAILED', tab, requestId })
      if (child) {
        cleanupsRef.current.get(child)?.()
        cleanupsRef.current.delete(child)
        child.close()
      }
      handleError(error)
    }
  }, [app, dispatch, finalizeClosedWindow, handleDetach, handleError])

  const dockTab = useCallback((tab: DetachedTabId) => {
    const slot = stateRef.current.context.slots[tab]
    if (slot?.status === 'preparing') {
      dispatch({ type: 'INVALIDATE_TAB', tab })
      return
    }
    if (slot?.status !== 'open') return
    dispatch({ type: 'SET_INTENT', tab, intent: 'dock' })
    if (slot.window.closed) finalizeClosedWindow(tab, slot.window, false)
    else slot.window.close()
  }, [dispatch, finalizeClosedWindow])

  const closeTab = useCallback((tab: DetachedTabId) => {
    const slot = stateRef.current.context.slots[tab]
    if (slot?.status === 'preparing') {
      dispatch({ type: 'INVALIDATE_TAB', tab })
      return
    }
    if (slot?.status !== 'open') return
    dispatch({ type: 'SET_INTENT', tab, intent: 'close' })
    if (slot.window.closed) finalizeClosedWindow(tab, slot.window, false)
    else slot.window.close()
  }, [dispatch, finalizeClosedWindow])

  const dockAll = useCallback(() => {
    const openEntries = (Object.entries(stateRef.current.context.slots) as [DetachedTabId, DetachedTabSlot | undefined][])
      .filter((entry): entry is [DetachedTabId, Extract<DetachedTabSlot, { status: 'open' }>] => entry[1]?.status === 'open')
    const hasDockedTabs = openTabsRef.current.some((tab) => !detachedTabsRef.current.includes(tab))
    const openTabSet = new Set(openEntries.map(([tab]) => tab))
    const orderedDetached = detachedTabsRef.current.filter((tab) => openTabSet.has(tab))
    const activateTab = hasDockedTabs
      ? undefined
      : orderedDetached[orderedDetached.length - 1] ?? openEntries[openEntries.length - 1]?.[0]
    dispatch({ type: 'PREPARE_DOCK_ALL', activateTab })
    if (openEntries.length === 0) {
      handleDockAll()
      return
    }
    for (const [tab, slot] of openEntries) {
      if (slot.window.closed) finalizeClosedWindow(tab, slot.window, false)
      else slot.window.close()
    }
  }, [dispatch, finalizeClosedWindow, handleDockAll])

  const focusTab = useCallback((tab: DetachedTabId) => {
    const slot = stateRef.current.context.slots[tab]
    if (slot?.status !== 'open') return false
    if (slot.window.closed) {
      finalizeClosedWindow(tab, slot.window, false)
      return false
    }
    slot.window.focus()
    return true
  }, [finalizeClosedWindow])

  const popups = useMemo(() => extractOpenPopups(windowState), [windowState])

  return useMemo(() => ({
    popups,
    detachTab: app?.prepareInspectorWindow ? detachTab : undefined,
    dockTab,
    closeTab,
    dockAll,
    focusTab,
  }), [app, popups, detachTab, dockTab, closeTab, dockAll, focusTab])
}

export interface InspectorWindowContextValue {
  popup: Window | null
  toggle?: () => void | Promise<void>
}

export const DOCKED_INSPECTOR_WINDOW: InspectorWindowContextValue = { popup: null, toggle: undefined }

export const InspectorWindowContext = createContext<InspectorWindowContextValue>(DOCKED_INSPECTOR_WINDOW)

export function InspectorWindowButton() {
  const { popup, toggle } = useContext(InspectorWindowContext)
  if (!toggle) return null
  return <IconButton xstyle={inspectorStyles.inspectorHeaderButton} label={popup ? 'Dock inspector' : 'Detach inspector'} onClick={toggle}>
    {popup ? <SidebarRight size={16} /> : <ArrowSquareOut size={16} />}
  </IconButton>
}

/** Keep the portal target stable so a window move preserves panel drafts, selection and scroll. */
export function InspectorWindowMount({ children }: { children: ReactNode }) {
  const { popup } = useContext(InspectorWindowContext)
  const dock = useRef<HTMLDivElement>(null)
  const [host] = useState(() => document.createElement('div'))
  useLayoutEffect(() => {
    const target = popup && !popup.closed ? popup.document.body : dock.current
    host.style.display = 'contents'
    target?.append(host)
    return () => host.remove()
  }, [host, popup])
  return <><div ref={dock} style={{ display: 'contents' }} />{createPortal(
    <ModalContainerContext value={popup && !popup.closed ? popup.document.body : null}>{children}</ModalContainerContext>, host,
  )}</>
}

interface InspectorTabWindowProps {
  tab: DetachedTabId
  label: string
  icon: ReactNode
  count?: number
  browserActive?: boolean
  popup: Window | null
  getDockTarget: () => HTMLElement | null
  dockKey: number
  onDock?: () => void
  children: ReactNode
}

/**
 * Keeps a single inspector tab's live DOM host stable as it moves between the
 * docked sidebar and its own native popup window.
 */
export function InspectorTabWindow({
  tab,
  label,
  icon,
  count,
  browserActive,
  popup,
  getDockTarget,
  dockKey,
  onDock,
  children,
}: InspectorTabWindowProps) {
  const [host] = useState(() => document.createElement('div'))
  const detachedBodyRef = useRef<HTMLDivElement | null>(null)
  const getDockTargetRef = useRef(getDockTarget)
  getDockTargetRef.current = getDockTarget
  const livePopup = popup
  const contextValue = useMemo(
    () => ({ popup: livePopup, toggle: livePopup ? onDock : undefined }),
    [livePopup, onDock],
  )

  useLayoutEffect(() => {
    const target = livePopup ? detachedBodyRef.current : getDockTargetRef.current()
    host.style.display = 'contents'
    if (target) {
      if (host.parentNode !== target) target.append(host)
    } else if (host.parentNode) {
      host.remove()
    }
  }, [host, livePopup, dockKey])

  useLayoutEffect(() => () => {
    host.remove()
  }, [host])

  return (
    <>
      {livePopup ? createPortal(
        <InspectorWindowContext value={contextValue}>
          <ModalContainerContext value={livePopup.document.body}>
            <aside
              className={`inspector ${stylex.props(inspectorStyles.inspector, detachedTabStyles.window).className ?? ''}`}
              aria-label={`${label} inspector`}
            >
              <span className="ink-bloom" aria-hidden="true" />
              <div className={`inspector__tabs ${stylex.props(inspectorStyles.inspectorTabs, detachedTabStyles.header).className ?? ''}`}>
                <div {...stylex.props(detachedTabStyles.title)}>
                  {icon}
                  <strong id={`inspector-detached-title-${tab}`} {...stylex.props(detachedTabStyles.label)}>{label}</strong>
                  {tab === 'browser' && browserActive ? (
                    <span className={`inspector__browser-activity ${stylex.props(inspectorStyles.inspectorBrowserActivity).className ?? ''}`} aria-label="Browser activity" />
                  ) : null}
                  {count ? (
                    <span className={`inspector__tab-count ${stylex.props(inspectorStyles.inspectorTabCount).className ?? ''}`}>{count}</span>
                  ) : null}
                </div>
                <span className={`inspector__tab-spacer ${stylex.props(inspectorStyles.inspectorTabSpacer).className ?? ''}`} />
                {onDock ? (
                  <IconButton
                    xstyle={inspectorStyles.inspectorHeaderButton}
                    label={`Dock ${label} tab`}
                    onClick={onDock}
                  >
                    <SidebarRight size={16} />
                  </IconButton>
                ) : null}
              </div>
              <div
                ref={detachedBodyRef}
                id={`inspector-panel-${tab}`}
                className={`inspector__body ${stylex.props(inspectorStyles.inspectorBody).className ?? ''}`}
                role="tabpanel"
                aria-labelledby={`inspector-detached-title-${tab}`}
                tabIndex={0}
              />
            </aside>
          </ModalContainerContext>
        </InspectorWindowContext>,
        livePopup.document.body,
      ) : null}
      {createPortal(
        <InspectorWindowContext value={contextValue}>
          <ModalContainerContext value={livePopup ? livePopup.document.body : null}>
            {children}
          </ModalContainerContext>
        </InspectorWindowContext>,
        host,
      )}
    </>
  )
}

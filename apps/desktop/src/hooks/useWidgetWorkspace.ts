import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useMachine } from '@xstate/react'
import { sameSessionPath } from '@/hooks/useBackgroundJobs'
import type {
  ApexApi,
  SaveWidgetInput,
  WidgetBridgeEvent,
  WidgetBundle,
  WidgetRecord,
  WidgetScope,
  WidgetState,
} from '@/types/api'
import { shouldMountWidgetFrame, widgetWorkspaceMachine } from './widgetWorkspaceMachine'

export interface WidgetWorkspaceApi {
  widgets: WidgetRecord[]
  root: string
  scope: WidgetScope
  activeSlug: string | null
  activeBundle: WidgetBundle | null
  isVisible: boolean
  shouldMountFrame: boolean
  frameRevision: number
  loading: boolean
  error: string | null
  refreshWidgets(): Promise<WidgetRecord[]>
  selectWidget(slug: string | null): Promise<WidgetBundle | null>
  saveWidget(input: SaveWidgetInput): Promise<WidgetBundle | null>
  deleteWidget(slug: string): Promise<boolean>
  saveWidgetState(slug: string, state: unknown): void
  resetWidgetState(slug: string): Promise<void>
  refreshFrame(): Promise<void>
  pinWidget(title: string, html: string): Promise<void>
}

export interface UseWidgetWorkspaceOptions {
  bridge: ApexApi | null
  cwd?: string
  sessionFile?: string
  isVisible: boolean
  onOpenWidgetsTab(): void
  onCloseWidgetsTab(): void
  onToast?(message: string): void
}

const STATE_SAVE_DEBOUNCE_MS = 250

export function useWidgetWorkspace(options: UseWidgetWorkspaceOptions): WidgetWorkspaceApi {
  const { bridge, cwd, sessionFile, isVisible, onOpenWidgetsTab, onCloseWidgetsTab, onToast } = options
  const widgetsApi = bridge?.widgets

  const [snapshot, send, actor] = useMachine(widgetWorkspaceMachine)
  const { widgets, root, scope, activeSlug, activeBundle, frameRevision, error } = snapshot.context
  const loading = snapshot.matches({ lifecycle: 'loading' })
  const shouldMountFrame = snapshot.matches({ frame: 'mounted' }) && shouldMountWidgetFrame(snapshot.context)

  const current = useCallback(() => actor.getSnapshot().context, [actor])
  const cwdRef = useRef(cwd)
  cwdRef.current = cwd
  const sessionFileRef = useRef(sessionFile)
  sessionFileRef.current = sessionFile
  const isVisibleRef = useRef(isVisible)
  isVisibleRef.current = isVisible
  const scopeGenRef = useRef(0)
  const callbacksRef = useRef({ onOpenWidgetsTab, onCloseWidgetsTab, onToast })
  callbacksRef.current = { onOpenWidgetsTab, onCloseWidgetsTab, onToast }

  // Pending debounced state write so switching/hibernating flushes immediately without data loss
  const pendingStateRef = useRef<{
    cwd: string | undefined
    slug: string
    state: unknown
    timer: ReturnType<typeof setTimeout>
  } | null>(null)

  const flushPendingState = useCallback(() => {
    const pending = pendingStateRef.current
    if (!pending || !widgetsApi) return
    clearTimeout(pending.timer)
    pendingStateRef.current = null
    void widgetsApi.writeState(pending.cwd, pending.slug, pending.state)
      .then(() => {
        send({ type: 'STATE_UPDATED', slug: pending.slug, state: pending.state, hasState: pending.state !== null && pending.state !== undefined })
      })
      .catch(() => undefined)
  }, [send, widgetsApi])

  useEffect(() => () => flushPendingState(), [flushPendingState])

  // Sync visibility to machine (immediately hibernates iframe when isVisible becomes false)
  useEffect(() => {
    if (!isVisible) flushPendingState()
    send({ type: 'SET_VISIBLE', visible: isVisible })
  }, [flushPendingState, isVisible, send])

  // Reset when switching project cwd
  const lastCwdRef = useRef<string | undefined>(cwd)
  useEffect(() => {
    if (lastCwdRef.current === cwd) return
    flushPendingState()
    lastCwdRef.current = cwd
    scopeGenRef.current += 1
    send({ type: 'RESET' })
  }, [cwd, flushPendingState, send])

  const loadWidget = useCallback(
    async (slug: string, gen = scopeGenRef.current, requestCwd = cwdRef.current): Promise<WidgetBundle | null> => {
      if (!widgetsApi) return null
      send({ type: 'LOAD_STARTED' })
      try {
        const bundle = await widgetsApi.read(requestCwd, slug)
        if (scopeGenRef.current !== gen || cwdRef.current !== requestCwd) return null
        if (!bundle) {
          send({ type: 'LOAD_FAILED', error: `Widget "${slug}" not found` })
          return null
        }
        send({ type: 'WIDGET_LOADED', bundle })
        return bundle
      } catch (err) {
        if (scopeGenRef.current !== gen || cwdRef.current !== requestCwd) return null
        const msg = err instanceof Error ? err.message : String(err)
        send({ type: 'LOAD_FAILED', error: msg })
        return null
      }
    },
    [send, widgetsApi],
  )

  const refreshWidgets = useCallback(async (): Promise<WidgetRecord[]> => {
    if (!widgetsApi) return []
    const gen = scopeGenRef.current
    const requestCwd = cwdRef.current
    send({ type: 'LOAD_STARTED' })
    try {
      const list = await widgetsApi.list(requestCwd)
      if (scopeGenRef.current !== gen || cwdRef.current !== requestCwd) return []
      send({ type: 'WIDGETS_LOADED', list })
      return list.widgets
    } catch (err) {
      if (scopeGenRef.current !== gen || cwdRef.current !== requestCwd) return []
      send({ type: 'LOAD_FAILED', error: err instanceof Error ? err.message : String(err) })
      return []
    }
  }, [send, widgetsApi])

  const selectWidget = useCallback(
    async (slug: string | null): Promise<WidgetBundle | null> => {
      flushPendingState()
      send({ type: 'SELECT_WIDGET', slug })
      if (!slug) return null
      return loadWidget(slug)
    },
    [flushPendingState, loadWidget, send],
  )

  // Zero startup tax: only list, load, and watch once the Widgets panel is actually visible
  useEffect(() => {
    if (!isVisible || !widgetsApi) return
    const gen = scopeGenRef.current
    const requestCwd = cwdRef.current
    void widgetsApi.watch(requestCwd, true).catch(() => undefined)
    void refreshWidgets().then((list) => {
      if (scopeGenRef.current !== gen || cwdRef.current !== requestCwd || !isVisibleRef.current) return
      const targetSlug = current().activeSlug ?? list[0]?.slug ?? null
      if (targetSlug) {
        void loadWidget(targetSlug, gen, requestCwd)
      }
    })
    return () => {
      void widgetsApi.watch(requestCwd, false).catch(() => undefined)
    }
  }, [current, cwd, isVisible, loadWidget, refreshWidgets, widgetsApi])

  // Subscribe to agent/main widget bridge events
  useEffect(() => {
    if (!widgetsApi) return
    const matchesScope = (event: { sessionFile?: string; cwd?: string }): boolean => {
      if (event.sessionFile) {
        return Boolean(sessionFileRef.current && sameSessionPath(event.sessionFile, sessionFileRef.current))
      }
      if (event.cwd) {
        return sameSessionPath(event.cwd, cwdRef.current)
      }
      return false
    }
    return widgetsApi.onEvent((event: WidgetBridgeEvent) => {
      if (event.type === 'open') {
        if (!matchesScope(event)) return
        callbacksRef.current.onOpenWidgetsTab()
        if (event.slug) {
          void selectWidget(event.slug)
        } else {
          void refreshWidgets()
        }
        return
      }
      if (event.type === 'close') {
        if (!matchesScope(event)) return
        callbacksRef.current.onCloseWidgetsTab()
        return
      }
      if (event.type === 'widgets-changed') {
        if (event.cwd && !sameSessionPath(event.cwd, cwdRef.current)) return
        if (!isVisibleRef.current) return
        const active = current().activeSlug
        void refreshWidgets().then((list) => {
          if (!isVisibleRef.current) return
          const target = event.slug && event.slug === active ? event.slug : (current().activeSlug ?? list[0]?.slug)
          if (target && (!current().activeBundle || event.slug === target || event.reason === 'fs-changed')) {
            void loadWidget(target)
          }
        })
        return
      }
      if (event.type === 'state-changed') {
        if (event.cwd && !sameSessionPath(event.cwd, cwdRef.current)) return
        if (!isVisibleRef.current) return
        if (current().activeSlug === event.slug) {
          void loadWidget(event.slug)
        }
      }
    })
  }, [current, loadWidget, refreshWidgets, selectWidget, widgetsApi])

  // Report active widget state to main process (only after visible or when visibility/active changes)
  const lastReportedRef = useRef<{ open: boolean; slug?: string } | null>(null)
  useEffect(() => {
    if (!widgetsApi) return
    const nextOpen = isVisible
    const nextSlug = activeSlug ?? undefined
    if (lastReportedRef.current === null && !nextOpen && !nextSlug) return
    if (lastReportedRef.current?.open === nextOpen && lastReportedRef.current?.slug === nextSlug) return
    lastReportedRef.current = { open: nextOpen, slug: nextSlug }
    const state: WidgetState = {
      open: nextOpen,
      ...(nextSlug ? { activeSlug: nextSlug } : {}),
      scope,
      updatedAt: Date.now(),
    }
    void widgetsApi.reportState(sessionFile, state).catch(() => undefined)
  }, [activeSlug, isVisible, scope, sessionFile, widgetsApi])

  const saveWidget = useCallback(
    async (input: SaveWidgetInput): Promise<WidgetBundle | null> => {
      if (!widgetsApi) return null
      try {
        const bundle = await widgetsApi.save(cwdRef.current, input)
        send({ type: 'WIDGET_SAVED', bundle })
        return bundle
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        send({ type: 'LOAD_FAILED', error: msg })
        callbacksRef.current.onToast?.(msg)
        return null
      }
    },
    [send, widgetsApi],
  )

  const deleteWidget = useCallback(
    async (slug: string): Promise<boolean> => {
      if (!widgetsApi) return false
      if (pendingStateRef.current?.slug === slug) {
        clearTimeout(pendingStateRef.current.timer)
        pendingStateRef.current = null
      }
      try {
        const removed = await widgetsApi.delete(cwdRef.current, slug)
        if (!removed) return false
        send({ type: 'WIDGET_DELETED', slug })
        const nextSlug = current().activeSlug
        if (nextSlug && isVisibleRef.current) {
          void loadWidget(nextSlug)
        }
        return true
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        callbacksRef.current.onToast?.(msg)
        return false
      }
    },
    [current, loadWidget, send, widgetsApi],
  )

  const saveWidgetState = useCallback(
    (slug: string, state: unknown) => {
      if (!widgetsApi) return
      const requestCwd = cwdRef.current
      if (pendingStateRef.current) {
        if (pendingStateRef.current.slug !== slug || pendingStateRef.current.cwd !== requestCwd) {
          flushPendingState()
        } else {
          clearTimeout(pendingStateRef.current.timer)
        }
      }
      const timer = setTimeout(() => {
        pendingStateRef.current = null
        void widgetsApi.writeState(requestCwd, slug, state)
          .then(() => {
            send({ type: 'STATE_UPDATED', slug, state, hasState: state !== null && state !== undefined })
          })
          .catch((err) => {
            const msg = err instanceof Error ? err.message : String(err)
            callbacksRef.current.onToast?.(msg)
          })
      }, STATE_SAVE_DEBOUNCE_MS)
      pendingStateRef.current = { cwd: requestCwd, slug, state, timer }
    },
    [flushPendingState, send, widgetsApi],
  )

  const resetWidgetState = useCallback(
    async (slug: string): Promise<void> => {
      if (!widgetsApi) return
      if (pendingStateRef.current?.slug === slug) {
        clearTimeout(pendingStateRef.current.timer)
        pendingStateRef.current = null
      }
      try {
        await widgetsApi.writeState(cwdRef.current, slug, null)
        send({ type: 'STATE_UPDATED', slug, state: null, hasState: false })
        await loadWidget(slug)
        send({ type: 'REFRESH_FRAME' })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        callbacksRef.current.onToast?.(msg)
      }
    },
    [loadWidget, send, widgetsApi],
  )

  const refreshFrame = useCallback(async (): Promise<void> => {
    const slug = current().activeSlug
    if (!slug) return
    flushPendingState()
    await loadWidget(slug)
    send({ type: 'REFRESH_FRAME' })
  }, [current, flushPendingState, loadWidget, send])

  const pinWidget = useCallback(
    async (title: string, html: string): Promise<void> => {
      if (!widgetsApi) throw new Error('Widgets are only available in the desktop app.')
      const bundle = await widgetsApi.save(cwdRef.current, { title, html })
      send({ type: 'WIDGET_SAVED', bundle })
      callbacksRef.current.onOpenWidgetsTab()
      callbacksRef.current.onToast?.(`Pinned "${bundle.widget.title}" to Widgets.`)
    },
    [send, widgetsApi],
  )

  return useMemo(
    () => ({
      widgets,
      root,
      scope,
      activeSlug,
      activeBundle,
      isVisible,
      shouldMountFrame,
      frameRevision,
      loading,
      error,
      refreshWidgets,
      selectWidget,
      saveWidget,
      deleteWidget,
      saveWidgetState,
      resetWidgetState,
      refreshFrame,
      pinWidget,
    }),
    [
      widgets,
      root,
      scope,
      activeSlug,
      activeBundle,
      isVisible,
      shouldMountFrame,
      frameRevision,
      loading,
      error,
      refreshWidgets,
      selectWidget,
      saveWidget,
      deleteWidget,
      saveWidgetState,
      resetWidgetState,
      refreshFrame,
      pinWidget,
    ],
  )
}

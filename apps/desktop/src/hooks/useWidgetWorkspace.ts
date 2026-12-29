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

export interface WidgetStateSaveTarget {
  cwd?: string
  scope: WidgetScope
}

export interface WidgetWorkspaceApi {
  widgets: WidgetRecord[]
  root: string
  scope: WidgetScope
  activeSlug: string | null
  activeBundle: WidgetBundle | null
  activeCwd?: string
  isVisible: boolean
  shouldMountFrame: boolean
  frameRevision: number
  loading: boolean
  error: string | null
  refreshWidgets(): Promise<WidgetRecord[]>
  selectWidget(slug: string | null): Promise<WidgetBundle | null>
  saveWidget(input: SaveWidgetInput): Promise<WidgetBundle | null>
  deleteWidget(slug: string): Promise<boolean>
  saveWidgetState(slug: string, state: unknown, target?: WidgetStateSaveTarget): void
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

interface PendingStateWrite {
  id: number
  cwd: string | undefined
  scope: WidgetScope
  scopeGen: number
  slug: string
  state: unknown
  timer: ReturnType<typeof setTimeout> | null
  promise: Promise<boolean> | null
}

interface LoadWidgetOptions {
  gen?: number
  requestCwd?: string
  selectionGen?: number
  forceReload?: boolean
}

const STATE_SAVE_DEBOUNCE_MS = 250

export function useWidgetWorkspace(options: UseWidgetWorkspaceOptions): WidgetWorkspaceApi {
  const { bridge, cwd, sessionFile, isVisible, onOpenWidgetsTab, onCloseWidgetsTab, onToast } = options
  const widgetsApi = bridge?.widgets

  const [snapshot, send, actor] = useMachine(widgetWorkspaceMachine)
  const { widgets, root, scope, activeSlug, activeBundle, activeCwd, frameRevision, error } = snapshot.context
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
  const selectionGenRef = useRef(0)
  const callbacksRef = useRef({ onOpenWidgetsTab, onCloseWidgetsTab, onToast })
  callbacksRef.current = { onOpenWidgetsTab, onCloseWidgetsTab, onToast }

  // Pending debounced state write + in-flight writes so switching/hibernating/refreshing
  // flushes cleanly without data loss, race conditions, or silently swallowed failures.
  const pendingStateIdRef = useRef(0)
  const pendingStateRef = useRef<PendingStateWrite | null>(null)
  const inFlightWritesRef = useRef<Set<Promise<boolean>>>(new Set())

  const executePendingWrite = useCallback(
    (entry: PendingStateWrite): Promise<boolean> => {
      if (!widgetsApi) return Promise.resolve(true)
      if (entry.promise) return entry.promise
      if (entry.timer !== null) {
        clearTimeout(entry.timer)
        entry.timer = null
      }
      let run: Promise<boolean> | null = null
      run = (async () => {
        try {
          const result = await widgetsApi.writeState(entry.cwd, entry.slug, entry.state)
          if (pendingStateRef.current?.id === entry.id) {
            pendingStateRef.current = null
          }
          if (scopeGenRef.current === entry.scopeGen && current().activeCwd === entry.cwd) {
            send({
              type: 'STATE_UPDATED',
              slug: entry.slug,
              state: entry.state,
              hasState: entry.state !== null && entry.state !== undefined,
              stateRevision: result?.stateRevision,
            })
          }
          return true
        } catch (err) {
          if (pendingStateRef.current?.id === entry.id) {
            entry.promise = null
          }
          const msg = err instanceof Error ? err.message : String(err)
          const errorText = `Failed to save widget state: ${msg}`
          if (scopeGenRef.current === entry.scopeGen) {
            send({ type: 'STATE_SAVE_FAILED', error: errorText })
          }
          callbacksRef.current.onToast?.(errorText)
          return false
        } finally {
          if (run) inFlightWritesRef.current.delete(run)
        }
      })()
      entry.promise = run
      inFlightWritesRef.current.add(run)
      return run
    },
    [current, send, widgetsApi],
  )

  const flushPendingState = useCallback(async (): Promise<boolean> => {
    if (!widgetsApi) return true
    let ok = true
    const inFlight = [...inFlightWritesRef.current]
    if (inFlight.length > 0) {
      const results = await Promise.all(inFlight)
      if (results.some((r) => !r)) ok = false
    }
    const pending = pendingStateRef.current
    if (pending) {
      const flushed = await executePendingWrite(pending)
      if (!flushed) ok = false
    }
    return ok
  }, [executePendingWrite, widgetsApi])

  useEffect(() => () => {
    void flushPendingState()
  }, [flushPendingState])

  // Sync visibility to machine (immediately hibernates iframe when isVisible becomes false)
  useEffect(() => {
    if (!isVisible) void flushPendingState()
    send({ type: 'SET_VISIBLE', visible: isVisible })
  }, [flushPendingState, isVisible, send])

  // Reset when switching project cwd
  const lastCwdRef = useRef<string | undefined>(cwd)
  useEffect(() => {
    if (lastCwdRef.current === cwd) return
    void flushPendingState()
    lastCwdRef.current = cwd
    scopeGenRef.current += 1
    selectionGenRef.current += 1
    send({ type: 'RESET' })
  }, [cwd, flushPendingState, send])

  const loadWidget = useCallback(
    async (slug: string, opts?: LoadWidgetOptions): Promise<WidgetBundle | null> => {
      if (!widgetsApi) return null
      const gen = opts?.gen ?? scopeGenRef.current
      const requestCwd = opts && 'requestCwd' in opts ? opts.requestCwd : cwdRef.current
      const selGen = opts?.selectionGen ?? ++selectionGenRef.current
      const forceReload = Boolean(opts?.forceReload)
      send({ type: 'LOAD_STARTED' })
      try {
        const bundle = await widgetsApi.read(requestCwd, slug)
        if (
          scopeGenRef.current !== gen ||
          cwdRef.current !== requestCwd ||
          selectionGenRef.current !== selGen
        ) {
          return null
        }
        if (!bundle) {
          send({ type: 'LOAD_FAILED', error: `Widget "${slug}" not found` })
          return null
        }
        send({ type: 'WIDGET_LOADED', bundle, cwd: requestCwd, forceReload })
        return bundle
      } catch (err) {
        if (
          scopeGenRef.current !== gen ||
          cwdRef.current !== requestCwd ||
          selectionGenRef.current !== selGen
        ) {
          return null
        }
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
      const gen = scopeGenRef.current
      const requestCwd = cwdRef.current
      const selGen = ++selectionGenRef.current
      void flushPendingState()
      send({ type: 'SELECT_WIDGET', slug })
      if (!slug) return null
      return loadWidget(slug, { gen, requestCwd, selectionGen: selGen, forceReload: false })
    },
    [flushPendingState, loadWidget, send],
  )

  // Zero startup tax: only list, load, and watch once the Widgets panel is actually visible
  useEffect(() => {
    if (!isVisible || !widgetsApi) return
    const gen = scopeGenRef.current
    const requestCwd = cwdRef.current
    const initialSelGen = selectionGenRef.current
    void widgetsApi.watch(requestCwd, true).catch(() => undefined)
    void refreshWidgets().then((list) => {
      if (
        scopeGenRef.current !== gen ||
        cwdRef.current !== requestCwd ||
        !isVisibleRef.current ||
        selectionGenRef.current !== initialSelGen
      ) {
        return
      }
      const targetSlug = current().activeSlug ?? list[0]?.slug ?? null
      if (targetSlug) {
        void loadWidget(targetSlug, { gen, requestCwd, forceReload: false })
      }
    })
    return () => {
      void widgetsApi.watch(requestCwd, false).catch(() => undefined)
    }
  }, [current, cwd, isVisible, loadWidget, refreshWidgets, widgetsApi])

  // Subscribe to agent/main widget bridge events
  useEffect(() => {
    if (!widgetsApi) return
    const matchesSession = (event: { sessionFile?: string; cwd?: string }): boolean => {
      // Fail closed: UI-changing open/close events require an explicit bound session match.
      if (!event.sessionFile || !sessionFileRef.current) return false
      if (!sameSessionPath(event.sessionFile, sessionFileRef.current)) return false
      if (event.cwd && !sameSessionPath(event.cwd, cwdRef.current)) return false
      return true
    }
    return widgetsApi.onEvent((event: WidgetBridgeEvent) => {
      if (event.type === 'open') {
        if (!matchesSession(event)) return
        callbacksRef.current.onOpenWidgetsTab()
        if (event.slug) {
          void selectWidget(event.slug)
        } else {
          void refreshWidgets()
        }
        return
      }
      if (event.type === 'close') {
        if (!matchesSession(event)) return
        callbacksRef.current.onCloseWidgetsTab()
        return
      }
      if (event.type === 'widgets-changed') {
        if (event.cwd && !sameSessionPath(event.cwd, cwdRef.current)) return
        if (!isVisibleRef.current) return
        const gen = scopeGenRef.current
        const requestCwd = cwdRef.current
        const selGen = selectionGenRef.current
        const active = current().activeSlug
        void refreshWidgets().then((list) => {
          if (
            scopeGenRef.current !== gen ||
            cwdRef.current !== requestCwd ||
            !isVisibleRef.current ||
            selectionGenRef.current !== selGen
          ) {
            return
          }
          const target = event.slug && event.slug === active ? event.slug : (current().activeSlug ?? list[0]?.slug)
          if (target && (!current().activeBundle || event.slug === target || event.reason === 'fs-changed')) {
            void loadWidget(target, { gen, requestCwd, forceReload: false })
          }
        })
        return
      }
      if (event.type === 'state-changed') {
        if (event.cwd && !sameSessionPath(event.cwd, cwdRef.current)) return
        if (event.source === 'self') {
          // Self-originated state writes must never reload or rekey the live iframe.
          if (event.stateRevision !== undefined) {
            send({
              type: 'STATE_UPDATED',
              slug: event.slug,
              hasState: event.stateRevision.length > 0,
              stateRevision: event.stateRevision,
              updateState: false,
            })
          }
          return
        }
        if (!isVisibleRef.current) return
        const active = current().activeBundle
        if (current().activeSlug === event.slug) {
          if (event.stateRevision !== undefined && active?.stateRevision === event.stateRevision) {
            return
          }
          void loadWidget(event.slug, {
            gen: scopeGenRef.current,
            requestCwd: cwdRef.current,
            forceReload: true,
          })
        }
      }
    })
  }, [current, loadWidget, refreshWidgets, selectWidget, send, widgetsApi])

  // Report active widget state to main process (deduped per sessionFile + open + slug + scope)
  const lastReportedRef = useRef<{
    sessionFile: string
    open: boolean
    slug?: string
    scope: WidgetScope
  } | null>(null)
  useEffect(() => {
    if (!widgetsApi || !sessionFile) return
    const nextOpen = isVisible
    const nextSlug = activeSlug ?? undefined
    if (lastReportedRef.current === null && !nextOpen && !nextSlug) return
    if (
      lastReportedRef.current?.sessionFile === sessionFile &&
      lastReportedRef.current?.open === nextOpen &&
      lastReportedRef.current?.slug === nextSlug &&
      lastReportedRef.current?.scope === scope
    ) {
      return
    }
    lastReportedRef.current = { sessionFile, open: nextOpen, slug: nextSlug, scope }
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
      const gen = scopeGenRef.current
      const requestCwd = cwdRef.current
      try {
        const bundle = await widgetsApi.save(requestCwd, input)
        if (scopeGenRef.current !== gen || cwdRef.current !== requestCwd) return null
        selectionGenRef.current += 1
        send({ type: 'WIDGET_SAVED', bundle, cwd: requestCwd })
        return bundle
      } catch (err) {
        if (scopeGenRef.current !== gen || cwdRef.current !== requestCwd) return null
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
      const gen = scopeGenRef.current
      const requestCwd = cwdRef.current
      if (pendingStateRef.current?.slug === slug && pendingStateRef.current?.cwd === requestCwd) {
        if (pendingStateRef.current.timer !== null) clearTimeout(pendingStateRef.current.timer)
        pendingStateRef.current = null
      }
      try {
        const removed = await widgetsApi.delete(requestCwd, slug)
        if (scopeGenRef.current !== gen || cwdRef.current !== requestCwd) return false
        if (!removed) return false
        selectionGenRef.current += 1
        send({ type: 'WIDGET_DELETED', slug })
        const nextSlug = current().activeSlug
        if (nextSlug && isVisibleRef.current) {
          void loadWidget(nextSlug, { gen, requestCwd, forceReload: false })
        }
        return true
      } catch (err) {
        if (scopeGenRef.current !== gen || cwdRef.current !== requestCwd) return false
        const msg = err instanceof Error ? err.message : String(err)
        callbacksRef.current.onToast?.(msg)
        return false
      }
    },
    [current, loadWidget, send, widgetsApi],
  )

  const saveWidgetState = useCallback(
    (slug: string, state: unknown, target?: WidgetStateSaveTarget) => {
      if (!widgetsApi) return
      const ctx = current()
      const resolvedScope: WidgetScope = target?.scope ?? (ctx.activeBundle?.widget.slug === slug ? ctx.activeBundle.widget.scope : ctx.scope)
      const resolvedCwd = target !== undefined
        ? (target.scope === 'global' ? undefined : target.cwd)
        : (ctx.activeBundle?.widget.slug === slug ? ctx.activeCwd : cwdRef.current)
      const gen = scopeGenRef.current

      const existing = pendingStateRef.current
      if (existing) {
        if (existing.slug !== slug || existing.cwd !== resolvedCwd) {
          void executePendingWrite(existing)
        } else if (existing.timer !== null) {
          clearTimeout(existing.timer)
          existing.timer = null
        }
      }

      const id = ++pendingStateIdRef.current
      const entry: PendingStateWrite = {
        id,
        cwd: resolvedCwd,
        scope: resolvedScope,
        scopeGen: gen,
        slug,
        state,
        timer: null,
        promise: null,
      }
      entry.timer = setTimeout(() => {
        entry.timer = null
        void executePendingWrite(entry)
      }, STATE_SAVE_DEBOUNCE_MS)
      pendingStateRef.current = entry
    },
    [current, executePendingWrite, widgetsApi],
  )

  const resetWidgetState = useCallback(
    async (slug: string): Promise<void> => {
      if (!widgetsApi) return
      const gen = scopeGenRef.current
      const requestCwd = cwdRef.current
      if (
        pendingStateRef.current &&
        pendingStateRef.current.slug === slug &&
        pendingStateRef.current.cwd === requestCwd &&
        pendingStateRef.current.promise === null
      ) {
        if (pendingStateRef.current.timer !== null) clearTimeout(pendingStateRef.current.timer)
        pendingStateRef.current = null
      }
      await flushPendingState()
      if (scopeGenRef.current !== gen || cwdRef.current !== requestCwd) return
      if (
        pendingStateRef.current &&
        pendingStateRef.current.slug === slug &&
        pendingStateRef.current.cwd === requestCwd
      ) {
        if (pendingStateRef.current.timer !== null) clearTimeout(pendingStateRef.current.timer)
        pendingStateRef.current = null
      }
      try {
        await widgetsApi.writeState(requestCwd, slug, null)
        if (scopeGenRef.current !== gen || cwdRef.current !== requestCwd) return
        send({ type: 'STATE_UPDATED', slug, state: null, hasState: false, stateRevision: '' })
        const reloaded = await loadWidget(slug, { gen, requestCwd, forceReload: true })
        if (scopeGenRef.current !== gen || cwdRef.current !== requestCwd || !reloaded) return
        send({ type: 'REFRESH_FRAME' })
      } catch (err) {
        if (scopeGenRef.current !== gen || cwdRef.current !== requestCwd) return
        const msg = err instanceof Error ? err.message : String(err)
        send({ type: 'STATE_SAVE_FAILED', error: msg })
        callbacksRef.current.onToast?.(msg)
      }
    },
    [flushPendingState, loadWidget, send, widgetsApi],
  )

  const refreshFrame = useCallback(async (): Promise<void> => {
    const gen = scopeGenRef.current
    const requestCwd = cwdRef.current
    const slug = current().activeSlug
    if (!slug) return
    const flushed = await flushPendingState()
    if (!flushed) return
    if (scopeGenRef.current !== gen || cwdRef.current !== requestCwd || current().activeSlug !== slug) return
    const reloaded = await loadWidget(slug, { gen, requestCwd, forceReload: true })
    if (scopeGenRef.current !== gen || cwdRef.current !== requestCwd || current().activeSlug !== slug || !reloaded) {
      return
    }
    send({ type: 'REFRESH_FRAME' })
  }, [current, flushPendingState, loadWidget, send])

  const pinWidget = useCallback(
    async (title: string, html: string): Promise<void> => {
      if (!widgetsApi) throw new Error('Widgets are only available in the desktop app.')
      const gen = scopeGenRef.current
      const requestCwd = cwdRef.current
      const bundle = await widgetsApi.save(requestCwd, { title, html })
      if (scopeGenRef.current !== gen || cwdRef.current !== requestCwd) return
      selectionGenRef.current += 1
      send({ type: 'WIDGET_SAVED', bundle, cwd: requestCwd })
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
      activeCwd,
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
      activeCwd,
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

import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useMachine } from '@xstate/react'
import { designWorkspaceMachine } from './designWorkspaceMachine'
import { MAX_DESIGN_PINS } from 'apex-core/design'
import { sameSessionPath } from '@/hooks/useBackgroundJobs'
import type {
  ApexApi,
  DesignAssetPayload,
  DesignBridgeEvent,
  DesignBundle,
  DesignExportFormat,
  DesignExportResult,
  DesignFrameLayout,
  DesignPin,
  DesignPreset,
  DesignSelection,
  DesignState,
  DesignWorkspaceInfo,
} from '@/types/api'

export interface DesignWorkspaceApi {
  workspaces: DesignWorkspaceInfo[]
  root: string
  scope: 'project' | 'global'
  activeWorkspace: DesignWorkspaceInfo | null
  activeFile: string | null
  bundles: Record<string, DesignBundle>
  imageAssets: Record<string, DesignAssetPayload>
  selection: DesignSelection | null
  pins: DesignPin[]
  loading: boolean
  error: string | null
  canUndo: boolean
  canRedo: boolean
  sendSignal: number
  focusSignal: number
  setActiveFile(file: string | null): void
  setSelection(selection: DesignSelection | null): void
  refreshWorkspaces(): Promise<DesignWorkspaceInfo[]>
  openWorkspace(slug: string, preferredFile?: string): Promise<DesignWorkspaceInfo | null>
  createWorkspace(input?: { name?: string; slug?: string; preset?: DesignPreset; blank?: boolean }): Promise<DesignWorkspaceInfo | null>
  renameWorkspace(slug: string, name: string): Promise<void>
  deleteWorkspace(slug: string): Promise<void>
  addFrame(input?: { file?: string; label?: string; preset?: DesignPreset; html?: string }): Promise<DesignFrameLayout | null>
  updateFrame(file: string, patch: Partial<Pick<DesignFrameLayout, 'x' | 'y' | 'width' | 'height' | 'label' | 'preset'>>): Promise<void>
  renameFrame(file: string, to: string): Promise<void>
  duplicateFrame(file: string): Promise<void>
  deleteFrame(file: string): Promise<void>
  applyHtmlEdit(file: string, nextHtml: string, pushHistory?: boolean): Promise<void>
  undo(): Promise<void>
  redo(): Promise<void>
  importFiles(): Promise<void>
  importDroppedFiles(files: FileList | File[]): Promise<void>
  importFolder(): Promise<void>
  exportFrame(file: string, format: DesignExportFormat, scale?: number, saveAs?: boolean): Promise<DesignExportResult | null>
  addPin(pin: Omit<DesignPin, 'id' | 'at' | 'workspace'>): DesignPin | null
  updatePinNote(id: string, note: string): void
  removePin(id: string): void
  clearPins(ids?: string[]): void
  requestSend(): void
  focusComposer(): void
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.addEventListener(
      'load',
      () => {
        const result = typeof reader.result === 'string' ? reader.result : ''
        const comma = result.indexOf(',')
        resolve(comma >= 0 ? result.slice(comma + 1) : result)
      },
      { once: true },
    )
    reader.addEventListener('error', () => reject(reader.error ?? new Error('Failed to read file')), { once: true })
    reader.readAsDataURL(file)
  })
}

export interface UseDesignWorkspaceOptions {
  bridge: ApexApi | null
  cwd?: string
  sessionFile?: string
  isOpen: boolean
  onOpenDesignTab(): void
  onCloseDesignTab(): void
  onToast?(message: string): void
}

export function useDesignWorkspace(options: UseDesignWorkspaceOptions): DesignWorkspaceApi {
  const { bridge, cwd, sessionFile, isOpen, onOpenDesignTab, onCloseDesignTab, onToast } = options
  const designApi = bridge?.design

  const [snapshot, send, actor] = useMachine(designWorkspaceMachine)
  const { workspaces, root, scope, activeWorkspace, activeFile, bundles, imageAssets, selection, pins, error, sendSignal, focusSignal, history } = snapshot.context
  const loading = snapshot.matches('loading')
  const current = useCallback(() => actor.getSnapshot().context, [actor])
  const setActiveFile = useCallback((file: string | null) => send({ type: 'SELECT_FILE', file }), [send])
  const setSelection = useCallback((selection: DesignSelection | null) => send({ type: 'SET_SELECTION', selection }), [send])
  const clearPins = useCallback(
    (ids?: string[]) => {
      send({ type: 'SET_PINS', pins: ids?.length ? current().pins.filter((pin) => !ids.includes(pin.id)) : [] })
    },
    [current, send],
  )
  const cwdRef = useRef(cwd)
  cwdRef.current = cwd
  const isOpenRef = useRef(isOpen)
  isOpenRef.current = isOpen
  const scopeGenRef = useRef(0)
  const wasOpenRef = useRef(isOpen)
  const sessionFileRef = useRef(sessionFile)
  sessionFileRef.current = sessionFile
  const callbacksRef = useRef({ onOpenDesignTab, onCloseDesignTab, onToast })
  callbacksRef.current = { onOpenDesignTab, onCloseDesignTab, onToast }

  // Reset workspace state when switching project cwd; reset selection/pins when switching sessions
  const lastCwdRef = useRef<string | undefined>(cwd)
  const lastSessionRef = useRef<string | undefined>(sessionFile)
  useEffect(() => {
    const cwdChanged = lastCwdRef.current !== cwd
    const sessionChanged = lastSessionRef.current !== sessionFile
    if (!cwdChanged && !sessionChanged) return
    lastCwdRef.current = cwd
    lastSessionRef.current = sessionFile
    if (cwdChanged) scopeGenRef.current += 1
    send({ type: 'RESET', sessionOnly: !cwdChanged })
  }, [cwd, sessionFile, send])

  const loadFrameContents = useCallback(
    async (ws: DesignWorkspaceInfo, gen = scopeGenRef.current, requestCwd = cwdRef.current) => {
      if (!designApi) return
      const nextBundles: Record<string, DesignBundle> = {}
      const nextImages: Record<string, DesignAssetPayload> = {}
      await Promise.all(
        ws.frames.map(async (frame) => {
          try {
            if (frame.kind === 'html') {
              nextBundles[frame.file] = await designApi.readBundle(requestCwd, ws.slug, frame.file)
            } else {
              nextImages[frame.file] = await designApi.readImageAsset(requestCwd, ws.slug, frame.file)
            }
          } catch {
            // Skip temporarily missing/unreadable frame
          }
        }),
      )
      if (scopeGenRef.current === gen && cwdRef.current === requestCwd && current().activeWorkspace?.slug === ws.slug) {
        send({ type: 'BUNDLES_LOADED', bundles: nextBundles })
        send({ type: 'IMAGE_ASSET_UPDATED', imageAssets: nextImages })
      }
    },
    [current, designApi, send],
  )

  const refreshWorkspaces = useCallback(async (): Promise<DesignWorkspaceInfo[]> => {
    if (!designApi) return []
    const gen = scopeGenRef.current
    const requestCwd = cwdRef.current
    send({ type: 'LOAD_STARTED' })
    try {
      const list = await designApi.listWorkspaces(requestCwd)
      if (scopeGenRef.current !== gen || cwdRef.current !== requestCwd) return []
      send({ type: 'WORKSPACES_LOADED', list })
      return list.workspaces
    } catch (err) {
      if (scopeGenRef.current !== gen || cwdRef.current !== requestCwd) return []
      send({ type: 'LOAD_FAILED', error: err instanceof Error ? err.message : String(err) })
      return []
    }
  }, [designApi, send])

  const openWorkspace = useCallback(
    async (slug: string, preferredFile?: string): Promise<DesignWorkspaceInfo | null> => {
      if (!designApi) return null
      const gen = scopeGenRef.current
      const requestCwd = cwdRef.current
      send({ type: 'LOAD_STARTED' })
      try {
        const ws = await designApi.readWorkspace(requestCwd, slug)
        if (scopeGenRef.current !== gen || cwdRef.current !== requestCwd) return null
        if (!ws) {
          send({ type: 'LOAD_FAILED', error: `Workspace "${slug}" not found` })
          return null
        }
        send({ type: 'WORKSPACE_OPENED', workspace: ws, preferredFile })
        await loadFrameContents(ws, gen, requestCwd)
        if (scopeGenRef.current !== gen || cwdRef.current !== requestCwd) return null
        void designApi.watchWorkspace(requestCwd, ws.slug).catch(() => undefined)
        await refreshWorkspaces()
        return ws
      } catch (err) {
        if (scopeGenRef.current !== gen || cwdRef.current !== requestCwd) return null
        const msg = err instanceof Error ? err.message : String(err)
        send({ type: 'LOAD_FAILED', error: msg })
        callbacksRef.current.onToast?.(msg)
        return null
      }
    },
    [designApi, loadFrameContents, refreshWorkspaces, send],
  )

  // Load workspace list and watch designs root when Design tab opens or cwd changes while open
  useEffect(() => {
    if (!isOpen || !designApi) return
    const gen = scopeGenRef.current
    const requestCwd = cwdRef.current
    void designApi.watchWorkspace(requestCwd, current().activeWorkspace?.slug ?? '').catch(() => undefined)
    void refreshWorkspaces().then((list) => {
      if (scopeGenRef.current !== gen || cwdRef.current !== requestCwd || !isOpenRef.current) return
      if (!current().activeWorkspace && list.length > 0) {
        void openWorkspace(list[0].slug)
      }
    })
  }, [current, isOpen, cwd, designApi, refreshWorkspaces, openWorkspace])

  // Unwatch when panel closes or unmounts
  useEffect(() => {
    if (!designApi) return
    if (!isOpen) {
      if (wasOpenRef.current) scopeGenRef.current += 1
      void designApi.watchWorkspace(cwdRef.current, null).catch(() => undefined)
    }
    wasOpenRef.current = isOpen
    return () => {
      scopeGenRef.current += 1
      void designApi.watchWorkspace(cwdRef.current, null).catch(() => undefined)
    }
  }, [designApi, isOpen])

  // Subscribe to main-process / agent Design events, strictly scoped to active session/cwd
  useEffect(() => {
    if (!designApi) return
    const matchesEventScope = (event: { sessionFile?: string; cwd?: string }): boolean => {
      if (event.sessionFile) {
        return Boolean(sessionFileRef.current && sameSessionPath(event.sessionFile, sessionFileRef.current))
      }
      if (event.cwd) {
        return sameSessionPath(event.cwd, cwdRef.current)
      }
      return false
    }
    return designApi.onEvent((event: DesignBridgeEvent) => {
      if (event.type === 'open') {
        if (!matchesEventScope(event)) return
        callbacksRef.current.onOpenDesignTab()
        void openWorkspace(event.workspace, event.file)
        return
      }
      if (event.type === 'close') {
        if (!matchesEventScope(event)) return
        callbacksRef.current.onCloseDesignTab()
        return
      }
      if (event.type === 'clear-pins') {
        if (!matchesEventScope(event)) return
        clearPins(event.ids)
        return
      }
      if (event.type === 'workspace-changed') {
        if (event.cwd && !sameSessionPath(event.cwd, cwdRef.current)) return
        const gen = scopeGenRef.current
        const requestCwd = cwdRef.current
        void refreshWorkspaces().then((list) => {
          if (scopeGenRef.current !== gen || cwdRef.current !== requestCwd || !isOpenRef.current) return
          if (!current().activeWorkspace && list.length > 0) {
            void openWorkspace(list[0].slug)
          }
        })
        const cur = current().activeWorkspace
        if (cur && cur.slug === event.workspace) {
          void designApi
            .readWorkspace(requestCwd, cur.slug)
            .then((updated) => {
              if (scopeGenRef.current !== gen || cwdRef.current !== requestCwd) return
              if (!updated) {
                send({ type: 'WORKSPACE_REMOVED' })
                return
              }
              send({ type: 'WORKSPACE_UPDATED', workspace: updated })
              void loadFrameContents(updated, gen, requestCwd)
            })
            .catch(() => undefined)
        }
      }
    })
  }, [clearPins, current, designApi, loadFrameContents, openWorkspace, refreshWorkspaces, send])

  // Sync live DesignState back to main process so agent `design({ action: "status" })` is always up to date
  useEffect(() => {
    if (!designApi) return
    const state: DesignState = {
      open: isOpen,
      ...(activeWorkspace ? { workspace: activeWorkspace.slug, workspacePath: activeWorkspace.path } : {}),
      ...(activeFile ? { activeFile } : {}),
      ...(selection ? { selection } : {}),
      pins,
      updatedAt: Date.now(),
    }
    void designApi.reportState(sessionFile, state).catch(() => undefined)
  }, [designApi, sessionFile, isOpen, activeWorkspace, activeFile, selection, pins])

  const createWorkspace = useCallback(
    async (input?: { name?: string; slug?: string; preset?: DesignPreset; blank?: boolean }) => {
      if (!designApi) return null
      try {
        const ws = await designApi.createWorkspace(cwdRef.current, input ?? {})
        await openWorkspace(ws.slug)
        return ws
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        send({ type: 'LOAD_FAILED', error: msg })
        callbacksRef.current.onToast?.(msg)
        return null
      }
    },
    [designApi, openWorkspace, send],
  )

  const renameWorkspace = useCallback(
    async (slug: string, name: string) => {
      if (!designApi) return
      const updated = await designApi.renameWorkspace(cwdRef.current, slug, name)
      if (current().activeWorkspace?.slug === slug) send({ type: 'WORKSPACE_UPDATED', workspace: updated })
      await refreshWorkspaces()
    },
    [current, designApi, refreshWorkspaces, send],
  )

  const deleteWorkspace = useCallback(
    async (slug: string) => {
      if (!designApi) return
      await designApi.deleteWorkspace(cwdRef.current, slug)
      const list = await refreshWorkspaces()
      if (current().activeWorkspace?.slug === slug) {
        if (list.length > 0) await openWorkspace(list[0].slug)
        else send({ type: 'WORKSPACE_REMOVED' })
      }
    },
    [current, designApi, openWorkspace, refreshWorkspaces, send],
  )

  const addFrame = useCallback(
    async (input?: { file?: string; label?: string; preset?: DesignPreset; html?: string }) => {
      if (!designApi) return null
      let ws = current().activeWorkspace
      if (!ws) {
        ws = await createWorkspace({ name: input?.label || 'Untitled Design', preset: input?.preset })
        return ws?.frames[0] ?? null
      }
      const res = await designApi.addFrame(cwdRef.current, ws.slug, input ?? {})
      send({ type: 'WORKSPACE_UPDATED', workspace: res.workspace })
      setActiveFile(res.frame.file)
      await loadFrameContents(res.workspace)
      await refreshWorkspaces()
      return res.frame
    },
    [createWorkspace, current, designApi, loadFrameContents, refreshWorkspaces, send, setActiveFile],
  )

  const updateFrame = useCallback(
    async (file: string, patch: Partial<Pick<DesignFrameLayout, 'x' | 'y' | 'width' | 'height' | 'label' | 'preset'>>) => {
      const ws = current().activeWorkspace
      if (!designApi || !ws) return
      // Optimistic update for drag/resize
      const frames = ws.frames.map((f) => (f.file === file ? { ...f, ...patch } : f))
      send({ type: 'WORKSPACE_UPDATED', workspace: { ...ws, frames } })
      const updated = await designApi.updateFrame(cwdRef.current, ws.slug, file, patch)
      send({ type: 'WORKSPACE_UPDATED', workspace: updated })
    },
    [current, designApi, send],
  )

  const renameFrame = useCallback(
    async (file: string, to: string) => {
      const ws = current().activeWorkspace
      if (!designApi || !ws) return
      const res = await designApi.renameFrame(cwdRef.current, ws.slug, file, to)
      send({ type: 'WORKSPACE_UPDATED', workspace: res.workspace })
      if (current().activeFile === file) setActiveFile(res.file)
      await loadFrameContents(res.workspace)
    },
    [current, designApi, loadFrameContents, send, setActiveFile],
  )

  const duplicateFrame = useCallback(
    async (file: string) => {
      const ws = current().activeWorkspace
      if (!designApi || !ws) return
      const res = await designApi.duplicateFrame(cwdRef.current, ws.slug, file)
      send({ type: 'WORKSPACE_UPDATED', workspace: res.workspace })
      setActiveFile(res.frame.file)
      await loadFrameContents(res.workspace)
    },
    [current, designApi, loadFrameContents, send, setActiveFile],
  )

  const deleteFrame = useCallback(
    async (file: string) => {
      const ws = current().activeWorkspace
      if (!designApi || !ws) return
      const updated = await designApi.deleteFrame(cwdRef.current, ws.slug, file)
      send({ type: 'FRAME_DELETED', workspace: updated, file })
      await loadFrameContents(updated)
    },
    [current, designApi, loadFrameContents, send],
  )

  const applyHtmlEdit = useCallback(
    async (file: string, nextHtml: string, pushHistory = true) => {
      const ws = current().activeWorkspace
      if (!designApi || !ws) return
      const currentBundle = current().bundles[file]
      if (currentBundle && currentBundle.html === nextHtml) return
      const expectedRevision = currentBundle?.revision
      if (pushHistory && currentBundle) {
        send({ type: 'PUSH_HISTORY', file, html: currentBundle.html, direction: 'past' })
      }
      // Optimistically update bundle so the artboard updates immediately
      send({
        type: 'BUNDLE_UPDATED',
        file,
        bundle: { file, html: nextHtml, assets: currentBundle?.assets ?? {}, mtimeMs: Date.now(), revision: expectedRevision ?? '' },
      })
      try {
        const { mtimeMs, revision } = await designApi.writeHtml(cwdRef.current, ws.slug, file, nextHtml, expectedRevision)
        const latest = current().bundles[file]
        if (latest) send({ type: 'BUNDLE_UPDATED', file, bundle: { ...latest, mtimeMs, revision } })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const isConflict = /modified on disk/i.test(msg)
        if (isConflict) {
          // Keep the user's draft in undo history so nothing is lost, and reload disk revision cleanly
          send({ type: 'PUSH_HISTORY', file, html: nextHtml, direction: 'future' })
          callbacksRef.current.onToast?.(`${file} was updated on disk (e.g. by an agent). Reloaded latest version — your edit is saved in Redo.`)
          void designApi
            .readBundle(cwdRef.current, ws.slug, file)
            .then((fresh) => {
              send({ type: 'BUNDLE_UPDATED', file, bundle: fresh })
            })
            .catch(() => undefined)
        } else {
          callbacksRef.current.onToast?.(`Failed to save ${file}: ${msg}`)
        }
      }
    },
    [current, designApi, send],
  )

  const navigateHistory = useCallback(
    async (type: 'UNDO' | 'REDO') => {
      const { activeFile: file, history, bundles } = current()
      if (!file || !bundles[file]) return
      const stack = history[file]
      const html = type === 'UNDO' ? stack?.past.at(-1) : stack?.future[0]
      if (html === undefined) return
      send({ type })
      await applyHtmlEdit(file, html, false)
    },
    [applyHtmlEdit, current, send],
  )
  const undo = useCallback(() => navigateHistory('UNDO'), [navigateHistory])
  const redo = useCallback(() => navigateHistory('REDO'), [navigateHistory])

  const importFiles = useCallback(async () => {
    if (!designApi) return
    try {
      const res = await designApi.importFiles(cwdRef.current, current().activeWorkspace?.slug)
      if (!res) return
      await openWorkspace(res.workspace.slug, res.frames[0]?.file)
      callbacksRef.current.onToast?.(`Imported ${res.frames.length} file${res.frames.length === 1 ? '' : 's'} into "${res.workspace.name}".`)
    } catch (err) {
      callbacksRef.current.onToast?.(err instanceof Error ? err.message : String(err))
    }
  }, [current, designApi, openWorkspace])

  const importDroppedFiles = useCallback(
    async (rawFiles: FileList | File[]) => {
      if (!designApi) return
      const list = Array.from(rawFiles)
      if (!list.length) return
      try {
        const payload = await Promise.all(list.map(async (f) => ({ name: f.name, base64: await readFileAsBase64(f) })))
        const res = await designApi.importBytes(cwdRef.current, current().activeWorkspace?.slug, payload)
        await openWorkspace(res.workspace.slug, res.frames[0]?.file)
        callbacksRef.current.onToast?.(`Imported ${res.frames.length} file${res.frames.length === 1 ? '' : 's'}.`)
      } catch (err) {
        callbacksRef.current.onToast?.(err instanceof Error ? err.message : String(err))
      }
    },
    [current, designApi, openWorkspace],
  )

  const importFolder = useCallback(async () => {
    if (!designApi) return
    try {
      const ws = await designApi.importFolder(cwdRef.current)
      if (!ws) return
      await openWorkspace(ws.slug, 'index.html')
      callbacksRef.current.onToast?.(`Imported folder "${ws.name}" into Design.`)
    } catch (err) {
      callbacksRef.current.onToast?.(err instanceof Error ? err.message : String(err))
    }
  }, [designApi, openWorkspace])

  const exportFrame = useCallback(
    async (file: string, format: DesignExportFormat, scale = 2, saveAs = true) => {
      const ws = current().activeWorkspace
      if (!designApi || !ws) return null
      try {
        const res = await designApi.exportFrame(cwdRef.current, ws.slug, file, format, scale, saveAs)
        if (res) {
          callbacksRef.current.onToast?.(`Exported ${format.toUpperCase()} to ${res.outputPath}`)
        }
        return res
      } catch (err) {
        callbacksRef.current.onToast?.(err instanceof Error ? err.message : String(err))
        return null
      }
    },
    [current, designApi],
  )

  const addPin = useCallback(
    (input: Omit<DesignPin, 'id' | 'at' | 'workspace'>): DesignPin | null => {
      const { activeWorkspace: ws, pins } = current()
      if (!ws || pins.length >= MAX_DESIGN_PINS) return null
      const created = {
        ...input,
        id: `pin-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        workspace: ws.slug,
        at: Date.now(),
      }
      send({ type: 'SET_PINS', pins: [...pins, created] })
      return created
    },
    [current, send],
  )

  const updatePinNote = useCallback(
    (id: string, note: string) => {
      send({ type: 'SET_PINS', pins: current().pins.map((p) => (p.id === id ? { ...p, note } : p)) })
    },
    [current, send],
  )

  const removePin = useCallback((id: string) => clearPins([id]), [clearPins])
  const requestSend = useCallback(() => send({ type: 'TRIGGER_SEND' }), [send])
  const focusComposer = useCallback(() => send({ type: 'TRIGGER_FOCUS' }), [send])

  const activeStack = activeFile ? history[activeFile] : undefined
  const canUndo = Boolean(activeStack?.past.length)
  const canRedo = Boolean(activeStack?.future.length)

  return useMemo(
    () => ({
      workspaces,
      root,
      scope,
      activeWorkspace,
      activeFile,
      bundles,
      imageAssets,
      selection,
      pins,
      loading,
      error,
      canUndo,
      canRedo,
      sendSignal,
      focusSignal,
      setActiveFile,
      setSelection,
      refreshWorkspaces,
      openWorkspace,
      createWorkspace,
      renameWorkspace,
      deleteWorkspace,
      addFrame,
      updateFrame,
      renameFrame,
      duplicateFrame,
      deleteFrame,
      applyHtmlEdit,
      undo,
      redo,
      importFiles,
      importDroppedFiles,
      importFolder,
      exportFrame,
      addPin,
      updatePinNote,
      removePin,
      clearPins,
      requestSend,
      focusComposer,
    }),
    [
      workspaces,
      root,
      scope,
      activeWorkspace,
      activeFile,
      bundles,
      imageAssets,
      selection,
      pins,
      loading,
      error,
      canUndo,
      canRedo,
      sendSignal,
      focusSignal,
      setActiveFile,
      setSelection,
      refreshWorkspaces,
      openWorkspace,
      createWorkspace,
      renameWorkspace,
      deleteWorkspace,
      addFrame,
      updateFrame,
      renameFrame,
      duplicateFrame,
      deleteFrame,
      applyHtmlEdit,
      undo,
      redo,
      importFiles,
      importDroppedFiles,
      importFolder,
      exportFrame,
      addPin,
      updatePinNote,
      removePin,
      clearPins,
      requestSend,
      focusComposer,
    ],
  )
}

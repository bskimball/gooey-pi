import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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

interface HistoryStack {
  past: string[]
  future: string[]
}

const MAX_HISTORY = 50

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.addEventListener('load', () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }, { once: true })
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

  const [workspaces, setWorkspaces] = useState<DesignWorkspaceInfo[]>([])
  const [root, setRoot] = useState('')
  const [scope, setScope] = useState<'project' | 'global'>('global')
  const [activeWorkspace, setActiveWorkspace] = useState<DesignWorkspaceInfo | null>(null)
  const [activeFile, setActiveFile] = useState<string | null>(null)
  const [bundles, setBundles] = useState<Record<string, DesignBundle>>({})
  const [imageAssets, setImageAssets] = useState<Record<string, DesignAssetPayload>>({})
  const [selection, setSelection] = useState<DesignSelection | null>(null)
  const [pins, setPins] = useState<DesignPin[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sendSignal, setSendSignal] = useState(0)
  const [focusSignal, setFocusSignal] = useState(0)
  const [historyTick, setHistoryTick] = useState(0)

  const historyRef = useRef<Record<string, HistoryStack>>({})
  const activeWorkspaceRef = useRef<DesignWorkspaceInfo | null>(null)
  activeWorkspaceRef.current = activeWorkspace
  const bundlesRef = useRef<Record<string, DesignBundle>>({})
  bundlesRef.current = bundles
  const cwdRef = useRef(cwd)
  cwdRef.current = cwd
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
    setSelection(null)
    setPins([])
    if (cwdChanged) {
      setActiveWorkspace(null)
      setActiveFile(null)
      setBundles({})
      setImageAssets({})
      historyRef.current = {}
      setHistoryTick((t) => t + 1)
    }
  }, [cwd, sessionFile])

  const loadFrameContents = useCallback(async (ws: DesignWorkspaceInfo) => {
    if (!designApi) return
    const nextBundles: Record<string, DesignBundle> = {}
    const nextImages: Record<string, DesignAssetPayload> = {}
    await Promise.all(
      ws.frames.map(async (frame) => {
        try {
          if (frame.kind === 'html') {
            nextBundles[frame.file] = await designApi.readBundle(cwdRef.current, ws.slug, frame.file)
          } else {
            nextImages[frame.file] = await designApi.readImageAsset(cwdRef.current, ws.slug, frame.file)
          }
        } catch {
          // Skip temporarily missing/unreadable frame
        }
      }),
    )
    if (activeWorkspaceRef.current?.slug === ws.slug) {
      setBundles(nextBundles)
      setImageAssets(nextImages)
    }
  }, [designApi])

  const refreshWorkspaces = useCallback(async (): Promise<DesignWorkspaceInfo[]> => {
    if (!designApi) return []
    setLoading(true)
    setError(null)
    try {
      const res = await designApi.listWorkspaces(cwdRef.current)
      setRoot(res.root)
      setScope(res.scope)
      setWorkspaces(res.workspaces)
      return res.workspaces
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(msg)
      return []
    } finally {
      setLoading(false)
    }
  }, [designApi])

  const openWorkspace = useCallback(async (slug: string, preferredFile?: string): Promise<DesignWorkspaceInfo | null> => {
    if (!designApi) return null
    setLoading(true)
    setError(null)
    try {
      const ws = await designApi.readWorkspace(cwdRef.current, slug)
      if (!ws) {
        setError(`Workspace "${slug}" not found`)
        return null
      }
      setActiveWorkspace(ws)
      activeWorkspaceRef.current = ws
      const chosen = preferredFile && ws.frames.some((f) => f.file === preferredFile)
        ? preferredFile
        : (ws.frames[0]?.file ?? null)
      setActiveFile(chosen)
      setSelection(null)
      historyRef.current = {}
      setHistoryTick((t) => t + 1)
      await loadFrameContents(ws)
      void designApi.watchWorkspace(cwdRef.current, ws.slug).catch(() => undefined)
      await refreshWorkspaces()
      return ws
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(msg)
      callbacksRef.current.onToast?.(msg)
      return null
    } finally {
      setLoading(false)
    }
  }, [designApi, loadFrameContents, refreshWorkspaces])

  // Load workspace list when Design tab opens or cwd changes while open
  useEffect(() => {
    if (!isOpen || !designApi) return
    void refreshWorkspaces().then((list) => {
      if (!activeWorkspaceRef.current && list.length > 0) {
        void openWorkspace(list[0].slug)
      }
    })
  }, [isOpen, cwd, designApi, refreshWorkspaces, openWorkspace])

  // Unwatch when panel closes or unmounts
  useEffect(() => {
    if (!designApi) return
    if (!isOpen) {
      void designApi.watchWorkspace(cwdRef.current, null).catch(() => undefined)
    }
    return () => {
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
        return event.cwd === cwdRef.current
      }
      return true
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
        setPins((prev) => (event.ids?.length ? prev.filter((p) => !event.ids!.includes(p.id)) : []))
        return
      }
      if (event.type === 'workspace-changed') {
        if (event.cwd && event.cwd !== cwdRef.current) return
        void refreshWorkspaces()
        const cur = activeWorkspaceRef.current
        if (cur && cur.slug === event.workspace) {
          void designApi.readWorkspace(cwdRef.current, cur.slug).then((updated) => {
            if (!updated) {
              setActiveWorkspace(null)
              setActiveFile(null)
              setBundles({})
              setImageAssets({})
              return
            }
            setActiveWorkspace(updated)
            activeWorkspaceRef.current = updated
            void loadFrameContents(updated)
          }).catch(() => undefined)
        }
      }
    })
  }, [designApi, loadFrameContents, openWorkspace, refreshWorkspaces])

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

  const createWorkspace = useCallback(async (input?: { name?: string; slug?: string; preset?: DesignPreset; blank?: boolean }) => {
    if (!designApi) return null
    try {
      const ws = await designApi.createWorkspace(cwdRef.current, input ?? {})
      await openWorkspace(ws.slug)
      return ws
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(msg)
      callbacksRef.current.onToast?.(msg)
      return null
    }
  }, [designApi, openWorkspace])

  const renameWorkspace = useCallback(async (slug: string, name: string) => {
    if (!designApi) return
    const updated = await designApi.renameWorkspace(cwdRef.current, slug, name)
    if (activeWorkspaceRef.current?.slug === slug) setActiveWorkspace(updated)
    await refreshWorkspaces()
  }, [designApi, refreshWorkspaces])

  const deleteWorkspace = useCallback(async (slug: string) => {
    if (!designApi) return
    await designApi.deleteWorkspace(cwdRef.current, slug)
    const list = await refreshWorkspaces()
    if (activeWorkspaceRef.current?.slug === slug) {
      if (list.length > 0) await openWorkspace(list[0].slug)
      else {
        setActiveWorkspace(null)
        setActiveFile(null)
        setBundles({})
        setImageAssets({})
        setSelection(null)
      }
    }
  }, [designApi, openWorkspace, refreshWorkspaces])

  const addFrame = useCallback(async (input?: { file?: string; label?: string; preset?: DesignPreset; html?: string }) => {
    if (!designApi) return null
    let ws = activeWorkspaceRef.current
    if (!ws) {
      ws = await createWorkspace({ name: input?.label || 'Untitled Design', preset: input?.preset })
      return ws?.frames[0] ?? null
    }
    const res = await designApi.addFrame(cwdRef.current, ws.slug, input ?? {})
    setActiveWorkspace(res.workspace)
    activeWorkspaceRef.current = res.workspace
    setActiveFile(res.frame.file)
    await loadFrameContents(res.workspace)
    await refreshWorkspaces()
    return res.frame
  }, [createWorkspace, designApi, loadFrameContents, refreshWorkspaces])

  const updateFrame = useCallback(async (file: string, patch: Partial<Pick<DesignFrameLayout, 'x' | 'y' | 'width' | 'height' | 'label' | 'preset'>>) => {
    const ws = activeWorkspaceRef.current
    if (!designApi || !ws) return
    // Optimistic update for silky drag/resize
    setActiveWorkspace((prev) =>
      prev
        ? {
            ...prev,
            frames: prev.frames.map((f) => (f.file === file ? { ...f, ...patch } : f)),
          }
        : prev,
    )
    const updated = await designApi.updateFrame(cwdRef.current, ws.slug, file, patch)
    setActiveWorkspace(updated)
    activeWorkspaceRef.current = updated
  }, [designApi])

  const renameFrame = useCallback(async (file: string, to: string) => {
    const ws = activeWorkspaceRef.current
    if (!designApi || !ws) return
    const res = await designApi.renameFrame(cwdRef.current, ws.slug, file, to)
    setActiveWorkspace(res.workspace)
    activeWorkspaceRef.current = res.workspace
    if (activeFile === file) setActiveFile(res.file)
    await loadFrameContents(res.workspace)
  }, [activeFile, designApi, loadFrameContents])

  const duplicateFrame = useCallback(async (file: string) => {
    const ws = activeWorkspaceRef.current
    if (!designApi || !ws) return
    const res = await designApi.duplicateFrame(cwdRef.current, ws.slug, file)
    setActiveWorkspace(res.workspace)
    activeWorkspaceRef.current = res.workspace
    setActiveFile(res.frame.file)
    await loadFrameContents(res.workspace)
  }, [designApi, loadFrameContents])

  const deleteFrame = useCallback(async (file: string) => {
    const ws = activeWorkspaceRef.current
    if (!designApi || !ws) return
    const updated = await designApi.deleteFrame(cwdRef.current, ws.slug, file)
    setActiveWorkspace(updated)
    activeWorkspaceRef.current = updated
    if (activeFile === file) setActiveFile(updated.frames[0]?.file ?? null)
    if (selection?.file === file) setSelection(null)
    setPins((prev) => prev.filter((p) => p.file !== file))
    await loadFrameContents(updated)
  }, [activeFile, designApi, loadFrameContents, selection?.file])

  const applyHtmlEdit = useCallback(async (file: string, nextHtml: string, pushHistory = true) => {
    const ws = activeWorkspaceRef.current
    if (!designApi || !ws) return
    const currentBundle = bundlesRef.current[file]
    if (currentBundle && currentBundle.html === nextHtml) return
    const expectedRevision = currentBundle?.revision
    if (pushHistory && currentBundle) {
      const stack = historyRef.current[file] ?? { past: [], future: [] }
      stack.past = [...stack.past.slice(-(MAX_HISTORY - 1)), currentBundle.html]
      stack.future = []
      historyRef.current[file] = stack
      setHistoryTick((t) => t + 1)
    }
    // Optimistically update bundle so the artboard updates immediately
    setBundles((prev) => {
      const cur = prev[file]
      return {
        ...prev,
        [file]: {
          file,
          html: nextHtml,
          assets: cur?.assets ?? {},
          mtimeMs: Date.now(),
          revision: cur?.revision ?? '',
        },
      }
    })
    try {
      const { mtimeMs, revision } = await designApi.writeHtml(cwdRef.current, ws.slug, file, nextHtml, expectedRevision)
      setBundles((prev) => (prev[file] ? { ...prev, [file]: { ...prev[file], mtimeMs, revision } } : prev))
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      const isConflict = /modified on disk/i.test(msg)
      if (isConflict) {
        // Keep the user's draft in undo history so nothing is lost, and reload disk revision cleanly
        const stack = historyRef.current[file] ?? { past: [], future: [] }
        stack.future = [nextHtml, ...stack.future.slice(0, MAX_HISTORY - 1)]
        historyRef.current[file] = stack
        setHistoryTick((t) => t + 1)
        callbacksRef.current.onToast?.(`${file} was updated on disk (e.g. by an agent). Reloaded latest version — your edit is saved in Redo.`)
        void designApi.readBundle(cwdRef.current, ws.slug, file).then((fresh) => {
          setBundles((prev) => ({ ...prev, [file]: fresh }))
        }).catch(() => undefined)
      } else {
        callbacksRef.current.onToast?.(`Failed to save ${file}: ${msg}`)
      }
    }
  }, [designApi])

  const undo = useCallback(async () => {
    if (!activeFile) return
    const stack = historyRef.current[activeFile]
    const current = bundlesRef.current[activeFile]
    if (!stack || !stack.past.length || !current) return
    const previous = stack.past[stack.past.length - 1]
    stack.past = stack.past.slice(0, -1)
    stack.future = [current.html, ...stack.future.slice(0, MAX_HISTORY - 1)]
    setHistoryTick((t) => t + 1)
    await applyHtmlEdit(activeFile, previous, false)
  }, [activeFile, applyHtmlEdit])

  const redo = useCallback(async () => {
    if (!activeFile) return
    const stack = historyRef.current[activeFile]
    const current = bundlesRef.current[activeFile]
    if (!stack || !stack.future.length || !current) return
    const next = stack.future[0]
    stack.future = stack.future.slice(1)
    stack.past = [...stack.past.slice(-(MAX_HISTORY - 1)), current.html]
    setHistoryTick((t) => t + 1)
    await applyHtmlEdit(activeFile, next, false)
  }, [activeFile, applyHtmlEdit])

  const importFiles = useCallback(async () => {
    if (!designApi) return
    try {
      const res = await designApi.importFiles(cwdRef.current, activeWorkspaceRef.current?.slug)
      if (!res) return
      await openWorkspace(res.workspace.slug, res.frames[0]?.file)
      callbacksRef.current.onToast?.(`Imported ${res.frames.length} file${res.frames.length === 1 ? '' : 's'} into "${res.workspace.name}".`)
    } catch (err) {
      callbacksRef.current.onToast?.(err instanceof Error ? err.message : String(err))
    }
  }, [designApi, openWorkspace])

  const importDroppedFiles = useCallback(async (rawFiles: FileList | File[]) => {
    if (!designApi) return
    const list = Array.from(rawFiles)
    if (!list.length) return
    try {
      const payload = await Promise.all(
        list.map(async (f) => ({ name: f.name, base64: await readFileAsBase64(f) })),
      )
      const res = await designApi.importBytes(cwdRef.current, activeWorkspaceRef.current?.slug, payload)
      await openWorkspace(res.workspace.slug, res.frames[0]?.file)
      callbacksRef.current.onToast?.(`Imported ${res.frames.length} file${res.frames.length === 1 ? '' : 's'}.`)
    } catch (err) {
      callbacksRef.current.onToast?.(err instanceof Error ? err.message : String(err))
    }
  }, [designApi, openWorkspace])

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

  const exportFrame = useCallback(async (file: string, format: DesignExportFormat, scale = 2, saveAs = true) => {
    const ws = activeWorkspaceRef.current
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
  }, [designApi])

  const addPin = useCallback((input: Omit<DesignPin, 'id' | 'at' | 'workspace'>): DesignPin | null => {
    const ws = activeWorkspaceRef.current
    if (!ws) return null
    let created: DesignPin | null = null
    setPins((prev) => {
      if (prev.length >= MAX_DESIGN_PINS) return prev
      created = {
        ...input,
        id: `pin-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        workspace: ws.slug,
        at: Date.now(),
      }
      return [...prev, created]
    })
    return created
  }, [])

  const updatePinNote = useCallback((id: string, note: string) => {
    setPins((prev) => prev.map((p) => (p.id === id ? { ...p, note } : p)))
  }, [])

  const removePin = useCallback((id: string) => {
    setPins((prev) => prev.filter((p) => p.id !== id))
  }, [])

  const clearPins = useCallback((ids?: string[]) => {
    setPins((prev) => (ids?.length ? prev.filter((p) => !ids.includes(p.id)) : []))
  }, [])

  const requestSend = useCallback(() => setSendSignal((s) => s + 1), [])
  const focusComposer = useCallback(() => setFocusSignal((s) => s + 1), [])

  const activeStack = activeFile ? historyRef.current[activeFile] : undefined
  const canUndo = Boolean(historyTick >= 0 && activeStack && activeStack.past.length > 0)
  const canRedo = Boolean(historyTick >= 0 && activeStack && activeStack.future.length > 0)

  return useMemo(() => ({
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
  }), [
    workspaces, root, scope, activeWorkspace, activeFile, bundles, imageAssets, selection, pins,
    loading, error, canUndo, canRedo, sendSignal, focusSignal,
    refreshWorkspaces, openWorkspace, createWorkspace, renameWorkspace, deleteWorkspace,
    addFrame, updateFrame, renameFrame, duplicateFrame, deleteFrame, applyHtmlEdit,
    undo, redo, importFiles, importDroppedFiles, importFolder, exportFrame,
    addPin, updatePinNote, removePin, clearPins, requestSend, focusComposer,
  ])
}

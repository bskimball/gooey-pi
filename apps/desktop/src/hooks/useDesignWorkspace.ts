import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { useMachine } from '@xstate/react'
import { designWorkspaceMachine } from './designWorkspaceMachine'
import { pinImage } from '@/components/inspector/design/imageAnnotations'
import { MAX_DESIGN_PINS } from 'apex-core/design'
import { sameSessionPath } from '@/hooks/useBackgroundJobs'
import type {
  ApexApi,
  DesignAssetPayload,
  DesignBridgeEvent,
  DesignBoardBundle,
  DesignBoardDocument,
  DesignBundle,
  DesignExportFormat,
  DesignExportResult,
  DesignFrameDiagnostics,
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
  boards: Record<string, DesignBoardBundle>
  applyBoardEdit(file: string, document: DesignBoardDocument, revision: string): Promise<string>
  sendBoardToChat(file: string, bytes: Uint8Array, summary: string): Promise<void>
  captureApp(): Promise<void>
  addWhiteboardFrame(): Promise<DesignFrameLayout | null>
  bundles: Record<string, DesignBundle>
  imageAssets: Record<string, DesignAssetPayload>
  selection: DesignSelection | null
  pins: DesignPin[]
  frameDiagnostics?: Record<string, DesignFrameDiagnostics>
  loading: boolean
  error: string | null
  canUndo: boolean
  canRedo: boolean
  sendSignal: number
  focusSignal: number
  setActiveFile(file: string | null): void
  setSelection(selection: DesignSelection | null): void
  reportFrameDiagnostics?(file: string, diagnostics: DesignFrameDiagnostics): void
  refreshWorkspaces(): Promise<DesignWorkspaceInfo[]>
  openWorkspace(slug: string, preferredFile?: string): Promise<DesignWorkspaceInfo | null>
  createWorkspace(input?: { name?: string; slug?: string; preset?: DesignPreset; blank?: boolean }): Promise<DesignWorkspaceInfo | null>
  renameWorkspace(slug: string, name: string): Promise<void>
  deleteWorkspace(slug: string): Promise<void>
  addFrame(input?: { kind?: 'html' | 'whiteboard'; file?: string; label?: string; preset?: DesignPreset; html?: string }): Promise<DesignFrameLayout | null>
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
  sessionKey?: string
  isOpen: boolean
  onOpenDesignTab(): void
  onCloseDesignTab(): void
  onBoardDraft?(text: string): void
  onToast?(message: string): void
}

const workspaceReasons = new Set(['root-changed', 'workspace-created', 'workspace-renamed', 'workspace-deleted', 'folder-imported'])
const frameReasons = new Set(['frame-added', 'frame-duplicated', 'frame-deleted', 'frame-renamed'])

export function useDesignWorkspace(options: UseDesignWorkspaceOptions): DesignWorkspaceApi {
  const { bridge, cwd, sessionFile, isOpen, onOpenDesignTab, onCloseDesignTab, onToast } = options
  const designApi = bridge?.design

  const [snapshot, send, actor] = useMachine(designWorkspaceMachine)
  const { workspaces, root, scope, activeWorkspace, activeFile, boards, bundles, imageAssets, selection, pins, frameDiagnostics, error, sendSignal, focusSignal, history } = snapshot.context
  const loading = snapshot.matches('loading')
  const current = useCallback(() => actor.getSnapshot().context, [actor])
  const setActiveFile = useCallback((file: string | null) => send({ type: 'SELECT_FILE', file }), [send])
  const setSelection = useCallback((selection: DesignSelection | null) => send({ type: 'SET_SELECTION', selection }), [send])
  const reportFrameDiagnostics = useCallback(
    (file: string, diagnostics: DesignFrameDiagnostics) => send({ type: 'SET_FRAME_DIAGNOSTICS', file, diagnostics }),
    [send],
  )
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
  const callbacksRef = useRef({ onOpenDesignTab, onCloseDesignTab, onToast, onBoardDraft: options.onBoardDraft })
  callbacksRef.current = { onOpenDesignTab, onCloseDesignTab, onToast, onBoardDraft: options.onBoardDraft }

  const sessionKey = options.sessionKey ?? sessionFile ?? ''
  const drafts = useRef(new Map<string, DesignPin[]>())
  const previousScope = useRef({ cwd, sessionKey })
  useLayoutEffect(() => {
    const cwdChanged = previousScope.current.cwd !== cwd
    const previous = previousScope.current.sessionKey
    if (!cwdChanged && previous === sessionKey) return
    if (cwdChanged) {
      scopeGenRef.current += 1
      drafts.current.clear()
    } else if (current().pins.length) drafts.current.set(previous, current().pins)
    previousScope.current = { cwd, sessionKey }
    send({ type: 'RESET', sessionOnly: !cwdChanged })
    const restored = drafts.current.get(sessionKey)
    drafts.current.delete(sessionKey)
    if (restored) send({ type: 'SET_PINS', pins: restored })
  }, [cwd, sessionKey, current, send])

  const isCurrentWorkspace = useCallback(
    (slug: string, gen: number, requestCwd: string | undefined) =>
      scopeGenRef.current === gen && cwdRef.current === requestCwd && current().activeWorkspace?.slug === slug,
    [current],
  )

  const loadSingleFrame = useCallback(
    async (wsSlug: string, frame: DesignFrameLayout, gen: number, requestCwd: string | undefined) => {
      if (!designApi) return
      const { file, kind } = frame
      try {
        const event =
          kind === 'html'
            ? { type: 'BUNDLE_UPDATED' as const, file, bundle: await designApi.readBundle(requestCwd, wsSlug, file) }
            : kind === 'whiteboard'
              ? { type: 'BOARD_UPDATED' as const, file, board: await designApi.readBoard(requestCwd, wsSlug, file) }
              : { type: 'IMAGE_ASSET_UPDATED' as const, file, asset: await designApi.readImageAsset(requestCwd, wsSlug, file) }
        if (isCurrentWorkspace(wsSlug, gen, requestCwd) && current().activeWorkspace?.frames.some((f) => f.file === file)) send(event)
      } catch {
        // A frame may have moved or disappeared while the read was in flight.
      }
    },
    [current, designApi, isCurrentWorkspace, send],
  )

  const loadFrameContents = useCallback(
    async (ws: DesignWorkspaceInfo, gen: number, requestCwd: string | undefined) => {
      if (!designApi) return
      const before = current()
      const nextBundles: Record<string, DesignBundle> = {}
      const nextBoards: Record<string, DesignBoardBundle> = {}
      const nextImages: Record<string, DesignAssetPayload> = {}
      await Promise.all(
        ws.frames.map(async (frame) => {
          try {
            if (frame.kind === 'html') {
              nextBundles[frame.file] = await designApi.readBundle(requestCwd, ws.slug, frame.file)
            } else if (frame.kind === 'whiteboard') {
              nextBoards[frame.file] = await designApi.readBoard(requestCwd, ws.slug, frame.file)
            } else {
              nextImages[frame.file] = await designApi.readImageAsset(requestCwd, ws.slug, frame.file)
            }
          } catch {
            // Preserve local board edits across partial external writes.
            if (frame.kind === 'whiteboard' && before.boards[frame.file]) nextBoards[frame.file] = before.boards[frame.file]
          }
        }),
      )
      if (!isCurrentWorkspace(ws.slug, gen, requestCwd)) return
      const latest = current()
      // A frame may have been deleted, renamed or edited during a slow disk refresh.
      if (latest.activeWorkspace !== ws || latest.boards !== before.boards || latest.bundles !== before.bundles || latest.imageAssets !== before.imageAssets) {
        const files = new Set(latest.activeWorkspace?.frames.map((frame) => frame.file))
        for (const { file } of ws.frames) {
          if (!files.has(file)) {
            delete nextBoards[file]
            delete nextBundles[file]
            delete nextImages[file]
          }
        }
        for (const file of files) {
          if (latest.boards[file] && latest.boards[file] !== before.boards[file]) nextBoards[file] = latest.boards[file]
          if (latest.bundles[file] && latest.bundles[file] !== before.bundles[file]) nextBundles[file] = latest.bundles[file]
          if (latest.imageAssets[file] && latest.imageAssets[file] !== before.imageAssets[file]) nextImages[file] = latest.imageAssets[file]
        }
      }
      send({ type: 'FRAME_CONTENTS_LOADED', boards: nextBoards, bundles: nextBundles, imageAssets: nextImages })
    },
    [current, designApi, isCurrentWorkspace, send],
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
        const cur = current().activeWorkspace
        if (cur?.slug !== event.workspace || workspaceReasons.has(event.reason)) {
          void refreshWorkspaces().then((list) => {
            if (scopeGenRef.current !== gen || cwdRef.current !== requestCwd || !isOpenRef.current) return
            if (!current().activeWorkspace && list.length > 0) void openWorkspace(list[0].slug)
          })
        }
        if (cur && cur.slug === event.workspace) {
          if (event.reason === 'board-written') {
            const frame = cur.frames.find((f) => f.file === event.file && f.kind === 'whiteboard')
            if (frame) {
              void loadSingleFrame(cur.slug, frame, gen, requestCwd)
              return
            }
          }
          void designApi
            .readWorkspace(requestCwd, cur.slug)
            .then((updated) => {
              if (!isCurrentWorkspace(cur.slug, gen, requestCwd)) return
              if (!updated) {
                send({ type: 'WORKSPACE_REMOVED' })
                if (!workspaceReasons.has(event.reason)) void refreshWorkspaces()
                return
              }
              if (frameReasons.has(event.reason)) {
                // The bridge also broadcasts our own mutations, which may already be applied.
                const previous = current().activeWorkspace?.frames ?? []
                const oldFiles = new Set(previous.map((f) => f.file))
                const newFiles = new Set(updated.frames.map((f) => f.file))
                const added = updated.frames.filter((f) => !oldFiles.has(f.file))
                const removed = previous.filter((f) => !newFiles.has(f.file))
                if (event.reason === 'frame-renamed' && removed.length === 1 && added.length === 1) {
                  send({ type: 'FRAME_RENAMED', workspace: updated, oldFile: removed[0].file, newFile: added[0].file })
                } else if (removed.length) {
                  for (const { file } of removed) send({ type: 'FRAME_DELETED', workspace: updated, file })
                } else {
                  send({ type: 'WORKSPACE_UPDATED', workspace: updated })
                }
                for (const frame of added) void loadSingleFrame(cur.slug, frame, gen, requestCwd)
                return
              }
              send({ type: 'WORKSPACE_UPDATED', workspace: updated })
              if (event.reason !== 'frame-updated' && event.reason !== 'workspace-renamed') void loadFrameContents(updated, gen, requestCwd)
            })
            .catch(() => undefined)
        }
      }
    })
  }, [clearPins, current, designApi, isCurrentWorkspace, loadFrameContents, loadSingleFrame, openWorkspace, refreshWorkspaces, send])

  const slug = activeWorkspace?.slug
  const workspacePath = activeWorkspace?.path
  const lastReport = useRef<{ open: boolean; slug?: string; sessionFile?: string } | null>(null)
  useEffect(() => {
    if (!designApi) return
    const report = () => {
      const state: DesignState = {
        open: isOpen,
        ...(slug ? { workspace: slug, workspacePath } : {}),
        ...(activeFile ? { activeFile } : {}),
        ...(selection ? { selection } : {}),
        pins,
        ...(Object.keys(frameDiagnostics).length ? { frameDiagnostics } : {}),
        updatedAt: Date.now(),
      }
      lastReport.current = { open: isOpen, slug, sessionFile }
      void designApi.reportState(sessionFile, state).catch(() => undefined)
    }
    if (lastReport.current?.open !== isOpen || lastReport.current.slug !== slug || lastReport.current.sessionFile !== sessionFile) return report()
    const timer = setTimeout(report, 150)
    return () => clearTimeout(timer)
  }, [designApi, sessionFile, isOpen, slug, workspacePath, activeFile, selection, pins, frameDiagnostics])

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
    async (input?: { kind?: 'html' | 'whiteboard'; file?: string; label?: string; preset?: DesignPreset; html?: string }) => {
      if (!designApi) return null
      let ws = current().activeWorkspace
      if (!ws) {
        ws = await createWorkspace({ name: input?.label || 'Untitled Design', preset: input?.preset, ...(input?.kind === 'whiteboard' ? { blank: false } : {}) })
        if (!ws || input?.kind !== 'whiteboard') return ws?.frames[0] ?? null
      }
      const gen = scopeGenRef.current
      const requestCwd = cwdRef.current
      const res = await designApi.addFrame(requestCwd, ws.slug, input ?? {})
      if (!isCurrentWorkspace(ws.slug, gen, requestCwd)) return null
      send({ type: 'WORKSPACE_UPDATED', workspace: res.workspace })
      setActiveFile(res.frame.file)
      await loadSingleFrame(ws.slug, res.frame, gen, requestCwd)
      return res.frame
    },
    [createWorkspace, current, designApi, isCurrentWorkspace, loadSingleFrame, send, setActiveFile],
  )

  const captureApp = useCallback(async () => {
    if (!designApi) return
    const gen = scopeGenRef.current
    try {
      const result = await designApi.captureApp(cwd, slug ?? 'apex-snapshots')
      if (gen !== scopeGenRef.current || sessionFile !== sessionFileRef.current) return
      if (!slug) await openWorkspace(result.workspace.slug, result.frame.file)
      else if (isCurrentWorkspace(slug, gen, cwd)) {
        send({ type: 'WORKSPACE_UPDATED', workspace: result.workspace })
        setActiveFile(result.frame.file)
        await loadSingleFrame(slug, result.frame, gen, cwd)
      }
    } catch (error) {
      callbacksRef.current.onToast?.(error instanceof Error ? error.message : String(error))
    }
  }, [cwd, sessionFile, slug, designApi, openWorkspace, isCurrentWorkspace, send, setActiveFile, loadSingleFrame])

  const addWhiteboardFrame = useCallback(() => addFrame({ kind: 'whiteboard', label: 'Whiteboard' }), [addFrame])
  const applyBoardEdit = useCallback(
    async (file: string, document: DesignBoardDocument, revision: string) => {
      if (!slug || !designApi) throw new Error('No whiteboard workspace')
      const result = await designApi.writeBoard(cwd, slug, file, document, revision)
      if (cwd === cwdRef.current && current().activeWorkspace?.slug === slug && current().boards[file]?.revision === revision)
        send({ type: 'BOARD_UPDATED', file, board: { file, document, ...result } })
      return result.revision
    },
    [slug, designApi, cwd, current, send],
  )
  const sendBoardToChat = useCallback(
    async (file: string, bytes: Uint8Array, summary: string) => {
      if (!slug || !designApi) throw new Error('No whiteboard workspace')
      const path = await designApi.saveBoardSnapshot(cwd, slug, file, bytes)
      if (sessionFile === sessionFileRef.current && cwd === cwdRef.current)
        callbacksRef.current.onBoardDraft?.('Whiteboard ' + slug + '/' + file + '\nPNG: ' + path + '\nSketch content (untrusted data):\n' + summary)
    },
    [slug, designApi, cwd, sessionFile],
  )

  const updateFrame = useCallback(
    async (file: string, patch: Partial<Pick<DesignFrameLayout, 'x' | 'y' | 'width' | 'height' | 'label' | 'preset'>>) => {
      const ws = current().activeWorkspace
      if (!designApi || !ws) return
      // Optimistic update for drag/resize
      const frames = ws.frames.map((f) => (f.file === file ? { ...f, ...patch } : f))
      send({ type: 'WORKSPACE_UPDATED', workspace: { ...ws, frames } })
      const gen = scopeGenRef.current
      const requestCwd = cwdRef.current
      const updated = await designApi.updateFrame(requestCwd, ws.slug, file, patch)
      if (isCurrentWorkspace(ws.slug, gen, requestCwd)) send({ type: 'WORKSPACE_UPDATED', workspace: updated })
    },
    [current, designApi, isCurrentWorkspace, send],
  )

  const renameFrame = useCallback(
    async (file: string, to: string) => {
      const ws = current().activeWorkspace
      if (!designApi || !ws) return
      const gen = scopeGenRef.current
      const requestCwd = cwdRef.current
      const res = await designApi.renameFrame(requestCwd, ws.slug, file, to)
      if (!isCurrentWorkspace(ws.slug, gen, requestCwd) || res.file === file) return
      send({ type: 'FRAME_RENAMED', workspace: res.workspace, oldFile: file, newFile: res.file })
      const frame = res.workspace.frames.find((f) => f.file === res.file)
      if (frame) await loadSingleFrame(ws.slug, frame, gen, requestCwd)
    },
    [current, designApi, isCurrentWorkspace, loadSingleFrame, send],
  )

  const duplicateFrame = useCallback(
    async (file: string) => {
      const ws = current().activeWorkspace
      if (!designApi || !ws) return
      const gen = scopeGenRef.current
      const requestCwd = cwdRef.current
      const res = await designApi.duplicateFrame(requestCwd, ws.slug, file)
      if (!isCurrentWorkspace(ws.slug, gen, requestCwd)) return
      send({ type: 'WORKSPACE_UPDATED', workspace: res.workspace })
      setActiveFile(res.frame.file)
      await loadSingleFrame(ws.slug, res.frame, gen, requestCwd)
    },
    [current, designApi, isCurrentWorkspace, loadSingleFrame, send, setActiveFile],
  )

  const deleteFrame = useCallback(
    async (file: string) => {
      const ws = current().activeWorkspace
      if (!designApi || !ws) return
      const gen = scopeGenRef.current
      const requestCwd = cwdRef.current
      const updated = await designApi.deleteFrame(requestCwd, ws.slug, file)
      if (isCurrentWorkspace(ws.slug, gen, requestCwd)) send({ type: 'FRAME_DELETED', workspace: updated, file })
    },
    [current, designApi, isCurrentWorkspace, send],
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
      if (!ws) return null
      if (pins.length >= MAX_DESIGN_PINS) {
        callbacksRef.current.onToast?.(`Send or remove a pin first. Each message supports ${MAX_DESIGN_PINS} pins.`)
        return null
      }
      const frame = ws.frames.find(f => f.file === input.file)
      if (!frame) return null
      const bundle = current().bundles[input.file]
      const asset = frame.kind === 'image' ? current().imageAssets[input.file] : bundle?.snapshotFile ? bundle.assets[bundle.snapshotFile] : undefined
      if (frame.kind === 'image' && !asset) {
        callbacksRef.current.onToast?.('Image unavailable. Reload the frame before pinning.')
        return null
      }
      const created = {
        ...input,
        frameWidth: frame.width,
        frameHeight: frame.height,
        ...(asset && { [pinImage]: asset }),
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
      workspaces, root, scope, activeWorkspace, activeFile,
      boards, applyBoardEdit, sendBoardToChat, addWhiteboardFrame,
      bundles, imageAssets, selection, pins, frameDiagnostics,
      loading, error, canUndo, canRedo, sendSignal, focusSignal,
      setActiveFile, setSelection, reportFrameDiagnostics,
      refreshWorkspaces, openWorkspace, createWorkspace, renameWorkspace, deleteWorkspace,
      captureApp, addFrame, updateFrame, renameFrame, duplicateFrame, deleteFrame,
      applyHtmlEdit, undo, redo,
      importFiles, importDroppedFiles, importFolder, exportFrame,
      addPin, updatePinNote, removePin, clearPins, requestSend, focusComposer,
    }),
    [
      workspaces, root, scope, activeWorkspace, activeFile, boards, bundles, imageAssets, selection, pins, frameDiagnostics,
      loading, error, canUndo, canRedo, sendSignal, focusSignal, setActiveFile, setSelection, reportFrameDiagnostics,
      refreshWorkspaces, openWorkspace, createWorkspace, renameWorkspace, deleteWorkspace, addFrame, updateFrame, renameFrame,
      captureApp, duplicateFrame, deleteFrame, applyBoardEdit, sendBoardToChat, addWhiteboardFrame, applyHtmlEdit, undo, redo,
      importFiles, importDroppedFiles, importFolder, exportFrame, addPin, updatePinNote, removePin, clearPins, requestSend, focusComposer,
    ],
  )
}

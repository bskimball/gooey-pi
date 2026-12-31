import { Button } from '@astryxdesign/core/Button'
import { TextArea } from '@astryxdesign/core/TextArea'
import * as stylex from '@stylexjs/stylex'
import type { DesignWorkspaceApi } from '@/hooks/useDesignWorkspace'
import { lazy, Suspense, useCallback, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent, type Ref } from 'react'
import {
  DESIGN_PRESETS,
  type DesignAssetPayload,
  type DesignBundle,
  type DesignExportFormat,
  type DesignFrameDiagnostics,
  type DesignFrameLayout,
  type DesignPin,
  type DesignPreset,
  type DesignSelection,
  type DesignWorkspaceInfo,
} from 'apex-core/design'
import { ApexButton, IconButton } from '@/components/ui'
import { Copy, DotsThree, Trash } from '../../icons'
import { InspectorWindowContext } from '../../InspectorWindow'
import { trackFrameDrag } from './trackFrameDrag'
import { DesignArtboardFrame, type DesignFrameHandle, type DesignToolMode } from './DesignArtboardFrame'
import { imageTarget, projectPin } from './imageAnnotations'
import { AnimatePresence } from 'motion/react'
import { FloatingPanel } from '../../ContentMotion'
import { designStyles } from './design.stylex'

export const DESIGN_MIN_ZOOM = 0.1
export const DESIGN_MAX_ZOOM = 4
const EMPTY_PINS: DesignPin[] = []
type FrameDraft = Partial<Pick<DesignFrameLayout, 'x' | 'y' | 'width' | 'height'>>
const ZOOM_STEP = 1.25

const styles = stylex.create({
  image: { width: '100%', height: '100%', objectFit: 'contain', display: 'block' },
  crosshair: { cursor: 'crosshair', touchAction: 'none' },
  pinTitle: { fontSize: 11, fontWeight: 600, color: 'var(--text)' },
  pinTag: { fontFamily: 'var(--font-family-code)', color: 'var(--apex)' },
  pinInfo: { fontSize: 10, color: 'var(--text-tertiary)', fontFamily: 'var(--font-family-code)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  pinActions: { display: 'flex', justifyContent: 'flex-end', gap: 6 },
  pinPosition: { left: 12, bottom: 52, maxWidth: 'calc(100% - 24px)' },
  // The native textarea inside the control already supplies padding and vertical resize.
  pinControl: { padding: 0, resize: 'none', '--text-body-size': '12px' },
})

function clampZoom(value: number): number {
  return Math.max(DESIGN_MIN_ZOOM, Math.min(DESIGN_MAX_ZOOM, Math.round(value * 10000) / 10000))
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false
  const el = target as { tagName?: string; isContentEditable?: boolean }
  const tag = el.tagName?.toUpperCase()
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el.isContentEditable)
}

export interface DesignCanvasHandle {
  fitAll(): void
  fitActiveFrame(): void
  setZoom(zoom: number): void
  zoomIn(): void
  zoomOut(): void
  resetZoom(): void
  selectNodeInFrame(file: string, nodeId: string | undefined, scroll?: boolean): void
  liveText(file: string, nodeId: string, text: string): void
  liveStyle(file: string, nodeId: string, styles: Record<string, string | null>): void
}

interface PendingPinDraft {
  file: string
  x: number
  y: number
  selection: DesignSelection
}

const IMAGE_HANDLES: Array<{ dir: 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'; cursor: string; style: Record<string, string | number> }> = [
  { dir: 'nw', cursor: 'nwse-resize', style: { top: -5, left: -5 } },
  { dir: 'n', cursor: 'ns-resize', style: { top: -5, left: '50%', transform: 'translateX(-50%)' } },
  { dir: 'ne', cursor: 'nesw-resize', style: { top: -5, right: -5 } },
  { dir: 'e', cursor: 'ew-resize', style: { top: '50%', right: -5, transform: 'translateY(-50%)' } },
  { dir: 'se', cursor: 'nwse-resize', style: { bottom: -5, right: -5 } },
  { dir: 's', cursor: 'ns-resize', style: { bottom: -5, left: '50%', transform: 'translateX(-50%)' } },
  { dir: 'sw', cursor: 'nesw-resize', style: { bottom: -5, left: -5 } },
  { dir: 'w', cursor: 'ew-resize', style: { top: '50%', left: -5, transform: 'translateY(-50%)' } },
]

const DesignWhiteboardFrame = lazy(() => import('./DesignWhiteboardFrame'))
export interface DesignCanvasProps extends Pick<DesignWorkspaceApi, 'boards' | 'applyBoardEdit' | 'sendBoardToChat'> {
  ref?: Ref<DesignCanvasHandle>
  workspace: DesignWorkspaceInfo
  activeFile: string | null
  bundles: Record<string, DesignBundle>
  imageAssets: Record<string, DesignAssetPayload>
  mode: DesignToolMode
  selection: DesignSelection | null
  pins: DesignPin[]
  zoom: number
  onZoomChange(zoom: number): void
  onSelectFrame(file: string): void
  onUpdateFrame(file: string, patch: Partial<Pick<DesignFrameLayout, 'x' | 'y' | 'width' | 'height' | 'label' | 'preset'>>): void
  onRenameFrame(file: string): void
  onDuplicateFrame(file: string): void
  onDeleteFrame(file: string): void
  onExportFrame(file: string, format: DesignExportFormat, scale?: number): void
  onSelectElement(selection: DesignSelection | null): void
  onCommitText(file: string, nodeId: string, text: string): void
  onCommitResize(file: string, nodeId: string, width: string, height: string): void
  onAddPin(pin: Omit<DesignPin, 'id' | 'at' | 'workspace'>): DesignPin | null
  onClickPin(pin: DesignPin): void
  onRequestSend(): void
  onDropFiles(files: FileList): void
  onExternalScripts(scripts: string[]): void
  onFrameDiagnostics?(file: string, diagnostics: DesignFrameDiagnostics): void
}

export function DesignCanvas({
  ref,
  workspace,
  activeFile,
  boards,
  applyBoardEdit,
  sendBoardToChat,
  bundles,
  imageAssets,
  mode,
  selection,
  pins,
  zoom,
  onZoomChange,
  onSelectFrame,
  onUpdateFrame,
  onRenameFrame,
  onDuplicateFrame,
  onDeleteFrame,
  onExportFrame,
  onSelectElement,
  onCommitText,
  onCommitResize,
  onAddPin,
  onClickPin,
  onRequestSend,
  onDropFiles,
  onExternalScripts,
  onFrameDiagnostics,
}: DesignCanvasProps) {
  const { popup } = useContext(InspectorWindowContext)
  const ownerWindow = popup && !popup.closed ? popup : window
  const [settledPopup, setSettledPopup] = useState<Window | null>(popup)
  useEffect(() => {
    setSettledPopup(popup)
  }, [popup])
  const surfaceReady = settledPopup === popup

  const viewportRef = useRef<HTMLDivElement | null>(null)
  const frameRefs = useRef(new Map<string, DesignFrameHandle>())
  const [pan, setPan] = useState({ x: 32, y: 32 })
  const [spaceDown, setSpaceDown] = useState(false)
  const [draggingOver, setDraggingOver] = useState(false)
  const [pendingPin, setPendingPin] = useState<PendingPinDraft | null>(null)
  const [region, setRegion] = useState<Pick<PendingPinDraft, 'file'> & { rect: NonNullable<DesignSelection['rect']> } | null>(null)
  const [natural, setNatural] = useState<Record<string, { width: number; height: number }>>({})
  const [pinNote, setPinNote] = useState('')
  const [imageMenuFile, setImageMenuFile] = useState<string | null>(null)

  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  const onZoomChangeRef = useRef(onZoomChange)
  onZoomChangeRef.current = onZoomChange

  const [draftFrames, setDraftFrames] = useState(() => new Map<string, FrameDraft>())
  const previewFrame = (file: string, patch?: FrameDraft, commit = false) => {
    setDraftFrames((current) => {
      const next = new Map(current)
      if (!patch || commit) next.delete(file)
      else next.set(file, patch)
      return next
    })
    if (commit && patch) onUpdateFrame(file, patch)
  }

  const pinsByFile = useMemo(() => {
    const map = new Map<string, DesignPin[]>()
    for (const pin of pins) {
      if (pin.workspace !== workspace.slug) continue
      const group = map.get(pin.file)
      if (group) group.push(pin)
      else map.set(pin.file, [pin])
    }
    return map
  }, [pins, workspace.slug])

  const pinIndices = useMemo(() => {
    const map = new Map<string, number>()
    pins.forEach((p, idx) => map.set(p.id, idx))
    return map
  }, [pins])

  const fitFrames = useCallback((frames: DesignFrameLayout[]) => {
    const vp = viewportRef.current
    if (!vp || !frames.length) {
      setPan({ x: 32, y: 32 })
      zoomRef.current = 1
      onZoomChangeRef.current(1)
      return
    }
    const vw = vp.clientWidth || 640
    const vh = vp.clientHeight || 480
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const f of frames) {
      minX = Math.min(minX, f.x)
      minY = Math.min(minY, f.y)
      maxX = Math.max(maxX, f.x + f.width)
      maxY = Math.max(maxY, f.y + 34 + f.height)
    }
    const contentW = Math.max(200, maxX - minX)
    const contentH = Math.max(200, maxY - minY)
    const pad = 48
    const toolbar = frames.some((frame) => frame.kind === 'whiteboard') ? (vw < 840 ? 80 : 22) : 0
    const nextZoom = Math.max(DESIGN_MIN_ZOOM, Math.min(1, Math.min((vw - pad * 2) / contentW, (vh - toolbar - pad * 2) / contentH)))
    const roundedZoom = Math.round(nextZoom * 100) / 100
    const cx = (vw - contentW * roundedZoom) / 2 - minX * roundedZoom
    const cy = (vh + toolbar - contentH * roundedZoom) / 2 - minY * roundedZoom
    zoomRef.current = roundedZoom
    onZoomChangeRef.current(roundedZoom)
    setPan({ x: Math.round(cx), y: Math.round(cy) })
  }, [])
  const fitOnResize = useRef(true)
  const fitAll = useCallback(() => {
    fitOnResize.current = true
    fitFrames(workspace.frames)
  }, [fitFrames, workspace.frames])
  const fitFrame = useCallback(
    (file: string | null) => {
      const frame = workspace.frames.find((f) => f.file === file)
      if (frame) {
        fitOnResize.current = false
        fitFrames([frame])
      }
    },
    [fitFrames, workspace.frames],
  )

  const zoomAroundPoint = useCallback((nextZoomRaw: number, clientX: number, clientY: number) => {
    fitOnResize.current = false
    const currentZoom = zoomRef.current || 1
    const nextZoom = clampZoom(nextZoomRaw)
    if (nextZoom === currentZoom) return
    const rect = viewportRef.current?.getBoundingClientRect()
    const mx = rect ? clientX - rect.left : 0
    const my = rect ? clientY - rect.top : 0
    const ratio = nextZoom / currentZoom
    zoomRef.current = nextZoom
    setPan((prev) => ({
      x: Math.round(mx - (mx - prev.x) * ratio),
      y: Math.round(my - (my - prev.y) * ratio),
    }))
    onZoomChangeRef.current(nextZoom)
  }, [])

  const zoomAroundCenter = useCallback(
    (nextZoomRaw: number) => {
      const rect = viewportRef.current?.getBoundingClientRect()
      const cx = rect ? rect.left + rect.width / 2 : 0
      const cy = rect ? rect.top + rect.height / 2 : 0
      zoomAroundPoint(nextZoomRaw, cx, cy)
    },
    [zoomAroundPoint],
  )

  const zoomByWheel = useCallback(
    (deltaY: number, deltaMode: number, clientX: number, clientY: number) => {
      const unitScale = deltaMode === 1 ? 16 : deltaMode === 2 ? 240 : 1
      const dy = deltaY * unitScale
      if (!dy) return
      const clamped = Math.max(-240, Math.min(240, dy))
      const factor = Math.exp(-clamped * 0.003)
      zoomAroundPoint(zoomRef.current * factor, clientX, clientY)
    },
    [zoomAroundPoint],
  )

  // The dock can still be opening when the first frame mounts. Follow its size
  // until the user chooses a different view, without resetting their pan or zoom.
  const latestFit = useRef(fitAll)
  latestFit.current = fitAll
  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    fitOnResize.current = true
    const fit = () => {
      if (fitOnResize.current) latestFit.current()
    }
    if (typeof ResizeObserver === 'undefined') {
      const id = requestAnimationFrame(fit)
      return () => cancelAnimationFrame(id)
    }
    const observer = new ResizeObserver(() => {
      if (viewport.clientWidth && viewport.clientHeight) fit()
    })
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [workspace.slug, popup])

  // New frames are placed to the right and can be entirely outside the viewport.
  const priorFrames = useRef(workspace.frames)
  const priorFile = useRef(activeFile)
  useEffect(() => {
    const previous = priorFrames.current
    priorFrames.current = workspace.frames
    const switched = activeFile !== priorFile.current
    priorFile.current = activeFile
    if (activeFile && (!previous.some(frame => frame.file === activeFile) || (switched && activeFile.startsWith('apex-snapshot-')))) fitFrame(activeFile)
  }, [activeFile, workspace.frames, fitFrame])

  useImperativeHandle(
    ref,
    () => ({
      fitAll,
      fitActiveFrame: () => fitFrame(activeFile),
      setZoom: zoomAroundCenter,
      zoomIn() {
        zoomAroundCenter(zoomRef.current * ZOOM_STEP)
      },
      zoomOut() {
        zoomAroundCenter(zoomRef.current / ZOOM_STEP)
      },
      resetZoom() {
        zoomAroundCenter(1)
      },
      selectNodeInFrame(file, nodeId, scroll) {
        if (scroll && file !== activeFile) fitFrame(file)
        frameRefs.current.get(file)?.selectNode(nodeId, scroll)
      },
      liveText(file, nodeId, text) {
        frameRefs.current.get(file)?.liveText(nodeId, text)
      },
      liveStyle(file, nodeId, styles) {
        frameRefs.current.get(file)?.liveStyle(nodeId, styles)
      },
    }),
    [fitAll, fitFrame, activeFile, zoomAroundCenter],
  )

  // Native non-passive wheel listener so Ctrl/Cmd+wheel and trackpad pinch can preventDefault cleanly
  useEffect(() => {
    const vp = viewportRef.current
    if (!vp) return
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        zoomByWheel(e.deltaY, e.deltaMode, e.clientX, e.clientY)
      } else {
        if (isEditableTarget(e.target)) return
        e.preventDefault()
        fitOnResize.current = false
        const unitScale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 240 : 1
        setPan((prev) => ({
          x: Math.round(prev.x - e.deltaX * unitScale),
          y: Math.round(prev.y - e.deltaY * unitScale),
        }))
      }
    }
    vp.addEventListener('wheel', onWheel, { passive: false })
    return () => vp.removeEventListener('wheel', onWheel)
  }, [popup, zoomByWheel])

  // Space-to-pan modifier
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !isEditableTarget(e.target) && !viewportRef.current?.closest('[inert]')) {
        setSpaceDown(true)
      }
    }
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceDown(false)
    }
    const blur = () => setSpaceDown(false)
    ownerWindow.addEventListener('keydown', down)
    ownerWindow.addEventListener('keyup', up)
    ownerWindow.addEventListener('blur', blur)
    return () => {
      ownerWindow.removeEventListener('keydown', down)
      ownerWindow.removeEventListener('keyup', up)
      ownerWindow.removeEventListener('blur', blur)
    }
  }, [ownerWindow])

  useEffect(() => {
    if (!imageMenuFile) return
    const close = () => setImageMenuFile(null)
    ownerWindow.addEventListener('pointerdown', close)
    return () => ownerWindow.removeEventListener('pointerdown', close)
  }, [imageMenuFile, ownerWindow])

  const handleCanvasPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.button !== 1) return
    if (!spaceDown && e.button === 0 && (e.target as HTMLElement).closest('[data-design-frame]')) return
    e.preventDefault()
    setPendingPin(null)
    const win = e.currentTarget.ownerDocument.defaultView ?? ownerWindow
    const startX = e.clientX
    const startY = e.clientY
    const origPan = { ...pan }
    const onMove = (ev: PointerEvent) => {
      fitOnResize.current = false
      setPan({ x: Math.round(origPan.x + ev.clientX - startX), y: Math.round(origPan.y + ev.clientY - startY) })
    }
    const onUp = () => {
      win.removeEventListener('pointermove', onMove)
      win.removeEventListener('pointerup', onUp)
    }
    win.addEventListener('pointermove', onMove)
    win.addEventListener('pointerup', onUp)
  }

  const startImageResize = (frame: DesignFrameLayout, dir: 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w', e: ReactPointerEvent<HTMLDivElement>) => {
    const orig = { x: frame.x, y: frame.y, width: frame.width, height: frame.height }
    trackFrameDrag(
      e,
      zoom,
      (dx, dy, commit) => {
        const next = { ...orig }
        if (dir.includes('e')) next.width = Math.max(120, Math.round(orig.width + dx))
        if (dir.includes('s')) next.height = Math.max(120, Math.round(orig.height + dy))
        if (dir.includes('w')) {
          next.width = Math.max(120, Math.round(orig.width - dx))
          next.x = Math.round(orig.x + (orig.width - next.width))
        }
        if (dir.includes('n')) {
          next.height = Math.max(120, Math.round(orig.height - dy))
          next.y = Math.round(orig.y + (orig.height - next.height))
        }
        previewFrame(frame.file, next, commit)
      },
      () => previewFrame(frame.file),
    )
  }

  const startImageMove = (frame: DesignFrameLayout, e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return
    onSelectFrame(frame.file)
    trackFrameDrag(
      e,
      zoom,
      (dx, dy, commit) => {
        previewFrame(frame.file, { x: frame.x + dx, y: frame.y + dy }, commit)
      },
      () => previewFrame(frame.file),
    )
  }

  const submitPin = (sendNow = false) => {
    if (!pendingPin || !pinNote.trim()) return
    const { file, x, y, selection: sel } = pendingPin
    const added = onAddPin({
      file,
      nodeId: sel.nodeId,
      tag: sel.tag,
      selector: sel.selector,
      lines: sel.lines,
      text: sel.text,
      html: sel.html,
      styles: sel.styles,
      note: pinNote.trim(),
      x,
      y,
      rect: sel.rect,
    })
    if (!added) return
    setPendingPin(null)
    setPinNote('')
    if (sendNow) onRequestSend()
  }

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      e.preventDefault()
      setDraggingOver(true)
    }
  }
  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setDraggingOver(false)
    if (e.dataTransfer?.files?.length) onDropFiles(e.dataTransfer.files)
  }

  return (
    <div
      ref={viewportRef}
      data-testid="design-canvas-viewport"
      {...stylex.props(designStyles.canvasViewport)}
      style={{
        cursor: spaceDown ? 'grab' : 'default',
        backgroundPosition: `${pan.x}px ${pan.y}px`,
      }}
      onPointerDown={handleCanvasPointerDown}
      onDragOver={handleDragOver}
      onDragLeave={() => setDraggingOver(false)}
      onDrop={handleDrop}
    >
      <div {...stylex.props(designStyles.canvasStage)} style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}>
        {workspace.frames.map((saved) => {
          const draft = draftFrames.get(saved.file)
          const frame = draft ? { ...saved, ...draft } : saved
          const framePins = pinsByFile.get(frame.file) ?? EMPTY_PINS
          const isActive = activeFile === frame.file
          if (frame.kind !== 'html') {
            const asset = imageAssets[frame.file]
            const annotating = mode === 'annotate' && frame.kind === 'image' && !spaceDown
            const preview = region?.file === frame.file ? region.rect : pendingPin?.file === frame.file ? pendingPin.selection.rect : undefined
            const dataSrc = asset ? `data:${asset.mime};base64,${asset.data}` : undefined
            return (
              <div key={frame.file} {...stylex.props(designStyles.frameShell)} style={{ left: frame.x, top: frame.y, width: frame.width }} data-design-frame={frame.file}>
                <div {...stylex.props(designStyles.frameHeader, isActive && designStyles.frameHeaderActive)} onPointerDown={(e) => startImageMove(frame, e)}>
                  <span {...stylex.props(designStyles.frameTitle)}>{frame.label || frame.file}</span>
                  <span {...stylex.props(designStyles.frameDims)}>
                    {frame.width}×{frame.height}
                  </span>
                  <div {...stylex.props(designStyles.menuAnchor)} onPointerDown={(e) => e.stopPropagation()}>
                    <IconButton
                      size="small"
                      label={`Frame actions for ${frame.file}`}
                      xstyle={[designStyles.toolBtn, designStyles.frameMenu]}
                      onClick={() => setImageMenuFile((cur) => (cur === frame.file ? null : frame.file))}
                    >
                      <DotsThree size={14} />
                    </IconButton>
                    <AnimatePresence initial={false}>
                      {imageMenuFile === frame.file ? (
                        <FloatingPanel {...stylex.props(designStyles.menuPopover, designStyles.menuPopoverRight)} role="menu">
                          <Button
                            variant="ghost"
                            size="sm"
                            role="menuitem"
                            label="Rename…"
                            xstyle={designStyles.menuItem}
                            onClick={() => {
                              setImageMenuFile(null)
                              onRenameFrame(frame.file)
                            }}
                          />
                          <Button
                            variant="ghost"
                            size="sm"
                            role="menuitem"
                            label="Duplicate"
                            xstyle={designStyles.menuItem}
                            onClick={() => {
                              setImageMenuFile(null)
                              onDuplicateFrame(frame.file)
                            }}
                          >
                            <span {...stylex.props(designStyles.menuLabel)}>
                              <Copy size={13} /> Duplicate
                            </span>
                          </Button>
                          <div {...stylex.props(designStyles.menuDivider)} />
                          <Button
                            variant="ghost"
                            size="sm"
                            role="menuitem"
                            label="Delete frame"
                            xstyle={[designStyles.menuItem, designStyles.menuItemDanger]}
                            onClick={() => {
                              setImageMenuFile(null)
                              onDeleteFrame(frame.file)
                            }}
                          >
                            <span {...stylex.props(designStyles.menuLabel)}>
                              <Trash size={13} /> Delete frame
                            </span>
                          </Button>
                        </FloatingPanel>
                      ) : null}
                    </AnimatePresence>
                  </div>
                </div>
                <div
                  {...stylex.props(designStyles.frameSurface, isActive && designStyles.frameSurfaceActive, annotating && styles.crosshair)}
                  style={{ width: frame.width, height: frame.height }}
                  onPointerDown={(e) => {
                    if (frame.kind === 'whiteboard' || spaceDown || e.button !== 0) return
                    e.stopPropagation()
                    onSelectFrame(frame.file)
                    onSelectElement(null)
                    if (!annotating || !asset) return
                    setPendingPin(null)
                    const r = e.currentTarget.getBoundingClientRect()
                    const start = { x: Math.round((e.clientX - r.left) / zoom), y: Math.round((e.clientY - r.top) / zoom) }
                    const file = frame.file
                    trackFrameDrag(e, zoom, (dx, dy, commit) => {
                      const { x, y, rect } = imageTarget(frame, start, dx, dy, zoom)
                      setRegion(!commit && rect ? { file, rect } : null)
                      if (!commit) return
                      setPendingPin({ file, x, y, selection: { file, tag: 'img', classes: [], selector: `img[src="${file}"]`, rect } })
                      setPinNote('')
                    }, () => setRegion(null), true)
                  }}
                >
                  {frame.kind === 'whiteboard' && boards[frame.file] && (
                    <Suspense fallback={null}>
                      <DesignWhiteboardFrame
                        key={workspace.path}
                        board={boards[frame.file]}
                        active={isActive}
                        viewport={viewportRef}
                        panning={spaceDown}
                        activate={() => onSelectFrame(frame.file)}
                        save={applyBoardEdit}
                        share={sendBoardToChat}
                      />
                    </Suspense>
                  )}
                  {surfaceReady && dataSrc ? <img src={dataSrc} alt={frame.label || frame.file} draggable={false}
                    onLoad={({ currentTarget: img }) => {
                      const size = { width: img.naturalWidth, height: img.naturalHeight }
                      setNatural(prev => ({ ...prev, [frame.file]: size }))
                    }} {...stylex.props(styles.image)} /> : null}
                  {preview && <div {...stylex.props(designStyles.hoverBox)} style={{ left: preview.x, top: preview.y, width: preview.width, height: preview.height }} />}
                  {framePins.map(pin => {
                    const { rect } = projectPin(pin, frame, natural[frame.file])
                    return rect && <div key={pin.id} {...stylex.props(designStyles.hoverBox)} style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }} />
                  })}
                  {isActive && frame.kind === 'image'
                    ? IMAGE_HANDLES.map((h) => (
                        <div
                          key={h.dir}
                          data-frame-resize={h.dir}
                          {...stylex.props(designStyles.resizeHandle)}
                          style={{ ...h.style, cursor: h.cursor }}
                          onPointerDown={(e) => startImageResize(frame, h.dir, e)}
                        />
                      ))
                    : null}
                  {/* Native markers keep their exact canvas hit area and translate transform at every zoom. */}
                  {framePins.map((pin) => {
                    const { x, y } = projectPin(pin, frame, natural[frame.file])
                    const num = (pinIndices.get(pin.id) ?? 0) + 1
                    return (
                      <button
                        key={pin.id}
                        type="button"
                        title={`Pin #${num}: ${pin.note}`}
                        {...stylex.props(designStyles.pinMarker)}
                        style={{ left: x, top: y }}
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation()
                          onClickPin(pin)
                        }}
                      >
                        {num}
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          }

          return (
            <DesignArtboardFrame
              key={frame.file}
              ref={(handle) => {
                if (handle) frameRefs.current.set(frame.file, handle)
                else frameRefs.current.delete(frame.file)
              }}
              frame={frame}
              bundle={bundles[frame.file]}
              zoom={zoom}
              mode={mode}
              isActive={isActive}
              selection={selection}
              pins={framePins}
              pinIndices={pinIndices}
              onActivate={() => onSelectFrame(frame.file)}
              onMoveFrame={(x, y, commit) => previewFrame(frame.file, { x, y }, commit)}
              onResizeFrame={(width, height, commit) => previewFrame(frame.file, { width, height }, commit)}
              onCancelDrag={() => previewFrame(frame.file)}
              onSelectElement={onSelectElement}
              onPinAt={(x, y, sel) => {
                onSelectFrame(frame.file)
                onSelectElement(sel)
                setPendingPin({ file: frame.file, x, y, selection: sel })
                setPinNote('')
              }}
              onClickPin={onClickPin}
              onCommitText={(nodeId, text) => onCommitText(frame.file, nodeId, text)}
              onCommitResize={(nodeId, width, height) => onCommitResize(frame.file, nodeId, width, height)}
              onWheelZoom={zoomByWheel}
              onExternalScripts={onExternalScripts}
              onDiagnostics={(diag) => onFrameDiagnostics?.(frame.file, diag)}
              onRenameFrame={() => onRenameFrame(frame.file)}
              onDuplicateFrame={() => onDuplicateFrame(frame.file)}
              onApplyPreset={(preset: DesignPreset) => {
                const info = DESIGN_PRESETS.find((p) => p.id === preset)
                if (info?.width && info?.height) {
                  onUpdateFrame(frame.file, { width: info.width, height: info.height, preset })
                }
              }}
              onExportFrame={(format, scale) => onExportFrame(frame.file, format, scale)}
              onDeleteFrame={() => onDeleteFrame(frame.file)}
            />
          )
        })}
      </div>

      {/* Inline Pin creation popover */}
      {pendingPin ? (
        <div {...stylex.props(designStyles.pinPopover, styles.pinPosition)} onPointerDown={(e) => e.stopPropagation()}>
          <div {...stylex.props(styles.pinTitle)}>
            Pin note on <code {...stylex.props(styles.pinTag)}>{pendingPin.selection.tag}</code>
          </div>
          <div {...stylex.props(styles.pinInfo)}>
            {pendingPin.file} · ({pendingPin.x}, {pendingPin.y})
            {pendingPin.selection.lines ? ` · L${pendingPin.selection.lines.start}` : ''} · {pendingPin.selection.selector}
          </div>
          <TextArea
            label="Pin note"
            isLabelHidden
            hasAutoFocus
            size="sm"
            rows={2}
            value={pinNote}
            placeholder="Describe the change you want for this element…"
            controlXstyle={[designStyles.pinTextarea, styles.pinControl]}
            onChange={setPinNote}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                setPendingPin(null)
              } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                submitPin(true)
              }
            }}
          />
          <div {...stylex.props(styles.pinActions)}>
            <ApexButton compact variant="quiet" xstyle={designStyles.toolBtn} onClick={() => setPendingPin(null)}>
              Cancel
            </ApexButton>
            <ApexButton compact variant="quiet" xstyle={[designStyles.toolBtn, designStyles.toolBtnOutline]} disabled={!pinNote.trim()} onClick={() => submitPin(false)}>
              Pin
            </ApexButton>
            <ApexButton compact variant="quiet" xstyle={[designStyles.toolBtn, designStyles.toolBtnActive]} disabled={!pinNote.trim()} onClick={() => submitPin(true)}>
              Pin &amp; Send
            </ApexButton>
          </div>
        </div>
      ) : null}

      {draggingOver ? <div {...stylex.props(designStyles.dropOverlay)}>Drop HTML or image files to add frames to this workspace</div> : null}
    </div>
  )
}

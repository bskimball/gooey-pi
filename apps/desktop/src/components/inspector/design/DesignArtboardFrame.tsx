import { Button } from '@astryxdesign/core/Button'
import * as stylex from '@stylexjs/stylex'
import { useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type Ref } from 'react'
import {
  DESIGN_PRESETS,
  DESIGN_FRAME_URL,
  instrumentHtml,
  type DesignBundle,
  type DesignExportFormat,
  type DesignFrameLayout,
  type DesignPin,
  type DesignPreset,
  type DesignRect,
  type DesignSelection,
} from 'apex-core/design'
import { IconButton } from '@/components/ui'
import { Copy, DotsThree, Trash } from '../../icons'
import { InspectorWindowContext } from '../../InspectorWindow'
import { designStyles } from './design.stylex'

export type DesignToolMode = 'select' | 'annotate' | 'preview'

export interface DesignFrameHandle {
  selectNode(nodeId: string | undefined, scroll?: boolean): void
  liveText(nodeId: string, text: string): void
  liveStyle(nodeId: string, styles: Record<string, string | null>): void
}

interface HoverTarget {
  nodeId: string
  rect: DesignRect
  label: string
  dynamic?: boolean
}

type HandleDir = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'

const HANDLES: Array<{ dir: HandleDir; cursor: string; style: Record<string, string | number> }> = [
  { dir: 'nw', cursor: 'nwse-resize', style: { top: -5, left: -5 } },
  { dir: 'n', cursor: 'ns-resize', style: { top: -5, left: '50%', transform: 'translateX(-50%)' } },
  { dir: 'ne', cursor: 'nesw-resize', style: { top: -5, right: -5 } },
  { dir: 'e', cursor: 'ew-resize', style: { top: '50%', right: -5, transform: 'translateY(-50%)' } },
  { dir: 'se', cursor: 'nwse-resize', style: { bottom: -5, right: -5 } },
  { dir: 's', cursor: 'ns-resize', style: { bottom: -5, left: '50%', transform: 'translateX(-50%)' } },
  { dir: 'sw', cursor: 'nesw-resize', style: { bottom: -5, left: -5 } },
  { dir: 'w', cursor: 'ew-resize', style: { top: '50%', left: -5, transform: 'translateY(-50%)' } },
]

export interface DesignArtboardFrameProps {
  ref?: Ref<DesignFrameHandle>
  frame: DesignFrameLayout
  bundle?: DesignBundle
  zoom: number
  mode: DesignToolMode
  isActive: boolean
  selection: DesignSelection | null
  pins: DesignPin[]
  pinIndices: Map<string, number>
  onActivate(): void
  onMoveFrame(x: number, y: number, commit: boolean): void
  onSelectElement(selection: DesignSelection | null): void
  onPinAt(x: number, y: number, selection: DesignSelection): void
  onClickPin(pin: DesignPin): void
  onCommitText(nodeId: string, text: string): void
  onCommitResize(nodeId: string, width: string, height: string): void
  onWheelZoom?(deltaY: number, deltaMode: number, clientX: number, clientY: number): void
  onExternalScripts?(scripts: string[]): void
  onRenameFrame(): void
  onDuplicateFrame(): void
  onApplyPreset(preset: DesignPreset): void
  onExportFrame(format: DesignExportFormat, scale?: number): void
  onDeleteFrame(): void
}

export function DesignArtboardFrame({
  ref,
  frame,
  bundle,
  zoom,
  mode,
  isActive,
  selection,
  pins,
  pinIndices,
  onActivate,
  onMoveFrame,
  onSelectElement,
  onPinAt,
  onClickPin,
  onCommitText,
  onCommitResize,
  onWheelZoom,
  onExternalScripts,
  onRenameFrame,
  onDuplicateFrame,
  onApplyPreset,
  onExportFrame,
  onDeleteFrame,
}: DesignArtboardFrameProps) {
  const { popup } = useContext(InspectorWindowContext)
  const ownerWindow = popup && !popup.closed ? popup : window
  const [settledPopup, setSettledPopup] = useState<Window | null>(popup)
  useEffect(() => {
    setSettledPopup(popup)
  }, [popup])
  const frameReady = settledPopup === popup

  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const portRef = useRef<MessagePort | null>(null)
  const bootstrappedRef = useRef(false)
  const pendingInlineEditRef = useRef<{ file: string; revision: string } | null>(null)
  const [portReady, setPortReady] = useState(false)
  const [hovered, setHovered] = useState<HoverTarget | null>(null)
  const [selectedRect, setSelectedRect] = useState<{ nodeId: string; rect: DesignRect; label: string; dynamic?: boolean } | null>(null)
  const [pinRects, setPinRects] = useState<Record<string, DesignRect>>({})
  const [menuOpen, setMenuOpen] = useState(false)

  const instrumented = useMemo(() => (bundle ? instrumentHtml(bundle.html, { baseFile: frame.file, stripScripts: false }) : null), [bundle, frame.file])

  const callbacksRef = useRef({
    onSelectElement,
    onPinAt,
    onCommitText,
    onCommitResize,
    onWheelZoom,
    onExternalScripts,
    instrumented,
    mode,
    zoom,
    revision: bundle?.revision ?? '',
  })
  callbacksRef.current = {
    onSelectElement,
    onPinAt,
    onCommitText,
    onCommitResize,
    onWheelZoom,
    onExternalScripts,
    instrumented,
    mode,
    zoom,
    revision: bundle?.revision ?? '',
  }

  const enrichSelection = useCallback(
    (raw: DesignSelection): DesignSelection => {
      const parsed = callbacksRef.current.instrumented?.parsed
      const node = raw.nodeId && parsed ? parsed.byId[raw.nodeId] : undefined
      return {
        ...raw,
        file: frame.file,
        ...(node ? { lines: { start: node.lineStart, end: node.lineEnd } } : {}),
      }
    },
    [frame.file],
  )

  const bootstrapIframe = useCallback(() => {
    const iframe = iframeRef.current
    if (!iframe?.contentWindow) return
    // Bootstrap is strictly single-use per iframe instance so design scripts cannot re-bootstrap.
    if (bootstrappedRef.current) return
    bootstrappedRef.current = true
    portRef.current?.close()
    const channel = new MessageChannel()
    portRef.current = channel.port1
    channel.port1.addEventListener('message', (pe: MessageEvent<Record<string, unknown>>) => {
      const msg = pe.data
      if (!msg || typeof msg !== 'object') return
      if (msg.type === 'port-ready') {
        setPortReady(true)
        return
      }
      if (msg.type === 'wheel-zoom') {
        const currentIframe = iframeRef.current
        if (!currentIframe) return
        const rect = currentIframe.getBoundingClientRect()
        const curZoom = callbacksRef.current.zoom || 1
        const hostClientX = rect.left + Number(msg.clientX ?? 0) * curZoom
        const hostClientY = rect.top + Number(msg.clientY ?? 0) * curZoom
        callbacksRef.current.onWheelZoom?.(Number(msg.deltaY ?? 0), Number(msg.deltaMode ?? 0), hostClientX, hostClientY)
        return
      }
      if (msg.type === 'rendered') {
        const ext = Array.isArray(msg.externalScripts) ? (msg.externalScripts as string[]) : []
        callbacksRef.current.onExternalScripts?.(ext)
        if (msg.selected && typeof msg.selected === 'object') {
          setSelectedRect(msg.selected as { nodeId: string; rect: DesignRect; label: string; dynamic?: boolean })
        }
        if (msg.pinRects && typeof msg.pinRects === 'object') {
          setPinRects(msg.pinRects as Record<string, DesignRect>)
        }
        return
      }
      if (msg.type === 'hovered') {
        setHovered((msg.target as HoverTarget | null) ?? null)
        return
      }
      if (msg.type === 'selected') {
        const sel = msg.selection as DesignSelection | null
        if (!sel) {
          setSelectedRect(null)
          if (!msg.silent) callbacksRef.current.onSelectElement(null)
          return
        }
        const enriched = enrichSelection(sel)
        if (enriched.rect && enriched.nodeId) {
          setSelectedRect({
            nodeId: enriched.nodeId,
            rect: enriched.rect,
            label: (sel as DesignSelection & { label?: string }).label || enriched.tag,
            dynamic: enriched.dynamic,
          })
        }
        if (!msg.silent) callbacksRef.current.onSelectElement(enriched)
        return
      }
      if (msg.type === 'pin-at') {
        if (callbacksRef.current.mode !== 'annotate') return
        const sel = msg.selection as DesignSelection | null
        if (!sel) return
        const enriched = enrichSelection(sel)
        callbacksRef.current.onPinAt(Number(msg.x ?? 0), Number(msg.y ?? 0), enriched)
        return
      }
      if (msg.type === 'text-commit' && typeof msg.nodeId === 'string' && typeof msg.text === 'string') {
        // Host owns commit authority: accept only when an explicit host inline-edit gesture is active
        // in select mode for this exact file + revision and targeting a static leaf element.
        const pending = pendingInlineEditRef.current
        pendingInlineEditRef.current = null
        if (!pending || callbacksRef.current.mode !== 'select' || pending.file !== frame.file || pending.revision !== callbacksRef.current.revision || msg.file !== frame.file) return
        const node = callbacksRef.current.instrumented?.parsed.byId[msg.nodeId]
        if (!node || node.children.length > 0 || node.selfClosing) return
        callbacksRef.current.onCommitText(msg.nodeId, msg.text)
        return
      }
      if (msg.type === 'rects') {
        if (msg.selected && typeof msg.selected === 'object') {
          setSelectedRect(msg.selected as { nodeId: string; rect: DesignRect; label: string; dynamic?: boolean })
        }
        if (msg.pinRects && typeof msg.pinRects === 'object') {
          setPinRects(msg.pinRects as Record<string, DesignRect>)
        }
      }
    })
    channel.port1.start()
    iframe.contentWindow.postMessage({ type: 'apex-design-init' }, '*', [channel.port2])
  }, [enrichSelection, frame.file])

  // Single-use private MessageChannel handshake with the sandboxed iframe.
  // Attached in useLayoutEffect on ownerWindow so detached popups catch apex-design-booted immediately.
  useLayoutEffect(() => {
    bootstrappedRef.current = false
    if (!frameReady) return
    const onWindowMessage = (event: MessageEvent) => {
      const iframe = iframeRef.current
      if (!iframe || event.source !== iframe.contentWindow) return
      const data = event.data as { type?: string } | null
      if (!data || data.type !== 'apex-design-booted') return
      bootstrapIframe()
    }

    ownerWindow.addEventListener('message', onWindowMessage)
    return () => {
      ownerWindow.removeEventListener('message', onWindowMessage)
      portRef.current?.close()
      portRef.current = null
      bootstrappedRef.current = false
      pendingInlineEditRef.current = null
      setPortReady(false)
    }
  }, [bootstrapIframe, frameReady, ownerWindow])

  // Render document into iframe whenever bundle changes or port boots
  const pinNodeIds = useMemo(() => pins.map((p) => p.nodeId).filter((id): id is string => Boolean(id)), [pins])
  const activeSelectedId = selection?.file === frame.file ? selection.nodeId : undefined

  useEffect(() => {
    if (!portReady || !portRef.current || !instrumented || !bundle) return
    portRef.current.postMessage({
      type: 'render',
      file: frame.file,
      html: instrumented.html,
      assets: bundle.assets,
      selectedId: activeSelectedId,
      mode,
      pinNodeIds,
    })
  }, [portReady, instrumented, bundle, frame.file, mode, activeSelectedId, pinNodeIds])

  useEffect(() => {
    if (!portReady || !portRef.current) return
    portRef.current.postMessage({ type: 'mode', mode })
    if (mode !== 'select') pendingInlineEditRef.current = null
    if (mode === 'preview') setHovered(null)
  }, [portReady, mode])

  useEffect(() => {
    if (!activeSelectedId) setSelectedRect(null)
  }, [activeSelectedId])

  useImperativeHandle(
    ref,
    () => ({
      selectNode(nodeId, scroll) {
        portRef.current?.postMessage({ type: 'select', nodeId, scroll: Boolean(scroll) })
      },
      liveText(nodeId, text) {
        portRef.current?.postMessage({ type: 'live-text', nodeId, text })
      },
      liveStyle(nodeId, styles) {
        portRef.current?.postMessage({ type: 'live-style', nodeId, styles })
      },
    }),
    [],
  )

  // Dismiss frame menu on outside click
  useEffect(() => {
    if (!menuOpen) return
    const close = () => setMenuOpen(false)
    ownerWindow.addEventListener('pointerdown', close)
    return () => ownerWindow.removeEventListener('pointerdown', close)
  }, [menuOpen, ownerWindow])

  // Drag frame header to reposition on canvas
  const handleHeaderPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return
    e.stopPropagation()
    onActivate()
    const win = e.currentTarget.ownerDocument.defaultView ?? ownerWindow
    const startX = e.clientX
    const startY = e.clientY
    const origX = frame.x
    const origY = frame.y
    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / zoom
      const dy = (ev.clientY - startY) / zoom
      onMoveFrame(Math.round(origX + dx), Math.round(origY + dy), false)
    }
    const onUp = (ev: PointerEvent) => {
      win.removeEventListener('pointermove', onMove)
      win.removeEventListener('pointerup', onUp)
      const dx = (ev.clientX - startX) / zoom
      const dy = (ev.clientY - startY) / zoom
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
        onMoveFrame(Math.round(origX + dx), Math.round(origY + dy), true)
      }
    }
    win.addEventListener('pointermove', onMove)
    win.addEventListener('pointerup', onUp)
  }

  // Interactive overlay pointer mapping into iframe coordinates
  const frameCoords = (e: { currentTarget: HTMLDivElement; clientX: number; clientY: number }) => {
    const rect = e.currentTarget.getBoundingClientRect()
    return {
      x: (e.clientX - rect.left) / zoom,
      y: (e.clientY - rect.top) / zoom,
    }
  }

  const startElementResize = (dir: HandleDir, e: ReactPointerEvent<HTMLDivElement>) => {
    if (!selectedRect || selectedRect.dynamic) return
    e.stopPropagation()
    e.preventDefault()
    const win = e.currentTarget.ownerDocument.defaultView ?? ownerWindow
    const startX = e.clientX
    const startY = e.clientY
    const origW = selectedRect.rect.width
    const origH = selectedRect.rect.height
    const nodeId = selectedRect.nodeId
    let nextW = origW
    let nextH = origH

    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / zoom
      const dy = (ev.clientY - startY) / zoom
      if (dir.includes('e')) nextW = Math.max(16, Math.round(origW + dx))
      if (dir.includes('w')) nextW = Math.max(16, Math.round(origW - dx))
      if (dir.includes('s')) nextH = Math.max(16, Math.round(origH + dy))
      if (dir.includes('n')) nextH = Math.max(16, Math.round(origH - dy))
      portRef.current?.postMessage({
        type: 'resize-preview',
        nodeId,
        ...(dir.includes('e') || dir.includes('w') ? { width: `${nextW}px` } : {}),
        ...(dir.includes('s') || dir.includes('n') ? { height: `${nextH}px` } : {}),
      })
    }
    const onUp = () => {
      win.removeEventListener('pointermove', onMove)
      win.removeEventListener('pointerup', onUp)
      // Host owns the resize commit directly without relying on an iframe reply.
      if (nextW !== origW || nextH !== origH) {
        callbacksRef.current.onCommitResize(nodeId, `${Math.round(nextW)}px`, `${Math.round(nextH)}px`)
      }
    }
    win.addEventListener('pointermove', onMove)
    win.addEventListener('pointerup', onUp)
  }

  const useProtocol = typeof window !== 'undefined' && typeof window.apex !== 'undefined'

  return (
    <div {...stylex.props(designStyles.frameShell)} style={{ left: frame.x, top: frame.y, width: frame.width }} data-design-frame={frame.file}>
      <div {...stylex.props(designStyles.frameHeader, isActive && designStyles.frameHeaderActive)} onPointerDown={handleHeaderPointerDown}>
        <span {...stylex.props(designStyles.frameTitle)} title={frame.file}>
          {frame.label || frame.file}
        </span>
        <span {...stylex.props(designStyles.frameDims)}>
          {frame.width}×{frame.height}
        </span>
        <div {...stylex.props(designStyles.menuAnchor)} onPointerDown={(e) => e.stopPropagation()}>
          <IconButton size="small" label={`Frame actions for ${frame.file}`} xstyle={designStyles.toolBtn} style={{ height: 22, width: 24, padding: 0 }} onClick={() => setMenuOpen((o) => !o)}>
            <DotsThree size={14} />
          </IconButton>
          {menuOpen ? (
            <div {...stylex.props(designStyles.menuPopover, designStyles.menuPopoverRight)} role="menu">
              <Button
                variant="ghost"
                size="sm"
                role="menuitem"
                label="Rename…"
                xstyle={designStyles.menuItem}
                onClick={() => {
                  setMenuOpen(false)
                  onRenameFrame()
                }}
              />
              <Button
                variant="ghost"
                size="sm"
                role="menuitem"
                label="Duplicate"
                xstyle={designStyles.menuItem}
                onClick={() => {
                  setMenuOpen(false)
                  onDuplicateFrame()
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Copy size={13} /> Duplicate
                </span>
              </Button>
              <div {...stylex.props(designStyles.menuDivider)} />
              <div style={{ padding: '2px 8px', fontSize: 10, color: 'var(--text-tertiary)', textTransform: 'uppercase' }}>Resize preset</div>
              {DESIGN_PRESETS.filter((p) => p.width && p.height).map((p) => (
                <Button
                  key={p.id}
                  variant="ghost"
                  size="sm"
                  role="menuitem"
                  label={p.label}
                  endContent={
                    <span {...stylex.props(designStyles.menuMeta)}>
                      {p.width}×{p.height}
                    </span>
                  }
                  xstyle={[designStyles.menuItem, frame.preset === p.id && designStyles.menuItemActive]}
                  onClick={() => {
                    setMenuOpen(false)
                    onApplyPreset(p.id)
                  }}
                />
              ))}
              <div {...stylex.props(designStyles.menuDivider)} />
              <Button
                variant="ghost"
                size="sm"
                role="menuitem"
                label="Export Standalone HTML…"
                xstyle={designStyles.menuItem}
                onClick={() => {
                  setMenuOpen(false)
                  onExportFrame('html')
                }}
              />
              <Button
                variant="ghost"
                size="sm"
                role="menuitem"
                label="Export PNG (2×)…"
                xstyle={designStyles.menuItem}
                onClick={() => {
                  setMenuOpen(false)
                  onExportFrame('png', 2)
                }}
              />
              <Button
                variant="ghost"
                size="sm"
                role="menuitem"
                label="Export PDF…"
                xstyle={designStyles.menuItem}
                onClick={() => {
                  setMenuOpen(false)
                  onExportFrame('pdf')
                }}
              />
              <div {...stylex.props(designStyles.menuDivider)} />
              <Button
                variant="ghost"
                size="sm"
                role="menuitem"
                label="Delete frame"
                xstyle={[designStyles.menuItem, designStyles.menuItemDanger]}
                onClick={() => {
                  setMenuOpen(false)
                  onDeleteFrame()
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Trash size={13} /> Delete frame
                </span>
              </Button>
            </div>
          ) : null}
        </div>
      </div>

      <div {...stylex.props(designStyles.frameSurface, isActive && designStyles.frameSurfaceActive)} style={{ width: frame.width, height: frame.height }}>
        {frameReady ? (
          <iframe
            ref={iframeRef}
            title={frame.label || frame.file}
            sandbox="allow-scripts"
            src={useProtocol ? DESIGN_FRAME_URL : undefined}
            srcDoc={useProtocol ? undefined : (bundle?.html ?? '')}
            onLoad={useProtocol ? bootstrapIframe : undefined}
            {...stylex.props(designStyles.frameIframe)}
            style={{ width: frame.width, height: frame.height }}
          />
        ) : null}

        {/* Transparent interaction layer in Select/Annotate mode */}
        <div
          {...stylex.props(designStyles.frameOverlay, mode === 'preview' && designStyles.frameOverlayPassThrough)}
          style={{ cursor: mode === 'annotate' ? 'crosshair' : 'default' }}
          onPointerMove={(e) => {
            if (mode === 'preview') return
            const pt = frameCoords(e)
            portRef.current?.postMessage({ type: 'hover', x: pt.x, y: pt.y })
          }}
          onPointerLeave={() => {
            setHovered(null)
            portRef.current?.postMessage({ type: 'hover-clear' })
          }}
          onPointerDown={(e) => {
            if (mode === 'preview' || e.button !== 0) return
            e.stopPropagation()
            onActivate()
            const pt = frameCoords(e)
            portRef.current?.postMessage({ type: 'pick', x: pt.x, y: pt.y, annotate: mode === 'annotate' })
          }}
          onDoubleClick={(e) => {
            if (mode !== 'select') return
            e.stopPropagation()
            pendingInlineEditRef.current = { file: frame.file, revision: bundle?.revision ?? '' }
            const pt = frameCoords(e)
            portRef.current?.postMessage({ type: 'dblclick', x: pt.x, y: pt.y })
          }}
        />

        {/* Hover outline */}
        {mode !== 'preview' && hovered ? (
          <div
            {...stylex.props(designStyles.hoverBox)}
            style={{
              left: hovered.rect.x,
              top: hovered.rect.y,
              width: hovered.rect.width,
              height: hovered.rect.height,
            }}
          >
            <span {...stylex.props(designStyles.boxTag)}>{hovered.label}</span>
          </div>
        ) : null}

        {/* Selection outline + 8 resize handles */}
        {mode !== 'preview' && selectedRect && activeSelectedId === selectedRect.nodeId ? (
          <div
            {...stylex.props(designStyles.selectBox)}
            style={{
              left: selectedRect.rect.x,
              top: selectedRect.rect.y,
              width: selectedRect.rect.width,
              height: selectedRect.rect.height,
            }}
          >
            <span {...stylex.props(designStyles.boxTag)}>{selectedRect.label}</span>
            {!selectedRect.dynamic
              ? HANDLES.map((h) => <div key={h.dir} {...stylex.props(designStyles.resizeHandle)} style={{ ...h.style, cursor: h.cursor }} onPointerDown={(e) => startElementResize(h.dir, e)} />)
              : null}
          </div>
        ) : null}

        {/* Native markers keep their exact canvas hit area and translate transform at every zoom. */}
        {pins.map((pin) => {
          const rect = pin.nodeId ? pinRects[pin.nodeId] : undefined
          const px = rect ? rect.x + rect.width - 6 : pin.x
          const py = rect ? rect.y + 6 : pin.y
          const num = (pinIndices.get(pin.id) ?? 0) + 1
          return (
            <button
              key={pin.id}
              type="button"
              title={`Pin #${num}: ${pin.note}`}
              {...stylex.props(designStyles.pinMarker)}
              style={{ left: px, top: py }}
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

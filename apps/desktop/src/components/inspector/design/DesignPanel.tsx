import * as stylex from '@stylexjs/stylex'
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import {
  deleteNode,
  duplicateNode,
  patchNodeAttrs,
  patchNodeStyles,
  patchNodeText,
  patchToken,
  reorderNode,
  type DesignExportFormat,
  type DesignPin,
} from 'apex-core/design'
import type { DesignWorkspaceApi } from '@/hooks/useDesignWorkspace'
import {
  ArrowClockwise,
  ArrowCounterClockwise,
  ArrowLineDown,
  CaretDown,
  Crosshair,
  FolderOpen,
  Minus,
  Palette,
  Play,
  Plus,
  PushPin,
  SlidersHorizontal,
  Trash,
} from '../../icons'
import { InspectorWindowContext } from '../../InspectorWindow'
import { DESIGN_MAX_ZOOM, DESIGN_MIN_ZOOM, DesignCanvas, type DesignCanvasHandle } from './DesignCanvas'
import { DesignInspectorSidebar, type DesignSidebarTab } from './DesignInspectorSidebar'
import type { DesignToolMode } from './DesignArtboardFrame'
import { designStyles } from './design.stylex'

export interface DesignPanelProps {
  design: DesignWorkspaceApi
  onRevealPath?(path: string): void
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false
  const el = target as { tagName?: string; isContentEditable?: boolean }
  const tag = el.tagName?.toUpperCase()
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el.isContentEditable)
}

export function DesignPanel({ design, onRevealPath }: DesignPanelProps) {
  const { popup } = useContext(InspectorWindowContext)
  const ownerWindow = popup && !popup.closed ? popup : window
  const rootRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<DesignCanvasHandle | null>(null)
  const [mode, setMode] = useState<DesignToolMode>('select')
  const [zoom, setZoom] = useState(1)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [sidebarWidth, setSidebarWidth] = useState(252)
  const [sidebarTab, setSidebarTab] = useState<DesignSidebarTab>('style')
  const [openMenu, setOpenMenu] = useState<'workspaces' | 'add' | 'export' | null>(null)
  const [workspaceQuery, setWorkspaceQuery] = useState('')
  const [blockedExternalScripts, setBlockedExternalScripts] = useState<string[]>([])

  const activeBundle = design.activeFile ? design.bundles[design.activeFile] : undefined
  const activeFrame = design.activeWorkspace?.frames.find((f) => f.file === design.activeFile)

  // Dismiss menus on outside pointerdown
  useEffect(() => {
    if (!openMenu) return
    const close = () => setOpenMenu(null)
    ownerWindow.addEventListener('pointerdown', close)
    return () => ownerWindow.removeEventListener('pointerdown', close)
  }, [openMenu, ownerWindow])

  // Keyboard shortcuts scoped while Design panel is mounted
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return
      const mod = e.metaKey || e.ctrlKey
      const key = e.key
      const lower = key.toLowerCase()
      if (mod && lower === 'z' && !e.shiftKey) {
        if (design.canUndo) { e.preventDefault(); void design.undo() }
      } else if (mod && ((lower === 'z' && e.shiftKey) || lower === 'y')) {
        if (design.canRedo) { e.preventDefault(); void design.redo() }
      } else if (mod && (key === '=' || key === '+')) {
        e.preventDefault()
        canvasRef.current?.zoomIn()
      } else if (mod && (key === '-' || key === '_')) {
        e.preventDefault()
        canvasRef.current?.zoomOut()
      } else if (mod && key === '0') {
        e.preventDefault()
        canvasRef.current?.resetZoom()
      } else if (!mod && !e.altKey) {
        const focusedInside = Boolean(rootRef.current && ownerWindow.document.activeElement && rootRef.current.contains(ownerWindow.document.activeElement))
        if (key === 'Escape') {
          setOpenMenu(null)
          design.setSelection(null)
        } else if (focusedInside && (key === '=' || key === '+')) {
          e.preventDefault()
          canvasRef.current?.zoomIn()
        } else if (focusedInside && (key === '-' || key === '_')) {
          e.preventDefault()
          canvasRef.current?.zoomOut()
        } else if (focusedInside && key === '0') {
          e.preventDefault()
          canvasRef.current?.resetZoom()
        }
      }
    }
    ownerWindow.addEventListener('keydown', onKeyDown)
    return () => ownerWindow.removeEventListener('keydown', onKeyDown)
  }, [design, ownerWindow])

  const filteredWorkspaces = useMemo(() => {
    const q = workspaceQuery.trim().toLowerCase()
    if (!q) return design.workspaces
    return design.workspaces.filter((w) => w.name.toLowerCase().includes(q) || w.slug.toLowerCase().includes(q))
  }, [design.workspaces, workspaceQuery])

  const mutateActiveHtml = useCallback((file: string, mutator: (html: string) => string) => {
    const bundle = design.bundles[file]
    if (!bundle) return
    const next = mutator(bundle.html)
    if (next !== bundle.html) void design.applyHtmlEdit(file, next, true)
  }, [design])

  const handleRenameFrame = useCallback((file: string) => {
    const next = ownerWindow.prompt('Rename frame file:', file)
    if (next && next.trim() && next.trim() !== file) {
      void design.renameFrame(file, next.trim())
    }
  }, [design, ownerWindow])

  const startResizeSidebar = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    const win = e.currentTarget.ownerDocument.defaultView ?? ownerWindow
    const startX = e.clientX
    const origW = sidebarWidth
    const onMove = (ev: PointerEvent) => {
      const next = Math.max(200, Math.min(420, origW + (startX - ev.clientX)))
      setSidebarWidth(next)
    }
    const onUp = () => {
      win.removeEventListener('pointermove', onMove)
      win.removeEventListener('pointerup', onUp)
    }
    win.addEventListener('pointermove', onMove)
    win.addEventListener('pointerup', onUp)
  }

  const handlePinSelected = () => {
    const sel = design.selection
    if (!sel) return
    const note = ownerWindow.prompt(`Add design pin note for <${sel.tag}>:`, '')
    if (!note || !note.trim()) return
    design.addPin({
      file: sel.file,
      nodeId: sel.nodeId,
      tag: sel.tag,
      selector: sel.selector,
      lines: sel.lines,
      text: sel.text,
      html: sel.html,
      styles: sel.styles,
      note: note.trim(),
      x: Math.round(sel.rect ? sel.rect.x + sel.rect.width : 20),
      y: Math.round(sel.rect ? sel.rect.y : 20),
      rect: sel.rect,
    })
    setSidebarTab('pins')
    setSidebarOpen(true)
  }

  const handleClickPin = (pin: DesignPin) => {
    design.setActiveFile(pin.file)
    if (pin.nodeId) canvasRef.current?.selectNodeInFrame(pin.file, pin.nodeId, true)
    setSidebarTab('pins')
    setSidebarOpen(true)
  }

  const handleExport = (format: DesignExportFormat, scale = 2) => {
    const file = activeFrame?.kind === 'html'
      ? activeFrame.file
      : design.activeWorkspace?.frames.find((f) => f.kind === 'html')?.file
    if (!file) return
    void design.exportFrame(file, format, scale, true)
  }

  return (
    <div ref={rootRef} {...stylex.props(designStyles.root)} data-testid="design-panel">
      {/* Top Toolbar */}
      <div {...stylex.props(designStyles.toolbar)}>
        {/* Workspace Picker */}
        <div {...stylex.props(designStyles.menuAnchor)} onPointerDown={(e) => e.stopPropagation()}>
          <button
            type="button"
            {...stylex.props(designStyles.toolBtn, designStyles.toolBtnOutline)}
            aria-label="Switch design workspace"
            onClick={() => setOpenMenu((m) => (m === 'workspaces' ? null : 'workspaces'))}
          >
            <Palette size={13} />
            <span style={{ maxWidth: 130, overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {design.activeWorkspace?.name || 'Workspaces'}
            </span>
            <CaretDown size={11} />
          </button>
          {openMenu === 'workspaces' ? (
            <div {...stylex.props(designStyles.menuPopover)} role="menu">
              <input
                type="text"
                autoFocus
                value={workspaceQuery}
                placeholder="Search workspaces…"
                {...stylex.props(designStyles.menuSearch)}
                onChange={(e) => setWorkspaceQuery(e.target.value)}
              />
              {filteredWorkspaces.length ? filteredWorkspaces.map((ws) => (
                <div key={ws.slug} style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                  <button
                    type="button"
                    role="menuitem"
                    {...stylex.props(designStyles.menuItem, design.activeWorkspace?.slug === ws.slug && designStyles.menuItemActive)}
                    onClick={() => { setOpenMenu(null); void design.openWorkspace(ws.slug) }}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ws.name}</span>
                    <span {...stylex.props(designStyles.menuMeta)}>{ws.frames.length}f</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete workspace ${ws.name}`}
                    {...stylex.props(designStyles.toolBtn, designStyles.menuItemDanger)}
                    style={{ height: 24, padding: '0 5px', flexShrink: 0 }}
                    onClick={() => {
                      if (ownerWindow.confirm(`Delete design workspace "${ws.name}" and all its files?`)) {
                        setOpenMenu(null)
                        void design.deleteWorkspace(ws.slug)
                      }
                    }}
                  >
                    <Trash size={12} />
                  </button>
                </div>
              )) : (
                <div style={{ padding: '8px', fontSize: 11, color: 'var(--text-tertiary)' }}>No workspaces found</div>
              )}
              {design.activeWorkspace && onRevealPath ? (
                <>
                  <div {...stylex.props(designStyles.menuDivider)} />
                  <button
                    type="button"
                    role="menuitem"
                    {...stylex.props(designStyles.menuItem)}
                    onClick={() => { setOpenMenu(null); onRevealPath(design.activeWorkspace!.path) }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><FolderOpen size={13} /> Reveal workspace folder</span>
                  </button>
                </>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* + Add Menu */}
        <div {...stylex.props(designStyles.menuAnchor)} onPointerDown={(e) => e.stopPropagation()}>
          <button
            type="button"
            aria-label="New or import design"
            {...stylex.props(designStyles.toolBtn, designStyles.toolBtnOutline)}
            onClick={() => setOpenMenu((m) => (m === 'add' ? null : 'add'))}
          >
            <Plus size={13} />
          </button>
          {openMenu === 'add' ? (
            <div {...stylex.props(designStyles.menuPopover)} role="menu">
              <button
                type="button"
                role="menuitem"
                {...stylex.props(designStyles.menuItem)}
                onClick={() => {
                  setOpenMenu(null)
                  const name = ownerWindow.prompt('New design workspace name:', 'New Design')
                  if (name !== null) void design.createWorkspace({ name: name.trim() || 'New Design' })
                }}
              >
                New workspace
              </button>
              {design.activeWorkspace ? (
                <button
                  type="button"
                  role="menuitem"
                  {...stylex.props(designStyles.menuItem)}
                  onClick={() => {
                    setOpenMenu(null)
                    void design.addFrame({ label: `Artboard ${design.activeWorkspace!.frames.length + 1}` })
                  }}
                >
                  New blank artboard
                </button>
              ) : null}
              <div {...stylex.props(designStyles.menuDivider)} />
              <button type="button" role="menuitem" {...stylex.props(designStyles.menuItem)} onClick={() => { setOpenMenu(null); void design.importFiles() }}>
                Load file (HTML or image)…
              </button>
              <button type="button" role="menuitem" {...stylex.props(designStyles.menuItem)} onClick={() => { setOpenMenu(null); void design.importFolder() }}>
                Open folder (requires index.html)…
              </button>
            </div>
          ) : null}
        </div>

        {/* Tool Mode Switcher */}
        <div {...stylex.props(designStyles.segmented)} role="group" aria-label="Design canvas mode">
          <button
            type="button"
            title="Select & edit elements"
            aria-pressed={mode === 'select'}
            {...stylex.props(designStyles.segmentBtn, mode === 'select' && designStyles.segmentBtnActive)}
            onClick={() => setMode('select')}
          >
            <Crosshair size={12} /> Select
          </button>
          <button
            type="button"
            title="Pin annotations onto elements for your agent"
            aria-pressed={mode === 'annotate'}
            {...stylex.props(designStyles.segmentBtn, mode === 'annotate' && designStyles.segmentBtnActive)}
            onClick={() => setMode('annotate')}
          >
            <PushPin size={12} /> Annotate
          </button>
          <button
            type="button"
            title="Interact with live HTML/JS inside artboards"
            aria-pressed={mode === 'preview'}
            {...stylex.props(designStyles.segmentBtn, mode === 'preview' && designStyles.segmentBtnActive)}
            onClick={() => setMode('preview')}
          >
            <Play size={12} /> Preview
          </button>
        </div>

        <span {...stylex.props(designStyles.toolbarSpacer)} />

        {/* Undo / Redo */}
        <div {...stylex.props(designStyles.toolbarGroup)}>
          <button type="button" title="Undo (Ctrl/Cmd+Z)" disabled={!design.canUndo} {...stylex.props(designStyles.toolBtn)} onClick={() => void design.undo()}>
            <ArrowCounterClockwise size={13} />
          </button>
          <button type="button" title="Redo (Ctrl/Cmd+Shift+Z)" disabled={!design.canRedo} {...stylex.props(designStyles.toolBtn)} onClick={() => void design.redo()}>
            <ArrowClockwise size={13} />
          </button>
        </div>

        {/* Zoom Controls */}
        <div {...stylex.props(designStyles.toolbarGroup)} role="group" aria-label="Zoom controls">
          <button
            type="button"
            aria-label="Zoom out"
            title="Zoom out (Ctrl/Cmd + -)"
            disabled={!design.activeWorkspace || zoom <= DESIGN_MIN_ZOOM}
            {...stylex.props(designStyles.toolBtn)}
            style={{ padding: '0 6px' }}
            onClick={() => canvasRef.current?.zoomOut()}
          >
            <Minus size={12} />
          </button>
          <button
            type="button"
            aria-label="Fit all frames"
            title="Click to fit all frames"
            disabled={!design.activeWorkspace}
            {...stylex.props(designStyles.toolBtn)}
            style={{ fontFamily: 'var(--font-family-code)', fontSize: 11, minWidth: 44 }}
            onClick={() => canvasRef.current?.fitAll()}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            aria-label="Zoom in"
            title="Zoom in (Ctrl/Cmd + =)"
            disabled={!design.activeWorkspace || zoom >= DESIGN_MAX_ZOOM}
            {...stylex.props(designStyles.toolBtn)}
            style={{ padding: '0 6px' }}
            onClick={() => canvasRef.current?.zoomIn()}
          >
            <Plus size={12} />
          </button>
        </div>

        {/* Export Menu */}
        <div {...stylex.props(designStyles.menuAnchor)} onPointerDown={(e) => e.stopPropagation()}>
          <button
            type="button"
            disabled={!design.activeWorkspace?.frames.some((f) => f.kind === 'html')}
            title="Export active HTML artboard"
            {...stylex.props(designStyles.toolBtn)}
            onClick={() => setOpenMenu((m) => (m === 'export' ? null : 'export'))}
          >
            <ArrowLineDown size={13} /> Export
          </button>
          {openMenu === 'export' ? (
            <div {...stylex.props(designStyles.menuPopover, designStyles.menuPopoverRight)} role="menu">
              <button type="button" role="menuitem" {...stylex.props(designStyles.menuItem)} onClick={() => { setOpenMenu(null); handleExport('html') }}>
                Standalone HTML…
              </button>
              <button type="button" role="menuitem" {...stylex.props(designStyles.menuItem)} onClick={() => { setOpenMenu(null); handleExport('png', 2) }}>
                PNG (2× Retina)…
              </button>
              <button type="button" role="menuitem" {...stylex.props(designStyles.menuItem)} onClick={() => { setOpenMenu(null); handleExport('png', 1) }}>
                PNG (1×)…
              </button>
              <button type="button" role="menuitem" {...stylex.props(designStyles.menuItem)} onClick={() => { setOpenMenu(null); handleExport('pdf') }}>
                PDF…
              </button>
            </div>
          ) : null}
        </div>

        {/* Sidebar Toggle */}
        <button
          type="button"
          title={sidebarOpen ? 'Hide style inspector' : 'Show style inspector'}
          aria-pressed={sidebarOpen}
          {...stylex.props(designStyles.toolBtn, sidebarOpen && designStyles.toolBtnActive)}
          onClick={() => setSidebarOpen((o) => !o)}
        >
          <SlidersHorizontal size={13} />
        </button>
      </div>

      {blockedExternalScripts.length > 0 ? (
        <div {...stylex.props(designStyles.bannerWarning)} role="status">
          Blocked {blockedExternalScripts.length} remote script{blockedExternalScripts.length === 1 ? '' : 's'} for offline sandbox safety ({blockedExternalScripts[0]}).
        </div>
      ) : null}

      {/* Main Canvas + Resizable Inspector */}
      {design.activeWorkspace ? (
        <div {...stylex.props(designStyles.workspaceBody)}>
          <DesignCanvas
            ref={canvasRef}
            workspace={design.activeWorkspace}
            activeFile={design.activeFile}
            bundles={design.bundles}
            imageAssets={design.imageAssets}
            mode={mode}
            selection={design.selection}
            pins={design.pins}
            zoom={zoom}
            onZoomChange={setZoom}
            onSelectFrame={(file) => design.setActiveFile(file)}
            onUpdateFrame={(file, patch) => void design.updateFrame(file, patch)}
            onRenameFrame={handleRenameFrame}
            onDuplicateFrame={(file) => void design.duplicateFrame(file)}
            onDeleteFrame={(file) => void design.deleteFrame(file)}
            onExportFrame={(file, fmt, scale) => void design.exportFrame(file, fmt, scale, true)}
            onSelectElement={design.setSelection}
            onCommitText={(file, nodeId, text) => mutateActiveHtml(file, (h) => patchNodeText(h, nodeId, text))}
            onCommitResize={(file, nodeId, width, height) => mutateActiveHtml(file, (h) => patchNodeStyles(h, nodeId, { width, height }))}
            onAddPin={(pin) => {
              design.addPin(pin)
              setSidebarTab('pins')
            }}
            onClickPin={handleClickPin}
            onRequestSend={design.requestSend}
            onDropFiles={(files) => void design.importDroppedFiles(files)}
            onExternalScripts={setBlockedExternalScripts}
          />
          {sidebarOpen ? (
            <>
              <div {...stylex.props(designStyles.divider)} onPointerDown={startResizeSidebar} role="separator" aria-orientation="vertical" />
              <DesignInspectorSidebar
                width={sidebarWidth}
                activeTab={sidebarTab}
                onTabChange={setSidebarTab}
                activeFile={design.activeFile}
                html={activeBundle?.html}
                selection={design.selection}
                pins={design.pins}
                onLiveText={(nodeId, text) => { if (design.activeFile) canvasRef.current?.liveText(design.activeFile, nodeId, text) }}
                onCommitText={(nodeId, text) => { if (design.activeFile) mutateActiveHtml(design.activeFile, (h) => patchNodeText(h, nodeId, text)) }}
                onLiveStyle={(nodeId, styles) => { if (design.activeFile) canvasRef.current?.liveStyle(design.activeFile, nodeId, styles) }}
                onCommitStyle={(nodeId, styles) => { if (design.activeFile) mutateActiveHtml(design.activeFile, (h) => patchNodeStyles(h, nodeId, styles)) }}
                onCommitAttr={(nodeId, attrs) => { if (design.activeFile) mutateActiveHtml(design.activeFile, (h) => patchNodeAttrs(h, nodeId, attrs)) }}
                onPatchToken={(name, value) => { if (design.activeFile) mutateActiveHtml(design.activeFile, (h) => patchToken(h, name, value)) }}
                onSelectLayer={(nodeId) => { if (design.activeFile) canvasRef.current?.selectNodeInFrame(design.activeFile, nodeId, true) }}
                onDuplicateNode={(nodeId) => { if (design.activeFile) mutateActiveHtml(design.activeFile, (h) => duplicateNode(h, nodeId)) }}
                onDeleteNode={(nodeId) => {
                  if (design.activeFile) {
                    mutateActiveHtml(design.activeFile, (h) => deleteNode(h, nodeId))
                    design.setSelection(null)
                  }
                }}
                onReorderNode={(nodeId, dir) => { if (design.activeFile) mutateActiveHtml(design.activeFile, (h) => reorderNode(h, nodeId, dir)) }}
                onPinSelected={handlePinSelected}
                onUpdatePinNote={design.updatePinNote}
                onRemovePin={design.removePin}
                onClearPins={() => design.clearPins()}
                onSendPinsToChat={design.requestSend}
              />
            </>
          ) : null}
        </div>
      ) : (
        <div {...stylex.props(designStyles.emptyState)}>
          <Palette size={32} style={{ color: 'var(--apex)' }} />
          <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text)' }}>Design Canvas</div>
          <div style={{ fontSize: 12, maxWidth: 320, lineHeight: 1.55 }}>
            Build, inspect, edit, and annotate multi-frame HTML artboards and reference images alongside your agent. Ask your agent to design something, or create a workspace manually.
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center', marginTop: 4 }}>
            <button
              type="button"
              {...stylex.props(designStyles.toolBtn, designStyles.toolBtnActive)}
              onClick={() => void design.createWorkspace({ name: 'Untitled Design' })}
            >
              <Plus size={13} /> New Design
            </button>
            <button
              type="button"
              {...stylex.props(designStyles.toolBtn, designStyles.toolBtnOutline)}
              onClick={() => void design.importFiles()}
            >
              Load File…
            </button>
            <button
              type="button"
              {...stylex.props(designStyles.toolBtn, designStyles.toolBtnOutline)}
              onClick={() => void design.importFolder()}
            >
              Open Folder…
            </button>
          </div>
          {design.root ? (
            <div style={{ fontSize: 10, fontFamily: 'var(--font-family-code)', color: 'var(--text-tertiary)', marginTop: 8 }}>
              {design.scope === 'project' ? 'Project store' : 'Global store'}: {design.root}
            </div>
          ) : null}
        </div>
      )}
    </div>
  )
}

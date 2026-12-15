import { Button } from '@astryxdesign/core/Button'
import { TextInput } from '@astryxdesign/core/TextInput'
import * as stylex from '@stylexjs/stylex'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { deleteNode, duplicateNode, patchNodeAttrs, patchNodeStyles, patchNodeText, patchToken, reorderNode, type DesignExportFormat, type DesignPin } from 'apex-core/design'
import { ApexButton, IconButton } from '@/components/ui'
import type { DesignWorkspaceApi } from '@/hooks/useDesignWorkspace'
import { ArrowClockwise, ArrowCounterClockwise, ArrowLineDown, CaretDown, Crosshair, FolderOpen, Minus, Palette, Play, Plus, PushPin, SlidersHorizontal, Trash } from '../../icons'
import { InspectorWindowContext } from '../../InspectorWindow'
import { arrivalMotionProps, useInstantMotion } from '../../ContentMotion'
import { DESIGN_MAX_ZOOM, DESIGN_MIN_ZOOM, DesignCanvas, type DesignCanvasHandle } from './DesignCanvas'
import { DesignInspectorSidebar, type DesignSidebarTab } from './DesignInspectorSidebar'
import type { DesignToolMode } from './DesignArtboardFrame'
import { designStyles } from './design.stylex'

const styles = stylex.create({
  toolbarIcon: { width: 31, padding: 0 },
  zoomIcon: { width: 26, padding: 0 },
  mode: { minHeight: 0 },
  search: { minWidth: 0, '--text-body-size': '12px' },
  actions: { display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 6 },
})

function NewWorkspaceForm({ onClose, onCreate }: { onClose(): void; onCreate(name: string): void }) {
  const [name, setName] = useState('New Design')
  const inputRef = useRef<HTMLInputElement>(null)
  const instant = useInstantMotion()
  const present = useIsPresent()
  return (
    <motion.form
      {...stylex.props(designStyles.menuPopover)}
      {...arrivalMotionProps(instant, true)}
      exit={instant ? undefined : { opacity: 0, transition: { duration: 0.1 } }}
      aria-label="New workspace"
      inert={!present}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          onClose()
        }
      }}
      onSubmit={(event) => {
        event.preventDefault()
        onClose()
        onCreate(name.trim() || 'New Design')
      }}
    >
      <TextInput ref={inputRef} label="Workspace name" size="sm" hasAutoFocus onFocus={() => inputRef.current?.select()} value={name} onChange={setName} />
      <div {...stylex.props(styles.actions)}>
        <Button variant="ghost" size="sm" label="Cancel" onClick={onClose} />
        <Button type="submit" size="sm" label="Create" />
      </div>
    </motion.form>
  )
}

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
  const [openMenu, setOpenMenu] = useState<'workspaces' | 'add' | 'newWorkspace' | 'export' | null>(null)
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
        if (design.canUndo) {
          e.preventDefault()
          void design.undo()
        }
      } else if (mod && ((lower === 'z' && e.shiftKey) || lower === 'y')) {
        if (design.canRedo) {
          e.preventDefault()
          void design.redo()
        }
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

  const mutateActiveHtml = useCallback(
    (file: string, mutator: (html: string) => string) => {
      const bundle = design.bundles[file]
      if (!bundle) return
      const next = mutator(bundle.html)
      if (next !== bundle.html) void design.applyHtmlEdit(file, next, true)
    },
    [design],
  )

  const handleRenameFrame = useCallback(
    (file: string) => {
      const next = ownerWindow.prompt('Rename frame file:', file)
      if (next && next.trim() && next.trim() !== file) {
        void design.renameFrame(file, next.trim())
      }
    },
    [design, ownerWindow],
  )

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
    const file = activeFrame?.kind === 'html' ? activeFrame.file : design.activeWorkspace?.frames.find((f) => f.kind === 'html')?.file
    if (!file) return
    void design.exportFrame(file, format, scale, true)
  }

  return (
    <div ref={rootRef} {...stylex.props(designStyles.root)} data-testid="design-panel">
      {/* Top Toolbar */}
      <div {...stylex.props(designStyles.toolbar)}>
        {/* Workspace Picker */}
        <div {...stylex.props(designStyles.menuAnchor)} onPointerDown={(e) => e.stopPropagation()}>
          <Button
            variant="ghost"
            size="sm"
            xstyle={[designStyles.toolBtn, designStyles.toolBtnOutline]}
            label="Switch design workspace"
            icon={<Palette size={13} />}
            endContent={<CaretDown size={11} />}
            onClick={() => setOpenMenu((m) => (m === 'workspaces' ? null : 'workspaces'))}
          >
            <span style={{ display: 'block', maxWidth: 130, overflow: 'hidden', textOverflow: 'ellipsis' }}>{design.activeWorkspace?.name || 'Workspaces'}</span>
          </Button>
          {openMenu === 'workspaces' ? (
            <div {...stylex.props(designStyles.menuPopover)} role="menu">
              <TextInput
                label="Search workspaces"
                isLabelHidden
                hasAutoFocus
                size="sm"
                value={workspaceQuery}
                placeholder="Search workspaces…"
                controlXstyle={[designStyles.menuSearch, styles.search]}
                onChange={setWorkspaceQuery}
              />
              {filteredWorkspaces.length ? (
                filteredWorkspaces.map((ws) => (
                  <div key={ws.slug} style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                    <Button
                      variant="ghost"
                      size="sm"
                      role="menuitem"
                      label={ws.name}
                      endContent={<span {...stylex.props(designStyles.menuMeta)}>{ws.frames.length}f</span>}
                      xstyle={[designStyles.menuItem, design.activeWorkspace?.slug === ws.slug && designStyles.menuItemActive]}
                      style={{ flexShrink: 1 }}
                      onClick={() => {
                        setOpenMenu(null)
                        void design.openWorkspace(ws.slug)
                      }}
                    />
                    <IconButton
                      size="small"
                      label={`Delete workspace ${ws.name}`}
                      xstyle={[designStyles.toolBtn, designStyles.menuItemDanger]}
                      style={{ height: 24, width: 24, padding: 0, flexShrink: 0 }}
                      onClick={() => {
                        if (ownerWindow.confirm(`Delete design workspace "${ws.name}" and all its files?`)) {
                          setOpenMenu(null)
                          void design.deleteWorkspace(ws.slug)
                        }
                      }}
                    >
                      <Trash size={12} />
                    </IconButton>
                  </div>
                ))
              ) : (
                <div style={{ padding: '8px', fontSize: 11, color: 'var(--text-tertiary)' }}>No workspaces found</div>
              )}
              {design.activeWorkspace && onRevealPath ? (
                <>
                  <div {...stylex.props(designStyles.menuDivider)} />
                  <Button
                    variant="ghost"
                    size="sm"
                    role="menuitem"
                    label="Reveal workspace folder"
                    xstyle={designStyles.menuItem}
                    onClick={() => {
                      setOpenMenu(null)
                      onRevealPath(design.activeWorkspace!.path)
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <FolderOpen size={13} /> Reveal workspace folder
                    </span>
                  </Button>
                </>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* + Add Menu */}
        <div {...stylex.props(designStyles.menuAnchor)} onPointerDown={(e) => e.stopPropagation()}>
          <IconButton
            size="small"
            label="New or import design"
            xstyle={[designStyles.toolBtn, styles.toolbarIcon, designStyles.toolBtnOutline]}
            onClick={() => setOpenMenu((m) => (m === 'add' ? null : 'add'))}
          >
            <Plus size={13} />
          </IconButton>
          <AnimatePresence initial={false}>
            {openMenu === 'newWorkspace' && <NewWorkspaceForm onClose={() => setOpenMenu(null)} onCreate={(name) => void design.createWorkspace({ name })} />}
          </AnimatePresence>
          {openMenu === 'add' ? (
            <div {...stylex.props(designStyles.menuPopover)} role="menu">
              <Button variant="ghost" size="sm" role="menuitem" label="New workspace" xstyle={designStyles.menuItem} onClick={() => setOpenMenu('newWorkspace')} />
              {design.activeWorkspace ? (
                <Button
                  variant="ghost"
                  size="sm"
                  role="menuitem"
                  label="New blank artboard"
                  xstyle={designStyles.menuItem}
                  onClick={() => {
                    setOpenMenu(null)
                    void design.addFrame({ label: `Artboard ${design.activeWorkspace!.frames.length + 1}` })
                  }}
                />
              ) : null}
              <div {...stylex.props(designStyles.menuDivider)} />
              <Button
                variant="ghost"
                size="sm"
                role="menuitem"
                label="Load file (HTML or image)…"
                xstyle={designStyles.menuItem}
                onClick={() => {
                  setOpenMenu(null)
                  void design.importFiles()
                }}
              />
              <Button
                variant="ghost"
                size="sm"
                role="menuitem"
                label="Open folder (requires index.html)…"
                xstyle={designStyles.menuItem}
                onClick={() => {
                  setOpenMenu(null)
                  void design.importFolder()
                }}
              />
            </div>
          ) : null}
        </div>

        {/* Tool Mode Switcher */}
        <div {...stylex.props(designStyles.segmented)} role="group" aria-label="Design canvas mode">
          <ApexButton
            compact
            variant="quiet"
            icon={<Crosshair size={12} />}
            title="Select & edit elements"
            aria-pressed={mode === 'select'}
            xstyle={[designStyles.segmentBtn, styles.mode, mode === 'select' && designStyles.segmentBtnActive]}
            onClick={() => setMode('select')}
          >
            Select
          </ApexButton>
          <ApexButton
            compact
            variant="quiet"
            icon={<PushPin size={12} />}
            title="Pin annotations onto elements for your agent"
            aria-pressed={mode === 'annotate'}
            xstyle={[designStyles.segmentBtn, styles.mode, mode === 'annotate' && designStyles.segmentBtnActive]}
            onClick={() => setMode('annotate')}
          >
            Annotate
          </ApexButton>
          <ApexButton
            compact
            variant="quiet"
            icon={<Play size={12} />}
            title="Interact with live HTML/JS inside artboards"
            aria-pressed={mode === 'preview'}
            xstyle={[designStyles.segmentBtn, styles.mode, mode === 'preview' && designStyles.segmentBtnActive]}
            onClick={() => setMode('preview')}
          >
            Preview
          </ApexButton>
        </div>

        <span {...stylex.props(designStyles.toolbarSpacer)} />

        {/* Undo / Redo */}
        <div {...stylex.props(designStyles.toolbarGroup)}>
          <IconButton size="small" label="Undo (Ctrl/Cmd+Z)" disabled={!design.canUndo} xstyle={[designStyles.toolBtn, styles.toolbarIcon]} onClick={() => void design.undo()}>
            <ArrowCounterClockwise size={13} />
          </IconButton>
          <IconButton size="small" label="Redo (Ctrl/Cmd+Shift+Z)" disabled={!design.canRedo} xstyle={[designStyles.toolBtn, styles.toolbarIcon]} onClick={() => void design.redo()}>
            <ArrowClockwise size={13} />
          </IconButton>
        </div>

        {/* Zoom Controls */}
        <div {...stylex.props(designStyles.toolbarGroup)} role="group" aria-label="Zoom controls">
          <IconButton
            size="small"
            label="Zoom out"
            title="Zoom out (Ctrl/Cmd + -)"
            disabled={!design.activeWorkspace || zoom <= DESIGN_MIN_ZOOM}
            xstyle={[designStyles.toolBtn, styles.zoomIcon]}
            onClick={() => canvasRef.current?.zoomOut()}
          >
            <Minus size={12} />
          </IconButton>
          <ApexButton
            compact
            variant="quiet"
            label="Fit all frames"
            title="Click to fit all frames"
            disabled={!design.activeWorkspace}
            xstyle={designStyles.toolBtn}
            style={{ fontFamily: 'var(--font-family-code)', fontSize: 11, minWidth: 44 }}
            onClick={() => canvasRef.current?.fitAll()}
          >
            {Math.round(zoom * 100)}%
          </ApexButton>
          <IconButton
            size="small"
            label="Zoom in"
            title="Zoom in (Ctrl/Cmd + =)"
            disabled={!design.activeWorkspace || zoom >= DESIGN_MAX_ZOOM}
            xstyle={[designStyles.toolBtn, styles.zoomIcon]}
            onClick={() => canvasRef.current?.zoomIn()}
          >
            <Plus size={12} />
          </IconButton>
        </div>

        {/* Export Menu */}
        <div {...stylex.props(designStyles.menuAnchor)} onPointerDown={(e) => e.stopPropagation()}>
          <ApexButton
            compact
            variant="quiet"
            icon={<ArrowLineDown size={13} />}
            disabled={!design.activeWorkspace?.frames.some((f) => f.kind === 'html')}
            title="Export active HTML artboard"
            xstyle={designStyles.toolBtn}
            onClick={() => setOpenMenu((m) => (m === 'export' ? null : 'export'))}
          >
            Export
          </ApexButton>
          {openMenu === 'export' ? (
            <div {...stylex.props(designStyles.menuPopover, designStyles.menuPopoverRight)} role="menu">
              <Button
                variant="ghost"
                size="sm"
                role="menuitem"
                label="Standalone HTML…"
                xstyle={designStyles.menuItem}
                onClick={() => {
                  setOpenMenu(null)
                  handleExport('html')
                }}
              />
              <Button
                variant="ghost"
                size="sm"
                role="menuitem"
                label="PNG (2× Retina)…"
                xstyle={designStyles.menuItem}
                onClick={() => {
                  setOpenMenu(null)
                  handleExport('png', 2)
                }}
              />
              <Button
                variant="ghost"
                size="sm"
                role="menuitem"
                label="PNG (1×)…"
                xstyle={designStyles.menuItem}
                onClick={() => {
                  setOpenMenu(null)
                  handleExport('png', 1)
                }}
              />
              <Button
                variant="ghost"
                size="sm"
                role="menuitem"
                label="PDF…"
                xstyle={designStyles.menuItem}
                onClick={() => {
                  setOpenMenu(null)
                  handleExport('pdf')
                }}
              />
            </div>
          ) : null}
        </div>

        {/* Sidebar Toggle */}
        <IconButton
          size="small"
          label={sidebarOpen ? 'Hide style inspector' : 'Show style inspector'}
          aria-pressed={sidebarOpen}
          xstyle={[designStyles.toolBtn, styles.toolbarIcon, sidebarOpen && designStyles.toolBtnActive]}
          onClick={() => setSidebarOpen((o) => !o)}
        >
          <SlidersHorizontal size={13} />
        </IconButton>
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
                onLiveText={(nodeId, text) => {
                  if (design.activeFile) canvasRef.current?.liveText(design.activeFile, nodeId, text)
                }}
                onCommitText={(nodeId, text) => {
                  if (design.activeFile) mutateActiveHtml(design.activeFile, (h) => patchNodeText(h, nodeId, text))
                }}
                onLiveStyle={(nodeId, styles) => {
                  if (design.activeFile) canvasRef.current?.liveStyle(design.activeFile, nodeId, styles)
                }}
                onCommitStyle={(nodeId, styles) => {
                  if (design.activeFile) mutateActiveHtml(design.activeFile, (h) => patchNodeStyles(h, nodeId, styles))
                }}
                onCommitAttr={(nodeId, attrs) => {
                  if (design.activeFile) mutateActiveHtml(design.activeFile, (h) => patchNodeAttrs(h, nodeId, attrs))
                }}
                onPatchToken={(name, value) => {
                  if (design.activeFile) mutateActiveHtml(design.activeFile, (h) => patchToken(h, name, value))
                }}
                onSelectLayer={(nodeId) => {
                  if (design.activeFile) canvasRef.current?.selectNodeInFrame(design.activeFile, nodeId, true)
                }}
                onDuplicateNode={(nodeId) => {
                  if (design.activeFile) mutateActiveHtml(design.activeFile, (h) => duplicateNode(h, nodeId))
                }}
                onDeleteNode={(nodeId) => {
                  if (design.activeFile) {
                    mutateActiveHtml(design.activeFile, (h) => deleteNode(h, nodeId))
                    design.setSelection(null)
                  }
                }}
                onReorderNode={(nodeId, dir) => {
                  if (design.activeFile) mutateActiveHtml(design.activeFile, (h) => reorderNode(h, nodeId, dir))
                }}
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
            <Button
              variant="ghost"
              size="sm"
              label="New Design"
              icon={<Plus size={13} />}
              xstyle={[designStyles.toolBtn, designStyles.toolBtnActive]}
              onClick={() => void design.createWorkspace({ name: 'Untitled Design' })}
            />
            <Button variant="ghost" size="sm" label="Load File…" xstyle={[designStyles.toolBtn, designStyles.toolBtnOutline]} onClick={() => void design.importFiles()} />
            <Button variant="ghost" size="sm" label="Open Folder…" xstyle={[designStyles.toolBtn, designStyles.toolBtnOutline]} onClick={() => void design.importFolder()} />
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

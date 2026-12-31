import { TextInput } from '@astryxdesign/core/TextInput'
import { AnimatePresence } from 'motion/react'
import { assign, setup } from 'xstate'
import type { DesignInspectorSidebarProps } from './DesignInspectorSidebar'
import * as stylex from '@stylexjs/stylex'
import { useMachine } from '@xstate/react'
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { deleteNode, duplicateNode, patchNodeAttrs, patchNodeStyles, patchNodeText, patchToken, reorderNode, type DesignPin, type DesignSelection } from 'apex-core/design'
import { ApexButton, EmptyState, Modal } from '@/components/ui'
import type { DesignWorkspaceApi } from '@/hooks/useDesignWorkspace'
import { Palette, Plus } from '../../icons'
import { InspectorWindowContext } from '../../InspectorWindow'
import { styles as focus } from '../editorPanel.stylex'
import { DesignCanvas, type DesignCanvasHandle } from './DesignCanvas'
import { DesignFloatingHud } from './DesignFloatingHud'
import { DesignFloatingPalette } from './DesignFloatingPalette'
import { DesignHeader } from './DesignHeader'
import { designFloatingUiMachine } from './designFloatingUiMachine'
import type { DesignToolMode } from './DesignArtboardFrame'
import { designStyles } from './design.stylex'

const modalMachine = setup({
  types: {
    context: {} as { file: string; selection: DesignSelection | null; slug: string; name: string },
    events: {} as { type: 'RENAME'; file: string } | { type: 'PIN'; selection: DesignSelection } | { type: 'DELETE'; slug: string; name: string } | { type: 'CLOSE' },
  },
}).createMachine({
  initial: 'closed',
  context: { file: '', selection: null, slug: '', name: '' },
  on: { CLOSE: { target: '.closed', actions: assign({ selection: null }) } },
  states: {
    closed: {
      on: {
        RENAME: { target: 'rename', actions: assign({ file: ({ event }) => event.file }) },
        PIN: { target: 'pin', actions: assign({ selection: ({ event }) => event.selection }) },
        DELETE: { target: 'delete', actions: assign({ slug: ({ event }) => event.slug, name: ({ event }) => event.name }) },
      },
    },
    rename: {},
    pin: {},
    delete: {},
  },
})

function DesignInputModal({ file, selection, close, submit }: { file: string; selection: DesignSelection | null; close(): void; submit(value: string): void }) {
  const [value, setValue] = useState(selection ? '' : file)
  const trimmed = value.trim()
  const disabled = !trimmed || (!selection && trimmed === file)
  const save = () => {
    if (disabled) return
    submit(trimmed)
    close()
  }
  return (
    <Modal
      title={selection ? 'Add design pin note' : 'Rename frame'}
      onClose={close}
      footer={
        <>
          <ApexButton variant="quiet" onClick={close}>
            Cancel
          </ApexButton>
          <ApexButton variant="primary" disabled={disabled} onClick={save}>
            {selection ? 'Add pin' : 'Rename'}
          </ApexButton>
        </>
      }
    >
      <TextInput
        label={selection ? `Pin note for <${selection.tag}>` : 'Frame file name'}
        width="100%"
        hasAutoFocus
        value={value}
        onChange={setValue}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            save()
          }
        }}
      />
    </Modal>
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

export function DesignPanel({ design, onRevealPath, visible = true }: DesignPanelProps & { visible?: boolean }) {
  const { popup } = useContext(InspectorWindowContext)
  const ownerWindow = popup && !popup.closed ? popup : window
  const rootRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<DesignCanvasHandle | null>(null)
  const [mode, setMode] = useState<DesignToolMode>('select')
  const [zoom, setZoom] = useState(1)
  const [palette, send] = useMachine(designFloatingUiMachine)
  const paletteOpen = Boolean(design.activeWorkspace) && !palette.matches('rail')
  const [blockedExternalScripts, setBlockedExternalScripts] = useState<string[]>([])

  const [modal, dispatch] = useMachine(modalMachine)
  const closeModal = () => dispatch({ type: 'CLOSE' })
  const { activeFile, bundles, applyHtmlEdit, setActiveFile, setSelection } = design
  const activeFrame = design.activeWorkspace?.frames.find((frame) => frame.file === activeFile)
  const whiteboard = activeFrame?.kind === 'whiteboard'
  const compactPane = useRef(false)
  // Give the canvas the first view in compact panes. The inspector can always be reopened.
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!visible || !root || !design.activeWorkspace) return
    if (whiteboard) {
      send({ type: 'CLOSE' })
      return
    }
    const measure = () => {
      if (!root.clientWidth) return
      const narrow = root.clientWidth < 480
      if (narrow && !compactPane.current) send({ type: 'CLOSE' })
      compactPane.current = narrow
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    return () => observer.disconnect()
  }, [visible, design.activeWorkspace?.path, whiteboard, send])
  const selection = design.selection?.file === activeFile ? design.selection : null
  const activeBundle = design.activeFile ? design.bundles[design.activeFile] : undefined
  const activeDiagnostics = design.activeFile ? design.frameDiagnostics?.[design.activeFile] : undefined
  const activeDiagSummary = (() => {
    if (activeDiagnostics?.errors?.length) return `Artboard script error: ${activeDiagnostics.errors[0]}`
    if (activeDiagnostics?.missingAssets?.length) return `Missing local asset in artboard: ${activeDiagnostics.missingAssets[0]}`
    if (activeDiagnostics?.cspViolations?.length) return `Offline sandbox blocked: ${activeDiagnostics.cspViolations[0]}`
    if (blockedExternalScripts.length > 0) {
      return `Blocked ${blockedExternalScripts.length} remote script${blockedExternalScripts.length === 1 ? '' : 's'} for offline sandbox safety (${blockedExternalScripts[0]}).`
    }
    return null
  })()
  const mutateActiveHtml = useCallback(
    (file: string, mutator: (html: string) => string) => {
      const bundle = bundles[file]
      if (!bundle || bundle.snapshotFile) return
      const next = mutator(bundle.html)
      if (next !== bundle.html) void applyHtmlEdit(file, next, true)
    },
    [bundles, applyHtmlEdit],
  )

  const onLiveText = useCallback<DesignInspectorSidebarProps['onLiveText']>(
    (nodeId, text) => {
      if (activeFile) canvasRef.current?.liveText(activeFile, nodeId, text)
    },
    [activeFile],
  )
  const onCommitText = useCallback<DesignInspectorSidebarProps['onCommitText']>(
    (nodeId, text) => {
      if (activeFile) mutateActiveHtml(activeFile, (h) => patchNodeText(h, nodeId, text))
    },
    [activeFile, mutateActiveHtml],
  )
  const onLiveStyle = useCallback<DesignInspectorSidebarProps['onLiveStyle']>(
    (nodeId, styles) => {
      if (activeFile) canvasRef.current?.liveStyle(activeFile, nodeId, styles)
    },
    [activeFile],
  )
  const onCommitStyle = useCallback<DesignInspectorSidebarProps['onCommitStyle']>(
    (nodeId, styles) => {
      if (activeFile) mutateActiveHtml(activeFile, (h) => patchNodeStyles(h, nodeId, styles))
    },
    [activeFile, mutateActiveHtml],
  )
  const onCommitAttr = useCallback<DesignInspectorSidebarProps['onCommitAttr']>(
    (nodeId, attrs) => {
      if (activeFile) mutateActiveHtml(activeFile, (h) => patchNodeAttrs(h, nodeId, attrs))
    },
    [activeFile, mutateActiveHtml],
  )
  const onPatchToken = useCallback<DesignInspectorSidebarProps['onPatchToken']>(
    (name, value) => {
      if (activeFile) mutateActiveHtml(activeFile, (h) => patchToken(h, name, value))
    },
    [activeFile, mutateActiveHtml],
  )
  const onSelectLayer = useCallback<DesignInspectorSidebarProps['onSelectLayer']>(
    (nodeId) => {
      if (activeFile) canvasRef.current?.selectNodeInFrame(activeFile, nodeId, true)
    },
    [activeFile],
  )
  const onDuplicateNode = useCallback<DesignInspectorSidebarProps['onDuplicateNode']>(
    (nodeId) => {
      if (activeFile) mutateActiveHtml(activeFile, (h) => duplicateNode(h, nodeId))
    },
    [activeFile, mutateActiveHtml],
  )
  const onDeleteNode = useCallback<DesignInspectorSidebarProps['onDeleteNode']>(
    (nodeId) => {
      if (activeFile) {
        mutateActiveHtml(activeFile, (h) => deleteNode(h, nodeId))
        setSelection(null)
      }
    },
    [activeFile, mutateActiveHtml, setSelection],
  )
  const onReorderNode = useCallback<DesignInspectorSidebarProps['onReorderNode']>(
    (nodeId, dir) => {
      if (activeFile) mutateActiveHtml(activeFile, (h) => reorderNode(h, nodeId, dir))
    },
    [activeFile, mutateActiveHtml],
  )

  const handleRenameFrame = useCallback((file: string) => dispatch({ type: 'RENAME', file }), [dispatch])
  const handlePinSelected = useCallback(() => {
    if (selection) dispatch({ type: 'PIN', selection })
  }, [selection, dispatch])

  const submitModal = (note: string) => {
    const sel = modal.context.selection
    if (!sel) {
      void design.renameFrame(modal.context.file, note)
      return
    }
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
      x: Math.round(sel.rect ? sel.rect.x + sel.rect.width / 2 : 20),
      y: Math.round(sel.rect ? sel.rect.y + sel.rect.height / 2 : 20),
      rect: sel.rect,
    })
    send({ type: 'OPEN', tab: 'pins' })
  }

  const selectFrame = useCallback(
    (file: string) => {
      if (file !== activeFile) setSelection(null)
      setActiveFile(file)
    },
    [activeFile, setActiveFile, setSelection],
  )

  const handleClickPin = useCallback(
    (pin: DesignPin) => {
      selectFrame(pin.file)
      canvasRef.current?.selectNodeInFrame(pin.file, pin.nodeId, true)
      send({ type: 'OPEN', tab: 'pins' })
    },
    [selectFrame, send],
  )

  useEffect(() => {
    if (!visible) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || isEditableTarget(e.target) || !modal.matches('closed')) return
      const target = e.target as Element | null
      if (target?.closest?.('[role="menu"], [role="separator"], [role="radiogroup"], dialog')) return
      const root = rootRef.current
      if (!root || root.closest('[inert]')) return
      if (target?.nodeType && target !== ownerWindow.document.body && !root.contains(target)) return
      const mod = e.metaKey || e.ctrlKey
      const key = e.key
      const lower = key.toLowerCase()
      if (activeFrame && !e.altKey && !e.shiftKey && ((mod && lower === 'd') || (!mod && (key === 'Delete' || key === 'Backspace')))) {
        e.preventDefault()
        if (e.repeat) return
        if (selection) {
          if (!selection.nodeId || selection.dynamic) return
          if (mod) onDuplicateNode(selection.nodeId)
          else onDeleteNode(selection.nodeId)
        } else if (mod) void design.duplicateFrame(activeFrame.file)
        else void design.deleteFrame(activeFrame.file)
      } else if (mod && lower === 'z' && !e.shiftKey) {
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
        if (design.activeWorkspace && !e.shiftKey && (lower === 'v' || lower === 'c' || lower === 'r')) {
          e.preventDefault()
          setMode(lower === 'v' ? 'select' : lower === 'c' ? 'annotate' : 'preview')
        } else if (activeFrame && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key)) {
          e.preventDefault()
          const step = e.shiftKey ? 10 : 1
          const delta = key === 'ArrowLeft' || key === 'ArrowUp' ? -step : step
          void design.updateFrame(activeFrame.file, key === 'ArrowLeft' || key === 'ArrowRight' ? { x: activeFrame.x + delta } : { y: activeFrame.y + delta })
        } else if (key === 'Escape') {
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
  }, [visible, design, ownerWindow, activeFrame, selection, onDuplicateNode, onDeleteNode, modal])

  return (
    <div ref={rootRef} {...stylex.props(focus.panel, designStyles.root)} data-testid="design-panel">
      <DesignHeader
        design={design}
        onDeleteWorkspace={(slug, name) => dispatch({ type: 'DELETE', slug, name })}
        onRevealPath={onRevealPath}
        paletteOpen={paletteOpen}
        onToggle={() => send({ type: paletteOpen ? 'CLOSE' : 'OPEN' })}
      />
      <AnimatePresence initial={false}>
        {modal.matches('delete') && (
          <Modal
            key="delete"
            title="Delete design workspace?"
            onClose={closeModal}
            footer={
              <>
                <ApexButton variant="quiet" onClick={closeModal}>
                  Cancel
                </ApexButton>
                <ApexButton
                  variant="danger"
                  onClick={() => {
                    closeModal()
                    void design.deleteWorkspace(modal.context.slug)
                  }}
                >
                  Delete
                </ApexButton>
              </>
            }
          >
            Delete “{modal.context.name}” and all its files? This cannot be undone.
          </Modal>
        )}
        {(modal.matches('rename') || modal.matches('pin')) && (
          <DesignInputModal key={modal.value} file={modal.context.file} selection={modal.context.selection} close={closeModal} submit={submitModal} />
        )}
      </AnimatePresence>
      {activeDiagSummary ? (
        <div {...stylex.props(designStyles.bannerWarning)} role="status">
          {activeDiagSummary}
        </div>
      ) : null}

      {design.activeWorkspace ? (
        <div {...stylex.props(designStyles.workspaceBody)}>
          <DesignCanvas
            key={design.activeWorkspace.path}
            ref={canvasRef}
            workspace={design.activeWorkspace}
            activeFile={design.activeFile}
            boards={design.boards}
            applyBoardEdit={design.applyBoardEdit}
            sendBoardToChat={design.sendBoardToChat}
            bundles={design.bundles}
            imageAssets={design.imageAssets}
            mode={mode}
            selection={selection}
            pins={design.pins}
            zoom={zoom}
            onZoomChange={setZoom}
            onSelectFrame={selectFrame}
            onUpdateFrame={(file, patch) => void design.updateFrame(file, patch)}
            onRenameFrame={handleRenameFrame}
            onDuplicateFrame={(file) => void design.duplicateFrame(file)}
            onDeleteFrame={(file) => void design.deleteFrame(file)}
            onExportFrame={(file, fmt, scale) => void design.exportFrame(file, fmt, scale, true)}
            onSelectElement={design.setSelection}
            onCommitText={(file, nodeId, text) => mutateActiveHtml(file, (h) => patchNodeText(h, nodeId, text))}
            onCommitResize={(file, nodeId, width, height) => mutateActiveHtml(file, (h) => patchNodeStyles(h, nodeId, { width, height }))}
            onAddPin={(pin) => {
              const added = design.addPin(pin)
              if (added) send({ type: 'OPEN', tab: 'pins' })
              return added
            }}
            onClickPin={handleClickPin}
            onRequestSend={design.requestSend}
            onDropFiles={(files) => void design.importDroppedFiles(files)}
            onExternalScripts={setBlockedExternalScripts}
            onFrameDiagnostics={(file, diag) => design.reportFrameDiagnostics?.(file, diag)}
          />
          <div {...stylex.props(designStyles.overlays)}>
            <DesignFloatingHud
              whiteboard={whiteboard}
              hasActiveFrame={Boolean(activeFrame)}
              mode={mode}
              onMode={setMode}
              zoom={zoom}
              canvas={canvasRef}
              pinCount={design.pins.length}
            />
            <DesignFloatingPalette
              hideRail={whiteboard}
              state={palette}
              send={send}
              activeFile={design.activeFile}
              html={activeBundle?.html}
              snapshot={Boolean(activeBundle?.snapshotFile)}
              selection={selection}
              pins={design.pins}
              onLiveText={onLiveText}
              onCommitText={onCommitText}
              onLiveStyle={onLiveStyle}
              onCommitStyle={onCommitStyle}
              onCommitAttr={onCommitAttr}
              onPatchToken={onPatchToken}
              onSelectLayer={onSelectLayer}
              onDuplicateNode={onDuplicateNode}
              onDeleteNode={onDeleteNode}
              onReorderNode={onReorderNode}
              onClickPin={handleClickPin}
              onPinSelected={handlePinSelected}
              onUpdatePinNote={design.updatePinNote}
              onRemovePin={design.removePin}
              onClearPins={design.clearPins}
              onSendPinsToChat={design.requestSend}
            />
          </div>
        </div>
      ) : (
        <EmptyState
          title="Design Canvas"
          icon={<Palette size={24} />}
          action={
            <div {...stylex.props(focus.empty)}>
              <div {...stylex.props(designStyles.emptyActions)}>
                <ApexButton compact icon={<Plus size={13} />} onClick={() => void design.createWorkspace({ name: 'Untitled Design' })}>
                  New Design
                </ApexButton>
                <ApexButton compact variant="quiet" onClick={() => void design.addWhiteboardFrame()}>
                  New Whiteboard
                </ApexButton>
                <ApexButton compact variant="quiet" onClick={() => void design.importFiles()}>
                  Load File…
                </ApexButton>
                <ApexButton compact variant="quiet" onClick={() => void design.importFolder()}>
                  Open Folder…
                </ApexButton>
              </div>
              {design.root && (
                <div {...stylex.props(focus.meta, designStyles.store)}>
                  {design.scope === 'project' ? 'Project store' : 'Global store'}: {design.root}
                </div>
              )}
            </div>
          }
        >
          Draw on a whiteboard, or annotate HTML and images with pins for your agent.
        </EmptyState>
      )}
    </div>
  )
}

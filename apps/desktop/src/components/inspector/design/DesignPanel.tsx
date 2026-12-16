import * as stylex from '@stylexjs/stylex'
import { useMachine } from '@xstate/react'
import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import { deleteNode, duplicateNode, patchNodeAttrs, patchNodeStyles, patchNodeText, patchToken, reorderNode, type DesignPin } from 'apex-core/design'
import { ApexButton, EmptyState } from '@/components/ui'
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
  const [palette, send] = useMachine(designFloatingUiMachine)
  const paletteOpen = Boolean(design.activeWorkspace) && !palette.matches('rail')
  const [blockedExternalScripts, setBlockedExternalScripts] = useState<string[]>([])

  const activeBundle = design.activeFile ? design.bundles[design.activeFile] : undefined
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
    send({ type: 'OPEN', tab: 'pins' })
  }

  const handleClickPin = (pin: DesignPin) => {
    design.setActiveFile(pin.file)
    if (pin.nodeId) canvasRef.current?.selectNodeInFrame(pin.file, pin.nodeId, true)
    send({ type: 'OPEN', tab: 'pins' })
  }

  return (
    <div ref={rootRef} {...stylex.props(focus.panel, designStyles.root)} data-testid="design-panel">
      <DesignHeader design={design} onRevealPath={onRevealPath} paletteOpen={paletteOpen} onToggle={() => send({ type: paletteOpen ? 'CLOSE' : 'OPEN' })} />
      {blockedExternalScripts.length > 0 ? (
        <div {...stylex.props(designStyles.bannerWarning)} role="status">
          Blocked {blockedExternalScripts.length} remote script{blockedExternalScripts.length === 1 ? '' : 's'} for offline sandbox safety ({blockedExternalScripts[0]}).
        </div>
      ) : null}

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
              send({ type: 'OPEN', tab: 'pins' })
            }}
            onClickPin={handleClickPin}
            onRequestSend={design.requestSend}
            onDropFiles={(files) => void design.importDroppedFiles(files)}
            onExternalScripts={setBlockedExternalScripts}
          />
          <div {...stylex.props(designStyles.overlays)}>
            <DesignFloatingHud mode={mode} onMode={setMode} zoom={zoom} canvas={canvasRef} pinCount={design.pins.length} />
            <DesignFloatingPalette
              state={palette}
              send={send}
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
          Create a workspace or import HTML and images to start designing.
        </EmptyState>
      )}
    </div>
  )
}

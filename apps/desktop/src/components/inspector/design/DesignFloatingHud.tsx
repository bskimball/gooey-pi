import { DropdownMenu } from '@astryxdesign/core/DropdownMenu'
import * as stylex from '@stylexjs/stylex'
import type { RefObject } from 'react'
import { Crosshair, Minus, Play, Plus, PushPin } from '../../icons'
import { ApexButton, IconButton } from '../../ui'
import { styles as focus } from '../editorPanel.stylex'
import type { DesignToolMode } from './DesignArtboardFrame'
import { DESIGN_MAX_ZOOM, DESIGN_MIN_ZOOM, type DesignCanvasHandle } from './DesignCanvas'

const styles = stylex.create({
  controls: {
    position: 'absolute', left: 8, right: 8, bottom: 12,
    display: 'flex', alignItems: 'center', flexWrap: 'wrap-reverse', gap: 6,
  },
  dock: { position: 'relative', left: 'auto', right: 'auto', bottom: 'auto', maxWidth: '100%', pointerEvents: 'auto', paddingInline: 4, gap: 2, flexShrink: 0 },
  zoomGroup: { marginInlineStart: 'auto' },
  mode: { paddingInline: 7, whiteSpace: 'nowrap' },
  label: { display: { default: 'inline', '@container (max-width: 425px)': 'none' } },
  active: { backgroundColor: 'var(--surface-selected)', color: 'var(--text)' },
  zoom: { width: 21, height: 21, borderRadius: 999, padding: 0 },
  percent: { fontFamily: 'var(--font-family-code)', minWidth: 44 },
})

const modes = [
  ['select', 'Select', Crosshair, 'Select & edit elements'],
  ['annotate', 'Annotate', PushPin, 'Click to pin or drag on an image to mark a region. For freehand drawing, use + → New Whiteboard.'],
  ['preview', 'Preview', Play, 'Interact with live HTML/JS inside artboards'],
] as const

interface Props {
  mode: DesignToolMode
  onMode(mode: DesignToolMode): void
  whiteboard: boolean
  hasActiveFrame: boolean
  pinCount: number
  zoom: number
  canvas: RefObject<DesignCanvasHandle | null>
}

export function DesignFloatingHud({ whiteboard, mode, onMode, hasActiveFrame, pinCount, zoom, canvas }: Props) {
  return (
    <div {...stylex.props(styles.controls)}>
      {!whiteboard && (
        <div role="group" aria-label="Design canvas mode" {...stylex.props(focus.capsule, focus.hud, styles.dock)}>
          {modes.map(([id, label, Icon, title]) => (
            <ApexButton
              key={id}
              compact
              variant="quiet"
              label={label}
              title={title}
              aria-pressed={mode === id}
              xstyle={[focus.hudButton, styles.mode, mode === id && styles.active]}
              icon={<Icon size={12} />}
              endIcon={id === 'annotate' && pinCount > 0 ? <span {...stylex.props(focus.count)}>{pinCount}</span> : undefined}
              onClick={() => onMode(id)}
            >
              <span {...stylex.props(styles.label)}>{label}</span>
            </ApexButton>
          ))}
        </div>
      )}
      <div role="group" aria-label="Zoom controls" {...stylex.props(focus.capsule, focus.hud, styles.dock, styles.zoomGroup)}>
        <IconButton size="small" label="Zoom out" title="Zoom out (Ctrl/Cmd + -)" disabled={zoom <= DESIGN_MIN_ZOOM} xstyle={styles.zoom} onClick={() => canvas.current?.zoomOut()}>
          <Minus size={12} />
        </IconButton>
        <DropdownMenu
          presentation="popover"
          placement="above"
          alignment="end"
          menuWidth={174}
          renderTrigger={(trigger) => (
            <ApexButton {...trigger} compact variant="quiet" label="Zoom presets" title="Zoom presets" xstyle={[focus.hudButton, styles.percent]}>
              {Math.round(zoom * 100)}%
            </ApexButton>
          )}
          items={[
            ...[50, 100, 200].map((percent) => ({ id: String(percent), label: `${percent}%`, onClick: () => canvas.current?.setZoom(percent / 100) })),
            { type: 'divider' },
            { id: 'all', label: 'Fit all', onClick: () => canvas.current?.fitAll() },
            { id: 'active', label: 'Fit active frame', isDisabled: !hasActiveFrame, onClick: () => canvas.current?.fitActiveFrame() },
          ]}
        />
        <IconButton size="small" label="Zoom in" title="Zoom in (Ctrl/Cmd + =)" disabled={zoom >= DESIGN_MAX_ZOOM} xstyle={styles.zoom} onClick={() => canvas.current?.zoomIn()}>
          <Plus size={12} />
        </IconButton>
      </div>
    </div>
  )
}

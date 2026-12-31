import * as stylex from '@stylexjs/stylex'
import { styles } from 'apex-ui/styles/right-dock.stylex'
import { AnimatePresence, motion } from 'motion/react'
import type { WheelEvent } from 'react'
import { createPortal } from 'react-dom'
import { useInstantMotion } from '../ContentMotion'
import { ArrowSquareOut, Columns, Layout, Rows } from '../icons'
import {
  getRightDockTabMeta,
  type RightDockDropZone,
  type RightDockSpecialistTabInfo,
  type RightDockTabId,
} from './rightDockTabs'

const DROP_ENTER_TRANSITION = { duration: 0.14, ease: [0.23, 1, 0.32, 1] as const }
const DROP_EXIT_TRANSITION = { duration: 0.1, ease: [0.2, 0, 0, 1] as const }

const DROP_ZONE_LABELS: Readonly<Record<RightDockDropZone, string>> = {
  center: 'Move Here',
  left: 'Split Left',
  right: 'Split Right',
  top: 'Split Up',
  bottom: 'Split Down',
}

const DOCK_EDGE_LABELS: Readonly<Record<'left' | 'right', string>> = {
  left: 'Dock Left',
  right: 'Dock Right',
}

const DROP_ZONE_STYLES = {
  center: styles.dropPreviewCenter,
  left: styles.dropPreviewLeft,
  right: styles.dropPreviewRight,
  top: styles.dropPreviewTop,
  bottom: styles.dropPreviewBottom,
} as const

const DOCK_EDGE_STYLES = {
  left: styles.dropPreviewDockLeft,
  right: styles.dropPreviewDockRight,
} as const

function DropZoneIcon({ zone, disabled }: { zone: RightDockDropZone; disabled: boolean }) {
  const iconStyle = stylex.props(styles.dropPreviewIcon, disabled && styles.dropPreviewIconDisabled)
  if (zone === 'left' || zone === 'right') {
    return <Columns size={13} {...iconStyle} aria-hidden="true" />
  }
  if (zone === 'top' || zone === 'bottom') {
    return <Rows size={13} {...iconStyle} aria-hidden="true" />
  }
  return <Layout size={13} {...iconStyle} aria-hidden="true" />
}

export interface RightDockDropOverlayProps {
  zone: RightDockDropZone | null
  variant?: 'pane' | 'dock-edge'
  disabled?: boolean
  disabledReason?: string
  label?: string
  instant?: boolean
}

export function RightDockDropOverlay({
  zone,
  variant = 'pane',
  disabled = false,
  disabledReason,
  label,
  instant: instantProp = false,
}: RightDockDropOverlayProps) {
  const reducedMotion = useInstantMotion()
  const instant = instantProp || reducedMotion
  const isDockEdge = variant === 'dock-edge' && (zone === 'left' || zone === 'right')
  const previewStyle = isDockEdge ? DOCK_EDGE_STYLES[zone] : zone ? DROP_ZONE_STYLES[zone] : null
  const defaultLabel = isDockEdge ? DOCK_EDGE_LABELS[zone] : zone ? DROP_ZONE_LABELS[zone] : ''

  return (
    <div {...stylex.props(styles.dropOverlay)} aria-hidden="true">
      <AnimatePresence initial={false}>
        {zone && previewStyle ? (
          <motion.div
            key={`${variant}-${zone}-${disabled ? 'disabled' : 'enabled'}`}
            data-drop-zone={zone}
            data-drop-variant={variant}
            data-drop-disabled={disabled ? 'true' : undefined}
            {...stylex.props(
              styles.dropPreview,
              previewStyle,
              disabled && styles.dropPreviewDisabled,
            )}
            initial={instant ? false : { opacity: 0, scale: 0.97 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={instant ? undefined : { opacity: 0, scale: 0.98, transition: DROP_EXIT_TRANSITION }}
            transition={instant ? { duration: 0 } : DROP_ENTER_TRANSITION}
          >
            <span
              {...stylex.props(
                styles.dropPreviewLabel,
                disabled && styles.dropPreviewLabelDisabled,
              )}
            >
              <DropZoneIcon zone={zone} disabled={disabled} />
              <span>{disabled ? (disabledReason ?? 'Split unavailable') : (label ?? defaultLabel)}</span>
            </span>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}

export interface RightDockDragGhostProps {
  active: boolean
  tab: RightDockTabId | null
  specialistTabs?: ReadonlyMap<RightDockTabId, RightDockSpecialistTabInfo>
  x: number
  y: number
  grabOffsetX: number
  headerBottom?: number
  disabled?: boolean
  dropHint?: string | null
  isDetach?: boolean
  instant?: boolean
  onWheel?(event: WheelEvent<HTMLDivElement>): void
}

export function RightDockDragGhost({
  active,
  tab,
  specialistTabs,
  x,
  y,
  grabOffsetX,
  headerBottom,
  disabled,
  dropHint,
  isDetach = false,
  instant: instantProp = false,
  onWheel,
}: RightDockDragGhostProps) {
  const reducedMotion = useInstantMotion()
  const instant = instantProp || reducedMotion

  if (typeof document === 'undefined' || !active || !tab) return null

  const meta = getRightDockTabMeta(tab, specialistTabs)
  const resolvedHint = dropHint ?? (isDetach ? 'Detach to Window' : null)
  // Keep the grab point aligned horizontally and leave the entire insertion line visible.
  // The fixed anchor's own dimensions (100%) account for the changing hint at window edges.
  const left = x - grabOffsetX
  const top = Math.max(y + 12, (headerBottom ?? 0) + 4)

  return createPortal(
    <>
      <div
        {...stylex.props(styles.dragCaptureBackdrop, disabled && styles.dragCaptureDisabled)}
        aria-hidden="true"
        onWheel={onWheel}
      />
      <div
        data-dock-drag-ghost={tab}
        {...stylex.props(styles.dragGhostAnchor)}
        aria-hidden="true"
        style={{
          transform: `translate3d(clamp(4px, ${left}px, 100vw - 100% - 4px), clamp(4px, ${top}px, 100vh - 100% - 4px), 0)`,
        }}
      >
        <motion.div
          {...stylex.props(styles.dragGhostChip, isDetach && styles.dragGhostChipDetach)}
          initial={instant ? false : { opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={instant ? { duration: 0 } : { duration: 0.12, ease: [0.23, 1, 0.32, 1] }}
        >
          <meta.Icon size={14} aria-hidden="true" />
          <span>{meta.label}</span>
          {resolvedHint ? (
            <span {...stylex.props(styles.dragGhostHint)}>
              {isDetach ? <ArrowSquareOut size={12} aria-hidden="true" /> : null}
              <span>{resolvedHint}</span>
            </span>
          ) : null}
        </motion.div>
      </div>
    </>,
    document.body,
  )
}

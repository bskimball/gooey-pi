import * as stylex from '@stylexjs/stylex'
import { MIN_COLUMN_PERCENT, MIN_ROW_PERCENT } from 'apex-core/right-dock-layout'
import { dockSashMarker, styles } from 'apex-ui/styles/right-dock.stylex'
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react'
import type { RightDockSplitAxis } from './rightDockTabs'

const KEYBOARD_STEP_PERCENT = 5
const KEYBOARD_LARGE_STEP_PERCENT = 10

export interface RightDockResizeHandleProps {
  /** 'x' separates side-by-side columns; 'y' separates vertically stacked rows. */
  axis: RightDockSplitAxis
  /** Current pair of percentage sizes summing to 100. */
  sizes: readonly [number, number]
  /** Container whose width (for 'x') or height (for 'y') maps pointer deltas to percentages. */
  containerRef: RefObject<HTMLElement | null>
  /** Live drag preview callback; does not commit layout state until pointerup. */
  onPreviewChange(sizes: [number, number] | null): void
  /** Committed resize callback invoked on pointerup or keyboard step. */
  onCommit(sizes: [number, number]): void
  /** Equalizes the pair back to 50/50 (double-click or Home/End). */
  onEqualize(): void
  /** Minimum percentage allowed for each side. */
  minPercent?: number
  label?: string
}

export function computePairPercentages(
  startSizes: readonly [number, number],
  deltaPercent: number,
  minPercent: number,
): [number, number] {
  const safeMin = Math.max(5, Math.min(45, minPercent))
  const total = startSizes[0] + startSizes[1]
  const baseFirst = total > 0 ? (startSizes[0] / total) * 100 : 50
  const nextFirst = Math.max(safeMin, Math.min(100 - safeMin, baseFirst + deltaPercent))
  const roundedFirst = Math.round(nextFirst * 100) / 100
  const roundedSecond = Math.round((100 - roundedFirst) * 100) / 100
  return [roundedFirst, roundedSecond]
}

export function RightDockResizeHandle({
  axis,
  sizes,
  containerRef,
  onPreviewChange,
  onCommit,
  onEqualize,
  minPercent,
  label,
}: RightDockResizeHandleProps) {
  const isColumnSash = axis === 'x'
  const floor = minPercent ?? (isColumnSash ? MIN_COLUMN_PERCENT : MIN_ROW_PERCENT)
  const ariaOrientation = isColumnSash ? 'vertical' : 'horizontal'
  const resizeBodyClass = isColumnSash ? 'is-resizing-vertical' : 'is-resizing-horizontal'
  const accessibleLabel = label ?? (isColumnSash ? 'Resize dock columns' : 'Resize dock rows')

  const [dragging, setDragging] = useState(false)
  const cleanupRef = useRef<(() => void) | null>(null)
  const previewRef = useRef(onPreviewChange)
  previewRef.current = onPreviewChange
  const commitRef = useRef(onCommit)
  commitRef.current = onCommit

  useEffect(() => () => cleanupRef.current?.(), [])

  const total = sizes[0] + sizes[1]
  const currentPercent = total > 0 ? Math.round((sizes[0] / total) * 100) : 50
  const minVal = Math.round(floor)
  const maxVal = Math.round(100 - floor)

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      onEqualize()
      return
    }

    const step = event.shiftKey ? KEYBOARD_LARGE_STEP_PERCENT : KEYBOARD_STEP_PERCENT
    let delta = 0
    if (isColumnSash && event.key === 'ArrowLeft') delta = -step
    else if (isColumnSash && event.key === 'ArrowRight') delta = step
    else if (!isColumnSash && event.key === 'ArrowUp') delta = -step
    else if (!isColumnSash && event.key === 'ArrowDown') delta = step
    else return

    event.preventDefault()
    const next = computePairPercentages(sizes, delta, floor)
    if (Math.abs(next[0] - sizes[0]) < 0.01) return
    onCommit(next)
  }

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const container = containerRef.current
    if (!container) return

    event.preventDefault()
    cleanupRef.current?.()

    const target = event.currentTarget
    const pointerId = event.pointerId
    const startCoord = isColumnSash ? event.clientX : event.clientY
    const startSizes: [number, number] = [sizes[0], sizes[1]]
    let latestSizes: [number, number] = startSizes
    let changed = false

    setDragging(true)
    target.dataset.resizing = 'true'
    document.body.classList.add(resizeBodyClass)
    if (typeof target.setPointerCapture === 'function') {
      try {
        target.setPointerCapture(pointerId)
      } catch {
        // Synthetic pointer events in tests may not have an active pointerId.
      }
    }

    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return
      moveEvent.preventDefault()
      const extent = isColumnSash ? container.clientWidth : container.clientHeight
      if (extent <= 0) return

      const currentCoord = isColumnSash ? moveEvent.clientX : moveEvent.clientY
      const deltaPercent = ((currentCoord - startCoord) / extent) * 100
      const next = computePairPercentages(startSizes, deltaPercent, floor)
      if (Math.abs(next[0] - latestSizes[0]) < 0.01) return

      latestSizes = next
      changed = Math.abs(next[0] - startSizes[0]) >= 0.01
      previewRef.current(next)
    }

    const finish = (finishEvent?: PointerEvent, commit = true) => {
      if (finishEvent && finishEvent.pointerId !== pointerId) return
      setDragging(false)
      delete target.dataset.resizing
      document.body.classList.remove('is-resizing-vertical', 'is-resizing-horizontal')
      if (typeof target.hasPointerCapture === 'function' && target.hasPointerCapture(pointerId)) {
        target.releasePointerCapture(pointerId)
      }
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      cleanupRef.current = null

      previewRef.current(null)
      if (commit && changed) {
        commitRef.current(latestSizes)
      }
    }

    const onUp = (upEvent: PointerEvent) => finish(upEvent, true)
    const onCancel = (cancelEvent: PointerEvent) => finish(cancelEvent, false)

    cleanupRef.current = () => finish(undefined, false)
    window.addEventListener('pointermove', onMove, { passive: false })
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
  }

  return (
    <div
      data-dock-resize-handle={axis}
      {...stylex.props(
        dockSashMarker,
        styles.sash,
        isColumnSash ? styles.sashColumn : styles.sashRow,
      )}
      role="separator"
      aria-label={accessibleLabel}
      aria-orientation={ariaOrientation}
      aria-valuemin={minVal}
      aria-valuemax={maxVal}
      aria-valuenow={currentPercent}
      tabIndex={0}
      title={`${accessibleLabel} · Double-click to equalize`}
      onDoubleClick={(event) => {
        event.preventDefault()
        onEqualize()
      }}
      onKeyDown={handleKeyDown}
      onPointerDown={handlePointerDown}
    >
      <span
        aria-hidden="true"
        {...stylex.props(
          styles.sashLine,
          isColumnSash ? styles.sashLineColumn : styles.sashLineRow,
          dragging && (isColumnSash ? styles.sashLineActiveColumn : styles.sashLineActiveRow),
        )}
      />
    </div>
  )
}

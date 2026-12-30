import {
  findRightDockPaneForTab,
  MAX_DOCK_COLUMNS,
  MAX_DOCK_ROWS,
  type RightDockLayout,
  type RightDockPane,
  type RightDockTabId,
} from 'apex-core/right-dock-layout'
import { assign, initialTransition, setup, transition } from 'xstate'
import type { RightDockDropZone } from './rightDockTabs'

export const DETACH_EDGE_MARGIN = 4
export const DRAG_THRESHOLD_PX = 6
export const DOCK_EDGE_BAND_PX = 24

export const SPLIT_X_NARROW_REASON = 'Needs a wider window or collapsed sidebar'
export const SPLIT_X_MAX_REASON = 'Max 2 columns'
export const SPLIT_Y_MAX_REASON = 'Max 2 rows per column'

export interface Rect {
  left: number
  top: number
  width: number
  height: number
}

export interface Point {
  x: number
  y: number
}

export type RightDockDropTarget =
  | { kind: 'detach-window' }
  | { kind: 'tabbar'; paneId: string; insertIndex: number; indicatorX: number }
  | {
      kind: 'dock-edge'
      edge: 'left' | 'right'
      disabled?: boolean
      disabledReason?: string
    }
  | {
      kind: 'pane'
      paneId: string
      zone: RightDockDropZone
      disabled?: boolean
      disabledReason?: string
    }

export interface RightDockPaneGeometry {
  paneId: string
  columnIndex: number
  columnRowCount: number
  bodyRect: Rect
  tabBarRect: Rect | null
  tabListRect?: Rect
  /** Full slots in display order, including close controls and the dimmed source tab. */
  tabRects: readonly { tab: RightDockTabId; rect: Rect }[]
}

export interface RightDockDropInput {
  pointer: Point
  panes: readonly RightDockPaneGeometry[]
  dockRect?: Rect
  totalDockedTabCount?: number
  columnCount: number
  canFitTwoColumns: boolean
  draggedTab: RightDockTabId
  sourcePaneId: string
  sourcePaneTabCount: number
  canDetachWindow: boolean
  viewport?: { width: number; height: number }
}

function contains(rect: Rect, point: Point): boolean {
  return (
    point.x >= rect.left &&
    point.x < rect.left + rect.width &&
    point.y >= rect.top &&
    point.y < rect.top + rect.height
  )
}

function tabBarTarget(
  { paneId, tabRects, tabListRect }: RightDockPaneGeometry,
  header: Rect,
  pointerX: number,
  draggedTab: RightDockTabId,
): RightDockDropTarget {
  const list = tabListRect && tabListRect.width > 0 ? tabListRect : null
  const left = list?.left ?? header.left
  const right = left + (list?.width ?? header.width)
  const x = Math.max(left, Math.min(right, pointerX))
  const next = tabRects.findIndex(({ rect }) => x < rect.left + rect.width / 2)
  const slot = next < 0 ? tabRects.length : next
  const before = tabRects[slot - 1]?.rect
  const after = tabRects[slot]?.rect
  // Center the final marker in the 4px gap between the strip and the add button.
  const endGap = list ? 2 : 0
  const gapX = before
    ? after
      ? (before.left + before.width + after.left) / 2
      : before.left + before.width + endGap
    : after?.left ?? list?.left ?? header.left + 8

  // The source still occupies its physical slot. MOVE_TAB indexes the tabs after removal.
  const source = tabRects.findIndex(({ tab }) => tab === draggedTab)
  return {
    kind: 'tabbar',
    paneId,
    insertIndex: source >= 0 && source < slot ? slot - 1 : slot,
    indicatorX: Math.max(left, Math.min(right + endGap, gapX)),
  }
}

/** Translate a gap in a merged header back to its pane and local post-removal index. */
export function resolveRightDockTabInsertion(
  layout: RightDockLayout,
  displayedPane: RightDockPane,
  draggedTab: RightDockTabId,
  insertIndex: number,
) {
  const source = findRightDockPaneForTab(layout, draggedTab)
  // Dropping back in place must preserve even a single-tab pane hidden by folding.
  if (source && displayedPane.tabs.indexOf(draggedTab) === insertIndex) {
    return { paneId: source.id, insertIndex: source.tabs.indexOf(draggedTab) }
  }
  const tabs = displayedPane.tabs.filter((tab) => tab !== draggedTab)
  const before = tabs[insertIndex - 1]
  const after = tabs[insertIndex]
  // At the boundary between two panes, keep the tab in its own pane if possible.
  const neighbor = before && source?.tabs.includes(before) ? before : after ?? before
  const target = neighbor && findRightDockPaneForTab(layout, neighbor)
  if (!target) return { paneId: displayedPane.id, insertIndex }
  return {
    paneId: target.id,
    insertIndex: tabs.slice(0, insertIndex).filter((tab) => target.tabs.includes(tab)).length,
  }
}

export function isPointerOutsideViewport(
  pointer: Point,
  viewport?: { width: number; height: number },
): boolean {
  const width = viewport?.width ?? globalThis.innerWidth
  const height = viewport?.height ?? globalThis.innerHeight
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return false
  }
  return (
    pointer.x <= DETACH_EDGE_MARGIN ||
    pointer.x >= width - DETACH_EDGE_MARGIN ||
    pointer.y <= DETACH_EDGE_MARGIN ||
    pointer.y >= height - DETACH_EDGE_MARGIN
  )
}

export function computeRightDockDropTarget(input: RightDockDropInput): RightDockDropTarget | null {
  const {
    pointer,
    panes,
    dockRect,
    totalDockedTabCount,
    columnCount,
    canFitTwoColumns,
    draggedTab,
    sourcePaneId,
    sourcePaneTabCount,
    canDetachWindow,
    viewport,
  } = input

  // Only detach when the pointer actually reaches or leaves the application viewport edges —
  // never merely for dragging left of the right dock over the anchored main session.
  if (canDetachWindow && isPointerOutsideViewport(pointer, viewport)) {
    return { kind: 'detach-window' }
  }

  for (const pane of panes) {
    if (pane.tabBarRect && contains(pane.tabBarRect, pointer)) {
      return tabBarTarget(pane, pane.tabBarRect, pointer.x, draggedTab)
    }
  }

  // Pine-style outer dock edge band: when the right dock already has multiple panes,
  // hovering near the far left or right edge snaps the dragged tab into a full-height column.
  if (
    dockRect &&
    panes.length > 1 &&
    (totalDockedTabCount ?? 2) > 1 &&
    contains(dockRect, pointer) &&
    dockRect.width > 0
  ) {
    const band = Math.min(DOCK_EDGE_BAND_PX, dockRect.width / 6)
    const distLeft = pointer.x - dockRect.left
    const distRight = dockRect.left + dockRect.width - pointer.x
    if (distLeft < band || distRight < band) {
      const edge: 'left' | 'right' = distLeft <= distRight ? 'left' : 'right'
      if (!canFitTwoColumns) {
        return { kind: 'dock-edge', edge, disabled: true, disabledReason: SPLIT_X_NARROW_REASON }
      }
      if (columnCount >= MAX_DOCK_COLUMNS) {
        return { kind: 'dock-edge', edge, disabled: true, disabledReason: SPLIT_X_MAX_REASON }
      }
      return { kind: 'dock-edge', edge }
    }
  }

  for (const pane of panes) {
    const { paneId, columnRowCount, bodyRect } = pane
    if (!contains(bodyRect, pointer)) continue

    const u = (pointer.x - bodyRect.left) / bodyRect.width
    const v = (pointer.y - bodyRect.top) / bodyRect.height
    const closest = Math.min(u, 1 - u, v, 1 - v)

    if (closest >= 0.25) {
      return { kind: 'pane', paneId, zone: 'center' }
    }

    // Cannot split a single-tab pane using its sole tab.
    if (sourcePaneId === paneId && sourcePaneTabCount <= 1) {
      return null
    }

    const zone: RightDockDropZone =
      closest === u ? 'left' : closest === 1 - u ? 'right' : closest === v ? 'top' : 'bottom'

    if (zone === 'left' || zone === 'right') {
      if (!canFitTwoColumns) {
        return {
          kind: 'pane',
          paneId,
          zone,
          disabled: true,
          disabledReason: SPLIT_X_NARROW_REASON,
        }
      }
      if (columnCount >= MAX_DOCK_COLUMNS) {
        return {
          kind: 'pane',
          paneId,
          zone,
          disabled: true,
          disabledReason: SPLIT_X_MAX_REASON,
        }
      }
    } else if (columnRowCount >= MAX_DOCK_ROWS) {
      return {
        kind: 'pane',
        paneId,
        zone,
        disabled: true,
        disabledReason: SPLIT_Y_MAX_REASON,
      }
    }

    return { kind: 'pane', paneId, zone }
  }

  return null
}

export interface RightDockDragContext {
  tab: RightDockTabId | null
  sourcePaneId: string | null
  pointerId: number
  grabOffsetX: number
  start: Point | null
  pointer: Point | null
  target: RightDockDropTarget | null
}

export type RightDockDragEvent =
  | {
      type: 'POINTER_DOWN'
      tab: RightDockTabId
      sourcePaneId: string
      pointer: Point
      pointerId?: number
      grabOffsetX?: number
    }
  | { type: 'POINTER_MOVE'; pointer: Point; target?: RightDockDropTarget | null }
  | { type: 'DROP' }
  | { type: 'CANCEL' }

const EMPTY_DRAG_CONTEXT: RightDockDragContext = {
  tab: null,
  sourcePaneId: null,
  pointerId: 0,
  grabOffsetX: 0,
  start: null,
  pointer: null,
  target: null,
}

export const rightDockDragMachine = setup({
  types: {
    context: {} as RightDockDragContext,
    events: {} as RightDockDragEvent,
  },
  actions: {
    track: assign(({ event }) =>
      event.type === 'POINTER_MOVE'
        ? { pointer: event.pointer, target: event.target ?? null }
        : {},
    ),
  },
}).createMachine({
  id: 'rightDockDrag',
  context: EMPTY_DRAG_CONTEXT,
  initial: 'idle',
  states: {
    idle: {
      entry: assign(() => EMPTY_DRAG_CONTEXT),
      on: {
        POINTER_DOWN: {
          target: 'pending',
          actions: assign(({ event }) => ({
            tab: event.tab,
            sourcePaneId: event.sourcePaneId,
            pointerId: event.pointerId ?? 0,
            grabOffsetX: event.grabOffsetX ?? 0,
            start: event.pointer,
            pointer: event.pointer,
            target: null,
          })),
        },
      },
    },
    pending: {
      on: {
        POINTER_MOVE: {
          guard: ({ context: { start }, event }) =>
            start !== null &&
            Math.hypot(event.pointer.x - start.x, event.pointer.y - start.y) >= DRAG_THRESHOLD_PX,
          target: 'dragging',
          actions: 'track',
        },
        CANCEL: 'idle',
        DROP: 'idle',
      },
    },
    dragging: {
      on: {
        POINTER_MOVE: { actions: 'track' },
        CANCEL: 'idle',
        DROP: 'idle',
      },
    },
  },
})

export const initialRightDockDrag = initialTransition(rightDockDragMachine)[0]

export function reduceRightDockDrag(
  state: typeof initialRightDockDrag,
  event: RightDockDragEvent,
) {
  return transition(rightDockDragMachine, state, event)[0]
}

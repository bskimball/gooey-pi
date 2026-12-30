import { MAX_DOCK_COLUMNS, MAX_DOCK_ROWS } from 'apex-core/right-dock-layout'
import { describe, expect, it } from 'vitest'
import {
  DETACH_EDGE_MARGIN,
  DRAG_THRESHOLD_PX,
  SPLIT_X_MAX_REASON,
  SPLIT_X_NARROW_REASON,
  SPLIT_Y_MAX_REASON,
  computeRightDockDropTarget,
  initialRightDockDrag,
  reduceRightDockDrag,
  type RightDockDropInput,
  type RightDockPaneGeometry,
} from '../../apps/desktop/src/components/right-dock/rightDockDragMachine'

const VIEWPORT = { width: 1440, height: 900 }

function makePane(overrides: Partial<RightDockPaneGeometry> = {}): RightDockPaneGeometry {
  return {
    paneId: 'dock-main',
    columnIndex: 0,
    columnRowCount: 1,
    bodyRect: { left: 960, top: 74, width: 480, height: 826 },
    tabBarRect: { left: 960, top: 40, width: 480, height: 34 },
    tabRects: [
      { tab: 'summary', rect: { left: 968, top: 44, width: 90, height: 26 } },
      { tab: 'browser', rect: { left: 1062, top: 44, width: 90, height: 26 } },
    ],
    ...overrides,
  }
}

function targetAt(x: number, y: number, pane = makePane(), overrides: Partial<RightDockDropInput> = {}) {
  return computeRightDockDropTarget({
    pointer: { x, y },
    panes: [pane],
    columnCount: 1,
    canFitTwoColumns: true,
    draggedTab: 'editor',
    sourcePaneId: 'dock-other',
    sourcePaneTabCount: 1,
    canDetachWindow: true,
    viewport: VIEWPORT,
    ...overrides,
  })
}

describe('rightDockDragMachine', () => {
  it('transitions idle -> pending -> dragging once pointer exceeds threshold, and resets on DROP/CANCEL', () => {
    expect(initialRightDockDrag.value).toBe('idle')

    const pending = reduceRightDockDrag(initialRightDockDrag, {
      type: 'POINTER_DOWN',
      tab: 'browser',
      sourcePaneId: 'dock-main',
      pointer: { x: 1000, y: 50 },
      pointerId: 17,
      grabOffsetX: 28.5,
    })
    expect(pending.value).toBe('pending')
    expect(pending.context.tab).toBe('browser')

    // Below threshold stays pending
    const stillPending = reduceRightDockDrag(pending, {
      type: 'POINTER_MOVE',
      pointer: { x: 1000 + DRAG_THRESHOLD_PX - 2, y: 50 },
      target: null,
    })
    expect(stillPending.value).toBe('pending')

    // At/above threshold enters dragging
    const dragging = reduceRightDockDrag(stillPending, {
      type: 'POINTER_MOVE',
      pointer: { x: 1000 + DRAG_THRESHOLD_PX + 2, y: 50 },
      target: { kind: 'pane', paneId: 'dock-main', zone: 'center' },
    })
    expect(dragging.value).toBe('dragging')
    expect(dragging.context).toMatchObject({ pointerId: 17, grabOffsetX: 28.5 })
    expect(dragging.context.target).toEqual({
      kind: 'pane',
      paneId: 'dock-main',
      zone: 'center',
    })

    const dropped = reduceRightDockDrag(dragging, { type: 'DROP' })
    expect(dropped.value).toBe('idle')
    expect(dropped.context.tab).toBeNull()
    expect(dropped.context).toEqual(initialRightDockDrag.context)

    const cancelled = reduceRightDockDrag(dragging, { type: 'CANCEL' })
    expect(cancelled.value).toBe('idle')
    expect(cancelled.context.target).toBeNull()
    expect(cancelled.context).toEqual(initialRightDockDrag.context)
  })
})

describe('computeRightDockDropTarget', () => {
  it('uses full chip midpoints and centers the marker in the measured gap in viewport coordinates', () => {
    const pane = makePane({
      tabListRect: { left: 968, top: 40, width: 205, height: 33 },
      tabRects: [
        { tab: 'summary', rect: { left: 968, top: 40, width: 122, height: 33 } },
        { tab: 'browser', rect: { left: 1093, top: 40, width: 80, height: 33 } },
      ],
    })
    for (const [x, insertIndex, indicatorX] of [
      [961, 0, 968], [1028.99, 0, 968], [1029, 1, 1091.5],
      [1091.5, 1, 1091.5], [1132.99, 1, 1091.5], [1133, 2, 1175], [1360, 2, 1175],
    ] as const) {
      expect(targetAt(x, 55, pane)).toEqual({ kind: 'tabbar', paneId: pane.paneId, insertIndex, indicatorX })
    }
  })

  it('keeps scrolled tab slots in the index and constrains the marker to the visible strip', () => {
    const pane = makePane({ tabListRect: { left: 1000, top: 40, width: 120, height: 33 } })
    expect(targetAt(970, 55, pane)).toMatchObject({ insertIndex: 0, indicatorX: 1000 })
    expect(targetAt(1062, 55, pane)).toMatchObject({ insertIndex: 1, indicatorX: 1060 })
    expect(targetAt(1300, 55, pane)).toMatchObject({ insertIndex: 2, indicatorX: 1122 })
    const clipped = makePane({ tabListRect: { left: 1020, top: 40, width: 70, height: 33 } })
    expect(targetAt(970, 55, clipped)).toMatchObject({ insertIndex: 1, indicatorX: 1060 })
    expect(targetAt(1300, 55, clipped)).toMatchObject({ insertIndex: 1, indicatorX: 1060 })
  })

  it('shows the physical gap on either side of a dragged chip while indexing the remaining tabs', () => {
    const pane = makePane({
      tabRects: [
        ...makePane().tabRects,
        { tab: 'files', rect: { left: 1154, top: 44, width: 100, height: 26 } },
      ],
    })
    for (const [x, insertIndex, indicatorX] of [
      [990, 0, 968], [1090, 1, 1060], [1107, 1, 1153], [1199, 1, 1153], [1204, 2, 1254],
    ] as const) {
      expect(targetAt(x, 55, pane, { draggedTab: 'browser', sourcePaneId: pane.paneId, sourcePaneTabCount: 3 }))
        .toEqual({ kind: 'tabbar', paneId: pane.paneId, insertIndex, indicatorX })
    }
  })

  it('uses the body for the quarter boundaries, including the first pixel below the header', () => {
    const pane = makePane({
      tabBarRect: { left: 964, top: 40, width: 392, height: 36 },
      bodyRect: { left: 964, top: 76, width: 392, height: 200 },
    })
    expect(targetAt(1160, 75.99, pane)).toMatchObject({ kind: 'tabbar' })
    for (const [x, y, zone] of [
      [1160, 76, 'top'], [1160, 125.99, 'top'], [1160, 126, 'center'],
      [1160, 226, 'center'], [1160, 226.01, 'bottom'], [1160, 275.99, 'bottom'],
      [1061.99, 150, 'left'], [1062, 150, 'center'], [1258, 150, 'center'], [1258.01, 150, 'right'],
      [1042.4, 110, 'top'], [1042.4, 120, 'left'],
    ] as const) {
      expect(targetAt(x, y, pane)).toEqual({ kind: 'pane', paneId: pane.paneId, zone })
    }
    expect(targetAt(1160, 276, pane)).toBeNull()
    expect(targetAt(1200, 280)).toMatchObject({ zone: 'top' })
    expect(targetAt(1200, 280.5)).toMatchObject({ zone: 'center' })
  })

  it('NEVER detaches merely for dragging left of the right dock over the main session', () => {
    const pane = makePane()
    // 24px and 400px left of the right dock (over the anchored Main Session), well inside viewport
    for (const x of [936, 700, 300, 20]) {
      const target = computeRightDockDropTarget({
        pointer: { x, y: 400 },
        panes: [pane],
        columnCount: 1,
        canFitTwoColumns: true,
        draggedTab: 'browser',
        sourcePaneId: 'dock-main',
        sourcePaneTabCount: 2,
        canDetachWindow: true,
        viewport: VIEWPORT,
      })
      expect(target).toBeNull()
    }
  })

  it('detaches ONLY when pointer reaches or leaves the application window viewport edges', () => {
    const pane = makePane()
    const edgePoints = [
      { x: DETACH_EDGE_MARGIN, y: 300 },
      { x: 0, y: 300 },
      { x: VIEWPORT.width - DETACH_EDGE_MARGIN, y: 300 },
      { x: VIEWPORT.width + 10, y: 300 },
      { x: 700, y: DETACH_EDGE_MARGIN },
      { x: 700, y: VIEWPORT.height - DETACH_EDGE_MARGIN },
    ]

    for (const pointer of edgePoints) {
      const target = computeRightDockDropTarget({
        pointer,
        panes: [pane],
        columnCount: 1,
        canFitTwoColumns: true,
        draggedTab: 'browser',
        sourcePaneId: 'dock-main',
        sourcePaneTabCount: 2,
        canDetachWindow: true,
        viewport: VIEWPORT,
      })
      expect(target).toEqual({ kind: 'detach-window' })
    }

    // Respects canDetachWindow = false
    expect(
      computeRightDockDropTarget({
        pointer: { x: 0, y: 300 },
        panes: [pane],
        columnCount: 1,
        canFitTwoColumns: true,
        draggedTab: 'browser',
        sourcePaneId: 'dock-main',
        sourcePaneTabCount: 2,
        canDetachWindow: false,
        viewport: VIEWPORT,
      }),
    ).toBeNull()
  })

  it('resolves all 5 pane drop zones (center, left, right, top, bottom)', () => {
    const pane = makePane()
    const base = {
      panes: [pane],
      columnCount: 1,
      canFitTwoColumns: true,
      draggedTab: 'browser' as const,
      sourcePaneId: 'dock-main',
      sourcePaneTabCount: 2,
      canDetachWindow: true,
      viewport: VIEWPORT,
    }

    expect(computeRightDockDropTarget({ ...base, pointer: { x: 1200, y: 470 } })).toEqual({
      kind: 'pane',
      paneId: 'dock-main',
      zone: 'center',
    })
    expect(computeRightDockDropTarget({ ...base, pointer: { x: 980, y: 470 } })).toEqual({
      kind: 'pane',
      paneId: 'dock-main',
      zone: 'left',
    })
    expect(computeRightDockDropTarget({ ...base, pointer: { x: 1420, y: 470 } })).toEqual({
      kind: 'pane',
      paneId: 'dock-main',
      zone: 'right',
    })
    expect(computeRightDockDropTarget({ ...base, pointer: { x: 1200, y: 95 } })).toEqual({
      kind: 'pane',
      paneId: 'dock-main',
      zone: 'top',
    })
    expect(computeRightDockDropTarget({ ...base, pointer: { x: 1200, y: 860 } })).toEqual({
      kind: 'pane',
      paneId: 'dock-main',
      zone: 'bottom',
    })
  })

  it('disables left/right zones when narrow or already at MAX_DOCK_COLUMNS, and disables top/bottom at MAX_DOCK_ROWS', () => {
    const pane = makePane()

    const narrow = computeRightDockDropTarget({
      pointer: { x: 1420, y: 470 },
      panes: [pane],
      columnCount: 1,
      canFitTwoColumns: false,
      draggedTab: 'browser',
      sourcePaneId: 'dock-main',
      sourcePaneTabCount: 2,
      canDetachWindow: true,
      viewport: VIEWPORT,
    })
    expect(narrow).toEqual({
      kind: 'pane',
      paneId: 'dock-main',
      zone: 'right',
      disabled: true,
      disabledReason: SPLIT_X_NARROW_REASON,
    })

    const maxCols = computeRightDockDropTarget({
      pointer: { x: 980, y: 470 },
      panes: [pane],
      columnCount: MAX_DOCK_COLUMNS,
      canFitTwoColumns: true,
      draggedTab: 'browser',
      sourcePaneId: 'dock-main',
      sourcePaneTabCount: 2,
      canDetachWindow: true,
      viewport: VIEWPORT,
    })
    expect(maxCols).toEqual({
      kind: 'pane',
      paneId: 'dock-main',
      zone: 'left',
      disabled: true,
      disabledReason: SPLIT_X_MAX_REASON,
    })

    const maxRows = computeRightDockDropTarget({
      pointer: { x: 1200, y: 860 },
      panes: [makePane({ columnRowCount: MAX_DOCK_ROWS })],
      columnCount: 1,
      canFitTwoColumns: true,
      draggedTab: 'browser',
      sourcePaneId: 'dock-main',
      sourcePaneTabCount: 2,
      canDetachWindow: true,
      viewport: VIEWPORT,
    })
    expect(maxRows).toEqual({
      kind: 'pane',
      paneId: 'dock-main',
      zone: 'bottom',
      disabled: true,
      disabledReason: SPLIT_Y_MAX_REASON,
    })
  })

  it('prevents edge-splitting a single-tab pane onto itself and computes tabbar insertion index', () => {
    const pane = makePane()

    // Single-tab pane edge drop returns null
    expect(
      computeRightDockDropTarget({
        pointer: { x: 1420, y: 470 },
        panes: [pane],
        columnCount: 1,
        canFitTwoColumns: true,
        draggedTab: 'summary',
        sourcePaneId: 'dock-main',
        sourcePaneTabCount: 1,
        canDetachWindow: true,
        viewport: VIEWPORT,
      }),
    ).toBeNull()

    // Tabbar insertion before 'summary' when dragging 'browser'
    expect(
      computeRightDockDropTarget({
        pointer: { x: 980, y: 52 },
        panes: [pane],
        columnCount: 1,
        canFitTwoColumns: true,
        draggedTab: 'browser',
        sourcePaneId: 'dock-main',
        sourcePaneTabCount: 2,
        canDetachWindow: true,
        viewport: VIEWPORT,
      }),
    ).toEqual({
      kind: 'tabbar',
      paneId: 'dock-main',
      insertIndex: 0,
      indicatorX: 968,
    })
  })

  it('activates full-dock outer edge drop zones across multi-pane docks and respects narrow/column limits', () => {
    const dockRect = { left: 960, top: 40, width: 480, height: 860 }
    const topPane = makePane({
      paneId: 'dock-top',
      columnRowCount: 2,
      tabBarRect: { left: 960, top: 40, width: 480, height: 34 },
      bodyRect: { left: 960, top: 74, width: 480, height: 396 },
    })
    const bottomPane = makePane({
      paneId: 'dock-bottom',
      columnRowCount: 2,
      tabBarRect: { left: 960, top: 470, width: 480, height: 34 },
      bodyRect: { left: 960, top: 504, width: 480, height: 396 },
    })

    // Dragging bottom row's sole tab to the far right dock edge snaps to a full-height right column.
    expect(
      computeRightDockDropTarget({
        pointer: { x: 1428, y: 650 },
        panes: [topPane, bottomPane],
        dockRect,
        totalDockedTabCount: 2,
        columnCount: 1,
        canFitTwoColumns: true,
        draggedTab: 'terminal',
        sourcePaneId: 'dock-bottom',
        sourcePaneTabCount: 1,
        canDetachWindow: true,
        viewport: VIEWPORT,
      }),
    ).toEqual({ kind: 'dock-edge', edge: 'right' })

    // Far left edge triggers 'left' dock-edge.
    expect(
      computeRightDockDropTarget({
        pointer: { x: 970, y: 240 },
        panes: [topPane, bottomPane],
        dockRect,
        totalDockedTabCount: 2,
        columnCount: 1,
        canFitTwoColumns: true,
        draggedTab: 'terminal',
        sourcePaneId: 'dock-bottom',
        sourcePaneTabCount: 1,
        canDetachWindow: true,
        viewport: VIEWPORT,
      }),
    ).toEqual({ kind: 'dock-edge', edge: 'left' })

    // When narrow, dock-edge reports the narrow-window disabled reason.
    expect(
      computeRightDockDropTarget({
        pointer: { x: 1428, y: 650 },
        panes: [topPane, bottomPane],
        dockRect,
        totalDockedTabCount: 2,
        columnCount: 1,
        canFitTwoColumns: false,
        draggedTab: 'terminal',
        sourcePaneId: 'dock-bottom',
        sourcePaneTabCount: 1,
        canDetachWindow: true,
        viewport: VIEWPORT,
      }),
    ).toEqual({
      kind: 'dock-edge',
      edge: 'right',
      disabled: true,
      disabledReason: SPLIT_X_NARROW_REASON,
    })
  })
})

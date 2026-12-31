import * as stylex from '@stylexjs/stylex'
import {
  MAX_DOCK_COLUMNS,
  MAX_DOCK_ROWS,
  RIGHT_DOCK_TAB_IDS,
  findRightDockPane,
  findRightDockPaneForTab,
  foldRightDockColumns,
  isRightDockTabId,
  isSpecialistDockTabId,
  listRightDockPanes,
  listRightDockTabs,
  type RightDockColumn,
  type RightDockLayout as RightDockLayoutState,
  type RightDockPane,
  type RightDockTabId,
} from 'apex-core/right-dock-layout'
import { styles } from 'apex-ui/styles/right-dock.stylex'
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import type { BrowserFocusControls } from '../BrowserFocus'
import { RightDockDragGhost, RightDockDropOverlay } from './RightDockDropOverlay'
import { RightDockResizeHandle } from './RightDockResizeHandle'
import { RightDockTabBar } from './RightDockTabBar'
import {
  computeRightDockDropTarget,
  initialRightDockDrag,
  reduceRightDockDrag,
  resolveRightDockTabInsertion,
  type Rect,
  type RightDockDropTarget,
  type RightDockPaneGeometry,
} from './rightDockDragMachine'
import type { RightDockSpecialistTabInfo, RightDockSplitAxis } from './rightDockTabs'

const EMPTY_DETACHED_TABS: readonly RightDockTabId[] = []
const EMPTY_COUNTS: Partial<Record<RightDockTabId, number>> = {}
const FALLBACK_HIDDEN_RECT: Rect = { top: 34, left: 0, width: 360, height: 480 }

export interface RightDockTabRenderContext {
  visible: boolean
  paneId: string | null
  rect: Rect | null
  browserFocusActive: boolean
}

export interface RightDockLayoutProps {
  layout: RightDockLayoutState
  mountedTabs: ReadonlySet<RightDockTabId>
  detachedTabs?: readonly RightDockTabId[]
  counts?: Partial<Record<RightDockTabId, number>>
  specialistTabs?: ReadonlyMap<RightDockTabId, RightDockSpecialistTabInfo>
  browserActive?: boolean
  browserFocus?: BrowserFocusControls
  /** False when the window is too narrow for 2 side-by-side columns; folds col 2 into col 1 without mutating persisted layout. */
  canFitTwoColumns?: boolean
  /** False when the right dock drawer is collapsed; keeps all hosts mounted and hidden without reparenting. */
  dockVisible?: boolean
  instant?: boolean
  renderTab(tab: RightDockTabId, ctx: RightDockTabRenderContext): ReactNode
  onSelectTab(tab: RightDockTabId, paneId: string): void
  onCloseTab(tab: RightDockTabId, paneId: string): void
  onCloseOtherTabs(paneId: string, keepTab: RightDockTabId): void
  onAddTab(tab: RightDockTabId, paneId: string): void
  onMoveTab(tab: RightDockTabId, targetPaneId: string, targetIndex?: number): void
  onSplitPane(
    paneId: string,
    axis: RightDockSplitAxis,
    options?: { position?: 'before' | 'after'; tab?: RightDockTabId; moveTab?: RightDockTabId },
  ): void
  onSplitDockEdge?(edge: 'left' | 'right', moveTab: RightDockTabId): void
  onResizeColumns(sizes: [number, number]): void
  onResizeRows(columnId: string, sizes: [number, number]): void
  onEqualizePanes(): void
  onFocusPane(paneId: string): void
  onToggleMaximizePane(paneId: string): void
  onClosePane(paneId: string): void
  onPromoteEphemeralPane?(paneId: string): void
  onDetachTab?(tab: RightDockTabId): void
  onRedockSpecialistToHub?(specialistId: string): void
}

function toRect(domRect: DOMRect): Rect {
  return {
    left: domRect.left,
    top: domRect.top,
    width: domRect.width,
    height: domRect.height,
  }
}

function sameRectMap(a: Readonly<Record<string, Rect>>, b: Readonly<Record<string, Rect>>): boolean {
  const aKeys = Object.keys(a)
  const bKeys = Object.keys(b)
  if (aKeys.length !== bKeys.length) return false
  for (const key of aKeys) {
    const ar = a[key]
    const br = b[key]
    if (!ar || !br) return false
    if (
      Math.abs(ar.left - br.left) >= 0.5 ||
      Math.abs(ar.top - br.top) >= 0.5 ||
      Math.abs(ar.width - br.width) >= 0.5 ||
      Math.abs(ar.height - br.height) >= 0.5
    ) {
      return false
    }
  }
  return true
}

function dropHintForTarget(target: RightDockDropTarget | null): string | null {
  if (!target) return null
  if (target.kind === 'detach-window') return 'Detach to Window'
  if (target.kind === 'tabbar') return 'Insert in Tab Bar'
  if (target.disabled) return target.disabledReason ?? 'Split unavailable'
  if (target.kind === 'dock-edge') return target.edge === 'left' ? 'Dock Left' : 'Dock Right'
  switch (target.zone) {
    case 'center':
      return 'Move Here'
    case 'left':
      return 'Split Left'
    case 'right':
      return 'Split Right'
    case 'top':
      return 'Split Up'
    case 'bottom':
      return 'Split Down'
  }
}

export const RightDockLayout = memo(function RightDockLayout({
  layout,
  mountedTabs,
  detachedTabs = EMPTY_DETACHED_TABS,
  counts = EMPTY_COUNTS,
  specialistTabs,
  browserActive = false,
  browserFocus,
  canFitTwoColumns = true,
  dockVisible = true,
  instant = false,
  renderTab,
  onSelectTab,
  onCloseTab,
  onCloseOtherTabs,
  onAddTab,
  onMoveTab,
  onSplitPane,
  onSplitDockEdge,
  onResizeColumns,
  onResizeRows,
  onEqualizePanes,
  onFocusPane,
  onToggleMaximizePane,
  onClosePane,
  onPromoteEphemeralPane,
  onDetachTab,
  onRedockSpecialistToHub,
}: RightDockLayoutProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const columnRefs = useRef<Map<string, HTMLDivElement>>(new Map())
  const headerNodesRef = useRef<Map<string, HTMLDivElement>>(new Map())
  const bodyNodesRef = useRef<Map<string, HTMLDivElement>>(new Map())
  const lastRectByTabRef = useRef<Partial<Record<RightDockTabId, Rect>>>({})

  const [bodyRects, setBodyRects] = useState<Record<string, Rect>>({})
  const [previewColumnSizes, setPreviewColumnSizes] = useState<[number, number] | null>(null)
  const [previewRowSizes, setPreviewRowSizes] = useState<Record<string, [number, number] | null>>({})
  const [dragState, setDragState] = useState(initialRightDockDrag)
  const dragStateRef = useRef(dragState)
  dragStateRef.current = dragState

  const allSourcePanes = useMemo(() => listRightDockPanes(layout), [layout])
  const maximizedPane = useMemo(
    () => (layout.maximizedPaneId ? findRightDockPane(layout, layout.maximizedPaneId) ?? null : null),
    [layout],
  )

  const isFolded = !maximizedPane && !canFitTwoColumns && layout.columns.length > 1
  const displayLayout = useMemo<RightDockLayoutState>(() => {
    if (maximizedPane) {
      return {
        version: 1,
        activePaneId: maximizedPane.id,
        maximizedPaneId: maximizedPane.id,
        columns: [
          {
            id: `maximized-${maximizedPane.id}`,
            size: 100,
            rows: [{ size: 100, pane: maximizedPane }],
          },
        ],
      }
    }
    return isFolded ? foldRightDockColumns(layout) : layout
  }, [isFolded, layout, maximizedPane])

  const visiblePanes = useMemo(() => listRightDockPanes(displayLayout), [displayLayout])
  const detachedSet = useMemo(() => new Set(detachedTabs), [detachedTabs])
  const browserFocusActive = Boolean(browserFocus?.active) && !detachedSet.has('browser')

  // Fixed canonical order from RIGHT_DOCK_TAB_IDS followed by sorted dynamic specialist tabs
  // guarantees React NEVER reorders already-mounted tool hosts across layout changes.
  const tabsToRender = useMemo(() => {
    const staticTabs = RIGHT_DOCK_TAB_IDS.filter((tab) => mountedTabs.has(tab) && !detachedSet.has(tab))
    const dynamicTabs = [...mountedTabs]
      .filter((tab) => isSpecialistDockTabId(tab) && !detachedSet.has(tab))
      .sort()
    return [...staticTabs, ...dynamicTabs]
  }, [mountedTabs, detachedSet])

  const activeTabToPane = useMemo(() => {
    const map = new Map<RightDockTabId, RightDockPane>()
    for (const pane of visiblePanes) {
      if (!detachedSet.has(pane.activeTab)) {
        map.set(pane.activeTab, pane)
      }
    }
    return map
  }, [visiblePanes, detachedSet])

  const measureAll = useCallback(() => {
    const root = rootRef.current
    if (!root) return
    const rootRect = root.getBoundingClientRect()
    const nextBodies: Record<string, Rect> = {}

    for (const pane of visiblePanes) {
      const bodyNode = bodyNodesRef.current.get(pane.id)
      if (bodyNode) {
        const rect = bodyNode.getBoundingClientRect()
        nextBodies[pane.id] = {
          left: rect.left - rootRect.left - root.clientLeft,
          top: rect.top - rootRect.top - root.clientTop,
          width: rect.width,
          height: rect.height,
        }
      }
    }

    setBodyRects((prev) => (sameRectMap(prev, nextBodies) ? prev : nextBodies))
  }, [visiblePanes])

  useLayoutEffect(() => {
    measureAll()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      measureAll()
    })
    if (rootRef.current) observer.observe(rootRef.current)
    for (const pane of visiblePanes) {
      const bodyNode = bodyNodesRef.current.get(pane.id)
      if (bodyNode) observer.observe(bodyNode)
    }
    return () => observer.disconnect()
  }, [
    measureAll,
    visiblePanes,
    previewColumnSizes,
    previewRowSizes,
    canFitTwoColumns,
    dockVisible,
    browserFocusActive,
  ])

  // Record last valid non-zero rect for each active tab so hidden tabs retain sane dimensions.
  for (const [tab, pane] of activeTabToPane) {
    const measured = bodyRects[pane.id]
    if (measured && measured.width > 0 && measured.height > 0) {
      lastRectByTabRef.current[tab] = measured
    }
  }

  const resolveActualPaneId = useCallback(
    (tab: RightDockTabId, fallbackPaneId: string) => {
      if (!isFolded) return fallbackPaneId
      return findRightDockPaneForTab(layout, tab)?.id ?? fallbackPaneId
    },
    [isFolded, layout],
  )

  // Drag-and-drop geometry snapshot + global pointer/escape/blur/visibility lifecycle
  const computeDropTarget = useCallback(
    (clientX: number, clientY: number, draggedTab: RightDockTabId, sourcePaneId: string) => {
      const paneGeometries: RightDockPaneGeometry[] = []
      displayLayout.columns.forEach((column, columnIndex) => {
        for (const row of column.rows) {
          const bodyNode = bodyNodesRef.current.get(row.pane.id)
          if (!bodyNode) continue
          const headerNode = headerNodesRef.current.get(row.pane.id) ?? null
          const tabList = headerNode?.querySelector<HTMLElement>('[role="tablist"]')
          const tabRects: { tab: RightDockTabId; rect: Rect }[] = []
          // Client rects include the list's scroll offset and the entire chip, including Close.
          tabList?.querySelectorAll<HTMLElement>('[data-dock-tab-slot]').forEach((slot) => {
            const tab = slot.dataset.dockTabSlot
            if (isRightDockTabId(tab)) tabRects.push({ tab, rect: toRect(slot.getBoundingClientRect()) })
          })
          paneGeometries.push({
            paneId: row.pane.id,
            columnIndex,
            columnRowCount: column.rows.length,
            bodyRect: toRect(bodyNode.getBoundingClientRect()),
            tabBarRect: headerNode ? toRect(headerNode.getBoundingClientRect()) : null,
            tabListRect: tabList ? toRect(tabList.getBoundingClientRect()) : undefined,
            tabRects,
          })
        }
      })

      const sourcePane = findRightDockPane(layout, sourcePaneId)
      const dockRect = gridRef.current ? toRect(gridRef.current.getBoundingClientRect()) : undefined
      return computeRightDockDropTarget({
        pointer: { x: clientX, y: clientY },
        panes: paneGeometries,
        dockRect,
        totalDockedTabCount: listRightDockTabs(layout).length,
        columnCount: layout.columns.length,
        canFitTwoColumns,
        draggedTab,
        sourcePaneId,
        sourcePaneTabCount: sourcePane?.tabs.length ?? 1,
        canDetachWindow: Boolean(onDetachTab),
      })
    },
    [canFitTwoColumns, displayLayout, layout, onDetachTab],
  )

  const dispatchDrag = useCallback((event: Parameters<typeof reduceRightDockDrag>[1]) => {
    const next = reduceRightDockDrag(dragStateRef.current, event)
    dragStateRef.current = next
    setDragState(next)
    return next
  }, [])

  const isDragActive = dragState.matches('pending') || dragState.matches('dragging')

  useEffect(() => {
    if (!isDragActive) return

    const grid = gridRef.current
    const { pointerId } = dragStateRef.current.context
    const track = (x: number, y: number) => {
      const { tab, sourcePaneId } = dragStateRef.current.context
      if (!tab || !sourcePaneId) return
      dispatchDrag({
        type: 'POINTER_MOVE',
        pointer: { x, y },
        target: computeDropTarget(x, y, tab, sourcePaneId),
      })
    }

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerId === pointerId) track(event.clientX, event.clientY)
    }

    const refreshTarget = () => {
      const { pointer } = dragStateRef.current.context
      if (pointer && dragStateRef.current.matches('dragging')) track(pointer.x, pointer.y)
    }

    const onPointerUp = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return
      const current = dragStateRef.current
      const wasDragging = current.matches('dragging')
      const draggedTab = current.context.tab
      const sourcePaneId = current.context.sourcePaneId
      const target =
        wasDragging && draggedTab && sourcePaneId
          ? computeDropTarget(event.clientX, event.clientY, draggedTab, sourcePaneId)
          : null

      dispatchDrag({ type: 'DROP' })
      if (!wasDragging || !draggedTab || !target) return

      if (target.kind === 'detach-window') {
        onDetachTab?.(draggedTab)
        return
      }
      if (target.kind === 'dock-edge') {
        if (target.disabled) return
        if (onSplitDockEdge) {
          onSplitDockEdge(target.edge, draggedTab)
        } else {
          const fallbackPaneId = displayLayout.columns[0]?.rows[0]?.pane.id
          if (fallbackPaneId) {
            onSplitPane(fallbackPaneId, 'x', {
              position: target.edge === 'left' ? 'before' : 'after',
              moveTab: draggedTab,
            })
          }
        }
        return
      }
      const foldedPane = isFolded ? findRightDockPane(displayLayout, target.paneId) : undefined
      if (target.kind === 'tabbar') {
        const slot = foldedPane
          ? resolveRightDockTabInsertion(layout, foldedPane, draggedTab, target.insertIndex)
          : target
        onMoveTab(draggedTab, slot.paneId, slot.insertIndex)
        return
      }
      if (target.kind === 'pane') {
        if (target.disabled) return
        if (target.zone === 'center') {
          const destination = foldedPane ? resolveActualPaneId(foldedPane.activeTab, target.paneId) : target.paneId
          onMoveTab(draggedTab, destination)
          return
        }
        const axis: RightDockSplitAxis =
          target.zone === 'left' || target.zone === 'right' ? 'x' : 'y'
        const position = target.zone === 'left' || target.zone === 'top' ? 'before' : 'after'
        onSplitPane(target.paneId, axis, { position, moveTab: draggedTab })
      }
    }

    const cancelDrag = () => {
      dispatchDrag({ type: 'CANCEL' })
    }

    const onPointerCancel = (event: PointerEvent) => {
      if (event.pointerId === pointerId) cancelDrag()
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        cancelDrag()
      }
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') cancelDrag()
    }

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    grid?.addEventListener('scroll', refreshTarget, true)
    window.addEventListener('resize', refreshTarget)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', cancelDrag)
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      grid?.removeEventListener('scroll', refreshTarget, true)
      window.removeEventListener('resize', refreshTarget)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', cancelDrag)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [computeDropTarget, dispatchDrag, displayLayout, isDragActive, isFolded, layout, onDetachTab, onMoveTab, onSplitDockEdge, onSplitPane, resolveActualPaneId])

  const handleTabPointerDown = useCallback(
    (tab: RightDockTabId, paneId: string, event: ReactPointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0 || browserFocusActive || !dragStateRef.current.matches('idle')) return
      const slot = event.currentTarget.closest('[data-dock-tab-slot]') ?? event.currentTarget
      dispatchDrag({
        type: 'POINTER_DOWN',
        tab,
        sourcePaneId: resolveActualPaneId(tab, paneId),
        pointerId: event.pointerId,
        grabOffsetX: event.clientX - slot.getBoundingClientRect().left,
        pointer: { x: event.clientX, y: event.clientY },
      })
    },
    [browserFocusActive, dispatchDrag, resolveActualPaneId],
  )

  const isDragging = dragState.matches('dragging')
  const draggedTab = isDragging ? dragState.context.tab : null
  const dropTarget = isDragging ? dragState.context.target : null
  const dropHeader = dropTarget?.kind === 'tabbar' ? headerNodesRef.current.get(dropTarget.paneId) : null
  const dropHeaderRect = dropHeader?.getBoundingClientRect()

  const renderPane = (pane: RightDockPane, column: RightDockColumn) => {
    const isThisMaximized = Boolean(maximizedPane && maximizedPane.id === pane.id)
    const isActivePane =
      displayLayout.activePaneId === pane.id ||
      (isFolded && pane.tabs.some((tab) => findRightDockPaneForTab(layout, tab)?.id === layout.activePaneId))
    const canSplitX = canFitTwoColumns && layout.columns.length < MAX_DOCK_COLUMNS && !isThisMaximized
    const canSplitY = column.rows.length < MAX_DOCK_ROWS && !isThisMaximized
    const openInOtherPanes = allSourcePanes
      .filter((other) => other.id !== pane.id)
      .flatMap((other) => other.tabs)
      .filter((tab) => !pane.tabs.includes(tab))

    // When maximized, preserve the Restore control by reporting the underlying multi-pane count.
    const tabBarPaneCount = isThisMaximized
      ? Math.max(2, allSourcePanes.length)
      : visiblePanes.length

    // The absolute indicator's origin is the header padding box, outside the scrolling list.
    const tabDropIndicatorX =
      dropTarget?.kind === 'tabbar' && dropTarget.paneId === pane.id && dropHeader && dropHeaderRect
        ? dropTarget.indicatorX - dropHeaderRect.left - dropHeader.clientLeft
        : null

    return (
      <div
        key={pane.id}
        data-dock-pane={pane.id}
        data-dock-pane-active={isActivePane ? 'true' : undefined}
        {...stylex.props(
          styles.pane,
          tabBarPaneCount > 1 && isActivePane && styles.paneActiveMulti,
        )}
      >
        <RightDockTabBar
          pane={pane}
          isActivePane={isActivePane}
          isMaximized={isThisMaximized}
          visiblePaneCount={tabBarPaneCount}
          canSplitX={canSplitX}
          canFitTwoColumns={canFitTwoColumns}
          canSplitY={canSplitY}
          canClosePane={allSourcePanes.length > 1 && !isThisMaximized}
          canCloseTab={() => true}
          detachedTabs={detachedTabs}
          openInOtherPanes={openInOtherPanes}
          counts={counts}
          specialistTabs={specialistTabs}
          browserActive={browserActive}
          draggingTab={draggedTab}
          tabDropIndicatorX={tabDropIndicatorX}
          instant={instant}
          headerRef={(node) => {
            if (node) headerNodesRef.current.set(pane.id, node)
            else headerNodesRef.current.delete(pane.id)
          }}
          onSelectTab={(tab) => onSelectTab(tab, resolveActualPaneId(tab, pane.id))}
          onCloseTab={(tab) => onCloseTab(tab, resolveActualPaneId(tab, pane.id))}
          onCloseOtherTabs={(keepTab) => onCloseOtherTabs(resolveActualPaneId(keepTab, pane.id), keepTab)}
          onAddTab={(tab) => onAddTab(tab, pane.id)}
          onSplitWithTab={(axis, tab) => onSplitPane(pane.id, axis, { position: 'after', tab })}
          onSplitPane={(axis) => onSplitPane(pane.id, axis, { position: 'after' })}
          onDetachTab={onDetachTab}
          onRedockSpecialistToHub={onRedockSpecialistToHub}
          onToggleMaximize={() => onToggleMaximizePane(resolveActualPaneId(pane.activeTab, pane.id))}
          onEqualizePanes={onEqualizePanes}
          onClosePane={() => onClosePane(resolveActualPaneId(pane.activeTab, pane.id))}
          onPromoteEphemeralPane={
            pane.ephemeral && onPromoteEphemeralPane
              ? () => onPromoteEphemeralPane(pane.id)
              : undefined
          }
          onFocusPane={() => onFocusPane(resolveActualPaneId(pane.activeTab, pane.id))}
          onTabPointerDown={handleTabPointerDown}
        />

        {/* Empty body placeholder measured for the flat coordinate-positioned host layer */}
        <div
          ref={(node) => {
            if (node) bodyNodesRef.current.set(pane.id, node)
            else bodyNodesRef.current.delete(pane.id)
          }}
          data-dock-pane-body={pane.id}
          {...stylex.props(styles.paneBodyPlaceholder)}
        />
      </div>
    )
  }

  const effectiveColumns = displayLayout.columns
  const activeColSizes: [number, number] | null =
    effectiveColumns.length === 2
      ? (previewColumnSizes ?? [effectiveColumns[0]!.size, effectiveColumns[1]!.size])
      : null

  return (
    <div
      ref={rootRef}
      data-right-dock-root="true"
      data-right-dock-folded={isFolded ? 'true' : undefined}
      data-right-dock-maximized={maximizedPane ? maximizedPane.id : undefined}
      {...stylex.props(styles.root)}
    >
      {/* 2x2 X/Y/Z structural grid (headers + empty body placeholders) */}
      <div
        ref={gridRef}
        data-right-dock-grid="true"
        {...stylex.props(styles.grid, browserFocusActive && styles.gridHiddenForFocus)}
      >
        {effectiveColumns.map((column, colIndex) => {
          const colFlexGrow = activeColSizes ? activeColSizes[colIndex]! : column.size
          const colPreviewRows = previewRowSizes[column.id] ?? null
          const activeRowSizes: [number, number] | null =
            column.rows.length === 2
              ? (colPreviewRows ?? [column.rows[0]!.size, column.rows[1]!.size])
              : null

          return (
            <Fragment key={column.id}>
              {colIndex === 1 && activeColSizes ? (
                <RightDockResizeHandle
                  axis="x"
                  sizes={activeColSizes}
                  containerRef={gridRef}
                  onPreviewChange={setPreviewColumnSizes}
                  onCommit={onResizeColumns}
                  onEqualize={onEqualizePanes}
                />
              ) : null}

              <div
                ref={(node) => {
                  if (node) columnRefs.current.set(column.id, node)
                  else columnRefs.current.delete(column.id)
                }}
                data-dock-column={column.id}
                {...stylex.props(styles.column)}
                style={{ flexGrow: colFlexGrow }}
              >
                {column.rows.map((row, rowIndex) => {
                  const rowFlexGrow = activeRowSizes ? activeRowSizes[rowIndex]! : row.size
                  return (
                    <Fragment key={row.pane.id}>
                      {rowIndex === 1 && activeRowSizes ? (
                        <RightDockResizeHandle
                          axis="y"
                          sizes={activeRowSizes}
                          containerRef={{
                            get current() {
                              return columnRefs.current.get(column.id) ?? null
                            },
                          }}
                          onPreviewChange={(next) =>
                            setPreviewRowSizes((prev) => ({ ...prev, [column.id]: next }))
                          }
                          onCommit={(sizes) => onResizeRows(column.id, sizes)}
                          onEqualize={onEqualizePanes}
                        />
                      ) : null}

                      <div
                        data-dock-row={row.pane.id}
                        {...stylex.props(styles.row)}
                        style={{ flexGrow: rowFlexGrow }}
                      >
                        {renderPane(row.pane, column)}
                      </div>
                    </Fragment>
                  )
                })}
              </div>
            </Fragment>
          )
        })}
      </div>

      {/* Permanent flat coordinate-positioned persistent tool host layer */}
      <div
        className="right-dock-hosts"
        data-right-dock-hosts="true"
        {...stylex.props(styles.hostsLayer)}
      >
        {tabsToRender.map((tabId) => {
          const activePane = activeTabToPane.get(tabId) ?? null
          const isBrowserFocusHost = browserFocusActive && tabId === 'browser'
          const isVisible =
            dockVisible && (isBrowserFocusHost || (!browserFocusActive && activePane !== null))
          const measuredRect = activePane ? (bodyRects[activePane.id] ?? null) : null
          const fallbackRect = lastRectByTabRef.current[tabId] ?? FALLBACK_HIDDEN_RECT
          const hostStyle = isBrowserFocusHost
            ? { top: 0, left: 0, width: '100%', height: '100%' }
            : isVisible && measuredRect
              ? {
                  top: measuredRect.top,
                  left: measuredRect.left,
                  width: measuredRect.width,
                  height: measuredRect.height,
                }
              : {
                  top: fallbackRect.top,
                  left: fallbackRect.left,
                  width: fallbackRect.width,
                  height: fallbackRect.height,
                }

          return (
            <div
              key={tabId}
              id={`right-dock-panel-${tabId}`}
              data-right-dock-host={tabId}
              data-right-dock-host-visible={isVisible ? 'true' : 'false'}
              role={isVisible ? 'tabpanel' : undefined}
              aria-labelledby={
                isVisible && activePane && !isBrowserFocusHost
                  ? `right-dock-tab-${activePane.id}-${tabId}`
                  : undefined
              }
              aria-hidden={!isVisible || undefined}
              inert={!isVisible}
              {...stylex.props(
                styles.hostItem,
                isBrowserFocusHost
                  ? styles.hostItemBrowserFocus
                  : isVisible
                    ? styles.hostItemVisible
                    : styles.hostItemHidden,
              )}
              style={hostStyle}
            >
              {renderTab(tabId, {
                visible: isVisible,
                paneId: activePane?.id ?? null,
                rect: isVisible ? measuredRect : null,
                browserFocusActive: isBrowserFocusHost,
              })}
            </div>
          )
        })}
      </div>

      {/* Drop-zone overlays sit strictly above flat tool hosts so webviews cannot cover previews */}
      {dropTarget?.kind === 'dock-edge' ? (
        <div {...stylex.props(styles.overlaysLayer)} aria-hidden="true">
          <div
            {...stylex.props(styles.overlayPaneBox)}
            data-dock-drop-edge={dropTarget.edge}
            style={{ top: 0, left: 0, width: '100%', height: '100%' }}
          >
            <RightDockDropOverlay
              zone={dropTarget.edge}
              variant="dock-edge"
              disabled={dropTarget.disabled}
              disabledReason={dropTarget.disabledReason}
              instant={instant}
            />
          </div>
        </div>
      ) : dropTarget?.kind === 'pane' && bodyRects[dropTarget.paneId] ? (
        <div {...stylex.props(styles.overlaysLayer)} aria-hidden="true">
          <div
            {...stylex.props(styles.overlayPaneBox)}
            data-dock-drop-body={dropTarget.paneId}
            style={bodyRects[dropTarget.paneId]}
          >
            <RightDockDropOverlay
              zone={dropTarget.zone}
              disabled={dropTarget.disabled}
              disabledReason={dropTarget.disabledReason}
              instant={instant}
            />
          </div>
        </div>
      ) : null}

      <RightDockDragGhost
        active={isDragging}
        tab={draggedTab}
        specialistTabs={specialistTabs}
        x={dragState.context.pointer?.x ?? 0}
        y={dragState.context.pointer?.y ?? 0}
        grabOffsetX={dragState.context.grabOffsetX}
        headerBottom={dropHeaderRect?.bottom}
        onWheel={(event) => {
          // The capture backdrop covers the scrollable strip while dragging.
          const list = dropHeader?.querySelector<HTMLElement>('[role="tablist"]')
          if (list && !event.ctrlKey) list.scrollLeft += event.deltaX || event.deltaY
        }}
        disabled={(dropTarget?.kind === 'pane' || dropTarget?.kind === 'dock-edge') && dropTarget.disabled}
        dropHint={dropHintForTarget(dropTarget)}
        isDetach={dropTarget?.kind === 'detach-window'}
        instant={instant}
      />
    </div>
  )
})

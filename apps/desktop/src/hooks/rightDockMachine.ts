import { equals } from 'effect/Equal'
import { assign, initialTransition, setup, transition } from 'xstate'
import {
  createDefaultRightDockLayout, findRightDockPane, findRightDockPaneForTab, findRightDockPaneLocation,
  isSpecialistDockTabId, listRightDockPanes, listRightDockTabs, makeSpecialistDockTabId, MAX_DOCK_COLUMNS,
  MAX_DOCK_ROWS, MIN_COLUMN_PERCENT, MIN_ROW_PERCENT, normalizePercentages, normalizeRightDockLayout,
  RIGHT_DOCK_TAB_IDS, type RightDockLayout, type RightDockNewSessionPolicy, type RightDockPane,
  type RightDockTabId,
} from 'apex-core/right-dock-layout'

interface DockContext {
  layout: RightDockLayout
  detachedTabs: RightDockTabId[]
  nextPaneSeq: number
}

export interface SplitPaneOptions {
  position?: 'before' | 'after'
  tab?: RightDockTabId
  moveTab?: RightDockTabId
  ratio?: number
  ephemeral?: boolean
}

type SplitEvent = SplitPaneOptions & {
  type: 'SPLIT_PANE'
  paneId: string
  direction: 'horizontal' | 'vertical'
}

export type RightDockEvent =
  | { type: 'SELECT_TAB' | 'CLOSE_TAB'; tab: RightDockTabId; paneId?: string }
  | { type: 'OPEN_TAB_IN_PANE'; tab: RightDockTabId; paneId: string; index?: number }
  /** targetIndex is the insertion position after removing the moving tab from its source. */
  | { type: 'MOVE_TAB'; tab: RightDockTabId; targetPaneId: string; targetIndex?: number }
  | SplitEvent
  | { type: 'SPLIT_DOCK_EDGE'; edge: 'left' | 'right'; moveTab: RightDockTabId; ratio?: number }
  | { type: 'OPEN_AGENTS_FOR_SUBAGENT'; source: 'overview' | 'transcript' | 'sidebar'; canSplitY: boolean }
  | {
      type: 'BREAK_OUT_SPECIALIST'
      specialistId: string
      mode?: 'auto' | 'tab' | 'split-right' | 'split-down'
      sourcePaneId?: string
      canSplitX?: boolean
    }
  | { type: 'REDOCK_SPECIALIST_TO_HUB'; specialistId: string }
  | { type: 'CLEAR_SPECIALIST_TABS'; keepIds?: readonly string[] }
  | { type: 'PROMOTE_EPHEMERAL_PANE' | 'CLOSE_PANE' | 'FOCUS_PANE' | 'TOGGLE_MAXIMIZE_PANE'; paneId: string }
  | { type: 'COLLAPSE_EPHEMERAL_AGENTS' | 'OPEN_TERMINAL_DOCK' | 'EQUALIZE_ALL' }
  | { type: 'CLOSE_OTHER_TABS'; paneId: string; keepTab: RightDockTabId }
  | { type: 'RESIZE_COLUMNS'; sizes: number[] }
  | { type: 'RESIZE_ROWS'; columnId: string; sizes: number[] }
  | { type: 'DETACH_TAB' | 'CLOSE_DETACHED_TAB'; tab: RightDockTabId }
  | { type: 'DOCK_TAB'; tab: RightDockTabId; targetPaneId?: string; activate?: boolean }
  | { type: 'DOCK_ALL_TABS'; activate?: boolean }
  | { type: 'APPLY_LAYOUT'; layout: RightDockLayout }
  | { type: 'HANDLE_NEW_SESSION'; policy: RightDockNewSessionPolicy; defaultLayout: RightDockLayout }

export function getVisibleRightDockTabs(layout: RightDockLayout, detachedTabs: readonly RightDockTabId[]) {
  return listRightDockPanes(layout)
    .filter(pane => !layout.maximizedPaneId || pane.id === layout.maximizedPaneId)
    .map(pane => pane.activeTab)
    .filter(tab => !detachedTabs.includes(tab))
}

export function getFocusedRightDockTab(layout: RightDockLayout) {
  return findRightDockPane(layout, layout.maximizedPaneId ?? layout.activePaneId)?.activeTab
}

export function getAllOpenRightDockTabs(layout: RightDockLayout, detachedTabs: readonly RightDockTabId[]) {
  return [...new Set([...listRightDockTabs(layout), ...detachedTabs])]
}

function focus(layout: RightDockLayout, pane: RightDockPane, tab = pane.activeTab) {
  layout.activePaneId = pane.id
  if (layout.maximizedPaneId !== pane.id) delete layout.maximizedPaneId
  pane.activeTab = tab
}

function remove(pane: RightDockPane, tab: RightDockTabId) {
  const index = pane.tabs.indexOf(tab)
  if (index < 0) return
  pane.tabs.splice(index, 1)
  if (pane.activeTab === tab) pane.activeTab = pane.tabs[index] ?? pane.tabs[index - 1] ?? tab
}

function insert(layout: RightDockLayout, tab: RightDockTabId, paneId?: string, index?: number, activate = true) {
  const target = findRightDockPane(layout, paneId ?? '') ?? findRightDockPane(layout, layout.activePaneId)
    ?? listRightDockPanes(layout)[0]
  if (!target) {
    Object.assign(layout, createDefaultRightDockLayout())
    const pane = layout.columns[0]!.rows[0]!.pane
    pane.tabs = [tab]
    focus(layout, pane, tab)
    return
  }
  const source = findRightDockPaneForTab(layout, tab)
  if (source !== target || index !== undefined) {
    if (source) remove(source, tab)
    target.tabs.splice(Math.max(0, index ?? target.tabs.length), 0, tab)
  }
  delete target.ephemeral
  if (activate) focus(layout, target, tab)
}

function select(layout: RightDockLayout, tab: RightDockTabId, paneId?: string) {
  const existing = findRightDockPaneForTab(layout, tab)
  if (existing) focus(layout, existing, tab)
  else insert(layout, tab, paneId)
}

function split(ctx: DockContext, event: SplitEvent) {
  const { layout, detachedTabs } = ctx
  const location = findRightDockPaneLocation(layout, event.paneId)
  if (!location) return
  const { column, pane } = location
  const horizontal = event.direction === 'horizontal'
  if (horizontal ? layout.columns.length >= MAX_DOCK_COLUMNS : column.rows.length >= MAX_DOCK_ROWS) return
  const tab = event.moveTab ?? event.tab ?? RIGHT_DOCK_TAB_IDS.find(id =>
    !detachedTabs.includes(id) && !findRightDockPaneForTab(layout, id))
  if (!tab || detachedTabs.includes(tab)) return
  const source = findRightDockPaneForTab(layout, tab)
  if ((event.moveTab && !source) || (source === pane && pane.tabs.length === 1)) return
  if (source) remove(source, tab)
  if (!event.ephemeral) delete pane.ephemeral

  let seq = ctx.nextPaneSeq++
  while (findRightDockPane(layout, `dock-${seq}`) || layout.columns.some(c => c.id === `col-${seq}`)) {
    seq = ctx.nextPaneSeq++
  }
  const newPane: RightDockPane = {
    id: `dock-${seq}`, tabs: [tab], activeTab: tab, ...(event.ephemeral ? { ephemeral: true } : {}),
  }
  const before = event.position === 'before'
  const ratio = event.ratio ?? 50
  const floor = horizontal ? MIN_COLUMN_PERCENT : MIN_ROW_PERCENT
  const size = Math.max(floor, Math.min(100 - floor, ratio > 0 && ratio < 1 ? ratio * 100 : ratio))
  if (horizontal) {
    column.size = 100 - size
    layout.columns.splice(before ? 0 : 1, 0, { id: `col-${seq}`, size, rows: [{ size: 100, pane: newPane }] })
  } else {
    location.row.size = 100 - size
    column.rows.splice(before ? 0 : 1, 0, { size, pane: newPane })
  }
  focus(layout, newPane)
}

function splitDockEdge(
  ctx: DockContext,
  event: { edge: 'left' | 'right'; moveTab: RightDockTabId; ratio?: number },
) {
  const { layout, detachedTabs } = ctx
  if (layout.columns.length >= MAX_DOCK_COLUMNS || detachedTabs.includes(event.moveTab)) return
  if (listRightDockTabs(layout).length <= 1) return
  const source = findRightDockPaneForTab(layout, event.moveTab)
  if (!source) return
  remove(source, event.moveTab)
  const remaining = normalizeRightDockLayout(layout, true)
  if (remaining.columns.length === 0 || remaining.columns.length >= MAX_DOCK_COLUMNS) return
  Object.assign(layout, remaining)

  let seq = ctx.nextPaneSeq++
  while (findRightDockPane(layout, `dock-${seq}`) || layout.columns.some(c => c.id === `col-${seq}`)) {
    seq = ctx.nextPaneSeq++
  }
  const newPane: RightDockPane = { id: `dock-${seq}`, tabs: [event.moveTab], activeTab: event.moveTab }
  const ratio = event.ratio ?? 45
  const size = Math.max(MIN_COLUMN_PERCENT, Math.min(100 - MIN_COLUMN_PERCENT, ratio > 0 && ratio < 1 ? ratio * 100 : ratio))
  layout.columns[0]!.size = 100 - size
  layout.columns.splice(event.edge === 'left' ? 0 : 1, 0, {
    id: `col-${seq}`,
    size,
    rows: [{ size: 100, pane: newPane }],
  })
  focus(layout, newPane)
}

function openContextual(ctx: DockContext, tab: 'specialists' | 'terminal', belowOverview: boolean) {
  const { layout, detachedTabs } = ctx
  if (detachedTabs.includes(tab)) return
  const existing = findRightDockPaneForTab(layout, tab)
  if (existing) return focus(layout, existing, tab)
  const terminal = tab === 'terminal'
  const anchor = terminal ? layout.columns.at(-1)?.rows.at(-1)?.pane
    : belowOverview ? findRightDockPaneForTab(layout, 'summary') : undefined
  if (!anchor) return select(layout, tab)
  const location = findRightDockPaneLocation(layout, anchor.id)
  if (location && location.column.rows.length < MAX_DOCK_ROWS) {
    split(ctx, {
      type: 'SPLIT_PANE', paneId: anchor.id, direction: 'vertical', tab,
      ratio: terminal ? 35 : 55, ephemeral: !terminal,
    })
  } else insert(layout, tab, anchor.id)
}

function applyLayout(ctx: DockContext, layout: RightDockLayout) {
  ctx.layout = normalizeRightDockLayout(layout, true)
  for (const tab of ctx.detachedTabs) {
    const pane = findRightDockPaneForTab(ctx.layout, tab)
    if (pane) remove(pane, tab)
  }
}

function resize(items: { size: number }[], sizes: number[], floor: number) {
  if (items.length !== sizes.length) return
  normalizePercentages(sizes, floor).forEach((size, i) => { items[i]!.size = size })
}

// Only mutate a private draft. Normalization prunes emptied rows/columns and repairs focus after every edit.
function edit(ctx: DockContext, event: RightDockEvent) {
  const { layout, detachedTabs } = ctx
  const pane = 'paneId' in event && event.paneId ? findRightDockPane(layout, event.paneId) : undefined
  switch (event.type) {
    case 'SELECT_TAB':
      if (!detachedTabs.includes(event.tab)) select(layout, event.tab, event.paneId)
      return
    case 'OPEN_TAB_IN_PANE':
      if (pane && !detachedTabs.includes(event.tab)) insert(layout, event.tab, pane.id, event.index)
      return
    case 'MOVE_TAB':
      if (findRightDockPane(layout, event.targetPaneId) && findRightDockPaneForTab(layout, event.tab)) {
        insert(layout, event.tab, event.targetPaneId, event.targetIndex)
      }
      return
    case 'SPLIT_PANE':
      return split(ctx, event)
    case 'SPLIT_DOCK_EDGE':
      return splitDockEdge(ctx, event)
    case 'OPEN_AGENTS_FOR_SUBAGENT':
      return openContextual(ctx, 'specialists', event.source === 'overview' && event.canSplitY)
    case 'BREAK_OUT_SPECIALIST':
      return breakOutSpecialist(ctx, event)
    case 'REDOCK_SPECIALIST_TO_HUB':
      return redockSpecialistToHub(ctx, event.specialistId)
    case 'CLEAR_SPECIALIST_TABS':
      return clearSpecialistTabs(ctx, event.keepIds)
    case 'OPEN_TERMINAL_DOCK':
      return openContextual(ctx, 'terminal', false)
    case 'PROMOTE_EPHEMERAL_PANE':
      if (pane) delete pane.ephemeral
      return
    case 'HANDLE_NEW_SESSION':
      clearSpecialistTabs(ctx)
      if (event.policy === 'reset') return applyLayout(ctx, event.defaultLayout)
      return collapseAgents(layout)
    case 'COLLAPSE_EPHEMERAL_AGENTS':
      return collapseAgents(layout)
    case 'CLOSE_TAB': {
      const source = event.paneId ? pane : findRightDockPaneForTab(layout, event.tab)
      if (source) remove(source, event.tab)
      return
    }
    case 'CLOSE_OTHER_TABS':
      if (pane?.tabs.includes(event.keepTab)) {
        pane.tabs = [event.keepTab]
        pane.activeTab = event.keepTab
      }
      return
    case 'CLOSE_PANE':
      if (pane) pane.tabs = []
      return
    case 'RESIZE_COLUMNS':
      return resize(layout.columns, event.sizes, MIN_COLUMN_PERCENT)
    case 'RESIZE_ROWS': {
      const column = layout.columns.find(c => c.id === event.columnId)
      if (!column || column.rows.length !== event.sizes.length) return
      resize(column.rows, event.sizes, MIN_ROW_PERCENT)
      for (const row of column.rows) delete row.pane.ephemeral
      return
    }
    case 'EQUALIZE_ALL':
      for (const column of layout.columns) {
        column.size = 100 / layout.columns.length
        for (const row of column.rows) row.size = 100 / column.rows.length
      }
      return
    case 'FOCUS_PANE':
      if (pane) focus(layout, pane)
      return
    case 'TOGGLE_MAXIMIZE_PANE':
      if (pane) {
        focus(layout, pane)
        if (layout.maximizedPaneId === pane.id) delete layout.maximizedPaneId
        else layout.maximizedPaneId = pane.id
      }
      return
    case 'DETACH_TAB': {
      const source = findRightDockPaneForTab(layout, event.tab)
      if (source) {
        remove(source, event.tab)
        detachedTabs.push(event.tab)
      }
      return
    }
    case 'DOCK_TAB':
      if (detachedTabs.includes(event.tab)) {
        detachedTabs.splice(detachedTabs.indexOf(event.tab), 1)
        insert(layout, event.tab, event.targetPaneId, undefined, event.activate)
      }
      return
    case 'CLOSE_DETACHED_TAB':
      ctx.detachedTabs = detachedTabs.filter(tab => tab !== event.tab)
      return
    case 'DOCK_ALL_TABS':
      for (const tab of detachedTabs) insert(layout, tab, undefined, undefined, event.activate)
      ctx.detachedTabs = []
      return
    case 'APPLY_LAYOUT':
      return applyLayout(ctx, event.layout)
  }
}

function collapseAgents(layout: RightDockLayout) {
  const pane = findRightDockPaneForTab(layout, 'specialists')
  if (pane?.ephemeral && pane.tabs.length === 1) pane.tabs = []
}

function clearSpecialistTabs(ctx: DockContext, keepIds?: readonly string[]) {
  const keep = keepIds ? new Set(keepIds.map((id) => makeSpecialistDockTabId(id))) : null
  for (const pane of listRightDockPanes(ctx.layout)) {
    const filtered = pane.tabs.filter((tab) => !isSpecialistDockTabId(tab) || Boolean(keep?.has(tab)))
    if (filtered.length !== pane.tabs.length) {
      pane.tabs = filtered
      if (!pane.tabs.includes(pane.activeTab)) {
        pane.activeTab = pane.tabs[0] ?? pane.activeTab
      }
    }
  }
  ctx.detachedTabs = ctx.detachedTabs.filter((tab) => !isSpecialistDockTabId(tab) || Boolean(keep?.has(tab)))
}

function breakOutSpecialist(
  ctx: DockContext,
  event: Extract<RightDockEvent, { type: 'BREAK_OUT_SPECIALIST' }>,
) {
  const trimmed = event.specialistId.trim()
  if (!trimmed) return
  const tab = makeSpecialistDockTabId(trimmed)
  if (ctx.detachedTabs.includes(tab)) return
  const existing = findRightDockPaneForTab(ctx.layout, tab)
  if (existing) {
    focus(ctx.layout, existing, tab)
    return
  }

  const { layout } = ctx
  const mode = event.mode ?? 'auto'
  const sourcePane =
    (event.sourcePaneId ? findRightDockPane(layout, event.sourcePaneId) : undefined) ??
    findRightDockPaneForTab(layout, 'specialists') ??
    findRightDockPane(layout, layout.activePaneId) ??
    listRightDockPanes(layout)[0]

  if (!sourcePane) {
    insert(layout, tab)
    return
  }

  if (mode === 'tab') {
    insert(layout, tab, sourcePane.id)
    return
  }

  const canSplitX = event.canSplitX !== false
  if (mode === 'split-right') {
    if (canSplitX && layout.columns.length < MAX_DOCK_COLUMNS) {
      split(ctx, { type: 'SPLIT_PANE', paneId: sourcePane.id, direction: 'horizontal', position: 'after', tab })
    } else {
      insert(layout, tab, sourcePane.id)
    }
    return
  }

  if (mode === 'split-down') {
    const loc = findRightDockPaneLocation(layout, sourcePane.id)
    if (loc && loc.column.rows.length < MAX_DOCK_ROWS) {
      split(ctx, { type: 'SPLIT_PANE', paneId: sourcePane.id, direction: 'vertical', position: 'after', tab })
    } else {
      insert(layout, tab, sourcePane.id)
    }
    return
  }

  // Auto mode: open in an immediately visible split slot (up to the 2x2 grid) so multiple
  // sub-agents can be monitored simultaneously without manual drag-splitting.
  if (canSplitX && layout.columns.length < MAX_DOCK_COLUMNS) {
    split(ctx, { type: 'SPLIT_PANE', paneId: sourcePane.id, direction: 'horizontal', position: 'after', tab })
    return
  }

  const sourceLoc = findRightDockPaneLocation(layout, sourcePane.id)
  const otherColumnWithSpace = layout.columns.find(
    (column) => column.id !== sourceLoc?.column.id && column.rows.length < MAX_DOCK_ROWS,
  )
  const targetColumn =
    otherColumnWithSpace ??
    (sourceLoc && sourceLoc.column.rows.length < MAX_DOCK_ROWS ? sourceLoc.column : undefined)
  const splitTargetPane = targetColumn?.rows.at(-1)?.pane
  if (splitTargetPane) {
    split(ctx, { type: 'SPLIT_PANE', paneId: splitTargetPane.id, direction: 'vertical', position: 'after', tab })
    return
  }

  const existingSpecialistPane = listRightDockPanes(layout).find(
    (candidate) => candidate.id !== sourcePane.id && candidate.tabs.some(isSpecialistDockTabId),
  )
  insert(layout, tab, existingSpecialistPane?.id ?? sourcePane.id)
}

function redockSpecialistToHub(ctx: DockContext, specialistId: string) {
  const trimmed = specialistId.trim()
  if (!trimmed) return
  const tab = makeSpecialistDockTabId(trimmed)
  const source = findRightDockPaneForTab(ctx.layout, tab)
  if (source) remove(source, tab)
  ctx.detachedTabs = ctx.detachedTabs.filter((item) => item !== tab)
  if (!ctx.detachedTabs.includes('specialists')) {
    select(ctx.layout, 'specialists')
  }
}

const machine = setup({
  types: {} as { context: DockContext; events: RightDockEvent },
}).createMachine({
  context: { layout: createDefaultRightDockLayout(), detachedTabs: [], nextPaneSeq: 2 },
  on: {
    '*': {
      actions: assign(({ context, event }) => {
        const draft = structuredClone(context)
        edit(draft, event)
        draft.layout = normalizeRightDockLayout(draft.layout, true)
        return draft
      }),
    },
  },
})

export const initialRightDockState = initialTransition(machine)[0]

export function reduceRightDock(state: typeof initialRightDockState, event: RightDockEvent) {
  const next = transition(machine, state, event)[0]
  // A rejected split or a request for a detached tab must not trigger a persistence write.
  return equals(next.context, state.context) ? state : next
}

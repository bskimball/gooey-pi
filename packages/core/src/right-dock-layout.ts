import * as Schema from 'effect/Schema'

/**
 * Every tool tab that can live inside the right X/Y/Z dock workspace.
 * The main conversation session is anchored outside the right dock and can
 * never appear inside this union.
 */
export const RIGHT_DOCK_TAB_IDS = [
  'summary',
  'specialists',
  'changes',
  'files',
  'editor',
  'browser',
  'design',
  'widgets',
  'terminal',
  'peek',
] as const

export type StaticRightDockTabId = (typeof RIGHT_DOCK_TAB_IDS)[number]

export const SPECIALIST_TAB_PREFIX = 'specialist:' as const
export const MAX_SPECIALIST_TAB_ID_LENGTH = 128

export type SpecialistDockTabId = `${typeof SPECIALIST_TAB_PREFIX}${string}`
export type RightDockTabId = StaticRightDockTabId | SpecialistDockTabId

/** Bounded 2x2 right-dock limits (max 2 columns x 2 rows = 4 panes). */
export const MAX_DOCK_COLUMNS = 2
export const MAX_DOCK_ROWS = 2
export const MAX_DOCK_TABS_PER_PANE = 24
export const MAX_SAVED_RIGHT_DOCK_LAYOUTS = 32
export const MIN_COLUMN_PERCENT = 20
export const MIN_ROW_PERCENT = 20

/** Minimum widths/heights (CSS px) used by responsive auto-expand & folding. */
export const RIGHT_DOCK_MIN_COLUMN_PX = 300
export const RIGHT_DOCK_MIN_ROW_PX = 180
export const RIGHT_DOCK_MULTI_COL_MIN_PX = 640
export const RIGHT_DOCK_MAIN_SESSION_MIN_PX = 460
export const RIGHT_DOCK_DEFAULT_SINGLE_RATIO = 1 / 3
export const RIGHT_DOCK_DEFAULT_MULTI_RATIO = 0.56

export type RightDockNewSessionPolicy = 'keep' | 'reset'

export interface RightDockPane {
  id: string
  tabs: RightDockTabId[]
  activeTab: RightDockTabId
  /**
   * True when this pane was auto-opened by a contextual action (such as
   * clicking a sub-agent inside Overview) so it can auto-collapse cleanly when
   * closed or when switching to a session with no sub-agents, unless promoted
   * by user interaction (dragging, resizing, adding another tab).
   */
  ephemeral?: boolean
}

export interface RightDockRow {
  /** Vertical percentage within its column (0..100). */
  size: number
  pane: RightDockPane
}

export interface RightDockColumn {
  id: string
  /** Horizontal percentage across the right dock (0..100). */
  size: number
  rows: RightDockRow[]
}

export interface RightDockLayout {
  version: 1
  columns: RightDockColumn[]
  activePaneId: string
  maximizedPaneId?: string
}

export interface SavedRightDockLayout {
  id: string
  name: string
  layout: RightDockLayout
  isDefault?: boolean
  updatedAt: string
}

export interface RightDockLayoutPreset {
  id: string
  name: string
  description: string
  layout: RightDockLayout
}

const RIGHT_DOCK_TAB_SET = new Set<string>(RIGHT_DOCK_TAB_IDS)
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/

export function isStaticRightDockTabId(value: unknown): value is StaticRightDockTabId {
  return typeof value === 'string' && RIGHT_DOCK_TAB_SET.has(value)
}

export function isSpecialistDockTabId(value: unknown): value is SpecialistDockTabId {
  if (typeof value !== 'string' || !value.startsWith(SPECIALIST_TAB_PREFIX)) return false
  const id = value.slice(SPECIALIST_TAB_PREFIX.length)
  return id.length > 0 && id.length <= MAX_SPECIALIST_TAB_ID_LENGTH && id.trim() === id && !CONTROL_CHAR_RE.test(id)
}

export function makeSpecialistDockTabId(specialistId: string): SpecialistDockTabId {
  return `${SPECIALIST_TAB_PREFIX}${specialistId.trim()}`
}

export function getSpecialistIdFromDockTab(tab: RightDockTabId): string | null {
  return isSpecialistDockTabId(tab) ? tab.slice(SPECIALIST_TAB_PREFIX.length) : null
}

export function isRightDockTabId(value: unknown): value is RightDockTabId {
  return isStaticRightDockTabId(value) || isSpecialistDockTabId(value)
}

export function createDefaultRightDockLayout(): RightDockLayout {
  return {
    version: 1,
    activePaneId: 'dock-main',
    columns: [
      {
        id: 'col-1',
        size: 100,
        rows: [
          {
            size: 100,
            pane: {
              id: 'dock-main',
              tabs: ['summary'],
              activeTab: 'summary',
            },
          },
        ],
      },
    ],
  }
}

export const BUILT_IN_RIGHT_DOCK_PRESETS: readonly RightDockLayoutPreset[] = [
  {
    id: 'standard',
    name: 'Standard (Overview)',
    description: 'Single right pane with Overview at 1/3 width alongside your main session.',
    layout: createDefaultRightDockLayout(),
  },
  {
    id: 'mission-control',
    name: 'Mission Control',
    description: 'Overview & Changes stacked above Agents & Terminal (ideal on laptops).',
    layout: {
      version: 1,
      activePaneId: 'dock-top',
      columns: [
        {
          id: 'col-1',
          size: 100,
          rows: [
            {
              size: 48,
              pane: { id: 'dock-top', tabs: ['summary', 'changes'], activeTab: 'summary' },
            },
            {
              size: 52,
              pane: { id: 'dock-bottom', tabs: ['specialists', 'terminal'], activeTab: 'specialists' },
            },
          ],
        },
      ],
    },
  },
  {
    id: 'design-preview',
    name: 'Design & Preview',
    description: 'Browser, Design & Widgets canvas stacked above Terminal & Changes.',
    layout: {
      version: 1,
      activePaneId: 'dock-canvas',
      columns: [
        {
          id: 'col-1',
          size: 100,
          rows: [
            {
              size: 70,
              pane: { id: 'dock-canvas', tabs: ['browser', 'design', 'widgets'], activeTab: 'browser' },
            },
            {
              size: 30,
              pane: { id: 'dock-console', tabs: ['terminal', 'changes'], activeTab: 'terminal' },
            },
          ],
        },
      ],
    },
  },
  {
    id: 'code-review',
    name: 'Code & Review',
    description: 'Two columns: Changes, Files & Overview beside Editor & Terminal.',
    layout: {
      version: 1,
      activePaneId: 'dock-editor',
      columns: [
        {
          id: 'col-1',
          size: 40,
          rows: [
            {
              size: 100,
              pane: { id: 'dock-browse', tabs: ['changes', 'files', 'summary'], activeTab: 'changes' },
            },
          ],
        },
        {
          id: 'col-2',
          size: 60,
          rows: [
            {
              size: 100,
              pane: { id: 'dock-editor', tabs: ['editor', 'terminal'], activeTab: 'editor' },
            },
          ],
        },
      ],
    },
  },
  {
    id: 'studio',
    name: 'Full Studio (2x2)',
    description: 'Browser & Design left; Overview & Agents above Terminal right.',
    layout: {
      version: 1,
      activePaneId: 'dock-preview',
      columns: [
        {
          id: 'col-1',
          size: 54,
          rows: [
            {
              size: 100,
              pane: { id: 'dock-preview', tabs: ['browser', 'design'], activeTab: 'browser' },
            },
          ],
        },
        {
          id: 'col-2',
          size: 46,
          rows: [
            {
              size: 55,
              pane: { id: 'dock-overview', tabs: ['summary', 'specialists'], activeTab: 'summary' },
            },
            {
              size: 45,
              pane: { id: 'dock-terminal', tabs: ['terminal', 'changes'], activeTab: 'terminal' },
            },
          ],
        },
      ],
    },
  },
]

export function normalizePercentages(raw: readonly number[], floor: number): number[] {
  if (raw.length === 0) return []
  if (raw.length === 1) return [100]
  const safeFloor = Math.min(floor, 100 / raw.length)
  const sanitized = raw.map((value) => (Number.isFinite(value) && value > 0 ? value : 100 / raw.length))
  const total = sanitized.reduce((sum, value) => sum + value, 0)
  const sizes = sanitized.map((value) => (value / total) * 100)
  const locked = new Set<number>()

  for (let pass = 0; pass < sizes.length; pass += 1) {
    let newlyLocked = false
    for (let i = 0; i < sizes.length; i += 1) {
      if (!locked.has(i) && sizes[i]! < safeFloor) {
        sizes[i] = safeFloor
        locked.add(i)
        newlyLocked = true
      }
    }
    if (!newlyLocked) break
    const lockedSum = [...locked].reduce((sum, idx) => sum + sizes[idx]!, 0)
    const remaining = Math.max(0, 100 - lockedSum)
    const free = sizes.map((_, idx) => idx).filter((idx) => !locked.has(idx))
    if (free.length === 0) break
    const freeSum = free.reduce((sum, idx) => sum + sizes[idx]!, 0)
    for (const idx of free) {
      sizes[idx] = freeSum > 0 ? (sizes[idx]! / freeSum) * remaining : remaining / free.length
    }
  }

  const rounded = sizes.map((value) => Math.round(value * 100) / 100)
  const diff = Math.round((100 - rounded.reduce((sum, value) => sum + value, 0)) * 100) / 100
  rounded[rounded.length - 1] = Math.round((rounded[rounded.length - 1]! + diff) * 100) / 100
  return rounded
}

export function listRightDockPanes(layout: RightDockLayout): RightDockPane[] {
  const panes: RightDockPane[] = []
  for (const column of layout.columns) {
    for (const row of column.rows) {
      panes.push(row.pane)
    }
  }
  return panes
}

export function listRightDockTabs(layout: RightDockLayout): RightDockTabId[] {
  const tabs: RightDockTabId[] = []
  for (const pane of listRightDockPanes(layout)) {
    tabs.push(...pane.tabs)
  }
  return tabs
}

export function hasMultiColumnSplit(layout: RightDockLayout): boolean {
  return layout.columns.length > 1
}

export function findRightDockPane(layout: RightDockLayout, paneId: string): RightDockPane | undefined {
  for (const column of layout.columns) {
    for (const row of column.rows) {
      if (row.pane.id === paneId) return row.pane
    }
  }
  return undefined
}

export function findRightDockPaneLocation(
  layout: RightDockLayout,
  paneId: string,
): { columnIndex: number; rowIndex: number; column: RightDockColumn; row: RightDockRow; pane: RightDockPane } | undefined {
  for (let columnIndex = 0; columnIndex < layout.columns.length; columnIndex += 1) {
    const column = layout.columns[columnIndex]!
    for (let rowIndex = 0; rowIndex < column.rows.length; rowIndex += 1) {
      const row = column.rows[rowIndex]!
      if (row.pane.id === paneId) {
        return { columnIndex, rowIndex, column, row, pane: row.pane }
      }
    }
  }
  return undefined
}

export function findRightDockPaneForTab(layout: RightDockLayout, tab: RightDockTabId): RightDockPane | undefined {
  for (const column of layout.columns) {
    for (const row of column.rows) {
      if (row.pane.tabs.includes(tab)) return row.pane
    }
  }
  return undefined
}

/**
 * Normalizes a right-dock layout:
 * - Enforces <= 2 columns and <= 2 rows per column
 * - Deduplicates tab IDs globally (first occurrence wins)
 * - Deduplicates column & pane IDs
 * - Removes empty panes/columns, falling back to an empty-safe default if none remain
 * - Normalizes column and row percentages to sum to 100
 * - Ensures activePaneId / maximizedPaneId point to existing panes
 */
export function normalizeRightDockLayout(layout: RightDockLayout, allowEmpty = false): RightDockLayout {
  const seenTabs = new Set<RightDockTabId>()
  const seenColumnIds = new Set<string>()
  const seenPaneIds = new Set<string>()
  const nextColumns: RightDockColumn[] = []

  const uniqueId = (preferred: string, prefix: string, seen: Set<string>): string => {
    const trimmed = preferred.trim()
    let candidate = trimmed || `${prefix}-1`
    let suffix = 2
    while (seen.has(candidate)) {
      candidate = `${trimmed || prefix}-${suffix}`
      suffix += 1
    }
    seen.add(candidate)
    return candidate
  }

  for (const column of layout.columns.slice(0, MAX_DOCK_COLUMNS)) {
    const nextRows: RightDockRow[] = []
    for (const row of column.rows.slice(0, MAX_DOCK_ROWS)) {
      const tabs: RightDockTabId[] = []
      for (const tab of row.pane.tabs) {
        if (!isRightDockTabId(tab) || seenTabs.has(tab)) continue
        seenTabs.add(tab)
        tabs.push(tab)
        if (tabs.length >= MAX_DOCK_TABS_PER_PANE) break
      }
      if (tabs.length === 0) continue
      const activeTab = tabs.includes(row.pane.activeTab) ? row.pane.activeTab : tabs[0]!
      const paneId = uniqueId(row.pane.id, 'dock-pane', seenPaneIds)
      nextRows.push({
        size: row.size,
        pane: {
          id: paneId,
          tabs,
          activeTab,
          ...(row.pane.ephemeral ? { ephemeral: true } : {}),
        },
      })
    }
    if (nextRows.length === 0) continue
    const rowSizes = normalizePercentages(
      nextRows.map((entry) => entry.size),
      MIN_ROW_PERCENT,
    )
    nextColumns.push({
      id: uniqueId(column.id, 'col', seenColumnIds),
      size: column.size,
      rows: nextRows.map((entry, idx) => ({ ...entry, size: rowSizes[idx]! })),
    })
  }

  if (nextColumns.length === 0) {
    if (allowEmpty) {
      return { version: 1, columns: [], activePaneId: '' }
    }
    return createDefaultRightDockLayout()
  }

  const colSizes = normalizePercentages(
    nextColumns.map((entry) => entry.size),
    MIN_COLUMN_PERCENT,
  )
  const columns = nextColumns.map((entry, idx) => ({ ...entry, size: colSizes[idx]! }))
  const paneIds = new Set(
    columns.flatMap((column) => column.rows.map((row) => row.pane.id)),
  )
  const firstPaneId = columns[0]!.rows[0]!.pane.id
  const activePaneId = paneIds.has(layout.activePaneId) ? layout.activePaneId : firstPaneId
  const maximizedPaneId =
    layout.maximizedPaneId && paneIds.has(layout.maximizedPaneId) && paneIds.size > 1
      ? layout.maximizedPaneId
      : undefined

  return {
    version: 1,
    columns,
    activePaneId,
    ...(maximizedPaneId ? { maximizedPaneId } : {}),
  }
}

/**
 * Produces a display-only single-column view when the viewport is too narrow
 * for two side-by-side columns, WITHOUT mutating the underlying persisted layout.
 * Tabs from column 2 are folded into column 1's corresponding rows so nothing
 * disappears and widening the window unfolds the exact original geometry.
 */
export function foldRightDockColumns(layout: RightDockLayout): RightDockLayout {
  if (layout.columns.length <= 1) return layout
  const first = layout.columns[0]!
  const second = layout.columns[1]!
  const activeInSecond = second.rows.some((row) => row.pane.id === layout.activePaneId)

  const mergedRows: RightDockRow[] = first.rows.map((row, index) => {
    const partner = second.rows[index]
    if (!partner) return row
    const tabs = [...row.pane.tabs, ...partner.pane.tabs]
    const activeTab =
      activeInSecond && partner.pane.id === layout.activePaneId
        ? partner.pane.activeTab
        : row.pane.activeTab
    return {
      size: row.size,
      pane: {
        id: row.pane.id,
        tabs,
        activeTab,
      },
    }
  })

  // If column 2 had 2 rows while column 1 had 1 row, append remaining tabs to row 0.
  if (second.rows.length > first.rows.length) {
    const extra = second.rows.slice(first.rows.length)
    const target = mergedRows[mergedRows.length - 1]!
    const extraTabs = extra.flatMap((row) => row.pane.tabs)
    const extraActive = extra.find((row) => row.pane.id === layout.activePaneId)?.pane.activeTab
    mergedRows[mergedRows.length - 1] = {
      ...target,
      pane: {
        ...target.pane,
        tabs: [...target.pane.tabs, ...extraTabs],
        activeTab: extraActive ?? target.pane.activeTab,
      },
    }
  }

  return normalizeRightDockLayout({
    version: 1,
    activePaneId: first.rows[0]!.pane.id,
    columns: [
      {
        id: first.id,
        size: 100,
        rows: mergedRows,
      },
    ],
  })
}

export function stripDynamicRightDockTabs(layout: RightDockLayout, allowEmpty = true): RightDockLayout {
  const columns = layout.columns.map((column) => ({
    ...column,
    rows: column.rows.map((row) => ({
      ...row,
      pane: {
        ...row.pane,
        tabs: row.pane.tabs.filter(isStaticRightDockTabId),
      },
    })),
  }))
  return normalizeRightDockLayout(
    {
      version: 1,
      columns,
      activePaneId: layout.activePaneId,
      ...(layout.maximizedPaneId ? { maximizedPaneId: layout.maximizedPaneId } : {}),
    },
    allowEmpty,
  )
}

export function stripEphemeralAndMaximized(layout: RightDockLayout): RightDockLayout {
  const columns = layout.columns.map((column) => ({
    ...column,
    rows: column.rows.map((row) => {
      const { ephemeral: _ephemeral, ...pane } = row.pane
      return {
        ...row,
        pane: {
          ...pane,
          tabs: pane.tabs.filter(isStaticRightDockTabId),
        },
      }
    }),
  }))
  return normalizeRightDockLayout({
    version: 1,
    columns,
    activePaneId: layout.activePaneId,
  })
}

export function serializeRightDockLayout(layout: RightDockLayout): string {
  return JSON.stringify(stripEphemeralAndMaximized(layout))
}

const nonEmptyId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80))
const sizePercent = Schema.Finite.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(100))
const RightDockTabSchema = Schema.Literals(RIGHT_DOCK_TAB_IDS)

const RightDockPaneSchema = Schema.Struct({
  id: nonEmptyId,
  tabs: Schema.Array(RightDockTabSchema).check(Schema.isMinLength(1), Schema.isMaxLength(RIGHT_DOCK_TAB_IDS.length)),
  activeTab: RightDockTabSchema,
  ephemeral: Schema.optional(Schema.Boolean),
})

const RightDockRowSchema = Schema.Struct({
  size: sizePercent,
  pane: RightDockPaneSchema,
})

const RightDockColumnSchema = Schema.Struct({
  id: nonEmptyId,
  size: sizePercent,
  rows: Schema.Array(RightDockRowSchema).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_DOCK_ROWS)),
})

export const RightDockLayoutSchema = Schema.Struct({
  version: Schema.Literal(1),
  columns: Schema.Array(RightDockColumnSchema).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_DOCK_COLUMNS)),
  activePaneId: nonEmptyId,
  maximizedPaneId: Schema.optional(nonEmptyId),
})

export const SavedRightDockLayoutSchema = Schema.Struct({
  id: nonEmptyId,
  name: nonEmptyId,
  layout: RightDockLayoutSchema,
  isDefault: Schema.optional(Schema.Boolean),
  updatedAt: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
})

const SavedRightDockLayoutsSchema = Schema.Array(SavedRightDockLayoutSchema).check(
  Schema.isMaxLength(MAX_SAVED_RIGHT_DOCK_LAYOUTS),
)

export const decodeDefaultRightDockLayoutId = Schema.decodeUnknownOption(Schema.NullOr(nonEmptyId))
const decodeLayoutUnknown = Schema.decodeUnknownOption(RightDockLayoutSchema)
const decodeSavedLayoutsUnknown = Schema.decodeUnknownOption(SavedRightDockLayoutsSchema)

export function decodeRightDockLayout(raw: unknown): RightDockLayout | undefined {
  const decoded = decodeLayoutUnknown(raw)
  if (decoded._tag === 'None') return undefined
  const value = decoded.value
  return normalizeRightDockLayout({
    version: 1,
    activePaneId: value.activePaneId,
    ...(value.maximizedPaneId ? { maximizedPaneId: value.maximizedPaneId } : {}),
    columns: value.columns.map((column) => ({
      id: column.id,
      size: column.size,
      rows: column.rows.map((row) => ({
        size: row.size,
        pane: {
          id: row.pane.id,
          tabs: [...row.pane.tabs],
          activeTab: row.pane.activeTab,
          ...(row.pane.ephemeral ? { ephemeral: true } : {}),
        },
      })),
    })),
  })
}

export function decodeSavedRightDockLayouts(raw: unknown): SavedRightDockLayout[] | undefined {
  const decoded = decodeSavedLayoutsUnknown(raw)
  if (decoded._tag === 'None') return undefined
  const seenIds = new Set<string>()
  const result: SavedRightDockLayout[] = []
  for (const entry of decoded.value) {
    if (seenIds.has(entry.id)) continue
    seenIds.add(entry.id)
    const normalized = decodeRightDockLayout(entry.layout)
    if (!normalized) continue
    result.push({
      id: entry.id,
      name: entry.name.trim() || 'Saved layout',
      layout: stripEphemeralAndMaximized(normalized),
      ...(entry.isDefault ? { isDefault: true } : {}),
      updatedAt: entry.updatedAt,
    })
  }
  return result
}

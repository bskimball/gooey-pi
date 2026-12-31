// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BUILT_IN_RIGHT_DOCK_PRESETS, createDefaultRightDockLayout, foldRightDockColumns, listRightDockPanes,
  listRightDockTabs, makeSpecialistDockTabId,
} from 'apex-core/right-dock-layout'
import { resolveRightDockTabInsertion } from '../../apps/desktop/src/components/right-dock/rightDockDragMachine'
import {
  getAllOpenRightDockTabs, getFocusedRightDockTab, getVisibleRightDockTabs,
  initialRightDockState, reduceRightDock, type RightDockEvent,
} from '../../apps/desktop/src/hooks/rightDockMachine'
import { usePanelLayout } from '../../apps/desktop/src/hooks/usePanelLayout'
import { useRightDock } from '../../apps/desktop/src/hooks/useRightDock'
import { useDesignWorkspace } from '../../apps/desktop/src/hooks/useDesignWorkspace'
import type { ApexApi } from '../../apps/desktop/src/types/api'
import { DEFAULT_SETTINGS } from '../../apps/desktop/src/lib/data'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function run(...events: RightDockEvent[]) {
  return events.reduce(reduceRightDock, initialRightDockState).context
}

const main = 'dock-main'
const agents = { type: 'OPEN_AGENTS_FOR_SUBAGENT', source: 'overview', canSplitY: true } as const
const terminal = { type: 'OPEN_TERMINAL_DOCK' } as const
const across = { type: 'SPLIT_PANE', paneId: main, direction: 'horizontal', tab: 'editor' } as const
const keep = { type: 'HANDLE_NEW_SESSION', policy: 'keep', defaultLayout: createDefaultRightDockLayout() } as const

describe('right dock machine', () => {
  it('uses the post-removal insertion position for same-pane moves in both directions', () => {
    const start = run(
      { type: 'SELECT_TAB', tab: 'files' },
      { type: 'SELECT_TAB', tab: 'editor' },
      { type: 'SELECT_TAB', tab: 'terminal' },
    ).layout
    for (const [tab, targetIndex, expected] of [
      ['summary', 2, ['files', 'editor', 'summary', 'terminal']],
      ['terminal', 1, ['summary', 'terminal', 'files', 'editor']],
      ['files', 3, ['summary', 'editor', 'terminal', 'files']],
      ['editor', 0, ['editor', 'summary', 'files', 'terminal']],
      ['files', 1, ['summary', 'files', 'editor', 'terminal']],
    ] as const) {
      const { layout } = run({ type: 'APPLY_LAYOUT', layout: start }, { type: 'MOVE_TAB', tab, targetPaneId: main, targetIndex })
      expect(listRightDockTabs(layout)).toEqual(expected)
      expect(getFocusedRightDockTab(layout)).toBe(tab)
    }
  })

  it('inserts into occupied panes at the indicated gap and repairs selection in the source', () => {
    const right = run(across).layout.activePaneId
    const start = run(across,
      { type: 'OPEN_TAB_IN_PANE', paneId: right, tab: 'terminal' },
      { type: 'OPEN_TAB_IN_PANE', paneId: main, tab: 'files' },
    ).layout
    for (const [tab, targetPaneId, targetIndex, leftTabs, rightTabs] of [
      ['files', right, 1, ['summary'], ['editor', 'files', 'terminal']],
      ['terminal', main, 1, ['summary', 'terminal', 'files'], ['editor']],
      ['summary', right, 0, ['files'], ['summary', 'editor', 'terminal']],
      ['editor', main, 2, ['summary', 'files', 'editor'], ['terminal']],
    ] as const) {
      const { layout } = run({ type: 'APPLY_LAYOUT', layout: start }, { type: 'MOVE_TAB', tab, targetPaneId, targetIndex })
      expect(listRightDockPanes(layout)).toEqual([
        { id: main, tabs: leftTabs, activeTab: main === targetPaneId ? tab : leftTabs[0] },
        { id: right, tabs: rightTabs, activeTab: right === targetPaneId ? tab : rightTabs[0] },
      ])
      expect(layout.activePaneId).toBe(targetPaneId)
    }
  })

  it('maps folded gaps to the original panes, including adjacent boundaries and the extra row', () => {
    const layout = BUILT_IN_RIGHT_DOCK_PRESETS.find((preset) => preset.id === 'studio')!.layout
    const displayed = listRightDockPanes(foldRightDockColumns(layout))[0]!
    expect(displayed.tabs).toEqual(['browser', 'design', 'summary', 'specialists', 'terminal', 'changes'])
    for (const [tab, slot, paneId, insertIndex] of [
      ['browser', 1, 'dock-preview', 1],
      ['specialists', 2, 'dock-overview', 0],
      ['terminal', 5, 'dock-terminal', 1],
      ['browser', 4, 'dock-terminal', 1],
      ['changes', 3, 'dock-overview', 1],
      ['specialists', 0, 'dock-preview', 0],
    ] as const) {
      const target = resolveRightDockTabInsertion(layout, displayed, tab, slot)
      expect(target).toEqual({ paneId, insertIndex })
      const moved = run({ type: 'APPLY_LAYOUT', layout }, {
        type: 'MOVE_TAB', tab, targetPaneId: target.paneId, targetIndex: target.insertIndex,
      }).layout
      const expected = displayed.tabs.filter((item) => item !== tab)
      expected.splice(slot, 0, tab)
      expect(listRightDockTabs(foldRightDockColumns(moved))).toEqual(expected)
      expect(moved.activePaneId).toBe(paneId)
    }
  })

  it('keeps a single-tab source pane when dropped back into its own folded gap', () => {
    const { layout } = run(across)
    const displayed = listRightDockPanes(foldRightDockColumns(layout))[0]!
    expect(resolveRightDockTabInsertion(layout, displayed, 'editor', 1))
      .toEqual({ paneId: layout.activePaneId, insertIndex: 0 })
    expect(resolveRightDockTabInsertion(layout, displayed, 'summary', 0))
      .toEqual({ paneId: main, insertIndex: 0 })
  })

  it('keeps the destination index when a tab arrives from a different folded row', () => {
    const studio = BUILT_IN_RIGHT_DOCK_PRESETS.find((preset) => preset.id === 'studio')!.layout
    const { layout } = run({ type: 'APPLY_LAYOUT', layout: studio },
      { type: 'SPLIT_PANE', paneId: 'dock-preview', direction: 'vertical', tab: 'files' })
    const destination = listRightDockPanes(foldRightDockColumns(layout))[1]!
    expect(destination.tabs).toEqual(['files', 'terminal', 'changes'])
    const target = resolveRightDockTabInsertion(layout, destination, 'design', 2)
    expect(target).toEqual({ paneId: 'dock-terminal', insertIndex: 1 })
    const moved = run({ type: 'APPLY_LAYOUT', layout }, {
      type: 'MOVE_TAB', tab: 'design', targetPaneId: target.paneId, targetIndex: target.insertIndex,
    }).layout
    expect(listRightDockPanes(foldRightDockColumns(moved)).map((pane) => pane.tabs))
      .toEqual([['browser', 'summary', 'specialists'], ['files', 'terminal', 'design', 'changes']])
  })

  it('bounds both axes and reorders Z tabs without duplicating them', () => {
    const right = run(across).layout.activePaneId
    const { layout } = run(across, { ...across, tab: 'browser' }, agents, terminal,
      { ...across, direction: 'vertical', tab: 'design' },
      { type: 'OPEN_TAB_IN_PANE', paneId: right, tab: 'changes', index: 0 },
      { type: 'MOVE_TAB', tab: 'editor', targetPaneId: right, targetIndex: 0 },
      { type: 'RESIZE_COLUMNS', sizes: [1, 99] })
    expect(layout.columns.map(c => c.rows.length)).toEqual([2, 2])
    expect(layout.columns.map(c => c.size)).toEqual([20, 80])
    expect(listRightDockTabs(layout)).toEqual(['summary', 'specialists', 'editor', 'changes', 'terminal'])
    expect(run({ ...across, moveTab: 'summary' }).layout).toEqual(keep.defaultLayout)
    expect(run(across, { type: 'MOVE_TAB', tab: 'editor', targetPaneId: main }).layout.columns).toHaveLength(1)
  })

  it('opens Agents below Overview once and collapses only untouched temporary panes', () => {
    const { layout } = run(agents, agents)
    expect(layout.columns[0]!.rows.map(row => row.size)).toEqual([45, 55])
    expect(listRightDockPanes(layout)[1]).toMatchObject({ ephemeral: true, tabs: ['specialists'] })
    expect(run(agents, keep).layout).toEqual(keep.defaultLayout)
    expect(run(agents, { type: 'PROMOTE_EPHEMERAL_PANE', paneId: layout.activePaneId }, keep)
      .layout.columns[0]!.rows).toHaveLength(2)
    const resized = run(agents, { type: 'RESIZE_ROWS', columnId: 'col-1', sizes: [99, 1] }, keep)
    expect(resized.layout.columns[0]!.rows.map(r => r.size)).toEqual([80, 20])
    expect(run(agents, { type: 'SELECT_TAB', tab: 'files' }, keep).layout.columns[0]!.rows).toHaveLength(2)
  })

  it('uses Z tabs for small views, non-Overview requests and full columns', () => {
    expect(listRightDockPanes(run({ ...agents, canSplitY: false }).layout)).toHaveLength(1)
    expect(listRightDockPanes(run(across, { ...agents, source: 'sidebar' }).layout)[1]!.tabs)
      .toEqual(['editor', 'specialists'])
    expect(listRightDockPanes(run(terminal, agents).layout)[0]!.tabs).toEqual(['summary', 'specialists'])
    expect(listRightDockPanes(run(agents, terminal).layout)[1]!.tabs).toEqual(['specialists', 'terminal'])
  })

  it('puts Terminal at bottom right, then keeps all persistent tabs including Peek until reset', () => {
    const { layout } = run(across, terminal, terminal, { type: 'SELECT_TAB', tab: 'peek' }, keep)
    expect(layout.columns[1]!.rows.map(row => row.size)).toEqual([65, 35])
    expect(listRightDockPanes(layout)[2]!.tabs).toEqual(['terminal', 'peek'])
    expect(run({ type: 'APPLY_LAYOUT', layout }, { ...keep, policy: 'reset' }).layout).toEqual(keep.defaultLayout)
    expect(listRightDockTabs(run({ type: 'CLOSE_TAB', tab: 'summary' }, terminal).layout)).toEqual(['terminal'])
  })

  it('reveals an existing tab outside a maximized pane and honors silent docking', () => {
    const maximize = { type: 'TOGGLE_MAXIMIZE_PANE', paneId: main } as const
    expect(getVisibleRightDockTabs(run(across, maximize).layout, [])).toEqual(['summary'])
    const { layout } = run(across, maximize, { type: 'SELECT_TAB', tab: 'editor' })
    expect(layout.maximizedPaneId).toBeUndefined()
    expect(getFocusedRightDockTab(layout)).toBe('editor')
    const silent = run(across, { type: 'DETACH_TAB', tab: 'editor' }, { type: 'DOCK_ALL_TABS', activate: false })
    expect(getFocusedRightDockTab(silent.layout)).toBe('summary')
  })

  it('keeps detached tabs unique through reset and restores an empty dock', () => {
    const detach = { type: 'DETACH_TAB', tab: 'summary' } as const
    const { layout, detachedTabs } = run(detach, { ...keep, policy: 'reset' }, { type: 'SELECT_TAB', tab: 'summary' })
    expect(layout.columns).toEqual([])
    expect(getAllOpenRightDockTabs(layout, detachedTabs)).toEqual(['summary'])
    expect(run(detach, { type: 'DOCK_TAB', tab: 'summary' }).layout).toEqual(keep.defaultLayout)
    expect(run(terminal, { type: 'DETACH_TAB', tab: 'terminal' }, terminal).layout).toEqual(keep.defaultLayout)
    expect(run(agents, { type: 'DETACH_TAB', tab: 'specialists' }, agents).layout).toEqual(keep.defaultLayout)
  })

  it('splits a tab to the outer dock edge into a full-height column even from a single-tab Y-split row', () => {
    const docked = run(terminal, { type: 'SPLIT_DOCK_EDGE', edge: 'right', moveTab: 'terminal', ratio: 40 })
    expect(docked.layout.columns).toHaveLength(2)
    expect(docked.layout.columns[0]!.rows.map(r => r.pane.tabs)).toEqual([['summary']])
    expect(docked.layout.columns[1]!.rows.map(r => r.pane.tabs)).toEqual([['terminal']])
    expect(docked.layout.columns[1]!.size).toBe(40)
    expect(getFocusedRightDockTab(docked.layout)).toBe('terminal')

    // Docking left places the new full-height column at index 0.
    const dockedLeft = run(terminal, { type: 'SPLIT_DOCK_EDGE', edge: 'left', moveTab: 'terminal' })
    expect(dockedLeft.layout.columns[0]!.rows[0]!.pane.tabs).toEqual(['terminal'])
    expect(dockedLeft.layout.columns[1]!.rows[0]!.pane.tabs).toEqual(['summary'])
  })

  it('breaks out sub-agents into individual 2x2 split tabs, re-docks to hub, and clears on session switch', () => {
    const t1 = makeSpecialistDockTabId('sec')
    const t2 = makeSpecialistDockTabId('ui')
    const t3 = makeSpecialistDockTabId('tests')
    const t4 = makeSpecialistDockTabId('schema')

    // 1st break-out splits right into column 2 beside Agents
    const s1 = run(
      { type: 'SELECT_TAB', tab: 'specialists' },
      { type: 'BREAK_OUT_SPECIALIST', specialistId: 'sec', canSplitX: true },
    )
    expect(s1.layout.columns).toHaveLength(2)
    expect(s1.layout.columns[0]!.rows[0]!.pane.tabs).toEqual(['summary', 'specialists'])
    expect(s1.layout.columns[1]!.rows[0]!.pane.tabs).toEqual([t1])
    expect(getFocusedRightDockTab(s1.layout)).toBe(t1)

    // 2nd break-out splits column 2 vertically; 3rd completes the 2x2 grid in column 1; 4th tabs into specialist pane
    const s4 = run(
      { type: 'SELECT_TAB', tab: 'specialists' },
      { type: 'BREAK_OUT_SPECIALIST', specialistId: 'sec', canSplitX: true },
      { type: 'BREAK_OUT_SPECIALIST', specialistId: 'ui', canSplitX: true },
      { type: 'BREAK_OUT_SPECIALIST', specialistId: 'tests', canSplitX: true },
      { type: 'BREAK_OUT_SPECIALIST', specialistId: 'schema', canSplitX: true },
    )
    expect(s4.layout.columns.map((c) => c.rows.length)).toEqual([2, 2])
    expect(listRightDockPanes(s4.layout).map((p) => p.tabs)).toEqual([
      ['summary', 'specialists'],
      [t3, t4],
      [t1],
      [t2],
    ])
    expect(getFocusedRightDockTab(s4.layout)).toBe(t4)

    // Re-breaking out an existing tab focuses it without duplicating
    const refocused = run(
      { type: 'APPLY_LAYOUT', layout: s4.layout },
      { type: 'BREAK_OUT_SPECIALIST', specialistId: 'ui', canSplitX: true },
    )
    expect(getFocusedRightDockTab(refocused.layout)).toBe(t2)
    expect(listRightDockTabs(refocused.layout).filter((tab) => tab === t2)).toHaveLength(1)

    // Narrow windows without 2-column fit split vertically instead of failing
    const narrow = run(
      { type: 'SELECT_TAB', tab: 'specialists' },
      { type: 'BREAK_OUT_SPECIALIST', specialistId: 'sec', canSplitX: false },
    )
    expect(narrow.layout.columns).toHaveLength(1)
    expect(narrow.layout.columns[0]!.rows.map((r) => r.pane.tabs)).toEqual([['summary', 'specialists'], [t1]])

    // Detaching and re-docking a broken-out specialist tab works cleanly
    const detached = run(
      { type: 'APPLY_LAYOUT', layout: s1.layout },
      { type: 'DETACH_TAB', tab: t1 },
    )
    expect(detached.detachedTabs).toEqual([t1])
    expect(listRightDockTabs(detached.layout)).toEqual(['summary', 'specialists'])

    const redocked = run(
      { type: 'APPLY_LAYOUT', layout: s1.layout },
      { type: 'REDOCK_SPECIALIST_TO_HUB', specialistId: 'sec' },
    )
    expect(listRightDockTabs(redocked.layout)).toEqual(['summary', 'specialists'])
    expect(getFocusedRightDockTab(redocked.layout)).toBe('specialists')

    // Session switch clears all broken-out specialist tabs while keeping static panes
    const afterSwitch = run(
      { type: 'APPLY_LAYOUT', layout: s4.layout },
      keep,
    )
    expect(listRightDockTabs(afterSwitch.layout)).toEqual(['summary', 'specialists'])
    expect(afterSwitch.layout.columns).toHaveLength(1)
  })
})

describe('dock hooks', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  function mount<T>(useValue: () => T) {
    const root = createRoot(document.createElement('div'))
    let result: T
    function Probe() {
      result = useValue()
      return null
    }
    const render = () => act(() => root.render(createElement(Probe)))
    render()
    return { render, get current() { return result }, unmount: () => act(() => root.unmount()) }
  }

  it('uses one third and restores separate widths after splits and narrow windows', () => {
    vi.stubGlobal('innerWidth', 1550)
    let multi = false
    const hook = mount(() => usePanelLayout({
      view: 'session', sidebarOpen: false, inspectorOpen: true, terminalOpen: false, rightDockMultiColumn: multi,
    }))
    expect(hook.current.inspectorWidth).toBe(500)
    act(() => hook.current.setInspectorWidth(580))
    multi = true
    hook.render()
    expect(hook.current.inspectorWidth).toBe(840)
    act(() => hook.current.setInspectorWidth(980))
    vi.stubGlobal('innerWidth', 1149)
    act(() => { window.dispatchEvent(new Event('resize')) })
    expect(hook.current.canFitTwoColumns).toBe(false)
    expect(hook.current.rightDockMaxWidth).toBe(639)
    expect(hook.current.inspectorWidth).toBe(639)
    vi.stubGlobal('innerWidth', 1550)
    act(() => { window.dispatchEvent(new Event('resize')) })
    expect(hook.current.inspectorWidth).toBe(980)
    multi = false
    hook.render()
    expect(hook.current.inspectorWidth).toBe(580)
    hook.unmount()
  })

  it('debounces project writes, flushes on switch and falls back to saved defaults', () => {
    vi.useFakeTimers()
    let projectId = 'a'
    const entry = { ...BUILT_IN_RIGHT_DOCK_PRESETS[3]!, updatedAt: '2026-12-30' }
    const settings = { ...DEFAULT_SETTINGS, savedRightDockLayouts: [entry], defaultRightDockLayoutId: entry.id }
    const hook = mount(() => useRightDock({ projectId, settings, persistSettings: vi.fn(), setToast: vi.fn() }))
    expect(hook.current.layout).toEqual(entry.layout)
    act(() => hook.current.applyPreset('standard'))
    act(() => hook.current.closeTab('summary'))
    expect(localStorage.getItem('apex.right-dock.v1.a')).toBeNull()
    projectId = 'b'
    hook.render()
    expect(hook.current.layout).toEqual(entry.layout)
    act(() => hook.current.selectTab('browser'))
    act(() => hook.current.breakOutSpecialist('worker-1', { canSplitX: true }))
    act(() => vi.advanceTimersByTime(500))
    const storedB = localStorage.getItem('apex.right-dock.v1.b')
    expect(storedB).toContain('browser')
    expect(storedB).not.toContain('specialist:')
    projectId = 'a'
    hook.render()
    expect(hook.current.panes).toEqual([])
    hook.unmount()
  })

  it('hydrates the global dock after settings load and saves clean templates without resetting the live dock', async () => {
    const entry = { ...BUILT_IN_RIGHT_DOCK_PRESETS[1]!, updatedAt: '2026-12-30' }
    const persistSettings = vi.fn().mockResolvedValue(undefined)
    let initialized = false
    localStorage.setItem('apex.right-dock.v1.global', '{bad')
    const settings = { ...DEFAULT_SETTINGS, savedRightDockLayouts: [entry], defaultRightDockLayoutId: entry.id }
    const hook = mount(() => useRightDock({
      settings: initialized ? settings : DEFAULT_SETTINGS, initialized, persistSettings, setToast: vi.fn(),
    }))
    initialized = true
    hook.render()
    expect(hook.current.layout).toEqual(entry.layout)
    act(() => hook.current.applyPreset('standard'))
    act(() => hook.current.openAgentsForSubagent('overview', true))
    act(() => hook.current.toggleMaximizePane(main))
    const saved = await hook.current.saveCurrentLayout('  Stack  ', true)
    expect(saved.name).toBe('Stack')
    expect(saved.layout.maximizedPaneId).toBeUndefined()
    expect(listRightDockPanes(saved.layout)[1]!.ephemeral).toBeUndefined()
    expect(hook.current.layout.maximizedPaneId).toBe(main)
    expect(persistSettings).toHaveBeenCalledWith({ savedRightDockLayouts: [entry, saved], defaultRightDockLayoutId: saved.id })
    hook.unmount()
  })

  it('restores unsent design pins by session key only within the same workspace', async () => {
    const workspace = { slug: 'work', frames: [{ kind: 'html', file: 'index.html' }], name: 'Work', path: '/project/work' }
    const bridge = { design: {
      readBundle: vi.fn().mockResolvedValue({ html: '<p>Draft</p>', assets: {} }),
      watchWorkspace: vi.fn().mockResolvedValue({}), reportState: vi.fn().mockResolvedValue(undefined),
      readWorkspace: vi.fn().mockResolvedValue(workspace), onEvent: () => () => {},
      listWorkspaces: vi.fn().mockResolvedValue({ root: '/project', scope: 'project', workspaces: [workspace] }),
    } } as unknown as ApexApi
    let cwd = '/project'
    let sessionKey = 'a'
    const hook = mount(() => useDesignWorkspace({
      bridge, cwd, sessionKey, isOpen: false, onOpenDesignTab: vi.fn(), onCloseDesignTab: vi.fn(),
    }))
    await act(async () => { await hook.current.openWorkspace('work') })
    act(() => { hook.current.addPin({ file: 'index.html', tag: 'p', selector: 'p', note: 'draft', x: 1, y: 2 }) })
    expect(hook.current.pins).toHaveLength(1)
    sessionKey = 'b'
    hook.render()
    expect(hook.current.pins).toEqual([])
    sessionKey = 'a'
    hook.render()
    expect(hook.current.pins[0]?.note).toBe('draft')
    sessionKey = 'b'
    hook.render()
    cwd = '/elsewhere'
    sessionKey = 'a'
    hook.render()
    expect(hook.current.pins).toEqual([])
    hook.unmount()
  })

  it('propagates modal save failures and toasts default/delete errors', async () => {
    const setToast = vi.fn()
    const persistSettings = vi.fn().mockRejectedValue(new Error('disk full'))
    const hook = mount(() => useRightDock({ settings: DEFAULT_SETTINGS, persistSettings, setToast }))
    await expect(hook.current.saveCurrentLayout('Review')).rejects.toThrow('disk full')
    expect(setToast).not.toHaveBeenCalled()
    await hook.current.setDefaultLayout(null)
    await hook.current.deleteSavedLayout('test')
    expect(setToast).toHaveBeenCalledTimes(2)
    expect(setToast).toHaveBeenCalledWith('disk full')
    hook.unmount()
  })
})

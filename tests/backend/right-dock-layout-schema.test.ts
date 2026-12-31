import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { SettingsService } from '../../apps/desktop/electron/main/settings-schedules'
import { JsonStateStore } from '../../apps/desktop/electron/main/store'

import {
  BUILT_IN_RIGHT_DOCK_PRESETS, createDefaultRightDockLayout, decodeDefaultRightDockLayoutId,
  decodeRightDockLayout, decodeSavedRightDockLayouts, foldRightDockColumns, getSpecialistIdFromDockTab,
  isRightDockTabId, isSpecialistDockTabId, isStaticRightDockTabId, listRightDockPanes, listRightDockTabs,
  makeSpecialistDockTabId, normalizeRightDockLayout, stripDynamicRightDockTabs, stripEphemeralAndMaximized,
} from 'apex-core/right-dock-layout'

vi.mock('electron', () => ({ session: {} }))

describe('right dock persistence', () => {
  it('round trips all preferences and rejects malformed settings patches atomically', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dock-settings-'))
    try {
      const path = join(dir, 'state.json')
      const service = new SettingsService(new JsonStateStore(path), () => '/bin/sh')
      expect(service.get().rightDockNewSessionPolicy).toBe('keep')
      const layout = createDefaultRightDockLayout()
      const patch = {
        defaultInspectorTab: 'widgets',
        rightDockLayout: layout,
        savedRightDockLayouts: [{ id: 'a', name: 'Work', layout, updatedAt: '2026-12-30' }],
        defaultRightDockLayoutId: 'a',
        rightDockNewSessionPolicy: 'reset',
      }
      await service.update(patch)
      expect(new JsonStateStore(path).getSettings()).toMatchObject(patch)
      for (const bad of [{ rightDockLayout: {} }, { savedRightDockLayouts: [null] },
        { defaultRightDockLayoutId: '' }, { rightDockNewSessionPolicy: 'other' }]) {
        await expect(service.update({ defaultInspectorTab: 'editor', ...bad })).rejects.toThrow()
        expect(service.get()).toMatchObject(patch)
      }
      await service.update({ defaultInspectorTab: 'editor', defaultRightDockLayoutId: null })
      expect(new JsonStateStore(path).getSettings()).toMatchObject({ defaultInspectorTab: 'editor', defaultRightDockLayoutId: null })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('accepts presets and rejects malformed versions, tabs, sizes and empty templates', () => {
    for (const { layout } of BUILT_IN_RIGHT_DOCK_PRESETS) expect(decodeRightDockLayout(layout)).toEqual(layout)
    const layout = createDefaultRightDockLayout()
    expect(decodeRightDockLayout({ ...layout, version: 2 })).toBeUndefined()
    expect(decodeRightDockLayout({ ...layout, columns: [] })).toBeUndefined()
    const column = layout.columns[0]!
    column.size = Infinity
    expect(decodeRightDockLayout(layout)).toBeUndefined()
    column.size = 100
    Object.assign(column.rows[0]!.pane, { tabs: ['session'] })
    expect(decodeRightDockLayout(layout)).toBeUndefined()
    expect(decodeDefaultRightDockLayoutId(null)._tag).toBe('Some')
    expect(decodeDefaultRightDockLayoutId('')._tag).toBe('None')
  })

  it('repairs focus, duplicate tabs, IDs and percentages without changing input', () => {
    const layout = structuredClone(BUILT_IN_RIGHT_DOCK_PRESETS[3]!.layout)
    const [left, right] = layout.columns
    left!.size = 1
    right!.id = left!.id
    right!.rows[0]!.pane.id = left!.rows[0]!.pane.id
    right!.rows[0]!.pane.tabs.unshift('changes', 'changes')
    right!.rows[0]!.pane.activeTab = 'changes'
    const decoded = decodeRightDockLayout(layout)!
    expect(decoded.columns.map(column => column.size)).toEqual([20, 80])
    expect(new Set(decoded.columns.map(column => column.id)).size).toBe(2)
    expect(new Set(listRightDockPanes(decoded).map(pane => pane.id)).size).toBe(2)
    expect(listRightDockPanes(decoded)[1]).toMatchObject({ tabs: ['editor', 'terminal'], activeTab: 'editor' })
    expect(decoded.activePaneId).toBe('dock-browse')
    expect(left!.size).toBe(1)
  })

  it('rejects oversized serialized trees and caps in-memory normalization at 2x2', () => {
    const layout = structuredClone(BUILT_IN_RIGHT_DOCK_PRESETS[4]!.layout)
    layout.columns[1]!.rows.push(layout.columns[0]!.rows[0]!)
    expect(decodeRightDockLayout(layout)).toBeUndefined()
    layout.columns.push(layout.columns[0]!)
    expect(decodeRightDockLayout(layout)).toBeUndefined()
    const normalized = normalizeRightDockLayout(layout)
    expect(normalized.columns.map(c => c.rows.length)).toEqual([1, 2])
  })

  it('folds for display while retaining the original geometry and active tab', () => {
    const layout = structuredClone(BUILT_IN_RIGHT_DOCK_PRESETS[4]!.layout)
    layout.activePaneId = 'dock-terminal'
    const original = structuredClone(layout)
    const folded = foldRightDockColumns(layout)
    expect(folded.columns).toHaveLength(1)
    expect(listRightDockTabs(folded)).toEqual(listRightDockTabs(layout))
    expect(listRightDockPanes(folded)[0]!.activeTab).toBe('terminal')
    expect(layout).toEqual(original)
    expect(foldRightDockColumns(folded)).toBe(folded)
  })

  it('deduplicates saved IDs and strips transient flags only from the saved copy', () => {
    const layout = structuredClone(BUILT_IN_RIGHT_DOCK_PRESETS[1]!.layout)
    layout.maximizedPaneId = layout.activePaneId
    listRightDockPanes(layout)[1]!.ephemeral = true
    const entry = { id: 'one', name: ' Work ', layout, updatedAt: '2026-12-30' }
    const clean = stripEphemeralAndMaximized(layout)
    expect(clean).toEqual(BUILT_IN_RIGHT_DOCK_PRESETS[1]!.layout)
    expect(decodeSavedRightDockLayouts([entry, entry])).toEqual([{ ...entry, name: 'Work', layout: clean }])
    expect(layout.maximizedPaneId).toBeDefined()
    expect(listRightDockPanes(layout)[1]!.ephemeral).toBe(true)
  })

  it('supports dynamic specialist tabs in memory while stripping them from persisted templates', () => {
    const specTab = makeSpecialistDockTabId('ntask_1')
    expect(specTab).toBe('specialist:ntask_1')
    expect(isSpecialistDockTabId(specTab)).toBe(true)
    expect(isStaticRightDockTabId(specTab)).toBe(false)
    expect(isRightDockTabId(specTab)).toBe(true)
    expect(getSpecialistIdFromDockTab(specTab)).toBe('ntask_1')
    expect(isSpecialistDockTabId('specialist:')).toBe(false)
    expect(isSpecialistDockTabId('specialist: padded ')).toBe(false)
    expect(isSpecialistDockTabId('specialist:bad\nchar')).toBe(false)
    expect(isSpecialistDockTabId(`specialist:${'a'.repeat(129)}`)).toBe(false)

    const withDynamic = normalizeRightDockLayout({
      version: 1,
      activePaneId: 'dock-spec',
      columns: [
        { id: 'col-1', size: 50, rows: [{ size: 100, pane: { id: 'dock-main', tabs: ['specialists'], activeTab: 'specialists' } }] },
        { id: 'col-2', size: 50, rows: [{ size: 100, pane: { id: 'dock-spec', tabs: [specTab, specTab], activeTab: specTab } }] },
      ],
    })
    expect(listRightDockTabs(withDynamic)).toEqual(['specialists', specTab])
    expect(decodeRightDockLayout(withDynamic)).toBeUndefined()

    const stripped = stripDynamicRightDockTabs(withDynamic, true)
    expect(listRightDockTabs(stripped)).toEqual(['specialists'])
    expect(stripped.columns).toHaveLength(1)
    expect(stripEphemeralAndMaximized(withDynamic).columns).toHaveLength(1)
    expect(listRightDockTabs(stripEphemeralAndMaximized(withDynamic))).toEqual(['specialists'])
  })
})

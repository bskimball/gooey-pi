// @vitest-environment jsdom

import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../apps/desktop/src/App'
import { useBrowserAnnotations, type BrowserAnnotationsApi } from '../../apps/desktop/src/hooks/useBrowserAnnotations'
import type { RightDockWorkspaceProps } from '../../apps/desktop/src/components/right-dock/RightDockWorkspace'
import type { InspectorProps } from '../../apps/desktop/src/components/Inspector'
import { initialInspectorTabs, reduceInspectorTabs } from '../../apps/desktop/src/hooks/inspectorTabsMachine'
import { RunConfigSection } from '../../apps/desktop/src/components/inspector/RunConfigSection'
import { SpecialistsPanel } from '../../apps/desktop/src/components/inspector/SpecialistsPanel'
import type { Readiness } from '../../apps/desktop/src/components/inspector/readiness'
import { SummaryPanel, type PiTodoItemSummary } from '../../apps/desktop/src/components/inspector/SummaryPanel'
import type { EffectiveRunConfig, RuntimeInfo, TranscriptMessage } from '../../apps/desktop/src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const observed = vi.hoisted(() => ({ inspectorProps: [] as RightDockWorkspaceProps[], changesPanelRenders: 0 }))

// Wraps the memoized Inspector, so every App render is observed even when the
// memo (correctly) skips the inspector subtree.
vi.mock('../../apps/desktop/src/components/right-dock/RightDockWorkspace', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../apps/desktop/src/components/right-dock/RightDockWorkspace')>()
  return {
    ...actual,
    RightDockWorkspace(props: RightDockWorkspaceProps) {
      observed.inspectorProps.push(props)
      return <actual.RightDockWorkspace {...props} />
    },
  }
})

// Rendered inside the memo, so its render count is exactly the number of times
// the memo let a re-render through on the changes tab.
vi.mock('../../apps/desktop/src/components/inspector/ChangesPanel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../apps/desktop/src/components/inspector/ChangesPanel')>()
  return {
    ...actual,
    ChangesPanel(props: Parameters<typeof actual.ChangesPanel>[0]) {
      observed.changesPanelRenders += 1
      return <actual.ChangesPanel {...props} />
    },
  }
})

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  observed.inspectorProps = []
  window.localStorage.clear()
  observed.changesPanelRenders = 0
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() }),
  })
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: class { observe() {} unobserve() {} disconnect() {} },
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  Object.defineProperty(window, 'apex', { configurable: true, writable: true, value: undefined })
  vi.restoreAllMocks()
})

const toggleSidebar = async () => act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', metaKey: true })) })

const renderApp = async () => {
  // Resolve the lazy inspector chunk up front so its Suspense boundary settles on mount.
  await import('../../apps/desktop/src/components/right-dock/RightDockWorkspace')
  await act(async () => { root.render(<App />) })
  await act(async () => {})
  // The inspector starts closed; open it the way a user would.
  await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="Toggle inspector"]')?.click() })
}

const addButton = () => container.querySelector<HTMLButtonElement>('[data-dock-pane-header] button[aria-label="Add tool tab"]')
const tabLabels = () => [...container.querySelectorAll('.inspector__tabs [role="tab"], [data-dock-pane-header] [role="tab"]')].map((tab) => tab.getAttribute('aria-label'))
const activeTab = () => container.querySelector<HTMLButtonElement>('[data-dock-pane-header] [role="tab"][aria-selected="true"]')
const closeButton = (label: string) => container.querySelector<HTMLButtonElement>(` :is(.inspector__tabs, [data-dock-pane-header]) button[aria-label="Close ${label} tab"]`)

async function openPicker() {
  const button = addButton()
  expect(button).not.toBeNull()
  await act(async () => button?.click())
  expect(button?.getAttribute('aria-expanded')).toBe('true')
  return [...document.querySelectorAll<HTMLElement>('[data-add-tab-row] > button:first-child')]
}

async function addTab(label: string) {
  const item = (await openPicker()).find((entry) => entry.textContent?.startsWith(label))
  expect(item).toBeDefined()
  await act(async () => item?.click())
  expect(activeTab()?.getAttribute('aria-label')).toBe(label)
}

const openChangesTab = async () => {
  await addTab('Changes')
  expect(container.querySelector('#right-dock-panel-changes')).not.toBeNull()
}

describe('Phase 2 coordination', () => {
  it('shows compact specialist tabs and opens only an observed source position', async () => {
    const openInVsCode = vi.fn(async () => true)
    Object.defineProperty(window, 'apex', { configurable: true, value: { app: { openInVsCode } } })
    const onSelect = vi.fn()
    const messages: TranscriptMessage[] = [{ id: 'parent', role: 'assistant', parts: [
      { type: 'toolCall', name: 'task_start', args: { agent: 'scout', prompt: 'Inspect source', cwd: '/repo' } },
      { type: 'toolResult', name: 'task_start', text: 'started task_1', details: { worker: { activities: [{ tool: 'read', args: { path: 'src/a.ts', offset: 42 }, status: 'completed' }], waiting_ui_requests: [{ id: 'confirm' }] } } },
      { type: 'toolCall', name: 'task_start', args: { agent: 'oracle', prompt: 'Review source' } },
      { type: 'toolResult', name: 'task_start', text: 'started task_2' },
    ] }]
    await act(async () => root.render(<SpecialistsPanel messages={messages} selectedId="task_1" onSelect={onSelect} cwd="/repo" />))
    const rows = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    expect(rows.map((row) => row.querySelector('strong')?.textContent)).toEqual(['scout', 'oracle'])
    expect(rows[0].getAttribute('aria-label')).toContain('Waiting for input')
    const details = container.querySelector<HTMLDetailsElement>('.specialist-header__details')!
    expect(details.open).toBe(false)
    expect(details.querySelector('summary')?.textContent).toContain('Waiting for input')
    await act(async () => details.querySelector('summary')!.click())
    expect(details.open).toBe(true)
    expect(details.textContent).toContain('task_1')
    expect(details.textContent).toContain('Inspect source')
    await act(async () => rows[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
    expect(onSelect).toHaveBeenCalledWith('task_2')
    const filesSummary = container.querySelector<HTMLElement>('.specialist-files summary')!
    expect(filesSummary.textContent).toContain('1')
    await act(async () => filesSummary.click())
    const source = container.querySelector<HTMLButtonElement>('.specialist-files button')!
    expect(source.textContent).toContain('/repo/src/a.ts:42')
    await act(async () => source.click())
    expect(openInVsCode).toHaveBeenCalledWith('/repo/src/a.ts', 42)
    expect(container.textContent).toContain('not file locks')
  })
})

describe('dynamic inspector tabs', () => {
  const optionalTabs = ['Agents', 'Changes', 'Files', 'Editor', 'Browser', 'Design', 'Widgets', 'Terminal', 'Session Peek']

  it('pins Overview, lists only unopened views, and activates the selected view', async () => {
    await renderApp()
    expect(tabLabels()).toEqual(['Overview'])
    expect(closeButton('Overview')).toBeNull()
    expect(addButton()?.querySelector('svg')).not.toBeNull()
    const items = await openPicker()
    expect(items.map((item) => item.textContent?.replace(/\d+$/, ''))).toEqual(optionalTabs)
    await act(async () => items[1].click())
    expect(tabLabels()).toEqual(['Overview', 'Changes'])
    expect(activeTab()?.id).toBe('right-dock-tab-dock-main-changes')
    expect(closeButton('Changes')?.closest('[role="tab"]')).toBeNull()
    expect(await openPicker()).toHaveLength(optionalTabs.length - 1)
  })

  it('preserves the selection on inactive close and selects the previous tab on active or middle close', async () => {
    await renderApp()
    await addTab('Files')
    await addTab('Changes')
    await addTab('Agents')
    await act(async () => closeButton('Changes')?.click())
    expect(tabLabels()).toEqual(['Overview', 'Files', 'Agents'])
    expect(activeTab()?.id).toBe('right-dock-tab-dock-main-specialists')
    await act(async () => closeButton('Agents')?.click())
    expect(tabLabels()).toEqual(['Overview', 'Files'])
    expect(activeTab()?.id).toBe('right-dock-tab-dock-main-files')
    expect(document.activeElement).toBe(activeTab())
    const middlePress = new MouseEvent('mousedown', { button: 1, bubbles: true, cancelable: true })
    activeTab()?.dispatchEvent(middlePress)
    expect(middlePress.defaultPrevented).toBe(true)
    await act(async () => { activeTab()?.dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true })) })
    expect(tabLabels()).toEqual(['Overview'])
    expect(activeTab()?.id).toBe('right-dock-tab-dock-main-summary')
    expect(document.activeElement).toBe(activeTab())
  })

  it('moves focus and selection through open tabs in insertion order, including wrapping', async () => {
    await renderApp()
    await addTab('Files')
    await openChangesTab()
    for (const [key, label] of [['ArrowRight', 'Overview'], ['ArrowLeft', 'Changes'], ['Home', 'Overview'], ['ArrowRight', 'Files'], ['End', 'Changes']]) {
      await act(async () => { activeTab()?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })) })
      expect(activeTab()?.getAttribute('aria-label')).toBe(label)
      expect(document.activeElement).toBe(activeTab())
    }
    expect(tabLabels()).toEqual(['Overview', 'Files', 'Changes'])
  })

  it('removes the picker when full, then offers only the closed tab', async () => {
    await renderApp()
    for (const label of optionalTabs) await addTab(label)
    expect(tabLabels()).toEqual(['Overview', ...optionalTabs])
    expect(addButton()).toBeNull()
    expect(document.activeElement).toBe(activeTab())
    await act(async () => closeButton('Changes')?.click())
    expect(tabLabels()).toEqual(['Overview', ...optionalTabs.filter((tab) => tab !== 'Changes')])
    const items = await openPicker()
    expect(items).toHaveLength(1)
    expect(items[0].textContent).toMatch(/^Changes/)
  })

  it('auto-opens a shortcut selection once and restores open tabs after leaving the session', async () => {
    await renderApp()
    await openChangesTab()
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '4', metaKey: true })) })
    expect(activeTab()?.id).toBe('right-dock-tab-dock-main-files')
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', metaKey: true })) })
    expect(tabLabels()).toEqual([])
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(tabLabels()).toEqual(['Overview', 'Changes', 'Files'])
    expect(activeTab()?.id).toBe('right-dock-tab-dock-main-files')
  })

  it('preserves Preview across browser focus, Z-tabs and a new session in the same folder', async () => {
    await renderApp()
    await addTab('Browser')
    const browser = container.querySelector('[data-right-dock-host="browser"] .browser-panel')
    expect(browser).not.toBeNull()
    await act(async () => browser!.querySelector<HTMLButtonElement>('[aria-label="Full width"]')!.click())
    expect(container.querySelector('[aria-label="Exit full width"]')).not.toBeNull()
    expect(container.querySelector('.browser-panel')).toBe(browser)
    await act(async () => browser!.querySelector<HTMLButtonElement>('[aria-label="Exit full width"]')!.click())
    await act(async () => container.querySelector<HTMLButtonElement>('[data-dock-tab="summary"]')!.click())
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true })) })
    expect(container.querySelector('.browser-panel')).toBe(browser)
    expect(tabLabels()).toEqual(['Overview', 'Browser'])
  })

  it('keeps the same terminal pane across toggles, Settings and a new session', async () => {
    await renderApp()
    const key = async (key: string) => act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: key !== 'Escape' }))
    })
    await import('../../apps/desktop/src/components/TerminalDrawer')
    await key('j')
    const terminal = container.querySelector('[data-right-dock-host="terminal"]')
    expect(terminal?.getAttribute('data-right-dock-host-visible')).toBe('true')
    expect(container.querySelectorAll('[data-dock-row]')).toHaveLength(2)
    const drawer = terminal?.querySelector('[aria-label="Integrated terminal"]')
    expect(drawer).toBeInstanceOf(HTMLElement)
    expect(terminal?.querySelector('[aria-label="Resize terminal"]')).toBeNull()
    await key('j')
    expect(terminal?.getAttribute('data-right-dock-host-visible')).toBe('false')
    await key('j')
    await key(',')
    expect(container.querySelector('[data-right-dock-host="terminal"]')).toBe(terminal)
    expect(terminal?.getAttribute('data-right-dock-host-visible')).toBe('false')
    await key('Escape')
    await key('n')
    expect(terminal?.querySelector('[aria-label="Integrated terminal"]')).toBe(drawer)
    expect(container.querySelector('[data-right-dock-host="terminal"]')).toBe(terminal)
    expect(terminal?.getAttribute('data-right-dock-host-visible')).toBe('true')
    expect(container.querySelectorAll('[data-dock-row]')).toHaveLength(2)
  })

  it('splits by shortcut, collapses the last tool and reopens on a shortcut selection', async () => {
    await renderApp()
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '|', shiftKey: true, ctrlKey: true })) })
    expect(container.querySelectorAll('[data-dock-row]')).toHaveLength(2)
    await act(async () => closeButton('Overview')!.click())
    await act(async () => closeButton('Agents')!.click())
    expect(container.querySelector('[aria-label="Toggle inspector"]')?.getAttribute('aria-pressed')).toBe('false')
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '4', ctrlKey: true })) })
    expect(activeTab()?.getAttribute('aria-label')).toBe('Files')
    expect(container.querySelector('[aria-label="Toggle inspector"]')?.getAttribute('aria-pressed')).toBe('true')
  })

  it('supports standalone Inspector selection changes and closes without controlled open tabs', async () => {
    await renderApp()
    const props = observed.inspectorProps[observed.inspectorProps.length - 1]
    const { Inspector } = await import('../../apps/desktop/src/components/Inspector')
    const onTabChange = vi.fn()
    const renderStandalone = (activeTab: InspectorProps['activeTab']) => act(async () => {
      root.render(<Inspector {...props} activeTab={activeTab} openTabs={undefined} onCloseTab={undefined} onTabChange={onTabChange} />)
    })
    await renderStandalone('files')
    expect(tabLabels()).toEqual(['Overview', 'Files'])
    await renderStandalone('changes')
    await renderStandalone('files')
    expect(tabLabels()).toEqual(['Overview', 'Files', 'Changes'])
    await act(async () => closeButton('Changes')?.click())
    expect(tabLabels()).toEqual(['Overview', 'Files'])
    expect(onTabChange).not.toHaveBeenCalled()
    await act(async () => closeButton('Files')?.click())
    expect(onTabChange).toHaveBeenCalledWith('summary')
  })

  it('applies the configured default unless a selection beat the settings load', () => {
    const configured = reduceInspectorTabs(initialInspectorTabs, { type: 'default', tab: 'changes' })
    expect(configured.context).toEqual({ activeTab: 'changes', openTabs: ['summary', 'changes'], detachedTabs: [] })
    const selected = reduceInspectorTabs(initialInspectorTabs, { type: 'select', tab: 'files' })
    const lateDefault = reduceInspectorTabs(selected, { type: 'default', tab: 'changes' })
    expect(lateDefault.context).toEqual({ activeTab: 'files', openTabs: ['summary', 'files'], detachedTabs: [] })
  })

  it('detaches and docks individual tabs while keeping open tab order and docked selection coherent', () => {
    let state = reduceInspectorTabs(initialInspectorTabs, { type: 'select', tab: 'files' })
    state = reduceInspectorTabs(state, { type: 'select', tab: 'browser' })
    expect(state.context).toEqual({ activeTab: 'browser', openTabs: ['summary', 'files', 'browser'], detachedTabs: [] })

    // Detaching the active tab falls back to its left docked neighbor.
    state = reduceInspectorTabs(state, { type: 'detach', tab: 'browser' })
    expect(state.context).toEqual({ activeTab: 'files', openTabs: ['summary', 'files', 'browser'], detachedTabs: ['browser'] })

    // Selecting an already detached tab keeps docked selection untouched.
    const untouched = reduceInspectorTabs(state, { type: 'select', tab: 'browser' })
    expect(untouched.context).toEqual(state.context)

    // Detaching an inactive tab keeps the current docked selection.
    state = reduceInspectorTabs(state, { type: 'detach', tab: 'summary' })
    expect(state.context).toEqual({ activeTab: 'files', openTabs: ['summary', 'files', 'browser'], detachedTabs: ['browser', 'summary'] })

    // Detaching the last remaining docked tab leaves no docked tabs open.
    state = reduceInspectorTabs(state, { type: 'detach', tab: 'files' })
    expect(state.context.detachedTabs).toEqual(['browser', 'summary', 'files'])

    // Docking a tab back activates it and preserves its original insertion order.
    state = reduceInspectorTabs(state, { type: 'dock', tab: 'summary' })
    expect(state.context).toEqual({ activeTab: 'summary', openTabs: ['summary', 'files', 'browser'], detachedTabs: ['browser', 'files'] })

    // Silent dock-all restores all tabs without overwriting the docked active tab.
    state = reduceInspectorTabs(state, { type: 'dockAll', activate: false })
    expect(state.context).toEqual({ activeTab: 'summary', openTabs: ['summary', 'files', 'browser'], detachedTabs: [] })
  })

  it('suppresses focus-visible on pointer tab add/close while keeping it on keyboard navigation', async () => {
    await renderApp()
    const focusSpy = vi.spyOn(HTMLElement.prototype, 'focus')
    const lastFocusArg = (target: HTMLElement | null) =>
      focusSpy.mock.calls.filter((_, idx) => focusSpy.mock.instances[idx] === target).at(-1)?.[0]
    try {
      const items = await openPicker()
      await act(async () => {
        document.dispatchEvent(new Event('pointerdown', { bubbles: true }))
        items[1].click()
      })
      const changesTab = activeTab()
      expect(changesTab?.id).toBe('right-dock-tab-dock-main-changes')
      expect(lastFocusArg(changesTab)).toEqual({ preventScroll: true, focusVisible: false })

      focusSpy.mockClear()
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
        changesTab?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
      })
      const overviewTab = activeTab()
      expect(overviewTab?.id).toBe('right-dock-tab-dock-main-summary')
      expect(lastFocusArg(overviewTab)).toBeUndefined()

      focusSpy.mockClear()
      await act(async () => {
        document.dispatchEvent(new Event('pointerdown', { bubbles: true }))
        closeButton('Changes')?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
      })
      expect(lastFocusArg(overviewTab)).toEqual({ preventScroll: true, focusVisible: false })
    } finally {
      focusSpy.mockRestore()
    }
  })
})

describe('inspector re-render containment', () => {
  it('keeps the memoized inspector subtree mounted across App re-renders on the changes tab', async () => {
    await renderApp()
    await openChangesTab()

    const rendersAfterTabChange = observed.changesPanelRenders
    const appRendersAfterTabChange = observed.inspectorProps.length
    expect(rendersAfterTabChange).toBeGreaterThan(0)

    await toggleSidebar()
    await toggleSidebar()

    // App re-rendered, the memo held: no work reached the inspector subtree.
    expect(observed.inspectorProps.length).toBeGreaterThan(appRendersAfterTabChange)
    expect(observed.changesPanelRenders).toBe(rendersAfterTabChange)
  })

  it('hands the inspector stable messages, git and annotation identities while the changes tab is active', async () => {
    await renderApp()
    const props = observed.inspectorProps
    // The summary tab is the default and does consume the transcript.
    expect(props[props.length - 1].messages.length).toBeGreaterThan(0)

    await openChangesTab()
    const first = props[props.length - 1]
    await toggleSidebar()
    const last = props[props.length - 1]
    expect(last).not.toBe(first)
    // Off the summary tab nothing reads the transcript, so it never reaches the memo boundary.
    expect(last.dock.dockedTabs).toBe(first.dock.dockedTabs)
    expect(last.onCloseTab).toBe(first.onCloseTab)
    expect(last.onTabChange).toBe(first.onTabChange)
    expect(last.messages).toHaveLength(0)
    expect(last.messages).toBe(first.messages)
    expect(last.git).toBe(first.git)
    expect(last.browserAnnotations).toBe(first.browserAnnotations)
    expect(last.automations).toBe(first.automations)
    expect(last.onSelectAgentTab).toBe(first.onSelectAgentTab)
    expect(last.onPreviewContext).toBe(first.onPreviewContext)
    expect(last.onNavigateAgentTab).toBe(first.onNavigateAgentTab)
    expect(last.onGrantProject).toBe(first.onGrantProject)
    expect(last.onOpenAutomation).toBe(first.onOpenAutomation)
    expect(last.onShowBrowserPreview).toBe(first.onShowBrowserPreview)
  })
})

describe('useBrowserAnnotations identity', () => {
  it('keeps one container identity across re-renders and swaps it only when its data changes', async () => {
    const seen: BrowserAnnotationsApi[] = []
    let rerender = () => {}
    function Harness() {
      const [, setTick] = useState(0)
      rerender = () => setTick((tick) => tick + 1)
      seen.push(useBrowserAnnotations())
      return null
    }

    await act(async () => { root.render(<Harness />) })
    await act(async () => { rerender() })
    await act(async () => { rerender() })
    expect(seen.length).toBeGreaterThan(2)
    expect(seen[seen.length - 1]).toBe(seen[0])

    const stable = seen[seen.length - 1]
    await act(async () => {
      stable.add({
        comment: 'Tighten this copy',
        element: { selector: '#cta', tagName: 'BUTTON', id: 'cta', classes: ['btn'], text: 'Join now', rect: { x: 5, y: 6, width: 100, height: 30 } },
        pageUrl: 'https://example.com/',
        pageTitle: 'Example Page',
      })
    })
    const updated = seen[seen.length - 1]
    expect(updated).not.toBe(stable)
    expect(updated.annotations).toHaveLength(1)
  })
})

describe('SpecialistsPanel transcript scoping and loading', () => {
  it('condenses live parent-recorded activity without timestamps and keeps its history available', async () => {
    const messages: TranscriptMessage[] = [{ id: 'parent', role: 'assistant', parts: [
      { type: 'toolCall', name: 'task_start', args: { agent: 'scout', prompt: 'Inspect' } },
      { type: 'toolResult', name: 'task_start', text: 'started task_1', details: { worker: { activities: [
        { tool: 'bash', summary: 'first command', status: 'completed' },
        { tool: 'bash', summary: 'second command', status: 'running' },
      ] } } },
    ] }]
    await act(async () => root.render(<SpecialistsPanel messages={messages} selectedId="task_1" onSelect={vi.fn()} />))
    const group = container.querySelector('.work-group.is-live')!
    expect(group).not.toBeNull()
    expect(group.querySelector('.work-group__current')?.textContent).toContain('second command')
    expect(group.querySelector('.work-group__current')?.textContent).not.toContain('first command')
    await act(async () => group.querySelector<HTMLButtonElement>('.work-group__summary')!.click())
    expect(group.querySelector('.work-group__body')?.textContent).toContain('first command')
    expect(group.querySelector('.work-group__body')?.textContent).toContain('second command')
  })

  it('replaces live disk thinking and tool steps, then folds settled activity with expandable history', async () => {
    let disk: TranscriptMessage[] = [{ id: 'disk', role: 'assistant', streaming: true, parts: [
      { type: 'thinking', text: 'First thought' },
    ] }]
    Object.defineProperty(window, 'apex', { configurable: true, value: { sessions: { read: async () => disk } } })
    const parent = (settled: boolean): TranscriptMessage[] => [{ id: 'parent', role: 'assistant', parts: [
      { type: 'toolCall', name: 'task_start', args: { agent: 'scout', prompt: 'Inspect' } },
      { type: 'toolResult', name: 'task_start', text: 'started task_1', details: { worker: { sessionFile: '/worker.jsonl' } } },
      ...(settled ? [
        { type: 'toolCall' as const, name: 'task_wait', args: { id: 'task_1' } },
        { type: 'toolResult' as const, name: 'task_wait', text: 'lifecycle: settled\n--- result ---\nFinal report' },
      ] : []),
    ] }]
    const render = async (settled = false) => act(async () => root.render(<SpecialistsPanel messages={parent(settled)} selectedId="task_1" onSelect={vi.fn()} />))
    await render()
    expect(container.querySelector('.work-group__current')?.textContent).toContain('First thought')
    disk = [{ id: 'disk', role: 'assistant', streaming: true, parts: [
      { type: 'thinking', text: 'First thought' },
      { type: 'toolCall', id: 'one', name: 'bash', args: { command: 'first command' } },
      { type: 'toolResult', name: 'bash', text: 'first result' },
    ] }]
    // The live panel polls the worker transcript.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1250)) })
    expect(container.querySelector('.work-group__current')?.textContent).toContain('first command')
    expect(container.querySelector('.work-group__current')?.textContent).not.toContain('First thought')
    disk = [{ ...disk[0], parts: [...disk[0].parts,
      { type: 'toolCall', id: 'two', name: 'bash', args: { command: 'second command' } },
      { type: 'toolResult', name: 'bash', text: 'second result' },
      { type: 'thinking', text: 'Latest thought' },
    ] }]
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1250)) })
    let group = container.querySelector('.work-group.is-live')!
    expect(group.querySelector('.work-group__current')?.textContent).toContain('Latest thought')
    expect(group.querySelector('.work-group__current')?.textContent).not.toContain('first command')
    expect(group.querySelector('.work-group__summary')?.textContent).toContain('2 commands')
    await act(async () => group.querySelector<HTMLButtonElement>('.work-group__summary')!.click())
    const history = group.querySelector('.work-group__body')!
    const thought = history.querySelector<HTMLButtonElement>('.activity-thought__summary')!
    expect(thought.getAttribute('aria-expanded')).toBe('false')
    expect(history.textContent).not.toContain('First thought')
    expect(history.textContent).toContain('Latest thought')
    await act(async () => thought.click())
    expect(history.textContent).toContain('First thought')
    expect(group.querySelector('.work-group__body')?.textContent).toContain('first command')
    expect(group.querySelector('.work-group__body')?.textContent).toContain('second command')
    disk = [{ ...disk[0], streaming: false, parts: [...disk[0].parts, { type: 'text', text: 'Final report' },
      { type: 'toolCall', id: 'after', name: 'bash', args: { command: 'after report' } },
      { type: 'toolResult', name: 'bash', text: 'after result' },
    ] }]
    await render(true)
    group = container.querySelector('.work-group')!
    expect(group.classList.contains('is-live')).toBe(false)
    expect(group.querySelector('.work-group__body')?.textContent).toContain('First thought')
    expect(group.querySelector('.work-group__body')?.textContent).not.toContain('Latest thought')
    expect(container.querySelector('.specialist-result')?.textContent).toContain('Final report')
    expect(container.querySelector('.specialist-result .work-group__summary')?.textContent).toContain('1 command')
    expect(container.querySelector('.specialist-result .work-group__summary .ph-terminal-window')).not.toBeNull()
    expect(group.querySelector('.work-group__summary .ph-terminal-window')).not.toBeNull()
    expect(group.querySelector('.work-group__summary .ph-wrench')).toBeNull()
    await act(async () => group.querySelector<HTMLButtonElement>('.work-group__summary')!.click())
    expect(group.querySelector('.work-group__summary')?.getAttribute('aria-expanded')).toBe('false')
    expect(group.querySelector('.work-group__summary')?.textContent).toContain('2 commands')
    expect(group.querySelector('.work-group__body')).toBeNull()
    await act(async () => group.querySelector<HTMLButtonElement>('.work-group__summary')!.click())
    expect(group.querySelector('.work-group__body')?.textContent).toContain('first command')
    expect(group.querySelector('.work-group__body')?.textContent).toContain('second command')
  })

  it.each([
    ['waiting', 'Waiting for input'], ['stopped', 'Stopped'], ['error', 'Failed'], ['closed', 'Closed'],
  ])('preserves %s specialist status without a success receipt', async (status, label) => {
    const details = status === 'waiting' ? { worker: { waiting_ui_requests: [{ id: 'question' }] } } : undefined
    const lifecycle = status === 'stopped' ? 'aborted' : status === 'error' ? 'failed' : status
    const messages: TranscriptMessage[] = [{ id: 'parent', role: 'assistant', parts: [
      { type: 'toolCall', name: 'task_start', args: { agent: 'scout', prompt: 'Inspect' } },
      { type: 'toolResult', name: 'task_start', text: 'started task_1', details },
      ...(status === 'waiting' ? [] : [
        { type: 'toolCall' as const, name: 'task_wait', args: { id: 'task_1' } },
        { type: 'toolResult' as const, name: 'task_wait', text: `lifecycle: ${lifecycle}${status === 'error' ? '\nkill_reason: Worker failed' : ''}`, ...(status === 'error' ? { isError: true } : {}) },
      ]),
    ] }]
    await act(async () => root.render(<SpecialistsPanel messages={messages} selectedId="task_1" onSelect={vi.fn()} />))
    expect(container.querySelector('.specialist-header summary')?.textContent).toContain(label)
    expect(container.querySelector('.turn-receipt')).toBeNull()
    if (status === 'error') expect(container.querySelector('.specialist-header__error')?.textContent).toContain('Worker failed')
  })

  it.each([false, true])('keeps the initial report landing through delayed disk hydration unless the reader scrolls (scrolled: %s)', async (scrolled) => {
    let finishRead: ((messages: TranscriptMessage[]) => void) | undefined
    Object.defineProperty(window, 'apex', { configurable: true, value: { sessions: { read: () => new Promise<TranscriptMessage[]>((resolve) => { finishRead = resolve }) } } })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const body = this.closest<HTMLDivElement>('.specialists-panel__body')
      const offset = body?.textContent?.includes('Earlier worker commentary') ? 900 : 120
      return new DOMRect(0, this.classList.contains('specialist-result') ? offset - (body?.scrollTop ?? 0) : 0, 300, 1000)
    })
    const messages: TranscriptMessage[] = [{ id: 'parent', role: 'assistant', parts: [
      { type: 'toolCall', name: 'task_start', args: { agent: 'scout', prompt: 'Inspect the project' } },
      { type: 'toolResult', name: 'task_start', text: 'started task_1', details: { worker: { sessionFile: '/worker.jsonl' } } },
      { type: 'toolCall', name: 'task_wait', args: { id: 'task_1' } },
      { type: 'toolResult', name: 'task_wait', text: 'lifecycle: settled\n--- result ---\nFinal report' },
    ] }]
    await act(async () => root.render(<SpecialistsPanel messages={messages} selectedId="task_1" onSelect={vi.fn()} />))
    const scroller = container.querySelector<HTMLDivElement>('.specialists-panel__body')!
    expect(scroller.scrollTop).toBe(120)
    await act(async () => scroller.dispatchEvent(new Event('scroll', { bubbles: true })))
    if (scrolled) {
      Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 2000 })
      Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 200 })
      await act(async () => { scroller.scrollTop = 40; scroller.dispatchEvent(new Event('scroll', { bubbles: true })) })
    }
    await act(async () => finishRead?.([{ id: 'disk', role: 'assistant', parts: [
      { type: 'text', text: 'Earlier worker commentary' },
      { type: 'text', text: 'Final report' },
    ] }]))
    expect(scroller.scrollTop).toBe(scrolled ? 40 : 900)
    expect(container.querySelector('.specialist-result')?.textContent).toBe('ResultFinal report')
    Reflect.deleteProperty(window, 'apex')
  })

  it('pauses following while reading, does not repin when a disk transcript arrives, and jumps explicitly', async () => {
    let finishRead: ((messages: TranscriptMessage[]) => void) | undefined
    Object.defineProperty(window, 'apex', { configurable: true, value: { sessions: { read: () => new Promise<TranscriptMessage[]>((resolve) => { finishRead = resolve }) } } })
    const messages: TranscriptMessage[] = [{ id: 'start', role: 'assistant', parts: [
      { type: 'toolCall', name: 'task_start', args: { agent: 'scout', prompt: 'Investigate navigation' } },
      { type: 'toolResult', name: 'task_start', text: 'started task_1', details: { worker: { sessionFile: '/worker.jsonl' } } },
    ] }]
    await act(async () => root.render(<SpecialistsPanel messages={messages} selectedId="task_1" onSelect={vi.fn()} />))
    const scroller = container.querySelector<HTMLDivElement>('.specialists-panel__body')!
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1000 })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 200 })
    await act(async () => { scroller.scrollTop = 100; scroller.dispatchEvent(new Event('scroll', { bubbles: true })) })
    expect(container.querySelector('.specialist-jump')?.textContent).toBe('Jump to latest')
    await act(async () => finishRead?.([{ id: 'disk', role: 'assistant', parts: [{ type: 'text', text: 'Fresh worker commentary' }] }]))
    expect(container.textContent).toContain('Fresh worker commentary')
    expect(scroller.scrollTop).toBe(100)
    await act(async () => container.querySelector<HTMLButtonElement>('.specialist-jump')!.click())
    expect(scroller.scrollTop).toBe(1000)
    expect(container.querySelector('.specialist-jump')).toBeNull()
    Reflect.deleteProperty(window, 'apex')
  })

  it('keeps commentary and tool activity in order and marks only the recorded final report as Result', async () => {
    Object.defineProperty(window, 'apex', { configurable: true, value: { sessions: { read: async (): Promise<TranscriptMessage[]> => [{ id: 'disk', role: 'assistant', parts: [
      { type: 'text', text: 'First commentary' },
      { type: 'toolCall', name: 'bash', args: { command: 'echo inspected' } },
      { type: 'toolResult', name: 'bash', text: 'inspected' },
      { type: 'text', text: 'Second commentary' },
      { type: 'text', text: 'Final report' },
    ] }] } } })
    const messages: TranscriptMessage[] = [{ id: 'parent', role: 'assistant', parts: [
      { type: 'toolCall', name: 'task_start', args: { agent: 'scout', prompt: 'Inspect the project' } },
      { type: 'toolResult', name: 'task_start', text: 'started task_1', details: { worker: { sessionFile: '/worker.jsonl' } } },
      { type: 'toolCall', name: 'task_wait', args: { id: 'task_1' } },
      { type: 'toolResult', name: 'task_wait', text: 'lifecycle: settled\n--- result ---\nFinal report' },
    ] }]
    await act(async () => root.render(<SpecialistsPanel messages={messages} selectedId="task_1" onSelect={vi.fn()} />))
    await act(async () => container.querySelector<HTMLButtonElement>('.work-group__summary')!.click())
    const text = container.querySelector('.specialist-transcript')!.textContent!
    expect(text.indexOf('First commentary')).toBeLessThan(text.indexOf('echo inspected'))
    expect(text.indexOf('echo inspected')).toBeLessThan(text.indexOf('Second commentary'))
    expect(text.indexOf('Second commentary')).toBeLessThan(text.indexOf('Final report'))
    expect(container.querySelector('.specialist-result')?.textContent).toBe('ResultFinal report')
    Reflect.deleteProperty(window, 'apex')
  })

  it('isolates cached worker transcripts across parent sessions and loads task / chain step session files', async () => {
    const readSession = vi.fn(async (filePath: string): Promise<TranscriptMessage[]> => {
      if (filePath.includes('inst-session-a')) {
        return [
          { id: 'sys-a', role: 'system', parts: [{ type: 'text', text: '' }] },
          { id: 'u-a', role: 'user', parts: [{ type: 'text', text: 'Session A full prompt' }] },
          { id: 'a-a', role: 'assistant', parts: [{ type: 'text', text: 'Session A full disk transcript' }] },
        ]
      }
      if (filePath.includes('inst-chain-step-1')) {
        return [
          { id: 'sys-c1', role: 'system', parts: [{ type: 'text', text: '' }] },
          { id: 'u-c1', role: 'user', parts: [{ type: 'text', text: 'Chain step 1 prompt' }] },
          { id: 'sys-c1-note', role: 'system', parts: [{ type: 'text', text: 'Branch summary notice' }] },
          { id: 'a-c1', role: 'assistant', parts: [{ type: 'text', text: 'Chain step 1 full disk transcript' }] },
        ]
      }
      throw new Error('Transcript not found')
    })
    Object.defineProperty(window, 'apex', {
      configurable: true,
      value: { sessions: { read: readSession } },
    })

    const sessionAMessages: TranscriptMessage[] = [
      {
        id: 'm-a',
        role: 'assistant',
        parts: [
          { type: 'toolCall', id: 'call-a', name: 'task_start', args: { agent: 'sidekick', prompt: 'Session A prompt' } },
          { type: 'toolResult', name: 'task_start', text: 'started task_1', details: { worker: { id: 'task_1', instanceId: 'inst-session-a', agent: 'sidekick' } } },
        ],
      },
    ]
    const sessionBMessages: TranscriptMessage[] = [
      {
        id: 'm-b',
        role: 'assistant',
        parts: [
          { type: 'toolCall', id: 'call-b', name: 'task_start', args: { agent: 'sidekick', prompt: 'Session B prompt' } },
          { type: 'toolResult', name: 'task_start', text: 'started task_1', details: { worker: { id: 'task_1', instanceId: 'inst-session-b', agent: 'sidekick' } } },
          { type: 'toolCall', id: 'chain-b', name: 'task_chain', args: { steps: [{ agent: 'scout', prompt: 'Step 1' }, { agent: 'machinist', prompt: 'Step 2' }] } },
          {
            type: 'toolResult',
            name: 'task_chain',
            text: 'step 1 ok scout · 2s\nstep 2 ok machinist · 3s',
            details: {
              steps: [
                { step: 1, agent: 'scout', instanceId: 'inst-chain-step-1', status: 'ok', report: 'Scout report' },
                { step: 2, agent: 'machinist', status: 'ok', report: 'Machinist report' },
              ],
            },
          },
        ],
      },
    ]

    await act(async () => {
      root.render(
        <SpecialistsPanel
          messages={sessionAMessages}
          selectedId="task_1"
          onSelect={vi.fn()}
          homeDir="/home/test"
          sessionKey="session-A"
        />,
      )
    })
    await act(async () => {})
    expect(container.textContent).toContain('Session A full disk transcript')
    expect(container.querySelector('.specialist-header__source')).toBeNull()
    const sessionATurns = [...container.querySelectorAll('.specialist-turn')]
    expect(sessionATurns).toHaveLength(2)
    expect(sessionATurns[0]?.classList.contains('specialist-turn--user')).toBe(true)
    expect(sessionATurns[1]?.classList.contains('specialist-turn--assistant')).toBe(true)

    // Switch to session B where task_1's disk read fails: must never show Session A's transcript.
    await act(async () => {
      root.render(
        <SpecialistsPanel
          messages={sessionBMessages}
          selectedId="task_1"
          onSelect={vi.fn()}
          homeDir="/home/test"
          sessionKey="session-B"
        />,
      )
    })
    await act(async () => {})
    expect(container.textContent).not.toContain('Session A full disk transcript')
    expect(container.querySelector('.specialist-header__source')).not.toBeNull()
    const workOrderToggle = container.querySelector<HTMLButtonElement>('.specialist-turn--user .specialist-turn__toggle')
    expect(workOrderToggle).not.toBeNull()
    expect(workOrderToggle?.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('.specialist-transcript')?.textContent).not.toContain('Session B prompt')
    expect(container.querySelector('.specialist-header__mission')?.textContent).toBe('Session B prompt')

    await act(async () => { workOrderToggle?.click() })
    expect(workOrderToggle?.getAttribute('aria-expanded')).toBe('true')
    expect(container.textContent).toContain('Session B prompt')

    // Select chain step 1 in session B, which has an instanceId on disk.
    await act(async () => {
      root.render(
        <SpecialistsPanel
          messages={sessionBMessages}
          selectedId="chain-b-step-1"
          onSelect={vi.fn()}
          homeDir="/home/test"
          sessionKey="session-B"
        />,
      )
    })
    await act(async () => {})
    expect(container.textContent).toContain('Chain step 1 full disk transcript')
    expect(container.textContent).toContain('Branch summary notice')
    expect(container.querySelector('.specialist-header__source')).toBeNull()
    expect(container.querySelector('.specialist-turn__divider')).toBeNull()

    const bodyScroller = container.querySelector<HTMLDivElement>('.specialists-panel__body')
    expect(bodyScroller).not.toBeNull()
    Object.defineProperty(bodyScroller!, 'scrollHeight', { configurable: true, value: 640 })
    Object.defineProperty(bodyScroller!, 'clientHeight', { configurable: true, value: 240 })
    bodyScroller!.scrollTop = 640

    const updatedSessionBMessages: TranscriptMessage[] = [
      ...sessionBMessages,
      {
        id: 'm-b-2',
        role: 'assistant',
        parts: [
          { type: 'toolCall', id: 'wait-b', name: 'task_wait', args: { id: 'task_1' } },
          {
            type: 'toolResult',
            name: 'task_wait',
            text: 'task_1 settled sidekick · 1 turn\n--- result ---\nNew specialist output at bottom',
            details: { worker: { id: 'task_1', instanceId: 'inst-session-b', agent: 'sidekick', latestText: 'New specialist output at bottom' } },
          },
        ],
      },
    ]
    Object.defineProperty(bodyScroller!, 'scrollHeight', { configurable: true, value: 920 })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return new DOMRect(0, this.classList.contains('specialist-result') ? 120 - bodyScroller!.scrollTop : 0, 300, 100)
    })

    await act(async () => {
      root.render(
        <SpecialistsPanel
          messages={updatedSessionBMessages}
          selectedId="task_1"
          onSelect={vi.fn()}
          homeDir="/home/test"
          sessionKey="session-B"
        />,
      )
    })
    await act(async () => {})
    expect(container.textContent).toContain('New specialist output at bottom')
    expect(container.querySelector('.specialist-result')?.textContent).toContain('ResultNew specialist output at bottom')
    expect(bodyScroller!.scrollTop).toBe(120)
  })
})

describe('RunConfigSection disclosure and formatting', () => {
  it('starts collapsed with a compact summary and expands to show formatted instructions, skills, and extension chips', async () => {
    const effectiveConfig: EffectiveRunConfig = {
      instructionSources: [
        { scope: 'user', kind: 'AGENTS.md', path: '/home/user/.pi/agent/AGENTS.md', bytes: 512 },
        { scope: 'project', kind: 'AGENTS.md', path: '/repo/project/AGENTS.md', bytes: 2458 },
      ],
      skillDirs: [
        { path: '/repo/project/.agents/skills', count: 4 },
      ],
      injectedCapabilities: [
        { capability: 'piFastMode', filename: 'pi-work-fast-mode.ts', present: true },
        { capability: 'schedule', filename: 'apex-schedules.ts', present: false },
      ],
    }
    Object.defineProperty(window, 'apex', {
      configurable: true,
      value: { runtime: { effectiveConfig: vi.fn(async () => effectiveConfig) } },
    })

    const runtime: RuntimeInfo = {
      runtimeId: 'rt-1',
      harness: 'pi',
      cwd: '/repo/project',
      isStreaming: false,
      thinkingLevel: 'high',
      model: { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', provider: 'anthropic' },
    }

    await act(async () => {
      root.render(
        <RunConfigSection
          runtime={runtime}
          behaviorMode="Regular"
          cwd="/repo/project"
          sessionKey="session-1"
        />,
      )
    })
    await act(async () => {})

    const toggle = container.querySelector<HTMLButtonElement>('.run-config__toggle')
    expect(toggle).not.toBeNull()
    expect(toggle?.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('.run-config__summary')?.textContent).toBe('Claude Sonnet 4.6 · high · Regular')
    expect(container.querySelector('.run-config__alert')?.getAttribute('title')).toBe('1 bundled extension missing')
    expect(container.querySelector('.run-config__body')).toBeNull()

    await act(async () => { toggle?.click() })
    expect(toggle?.getAttribute('aria-expanded')).toBe('true')
    const body = container.querySelector('.run-config__body')
    expect(body).not.toBeNull()
    expect(body?.textContent).toContain('2 files · 4 skills')
    expect(body?.textContent).toContain('512 B')
    expect(body?.textContent).toContain('2.4 KB')
    expect(body?.textContent).toContain('.agents/skills')
    expect(body?.textContent).toContain('1/2 bundled')
    expect(body?.textContent).toContain('Fast mode')
    expect(body?.textContent).toContain('Schedules')
    expect(container.querySelector('.run-config__chips li.is-missing')?.textContent).toBe('Schedules')

    Reflect.deleteProperty(window, 'apex')
  })
})

describe('SummaryPanel readiness', () => {
  async function renderReadiness(readiness: Readiness) {
    await act(async () => root.render(<SummaryPanel
      summary={{ toolCount: 0, todos: [], specialists: [] }}
      readiness={readiness}
      git={{ isRepo: false, files: [] }}
      automations={[]}
      onOpenAutomation={vi.fn()}
      onOpenSpecialist={vi.fn()}
    />))
  }

  function expectFailureRow(text: string, state: 'failed' | 'stale') {
    const row = [...container.querySelectorAll('.readiness-list > div')].find((element) => element.textContent === text)
    expect(row, text).toBeDefined()
    expect(row?.classList.contains(`is-${state}`)).toBe(true)
    expect(row?.classList.contains(state === 'stale' ? 'is-failed' : 'is-stale')).toBe(false)
    expect(row?.querySelector(`.status-mark--${state}`)).toBeTruthy()
  }

  it('downgrades a failed check after edits', async () => {
    const render = (changesSince: number) => renderReadiness({ lastEditIndex: changesSince, checks: [{ kind: 'test', outcome: 'failed', changesSince }], reviews: [] })
    await render(0)
    expectFailureRow('Tests · Failed', 'failed')
    await render(2)
    expectFailureRow('Tests · Needs re-run · prior failure (2 later changes)', 'stale')
  })

  it('downgrades a blocking review after an edit and retains the prior verdict', async () => {
    const render = (changesSince: number) => renderReadiness({ lastEditIndex: changesSince, checks: [], reviews: [{ agent: 'oracle', verdict: 'BLOCK', changesSince }] })
    await render(0)
    expectFailureRow('Oracle review · Verdict BLOCK', 'failed')
    await render(1)
    expectFailureRow('Oracle review · Needs re-review · prior BLOCK (1 later change)', 'stale')
  })

  it('displays a task-specific review label when provided', async () => {
    await renderReadiness({ lastEditIndex: -1, checks: [], reviews: [{ agent: 'oracle', label: 'Auth Diff Review', verdict: 'PASS', changesSince: 0 }] })
    expect(container.querySelector('.readiness-list')?.textContent).toContain('Auth Diff Review · Verdict PASS')
  })

  it('scopes the empty readiness message to the task', async () => {
    await renderReadiness({ lastEditIndex: -1, checks: [], reviews: [] })
    expect(container.querySelector('.readiness-list')?.textContent).toContain('No checks detected for this task')
  })
})

describe('SummaryPlan compact disclosure', () => {
  it('caps compact view to 3 in_progress/blocked tasks, excludes cancelled from total, and toggles full ordered list', async () => {
    const todos: PiTodoItemSummary[] = [
      { id: '1', content: 'Done task', status: 'completed' },
      { id: '2', content: 'Active one', status: 'in_progress' },
      { id: '3', content: 'Pending one', status: 'pending' },
      { id: '4', content: 'Blocked one', status: 'blocked', note: 'Waiting on API' },
      { id: '5', content: 'Active two', status: 'in_progress' },
      { id: '6', content: 'Blocked two', status: 'blocked' },
      { id: '7', content: 'Dropped task', status: 'cancelled' },
    ]
    await act(async () => {
      root.render(
        <SummaryPanel
          summary={{ toolCount: 4, todos, specialists: [] }}
          readiness={{ lastEditIndex: -1, checks: [], reviews: [] }}
          sessionKey="session-1"
          git={{ isRepo: false, files: [] }}
          automations={[]}
          onOpenAutomation={vi.fn()}
          onOpenSpecialist={vi.fn()}
        />,
      )
    })

    expect(container.querySelector('.summary-plan h3')?.textContent).toBe('Plan (1/6)')
    const compactTexts = [...container.querySelectorAll<HTMLElement>('.summary-plan [role="listitem"]')].map((item) => item.textContent ?? '')
    expect(compactTexts).toEqual(['Active one', 'Active two', 'Blocked one — Waiting on API'])
    expect(compactTexts).not.toContain('Blocked two')

    const toggle = container.querySelector<HTMLButtonElement>('.summary-plan button[aria-controls]')!
    expect(toggle).not.toBeNull()
    expect(toggle.textContent).toBe('Show all 7 tasks')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    const list = container.querySelector<HTMLElement>('.summary-plan [role="list"]')!
    expect(toggle.getAttribute('aria-controls')).toBe(list.id)
    expect(list.hasAttribute('tabindex')).toBe(false)

    await act(async () => { toggle.click() })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.textContent).toBe('Show current')
    expect(list.getAttribute('tabindex')).toBe('0')
    const expandedItems = [...container.querySelectorAll<HTMLElement>('.summary-plan [role="listitem"]')]
    expect(expandedItems.map((item) => item.textContent ?? '')).toEqual([
      'Done task',
      'Active one',
      'Pending one',
      'Blocked one — Waiting on API',
      'Active two',
      'Blocked two',
      'Dropped task',
    ])
    expect(expandedItems[1]?.classList.contains('is-current')).toBe(true)
    expect(expandedItems[6]?.classList.contains('is-stale')).toBe(true)

    await act(async () => { toggle.click() })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.textContent).toBe('Show all 7 tasks')
    expect(list.hasAttribute('tabindex')).toBe(false)
    expect([...container.querySelectorAll<HTMLElement>('.summary-plan [role="listitem"]')].map((item) => item.textContent ?? '')).toEqual([
      'Active one',
      'Active two',
      'Blocked one — Waiting on API',
    ])
  })

  it('falls back to the first pending task when nothing is active or blocked', async () => {
    await act(async () => {
      root.render(
        <SummaryPanel
          summary={{
            toolCount: 4,
            todos: [
              { id: '1', content: 'First done', status: 'completed' },
              { id: '2', content: 'Next pending', status: 'pending' },
              { id: '3', content: 'Later pending', status: 'pending' },
            ],
            specialists: [],
          }}
          readiness={{ lastEditIndex: -1, checks: [], reviews: [] }}
          sessionKey="session-1"
          git={{ isRepo: false, files: [] }}
          automations={[]}
          onOpenAutomation={vi.fn()}
          onOpenSpecialist={vi.fn()}
        />,
      )
    })
    expect(container.querySelector('.summary-plan h3')?.textContent).toBe('Plan (1/3)')
    expect([...container.querySelectorAll<HTMLElement>('.summary-plan [role="listitem"]')].map((item) => item.textContent ?? '')).toEqual(['Next pending'])
    expect(container.querySelector<HTMLButtonElement>('.summary-plan button[aria-controls]')?.textContent).toBe('Show all 3 tasks')

    await act(async () => {
      root.render(
        <SummaryPanel
          summary={{
            toolCount: 4,
            todos: [{ id: '1', content: 'Only pending', status: 'pending' }],
            specialists: [],
          }}
          readiness={{ lastEditIndex: -1, checks: [], reviews: [] }}
          sessionKey="session-1"
          git={{ isRepo: false, files: [] }}
          automations={[]}
          onOpenAutomation={vi.fn()}
          onOpenSpecialist={vi.fn()}
        />,
      )
    })
    expect([...container.querySelectorAll<HTMLElement>('.summary-plan [role="listitem"]')].map((item) => item.textContent ?? '')).toEqual(['Only pending'])
    expect(container.querySelector<HTMLButtonElement>('.summary-plan button[aria-controls]')).toBeNull()
  })

  it('handles all-completed plans and omits the section when empty', async () => {
    await act(async () => {
      root.render(
        <SummaryPanel
          summary={{
            toolCount: 4,
            todos: [
              { id: '1', content: 'Step one', status: 'completed' },
              { id: '2', content: 'Step two', status: 'completed' },
            ],
            specialists: [],
          }}
          readiness={{ lastEditIndex: -1, checks: [], reviews: [] }}
          sessionKey="session-1"
          git={{ isRepo: false, files: [] }}
          automations={[]}
          onOpenAutomation={vi.fn()}
          onOpenSpecialist={vi.fn()}
        />,
      )
    })
    expect(container.querySelector('.summary-plan h3')?.textContent).toBe('Plan (2/2)')
    expect([...container.querySelectorAll<HTMLElement>('.summary-plan [role="listitem"]')].map((item) => item.textContent ?? '')).toEqual([])
    const toggle = container.querySelector<HTMLButtonElement>('.summary-plan button[aria-controls]')!
    expect(toggle.textContent).toBe('Show all 2 tasks')
    await act(async () => { toggle.click() })
    expect([...container.querySelectorAll<HTMLElement>('.summary-plan [role="listitem"]')].map((item) => item.textContent ?? '')).toEqual(['Step one', 'Step two'])

    await act(async () => {
      root.render(
        <SummaryPanel
          summary={{ toolCount: 4, todos: [], specialists: [] }}
          readiness={{ lastEditIndex: -1, checks: [], reviews: [] }}
          sessionKey="session-1"
          git={{ isRepo: false, files: [] }}
          automations={[]}
          onOpenAutomation={vi.fn()}
          onOpenSpecialist={vi.fn()}
        />,
      )
    })
    expect(container.querySelector('.summary-plan')).toBeNull()
  })

  it('keeps user expansion across progress updates in the same session and resets on a new sessionKey', async () => {
    const initial: PiTodoItemSummary[] = [
      { id: '1', content: 'Setup', status: 'completed' },
      { id: '2', content: 'Build', status: 'in_progress' },
      { id: '3', content: 'Verify', status: 'pending' },
    ]
    await act(async () => {
      root.render(
        <SummaryPanel
          summary={{ toolCount: 4, todos: initial, specialists: [] }}
          readiness={{ lastEditIndex: -1, checks: [], reviews: [] }}
          sessionKey="session-a"
          git={{ isRepo: false, files: [] }}
          automations={[]}
          onOpenAutomation={vi.fn()}
          onOpenSpecialist={vi.fn()}
        />,
      )
    })
    expect([...container.querySelectorAll<HTMLElement>('.summary-plan [role="listitem"]')].map((item) => item.textContent ?? '')).toEqual(['Build'])

    await act(async () => { container.querySelector<HTMLButtonElement>('.summary-plan button[aria-controls]')!.click() })
    expect(container.querySelector<HTMLButtonElement>('.summary-plan button[aria-controls]')?.getAttribute('aria-expanded')).toBe('true')
    expect([...container.querySelectorAll<HTMLElement>('.summary-plan [role="listitem"]')].map((item) => item.textContent ?? '')).toEqual(['Setup', 'Build', 'Verify'])

    const progressed: PiTodoItemSummary[] = [
      { id: '1', content: 'Setup', status: 'completed' },
      { id: '2', content: 'Build', status: 'completed' },
      { id: '3', content: 'Verify', status: 'in_progress' },
    ]
    await act(async () => {
      root.render(
        <SummaryPanel
          summary={{ toolCount: 4, todos: progressed, specialists: [] }}
          readiness={{ lastEditIndex: -1, checks: [], reviews: [] }}
          sessionKey="session-a"
          git={{ isRepo: false, files: [] }}
          automations={[]}
          onOpenAutomation={vi.fn()}
          onOpenSpecialist={vi.fn()}
        />,
      )
    })
    expect(container.querySelector('.summary-plan h3')?.textContent).toBe('Plan (2/3)')
    const sameSessionToggle = container.querySelector<HTMLButtonElement>('.summary-plan button[aria-controls]')
    expect(sameSessionToggle?.getAttribute('aria-expanded')).toBe('true')
    expect(sameSessionToggle?.textContent).toBe('Show current')
    expect([...container.querySelectorAll<HTMLElement>('.summary-plan [role="listitem"]')].map((item) => item.textContent ?? '')).toEqual(['Setup', 'Build', 'Verify'])

    await act(async () => {
      root.render(
        <SummaryPanel
          summary={{ toolCount: 4, todos: progressed, specialists: [] }}
          readiness={{ lastEditIndex: -1, checks: [], reviews: [] }}
          sessionKey="session-b"
          git={{ isRepo: false, files: [] }}
          automations={[]}
          onOpenAutomation={vi.fn()}
          onOpenSpecialist={vi.fn()}
        />,
      )
    })
    const newSessionToggle = container.querySelector<HTMLButtonElement>('.summary-plan button[aria-controls]')
    expect(newSessionToggle?.getAttribute('aria-expanded')).toBe('false')
    expect(newSessionToggle?.textContent).toBe('Show all 3 tasks')
    expect([...container.querySelectorAll<HTMLElement>('.summary-plan [role="listitem"]')].map((item) => item.textContent ?? '')).toEqual(['Verify'])
  })
})

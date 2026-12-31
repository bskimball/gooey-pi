// @vitest-environment jsdom

import {
  createDefaultRightDockLayout,
  type RightDockLayout as RightDockLayoutState,
  type RightDockTabId,
} from 'apex-core/right-dock-layout'
import * as contentMotion from 'apex-ui/ContentMotion'
import { act, useEffect, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  RightDockLayout,
  type RightDockLayoutProps,
} from '../../apps/desktop/src/components/right-dock/RightDockLayout'
import { SessionPeekPanel } from '../../apps/desktop/src/components/right-dock/SessionPeekPanel'
import type { SessionRecord } from '../../apps/desktop/src/types/api'
import { TaskWorkflowContext, type TaskWorkflowContextValue } from '../../apps/desktop/src/lib/task-context'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

class ResizeObserverMock {
  readonly observe = vi.fn()
  readonly unobserve = vi.fn()
  readonly disconnect = vi.fn()
}

let container: HTMLDivElement
let root: Root

function StatefulProbe({
  id,
  onMount,
  onUnmount,
}: {
  id: string
  onMount: (id: string, el: HTMLDivElement) => void
  onUnmount: (id: string) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (ref.current) onMount(id, ref.current)
    return () => onUnmount(id)
  }, [id, onMount, onUnmount])
  return (
    <div ref={ref} data-probe={id}>
      {id}
    </div>
  )
}

function makeHandlers(): Omit<
  RightDockLayoutProps,
  'layout' | 'mountedTabs' | 'renderTab'
> {
  return {
    onSelectTab: vi.fn(),
    onCloseTab: vi.fn(),
    onCloseOtherTabs: vi.fn(),
    onAddTab: vi.fn(),
    onMoveTab: vi.fn(),
    onSplitPane: vi.fn(),
    onResizeColumns: vi.fn(),
    onResizeRows: vi.fn(),
    onEqualizePanes: vi.fn(),
    onFocusPane: vi.fn(),
    onToggleMaximizePane: vi.fn(),
    onClosePane: vi.fn(),
    onPromoteEphemeralPane: vi.fn(),
    onDetachTab: vi.fn(),
  }
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserverMock)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('RightDockLayout pointer alignment', () => {
  const indicator = () => container.querySelector<HTMLElement>('[data-dock-tab-insert]')
  const ghost = () => document.querySelector<HTMLElement>('[data-dock-drag-ghost]')

  async function pointer(type: string, x: number, y: number, target: EventTarget = window, pointerId = 1) {
    await act(async () => {
      target.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId, clientX: x, clientY: y }))
    })
  }

  async function startDrag({ multiple = false, folded = false, activePaneId = 'source' } = {}) {
    const handlers = makeHandlers()
    const layout: RightDockLayoutState = {
      version: 1,
      activePaneId,
      columns: [
        {
          id: 'left', size: 50,
          rows: [{ size: 100, pane: { id: 'source', tabs: ['terminal'], activeTab: 'terminal' } }],
        },
        {
          id: 'right', size: 50,
          rows: [{ size: 100, pane: { id: 'dest', tabs: multiple ? ['summary', 'editor'] : ['summary'], activeTab: 'summary' } }],
        },
      ],
    }
    // Simulate fractional CSS pixels, a header border, and a 20px Close control outside each tab button.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.rightDockRoot) return new DOMRect(100, 40, 605.25, 234)
      const pane = this.closest<HTMLElement>('[data-dock-pane]')?.dataset.dockPane
      const left = pane === 'dest' ? 405.25 : 100
      if (this.dataset.dockPaneHeader) return new DOMRect(left, 40, 300, 34)
      if (this.dataset.dockPaneBody) return new DOMRect(left, 74, 300, 200)
      const list = this.closest<HTMLElement>('[role="tablist"]')
      const slot = this.closest<HTMLElement>('[data-dock-tab-slot]')
      if (list && this === list) return new DOMRect(left + 9, 40, Math.min(180, list.childElementCount * 102.5 - 2), 33)
      if (list && slot) {
        const index = Array.from(list.children).indexOf(slot)
        return new DOMRect(left + 9 + index * 102.5 - list.scrollLeft, 40, this === slot ? 100.5 : 80.5, 33)
      }
      return new DOMRect()
    })
    await act(async () => {
      root.render(
        <RightDockLayout
          {...handlers}
          layout={layout}
          mountedTabs={new Set<RightDockTabId>(['summary', 'editor', 'terminal'])}
          renderTab={() => null}
          canFitTwoColumns={!folded}
          instant
        />,
      )
    })
    for (const header of container.querySelectorAll('[data-dock-pane-header]')) {
      Object.defineProperty(header, 'clientLeft', { value: 1 })
    }
    await pointer('pointerdown', 139, 55, container.querySelector('[data-dock-tab="terminal"]')!)
    return handlers
  }

  it.each([
    [460, 8, 0], // Past the button midpoint, still before the full slot midpoint of 464.5.
    [465, 110.5, 1],
    [512, 110.5, 1], // Over Close.
    [660, 110.5, 1], // Blank header space, marker stays in the gap before Add.
  ])('previews and commits the occupied header slot at x=%i', async (x, left, index) => {
    const handlers = await startDrag()
    await pointer('pointermove', x, 48)
    expect(indicator()?.dataset.dockTabInsert).toBe('dest')
    expect(indicator()?.style.left).toBe(`${left}px`)
    // Grabbed 30px into the source chip. The ghost clears the strip's bottom edge at y=74.
    expect(ghost()?.style.transform).toContain(`clamp(4px, ${x - 30}px,`)
    expect(ghost()?.style.transform).toContain('clamp(4px, 78px,')
    await pointer('pointerup', x, 48)
    expect(handlers.onMoveTab).toHaveBeenCalledWith('terminal', 'dest', index)
    expect(indicator()).toBeNull()
    expect(ghost()).toBeNull()
  })

  it('updates the gap as the list scrolls under a stationary pointer and ignores other pointers', async () => {
    const handlers = await startDrag({ multiple: true })
    await pointer('pointermove', 460, 60)
    expect(indicator()?.style.left).toBe('8px')
    const list = container.querySelector<HTMLElement>('[data-dock-pane-header="dest"] [role="tablist"]')!
    await act(async () => {
      ghost()!.previousElementSibling!.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaX: 20 }))
    })
    expect(list.scrollLeft).toBe(20)
    // jsdom does not emit a native scroll event for a scrollLeft change.
    await act(async () => { list.dispatchEvent(new Event('scroll')) })
    expect(indicator()?.style.left).toBe('89.5px')
    await pointer('pointermove', 200, 150, window, 2)
    await pointer('pointerup', 200, 150, window, 2)
    expect(indicator()?.style.left).toBe('89.5px')
    expect(handlers.onMoveTab).not.toHaveBeenCalled()
    await pointer('pointerup', 460, 60)
    expect(handlers.onMoveTab).toHaveBeenCalledWith('terminal', 'dest', 1)
  })

  it('changes from insertion to a body-aligned top split at the exact header boundary', async () => {
    const handlers = await startDrag()
    await pointer('pointermove', 550, 73)
    expect(indicator()).not.toBeNull()
    await pointer('pointermove', 550, 74)
    expect(indicator()).toBeNull()
    const overlay = container.querySelector<HTMLElement>('[data-dock-drop-body="dest"]')!
    expect(overlay.style).toMatchObject({ left: '305.25px', top: '34px', width: '300px', height: '200px' })
    expect(overlay.querySelector('[data-drop-zone="top"]')).not.toBeNull()
    await pointer('pointermove', 550, 124)
    expect(overlay.querySelector('[data-drop-zone="center"]')).not.toBeNull()
    await pointer('pointermove', 550, 123)
    expect(overlay.querySelector('[data-drop-zone="top"]')).not.toBeNull()
    await pointer('pointerup', 550, 123)
    expect(handlers.onSplitPane).toHaveBeenCalledWith('dest', 'y', { position: 'before', moveTab: 'terminal' })
  })

  it('maps a folded header gap to the owning pane and its local index', async () => {
    const handlers = await startDrag({ folded: true, multiple: true })
    const list = container.querySelector<HTMLElement>('[role="tablist"]')!
    list.scrollLeft = 80
    await pointer('pointermove', 230, 52)
    expect(indicator()?.dataset.dockTabInsert).toBe('source')
    expect(indicator()?.style.left).toBe('132px')
    await pointer('pointerup', 230, 52)
    expect(handlers.onMoveTab).toHaveBeenCalledWith('terminal', 'dest', 1)
  })

  it('routes a folded center drop to the pane whose body is visible', async () => {
    const handlers = await startDrag({ folded: true, activePaneId: 'dest' })
    await pointer('pointermove', 250, 150)
    expect(container.querySelector('[data-dock-drop-body="source"] [data-drop-zone="center"]')).not.toBeNull()
    await pointer('pointerup', 250, 150)
    expect(handlers.onMoveTab).toHaveBeenCalledWith('terminal', 'dest')
  })

  it('uses the release position if the pointer crosses a midpoint after the last preview', async () => {
    const handlers = await startDrag()
    await pointer('pointermove', 460, 55)
    expect(indicator()?.style.left).toBe('8px')
    await pointer('pointerup', 470, 55)
    expect(handlers.onMoveTab).toHaveBeenCalledWith('terminal', 'dest', 1)
  })
})

describe('RightDockLayout', () => {
  it('keeps the outgoing host and portal together but inert, including a rapid reversal', async () => {
    vi.spyOn(contentMotion, 'useInstantMotion').mockReturnValue(false)
    const handlers = makeHandlers()
    async function select(tab: 'summary' | 'files', dockVisible = true) {
      const layout = createDefaultRightDockLayout()
      const pane = layout.columns[0]!.rows[0]!.pane
      pane.tabs = ['summary', 'files']
      pane.activeTab = tab
      await act(async () => {
        root.render(
          <RightDockLayout
            {...handlers}
            layout={layout}
            dockVisible={dockVisible}
            mountedTabs={new Set([tab])}
            renderTab={(id) => <div data-slot={id} />}
            renderTabWindow={(id) => <div data-window={id} />}
          />,
        )
      })
    }

    await select('summary')
    const host = container.querySelector('[data-right-dock-host="summary"]')!
    const portal = container.querySelector('[data-window="summary"]')!
    await select('files')
    expect(host.isConnected).toBe(true)
    expect(portal.isConnected).toBe(true)
    expect(host.hasAttribute('inert')).toBe(true)
    expect(host.getAttribute('aria-hidden')).toBe('true')
    expect(container.querySelector('[role="tabpanel"]')?.getAttribute('data-right-dock-host')).toBe('files')

    await select('summary')
    expect(container.querySelector('[role="tabpanel"]')).toBe(host)
    expect(container.querySelector('[data-window="summary"]')).toBe(portal)
    expect(host.hasAttribute('inert')).toBe(false)
    await select('summary', false)
    expect(host.hasAttribute('inert')).toBe(true)
    expect(host.querySelector('[data-slot="summary"]')).not.toBeNull()
    expect(container.querySelector('[role="tabpanel"]')).toBeNull()
  })

  it('renders quiet single-pane chrome with only Z-tabs and the compact + button', async () => {
    const layout = createDefaultRightDockLayout()
    const handlers = makeHandlers()

    await act(async () => {
      root.render(
        <RightDockLayout
          {...handlers}
          layout={layout}
          mountedTabs={new Set<RightDockTabId>(['summary'])}
          renderTab={(tab) => <div data-rendered={tab}>{tab}</div>}
          instant
        />,
      )
    })

    const header = container.querySelector('[data-dock-pane-header="dock-main"]')
    expect(header).not.toBeNull()
    expect(header?.querySelectorAll('[role="tab"]').length).toBe(1)
    expect(header?.querySelector('[aria-label="Add tool tab"]')).not.toBeNull()
    // Single-pane mode must NOT show permanent Split/Detach/Maximize/Close buttons in the header
    expect(header?.querySelector('[aria-label="Maximize pane"]')).toBeNull()
    expect(header?.querySelector('[aria-label="Restore pane size"]')).toBeNull()
    expect(header?.querySelector('[aria-label="Split pane right"]')).toBeNull()
    expect(header?.querySelector('[aria-label="Split pane down"]')).toBeNull()
    expect(header?.querySelector('[aria-label="Close pane"]')).toBeNull()
  })

  it('preserves flat host DOM node identity and parent without reparenting across Z-switch, Y-split, X-split, folding, maximize, and browser focus', async () => {
    const mountedNodes = new Map<string, HTMLDivElement>()
    const mountCount = new Map<string, number>()
    const unmountCount = new Map<string, number>()

    const onMount = (id: string, el: HTMLDivElement) => {
      mountedNodes.set(id, el)
      mountCount.set(id, (mountCount.get(id) ?? 0) + 1)
    }
    const onUnmount = (id: string) => {
      unmountCount.set(id, (unmountCount.get(id) ?? 0) + 1)
    }

    const handlers = makeHandlers()
    const mountedTabs = new Set<RightDockTabId>(['summary', 'browser', 'terminal'])
    const renderTab = (tab: RightDockTabId) => (
      <StatefulProbe id={tab} onMount={onMount} onUnmount={onUnmount} />
    )

    // 1. Initial single pane with browser active behind summary
    const singleSummaryActive: RightDockLayoutState = {
      version: 1,
      activePaneId: 'dock-main',
      columns: [
        {
          id: 'col-1',
          size: 100,
          rows: [
            {
              size: 100,
              pane: { id: 'dock-main', tabs: ['summary', 'browser'], activeTab: 'browser' },
            },
          ],
        },
      ],
    }

    await act(async () => {
      root.render(
        <RightDockLayout
          {...handlers}
          layout={singleSummaryActive}
          mountedTabs={mountedTabs}
          renderTab={renderTab}
          instant
        />,
      )
    })

    const hostsLayer = container.querySelector('[data-right-dock-hosts="true"]')
    const initialBrowserHost = container.querySelector('[data-right-dock-host="browser"]')
    const initialBrowserProbe = mountedNodes.get('browser')
    expect(hostsLayer).not.toBeNull()
    expect(initialBrowserHost).not.toBeNull()
    expect(initialBrowserProbe).toBeDefined()
    expect(initialBrowserHost?.parentElement).toBe(hostsLayer)
    expect(initialBrowserHost?.getAttribute('data-right-dock-host-visible')).toBe('true')

    const assertBrowserIntact = (expectedVisible: boolean) => {
      const currentHostsLayer = container.querySelector('[data-right-dock-hosts="true"]')
      const currentHost = container.querySelector('[data-right-dock-host="browser"]')
      const currentProbe = container.querySelector('[data-probe="browser"]')
      expect(currentHostsLayer).toBe(hostsLayer)
      expect(currentHost).toBe(initialBrowserHost)
      expect(currentHost?.parentElement).toBe(hostsLayer)
      expect(currentProbe).toBe(initialBrowserProbe)
      expect(currentHost?.getAttribute('data-right-dock-host-visible')).toBe(
        expectedVisible ? 'true' : 'false',
      )
      expect(mountCount.get('browser')).toBe(1)
      expect(unmountCount.get('browser') ?? 0).toBe(0)
    }

    // 2. Z-switch to summary (browser hidden in flat layer, never reparented)
    const zSwitched: RightDockLayoutState = {
      ...singleSummaryActive,
      columns: [
        {
          ...singleSummaryActive.columns[0]!,
          rows: [
            {
              size: 100,
              pane: { id: 'dock-main', tabs: ['summary', 'browser'], activeTab: 'summary' },
            },
          ],
        },
      ],
    }
    await act(async () => {
      root.render(
        <RightDockLayout
          {...handlers}
          layout={zSwitched}
          mountedTabs={mountedTabs}
          renderTab={renderTab}
          instant
        />,
      )
    })
    assertBrowserIntact(false)

    // 3. Y-split: summary top, browser bottom
    const ySplit: RightDockLayoutState = {
      version: 1,
      activePaneId: 'dock-bottom',
      columns: [
        {
          id: 'col-1',
          size: 100,
          rows: [
            { size: 50, pane: { id: 'dock-main', tabs: ['summary'], activeTab: 'summary' } },
            { size: 50, pane: { id: 'dock-bottom', tabs: ['browser'], activeTab: 'browser' } },
          ],
        },
      ],
    }
    await act(async () => {
      root.render(
        <RightDockLayout
          {...handlers}
          layout={ySplit}
          mountedTabs={mountedTabs}
          renderTab={renderTab}
          instant
        />,
      )
    })
    assertBrowserIntact(true)

    // 4. X-split: summary col-1, browser col-2
    const xSplit: RightDockLayoutState = {
      version: 1,
      activePaneId: 'dock-right',
      columns: [
        {
          id: 'col-1',
          size: 50,
          rows: [{ size: 100, pane: { id: 'dock-main', tabs: ['summary'], activeTab: 'summary' } }],
        },
        {
          id: 'col-2',
          size: 50,
          rows: [
            { size: 100, pane: { id: 'dock-right', tabs: ['browser'], activeTab: 'browser' } },
          ],
        },
      ],
    }
    await act(async () => {
      root.render(
        <RightDockLayout
          {...handlers}
          layout={xSplit}
          mountedTabs={mountedTabs}
          renderTab={renderTab}
          instant
        />,
      )
    })
    assertBrowserIntact(true)

    // 5. Narrow-width folding (col-2 folds into col-1 without reparenting browser)
    await act(async () => {
      root.render(
        <RightDockLayout
          {...handlers}
          layout={xSplit}
          mountedTabs={mountedTabs}
          canFitTwoColumns={false}
          renderTab={renderTab}
          instant
        />,
      )
    })
    assertBrowserIntact(true)

    // 6. Maximize dock-main (hides browser) then restore
    const maximizedMain: RightDockLayoutState = { ...xSplit, maximizedPaneId: 'dock-main' }
    await act(async () => {
      root.render(
        <RightDockLayout
          {...handlers}
          layout={maximizedMain}
          mountedTabs={mountedTabs}
          renderTab={renderTab}
          instant
        />,
      )
    })
    assertBrowserIntact(false)

    // 7. Browser focus active expands browser without reparenting
    await act(async () => {
      root.render(
        <RightDockLayout
          {...handlers}
          layout={xSplit}
          mountedTabs={mountedTabs}
          browserFocus={{ active: true, send: vi.fn() }}
          renderTab={renderTab}
          instant
        />,
      )
    })
    assertBrowserIntact(true)

    // 8. Dock collapsed hides browser without unmounting
    await act(async () => {
      root.render(
        <RightDockLayout
          {...handlers}
          layout={xSplit}
          mountedTabs={mountedTabs}
          dockVisible={false}
          renderTab={renderTab}
          instant
        />,
      )
    })
    assertBrowserIntact(false)
  })

  it('folds column 2 tabs into column 1 when narrow without mutating layout, and routes clicks to real pane IDs', async () => {
    const handlers = makeHandlers()
    const twoColLayout: RightDockLayoutState = {
      version: 1,
      activePaneId: 'dock-left',
      columns: [
        {
          id: 'col-1',
          size: 45,
          rows: [{ size: 100, pane: { id: 'dock-left', tabs: ['summary'], activeTab: 'summary' } }],
        },
        {
          id: 'col-2',
          size: 55,
          rows: [{ size: 100, pane: { id: 'dock-right', tabs: ['editor'], activeTab: 'editor' } }],
        },
      ],
    }

    await act(async () => {
      root.render(
        <RightDockLayout
          {...handlers}
          layout={twoColLayout}
          mountedTabs={new Set<RightDockTabId>(['summary', 'editor'])}
          canFitTwoColumns={false}
          renderTab={(tab) => <div>{tab}</div>}
          instant
        />,
      )
    })

    const dockRoot = container.querySelector('[data-right-dock-root="true"]')
    expect(dockRoot?.getAttribute('data-right-dock-folded')).toBe('true')
    expect(container.querySelectorAll('[data-dock-column]').length).toBe(1)

    const editorTab = container.querySelector<HTMLButtonElement>('[data-dock-tab="editor"]')
    expect(editorTab).not.toBeNull()

    await act(async () => {
      editorTab!.click()
    })

    // Click routes to the real underlying column-2 pane ID ('dock-right')
    expect(handlers.onSelectTab).toHaveBeenCalledWith('editor', 'dock-right')
    // Underlying 2-column layout object remains untouched
    expect(twoColLayout.columns.length).toBe(2)
  })

  it('supports maximize and restore controls cleanly in multi-pane mode', async () => {
    const handlers = makeHandlers()
    const twoRowLayout: RightDockLayoutState = {
      version: 1,
      activePaneId: 'dock-top',
      columns: [
        {
          id: 'col-1',
          size: 100,
          rows: [
            { size: 50, pane: { id: 'dock-top', tabs: ['summary'], activeTab: 'summary' } },
            { size: 50, pane: { id: 'dock-bottom', tabs: ['terminal'], activeTab: 'terminal' } },
          ],
        },
      ],
    }

    await act(async () => {
      root.render(
        <RightDockLayout
          {...handlers}
          layout={twoRowLayout}
          mountedTabs={new Set<RightDockTabId>(['summary', 'terminal'])}
          renderTab={(tab) => <div>{tab}</div>}
          instant
        />,
      )
    })

    expect(container.querySelectorAll('[data-dock-pane]').length).toBe(2)
    const maximizeBtn = container.querySelector<HTMLButtonElement>(
      '[data-dock-pane-header="dock-top"] [aria-label="Maximize pane"]',
    )
    expect(maximizeBtn).not.toBeNull()

    await act(async () => {
      maximizeBtn!.click()
    })
    expect(handlers.onToggleMaximizePane).toHaveBeenCalledWith('dock-top')

    // Now render maximized state
    await act(async () => {
      root.render(
        <RightDockLayout
          {...handlers}
          layout={{ ...twoRowLayout, maximizedPaneId: 'dock-top' }}
          mountedTabs={new Set<RightDockTabId>(['summary', 'terminal'])}
          renderTab={(tab) => <div>{tab}</div>}
          instant
        />,
      )
    })

    expect(container.querySelectorAll('[data-dock-pane]').length).toBe(1)
    const restoreBtn = container.querySelector<HTMLButtonElement>(
      '[data-dock-pane-header="dock-top"] [aria-label="Restore pane size"]',
    )
    expect(restoreBtn).not.toBeNull()
    expect(restoreBtn?.getAttribute('aria-pressed')).toBe('true')

    await act(async () => {
      restoreBtn!.click()
    })
    expect(handlers.onToggleMaximizePane).toHaveBeenLastCalledWith('dock-top')
  })

  it('commits column resize only on pointerup and equalizes on double-click', async () => {
    const handlers = makeHandlers()
    const twoColLayout: RightDockLayoutState = {
      version: 1,
      activePaneId: 'dock-left',
      columns: [
        {
          id: 'col-1',
          size: 50,
          rows: [{ size: 100, pane: { id: 'dock-left', tabs: ['summary'], activeTab: 'summary' } }],
        },
        {
          id: 'col-2',
          size: 50,
          rows: [{ size: 100, pane: { id: 'dock-right', tabs: ['editor'], activeTab: 'editor' } }],
        },
      ],
    }

    await act(async () => {
      root.render(
        <RightDockLayout
          {...handlers}
          layout={twoColLayout}
          mountedTabs={new Set<RightDockTabId>(['summary', 'editor'])}
          renderTab={(tab) => <div>{tab}</div>}
          instant
        />,
      )
    })

    const grid = container.querySelector<HTMLDivElement>('[data-right-dock-grid="true"]')!
    Object.defineProperty(grid, 'clientWidth', { configurable: true, value: 1000 })
    const sash = container.querySelector<HTMLDivElement>('[data-dock-resize-handle="x"]')!
    expect(sash.getAttribute('role')).toBe('separator')
    expect(sash.getAttribute('aria-orientation')).toBe('vertical')

    await act(async () => {
      sash.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: 500 }),
      )
      window.dispatchEvent(
        new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 600 }),
      )
    })

    // Preview updated smoothly without committing during move
    expect(handlers.onResizeColumns).not.toHaveBeenCalled()
    const col1 = container.querySelector<HTMLDivElement>('[data-dock-column="col-1"]')!
    expect(col1.style.flexGrow).toBe('60')

    await act(async () => {
      window.dispatchEvent(
        new PointerEvent('pointerup', { bubbles: true, pointerId: 1, clientX: 600 }),
      )
    })
    expect(handlers.onResizeColumns).toHaveBeenCalledTimes(1)
    expect(handlers.onResizeColumns).toHaveBeenCalledWith([60, 40])

    await act(async () => {
      sash.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    expect(handlers.onEqualizePanes).toHaveBeenCalledTimes(1)
  })

  it('shows ephemeral auto-split Keep affordance and calls onPromoteEphemeralPane', async () => {
    const handlers = makeHandlers()
    const ephemeralLayout: RightDockLayoutState = {
      version: 1,
      activePaneId: 'dock-agents',
      columns: [
        {
          id: 'col-1',
          size: 100,
          rows: [
            { size: 55, pane: { id: 'dock-main', tabs: ['summary'], activeTab: 'summary' } },
            {
              size: 45,
              pane: {
                id: 'dock-agents',
                tabs: ['specialists'],
                activeTab: 'specialists',
                ephemeral: true,
              },
            },
          ],
        },
      ],
    }

    await act(async () => {
      root.render(
        <RightDockLayout
          {...handlers}
          layout={ephemeralLayout}
          mountedTabs={new Set<RightDockTabId>(['summary', 'specialists'])}
          renderTab={(tab) => <div>{tab}</div>}
          instant
        />,
      )
    })

    const ephemeralGroup = container.querySelector('[data-ephemeral-pane="true"]')
    expect(ephemeralGroup).not.toBeNull()
    expect(ephemeralGroup?.textContent).toContain('Auto-split')

    const keepBtn = ephemeralGroup?.querySelector<HTMLButtonElement>('[aria-label="Keep split"]')
    expect(keepBtn).not.toBeNull()
    await act(async () => {
      keepBtn!.click()
    })
    expect(handlers.onPromoteEphemeralPane).toHaveBeenCalledWith('dock-agents')
  })

  it('opens + popover with inline quick actions and disables Split Right when narrow', async () => {
    const handlers = makeHandlers()
    const layout = createDefaultRightDockLayout()

    await act(async () => {
      root.render(
        <RightDockLayout
          {...handlers}
          layout={layout}
          mountedTabs={new Set<RightDockTabId>(['summary'])}
          canFitTwoColumns={false}
          renderTab={(tab) => <div>{tab}</div>}
          instant
        />,
      )
    })

    const addBtn = container.querySelector<HTMLButtonElement>('[aria-label="Add tool tab"]')!
    await act(async () => {
      addBtn.click()
    })

    const terminalRow = document.body.querySelector('[data-add-tab-row="terminal"]')
    expect(terminalRow).not.toBeNull()
    const splitRightBtn = terminalRow?.querySelector<HTMLButtonElement>(
      '[aria-label="Split Terminal right"]',
    )
    const splitDownBtn = terminalRow?.querySelector<HTMLButtonElement>(
      '[aria-label="Split Terminal down"]',
    )
    expect(splitRightBtn?.disabled).toBe(true)
    expect(splitRightBtn?.getAttribute('title')).toBe('Needs a wider window or collapsed sidebar')
    expect(splitDownBtn?.disabled).toBe(false)

    await act(async () => {
      splitDownBtn!.click()
    })
    expect(handlers.onSplitPane).toHaveBeenCalledWith('dock-main', 'y', {
      position: 'after',
      tab: 'terminal',
    })
  })
})

describe('SessionPeekPanel', () => {
  it('renders empty state when no session is selected and invokes actions when populated', async () => {
    const onSwapToMain = vi.fn()
    const onMentionSession = vi.fn()
    const onClose = vi.fn()

    await act(async () => {
      root.render(
        <SessionPeekPanel
          session={null}
          messages={[]}
          loading={false}
          onSwapToMain={onSwapToMain}
          onMentionSession={onMentionSession}
          onClose={onClose}
        />,
      )
    })

    expect(container.textContent).toContain('Alt-click any session in the sidebar')

    const session: SessionRecord = {
      id: 'sess-42',
      harness: 'pi',
      filePath: '/tmp/sess-42.jsonl',
      projectPath: '/repo',
      title: 'Refactor auth middleware',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:05:00.000Z',
      status: 'running',
      model: 'claude-sonnet-4',
      depth: 0,
    }

    await act(async () => {
      root.render(
        <SessionPeekPanel
          session={session}
          messages={[]}
          loading={false}
          liveStatus="Running tools"
          onSwapToMain={onSwapToMain}
          onMentionSession={onMentionSession}
          onClose={onClose}
        />,
      )
    })

    expect(container.textContent).toContain('Refactor auth middleware')
    expect(container.textContent).toContain('Running tools')

    const swapBtn = container.querySelector<HTMLButtonElement>('[aria-label="Swap to main"]')
    const mentionBtn = container.querySelector<HTMLButtonElement>('[aria-label="Mention session"]')
    const closeBtn = container.querySelector<HTMLButtonElement>('[aria-label="Close session peek"]')

    await act(async () => {
      swapBtn?.click()
      mentionBtn?.click()
      closeBtn?.click()
    })

    expect(onSwapToMain).toHaveBeenCalledWith(session)
    expect(onMentionSession).toHaveBeenCalledWith(session)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('keeps folded column-2 tab focused on header pointerdown and isolates SessionPeekPanel from outer TaskWorkflowContext', async () => {
    const handlers = makeHandlers()
    const twoColLayout: RightDockLayoutState = {
      version: 1,
      activePaneId: 'dock-right',
      columns: [
        {
          id: 'col-1',
          size: 45,
          rows: [{ size: 100, pane: { id: 'dock-left', tabs: ['summary'], activeTab: 'summary' } }],
        },
        {
          id: 'col-2',
          size: 55,
          rows: [{ size: 100, pane: { id: 'dock-right', tabs: ['editor'], activeTab: 'editor' } }],
        },
      ],
    }

    await act(async () => {
      root.render(
        <RightDockLayout
          {...handlers}
          layout={twoColLayout}
          mountedTabs={new Set<RightDockTabId>(['summary', 'editor'])}
          canFitTwoColumns={false}
          renderTab={(tab) => <div>{tab}</div>}
          instant
        />,
      )
    })

    const header = container.querySelector<HTMLElement>('[data-dock-pane-header]')
    expect(header).not.toBeNull()
    await act(async () => {
      header!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    })
    // Header pointerdown while viewing column-2's active tab must focus 'dock-right', never 'dock-left'.
    expect(handlers.onFocusPane).toHaveBeenCalledWith('dock-right')

    // Programmatic layout change while folded must switch the visible tab immediately (single source of truth).
    const switchedToLeft: RightDockLayoutState = { ...twoColLayout, activePaneId: 'dock-left' }
    await act(async () => {
      root.render(
        <RightDockLayout
          {...handlers}
          layout={switchedToLeft}
          mountedTabs={new Set<RightDockTabId>(['summary', 'editor'])}
          canFitTwoColumns={false}
          renderTab={(tab) => <div>{tab}</div>}
          instant
        />,
      )
    })
    expect(container.querySelector('[data-dock-tab="summary"]')?.getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('[data-right-dock-host="summary"]')?.getAttribute('data-right-dock-host-visible')).toBe('true')
    expect(container.querySelector('[data-right-dock-host="editor"]')?.getAttribute('data-right-dock-host-visible')).toBe('false')

    // SessionPeekPanel must provide null TaskWorkflowContext so outer main-session workflow actions never appear.
    const fakeWorkflow = {
      sessionFile: '/tmp/main.jsonl',
      persistedIds: new Set(['msg-1']),
      finished: new Set<string>(),
      isSide: true,
      canEdit: true,
      edit: vi.fn(),
      review: vi.fn(),
      bringBack: vi.fn(),
      attach: vi.fn(),
      startSessionFromExcerpt: vi.fn(),
    } as unknown as TaskWorkflowContextValue

    const session: SessionRecord = {
      id: 'sess-peek',
      harness: 'pi',
      filePath: '/tmp/sess-peek.jsonl',
      projectPath: '/repo',
      title: 'Peeked thread',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:05:00.000Z',
      status: 'idle',
      depth: 0,
    }

    await act(async () => {
      root.render(
        <TaskWorkflowContext.Provider value={fakeWorkflow}>
          <SessionPeekPanel
            session={session}
            messages={[
              { id: 'msg-1', role: 'user', timestamp: 1, parts: [{ type: 'text', text: 'Original prompt' }] },
              { id: 'msg-2', role: 'assistant', timestamp: 2, parts: [{ type: 'text', text: 'Assistant answer' }] },
            ]}
            loading={false}
            onSwapToMain={vi.fn()}
            onClose={vi.fn()}
          />
        </TaskWorkflowContext.Provider>,
      )
    })

    expect(container.textContent).toContain('Original prompt')
    expect(container.querySelector('button[aria-label*="Edit"]')).toBeNull()
    expect(container.querySelector('button[aria-label="Mention session"]')).toBeNull()
  })
})

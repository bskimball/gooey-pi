// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeSpecialistDockTabId } from 'apex-core/right-dock-layout'
import { SpecialistsPanel } from '../../apps/desktop/src/components/inspector/SpecialistsPanel'
import { RightDockTabBar } from '../../apps/desktop/src/components/right-dock/RightDockTabBar'
import type { RightDockSpecialistTabInfo } from '../../apps/desktop/src/components/right-dock/rightDockTabs'
import {
  resetSpecialistWorkerWatchState,
  subscribeSpecialistWorkerFile,
} from '../../apps/desktop/src/lib/specialist-worker-watch'
import type { TranscriptMessage } from '../../apps/desktop/src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function mount(node: React.ReactElement) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => root.render(node))
  return {
    container,
    rerender: (next: React.ReactElement) => act(() => root.render(next)),
    unmount: () => {
      act(() => root.unmount())
      container.remove()
    },
  }
}

describe('multi-worker transcript watch coordinator', () => {
  afterEach(() => {
    resetSpecialistWorkerWatchState()
    delete (window as unknown as { apex?: unknown }).apex
  })

  it('watches the union of all mounted live worker files without clobbering sibling tabs', () => {
    const watchWorkers = vi.fn().mockResolvedValue(undefined)
    let emitChange: ((change: { workerFile: string }) => void) | undefined
    const unsubscribePush = vi.fn()
    const onWorkerChanged = vi.fn((handler: (change: { workerFile: string }) => void) => {
      emitChange = handler
      return unsubscribePush
    })
    ;(window as unknown as { apex: unknown }).apex = {
      specialists: { watchWorkers, onWorkerChanged },
    }

    const listenerA = vi.fn()
    const listenerB = vi.fn()
    const unsubA = subscribeSpecialistWorkerFile('/workers/a.jsonl', listenerA)
    expect(watchWorkers).toHaveBeenLastCalledWith(['/workers/a.jsonl'])

    const unsubB = subscribeSpecialistWorkerFile('/workers/b.jsonl', listenerB)
    expect(watchWorkers).toHaveBeenLastCalledWith(['/workers/a.jsonl', '/workers/b.jsonl'])
    expect(onWorkerChanged).toHaveBeenCalledTimes(1)

    emitChange?.({ workerFile: '/workers/b.jsonl' })
    expect(listenerA).not.toHaveBeenCalled()
    expect(listenerB).toHaveBeenCalledTimes(1)

    unsubA()
    expect(watchWorkers).toHaveBeenLastCalledWith(['/workers/b.jsonl'])
    expect(unsubscribePush).not.toHaveBeenCalled()

    unsubB()
    expect(watchWorkers).toHaveBeenLastCalledWith([])
    expect(unsubscribePush).toHaveBeenCalledTimes(1)
  })
})

describe('sub-agent break-out UI affordances', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  const messages: TranscriptMessage[] = [
    {
      id: 'parent',
      role: 'assistant',
      parts: [
        {
          type: 'toolCall',
          id: 'call-sec',
          name: 'task_start',
          args: { agent: 'Security Auditor', task: 'Audit PKCE token storage' },
        },
        {
          type: 'toolResult',
          toolCallId: 'call-sec',
          text: 'started',
          details: { id: 'ntask_1', agent: 'Security Auditor', status: 'running', model: 'claude-opus-4-6' },
        },
        {
          type: 'toolCall',
          id: 'call-ui',
          name: 'task_start',
          args: { agent: 'Frontend Builder', task: 'Build auth callback page' },
        },
        {
          type: 'toolResult',
          toolCallId: 'call-ui',
          text: 'started',
          details: { id: 'ntask_2', agent: 'Frontend Builder', status: 'waiting', model: 'claude-sonnet-4-6' },
        },
      ],
    },
  ]

  it('triggers break-out from the Agents hub header and pill double-click, and shows Focus/Return when broken out', () => {
    const onSelect = vi.fn()
    const onBreakOut = vi.fn()
    const onFocus = vi.fn()
    const onRedock = vi.fn()

    const view = mount(
      createElement(SpecialistsPanel, {
        messages,
        selectedId: 'call-sec',
        onSelect,
        brokenOutIds: new Set<string>(),
        onBreakOutSpecialist: onBreakOut,
        onFocusBrokenOutSpecialist: onFocus,
        onRedockSpecialistToHub: onRedock,
      }),
    )

    const breakOutBtn = view.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Break out Security Auditor into its own tab"]',
    )
    expect(breakOutBtn).not.toBeNull()
    act(() => {
      breakOutBtn!.click()
    })
    expect(onBreakOut).toHaveBeenCalledWith('call-sec', 'auto')

    const uiPill = view.container.querySelector<HTMLButtonElement>('[data-specialist-pill="call-ui"]')
    expect(uiPill).not.toBeNull()
    act(() => {
      uiPill!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    expect(onBreakOut).toHaveBeenCalledWith('call-ui', 'auto')

    view.rerender(
      createElement(SpecialistsPanel, {
        messages,
        selectedId: 'call-sec',
        onSelect,
        brokenOutIds: new Set(['call-sec']),
        onBreakOutSpecialist: onBreakOut,
        onFocusBrokenOutSpecialist: onFocus,
        onRedockSpecialistToHub: onRedock,
      }),
    )

    expect(view.container.querySelector('[data-specialist-pill="call-sec"]')?.getAttribute('data-broken-out')).toBe('true')
    const notice = view.container.querySelector('[data-specialist-broken-out-notice="call-sec"]')
    expect(notice).not.toBeNull()

    const focusBtn = notice!.querySelector<HTMLButtonElement>('button[aria-label="Focus Security Auditor tab"]')
    const returnBtn = notice!.querySelector<HTMLButtonElement>('button[aria-label="Return Security Auditor to Agents"]')
    act(() => {
      focusBtn!.click()
      returnBtn!.click()
    })
    expect(onFocus).toHaveBeenCalledWith('call-sec')
    expect(onRedock).toHaveBeenCalledWith('call-sec')

    view.unmount()
  })

  it('renders broken-out specialist tabs with live status in RightDockTabBar and lists sub-agents in the Add Tab popover', () => {
    const secTab = makeSpecialistDockTabId('spec-sec')
    const uiTab = makeSpecialistDockTabId('spec-ui')
    const specialistTabs = new Map<typeof secTab | typeof uiTab, RightDockSpecialistTabInfo>([
      [
        secTab,
        {
          id: 'spec-sec',
          tabId: secTab,
          label: 'Security Auditor',
          status: 'running',
          model: 'Opus',
          mission: 'Audit PKCE token storage',
        },
      ],
      [
        uiTab,
        {
          id: 'spec-ui',
          tabId: uiTab,
          label: 'Frontend Builder',
          status: 'waiting',
          model: 'Sonnet',
          mission: 'Build auth callback page',
        },
      ],
    ])
    const onSelectTab = vi.fn()
    const onAddTab = vi.fn()
    const onSplitWithTab = vi.fn()

    const view = mount(
      createElement(RightDockTabBar, {
        pane: { id: 'dock-1', tabs: ['specialists', secTab], activeTab: secTab },
        isActivePane: true,
        isMaximized: false,
        visiblePaneCount: 1,
        canSplitX: true,
        canFitTwoColumns: true,
        canSplitY: true,
        canClosePane: false,
        canCloseTab: () => true,
        specialistTabs,
        instant: true,
        onSelectTab,
        onCloseTab: vi.fn(),
        onCloseOtherTabs: vi.fn(),
        onAddTab,
        onSplitWithTab,
        onSplitPane: vi.fn(),
        onFocusPane: vi.fn(),
      }),
    )

    const renderedTab = view.container.querySelector<HTMLButtonElement>(`[data-dock-tab="${secTab}"]`)
    expect(renderedTab).not.toBeNull()
    expect(renderedTab!.textContent).toContain('Security Auditor')
    expect(renderedTab!.getAttribute('data-specialist-status')).toBe('running')

    const hub = view.container.querySelector<HTMLButtonElement>('[data-dock-tab="specialists"]')!
    const strip = hub.closest<HTMLElement>('[role="tablist"]')!
    act(() => {
      hub.focus()
      hub.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(onSelectTab).toHaveBeenCalledWith(secTab)
    expect(document.activeElement).toBe(renderedTab)
    Object.defineProperties(strip, { clientWidth: { value: 230 }, scrollWidth: { value: 480 } })
    strip.dispatchEvent(new WheelEvent('wheel', { deltaY: 65, bubbles: true }))
    expect(strip.scrollLeft).toBe(65)
    strip.dispatchEvent(new WheelEvent('wheel', { deltaY: 65, ctrlKey: true, bubbles: true }))
    expect(strip.scrollLeft).toBe(65)

    const addBtn = view.container.querySelector<HTMLButtonElement>('button[aria-label="Add tool tab"]')
    expect(addBtn).not.toBeNull()
    act(() => {
      addBtn!.click()
    })

    const subagentRow = document.body.querySelector(`[data-add-tab-row="${uiTab}"]`)
    expect(subagentRow).not.toBeNull()
    const splitRightBtn = subagentRow!.querySelector<HTMLButtonElement>('button[aria-label="Split Frontend Builder right"]')
    expect(splitRightBtn).not.toBeNull()
    act(() => {
      splitRightBtn!.click()
    })
    expect(onSplitWithTab).toHaveBeenCalledWith('x', uiTab)

    view.unmount()
  })
})

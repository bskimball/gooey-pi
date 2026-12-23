// @vitest-environment jsdom

import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Inspector } from '../../apps/desktop/src/components/Inspector'
import { useDetachedInspectorTabs } from '../../apps/desktop/src/components/InspectorWindow'
import { initialInspectorTabs, reduceInspectorTabs } from '../../apps/desktop/src/hooks/inspectorTabsMachine'
import type { ApexApi, GitStatus, InspectorTab } from '../../apps/desktop/src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

interface MockPopup {
  win: Window
  iframe: HTMLIFrameElement
  focus: ReturnType<typeof vi.fn>
  close: () => void
  markClosedSilently: () => void
  dispatchPagehide: () => void
}

function createPopupMock(options: { manualPagehide?: boolean } = {}) {
  const opened: MockPopup[] = []
  let seq = 0
  const openSpy = vi.spyOn(window, 'open').mockImplementation((_url, name) => {
    const iframe = document.createElement('iframe')
    document.body.append(iframe)
    const win = iframe.contentWindow!
    let isClosed = false
    const focus = vi.fn()
    Object.defineProperty(win, 'name', { configurable: true, value: name ?? `popup-${++seq}` })
    Object.defineProperty(win, 'closed', { configurable: true, get: () => isClosed })
    Object.defineProperty(win, 'focus', { configurable: true, value: focus })
    const dispatchPagehide = () => {
      win.dispatchEvent(new Event('pagehide'))
      isClosed = true
      iframe.remove()
    }
    const markClosedSilently = () => {
      isClosed = true
    }
    const close = () => {
      if (isClosed) return
      if (options.manualPagehide) {
        // Match real Electron/Chromium timing: window.closed flips true synchronously
        // on close(), while pagehide fires asynchronously a few ms later.
        isClosed = true
        return
      }
      dispatchPagehide()
    }
    Object.defineProperty(win, 'close', { configurable: true, value: close })
    opened.push({ win, iframe, focus, close, markClosedSilently, dispatchPagehide })
    return win
  })
  return {
    opened,
    cleanup: () => {
      for (const entry of [...opened]) entry.iframe.remove()
      openSpy.mockRestore()
    },
  }
}

let container: HTMLDivElement
let root: Root
let popups: ReturnType<typeof createPopupMock>

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
  })
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: class { observe() {} unobserve() {} disconnect() {} },
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  popups = createPopupMock()
})

afterEach(async () => {
  await act(async () => root.unmount())
  popups.cleanup()
  container.remove()
  Object.defineProperty(window, 'apex', { configurable: true, writable: true, value: undefined })
  vi.restoreAllMocks()
})

interface HarnessProps {
  sessionTitle?: string | null
  visible?: boolean
  prepareInspectorWindow?: () => Promise<string>
  git?: GitStatus
}

const DEFAULT_GIT: GitStatus = { isRepo: false, files: [] }

function Harness({ sessionTitle = 'Demo session', visible = true, prepareInspectorWindow, git = DEFAULT_GIT }: HarnessProps) {
  const [state, setState] = React.useState(initialInspectorTabs)
  const [dockedOpen, setDockedOpen] = React.useState(visible)
  const appApi = React.useMemo(() => ({
    prepareInspectorWindow: prepareInspectorWindow ?? vi.fn(async () => `apex-inspector-${Math.random().toString(36).slice(2)}`),
  }) as unknown as ApexApi['app'], [prepareInspectorWindow])
  const detached = useDetachedInspectorTabs({
    app: appApi,
    sessionTitle,
    openTabs: state.context.openTabs,
    detachedTabs: state.context.detachedTabs,
    onDetachTab: (tab) => setState((prev) => reduceInspectorTabs(prev, { type: 'detach', tab })),
    onDockTab: (tab, activate, openSidebar) => {
      setState((prev) => reduceInspectorTabs(prev, { type: 'dock', tab, activate }))
      if (openSidebar) setDockedOpen(true)
    },
    onDockAll: () => {
      setState((prev) => reduceInspectorTabs(prev, { type: 'dockAll', activate: true }))
      setDockedOpen(true)
    },
    onCloseDetachedTab: (tab) => {
      setState((prev) => reduceInspectorTabs(prev, { type: 'closeDetached', tab }))
    },
    reportError: () => undefined,
  })
  const dockedTabs = state.context.openTabs.filter((tab) => !state.context.detachedTabs.includes(tab))
  const selectTab = (tab: InspectorTab) => {
    if (detached.focusTab(tab)) return
    setState((prev) => reduceInspectorTabs(prev, { type: 'select', tab }))
    setDockedOpen(true)
  }
  return (
    <>
      <button type="button" aria-label="Dock all tabs" onClick={detached.dockAll}>Dock all</button>
      <button type="button" aria-label="Hide docked sidebar" onClick={() => setDockedOpen(false)}>Hide sidebar</button>
      <button type="button" aria-label="Close detached design" onClick={() => detached.closeTab('design')}>Close design</button>
      <button type="button" aria-label="Focus files" onClick={() => detached.focusTab('files')}>Focus files</button>
      <span data-testid="docked-open">{String(dockedOpen)}</span>
      {sessionTitle !== null ? (
        <Inspector
          visible={dockedOpen}
          activeTab={state.context.activeTab}
          openTabs={dockedTabs}
          detachedTabs={state.context.detachedTabs}
          detachedPopups={detached.popups}
          onTabChange={selectTab}
          onCloseTab={(tab) => setState((prev) => reduceInspectorTabs(prev, { type: 'close', tab }))}
          onDetachTab={(tab) => { void detached.detachTab?.(tab) }}
          onDockTab={detached.dockTab}
          onClose={() => setDockedOpen(false)}
          selectedSpecialistId={null}
          onSelectSpecialist={() => undefined}
          messages={[]}
          git={git}
          automations={[]}
          onOpenAutomation={() => undefined}
          browserHome="about:blank"
          browserAnnotations={{
            annotations: [],
            add: vi.fn(),
            remove: vi.fn(),
            clear: vi.fn(),
            handleNavigation: vi.fn(),
            sendSignal: 0,
            focusSignal: 0,
            notifySent: vi.fn(),
            focusComposer: vi.fn(),
          } as never}
          agentBrowserTabs={[]}
          activeAgentTabId={null}
          agentPreviewSelected
          onSelectAgentTab={() => undefined}
          onCloseAgentTab={() => undefined}
          onShowBrowserPreview={() => undefined}
          onAgentSlotRect={() => undefined}
          onPreviewContext={() => undefined}
          previewPointerEvent={null}
          onNavigateAgentTab={() => undefined}
          onRefreshGit={() => undefined}
          onOpenExternal={() => undefined}
          onRevealPath={() => undefined}
          onGrantProject={() => undefined}
        />
      ) : null}
    </>
  )
}

const tabLabels = () => [...container.querySelectorAll('.inspector__tabs [role="tab"]')].map((tab) => tab.getAttribute('aria-label'))
const activeTab = () => container.querySelector<HTMLButtonElement>('.inspector__tabs [role="tab"][aria-selected="true"]')

async function openAddMenu() {
  const button = container.querySelector<HTMLButtonElement>('.inspector__tabs button[aria-label="Add inspector tab"]')!
  expect(button).not.toBeNull()
  await act(async () => button.click())
  const menu = document.getElementById(button.getAttribute('aria-controls') ?? '')!
  return [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
}

async function addTab(label: string) {
  const item = (await openAddMenu()).find((entry) => entry.textContent?.includes(label))
  expect(item).toBeDefined()
  await act(async () => item!.click())
}

describe('per-tab inspector detachment', () => {
  it('detaches multiple tabs into independent windows while keeping remaining tabs docked', async () => {
    await act(async () => { root.render(<Harness />) })
    await addTab('Changes')
    await addTab('Files')
    expect(tabLabels()).toEqual(['Overview', 'Changes', 'Files'])
    expect(activeTab()?.getAttribute('aria-label')).toBe('Files')

    // Detach active Files tab via the header button.
    const detachFiles = container.querySelector<HTMLButtonElement>('button[aria-label="Detach Files tab"]')!
    expect(detachFiles).not.toBeNull()
    await act(async () => { detachFiles.click() })
    await act(async () => {})

    expect(popups.opened).toHaveLength(1)
    const filesPopup = popups.opened[0]
    expect(filesPopup.win.document.title).toBe('Files - Demo session')
    expect(filesPopup.win.document.querySelector('aside[aria-label="Files inspector"]')).not.toBeNull()
    expect(filesPopup.win.document.querySelector('button[aria-label="Dock Files tab"]')).not.toBeNull()
    const filesPanel = filesPopup.win.document.querySelector('[role="tabpanel"]')!
    expect(filesPanel.getAttribute('aria-labelledby')).toBe('inspector-detached-title-files')
    expect(filesPopup.win.document.getElementById('inspector-detached-title-files')?.textContent).toBe('Files')
    // Docked sidebar stays open with the remaining tabs and falls back to Changes.
    expect(tabLabels()).toEqual(['Overview', 'Changes'])
    expect(activeTab()?.getAttribute('aria-label')).toBe('Changes')

    // Detach inactive Overview tab via right-click context menu.
    const overviewTab = container.querySelector<HTMLButtonElement>('#inspector-tab-summary')!
    await act(async () => {
      overviewTab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    })
    const detachOverviewItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((item) => item.textContent?.includes('Detach Overview tab'))
    expect(detachOverviewItem).toBeDefined()
    await act(async () => { detachOverviewItem!.click() })
    await act(async () => {})

    expect(popups.opened).toHaveLength(2)
    const overviewPopup = popups.opened[1]
    expect(overviewPopup.win.document.title).toBe('Overview - Demo session')
    expect(overviewPopup.win.document.querySelector('aside[aria-label="Overview inspector"]')).not.toBeNull()
    expect(tabLabels()).toEqual(['Changes'])
    expect(activeTab()?.getAttribute('aria-label')).toBe('Changes')

    // Selecting a detached tab from the + menu focuses its window instead of opening a duplicate.
    const pickerItems = await openAddMenu()
    const filesMenuItem = pickerItems.find((item) => item.textContent?.includes('Files'))!
    expect(filesMenuItem.querySelector('[aria-label="Open in separate window"]')).not.toBeNull()
    await act(async () => { filesMenuItem.click() })
    expect(filesPopup.focus).toHaveBeenCalledTimes(1)
    expect(popups.opened).toHaveLength(2)
    expect(tabLabels()).toEqual(['Changes'])

    // Detach the final remaining docked tab (Changes) — docked sidebar hides cleanly.
    const detachChanges = container.querySelector<HTMLButtonElement>('button[aria-label="Detach Changes tab"]')!
    await act(async () => { detachChanges.click() })
    await act(async () => {})
    expect(popups.opened).toHaveLength(3)
    const changesPopup = popups.opened[2]
    expect(container.querySelector('.inspector')?.hasAttribute('hidden')).toBe(true)

    // Dock Files back via its window's Dock button; other two windows remain open.
    await act(async () => {
      filesPopup.win.document.querySelector<HTMLButtonElement>('button[aria-label="Dock Files tab"]')?.click()
    })
    expect(filesPopup.win.closed).toBe(true)
    expect(overviewPopup.win.closed).toBe(false)
    expect(changesPopup.win.closed).toBe(false)
    expect(tabLabels()).toEqual(['Files'])
    expect(activeTab()?.getAttribute('aria-label')).toBe('Files')

    // Closing the OS window for Overview docks it back at its original index (0).
    await act(async () => { overviewPopup.close() })
    expect(tabLabels()).toEqual(['Overview', 'Files'])
    expect(activeTab()?.getAttribute('aria-label')).toBe('Overview')

    // Dock remaining Changes tab via dockAll.
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Dock all tabs"]')?.click()
    })
    expect(changesPopup.win.closed).toBe(true)
    expect(tabLabels()).toEqual(['Overview', 'Changes', 'Files'])
  })

  it('drops pending detach requests when the tab closes, Design closes explicitly, or session view unmounts before IPC resolves', async () => {
    let resolveToken!: (token: string) => void
    const prepare = vi.fn(() => new Promise<string>((resolve) => { resolveToken = resolve }))
    await act(async () => { root.render(<Harness prepareInspectorWindow={prepare} />) })
    await addTab('Files')

    // Start detaching Files, then close Files before prepareInspectorWindow resolves.
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Detach Files tab"]')?.click()
    })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Close Files tab"]')?.click()
    })
    expect(tabLabels()).toEqual(['Overview'])

    await act(async () => {
      resolveToken('apex-inspector-stale-closed')
      await Promise.resolve()
    })
    expect(popups.opened).toHaveLength(0)
    expect(tabLabels()).toEqual(['Overview'])

    // Start detaching Design, then receive an explicit Design close before IPC resolves.
    await addTab('Design')
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Detach Design tab"]')?.click()
    })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Close detached design"]')?.click()
    })
    await act(async () => {
      resolveToken('apex-inspector-stale-design')
      await Promise.resolve()
    })
    expect(popups.opened).toHaveLength(0)

    // Start detaching Overview, leave session view (unmounting Inspector), return, then resolve.
    await act(async () => { container.querySelector<HTMLButtonElement>('#inspector-tab-summary')?.click() })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Detach Overview tab"]')?.click()
    })
    await act(async () => { root.render(<Harness sessionTitle={null} prepareInspectorWindow={prepare} />) })
    await act(async () => { root.render(<Harness sessionTitle="Demo session" prepareInspectorWindow={prepare} />) })
    await act(async () => {
      resolveToken('apex-inspector-stale-session')
      await Promise.resolve()
    })
    expect(popups.opened).toHaveLength(0)
    expect(tabLabels()).toEqual(['Overview', 'Design'])
  })

  it('explicitly closing detached Design removes it without reopening sidebar, even if interrupted by leaving session view', async () => {
    popups.cleanup()
    popups = createPopupMock({ manualPagehide: true })
    await act(async () => { root.render(<Harness />) })
    await addTab('Files')
    await addTab('Design')
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Detach Design tab"]')?.click()
    })
    await act(async () => {})
    expect(popups.opened).toHaveLength(1)
    const designPopup = popups.opened[0]
    expect(activeTab()?.getAttribute('aria-label')).toBe('Files')

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Hide docked sidebar"]')?.click()
    })
    expect(container.querySelector('[data-testid="docked-open"]')?.textContent).toBe('false')

    // Explicitly close Design, leave session view BEFORE pagehide arrives, then deliver pagehide.
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Close detached design"]')?.click()
    })
    await act(async () => { root.render(<Harness sessionTitle={null} />) })
    await act(async () => { designPopup.dispatchPagehide() })

    // Returning to session view keeps Design closed and sidebar hidden with Files still active.
    await act(async () => { root.render(<Harness sessionTitle="Demo session" />) })
    expect(container.querySelector('[data-testid="docked-open"]')?.textContent).toBe('false')
    expect(tabLabels()).toEqual(['Overview', 'Files'])
    expect(activeTab()?.getAttribute('aria-label')).toBe('Files')
  })

  it('preserves live Changes commit message across dockAll regardless of native close order and survives interrupted dockAll', async () => {
    popups.cleanup()
    popups = createPopupMock({ manualPagehide: true })
    const dirtyGit: GitStatus = {
      isRepo: true,
      branch: 'main',
      files: [{ path: 'src/app.ts', status: 'M', staged: true, additions: 1, deletions: 0 }],
    }
    await act(async () => { root.render(<Harness git={dirtyGit} />) })
    await addTab('Changes')

    // Detach Overview first, then Changes (so Changes is the deterministic dockAll target).
    await act(async () => { container.querySelector<HTMLButtonElement>('#inspector-tab-summary')?.click() })
    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="Detach Overview tab"]')?.click() })
    await act(async () => {})
    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="Detach Changes tab"]')?.click() })
    await act(async () => {})
    expect(popups.opened).toHaveLength(2)
    const [overviewPopup, changesPopup] = popups.opened

    // Open the Commit modal and type a commit message draft inside the floating Changes panel.
    const commitBtn = [...changesPopup.win.document.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === 'Commit')!
    expect(commitBtn).toBeDefined()
    await act(async () => { commitBtn.click() })
    const floatingInput = changesPopup.win.document.querySelector<HTMLInputElement>('input[placeholder="Describe this change"]')!
    expect(floatingInput).not.toBeNull()
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setValue.call(floatingInput, 'Preserve draft across dock all')
      floatingInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(floatingInput.value).toBe('Preserve draft across dock all')

    // Invoke dockAll and deliver Changes' pagehide FIRST (before Overview closes).
    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="Dock all tabs"]')?.click() })
    await act(async () => { changesPopup.dispatchPagehide() })
    await act(async () => { overviewPopup.dispatchPagehide() })

    expect(tabLabels()).toEqual(['Overview', 'Changes'])
    expect(activeTab()?.getAttribute('aria-label')).toBe('Changes')
    const dockedInput = document.querySelector<HTMLInputElement>('input[placeholder="Describe this change"]')!
    expect(dockedInput).not.toBeNull()
    expect(dockedInput.value).toBe('Preserve draft across dock all')

    // Also verify single-tab Dock button preserves the exact same live draft across close()->pagehide gap.
    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="Detach Changes tab"]')?.click() })
    await act(async () => {})
    const singleChangesPopup = popups.opened[2]
    const singleFloatingInput = singleChangesPopup.win.document.querySelector<HTMLInputElement>('input[placeholder="Describe this change"]')!
    expect(singleFloatingInput).not.toBeNull()
    expect(singleFloatingInput.value).toBe('Preserve draft across dock all')
    await act(async () => {
      singleChangesPopup.win.document.querySelector<HTMLButtonElement>('button[aria-label="Dock Changes tab"]')?.click()
    })
    // Before pagehide arrives (window.closed is already true), Changes must remain mounted!
    expect(singleChangesPopup.win.closed).toBe(true)
    await act(async () => { singleChangesPopup.dispatchPagehide() })
    const redockedInput = document.querySelector<HTMLInputElement>('input[placeholder="Describe this change"]')!
    expect(redockedInput).not.toBeNull()
    expect(redockedInput.value).toBe('Preserve draft across dock all')

    const cancelBtn = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.trim() === 'Cancel')!
    await act(async () => { cancelBtn.click() })

    // Now test interrupted dockAll: detach both again, deliver only the first pagehide, then leave session view.
    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="Detach Changes tab"]')?.click() })
    await act(async () => {})
    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="Detach Overview tab"]')?.click() })
    await act(async () => {})
    const changesPopup2 = popups.opened[3]
    const overviewPopup2 = popups.opened[4]

    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="Dock all tabs"]')?.click() })
    await act(async () => { changesPopup2.dispatchPagehide() })
    await act(async () => { root.render(<Harness sessionTitle={null} git={dirtyGit} />) })
    await act(async () => { overviewPopup2.dispatchPagehide() })
    await act(async () => { root.render(<Harness sessionTitle="Demo session" git={dirtyGit} />) })

    // Neither tab is stuck detached — both are back in the dock and selectable.
    expect(tabLabels()).toEqual(['Overview', 'Changes'])
  })

  it('ignores a delayed once-only pagehide from a superseded popup window', async () => {
    popups.cleanup()
    popups = createPopupMock({ manualPagehide: true })
    await act(async () => { root.render(<Harness />) })
    await addTab('Files')

    // Detach Files, mark the old popup closed WITHOUT firing its pagehide listener yet.
    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="Detach Files tab"]')?.click() })
    await act(async () => {})
    const firstPopup = popups.opened[0]
    firstPopup.markClosedSilently()

    // Focusing reconciles the already-closed window so Files docks back.
    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="Focus files"]')?.click() })
    expect(tabLabels()).toEqual(['Overview', 'Files'])

    // Detach Files into a brand new replacement popup while firstPopup's once-only pagehide is still armed.
    await act(async () => { container.querySelector<HTMLButtonElement>('#inspector-tab-files')?.click() })
    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="Detach Files tab"]')?.click() })
    await act(async () => {})
    const replacementPopup = popups.opened[1]
    expect(replacementPopup.win.closed).toBe(false)
    expect(tabLabels()).toEqual(['Overview'])

    // Now fire firstPopup's still-armed pagehide listener — window-identity guard must ignore it!
    await act(async () => { firstPopup.dispatchPagehide() })
    expect(replacementPopup.win.closed).toBe(false)
    expect(tabLabels()).toEqual(['Overview'])
    expect(replacementPopup.win.document.querySelector('aside[aria-label="Files inspector"]')).not.toBeNull()

    // Cleanly close replacementPopup.
    await act(async () => { replacementPopup.dispatchPagehide() })
    expect(tabLabels()).toEqual(['Overview', 'Files'])
  })

  it('closes detached tab windows when leaving the session view (unmounting Inspector) and restores them docked on return', async () => {
    await act(async () => { root.render(<Harness sessionTitle="Session A" />) })
    await addTab('Changes')
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Detach Changes tab"]')?.click()
    })
    await act(async () => {})
    expect(popups.opened).toHaveLength(1)
    expect(tabLabels()).toEqual(['Overview'])

    // Leaving session view unmounts Inspector and closes the detached tab popup silently.
    await act(async () => { root.render(<Harness sessionTitle={null} />) })
    expect(popups.opened[0].win.closed).toBe(true)

    // Returning to session view shows Changes docked again without stealing active Overview tab.
    await act(async () => { root.render(<Harness sessionTitle="Session A" />) })
    expect(tabLabels()).toEqual(['Overview', 'Changes'])
    expect(activeTab()?.getAttribute('aria-label')).toBe('Overview')
  })
})

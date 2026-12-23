// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAgentDesktopUi, USER_OVERRIDE_COOLDOWN_MS, type UseAgentDesktopUiOptions } from '../../apps/desktop/src/hooks/useAgentDesktopUi'
import type { ApexApi, DesktopUiCommand, DesktopUiCommandResult } from '../../apps/desktop/src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let activeRoot: Root | null = null
let activeContainer: HTMLDivElement | null = null

afterEach(() => {
  if (activeRoot) {
    act(() => { activeRoot?.unmount() })
    activeRoot = null
  }
  activeContainer?.remove()
  activeContainer = null
})

function createHarness(overrides: Partial<UseAgentDesktopUiOptions> = {}) {
  let listener: ((command: DesktopUiCommand) => void) | null = null
  const responses: DesktopUiCommandResult[] = []
  const bridge = {
    desktopUi: {
      onCommand: (cb: (command: DesktopUiCommand) => void) => {
        listener = cb
        return () => { listener = null }
      },
      respond: vi.fn(async (result: DesktopUiCommandResult) => {
        responses.push(result)
      }),
    },
  } as unknown as ApexApi

  const navigate = vi.fn()
  const setInspectorTab = vi.fn()
  const setInspectorOpen = vi.fn()
  const setInspectorExpanded = vi.fn()
  const setSidebarOpen = vi.fn()
  const setTerminalOpen = vi.fn()
  const openSettingsSection = vi.fn()
  const setToast = vi.fn()
  let nowValue = 10_000

  const options: UseAgentDesktopUiOptions = {
    bridge,
    view: 'session',
    activeSessionFilePath: '/sessions/active.jsonl',
    activeRuntimeSessionFile: '/sessions/active.jsonl',
    inspectorOpen: false,
    inspectorTab: 'summary',
    inspectorExpanded: false,
    sidebarOpen: true,
    terminalOpen: false,
    compactLayout: false,
    needsSidebarOverlay: () => false,
    setSidebarDrawerOpen: vi.fn(),
    inspectorDetached: false,
    navigate,
    setInspectorTab,
    setInspectorOpen,
    setInspectorExpanded,
    setSidebarOpen,
    setTerminalOpen,
    openSettingsSection,
    setToast,
    now: () => nowValue,
    ...overrides,
  }

  let handle: ReturnType<typeof useAgentDesktopUi> | null = null
  function Probe() {
    handle = useAgentDesktopUi(options)
    return null
  }

  activeContainer = document.createElement('div')
  document.body.appendChild(activeContainer)
  activeRoot = createRoot(activeContainer)
  act(() => { activeRoot?.render(<Probe />) })

  return {
    noteUserLayoutAction: () => {
      act(() => { handle?.noteUserLayoutAction() })
    },
    responses,
    setNow: (value: number) => { nowValue = value },
    emit: (command: DesktopUiCommand) => {
      act(() => { listener?.(command) })
    },
    mocks: {
      navigate,
      setInspectorTab,
      setInspectorOpen,
      setInspectorExpanded,
      setSidebarOpen,
      setTerminalOpen,
      openSettingsSection,
      setToast,
    },
  }
}

describe('useAgentDesktopUi', () => {
  it('applies ephemeral layout changes when the session is active in session view', () => {
    const { emit, responses, mocks } = createHarness()

    emit({
      requestId: 'req-1',
      sessionFile: '/sessions/active.jsonl',
      action: 'set',
      inspectorTab: 'changes',
      sidebarOpen: false,
      terminalOpen: true,
      reason: 'Opening changes for review',
    })

    expect(mocks.setInspectorTab).toHaveBeenCalledWith('changes')
    expect(mocks.setInspectorOpen).toHaveBeenCalledWith(true)
    expect(mocks.setSidebarOpen).toHaveBeenCalledWith(false)
    expect(mocks.setTerminalOpen).toHaveBeenCalledWith(true)
    expect(mocks.setToast).toHaveBeenCalledWith('Opening changes for review')
    expect(responses[0]).toMatchObject({
      requestId: 'req-1',
      applied: true,
      layout: {
        view: 'session',
        inspectorOpen: true,
        inspectorTab: 'changes',
        sidebarOpen: false,
        terminalOpen: true,
      },
    })
  })

  it('folds the session list without overwriting the docked preference when opening a narrow inspector', () => {
    const { emit, responses, mocks } = createHarness({ compactLayout: true, needsSidebarOverlay: open => open })
    emit({ requestId: 'fold', sessionFile: '/sessions/active.jsonl', action: 'set', inspectorOpen: true })
    expect(mocks.setSidebarOpen).not.toHaveBeenCalled()
    expect(responses[0].layout).toMatchObject({ sidebarOpen: false, inspectorOpen: true })
  })

  it('ignores set commands from a background session', () => {
    const { emit, responses, mocks } = createHarness()

    emit({
      requestId: 'req-bg',
      sessionFile: '/sessions/other.jsonl',
      action: 'set',
      inspectorTab: 'browser',
    })

    expect(mocks.setInspectorTab).not.toHaveBeenCalled()
    expect(mocks.setInspectorOpen).not.toHaveBeenCalled()
    expect(responses[0]).toMatchObject({
      requestId: 'req-bg',
      applied: false,
      reason: 'session_not_active_in_view',
    })
  })

  it('ignores set commands when the user is not in session view', () => {
    const { emit, responses, mocks } = createHarness({ view: 'settings' })

    emit({
      requestId: 'req-view',
      sessionFile: '/sessions/active.jsonl',
      action: 'set',
      inspectorTab: 'changes',
      view: 'session',
    })

    expect(mocks.navigate).not.toHaveBeenCalled()
    expect(mocks.setInspectorTab).not.toHaveBeenCalled()
    expect(responses[0]).toMatchObject({
      requestId: 'req-view',
      applied: false,
      reason: 'session_not_active_in_view',
    })
  })

  it('respects recent manual user layout adjustments and resumes after cooldown', () => {
    const { noteUserLayoutAction, emit, responses, mocks, setNow } = createHarness()

    noteUserLayoutAction()
    setNow(10_000 + USER_OVERRIDE_COOLDOWN_MS - 500)

    emit({
      requestId: 'req-blocked',
      sessionFile: '/sessions/active.jsonl',
      action: 'set',
      inspectorTab: 'files',
    })

    expect(mocks.setInspectorTab).not.toHaveBeenCalled()
    expect(responses[0]).toMatchObject({
      requestId: 'req-blocked',
      applied: false,
      reason: 'user_recently_adjusted_layout',
    })

    setNow(10_000 + USER_OVERRIDE_COOLDOWN_MS + 100)
    emit({
      requestId: 'req-allowed',
      sessionFile: '/sessions/active.jsonl',
      action: 'set',
      inspectorTab: 'files',
    })

    expect(mocks.setInspectorTab).toHaveBeenCalledWith('files')
    expect(responses[1]).toMatchObject({ requestId: 'req-allowed', applied: true })
  })

  it('focuses an already detached inspector tab without opening the docked sidebar or misreporting docked state', () => {
    const { emit, responses, mocks } = createHarness({
      inspectorOpen: false,
      inspectorTab: 'summary',
      isInspectorTabDetached: (tab) => tab === 'browser',
    })

    emit({
      requestId: 'req-detached-browser',
      action: 'set',
      sessionFile: '/sessions/active.jsonl',
      inspectorTab: 'browser',
    })

    expect(mocks.setInspectorTab).toHaveBeenCalledWith('browser')
    expect(mocks.setInspectorOpen).not.toHaveBeenCalled()
    expect(responses).toEqual([
      {
        requestId: 'req-detached-browser',
        applied: true,
        layout: {
          view: 'session',
          inspectorOpen: false,
          inspectorTab: 'summary',
          inspectorExpanded: false,
          sidebarOpen: true,
          terminalOpen: false,
          activeSessionFile: '/sessions/active.jsonl',
        },
      },
    ])
  })

  it('closes the compact sidebar drawer when opening a new docked tab while all tabs were detached', () => {
    const setSidebarDrawerOpen = vi.fn()
    const { emit, responses, mocks } = createHarness({
      compactLayout: true,
      inspectorDetached: true,
      inspectorOpen: true,
      sidebarOpen: true,
      needsSidebarOverlay: (_withInspector, detached) => !detached,
      setSidebarDrawerOpen,
      isInspectorTabDetached: (tab) => tab === 'summary',
    })

    emit({
      requestId: 'req-open-files-docked',
      action: 'set',
      sessionFile: '/sessions/active.jsonl',
      inspectorTab: 'files',
    })

    expect(mocks.setInspectorTab).toHaveBeenCalledWith('files')
    expect(setSidebarDrawerOpen).toHaveBeenCalledWith(false)
    expect(responses).toEqual([
      {
        requestId: 'req-open-files-docked',
        applied: true,
        layout: {
          view: 'session',
          inspectorOpen: true,
          inspectorTab: 'files',
          inspectorExpanded: false,
          sidebarOpen: false,
          terminalOpen: false,
          activeSessionFile: '/sessions/active.jsonl',
        },
      },
    ])
  })
})

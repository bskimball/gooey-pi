// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDesignWorkspace, type DesignWorkspaceApi } from '../../apps/desktop/src/hooks/useDesignWorkspace'
import type { ApexApi, DesignBridgeEvent, DesignBundle, DesignWorkspaceInfo } from '../../apps/desktop/src/types/api'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeWorkspace(slug: string, name = slug): DesignWorkspaceInfo {
  return {
    slug,
    name,
    path: `C:\\repo\\.apex\\designs\\${slug}`,
    scope: 'project',
    createdAt: 1_000,
    updatedAt: 1_000,
    frames: [
      { file: 'index.html', kind: 'html', label: 'Home', x: 0, y: 0, width: 1024, height: 900 },
    ],
  }
}

function makeBundle(file = 'index.html'): DesignBundle {
  return { file, html: '<h1>Hello</h1>', assets: {}, mtimeMs: 1_000, revision: 'rev-1' }
}

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('useDesignWorkspace root watching', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  function setupHarness(initialWorkspaces: DesignWorkspaceInfo[] = []) {
    let workspaces = [...initialWorkspaces]
    const listeners = new Set<(event: DesignBridgeEvent) => void>()
    const watchWorkspace = vi.fn(async (_cwd: string | undefined, _slug: string | null) => ({ watching: _slug !== null }))
    const listWorkspaces = vi.fn(async () => ({
      root: 'C:\\repo\\.apex\\designs',
      scope: 'project' as const,
      workspaces,
    }))
    const readWorkspace = vi.fn(async (_cwd: string | undefined, slug: string) => workspaces.find((ws) => ws.slug === slug) ?? null)
    const readBundle = vi.fn(async (_cwd: string | undefined, _slug: string, file: string) => makeBundle(file))
    const reportState = vi.fn(async () => undefined)
    const onEvent = vi.fn((cb: (event: DesignBridgeEvent) => void) => {
      listeners.add(cb)
      return () => {
        listeners.delete(cb)
      }
    })

    const bridge = {
      design: {
        listWorkspaces,
        readWorkspace,
        readBundle,
        readImageAsset: vi.fn(),
        watchWorkspace,
        reportState,
        onEvent,
      },
    } as unknown as ApexApi

    let latestApi: DesignWorkspaceApi | null = null
    const onOpenDesignTab = vi.fn()
    const onCloseDesignTab = vi.fn()

    function Harness({ isOpen, cwd = 'C:\\repo', sessionFile = 'C:\\repo\\.pi\\session.jsonl' }: { isOpen: boolean; cwd?: string; sessionFile?: string }) {
      latestApi = useDesignWorkspace({
        bridge,
        cwd,
        sessionFile,
        isOpen,
        onOpenDesignTab,
        onCloseDesignTab,
      })
      return null
    }

    return {
      Harness,
      getApi: () => latestApi!,
      setWorkspaces: (next: DesignWorkspaceInfo[]) => {
        workspaces = next
      },
      emit: (event: DesignBridgeEvent) => {
        for (const listener of listeners) listener(event)
      },
      mocks: { watchWorkspace, listWorkspaces, readWorkspace, readBundle, reportState, onOpenDesignTab, onCloseDesignTab },
    }
  }

  it('watches the designs root with empty slug when opened with 0 workspaces and auto-opens newly created workspace across Windows path casing', async () => {
    const harness = setupHarness([])
    const { Harness, mocks } = harness

    act(() => {
      root.render(<Harness isOpen={true} cwd="C:\repo" />)
    })
    await flush()

    expect(mocks.watchWorkspace).toHaveBeenCalledWith('C:\\repo', '')
    expect(harness.getApi().workspaces).toEqual([])
    expect(harness.getApi().activeWorkspace).toBeNull()

    // Simulate agent creating a new workspace folder under .apex/designs/landing/
    const created = makeWorkspace('landing', 'Landing')
    harness.setWorkspaces([created])

    act(() => {
      harness.emit({ type: 'workspace-changed', cwd: 'c:/repo', workspace: '', reason: 'root-changed' })
    })
    await flush()

    expect(harness.getApi().workspaces.map((ws) => ws.slug)).toEqual(['landing'])
    expect(harness.getApi().activeWorkspace?.slug).toBe('landing')
    expect(mocks.readWorkspace).toHaveBeenCalledWith('C:\\repo', 'landing')
    expect(mocks.watchWorkspace).toHaveBeenCalledWith('C:\\repo', 'landing')
  })

  it('does not replace an already active workspace when another workspace is added via root-changed', async () => {
    const first = makeWorkspace('first', 'First')
    const second = makeWorkspace('second', 'Second')
    const harness = setupHarness([first])
    const { Harness, mocks } = harness

    act(() => {
      root.render(<Harness isOpen={true} cwd="C:\repo" />)
    })
    await flush()

    expect(harness.getApi().activeWorkspace?.slug).toBe('first')
    mocks.readWorkspace.mockClear()

    harness.setWorkspaces([second, first])
    act(() => {
      harness.emit({ type: 'workspace-changed', cwd: 'c:\\repo', workspace: '', reason: 'root-changed' })
    })
    await flush()

    expect(harness.getApi().workspaces.map((ws) => ws.slug)).toEqual(['second', 'first'])
    expect(harness.getApi().activeWorkspace?.slug).toBe('first')
    expect(mocks.readWorkspace).not.toHaveBeenCalledWith('C:\\repo', 'second')
  })

  it('ignores workspace-changed events from unrelated cwds and matches open events with Windows casing differences', async () => {
    const created = makeWorkspace('hero', 'Hero')
    const harness = setupHarness([created])
    const { Harness, mocks } = harness

    act(() => {
      root.render(<Harness isOpen={false} cwd="C:\repo" />)
    })
    await flush()
    mocks.listWorkspaces.mockClear()

    act(() => {
      harness.emit({ type: 'workspace-changed', cwd: 'D:\\other-repo', workspace: '', reason: 'root-changed' })
    })
    await flush()
    expect(mocks.listWorkspaces).not.toHaveBeenCalled()

    act(() => {
      harness.emit({ type: 'open', cwd: 'c:/repo/', workspace: 'hero', file: 'index.html' })
    })
    await flush()
    expect(mocks.onOpenDesignTab).toHaveBeenCalledTimes(1)
    expect(mocks.readWorkspace).toHaveBeenCalledWith('C:\\repo', 'hero')
  })

  it('calls watchWorkspace(cwd, null) on close and unmount', async () => {
    const harness = setupHarness([])
    const { Harness, mocks } = harness

    act(() => {
      root.render(<Harness isOpen={true} cwd="C:\repo" />)
    })
    await flush()

    expect(mocks.watchWorkspace).toHaveBeenLastCalledWith('C:\\repo', '')
    mocks.watchWorkspace.mockClear()

    // Close panel -> unwatch
    act(() => {
      root.render(<Harness isOpen={false} cwd="C:\repo" />)
    })
    await flush()
    expect(mocks.watchWorkspace).toHaveBeenCalledWith('C:\\repo', null)

    // Reopen, then unmount -> unwatch
    act(() => {
      root.render(<Harness isOpen={true} cwd="C:\repo" />)
    })
    await flush()
    mocks.watchWorkspace.mockClear()

    act(() => {
      root.unmount()
    })
    expect(mocks.watchWorkspace).toHaveBeenCalledWith('C:\\repo', null)
  })

  it('ignores unscoped close/clear-pins events and does not resurrect watchers after closing mid-load', async () => {
    const created = makeWorkspace('hero', 'Hero')
    const harness = setupHarness([created])
    const { Harness, mocks } = harness
    let resolveRead!: (value: DesignWorkspaceInfo | null) => void
    mocks.readWorkspace.mockImplementationOnce(() => new Promise<DesignWorkspaceInfo | null>((resolve) => { resolveRead = resolve }))

    act(() => {
      root.render(<Harness isOpen={true} cwd="C:\repo" />)
    })
    await flush()

    // Unscoped close event (missing both sessionFile and cwd) must fail closed
    act(() => {
      harness.emit({ type: 'close' })
    })
    expect(mocks.onCloseDesignTab).not.toHaveBeenCalled()

    // Close tab before readWorkspace resolves -> watchWorkspace(cwd, null) runs and late completion must not re-watch
    mocks.watchWorkspace.mockClear()
    act(() => {
      root.render(<Harness isOpen={false} cwd="C:\repo" />)
    })
    await flush()
    expect(mocks.watchWorkspace).toHaveBeenCalledWith('C:\\repo', null)
    mocks.watchWorkspace.mockClear()

    resolveRead(created)
    await flush()
    expect(mocks.watchWorkspace).not.toHaveBeenCalled()
  })
})

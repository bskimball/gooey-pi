// @vitest-environment jsdom
import { pinImage } from '../../apps/desktop/src/components/inspector/design/imageAnnotations'
import { blankDesignBoard } from 'apex-core/design'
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
    vi.useRealTimers()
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
    const readBoard = vi.fn(async () => ({ file: 'plan.board.json', document: blankDesignBoard(), revision: 'one', mtimeMs: 1 }))
    const writeBoard = vi.fn(async () => ({ revision: 'two', mtimeMs: 2 }))
    const saveBoardSnapshot = vi.fn(async () => '/project/.apex/designs/first/.exports/sketch.png')
    const onBoardDraft = vi.fn()
    const readImageAsset = vi.fn(async () => ({ mime: 'image/png', data: 'png' }))
    const addFrame = vi.fn<NonNullable<ApexApi['design']>['addFrame']>()
    const deleteFrame = vi.fn<NonNullable<ApexApi['design']>['deleteFrame']>()
    const duplicateFrame = vi.fn<NonNullable<ApexApi['design']>['duplicateFrame']>()
    const renameFrame = vi.fn<NonNullable<ApexApi['design']>['renameFrame']>()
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
        readBoard, writeBoard, saveBoardSnapshot,
        readImageAsset,
        addFrame,
        deleteFrame,
        duplicateFrame,
        renameFrame,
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
        onBoardDraft,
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
      mocks: {
        watchWorkspace, listWorkspaces, readWorkspace, readBundle, readImageAsset, reportState, onOpenDesignTab, onCloseDesignTab,
        readBoard, writeBoard, saveBoardSnapshot, onBoardDraft,
        addFrame, deleteFrame, duplicateFrame, renameFrame,
      },
    }
  }

  it('loads boards separately, refreshes only the edited board and drafts a saved PNG with semantics', async () => {
    const ws = makeWorkspace('first')
    const file = 'plan.board.json'
    ws.frames.push({ ...ws.frames[0], file, kind: 'whiteboard' })
    const { Harness, mocks, getApi, emit } = setupHarness([ws])
    act(() => root.render(<Harness isOpen />))
    await flush()
    expect(getApi().boards[file].revision).toBe('one')
    await act(async () => { await getApi().applyBoardEdit(file, blankDesignBoard(), 'one') })
    expect(getApi().boards[file].revision).toBe('two')
    mocks.readBoard.mockResolvedValueOnce({ file, document: blankDesignBoard(), revision: 'agent', mtimeMs: 3 })
    act(() => emit({ type: 'workspace-changed', workspace: ws.slug, reason: 'board-written', file }))
    await flush()
    expect(getApi().boards[file].revision).toBe('agent')
    expect(mocks.readBundle).toHaveBeenCalledTimes(1)
    expect(mocks.readImageAsset).not.toHaveBeenCalled()
    const data = new Uint8Array([1, 2])
    await getApi().sendBoardToChat(file, data, 'Start -> Finish')
    expect(mocks.saveBoardSnapshot).toHaveBeenCalledWith('C:\\repo', 'first', file, data)
    expect(mocks.onBoardDraft).toHaveBeenCalledWith(expect.stringMatching(/\.exports\/sketch\.png[\s\S]+Start -> Finish/))
  })

  function mixedWorkspace() {
    const ws = makeWorkspace('first')
    ws.frames.push({ ...ws.frames[0], file: 'logo.png', kind: 'image' })
    return ws
  }

  it('refreshes metadata alone for frame updates and reloads contents for disk edits without listing workspaces', async () => {
    const ws = mixedWorkspace()
    const { Harness, mocks, getApi, setWorkspaces, emit } = setupHarness([ws])
    act(() => root.render(<Harness isOpen />))
    await flush()
    vi.clearAllMocks()
    const updated = { ...ws, frames: ws.frames.map((frame) => ({ ...frame, x: 25 })) }
    setWorkspaces([updated])
    act(() => emit({ type: 'workspace-changed', workspace: ws.slug, reason: 'frame-updated' }))
    await flush()
    expect(getApi().activeWorkspace).toEqual(updated)
    expect(getApi().workspaces).toEqual([updated])
    expect(mocks.readWorkspace).toHaveBeenCalledTimes(1)
    expect(mocks.readBundle).not.toHaveBeenCalled()
    expect(mocks.readImageAsset).not.toHaveBeenCalled()

    act(() => emit({ type: 'workspace-changed', workspace: ws.slug, reason: 'disk-changed' }))
    await flush()
    expect(mocks.readWorkspace).toHaveBeenCalledTimes(2)
    expect(mocks.readBundle).toHaveBeenCalledTimes(1)
    expect(mocks.readImageAsset).toHaveBeenCalledTimes(1)
    expect(mocks.listWorkspaces).not.toHaveBeenCalled()
  })

  it('loads only an added frame and prunes it on delete, including bridge notifications', async () => {
    const ws = mixedWorkspace()
    const { Harness, mocks, getApi, setWorkspaces, emit } = setupHarness([ws])
    act(() => root.render(<Harness isOpen />))
    await flush()
    vi.clearAllMocks()
    const frame = { ...ws.frames[0], file: 'extra.html' }
    const workspace = { ...ws, frames: [...ws.frames, frame] }
    mocks.addFrame.mockResolvedValue({ workspace, frame })
    setWorkspaces([workspace])
    await act(async () => {
      await getApi().addFrame()
      emit({ type: 'workspace-changed', workspace: ws.slug, reason: 'frame-added' })
    })
    expect(getApi().bundles[frame.file]).toEqual(makeBundle(frame.file))
    expect(mocks.readBundle).toHaveBeenCalledWith('C:\\repo', ws.slug, frame.file)
    mocks.deleteFrame.mockResolvedValue(ws)
    setWorkspaces([ws])
    await act(async () => {
      await getApi().deleteFrame(frame.file)
      emit({ type: 'workspace-changed', workspace: ws.slug, reason: 'frame-deleted' })
    })
    expect(Object.keys(getApi().bundles)).toEqual(['index.html'])
    expect(mocks.readBundle).toHaveBeenCalledTimes(1)
    expect(mocks.readImageAsset).not.toHaveBeenCalled()
    expect(mocks.listWorkspaces).not.toHaveBeenCalled()
  })

  it('does not restore a deleted frame when an earlier disk refresh finishes', async () => {
    const ws = mixedWorkspace()
    const { Harness, mocks, getApi, emit } = setupHarness([ws])
    act(() => root.render(<Harness isOpen />))
    await flush()
    let finishRead!: (bundle: DesignBundle) => void
    mocks.readBundle.mockImplementationOnce(() => new Promise<DesignBundle>((resolve) => { finishRead = resolve }))
    act(() => emit({ type: 'workspace-changed', workspace: ws.slug, reason: 'disk-changed' }))
    await flush()
    mocks.deleteFrame.mockResolvedValue({ ...ws, frames: [ws.frames[1]] })
    await act(() => getApi().deleteFrame('index.html'))
    finishRead(makeBundle())
    await flush()
    expect(getApi().bundles).toEqual({})
    expect(Object.keys(getApi().imageAssets)).toEqual(['logo.png'])
  })

  it('reads only the duplicated and renamed images', async () => {
    const ws = mixedWorkspace()
    const { Harness, mocks, getApi } = setupHarness([ws])
    act(() => root.render(<Harness isOpen />))
    await flush()
    vi.clearAllMocks()
    const frame = { ...ws.frames[1], file: 'copy.png' }
    mocks.duplicateFrame.mockResolvedValue({ workspace: { ...ws, frames: [...ws.frames, frame] }, frame })
    await act(() => getApi().duplicateFrame('logo.png'))
    const file = 'renamed.png'
    mocks.renameFrame.mockResolvedValue({ workspace: { ...ws, frames: [...ws.frames, { ...frame, file }] }, file })
    await act(() => getApi().renameFrame(frame.file, file))
    expect(Object.keys(getApi().imageAssets)).toEqual(['logo.png', file])
    expect(getApi().activeFile).toBe(file)
    expect(mocks.readImageAsset.mock.calls).toEqual([['C:\\repo', ws.slug, frame.file], ['C:\\repo', ws.slug, file]])
    expect(mocks.readBundle).not.toHaveBeenCalled()
  })

  it('debounces reports for 150ms and immediately reports open, workspace switches and close', async () => {
    vi.useFakeTimers()
    const { Harness, mocks: { reportState }, getApi } = setupHarness([makeWorkspace('first'), makeWorkspace('second')])
    act(() => root.render(<Harness isOpen={false} />))
    reportState.mockClear()
    act(() => root.render(<Harness isOpen />))
    expect(reportState).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ open: true }))
    await flush()
    expect(reportState).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ workspace: 'first' }))
    reportState.mockClear()
    act(() => getApi().setActiveFile(null))
    vi.advanceTimersByTime(100)
    act(() => getApi().setActiveFile('index.html'))
    vi.advanceTimersByTime(149)
    expect(reportState).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(reportState).toHaveBeenCalledTimes(1)
    expect(reportState).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ activeFile: 'index.html' }))
    act(() => getApi().setActiveFile(null))
    await act(async () => { await getApi().openWorkspace('second') })
    expect(reportState).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ workspace: 'second' }))
    act(() => getApi().setActiveFile(null))
    act(() => root.render(<Harness isOpen={false} />))
    expect(reportState).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ open: false }))
    vi.advanceTimersByTime(200)
    expect(reportState).toHaveBeenCalledTimes(3)
  })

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

  it('keeps the pinned image revision and dimensions when switching workspaces without serializing bytes', async () => {
    const ws = makeWorkspace('first')
    ws.frames = [{ file: 'shot.png', kind: 'image', width: 400, height: 240, x: 0, y: 0 }]
    const { Harness, getApi } = setupHarness([ws, makeWorkspace('second')])
    act(() => root.render(<Harness isOpen />))
    await flush()
    act(() => { getApi().addPin({ file: 'shot.png', tag: 'img', selector: 'img', x: 8, y: 7, note: 'Change it' }) })
    await act(async () => { await getApi().openWorkspace('second') })
    const [pin] = getApi().pins
    expect(pin).toMatchObject({ frameWidth: 400, frameHeight: 240, workspace: 'first' })
    expect(Reflect.get(pin, pinImage)).toEqual({ mime: 'image/png', data: 'png' })
    expect(JSON.stringify(pin)).not.toContain('image/png')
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

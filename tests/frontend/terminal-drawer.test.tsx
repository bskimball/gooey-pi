// @vitest-environment jsdom

import { act, type RefObject } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TerminalDrawer, type TerminalDrawerHandle } from '../../apps/desktop/src/components/TerminalDrawer'
import type { ApexApi, TerminalExitEvent } from '../../apps/desktop/src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

describe('TerminalDrawer project command handle', () => {
  let root: Root
  let container: HTMLDivElement
  let terminalExitListeners: Array<(event: TerminalExitEvent) => void>
  let create: ReturnType<typeof vi.fn>
  let kill: ReturnType<typeof vi.fn>
  let createdTerminalIds: string[]
  let onError: ReturnType<typeof vi.fn<(message: string) => void>>

  beforeEach(() => {
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() }),
    })
    terminalExitListeners = []
    createdTerminalIds = []
    onError = vi.fn()
    let nextTerminalId = 0
    create = vi.fn(async ({ command }: { command?: string }) => {
      if (command === 'fail to spawn') throw new Error('spawn failed')
      const terminalId = `terminal-${nextTerminalId++}`
      createdTerminalIds.push(terminalId)
      return { terminalId, shell: '/bin/sh', command }
    })
    kill = vi.fn(async () => undefined)
    const bridge = {
      terminal: {
        create,
        kill,
        onData: vi.fn(() => () => undefined),
        onExit: vi.fn((callback: (event: TerminalExitEvent) => void) => {
          terminalExitListeners.push(callback)
          return () => undefined
        }),
        bindSession: vi.fn(async () => undefined),
        input: vi.fn(),
        resize: vi.fn(),
        setActiveContext: vi.fn(),
        clearActiveContext: vi.fn(),
      },
    } as unknown as ApexApi
    Object.defineProperty(window, 'apex', { configurable: true, value: bridge })
    Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: class { observe() {} disconnect() {} } })
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.restoreAllMocks()
  })

  function renderDrawer(handle: RefObject<TerminalDrawerHandle | null>) {
    act(() => root.render(<TerminalDrawer ref={handle} cwd="/repo" height={200} minHeight={100} maxHeight={500} defaultHeight={200} onHeightChange={vi.fn()} onClose={vi.fn()} onError={onError} />))
  }

  function createHandle() {
    return { current: null } as RefObject<TerminalDrawerHandle | null>
  }

  it('keeps keyboard focus on the selected tab when navigating across terminal tabs', async () => {
    const handle = createHandle()
    renderDrawer(handle)
    await act(async () => { handle.current?.runCommand('npm run dev', 'Run', vi.fn()) })
    const tabs = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    expect(tabs).toHaveLength(2)
    tabs[1].focus()
    for (const [key, index] of [['Home', 0], ['ArrowLeft', 1], ['ArrowRight', 0], ['End', 1]] as const) {
      await act(async () => {
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
      })
      expect(document.activeElement).toBe(tabs[index])
      expect(tabs[index].getAttribute('aria-selected')).toBe('true')
      expect(tabs[1 - index].tabIndex).toBe(-1)
    }
  })

  it('keeps focus where the user moved it while the shell was starting', async () => {
    let finish!: (result: { terminalId: string; shell: string }) => void
    create.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    renderDrawer(createHandle())
    const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    await act(nextFrame)
    const newTab = container.querySelector<HTMLButtonElement>('[aria-label="New terminal"]')!
    newTab.focus()
    await act(async () => { finish({ terminalId: 'slow-terminal', shell: '/bin/bash' }) })
    await act(nextFrame)
    expect(document.activeElement).toBe(newTab)
    expect(container.querySelector('[role="tab"]')?.textContent).toContain('bash')
  })

  it('runs a labelled command tab and passes the command to terminal.create', async () => {
    const handle = createHandle()
    renderDrawer(handle)
    const onExit = vi.fn()
    await act(async () => {
      handle.current?.runCommand('npm run dev', 'Run', onExit)
      await Promise.resolve()
    })

    expect(Array.from(container.querySelectorAll('[role="tab"]')).some((tab) => tab.textContent?.includes('Run'))).toBe(true)
    expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ command: 'npm run dev' }))
  })

  it('reports tab stops as cancellation without an exit code', () => {
    const handle = createHandle()
    renderDrawer(handle)
    const onExit = vi.fn()
    let tabId = ''
    act(() => { tabId = handle.current?.runCommand('npm run dev', 'Run', onExit) ?? '' })
    act(() => { handle.current?.stopCommand(tabId) })

    expect(onExit).toHaveBeenCalledOnce()
    expect(onExit).toHaveBeenCalledWith({ cancelled: true })
    expect(onExit).not.toHaveBeenCalledWith(expect.objectContaining({ exitCode: expect.any(Number) }))
  })

  it('reports a real terminal exit once even when the tab is closed afterwards', async () => {
    const handle = createHandle()
    renderDrawer(handle)
    const onExit = vi.fn()
    let tabId = ''
    await act(async () => {
      tabId = handle.current?.runCommand('npm run dev', 'Run', onExit) ?? ''
      await Promise.resolve()
    })
    const runTerminalId = createdTerminalIds.at(-1)
    expect(runTerminalId).toBeDefined()
    act(() => {
      terminalExitListeners.forEach((listener) => {
        listener({ terminalId: runTerminalId!, exitCode: 7 })
      })
    })
    act(() => { handle.current?.stopCommand(tabId) })

    expect(onExit).toHaveBeenCalledOnce()
    expect(onExit).toHaveBeenCalledWith({ exitCode: 7 })
  })

  it('kills a late create result after its tab unmounts without attaching or announcing an exit', async () => {
    const handle = createHandle()
    renderDrawer(handle)
    await act(async () => { await Promise.resolve() })
    let finish!: (result: { terminalId: string; shell: string }) => void
    create.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const onExit = vi.fn()
    let tabId = ''
    await act(async () => { tabId = handle.current?.runCommand('slow spawn', 'Late', onExit) ?? '' })
    act(() => { handle.current?.stopCommand(tabId) })
    expect(onExit).toHaveBeenCalledExactlyOnceWith({ cancelled: true })
    await act(async () => {
      finish({ terminalId: 'late-terminal', shell: '/bin/sh' })
      await Promise.resolve()
    })
    expect(kill).toHaveBeenCalledExactlyOnceWith('late-terminal')
    expect(window.apex.terminal.bindSession).not.toHaveBeenCalledWith('late-terminal', expect.anything())
    expect(window.apex.terminal.setActiveContext).not.toHaveBeenCalledWith('late-terminal', expect.anything())
    expect(onExit).toHaveBeenCalledOnce()
    expect(onError).not.toHaveBeenCalled()
    expect([...container.querySelectorAll('[role="tab"]')].some((tab) => tab.textContent?.includes('Late'))).toBe(false)
  })

  it('reports terminal creation failures as an error outcome without an exit code', async () => {
    const handle = createHandle()
    renderDrawer(handle)
    const onExit = vi.fn()
    await act(async () => {
      handle.current?.runCommand('fail to spawn', 'Setup', onExit)
      await Promise.resolve()
    })

    expect(onError).toHaveBeenCalledWith('spawn failed')
    expect(onExit).toHaveBeenCalledOnce()
    expect(onExit).toHaveBeenCalledWith({ error: 'spawn failed' })
  })
})

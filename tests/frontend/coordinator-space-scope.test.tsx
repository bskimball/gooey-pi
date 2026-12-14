// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { ActivityCoordinator } from '../../apps/desktop/src/components/activity/ActivityCoordinator'
import { useCoordinatorRuntime } from '../../apps/desktop/src/hooks/useCoordinatorRuntime'
import type { ApexApi, CoordinatorOpenOptions } from '../../apps/desktop/src/types/api'
globalThis.IS_REACT_ACT_ENVIRONMENT = true

it('sends current Space context and refuses a send after switching scope', async () => {
  let release: (value: unknown) => void = () => {}
  const list = vi
    .fn()
    .mockResolvedValueOnce([{ id: 'a', name: 'A', objective: 'Updated objective' }])
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
  const command = vi.fn().mockResolvedValue({ success: true })
  const bridge = {
    spaces: { list },
    agent: { onEvent: () => () => {}, command },
    coordinator: {
      open: vi.fn(async (id) => ({ attachmentId: id, eventSequence: 0, session: { id }, runtime: { runtimeId: id }, messages: [], pendingDialogs: [] })),
      close: vi.fn().mockResolvedValue(true),
    },
  } as unknown as ApexApi
  let runtime: ReturnType<typeof useCoordinatorRuntime>
  function Harness({ id }: { id: string }) {
    runtime = useCoordinatorRuntime(bridge, undefined, id)
    return <div>{runtime.state.phase}</div>
  }
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    await act(async () => root.render(<Harness id="a" />))
    await act(async () => runtime.send('Proceed', []))
    expect(command.mock.calls[0][1].message).toContain('Updated objective')
    let pending: Promise<void>
    await act(async () => {
      pending = runtime.send('Later', [])
      await Promise.resolve()
    })
    await act(async () => root.render(<Harness id="b" />))
    await act(async () => {
      release([{ id: 'a', name: 'A', objective: 'old' }])
      await expect(pending!).rejects.toThrow('Space changed')
    })
    expect(command).toHaveBeenCalledTimes(1)
  } finally {
    await act(async () => root.unmount())
  }
})

it('keeps Native commands at the start of Space prompts without changing command-only payloads', async () => {
  const command = vi.fn().mockResolvedValue({ success: true })
  const bridge = {
    spaces: { list: vi.fn().mockResolvedValue([{ id: 'space', name: 'Launch', objective: 'Verify the release' }]) },
    agent: { onEvent: () => () => {}, command },
    coordinator: {
      open: vi.fn(async () => ({ attachmentId: 'a', eventSequence: 0, session: { id: 's' }, runtime: { runtimeId: 'native-chief' }, messages: [], pendingDialogs: [] })),
      close: vi.fn().mockResolvedValue(true),
    },
  } as unknown as ApexApi
  let runtime: ReturnType<typeof useCoordinatorRuntime>
  function Harness() {
    runtime = useCoordinatorRuntime(bridge, undefined, 'space', { harness: 'native' })
    return null
  }
  const root = createRoot(document.createElement('div'))
  try {
    await act(async () => root.render(<Harness />))
    for (const message of ['/clear', '/compact', '/plan Check CI', '/goal Check CI', '/planner Check CI']) {
      await act(async () => runtime.send(message, []))
    }
    const context = '[Current Space context]\n{"name":"Launch","objective":"Verify the release"}\n[End Space context]\n\n'
    expect(command.mock.calls.map(([, payload]) => payload.message)).toEqual([
      '/clear', '/compact', `/plan ${context}Check CI`, `/goal ${context}Check CI`, `${context}/planner Check CI`,
    ])
    expect(bridge.spaces.list).toHaveBeenCalledTimes(5)
  } finally {
    await act(async () => root.unmount())
  }
})

it('reuses the open coordinator when Activity remounts and closes it after the warm window', async () => {
  vi.useFakeTimers()
  const open = vi.fn(async () => ({ attachmentId: 'warm', eventSequence: 0, session: { id: 'warm' }, runtime: { runtimeId: 'warm' }, messages: [], pendingDialogs: [] }))
  const close = vi.fn().mockResolvedValue(true)
  const bridge = { agent: { onEvent: () => () => {} }, coordinator: { open, close } } as unknown as ApexApi
  function Harness() {
    return <div>{useCoordinatorRuntime(bridge, undefined, 'warm-space').state.phase}</div>
  }
  const container = document.createElement('div')
  try {
    const first = createRoot(container)
    await act(async () => first.render(<Harness />))
    expect(container.textContent).toBe('ready')
    act(() => first.unmount())
    const second = createRoot(container)
    act(() => second.render(<Harness />))
    expect(container.textContent).toBe('ready')
    expect(open).toHaveBeenCalledTimes(1)
    act(() => second.unmount())
    vi.advanceTimersByTime(10 * 60_000 - 1)
    expect(close).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(close).toHaveBeenCalledWith('warm')
  } finally {
    vi.useRealTimers()
  }
})

it('keeps Pi and Native warm attachments separate and reopens Native only for an explicit engine switch', async () => {
  vi.useFakeTimers()
  const open = vi.fn(async (_space: unknown, _history: unknown, options: CoordinatorOpenOptions) => {
    const id = `${options.harness}-${options.model ?? 'default'}`
    const engine = options.harness === 'native' ? (options.model?.startsWith('antigravity/') ? 'antigravity-acp' : 'codex-app-server') : 'pi'
    return { attachmentId: id, eventSequence: 0, session: { id }, runtime: { runtimeId: id, engine, isStreaming: false }, messages: [], pendingDialogs: [] }
  })
  const close = vi.fn().mockResolvedValue(true)
  const reset = vi.fn().mockResolvedValue(true)
  const bridge = { agent: { onEvent: () => () => {} }, coordinator: { open, close, reset } } as unknown as ApexApi
  let runtime!: ReturnType<typeof useCoordinatorRuntime>
  function Harness({ options }: { options: CoordinatorOpenOptions }) {
    runtime = useCoordinatorRuntime(bridge, undefined, 'native-switch-test', options)
    return null
  }
  const root = createRoot(document.createElement('div'))
  const native = { harness: 'native', model: 'codex/example', permissionMode: 'supervised' } as const
  try {
    await act(async () => root.render(<Harness options={{ harness: 'pi' }} />))
    await act(async () => root.render(<Harness options={native} />))
    expect(open).toHaveBeenCalledTimes(2)
    expect(close).not.toHaveBeenCalled()
    await act(async () => root.render(<Harness options={{ ...native, model: 'codex/other' }} />))
    expect(open).toHaveBeenCalledTimes(2)
    await act(async () => runtime.switchEngine('antigravity/example'))
    expect(close).toHaveBeenCalledExactlyOnceWith('native-codex/example')
    expect(open).toHaveBeenLastCalledWith('native-switch-test', expect.any(Function), expect.objectContaining({ ...native, model: 'antigravity/example' }))
    await act(async () => runtime.clear())
    expect(reset).toHaveBeenCalledExactlyOnceWith('native-switch-test', 'native')
    expect(open).toHaveBeenLastCalledWith('native-switch-test', expect.any(Function), expect.objectContaining({ ...native, model: 'antigravity/example' }))
    await act(async () => root.render(<Harness options={{ harness: 'pi' }} />))
    expect(open).toHaveBeenCalledTimes(4)
    expect(runtime.state).toMatchObject({ attachment: { attachmentId: 'pi-default' } })
  } finally {
    act(() => root.unmount())
    vi.advanceTimersByTime(10 * 60_000)
    vi.useRealTimers()
  }
})

it.each([
  { outcome: 'available', expectedModel: 'antigravity/demo' },
  { outcome: 'empty', expectedModel: undefined },
  { outcome: 'rejected', expectedModel: undefined },
])('waits for the Native catalog and opens Chief once with no remembered model ($outcome)', async ({ outcome, expectedModel }) => {
  let resolveCatalog!: (value: unknown) => void
  let rejectCatalog!: (error: Error) => void
  const catalog = new Promise((resolve, reject) => {
    resolveCatalog = resolve
    rejectCatalog = reject
  })
  const open = vi.fn().mockResolvedValue({
    attachmentId: 'native-chief',
    eventSequence: 0,
    session: { id: 'chief' },
    messages: [],
    pendingDialogs: [],
    runtime: { runtimeId: 'native-chief', engine: 'antigravity-acp', model: { provider: 'antigravity', id: 'demo' } },
  })
  const bridge = {
    agent: { onEvent: () => () => {} },
    providers: { catalog: vi.fn(() => catalog) },
    coordinator: { open, close: vi.fn().mockResolvedValue(true) },
  } as unknown as ApexApi
  const root = createRoot(document.createElement('div'))
  try {
    await act(async () => root.render(<ActivityCoordinator bridge={bridge} harness="native" lastSelectedModel="" embedded />))
    expect(open).not.toHaveBeenCalled()
    await act(async () => {
      if (outcome === 'rejected') return rejectCatalog(new Error('Catalog unavailable'))
      if (outcome === 'empty') return resolveCatalog({ providers: [], models: [] })
      resolveCatalog({
        providers: [],
        models: [
          { key: 'codex/disabled', provider: 'codex', id: 'disabled', enabled: false, available: true },
          { key: 'antigravity/demo', provider: 'antigravity', id: 'demo', name: 'Demo', available: true, availableThinkingLevels: ['medium'], input: ['text'] },
        ],
      })
    })
    expect(open).toHaveBeenCalledExactlyOnceWith(undefined, expect.any(Function), expect.objectContaining({ harness: 'native' }))
    expect(open.mock.calls[0][2].model).toBe(expectedModel)
  } finally {
    await act(async () => root.unmount())
  }
})

it('renders a styled error card when coordinator.open rejects and recovers on Try again', async () => {
  const errorMessage = 'Add an explicitly granted project to open the coordinator'
  const open = vi
    .fn()
    .mockRejectedValueOnce(new Error(errorMessage))
    .mockResolvedValueOnce({
      attachmentId: 'recovered',
      eventSequence: 0,
      session: { id: 'recovered' },
      runtime: { runtimeId: 'recovered' },
      messages: [],
      pendingDialogs: [],
    })
  const bridge = {
    agent: { onEvent: () => () => {} },
    providers: { catalog: vi.fn().mockResolvedValue({ providers: [], models: [] }) },
    coordinator: { open, close: vi.fn().mockResolvedValue(true) },
  } as unknown as ApexApi
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(<ActivityCoordinator bridge={bridge} spaceId="error-space" embedded />))
    const alert = container.querySelector('[role="alert"]')
    expect(alert).not.toBeNull()
    expect(alert?.className).toContain('activity-coordinator__error')
    expect(alert?.querySelector('h3')?.textContent).toBe('Unable to open Chief of Staff')
    expect(alert?.textContent).toContain(errorMessage)
    const retry = [...(alert?.querySelectorAll('button') ?? [])].find((button) => button.textContent?.includes('Try again'))
    expect(retry).toBeDefined()
    await act(async () => retry?.click())
    expect(open).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.textContent).toContain('What should we move forward?')
  } finally {
    await act(async () => root.unmount())
    container.remove()
  }
})

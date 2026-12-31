// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createActor } from 'xstate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { widgetFrameUrl, type WidgetBridgeEvent, type WidgetBundle } from 'apex-core/widgets'
import { HtmlFence } from '../../apps/desktop/src/components/HtmlFence'
import { InspectorWindowContext } from '../../apps/desktop/src/components/InspectorWindow'
import { InteractiveChatProvider } from '../../apps/desktop/src/components/InteractiveChatContext'
import { WidgetsPanel } from '../../apps/desktop/src/components/inspector/WidgetsPanel'
import {
  useWidgetWorkspace,
  type UseWidgetWorkspaceOptions,
  type WidgetWorkspaceApi,
} from '../../apps/desktop/src/hooks/useWidgetWorkspace'
import { shouldMountWidgetFrame, widgetWorkspaceMachine } from '../../apps/desktop/src/hooks/widgetWorkspaceMachine'
import type { ApexApi } from '../../apps/desktop/src/types/api'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeBundle(
  slug: string,
  title: string,
  hasState = false,
  overrides: Partial<WidgetBundle> = {},
): WidgetBundle {
  return {
    widget: {
      slug,
      title,
      path: `/proj/.apex/widgets/${slug}`,
      scope: 'project',
      createdAt: 100,
      updatedAt: 200,
      hasState,
    },
    html: `<h1>${title}</h1>`,
    state: hasState ? { count: 1 } : null,
    mtimeMs: 200,
    revision: `rev-${slug}`,
    stateRevision: hasState ? 'state-rev-1' : '',
    frameUrl: widgetFrameUrl(`token_${slug}_1234567890abcd`),
    ...overrides,
  }
}

describe('widgetWorkspaceMachine hibernation', () => {
  it('mounts iframe ONLY when visible AND an active widget bundle is loaded, hibernating immediately on hide or switch', () => {
    const actor = createActor(widgetWorkspaceMachine)
    actor.start()

    expect(actor.getSnapshot().matches({ frame: 'hibernated' })).toBe(true)
    expect(shouldMountWidgetFrame(actor.getSnapshot().context)).toBe(false)

    // Visible with no loaded widget -> still hibernated
    actor.send({ type: 'SET_VISIBLE', visible: true })
    expect(actor.getSnapshot().matches({ frame: 'hibernated' })).toBe(true)

    // Load widget A while visible -> mounted
    const bundleA = makeBundle('alpha', 'Alpha')
    actor.send({ type: 'WIDGET_LOADED', bundle: bundleA, cwd: '/proj-a' })
    expect(actor.getSnapshot().matches({ frame: 'mounted' })).toBe(true)
    expect(shouldMountWidgetFrame(actor.getSnapshot().context)).toBe(true)

    // Switch to widget B -> immediately hibernates widget A while B loads
    actor.send({ type: 'SELECT_WIDGET', slug: 'beta' })
    expect(actor.getSnapshot().matches({ frame: 'hibernated' })).toBe(true)
    expect(actor.getSnapshot().context.activeSlug).toBe('beta')
    expect(actor.getSnapshot().context.activeBundle).toBeNull()

    // Load widget B -> mounted
    const bundleB = makeBundle('beta', 'Beta')
    actor.send({ type: 'WIDGET_LOADED', bundle: bundleB, cwd: '/proj-a' })
    expect(actor.getSnapshot().matches({ frame: 'mounted' })).toBe(true)

    // Hide/close tab -> immediately hibernates while remembering activeSlug
    actor.send({ type: 'SET_VISIBLE', visible: false })
    expect(actor.getSnapshot().matches({ frame: 'hibernated' })).toBe(true)
    expect(actor.getSnapshot().context.activeSlug).toBe('beta')

    // Deleting active widget while visible -> hibernates cleanly
    actor.send({ type: 'SET_VISIBLE', visible: true })
    expect(actor.getSnapshot().matches({ frame: 'mounted' })).toBe(true)
    actor.send({ type: 'WIDGET_DELETED', slug: 'beta' })
    expect(actor.getSnapshot().matches({ frame: 'hibernated' })).toBe(true)
    actor.stop()
  })
})

describe('WidgetsPanel and HtmlFence Pin as Widget', () => {
  let container: HTMLDivElement
  let root: Root
  beforeEach(() => {
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  function makeApi(overrides: Partial<WidgetWorkspaceApi> = {}): WidgetWorkspaceApi {
    const bundle = makeBundle('timer', 'Focus Timer', true)
    return {
      widgets: [bundle.widget],
      root: '/proj/.apex/widgets',
      scope: 'project',
      activeSlug: 'timer',
      activeBundle: bundle,
      activeCwd: '/proj',
      isVisible: true,
      shouldMountFrame: true,
      frameRevision: 0,
      loading: false,
      error: null,
      refreshWidgets: vi.fn(async () => [bundle.widget]),
      selectWidget: vi.fn(async () => bundle),
      saveWidget: vi.fn(async () => bundle),
      deleteWidget: vi.fn(async () => true),
      saveWidgetState: vi.fn(),
      resetWidgetState: vi.fn(async () => undefined),
      refreshFrame: vi.fn(async () => undefined),
      pinWidget: vi.fn(async () => undefined),
      ...overrides,
    }
  }

  it('accepts inline feedback only from the pinned sandbox and applies the widget text limit', () => {
    const onFeedback = vi.fn()
    act(() => root.render(<WidgetsPanel widgets={makeApi()} onWidgetFeedback={onFeedback} />))
    const frame = container.querySelector('iframe')!.contentWindow!
    function post(text: string, source: Window = frame, origin = 'null') {
      window.dispatchEvent(new MessageEvent('message', { source, origin, data: { type: 'apex:feedback', text } }))
    }
    post('spoof', window)
    post('wrong origin', frame, 'https://example.com')
    post('   ')
    post('x'.repeat(4001))
    post('x'.repeat(4000))
    expect(onFeedback.mock.calls).toEqual([['x'.repeat(4000)]])
  })

  it('unmounts iframe when hibernated and routes validated postMessage events with stable rate limiting across rerenders', () => {
    const onFeedback = vi.fn()
    const api = makeApi()
    act(() => root.render(<WidgetsPanel widgets={api} onWidgetFeedback={onFeedback} />))

    const iframe = container.querySelector('iframe')
    expect(iframe).not.toBeNull()
    expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts')
    expect(iframe?.getAttribute('src')).toBe(api.activeBundle?.frameUrl)

    const sourceWindow = iframe!.contentWindow!
    act(() => {
      // Valid feedback -> fills composer draft via callback
      window.dispatchEvent(new MessageEvent('message', {
        source: sourceWindow,
        data: { type: 'apex:widget:feedback', text: 'Switch chart to bar view' },
      }))
      // Valid save-state -> calls debounced saveWidgetState with captured scope
      window.dispatchEvent(new MessageEvent('message', {
        source: sourceWindow,
        data: { type: 'apex:widget:save-state', state: { mode: 'bar' } },
      }))
      // Non-JSON structured-clone payload -> rejected cleanly
      window.dispatchEvent(new MessageEvent('message', {
        source: sourceWindow,
        data: { type: 'apex:widget:save-state', state: new ArrayBuffer(8) },
      }))
      // Invalid message type -> ignored
      window.dispatchEvent(new MessageEvent('message', {
        source: sourceWindow,
        data: { type: 'apex:widget:eval', code: 'alert(1)' },
      }))
      // Wrong source -> ignored
      window.dispatchEvent(new MessageEvent('message', {
        source: window,
        data: { type: 'apex:widget:feedback', text: 'Spoofed' },
      }))
    })

    expect(onFeedback).toHaveBeenCalledTimes(1)
    expect(onFeedback).toHaveBeenCalledWith('Switch chart to bar view')
    expect(api.saveWidgetState).toHaveBeenCalledTimes(1)
    expect(api.saveWidgetState).toHaveBeenCalledWith('timer', { mode: 'bar' }, { cwd: '/proj', scope: 'project' })

    // Rate limit survives parent rerenders with fresh widgets/activeBundle references
    act(() => {
      for (let i = 0; i < 15; i += 1) {
        window.dispatchEvent(new MessageEvent('message', {
          source: sourceWindow,
          data: { type: 'apex:widget:feedback', text: `burst1-${i}` },
        }))
      }
    })
    // Force rerender with brand-new widgets & activeBundle object references (same identity)
    const rerenderedApi = makeApi({
      activeBundle: {
        ...api.activeBundle!,
        state: { mode: 'bar', updated: true },
        widget: { ...api.activeBundle!.widget, hasState: true },
      },
      saveWidgetState: api.saveWidgetState,
    })
    act(() => root.render(<WidgetsPanel widgets={rerenderedApi} onWidgetFeedback={onFeedback} />))
    // Must keep the exact same iframe DOM element
    expect(container.querySelector('iframe')).toBe(iframe)

    act(() => {
      for (let i = 0; i < 20; i += 1) {
        window.dispatchEvent(new MessageEvent('message', {
          source: sourceWindow,
          data: { type: 'apex:widget:feedback', text: `burst2-${i}` },
        }))
      }
    })
    // Total accepted messages across both bursts (including the initial feedback + save-state + non-JSON) stays <= 20
    expect(onFeedback.mock.calls.length).toBeLessThanOrEqual(20)

    // Hibernating immediately unmounts iframe
    act(() => root.render(<WidgetsPanel widgets={makeApi({ isVisible: false, shouldMountFrame: false })} onWidgetFeedback={onFeedback} />))
    expect(container.querySelector('iframe')).toBeNull()
  })

  it('listens on detached InspectorWindowContext popup window for postMessage feedback and state saves', () => {
    const onFeedback = vi.fn()
    const api = makeApi()
    const popupTarget = new EventTarget() as unknown as Window & { closed: boolean }
    popupTarget.closed = false

    act(() => root.render(
      <InspectorWindowContext value={{ popup: popupTarget }}>
        <WidgetsPanel widgets={api} onWidgetFeedback={onFeedback} />
      </InspectorWindowContext>,
    ))

    const iframe = container.querySelector('iframe')!
    const sourceWindow = iframe.contentWindow!

    // Messages posted to main window are ignored while detached
    act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        source: sourceWindow,
        data: { type: 'apex:widget:feedback', text: 'From wrong window' },
      }))
    })
    expect(onFeedback).not.toHaveBeenCalled()

    // Messages posted to detached popup window are delivered
    act(() => {
      popupTarget.dispatchEvent(new MessageEvent('message', {
        source: sourceWindow,
        data: { type: 'apex:widget:feedback', text: 'Detached feedback' },
      }))
      popupTarget.dispatchEvent(new MessageEvent('message', {
        source: sourceWindow,
        data: { type: 'apex:widget:save-state', state: { detached: true } },
      }))
    })

    expect(onFeedback).toHaveBeenCalledWith('Detached feedback')
    expect(api.saveWidgetState).toHaveBeenCalledWith('timer', { detached: true }, { cwd: '/proj', scope: 'project' })
  })

  it('promotes inline HTML preview to a persistent widget and displays visible error banner when pinning fails', async () => {
    const onPinWidget = vi.fn(async () => undefined)
    const html = '<!doctype html><html><head><title>Budget Calc</title></head><body><h1>Budget</h1></body></html>'

    act(() => root.render(
      <InteractiveChatProvider sessionKey="sess-1" onSendFeedback={vi.fn(async () => undefined)} onPinWidget={onPinWidget}>
        <HtmlFence source={html} />
      </InteractiveChatProvider>,
    ))

    const pinButton = [...container.querySelectorAll('button')].find((btn) => btn.textContent?.includes('Pin as Widget'))
    expect(pinButton).toBeDefined()
    await act(async () => {
      pinButton!.click()
      await Promise.resolve()
    })
    expect(onPinWidget).toHaveBeenCalledWith('Budget Calc', html)
    expect([...container.querySelectorAll('button')].some((btn) => btn.textContent?.includes('Pinned'))).toBe(true)

    // Pin failure renders visible role="alert" feedback
    const failingPin = vi.fn(async () => {
      throw new Error('Widget limit reached (max 50 widgets per scope)')
    })
    act(() => root.render(
      <InteractiveChatProvider sessionKey="sess-2" onSendFeedback={vi.fn(async () => undefined)} onPinWidget={failingPin}>
        <HtmlFence source={html} />
      </InteractiveChatProvider>,
    ))
    const retryPinButton = [...container.querySelectorAll('button')].find((btn) => btn.textContent?.includes('Pin as Widget'))
    await act(async () => {
      retryPinButton!.click()
      await Promise.resolve()
    })
    const alert = container.querySelector('[role="alert"]')
    expect(alert).not.toBeNull()
    expect(alert?.textContent).toContain('Widget limit reached')
  })
})

describe('useWidgetWorkspace lifecycle, scoping, and concurrency', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.useFakeTimers()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
  })

  function createMockBridge() {
    let eventListener: ((event: WidgetBridgeEvent) => void) | null = null
    let tokenSeq = 0
    const widgets = {
      list: vi.fn(async (cwd?: string) => ({
        root: `${cwd ?? '/global'}/.apex/widgets`,
        scope: (cwd ? 'project' : 'global') as 'project' | 'global',
        widgets: [makeBundle('alpha', 'Alpha').widget],
      })),
      read: vi.fn(async (_cwd: string | undefined, slug: string) =>
        makeBundle(slug, slug.toUpperCase(), false, {
          frameUrl: widgetFrameUrl(`tok_${slug}_${++tokenSeq}_1234567890`),
        })),
      save: vi.fn(async (_cwd: string | undefined, input: { title?: string; html: string }) =>
        makeBundle('pinned', input.title ?? 'Pinned', false, {
          html: input.html,
          frameUrl: widgetFrameUrl(`tok_pinned_${++tokenSeq}_1234567890`),
        })),
      delete: vi.fn(async () => true),
      readState: vi.fn(async () => null),
      writeState: vi.fn(async () => ({ bytes: 12, updatedAt: Date.now(), stateRevision: 'state-rev-next' })),
      watch: vi.fn(async () => undefined),
      reportState: vi.fn(async () => undefined),
      onEvent: vi.fn((cb: (event: WidgetBridgeEvent) => void) => {
        eventListener = cb
        return () => {
          eventListener = null
        }
      }),
    }
    const bridge = { widgets } as unknown as ApexApi
    return {
      bridge,
      widgets,
      emit: (event: WidgetBridgeEvent) => eventListener?.(event),
    }
  }

  it('does NOT recreate/rekey the live iframe on self-originated saveState, while reloading on external set_state', async () => {
    const { bridge, widgets, emit } = createMockBridge()
    const onOpenWidgetsTab = vi.fn()
    const onCloseWidgetsTab = vi.fn()
    let latest!: WidgetWorkspaceApi

    function Harness(props: Omit<UseWidgetWorkspaceOptions, 'bridge' | 'onOpenWidgetsTab' | 'onCloseWidgetsTab'>) {
      latest = useWidgetWorkspace({
        bridge,
        onOpenWidgetsTab,
        onCloseWidgetsTab,
        ...props,
      })
      return <WidgetsPanel widgets={latest} />
    }

    await act(async () => {
      root.render(<Harness cwd="/proj-a" sessionFile="/sess/1" isVisible={true} />)
      await Promise.resolve()
      await Promise.resolve()
    })

    const initialIframe = container.querySelector('iframe')
    expect(initialIframe).not.toBeNull()
    const initialUrl = latest.activeBundle?.frameUrl
    const readCountAfterLoad = widgets.read.mock.calls.length

    // Trigger self-originated state save via postMessage from the iframe
    act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        source: initialIframe!.contentWindow!,
        data: { type: 'apex:widget:save-state', state: { count: 42 } },
      }))
    })
    await act(async () => {
      vi.advanceTimersByTime(300)
      await Promise.resolve()
    })

    // Main echoes state-changed with source: 'self'
    await act(async () => {
      emit({
        type: 'state-changed',
        cwd: '/proj-a',
        slug: 'alpha',
        source: 'self',
        stateRevision: 'state-rev-next',
      })
      await Promise.resolve()
    })

    expect(widgets.writeState).toHaveBeenCalledWith('/proj-a', 'alpha', { count: 42 })
    expect(widgets.read).toHaveBeenCalledTimes(readCountAfterLoad)
    expect(latest.activeBundle?.frameUrl).toBe(initialUrl)
    expect(latest.activeBundle?.widget.hasState).toBe(true)
    expect(container.querySelector('iframe')).toBe(initialIframe)

    // External state-changed (from agent set_state) DOES reload and rekey iframe
    await act(async () => {
      emit({
        type: 'state-changed',
        cwd: '/proj-a',
        slug: 'alpha',
        source: 'external',
        stateRevision: 'state-rev-external',
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(widgets.read).toHaveBeenCalledTimes(readCountAfterLoad + 1)
    expect(latest.activeBundle?.frameUrl).not.toBe(initialUrl)
  })

  it('prevents delayed pinWidget from activating or corrupting project B after a project cwd switch', async () => {
    const { bridge, widgets } = createMockBridge()
    let resolvePin!: (bundle: WidgetBundle) => void
    widgets.save.mockImplementationOnce(() => new Promise<WidgetBundle>((resolve) => {
      resolvePin = resolve
    }))
    const onOpenWidgetsTab = vi.fn()
    const onToast = vi.fn()
    let latest!: WidgetWorkspaceApi

    function Harness({ cwd }: { cwd: string }) {
      latest = useWidgetWorkspace({
        bridge,
        cwd,
        sessionFile: '/sess/1',
        isVisible: false,
        onOpenWidgetsTab,
        onCloseWidgetsTab: vi.fn(),
        onToast,
      })
      return null
    }

    act(() => root.render(<Harness cwd="/proj-a" />))
    const pinPromise = latest.pinWidget('Project A Widget', '<p>A</p>')

    // Switch to project B before save resolves
    act(() => root.render(<Harness cwd="/proj-b" />))

    await act(async () => {
      resolvePin(makeBundle('proj-a-widget', 'Project A Widget'))
      await pinPromise
    })

    expect(onOpenWidgetsTab).not.toHaveBeenCalled()
    expect(onToast).not.toHaveBeenCalled()
    expect(latest.activeBundle).toBeNull()
    expect(latest.activeSlug).toBeNull()
  })

  it('discards stale out-of-order widget reads when switching widgets rapidly', async () => {
    const { bridge, widgets } = createMockBridge()
    let resolveAlpha!: (bundle: WidgetBundle) => void
    let resolveBeta!: (bundle: WidgetBundle) => void

    widgets.read.mockImplementation((_cwd: string | undefined, slug: string) => {
      if (slug === 'alpha') {
        return new Promise<WidgetBundle>((resolve) => {
          resolveAlpha = resolve
        })
      }
      return new Promise<WidgetBundle>((resolve) => {
        resolveBeta = resolve
      })
    })
    widgets.list.mockResolvedValue({
      root: '/proj/.apex/widgets',
      scope: 'project',
      widgets: [makeBundle('alpha', 'Alpha').widget, makeBundle('beta', 'Beta').widget],
    })

    let latest!: WidgetWorkspaceApi
    function Harness() {
      latest = useWidgetWorkspace({
        bridge,
        cwd: '/proj',
        sessionFile: '/sess/1',
        isVisible: false,
        onOpenWidgetsTab: vi.fn(),
        onCloseWidgetsTab: vi.fn(),
      })
      return null
    }

    act(() => root.render(<Harness />))
    const pAlpha = latest.selectWidget('alpha')
    const pBeta = latest.selectWidget('beta')

    // Beta resolves first
    await act(async () => {
      resolveBeta(makeBundle('beta', 'Beta'))
      await pBeta
    })
    expect(latest.activeSlug).toBe('beta')
    expect(latest.activeBundle?.widget.slug).toBe('beta')

    // Slow Alpha resolves later -> MUST be discarded!
    await act(async () => {
      resolveAlpha(makeBundle('alpha', 'Alpha'))
      await pAlpha
    })
    expect(latest.activeSlug).toBe('beta')
    expect(latest.activeBundle?.widget.slug).toBe('beta')
  })

  it('fails closed on unbound open/close events and reports widget state when switching sessions in the same project', async () => {
    const { bridge, widgets, emit } = createMockBridge()
    const onOpenWidgetsTab = vi.fn()
    const onCloseWidgetsTab = vi.fn()

    function Harness({ sessionFile, isVisible }: { sessionFile?: string; isVisible: boolean }) {
      useWidgetWorkspace({
        bridge,
        cwd: '/proj',
        sessionFile,
        isVisible,
        onOpenWidgetsTab,
        onCloseWidgetsTab,
      })
      return null
    }

    await act(async () => {
      root.render(<Harness sessionFile="/sess/a" isVisible={true} />)
      await Promise.resolve()
      await Promise.resolve()
    })

    // Unbound (no sessionFile) or wrong-session open/close events must be ignored
    act(() => {
      emit({ type: 'open', cwd: '/proj', slug: 'alpha' })
      emit({ type: 'open', cwd: '/proj', sessionFile: '/sess/other', slug: 'alpha' })
      emit({ type: 'close' })
      emit({ type: 'close', sessionFile: '/sess/other' })
    })
    expect(onOpenWidgetsTab).not.toHaveBeenCalled()
    expect(onCloseWidgetsTab).not.toHaveBeenCalled()

    // Exact session match succeeds
    act(() => {
      emit({ type: 'open', cwd: '/proj', sessionFile: '/sess/a', slug: 'alpha' })
      emit({ type: 'close', sessionFile: '/sess/a' })
    })
    expect(onOpenWidgetsTab).toHaveBeenCalledTimes(1)
    expect(onCloseWidgetsTab).toHaveBeenCalledTimes(1)

    // Switching to another session in the SAME project must report state for the new session
    widgets.reportState.mockClear()
    await act(async () => {
      root.render(<Harness sessionFile="/sess/b" isVisible={true} />)
      await Promise.resolve()
    })
    expect(widgets.reportState).toHaveBeenCalledWith(
      '/sess/b',
      expect.objectContaining({ open: true }),
    )
  })

  it('surfaces failed state flush errors and awaits pending writes before refreshFrame reads', async () => {
    const { bridge, widgets } = createMockBridge()
    const onToast = vi.fn()
    let latest!: WidgetWorkspaceApi

    function Harness() {
      latest = useWidgetWorkspace({
        bridge,
        cwd: '/proj',
        sessionFile: '/sess/1',
        isVisible: true,
        onOpenWidgetsTab: vi.fn(),
        onCloseWidgetsTab: vi.fn(),
        onToast,
      })
      return null
    }

    await act(async () => {
      root.render(<Harness />)
      await Promise.resolve()
      await Promise.resolve()
    })

    // 1) Ordering: refreshFrame must await pending write BEFORE calling read
    const order: string[] = []
    let resolveWrite!: (v: { bytes: number; updatedAt: number; stateRevision: string }) => void
    widgets.writeState.mockImplementationOnce(() => {
      order.push('write-start')
      return new Promise((resolve) => {
        resolveWrite = (v) => {
          order.push('write-done')
          resolve(v)
        }
      })
    })
    widgets.read.mockImplementationOnce(async () => {
      order.push('read-start')
      return makeBundle('alpha', 'Alpha', true)
    })

    latest.saveWidgetState('alpha', { step: 1 }, { cwd: '/proj', scope: 'project' })
    const refreshPromise = latest.refreshFrame()
    expect(order).toEqual(['write-start'])

    await act(async () => {
      resolveWrite({ bytes: 10, updatedAt: Date.now(), stateRevision: 'rev-ordered' })
      await refreshPromise
    })
    expect(order).toEqual(['write-start', 'write-done', 'read-start'])

    // 2) Observable flush failure: error is surfaced via error state + toast and read is not run
    const readsBeforeFail = widgets.read.mock.calls.length
    widgets.writeState.mockRejectedValueOnce(new Error('Disk full'))
    latest.saveWidgetState('alpha', { step: 2 }, { cwd: '/proj', scope: 'project' })
    await act(async () => {
      await latest.refreshFrame()
    })
    expect(latest.error).toContain('Disk full')
    expect(onToast).toHaveBeenCalledWith(expect.stringContaining('Disk full'))
    expect(widgets.read).toHaveBeenCalledTimes(readsBeforeFail)
  })
})

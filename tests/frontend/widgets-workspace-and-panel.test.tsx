// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createActor } from 'xstate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { widgetFrameUrl, type WidgetBundle } from 'apex-core/widgets'
import { HtmlFence } from '../../apps/desktop/src/components/HtmlFence'
import { InteractiveChatProvider } from '../../apps/desktop/src/components/InteractiveChatContext'
import { WidgetsPanel } from '../../apps/desktop/src/components/inspector/WidgetsPanel'
import type { WidgetWorkspaceApi } from '../../apps/desktop/src/hooks/useWidgetWorkspace'
import { shouldMountWidgetFrame, widgetWorkspaceMachine } from '../../apps/desktop/src/hooks/widgetWorkspaceMachine'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeBundle(slug: string, title: string, hasState = false): WidgetBundle {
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
    frameUrl: widgetFrameUrl(`token_${slug}_1234567890abcd`),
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
    actor.send({ type: 'WIDGET_LOADED', bundle: bundleA })
    expect(actor.getSnapshot().matches({ frame: 'mounted' })).toBe(true)
    expect(shouldMountWidgetFrame(actor.getSnapshot().context)).toBe(true)

    // Switch to widget B -> immediately hibernates widget A while B loads
    actor.send({ type: 'SELECT_WIDGET', slug: 'beta' })
    expect(actor.getSnapshot().matches({ frame: 'hibernated' })).toBe(true)
    expect(actor.getSnapshot().context.activeSlug).toBe('beta')
    expect(actor.getSnapshot().context.activeBundle).toBeNull()

    // Load widget B -> mounted
    const bundleB = makeBundle('beta', 'Beta')
    actor.send({ type: 'WIDGET_LOADED', bundle: bundleB })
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

  it('unmounts iframe when hibernated and routes validated postMessage events with rate limiting', () => {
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
      // Valid save-state -> calls debounced saveWidgetState
      window.dispatchEvent(new MessageEvent('message', {
        source: sourceWindow,
        data: { type: 'apex:widget:save-state', state: { mode: 'bar' } },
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
    expect(api.saveWidgetState).toHaveBeenCalledWith('timer', { mode: 'bar' })

    // Rate limit caps burst messages at 20 per second
    act(() => {
      for (let i = 0; i < 30; i += 1) {
        window.dispatchEvent(new MessageEvent('message', {
          source: sourceWindow,
          data: { type: 'apex:widget:feedback', text: `msg ${i}` },
        }))
      }
    })
    expect(onFeedback.mock.calls.length).toBeLessThanOrEqual(20)

    // Hibernating immediately unmounts iframe
    act(() => root.render(<WidgetsPanel widgets={makeApi({ isVisible: false, shouldMountFrame: false })} onWidgetFeedback={onFeedback} />))
    expect(container.querySelector('iframe')).toBeNull()
  })

  it('promotes inline HTML preview to a persistent widget via HtmlFence Pin as Widget button', async () => {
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
  })
})

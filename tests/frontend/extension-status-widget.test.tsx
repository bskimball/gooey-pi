// @vitest-environment jsdom
import { act } from 'react'
import * as contentMotion from 'apex-ui/ContentMotion'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExtensionWidgetStrip } from '../../apps/desktop/src/components/ExtensionWidgetStrip'
import { useExtensionUi } from '../../apps/desktop/src/hooks/useExtensionUi'
import {
  applyExtensionStatusUpdate,
  applyExtensionWidgetUpdate,
  MAX_EXTENSION_STATUS_TEXT_LENGTH,
  MAX_EXTENSION_STATUSES_PER_RUNTIME,
  MAX_EXTENSION_WIDGET_BYTES,
  MAX_EXTENSION_WIDGET_LINES,
  MAX_EXTENSION_WIDGETS_PER_RUNTIME,
  parseExtensionStatusRequest,
  parseExtensionWidgetRequest,
} from '../../apps/desktop/src/lib/extension-ui'
import { PI_FUSION_PAIR_STATUS_KEY, PI_HYDRA_STATUS_KEY } from '../../apps/desktop/src/lib/harness'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('Pi extension setStatus & setWidget parsing', () => {
  it('strips ANSI escapes, validates key length, clamps text, and handles clearing for setStatus', () => {
    expect(parseExtensionStatusRequest({
      type: 'extension_ui_request',
      method: 'setStatus',
      statusKey: '\u001B[32mbuild\u001B[0m',
      statusText: '\u001B[1;34mPassing\u001B[0m 42/42',
    })).toEqual({ key: 'build', text: 'Passing 42/42' })

    expect(parseExtensionStatusRequest({
      type: 'extension_ui_request',
      method: 'setStatus',
      statusKey: 'build',
      statusText: null,
    })).toEqual({ key: 'build', text: null })

    expect(parseExtensionStatusRequest({
      type: 'extension_ui_request',
      method: 'setStatus',
      statusKey: 'build',
      statusText: '   \u001B[0m  ',
    })).toEqual({ key: 'build', text: null })

    const longStatus = parseExtensionStatusRequest({
      type: 'extension_ui_request',
      method: 'setStatus',
      statusKey: 'long',
      statusText: 'a'.repeat(400),
    })
    expect(longStatus?.text?.length).toBe(MAX_EXTENSION_STATUS_TEXT_LENGTH)

    expect(parseExtensionStatusRequest({
      type: 'extension_ui_request',
      method: 'setStatus',
      statusKey: 'k'.repeat(65),
      statusText: 'bad key',
    })).toBeUndefined()
  })

  it('parses setWidget from widgetLines or text, strips ANSI, caps lines and total bytes, and clears on empty/null', () => {
    const parsed = parseExtensionWidgetRequest({
      type: 'extension_ui_request',
      method: 'setWidget',
      widgetKey: 'tests',
      widgetLines: ['\u001B[31mFAIL\u001B[0m auth.test.ts', 'PASS core.test.ts'],
      placement: 'aboveEditor',
    })
    expect(parsed).toEqual({
      key: 'tests',
      lines: ['FAIL auth.test.ts', 'PASS core.test.ts'],
      placement: 'aboveEditor',
    })

    const fromText = parseExtensionWidgetRequest({
      type: 'extension_ui_request',
      method: 'setWidget',
      widgetKey: 'notes',
      text: Array.from({ length: 20 }, (_, i) => `Line ${i + 1}`).join('\n'),
      options: { placement: 'belowEditor' },
    })
    expect(fromText?.lines).toHaveLength(MAX_EXTENSION_WIDGET_LINES)
    expect(fromText?.placement).toBe('belowEditor')

    const bigBytes = parseExtensionWidgetRequest({
      type: 'extension_ui_request',
      method: 'setWidget',
      widgetKey: 'big',
      widgetLines: ['a'.repeat(3_000), 'b'.repeat(3_000)],
    })
    expect(new TextEncoder().encode(bigBytes!.lines!.join('\n')).length).toBeLessThanOrEqual(MAX_EXTENSION_WIDGET_BYTES)

    expect(parseExtensionWidgetRequest({
      type: 'extension_ui_request',
      method: 'setWidget',
      widgetKey: 'tests',
      widgetLines: [],
    })).toEqual({ key: 'tests', lines: null, placement: 'aboveEditor' })

    expect(parseExtensionWidgetRequest({
      type: 'extension_ui_request',
      method: 'setWidget',
      widgetKey: 'tests',
      widgetLines: null,
    })).toEqual({ key: 'tests', lines: null, placement: 'aboveEditor' })

    // Embedded newlines inside widgetLines entries must be split BEFORE applying the 12-line cap
    const embeddedNewlines = parseExtensionWidgetRequest({
      type: 'extension_ui_request',
      method: 'setWidget',
      widgetKey: 'multiline',
      widgetLines: [
        Array.from({ length: 10 }, (_, i) => `A${i + 1}`).join('\n'),
        Array.from({ length: 10 }, (_, i) => `B${i + 1}`).join('\r\n'),
      ],
    })
    expect(embeddedNewlines?.lines).toHaveLength(MAX_EXTENSION_WIDGET_LINES)
    expect(embeddedNewlines?.lines?.every((line) => !/[\r\n]/.test(line))).toBe(true)
    expect(embeddedNewlines?.lines?.[0]).toBe('A1')
    expect(embeddedNewlines?.lines?.[10]).toBe('B1')
    expect(embeddedNewlines?.lines?.[11]).toBe('B2')
  })

  it('caps statuses at 8 per runtime and widgets at 4 per runtime', () => {
    let statuses = new Map() as ReadonlyMap<string, ReadonlyMap<string, { key: string; text: string }>>
    for (let i = 0; i < 12; i += 1) {
      statuses = applyExtensionStatusUpdate(statuses, 'rt-1', { key: `k${i}`, text: `v${i}` })
    }
    expect(statuses.get('rt-1')?.size).toBe(MAX_EXTENSION_STATUSES_PER_RUNTIME)

    let widgets = new Map() as ReadonlyMap<string, ReadonlyMap<string, { key: string; lines: readonly string[]; placement: 'aboveEditor' | 'belowEditor' }>>
    for (let i = 0; i < 7; i += 1) {
      widgets = applyExtensionWidgetUpdate(widgets, 'rt-1', { key: `w${i}`, lines: [`line ${i}`], placement: 'aboveEditor' })
    }
    expect(widgets.get('rt-1')?.size).toBe(MAX_EXTENSION_WIDGETS_PER_RUNTIME)
  })
})

describe('useExtensionUi generic status/widget tracking and cleanup', () => {
  let container: HTMLDivElement
  let root: Root
  beforeEach(() => {
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    vi.restoreAllMocks()
    container.remove()
  })

  it('isolates statuses/widgets per runtime, preserves reserved keys, and prunes on runtime_exit and desktop_session_revoked', () => {
    const runtimeSessionsRef = { current: new Map<string, string>() }
    const setSessions = vi.fn()
    const setRuntime = vi.fn()
    const reportError = vi.fn()
    const agentTurn = { send: vi.fn() } as never

    let latest!: ReturnType<typeof useExtensionUi>
    function Harness({ activeRuntimeId }: { activeRuntimeId: string }) {
      latest = useExtensionUi({
        bridge: null,
        activeRuntimeId,
        runtimeSessionsRef,
        setSessions,
        setRuntime,
        agentTurn,
        reportError,
      })
      return null
    }

    act(() => root.render(<Harness activeRuntimeId="rt-a" />))

    act(() => {
      // Reserved keys must not appear in generic extensionStatuses
      latest.showExtensionUi('rt-a', { type: 'extension_ui_request', method: 'setStatus', statusKey: 'mode', statusText: 'Fusion' })
      latest.showExtensionUi('rt-a', { type: 'extension_ui_request', method: 'setStatus', statusKey: PI_HYDRA_STATUS_KEY, statusText: 'off' })
      latest.showExtensionUi('rt-a', { type: 'extension_ui_request', method: 'setStatus', statusKey: PI_FUSION_PAIR_STATUS_KEY, statusText: undefined })
      // Generic status + widget on rt-a and rt-b
      latest.showExtensionUi('rt-a', { type: 'extension_ui_request', method: 'setStatus', statusKey: 'deploy', statusText: 'Healthy' })
      latest.showExtensionUi('rt-a', { type: 'extension_ui_request', method: 'setWidget', widgetKey: 'lint', widgetLines: ['0 errors'] })
      latest.showExtensionUi('rt-b', { type: 'extension_ui_request', method: 'setStatus', statusKey: 'tests', statusText: 'Running' })
    })

    expect(latest.extensionStatuses).toEqual([{ key: 'deploy', text: 'Healthy' }])
    expect(latest.extensionWidgets).toEqual([{ key: 'lint', lines: ['0 errors'], placement: 'aboveEditor' }])

    act(() => root.render(<Harness activeRuntimeId="rt-b" />))
    expect(latest.extensionStatuses).toEqual([{ key: 'tests', text: 'Running' }])
    expect(latest.extensionWidgets).toEqual([])

    act(() => {
      latest.showExtensionUi('rt-b', { type: 'desktop_session_revoked' })
    })
    expect(latest.extensionStatuses).toEqual([])

    act(() => root.render(<Harness activeRuntimeId="rt-a" />))
    expect(latest.extensionStatuses).toHaveLength(1)

    act(() => {
      latest.showExtensionUi('rt-a', { type: 'runtime_exit' })
    })
    expect(latest.extensionStatuses).toEqual([])
    expect(latest.extensionWidgets).toEqual([])
  })

  it('keeps the last widget inert through exit and restores it on rapid reversal', () => {
    vi.spyOn(contentMotion, 'useInstantMotion').mockReturnValue(false)
    const render = (visible: boolean) => act(() => root.render(
      <ExtensionWidgetStrip statuses={[]} widgets={visible ? [{ key: 'build', lines: ['Success'], placement: 'aboveEditor' }] : []} />,
    ))
    render(true)
    const toggle = container.querySelector('button')!
    render(false)
    expect(toggle.isConnected).toBe(true)
    expect(toggle.closest('[inert][aria-hidden="true"]')).not.toBeNull()
    render(true)
    expect(container.querySelector('button')).toBe(toggle)
    expect(toggle.closest('[inert]')).toBeNull()
  })

  it('renders null when empty and renders zero-iframe collapsible strip when populated', () => {
    act(() => root.render(<ExtensionWidgetStrip statuses={[]} widgets={[]} />))
    expect(container.firstChild).toBeNull()

    act(() => root.render(
      <ExtensionWidgetStrip
        statuses={[{ key: 'ci', text: 'Green' }]}
        widgets={[{ key: 'coverage', lines: ['Lines: 94%', 'Branches: 88%'], placement: 'aboveEditor' }]}
      />,
    ))
    expect(container.querySelectorAll('iframe')).toHaveLength(0)
    expect(container.textContent).toContain('ci: Green')
    expect(container.textContent).toContain('Lines: 94%')

    const toggle = container.querySelector<HTMLButtonElement>('button[aria-label="Collapse extension widgets"]')
    expect(toggle).not.toBeNull()
    act(() => toggle!.click())
    expect(container.textContent).not.toContain('Lines: 94%')
  })
})

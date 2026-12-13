// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostMessage, HostState, SessionSummary, WebviewMessage } from '../../packages/vscode/src/protocol'

const postedMessages: WebviewMessage[] = []
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.stubGlobal('acquireVsCodeApi', () => ({
  postMessage: (message: WebviewMessage) => {
    postedMessages.push(message)
  },
}))

vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)

if (typeof window !== 'undefined' && !window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    }),
  })
}

const { App } = await import('../../packages/vscode/webview/App')
const { applyInkBloom } = await import('../../packages/vscode/webview/host')

function dispatchHost(message: HostMessage) {
  window.dispatchEvent(new MessageEvent('message', { data: message }))
}

function makeHostState(overrides: Partial<HostState> = {}): HostState {
  return {
    status: 'ready',
    cwd: '/workspace/apex',
    homeDir: '/home/dev',
    isStreaming: false,
    thinkingLevel: 'off',
    thinkingLevels: ['off', 'low', 'medium', 'high'],
    models: [],
    providers: [],
    commands: [],
    statuses: {},
    queued: [],
    messageEnterAction: 'steer',
    inkBloom: { enabled: true, intensity: 80 },
    ...overrides,
  }
}

const SAMPLE_SESSIONS: SessionSummary[] = [
  {
    id: 'session-1',
    path: '/sessions/alpha.jsonl',
    title: 'Refactor auth middleware',
    preview: 'Tighten cookie validation',
    updatedAt: new Date(Date.now() - 120_000).toISOString(),
    messageCount: 6,
  },
  {
    id: 'session-2',
    path: '/sessions/beta.jsonl',
    title: 'Ink bloom parity',
    preview: 'Wire webview atmospheric washes',
    updatedAt: new Date(Date.now() - 600_000).toISOString(),
    messageCount: 4,
  },
  {
    id: 'session-3',
    path: '/sessions/gamma.jsonl',
    title: 'Release notes',
    preview: 'Draft changelog',
    updatedAt: new Date(Date.now() - 3_600_000).toISOString(),
    messageCount: 2,
    owner: 'Apex desktop',
  },
]

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('VS Code webview UI parity', () => {
  let container: HTMLDivElement
  let root: Root

  const answeredSessionRequests = new Set<number>()

  beforeEach(() => {
    postedMessages.length = 0
    answeredSessionRequests.clear()
    document.documentElement.classList.remove('ink-bloom-off')
    document.documentElement.style.removeProperty('--ink-bloom-intensity')
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  function mountApp(initialState: Partial<HostState> = {}) {
    act(() => {
      root.render(<App />)
    })
    act(() => {
      dispatchHost({ type: 'state', state: makeHostState(initialState) })
    })
  }

  async function respondToPendingSessionLists(sessions: SessionSummary[] = SAMPLE_SESSIONS, currentPath: string | null = '/sessions/alpha.jsonl') {
    const pending = postedMessages.filter(
      (msg): msg is Extract<WebviewMessage, { type: 'sessions:list' }> =>
        msg.type === 'sessions:list' && !answeredSessionRequests.has(msg.requestId),
    )
    expect(pending.length).toBeGreaterThan(0)
    await act(async () => {
      for (const request of pending) {
        answeredSessionRequests.add(request.requestId)
        dispatchHost({
          type: 'sessions:list',
          requestId: request.requestId,
          sessions,
          currentPath,
        })
      }
      await Promise.resolve()
    })
  }

  it('renders Ink bloom elements in toolbar and specialists pane and syncs host inkBloom config', () => {
    applyInkBloom()
    expect(document.documentElement.classList.contains('ink-bloom-off')).toBe(false)
    expect(document.documentElement.style.getPropertyValue('--ink-bloom-intensity')).toBe('0.8')

    mountApp({ inkBloom: { enabled: true, intensity: 65 } })

    const toolbarBloom = container.querySelector('.title-toolbar > .ink-bloom')
    expect(toolbarBloom).not.toBeNull()
    expect(toolbarBloom?.getAttribute('aria-hidden')).toBe('true')
    expect(document.documentElement.classList.contains('ink-bloom-off')).toBe(false)
    expect(document.documentElement.style.getPropertyValue('--ink-bloom-intensity')).toBe('0.65')

    // Disable Ink bloom live via HostState update
    act(() => {
      dispatchHost({ type: 'state', state: makeHostState({ inkBloom: { enabled: false, intensity: 140 } }) })
    })
    expect(document.documentElement.classList.contains('ink-bloom-off')).toBe(true)
    expect(document.documentElement.style.getPropertyValue('--ink-bloom-intensity')).toBe('1')

    // Open sub-agents pane and verify its Ink bloom element renders
    const agentsTrigger = container.querySelector<HTMLButtonElement>('.apex-agents-trigger')!
    expect(agentsTrigger).not.toBeNull()
    expect(container.querySelector('.apex-specialists-pane')).toBeNull()

    act(() => agentsTrigger.click())
    const specialistsBloom = container.querySelector('.apex-specialists-pane > .ink-bloom')
    expect(specialistsBloom).not.toBeNull()
    expect(specialistsBloom?.getAttribute('aria-hidden')).toBe('true')

    // Close via Back to chat button
    const closeButton = container.querySelector<HTMLButtonElement>('.apex-specialists-pane__close')!
    act(() => closeButton.click())
    expect(container.querySelector('.apex-specialists-pane')).toBeNull()
  })

  it('filters sessions, supports keyboard navigation, and switches session in SessionPicker', async () => {
    mountApp()
    await respondToPendingSessionLists()

    const trigger = container.querySelector<HTMLButtonElement>('.apex-session-picker__trigger')!
    expect(trigger.textContent).toContain('Refactor auth middleware')

    act(() => trigger.click())
    await respondToPendingSessionLists()

    const popover = container.querySelector<HTMLElement>('.apex-session-picker__popover')!
    expect(popover).not.toBeNull()

    const getRows = () => Array.from(popover.querySelectorAll<HTMLButtonElement>('button.session-row'))
    expect(getRows()).toHaveLength(3)

    // Filter sessions by title/preview/owner using Astryx TextInput
    const filterInput = popover.querySelector<HTMLInputElement>('input[aria-label="Filter sessions"]')!
    expect(filterInput).not.toBeNull()

    act(() => setInputValue(filterInput, 'atmospheric'))
    expect(getRows()).toHaveLength(1)
    expect(getRows()[0].textContent).toContain('Ink bloom parity')

    // Owner match
    act(() => setInputValue(filterInput, 'desktop'))
    expect(getRows()).toHaveLength(1)
    expect(getRows()[0].textContent).toContain('Release notes')

    // No matches state
    act(() => setInputValue(filterInput, 'nonexistent-query'))
    expect(getRows()).toHaveLength(0)
    expect(popover.textContent).toContain('No matching sessions')

    // Clear filter restores full list
    const clearButton = popover.querySelector<HTMLButtonElement>('button[aria-label="Clear filter"]')!
    act(() => clearButton.click())
    expect(getRows()).toHaveLength(3)

    // Keyboard navigation: ArrowDown, End, Home, ArrowUp
    const pickerRoot = container.querySelector<HTMLElement>('.apex-session-picker')!
    act(() => {
      pickerRoot.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    expect(document.activeElement).toBe(getRows()[0])

    act(() => {
      pickerRoot.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
    })
    expect(document.activeElement).toBe(getRows()[2])

    act(() => {
      pickerRoot.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
    })
    expect(document.activeElement).toBe(getRows()[0])

    act(() => {
      pickerRoot.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    })
    expect(document.activeElement).toBe(getRows()[1])

    // Selecting row posts sessions:switch and closes popover
    act(() => getRows()[1].click())
    const switchMsg = postedMessages.find((msg): msg is Extract<WebviewMessage, { type: 'sessions:switch' }> => msg.type === 'sessions:switch')
    expect(switchMsg?.path).toBe('/sessions/beta.jsonl')
    expect(container.querySelector('.apex-session-picker__popover')).toBeNull()

    // Reopen and close with Escape
    act(() => trigger.click())
    expect(container.querySelector('.apex-session-picker__popover')).not.toBeNull()
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(container.querySelector('.apex-session-picker__popover')).toBeNull()
  })

  it('toggles editor context with ApexToggle switch and reflects active file details', () => {
    mountApp()
    act(() => {
      dispatchHost({
        type: 'editorContext',
        file: {
          name: 'App.tsx',
          path: '/workspace/apex/App.tsx',
          dirty: true,
          selection: { startLine: 12, endLine: 24, count: 1 },
        },
      })
    })

    const bar = container.querySelector<HTMLElement>('.apex-editor-context')!
    expect(bar.getAttribute('data-included')).toBe('true')
    expect(bar.textContent).toContain('App.tsx')
    expect(bar.textContent).toContain('Unsaved')
    expect(bar.textContent).toContain('Lines 12–24')

    const toggle = container.querySelector<HTMLButtonElement>('.apex-editor-context__toggle')!
    expect(toggle.getAttribute('role')).toBe('switch')
    expect(toggle.getAttribute('aria-checked')).toBe('true')

    act(() => toggle.click())
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(bar.getAttribute('data-included')).toBe('false')
  })

  it('preserves CSS token parity, --surface-user contract, package settings, and relative built asset URLs', () => {
    const vscodeCss = readFileSync(resolve(process.cwd(), 'packages/vscode/webview/apex.css'), 'utf8')
    expect(vscodeCss).toContain('--surface-user: color-mix(in srgb, var(--surface-hover) 70%, var(--surface-selected));')
    expect(vscodeCss).toContain('--surface-user: color-mix(in srgb, var(--surface-hover) 82%, var(--surface-selected));')
    expect(vscodeCss).toContain('--interaction-accent:')
    expect(vscodeCss).toContain('--edge:')
    expect(vscodeCss).toContain('--edge-highlight:')
    expect(vscodeCss).toContain('--canvas-glow:')
    expect(vscodeCss).toContain('--transcript-header:')
    expect(vscodeCss).toContain('--shadow-toolbar:')
    expect(vscodeCss).toContain('.apex-specialists-pane > .ink-bloom::before')

    const pkg = JSON.parse(readFileSync(resolve(process.cwd(), 'packages/vscode/package.json'), 'utf8')) as {
      contributes: { configuration: { properties: Record<string, { type: string; default: unknown; minimum?: number; maximum?: number }> } }
    }
    const props = pkg.contributes.configuration.properties
    expect(props['apex.inkBloom.enabled']).toMatchObject({ type: 'boolean', default: true })
    expect(props['apex.inkBloom.intensity']).toMatchObject({ type: 'number', default: 80, minimum: 0, maximum: 100 })

    const builtCssPath = resolve(process.cwd(), 'packages/vscode/dist/webview/main.css')
    if (existsSync(builtCssPath)) {
      const builtCss = readFileSync(builtCssPath, 'utf8')
      expect(builtCss).toContain('.ink-bloom')
      expect(builtCss).not.toMatch(/url\((['"]?)\/(assets|fonts)\//)
      const bloomMatch = builtCss.match(/url\((['"]?)(\.\/assets\/ink-bloom[^)'"]+\.webp)\1\)/)
      expect(bloomMatch).not.toBeNull()
      const assetPath = resolve(process.cwd(), 'packages/vscode/dist/webview', bloomMatch![2])
      expect(existsSync(assetPath)).toBe(true)
    }
  })
})

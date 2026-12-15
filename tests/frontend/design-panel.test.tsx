// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DesignPanel } from '../../apps/desktop/src/components/inspector/design/DesignPanel'
import { DesignPinTray } from '../../apps/desktop/src/components/DesignPinTray'
import { InspectorWindowContext } from '../../apps/desktop/src/components/InspectorWindow'
import { resolveLocalCommand } from '../../apps/desktop/src/lib/composer-commands'
import type { DesignWorkspaceApi } from '../../apps/desktop/src/hooks/useDesignWorkspace'
import type { DesignPin } from '../../packages/core/src/design'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function makeMockDesign(overrides: Partial<DesignWorkspaceApi> = {}): DesignWorkspaceApi {
  return {
    workspaces: [],
    root: '/proj/.apex/designs',
    scope: 'project',
    activeWorkspace: null,
    activeFile: null,
    bundles: {},
    imageAssets: {},
    selection: null,
    pins: [],
    loading: false,
    error: null,
    canUndo: false,
    canRedo: false,
    sendSignal: 0,
    focusSignal: 0,
    setActiveFile: vi.fn(),
    setSelection: vi.fn(),
    refreshWorkspaces: vi.fn(async () => []),
    openWorkspace: vi.fn(async () => null),
    createWorkspace: vi.fn(async () => null),
    renameWorkspace: vi.fn(async () => undefined),
    deleteWorkspace: vi.fn(async () => undefined),
    addFrame: vi.fn(async () => null),
    updateFrame: vi.fn(async () => undefined),
    renameFrame: vi.fn(async () => undefined),
    duplicateFrame: vi.fn(async () => undefined),
    deleteFrame: vi.fn(async () => undefined),
    applyHtmlEdit: vi.fn(async () => undefined),
    undo: vi.fn(async () => undefined),
    redo: vi.fn(async () => undefined),
    importFiles: vi.fn(async () => undefined),
    importDroppedFiles: vi.fn(async () => undefined),
    importFolder: vi.fn(async () => undefined),
    exportFrame: vi.fn(async () => null),
    addPin: vi.fn(() => null),
    updatePinNote: vi.fn(),
    removePin: vi.fn(),
    clearPins: vi.fn(),
    requestSend: vi.fn(),
    focusComposer: vi.fn(),
    ...overrides,
  }
}

describe('DesignPanel & DesignPinTray', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('renders empty state and creates a workspace on New Design click', () => {
    const design = makeMockDesign()
    act(() => root.render(<DesignPanel design={design} />))

    expect(container.textContent).toContain('Design Canvas')
    const newBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('New Design'))!
    expect(newBtn).toBeTruthy()
    act(() => newBtn.click())
    expect(design.createWorkspace).toHaveBeenCalledWith({ name: 'Untitled Design' })
  })

  it('names and creates a workspace from the add menu without a native prompt', () => {
    const design = makeMockDesign()
    act(() => root.render(<DesignPanel design={design} />))
    const open = () => {
      act(() => container.querySelector<HTMLButtonElement>('button[aria-label="New or import design"]')!.click())
      act(() => [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent === 'New workspace')!.click())
      return container.querySelector<HTMLInputElement>('form input')!
    }

    const input = open()
    expect(input.value).toBe('New Design')
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(container.querySelector('form')).toBeNull()
    expect(design.createWorkspace).not.toHaveBeenCalled()

    const name = open()
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, '  Landing page  ')
      name.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => container.querySelector<HTMLButtonElement>('form button[type="submit"]')!.click())
    expect(design.createWorkspace).toHaveBeenCalledExactlyOnceWith({ name: 'Landing page' })
    expect(container.querySelector('form')).toBeNull()
  })

  it('renders active workspace frames and Tokens/Layers tabs in sidebar', () => {
    const html = `<!doctype html><html><head><style>:root { --accent: #3b5bdb; }</style></head><body><main><h1 id="hero">Title</h1></main></body></html>`
    const design = makeMockDesign({
      activeWorkspace: {
        slug: 'hero',
        name: 'Hero Explorations',
        path: '/proj/.apex/designs/hero',
        scope: 'project',
        createdAt: 1,
        updatedAt: 2,
        frames: [{ file: 'index.html', kind: 'html', label: 'Hero', x: 0, y: 0, width: 1024, height: 768 }],
      },
      activeFile: 'index.html',
      bundles: { 'index.html': { file: 'index.html', html, assets: {}, mtimeMs: 1, revision: 'rev-1' } },
    })

    act(() => root.render(<DesignPanel design={design} />))
    expect(container.textContent).toContain('Hero Explorations')
    expect(container.textContent).toContain('1024×768')

    // Switch to Tokens tab and verify :root token is listed
    const tokensTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent?.includes('Tokens'))!
    act(() => tokensTab.click())
    expect(container.textContent).toContain('--accent')

    // Switch to Layers tab and verify DOM nodes are listed
    const layersTab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent?.includes('Layers'))!
    act(() => layersTab.click())
    expect(container.textContent).toContain('#hero')
  })

  it('renders DesignPinTray chips and fires remove/clear callbacks', () => {
    const pin: DesignPin = {
      id: 'pin-1',
      workspace: 'hero',
      file: 'index.html',
      tag: 'h1',
      selector: 'main > h1#hero',
      note: 'Increase contrast',
      x: 10,
      y: 20,
      at: 1,
    }
    const onRemove = vi.fn()
    const onClear = vi.fn()
    act(() => root.render(<DesignPinTray pins={[pin]} onRemove={onRemove} onClear={onClear} />))

    expect(container.textContent).toContain('1 design pin')
    expect(container.textContent).toContain('Increase contrast')
    const removeBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Remove design pin 1"]')!
    act(() => removeBtn.click())
    expect(onRemove).toHaveBeenCalledWith('pin-1')
    const clearBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Clear design pins"]')!
    act(() => clearBtn.click())
    expect(onClear).toHaveBeenCalled()
  })

  it('resolves /design slash command variants', () => {
    const ctx = { models: [], reasoningLevels: [], sessions: [] }
    expect(resolveLocalCommand('design', '', ctx)).toEqual({ type: 'action', action: { type: 'design' } })
    expect(resolveLocalCommand('design', 'hero', ctx)).toEqual({ type: 'action', action: { type: 'design', workspace: 'hero' } })
    expect(resolveLocalCommand('design', 'off', ctx)).toEqual({ type: 'action', action: { type: 'design', close: true } })
  })

  it('zooms in and out via toolbar buttons, non-passive Ctrl+Wheel, and keyboard shortcuts', () => {
    const design = makeMockDesign({
      activeWorkspace: {
        slug: 'zoom-ws',
        name: 'Zoom Test',
        path: '/proj/.apex/designs/zoom-ws',
        scope: 'project',
        createdAt: 1,
        updatedAt: 2,
        frames: [{ file: 'hero.png', kind: 'image', label: 'Hero', x: 0, y: 0, width: 400, height: 300 }],
      },
      activeFile: 'hero.png',
      imageAssets: { 'hero.png': { mime: 'image/png', data: 'iVBORw0KGgo=' } },
    })

    act(() => root.render(<DesignPanel design={design} />))

    const zoomInBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')!
    const zoomOutBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Zoom out"]')!
    const fitBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Fit all frames"]')!
    expect(fitBtn.textContent).toBe('100%')

    act(() => zoomInBtn.click())
    expect(fitBtn.textContent).toBe('125%')

    act(() => zoomOutBtn.click())
    expect(fitBtn.textContent).toBe('100%')

    // Non-passive Ctrl+Wheel zoom prevents default and updates zoom even on line-mode deltas
    const viewport = container.querySelector<HTMLDivElement>('[data-testid="design-canvas-viewport"]')!
    const wheelEvent = new WheelEvent('wheel', { deltaY: -3, deltaMode: 1, ctrlKey: true, cancelable: true, bubbles: true })
    act(() => { viewport.dispatchEvent(wheelEvent) })
    expect(wheelEvent.defaultPrevented).toBe(true)
    expect(Number.parseInt(fitBtn.textContent ?? '0', 10)).toBeGreaterThan(100)

    // Keyboard Ctrl+0 resets zoom back to 100%, Ctrl+- zooms out, Ctrl+= zooms in
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '0', ctrlKey: true, cancelable: true })) })
    expect(fitBtn.textContent).toBe('100%')

    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '-', ctrlKey: true, cancelable: true })) })
    expect(fitBtn.textContent).toBe('80%')

    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '=', ctrlKey: true, cancelable: true })) })
    expect(fitBtn.textContent).toBe('100%')
  })

  it('re-handshakes HTML artboards and preserves images across inspector detach and re-attach', async () => {
    const prevApex = (window as unknown as { apex?: unknown }).apex
    const prevMessageChannel = globalThis.MessageChannel

    class FakePort extends EventTarget {
      peer!: FakePort
      posted: unknown[] = []
      closed = false
      start() {}
      close() { this.closed = true }
      postMessage(data: unknown) {
        this.posted.push(data)
        this.peer.dispatchEvent(new MessageEvent('message', { data }))
      }
    }
    class FakeMessageChannel {
      port1 = new FakePort()
      port2 = new FakePort()
      constructor() {
        this.port1.peer = this.port2
        this.port2.peer = this.port1
      }
    }

    ;(window as unknown as { apex?: unknown }).apex = {}
    ;(globalThis as unknown as { MessageChannel: typeof MessageChannel }).MessageChannel = FakeMessageChannel as unknown as typeof MessageChannel

    try {
      const html = '<!doctype html><html><body><h1>Detached Design</h1></body></html>'
      const design = makeMockDesign({
        activeWorkspace: {
          slug: 'detach-ws',
          name: 'Detach Test',
          path: '/proj/.apex/designs/detach-ws',
          scope: 'project',
          createdAt: 1,
          updatedAt: 2,
          frames: [
            { file: 'index.html', kind: 'html', label: 'Hero HTML', x: 0, y: 0, width: 640, height: 480 },
            { file: 'shot.png', kind: 'image', label: 'Shot', x: 700, y: 0, width: 320, height: 240 },
          ],
        },
        activeFile: 'index.html',
        bundles: { 'index.html': { file: 'index.html', html, assets: {}, mtimeMs: 1, revision: 'r1' } },
        imageAssets: { 'shot.png': { mime: 'image/png', data: 'iVBORw0KGgo=' } },
      })

      const handshake = (targetWindow: EventTarget) => {
        const iframe = container.querySelector('iframe')!
        expect(iframe).toBeTruthy()
        let hostPort: FakePort | null = null
        const received: unknown[] = []
        const fakeContentWindow = {
          postMessage: vi.fn((data: { type?: string }, _origin: string, transfer?: FakePort[]) => {
            if (data?.type === 'apex-design-init' && transfer?.[0]) {
              hostPort = transfer[0]
              hostPort.addEventListener('message', (ev) => {
                received.push((ev as MessageEvent).data)
              })
              hostPort.postMessage({ type: 'port-ready' })
            }
          }),
        }
        Object.defineProperty(iframe, 'contentWindow', { value: fakeContentWindow, configurable: true })
        act(() => {
          targetWindow.dispatchEvent(new MessageEvent('message', {
            data: { type: 'apex-design-booted' },
            source: fakeContentWindow as unknown as MessageEventSource,
          }))
        })
        return { fakeContentWindow, hostPort: hostPort as FakePort | null, received }
      }

      // 1. Docked initial render
      act(() => root.render(
        <InspectorWindowContext value={{ popup: null, toggle: undefined }}>
          <DesignPanel design={design} />
        </InspectorWindowContext>,
      ))
      const docked = handshake(window)
      expect(docked.received.some((m) => (m as { type?: string }).type === 'render')).toBe(true)
      expect(container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=')

      // 2. Detach into popup window
      const popupTarget = new EventTarget() as unknown as Window
      Object.defineProperty(popupTarget, 'closed', { value: false, configurable: true })
      Object.defineProperty(popupTarget, 'document', { value: document, configurable: true })

      act(() => root.render(
        <InspectorWindowContext value={{ popup: popupTarget, toggle: undefined }}>
          <DesignPanel design={design} />
        </InspectorWindowContext>,
      ))

      const detached = handshake(popupTarget)
      expect(detached.received.some((m) => (m as { type?: string }).type === 'render')).toBe(true)
      expect(container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=')

      // Forwarded wheel-zoom from preview iframe adjusts zoom in detached window
      const fitBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Fit all frames"]')!
      const beforeZoom = Number.parseInt(fitBtn.textContent ?? '100', 10)
      act(() => {
        detached.hostPort!.postMessage({ type: 'wheel-zoom', deltaY: -120, deltaMode: 0, clientX: 50, clientY: 50 })
      })
      expect(Number.parseInt(fitBtn.textContent ?? '0', 10)).toBeGreaterThan(beforeZoom)

      // 3. Re-attach back to main window
      act(() => root.render(
        <InspectorWindowContext value={{ popup: null, toggle: undefined }}>
          <DesignPanel design={design} />
        </InspectorWindowContext>,
      ))
      const reattached = handshake(window)
      expect(reattached.received.some((m) => (m as { type?: string }).type === 'render')).toBe(true)
      expect(container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=')
    } finally {
      ;(window as unknown as { apex?: unknown }).apex = prevApex
      ;(globalThis as unknown as { MessageChannel: typeof MessageChannel }).MessageChannel = prevMessageChannel
    }
  })
})

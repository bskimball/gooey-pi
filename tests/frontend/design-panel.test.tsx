// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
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
    boards: {},
    applyBoardEdit: vi.fn(),
    sendBoardToChat: vi.fn(),
    captureApp: vi.fn(async () => undefined),
    addWhiteboardFrame: vi.fn(),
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
    vi.restoreAllMocks()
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

  it('offers a new whiteboard from the empty state and header menu', () => {
    const design = makeMockDesign()
    act(() => root.render(<DesignPanel design={design} />))
    act(() => [...container.querySelectorAll('button')].find((button) => button.textContent === 'New Whiteboard')!.click())
    act(() => container.querySelector<HTMLButtonElement>('button[aria-label="New or import design"]')!.click())
    act(() => [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((button) => button.textContent === 'New Whiteboard')!.click())
    expect(design.addWhiteboardFrame).toHaveBeenCalledTimes(2)
  })

  it('closes the add menu before capturing the window', async () => {
    const design = makeMockDesign()
    act(() => root.render(<DesignPanel design={design} />))
    act(() => button('New or import design').click())
    await act(async () => {
      ;[...container.querySelectorAll('button')].find(b => b.textContent === 'Capture Apex window')!.click()
    })
    expect(design.captureApp).toHaveBeenCalledOnce()
    expect(container.querySelector('[data-design-popover]')).toBeNull()
  })

  it('accepts clicks, cancels interrupted gestures and normalizes reverse image drags at zoom', () => {
    const design = renderFloatingDesign()
    const file = 'shot.png'
    const activeWorkspace = { ...design.activeWorkspace!, frames: [{ ...design.activeWorkspace!.frames[0], kind: 'image' as const, file }] }
    act(() => root.render(<DesignPanel design={{ ...design, activeWorkspace, activeFile: file, imageAssets: { [file]: { mime: 'image/png', data: 'png' } } }} />))
    act(() => button('Annotate').click())
    act(() => button('Zoom in').click())
    const image = container.querySelector('img')!
    const pointer = (type: string, clientX: number, clientY: number) => act(() => {
      ;(type === 'pointerdown' ? image : window).dispatchEvent(new MouseEvent(type, { clientX, clientY, bubbles: true }))
    })
    pointer('pointerdown', 100, 50)
    pointer('pointermove', 200, 125)
    pointer('pointercancel', 200, 125)
    expect(container.textContent).not.toContain('Pin note on')
    pointer('pointerdown', 100, 50)
    pointer('pointerup', 101, 51)
    expect(container.textContent).toContain('shot.png · (80, 40)')
    act(() => [...container.querySelectorAll('button')].find(b => b.textContent === 'Cancel')!.click())
    pointer('pointerdown', 200, 125)
    pointer('pointermove', 100, 50)
    pointer('pointerup', 100, 50)
    expect(container.textContent).toContain('shot.png · (120, 70)')
    const note = container.querySelector<HTMLTextAreaElement>('textarea')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(note, 'Fix')
      note.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => [...container.querySelectorAll('button')].find(b => b.textContent === 'Pin')!.click())
    expect(design.addPin).toHaveBeenCalledWith(expect.objectContaining({
      file, x: 120, y: 70, rect: { x: 80, y: 40, width: 80, height: 60 }, note: 'Fix',
    }))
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
    const html = `<!doctype html><html><head><style>:root { --accent: #3b5bdb; }</style></head><body><main><h1 id="hero" class="intro">Title</h1></main></body></html>`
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
    const filter = container.querySelector<HTMLInputElement>('input[placeholder="Filter layers"]')!
    for (const query of ['h1', '#hero', '.intro', 'title']) {
      typeText(filter, query)
      expect(container.textContent).toContain('#hero')
      expect(container.textContent).not.toContain('<main>')
    }
    typeText(filter, 'unknown')
    expect(container.textContent).not.toContain('#hero')
  })

  function renderFloatingDesign(popup: Window | null = null) {
    const activeWorkspace = {
      slug: 'studio',
      name: 'Studio',
      path: '/proj/.apex/designs/studio',
      scope: 'project' as const,
      createdAt: 1,
      updatedAt: 2,
      frames: [{ file: 'index.html', kind: 'html' as const, label: 'Home', x: 0, y: 0, width: 400, height: 300 }],
    }
    const design = makeMockDesign({
      activeWorkspace,
      workspaces: [activeWorkspace],
      activeFile: 'index.html',
      pins: [{ id: 'note', workspace: 'studio', file: 'index.html', tag: 'h1', selector: 'h1', note: 'More contrast', x: 10, y: 10, at: 1 }],
    })
    act(() =>
      root.render(
        <InspectorWindowContext value={{ popup, toggle: undefined }}>
          <DesignPanel design={design} />
        </InspectorWindowContext>,
      ),
    )
    return design
  }

  function button(label: string) {
    return container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
  }

  function clickText(text: string, selector = 'button') {
    const item = [...document.querySelectorAll<HTMLElement>(selector)].find((el) => el.textContent?.trim() === text)!
    expect(item, text).toBeTruthy()
    act(() => item.click())
  }

  function typeText(input: HTMLInputElement, value: string) {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  it('uses non-blocking dialogs for renaming, pinning and confirming workspace deletion', () => {
    const prompt = vi.spyOn(window, 'prompt').mockReturnValue(null)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const design = renderFloatingDesign()
    const selection = { file: 'index.html', nodeId: 'n1', tag: 'h1', selector: 'h1', classes: [] }
    act(() => root.render(<DesignPanel design={{ ...design, selection }} />))
    act(() => button('Frame actions for index.html').click())
    clickText('Rename…')
    const input = () => document.querySelector<HTMLInputElement>('dialog input')!
    expect(input().value).toBe('index.html')
    typeText(input(), 'home.html')
    clickText('Rename', 'dialog button')
    expect(design.renameFrame).toHaveBeenCalledExactlyOnceWith('index.html', 'home.html')
    act(() => button('Pin note on element').click())
    typeText(input(), '  Enlarge  ')
    clickText('Add pin', 'dialog button')
    expect(design.addPin).toHaveBeenCalledWith(expect.objectContaining({ file: 'index.html', nodeId: 'n1', note: 'Enlarge' }))
    for (const action of ['Cancel', 'Delete']) {
      act(() => button('Switch design workspace').click())
      act(() => button('Delete workspace Studio').click())
      expect(design.deleteWorkspace).not.toHaveBeenCalled()
      clickText(action, 'dialog button')
    }
    expect(design.deleteWorkspace).toHaveBeenCalledExactlyOnceWith('studio')
    expect(prompt).not.toHaveBeenCalled()
    expect(confirm).not.toHaveBeenCalled()
  })

  it('keeps snapshots at their native size and offers pins without editing an invisible overlay', () => {
    const design = renderFloatingDesign()
    const file = 'index.html'
    const selection = { file, nodeId: 'n1', tag: 'button', selector: '#save', classes: [], text: 'Save', rect: { x: 187, y: 3, width: 86, height: 25 }, attrs: { 'data-source-selector': '#save' } }
    const bundle = { file, html: '<div data-apex-label="Save"></div><div data-apex-label="Cancel"></div>', assets: {}, mtimeMs: 1, revision: '1', snapshotFile: 'app.png' }
    act(() => root.render(<DesignPanel design={{ ...design, selection, bundles: { [file]: bundle } }} />))
    expect(container.textContent).toContain('Snapshot · Save')
    expect(container.textContent).toContain('(187, 3) · 86×25 px')
    expect(button('Pin note on element')).toBeTruthy()
    expect(container.querySelector('aside input')).toBeNull()
    expect(container.querySelector('[data-frame-resize], [aria-label="Responsive breakpoints"]')).toBeNull()
    act(() => button('Frame actions for index.html').click())
    expect(container.textContent).not.toContain('Resize preset')
    act(() => button('Frame actions for index.html').click())
    clickText('Layers', '[role=tab]')
    typeText(container.querySelector<HTMLInputElement>('input[placeholder="Filter layers"]')!, 'save')
    expect(container.querySelector('aside')?.textContent).toContain('Save')
    expect(container.querySelector('aside')?.textContent).not.toContain('Cancel')
  })

  it('retains style field focus across sidebar updates and ignores shortcuts in inputs', () => {
    const design = renderFloatingDesign()
    const selection = { file: 'index.html', nodeId: 'n1', tag: 'h1', selector: 'h1', classes: [] }
    act(() => root.render(<DesignPanel design={{ ...design, selection }} />))
    const width = container.querySelector<HTMLInputElement>('aside input')!
    act(() => width.focus())
    typeText(width, '240px')
    act(() => root.render(<DesignPanel design={{ ...design, selection, pins: [] }} />))
    expect(document.activeElement).toBe(width)
    expect(width.value).toBe('240px')
    act(() => {
      width.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }))
      width.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(design.deleteFrame).not.toHaveBeenCalled()
    expect(design.setSelection).not.toHaveBeenCalled()
    expect(design.updateFrame).not.toHaveBeenCalled()
  })

  it('fits the active frame independently of distant frames and disables fitting without a selection', () => {
    const design = renderFloatingDesign()
    const ws = design.activeWorkspace!
    const activeWorkspace = { ...ws, frames: [...ws.frames, { ...ws.frames[0], file: 'second.html', x: 1600 }] }
    act(() => root.render(<DesignPanel design={{ ...design, activeWorkspace }} />))
    act(() => button('Zoom presets').click())
    clickText('Fit all', '[role="menuitem"]')
    expect(button('Zoom presets').textContent).toBe('27%')
    act(() => button('Zoom presets').click())
    clickText('Fit active frame', '[role="menuitem"]')
    expect(button('Zoom presets').textContent).toBe('100%')
    act(() => root.render(<DesignPanel design={{ ...design, activeWorkspace, activeFile: null }} />))
    act(() => button('Zoom presets').click())
    const active = [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent === 'Fit active frame')
    expect(active?.getAttribute('aria-disabled')).toBe('true')
  })

  it.each(['html', 'image'] as const)('previews %s movement and resizing and writes once per release', (kind) => {
    const design = renderFloatingDesign()
    const ws = design.activeWorkspace!
    const file = kind === 'html' ? 'index.html' : 'shot.png'
    const frame = { ...ws.frames[0], file, kind }
    act(() => root.render(<DesignPanel design={{ ...design, activeWorkspace: { ...ws, frames: [frame] }, activeFile: file }} />))
    const shell = container.querySelector<HTMLElement>('[data-design-frame]')!
    function pointer(target: EventTarget, type: string, clientX: number, clientY: number) {
      act(() => {
        target.dispatchEvent(new MouseEvent(type, { clientX, clientY, bubbles: true }))
      })
    }
    for (const handle of [shell.firstElementChild!, shell.querySelector('[data-frame-resize="se"]')!]) {
      vi.mocked(design.updateFrame).mockClear()
      pointer(handle, 'pointerdown', 10, 10)
      pointer(window, 'pointermove', 25, 25)
      pointer(window, 'pointercancel', 25, 25)
      expect([shell.style.left, shell.style.width]).toEqual(['0px', '400px'])
      expect(design.updateFrame).not.toHaveBeenCalled()
      pointer(handle, 'pointerdown', 10, 10)
      pointer(window, 'pointermove', 15, 15)
      pointer(window, 'pointermove', 30, 40)
      const moving = handle === shell.firstElementChild
      expect(moving ? shell.style.left : shell.style.width).toBe(moving ? '20px' : '420px')
      expect(design.updateFrame).not.toHaveBeenCalled()
      pointer(window, 'pointerup', 30, 40)
      expect(design.updateFrame).toHaveBeenCalledExactlyOnceWith(file, expect.objectContaining(moving ? { x: 20, y: 30 } : { width: 420, height: 330 }))
    }
    if (kind === 'html') {
      act(() => button('Mobile 390').click())
      expect(design.updateFrame).toHaveBeenLastCalledWith(file, { width: 390, height: 844, preset: 'mobile' })
    }
  })

  it('ignores shortcuts in another pane and while the design host is inert', () => {
    const design = renderFloatingDesign()
    const other = document.createElement('div')
    document.body.append(other)
    onTestFinished(() => other.remove())
    const key = (target: HTMLElement, key: string, ctrlKey = false) => {
      const event = new KeyboardEvent('keydown', { key, ctrlKey, bubbles: true, cancelable: true })
      act(() => { target.dispatchEvent(event) })
      expect(event.defaultPrevented).toBe(false)
    }
    key(other, 'z', true)
    key(other, '-', true)
    key(other, 'Escape')
    container.setAttribute('inert', '')
    key(document.body, 'Delete')
    key(document.body, 'ArrowRight')
    key(document.body, 'd', true)
    key(document.body, 'r')
    expect(design.deleteFrame).not.toHaveBeenCalled()
    expect(design.duplicateFrame).not.toHaveBeenCalled()
    expect(design.updateFrame).not.toHaveBeenCalled()
    expect(button('Select').getAttribute('aria-pressed')).toBe('true')
  })

  it('switches modes, nudges, duplicates and deletes with keyboard shortcuts', () => {
    const design = renderFloatingDesign()
    function key(key: string, options: KeyboardEventInit = {}) {
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key, ...options }))
      })
    }
    for (const [shortcut, mode] of [
      ['c', 'Annotate'],
      ['r', 'Preview'],
      ['v', 'Select'],
    ]) {
      key(shortcut)
      expect(button(mode).getAttribute('aria-pressed')).toBe('true')
    }
    key('ArrowRight')
    expect(design.updateFrame).toHaveBeenLastCalledWith('index.html', { x: 1 })
    key('ArrowDown', { shiftKey: true })
    expect(design.updateFrame).toHaveBeenLastCalledWith('index.html', { y: 10 })
    key('d', { ctrlKey: true })
    expect(design.duplicateFrame).toHaveBeenCalledWith('index.html')
    key('Delete')
    expect(design.deleteFrame).toHaveBeenCalledWith('index.html')
  })

  it('applies duplicate and Backspace to the selected element while preserving the frame', () => {
    const design = renderFloatingDesign()
    const file = 'index.html'
    const selection = { file, nodeId: 'n2', tag: 'h1', selector: 'h1', classes: [] }
    const bundles = { [file]: { file, html: '<main><h1>Title</h1></main>', assets: {}, mtimeMs: 1, revision: 'r1' } }
    act(() => root.render(<DesignPanel design={{ ...design, selection, bundles }} />))
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', metaKey: true }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace' }))
    })
    expect(design.applyHtmlEdit).toHaveBeenNthCalledWith(1, file, '<main><h1>Title</h1>\n<h1>Title</h1></main>', true)
    expect(design.applyHtmlEdit).toHaveBeenNthCalledWith(2, file, '<main></main>', true)
    expect(design.setSelection).toHaveBeenCalledWith(null)
    expect(design.duplicateFrame).not.toHaveBeenCalled()
    expect(design.deleteFrame).not.toHaveBeenCalled()
  })

  it('filters pins without renumbering and jumps to another frame', () => {
    const design = renderFloatingDesign()
    const pins = [{ ...design.pins[0], id: 'other', file: 'about.html', nodeId: 'n2' }, ...design.pins]
    act(() => root.render(<DesignPanel design={{ ...design, pins }} />))
    clickText('Pins', '[role="tab"]')
    clickText('This frame', '[role="radio"]')
    expect(button('Jump to pin 1')).toBeNull()
    expect(button('Jump to pin 2')).toBeTruthy()
    clickText('All frames', '[role="radio"]')
    act(() => button('Jump to pin 1').click())
    expect(design.setActiveFile).toHaveBeenCalledWith('about.html')
  })

  it('collapses to a four-tool rail and opens directly to each tab without remounting the canvas', () => {
    renderFloatingDesign()
    const viewport = container.querySelector('[data-testid="design-canvas-viewport"]')
    for (const label of ['Tokens', 'Layers', 'Pins', 'Style']) {
      act(() => button(label === 'Tokens' ? 'Hide style inspector' : 'Close inspector').click())
      expect(container.querySelector('[role="tablist"]')).toBeNull()
      expect(container.querySelectorAll('[aria-label="Inspector tools"] button')).toHaveLength(4)
      expect(button('Pins').textContent).toContain('1')
      expect(button('Show style inspector').getAttribute('aria-pressed')).toBe('false')
      act(() => button(label).click())
      expect(container.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe(label)
      expect(container.querySelector('[data-testid="design-canvas-viewport"]')).toBe(viewport)
    }
  })

  it('shades only the inspector body and restores the selected tab', () => {
    renderFloatingDesign()
    const layers = () => [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((tab) => tab.textContent === 'Layers')!
    act(() => layers().click())
    act(() => button('Shade inspector').click())
    expect(container.querySelector('[role="tablist"]')).toBeNull()
    expect(button('Hide style inspector').getAttribute('aria-pressed')).toBe('true')
    act(() => button('Expand inspector').click())
    expect(layers().getAttribute('aria-selected')).toBe('true')
  })

  it('drags and resizes inside the detached window, clamps to bounds and resets on double click', () => {
    const popup = Object.assign(new EventTarget(), { closed: false, document }) as unknown as Window
    renderFloatingDesign(popup)
    const palette = container.querySelector<HTMLElement>('[aria-label="Floating inspector"]')!
    const header = palette.firstElementChild!
    const edge = palette.querySelector('[role="separator"]')!
    vi.spyOn(palette.parentElement!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 600))
    Object.defineProperty(palette, 'offsetHeight', { value: 200 })
    function pointer(target: EventTarget, type: string, clientX: number, clientY = 0) {
      act(() => {
        target.dispatchEvent(new MouseEvent(type, { clientX, clientY, bubbles: true }))
      })
    }
    pointer(header, 'pointerdown', 600, 20)
    pointer(window, 'pointermove', 400, 200)
    expect(palette.style.right).toBe('12px')
    pointer(popup, 'pointermove', 540, 100)
    expect([palette.style.right, palette.style.top]).toEqual(['72px', '92px'])
    pointer(popup, 'pointermove', -200, 900)
    expect([palette.style.right, palette.style.top]).toEqual(['524px', '348px'])
    pointer(popup, 'pointerup', 0)
    pointer(header, 'dblclick', 0)
    expect([palette.style.right, palette.style.top]).toEqual(['12px', '12px'])
    pointer(edge, 'pointerdown', 524)
    pointer(popup, 'pointermove', 100)
    expect(palette.style.width).toBe('420px')
    pointer(popup, 'pointermove', 700)
    expect(palette.style.width).toBe('220px')
    act(() => {
      popup.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    pointer(popup, 'pointermove', 100)
    expect(palette.style.width).toBe('264px')
    act(() => {
      edge.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    })
    expect(palette.style.width).toBe('272px')
  })

  it('places mode and zoom groups over the canvas and fits the frames after zooming', () => {
    renderFloatingDesign()
    const workspace = container.querySelector('[data-testid="design-canvas-viewport"]')!.parentElement!
    const modes = workspace.querySelector('[role="group"][aria-label="Design canvas mode"]')!
    const zoom = workspace.querySelector('[role="group"][aria-label="Zoom controls"]')!
    expect(modes.contains(button('Select'))).toBe(true)
    expect(button('Annotate').textContent).toContain('1')
    for (const label of ['Annotate', 'Preview', 'Select']) {
      act(() => button(label).click())
      expect(modes.querySelector('[aria-pressed="true"]')).toBe(button(label))
    }
    expect(zoom.contains(button('Zoom out'))).toBe(true)
    act(() => button('Zoom out').click())
    expect(button('Zoom presets').textContent).toBe('80%')
    act(() => button('Zoom in').click())
    act(() => button('Zoom in').click())
    expect(button('Zoom presets').textContent).toBe('125%')
    for (const item of ['50%', '100%', '200%', 'Fit active frame', 'Fit all']) {
      act(() => button('Zoom presets').click())
      clickText(item, '[role="menuitem"]')
      expect(button('Zoom presets').textContent).toBe(item.endsWith('%') ? item : '100%')
    }
  })

  it('dismisses the searchable switcher via detached Escape and outside pointer events', () => {
    const popup = Object.assign(new EventTarget(), { closed: false, document }) as unknown as Window
    const design = renderFloatingDesign(popup)
    const open = () => act(() => button('Switch design workspace').click())
    open()
    expect(container.querySelector('[role="menu"] input')).toBeTruthy()
    act(() => {
      popup.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(container.querySelector('[data-design-popover][role="menu"]')).toBeNull()
    expect(design.setSelection).not.toHaveBeenCalled()
    open()
    act(() => {
      popup.dispatchEvent(new MouseEvent('pointerdown'))
    })
    expect(container.querySelector('[data-design-popover][role="menu"]')).toBeNull()
  })

  it('exports the active artboard in all four header menu formats', () => {
    const design = renderFloatingDesign()
    const trigger = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Export')!
    const options = [
      ['Standalone HTML…', 'html', 2],
      ['PNG (2× Retina)…', 'png', 2],
      ['PNG (1×)…', 'png', 1],
      ['PDF…', 'pdf', 2],
    ] as const
    for (const [label, format, scale] of options) {
      act(() => trigger.click())
      const item = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent === label)!
      act(() => item.click())
      expect(design.exportFrame).toHaveBeenLastCalledWith('index.html', format, scale, true)
      expect(container.querySelector('[data-design-popover][role="menu"]')).toBeNull()
    }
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
    const fitBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Zoom presets"]')!
    expect(fitBtn.textContent).toBe('100%')

    act(() => zoomInBtn.click())
    expect(fitBtn.textContent).toBe('125%')

    act(() => zoomOutBtn.click())
    expect(fitBtn.textContent).toBe('100%')

    // Non-passive Ctrl+Wheel zoom prevents default and updates zoom even on line-mode deltas
    const viewport = container.querySelector<HTMLDivElement>('[data-testid="design-canvas-viewport"]')!
    const wheelEvent = new WheelEvent('wheel', { deltaY: -3, deltaMode: 1, ctrlKey: true, cancelable: true, bubbles: true })
    act(() => {
      viewport.dispatchEvent(wheelEvent)
    })
    expect(wheelEvent.defaultPrevented).toBe(true)
    expect(Number.parseInt(fitBtn.textContent ?? '0', 10)).toBeGreaterThan(100)

    // Keyboard Ctrl+0 resets zoom back to 100%, Ctrl+- zooms out, Ctrl+= zooms in
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '0', ctrlKey: true, cancelable: true }))
    })
    expect(fitBtn.textContent).toBe('100%')

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '-', ctrlKey: true, cancelable: true }))
    })
    expect(fitBtn.textContent).toBe('80%')

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '=', ctrlKey: true, cancelable: true }))
    })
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
      close() {
        this.closed = true
      }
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
          targetWindow.dispatchEvent(
            new MessageEvent('message', {
              data: { type: 'apex-design-booted' },
              source: fakeContentWindow as unknown as MessageEventSource,
            }),
          )
        })
        return { fakeContentWindow, hostPort: hostPort as FakePort | null, received }
      }

      // 1. Docked initial render
      act(() =>
        root.render(
          <InspectorWindowContext value={{ popup: null, toggle: undefined }}>
            <DesignPanel design={design} />
          </InspectorWindowContext>,
        ),
      )
      const docked = handshake(window)
      const overlay = container.querySelector('iframe')!.nextElementSibling!
      const raf = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1234)
      const cancel = vi.spyOn(window, 'cancelAnimationFrame')
      function hover(clientX: number) {
        act(() => {
          overlay.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX }))
        })
      }
      hover(10)
      hover(24)
      expect(raf).toHaveBeenCalledTimes(1)
      act(() => raf.mock.calls[0][0](0))
      expect(docked.received).toContainEqual({ type: 'hover', x: 24, y: 0 })
      hover(50)
      act(() => {
        overlay.dispatchEvent(new MouseEvent('pointerout', { bubbles: true }))
      })
      expect(cancel).toHaveBeenCalledWith(1234)
      raf.mockRestore()
      cancel.mockRestore()
      expect(docked.received.some((m) => (m as { type?: string }).type === 'render')).toBe(true)
      expect(container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=')

      act(() => button('Zoom in').click())
      act(() => button('Annotate').click())
      const selection = { file: 'index.html', nodeId: 'n1', tag: 'h1', selector: 'h1', classes: [] }
      const pins = [{ ...selection, id: 'p1', at: 1, workspace: 'detach-ws', note: 'Update', x: 10, y: 10 }]
      act(() =>
        root.render(
          <InspectorWindowContext value={{ popup: null, toggle: undefined }}>
            <DesignPanel design={{ ...design, selection, pins }} />
          </InspectorWindowContext>,
        ),
      )
      expect(docked.received).toContainEqual({ type: 'mode', mode: 'annotate' })
      expect(docked.received).toContainEqual({ type: 'select', nodeId: 'n1' })
      expect(docked.received).toContainEqual({ type: 'measure', pinNodeIds: ['n1'] })
      expect(docked.received.filter((m) => (m as { type: string }).type === 'render')).toHaveLength(1)
      clickText('Pins', '[role="tab"]')
      act(() => button('Jump to pin 1').click())
      expect(docked.received).toContainEqual({ type: 'select', nodeId: 'n1', scroll: true })
      act(() => {
        docked.hostPort!.postMessage({ type: 'selected', selection, silent: true })
      })
      expect(design.setSelection).toHaveBeenCalledWith(expect.objectContaining({ nodeId: 'n1' }))

      // 2. Detach into popup window
      const popupTarget = new EventTarget() as unknown as Window
      Object.defineProperty(popupTarget, 'closed', { value: false, configurable: true })
      Object.defineProperty(popupTarget, 'document', { value: document, configurable: true })

      act(() =>
        root.render(
          <InspectorWindowContext value={{ popup: popupTarget, toggle: undefined }}>
            <DesignPanel design={design} />
          </InspectorWindowContext>,
        ),
      )

      const detached = handshake(popupTarget)
      expect(detached.received.some((m) => (m as { type?: string }).type === 'render')).toBe(true)
      expect(container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=')

      // Forwarded wheel-zoom from preview iframe adjusts zoom in detached window
      const fitBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Zoom presets"]')!
      const beforeZoom = Number.parseInt(fitBtn.textContent ?? '100', 10)
      act(() => {
        detached.hostPort!.postMessage({ type: 'wheel-zoom', deltaY: -120, deltaMode: 0, clientX: 50, clientY: 50 })
      })
      expect(Number.parseInt(fitBtn.textContent ?? '0', 10)).toBeGreaterThan(beforeZoom)

      // 3. Re-attach back to main window
      act(() =>
        root.render(
          <InspectorWindowContext value={{ popup: null, toggle: undefined }}>
            <DesignPanel design={design} />
          </InspectorWindowContext>,
        ),
      )
      const reattached = handshake(window)
      expect(reattached.received.some((m) => (m as { type?: string }).type === 'render')).toBe(true)
      expect(container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=')
    } finally {
      ;(window as unknown as { apex?: unknown }).apex = prevApex
      ;(globalThis as unknown as { MessageChannel: typeof MessageChannel }).MessageChannel = prevMessageChannel
    }
  })

  it('remounts scripted artboards cleanly on reload and surfaces live frame diagnostics', () => {
    const prevApex = (window as unknown as { apex?: unknown }).apex
    const prevMessageChannel = globalThis.MessageChannel

    class FakePort extends EventTarget {
      peer!: FakePort
      posted: unknown[] = []
      start() {}
      close() {}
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
      const reportFrameDiagnostics = vi.fn()
      const baseWs = {
        slug: 'scripted-ws',
        name: 'Scripted',
        path: '/proj/.apex/designs/scripted-ws',
        scope: 'project' as const,
        createdAt: 1,
        updatedAt: 2,
        frames: [{ file: 'cards.html', kind: 'html' as const, label: 'Cards', x: 0, y: 0, width: 640, height: 480 }],
      }
      const renderWith = (html: string, revision: string, frameDiagnostics?: DesignWorkspaceApi['frameDiagnostics']) => {
        const design = makeMockDesign({
          activeWorkspace: baseWs,
          activeFile: 'cards.html',
          bundles: { 'cards.html': { file: 'cards.html', html, assets: {}, mtimeMs: 1, revision } },
          frameDiagnostics,
          reportFrameDiagnostics,
        })
        act(() => root.render(<DesignPanel design={design} />))
      }

      const boot = () => {
        const iframe = container.querySelector('iframe')!
        let hostPort: FakePort | null = null
        const received: unknown[] = []
        const fakeWin = {
          postMessage: vi.fn((data: { type?: string }, _origin: string, transfer?: FakePort[]) => {
            if (data?.type === 'apex-design-init' && transfer?.[0]) {
              hostPort = transfer[0]
              hostPort.addEventListener('message', (ev) => received.push((ev as MessageEvent).data))
              hostPort.postMessage({ type: 'port-ready' })
            }
          }),
        }
        Object.defineProperty(iframe, 'contentWindow', { value: fakeWin, configurable: true })
        act(() => {
          window.dispatchEvent(new MessageEvent('message', { data: { type: 'apex-design-booted' }, source: fakeWin as unknown as MessageEventSource }))
        })
        return { iframe, hostPort: hostPort!, received }
      }

      renderWith('<!doctype html><html><body><h1>V1</h1><script>const x = 1;</script></body></html>', 'rev-1')
      const first = boot()
      expect(first.received.some((m) => (m as { type?: string }).type === 'render')).toBe(true)

      // Emit a live diagnostic from the iframe and verify it propagates
      act(() => {
        first.hostPort.postMessage({
          type: 'rendered',
          file: 'cards.html',
          externalScripts: [],
          diagnostics: { errors: ['TypeError: null is not an object'] },
        })
      })
      expect(reportFrameDiagnostics).toHaveBeenCalledWith('cards.html', expect.objectContaining({ errors: ['TypeError: null is not an object'] }))

      // Reloading a scripted artboard with a new revision remounts the iframe for a clean JS realm
      renderWith('<!doctype html><html><body><h1>V2</h1><script>const x = 2;</script></body></html>', 'rev-2', {
        'cards.html': { errors: ['TypeError: null is not an object'] },
      })
      expect(container.textContent).toContain('Artboard script error: TypeError: null is not an object')
      const secondIframe = container.querySelector('iframe')!
      expect(secondIframe).not.toBe(first.iframe)
      const second = boot()
      expect(second.received.some((m) => (m as { type?: string }).type === 'render')).toBe(true)

      // Reordering artboards can replace contentWindow without replacing the iframe element.
      const moved = boot()
      expect(moved.iframe).toBe(second.iframe)
      expect(moved.received).toContainEqual(expect.objectContaining({ type: 'render', file: 'cards.html' }))
      act(() => {
        moved.iframe.dispatchEvent(new Event('load'))
        second.hostPort.postMessage({ type: 'diagnostics', diagnostics: { emptyRender: true } })
      })
      expect(moved.iframe.contentWindow!.postMessage).toHaveBeenCalledTimes(1)
      expect(reportFrameDiagnostics).not.toHaveBeenCalledWith('cards.html', expect.objectContaining({ emptyRender: true }))
    } finally {
      ;(window as unknown as { apex?: unknown }).apex = prevApex
      ;(globalThis as unknown as { MessageChannel: typeof MessageChannel }).MessageChannel = prevMessageChannel
    }
  })
})

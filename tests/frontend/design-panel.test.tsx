// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DesignPanel } from '../../apps/desktop/src/components/inspector/design/DesignPanel'
import { DesignPinTray } from '../../apps/desktop/src/components/DesignPinTray'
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
})

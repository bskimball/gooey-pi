// @vitest-environment jsdom

import { defaultKeymap, indentWithTab } from '@codemirror/commands'
import { EditorView, keymap } from '@codemirror/view'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createActor } from 'xstate'
import { EditorPanel } from '../../apps/desktop/src/components/inspector/EditorPanel'
import { editorPanelMachine, type EditorTarget } from '../../apps/desktop/src/components/inspector/editorPanelMachine'
import { DEFAULT_AUTOCOMPLETE_DEBOUNCE_MS, ghostTextField, inlineAutocomplete, type InlineAutocompleteRequestParams } from '../../apps/desktop/src/components/inspector/inlineAutocomplete'
import { TaskWorkflowContext } from '../../apps/desktop/src/lib/task-context'
import { DEFAULT_EDITOR_AUTOCOMPLETE_MODELS, type ApexApi, type EditorAutocompleteResult, type NativeExternalEngineId } from '../../apps/desktop/src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function dispatchKey(view: EditorView, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  view.contentDOM.dispatchEvent(event)
  return event
}

describe('inlineAutocomplete CodeMirror 6 extension', () => {
  let host: HTMLDivElement

  beforeAll(() => {
    if (typeof Range.prototype.getClientRects === 'function') return
    Range.prototype.getClientRects = () => document.body.getClientRects()
    return () => {
      Reflect.deleteProperty(Range.prototype, 'getClientRects')
    }
  })

  beforeEach(() => {
    vi.useFakeTimers()
    host = document.createElement('div')
    document.body.append(host)
  })

  afterEach(() => {
    host.remove()
    vi.useRealTimers()
  })

  function mountEditor(doc: string, request: (params: InlineAutocompleteRequestParams) => Promise<string | null>, cancel: (requestId: string) => void = vi.fn(), enabled = true) {
    const view = new EditorView({
      parent: host,
      doc,
      extensions: [inlineAutocomplete({ enabled, request, cancel }), keymap.of([indentWithTab, ...defaultKeymap])],
    })
    onTestFinished(() => view.destroy())
    return view
  }

  it('triggers a debounced request after typing and renders the ghost-text widget', async () => {
    const request = vi.fn(async () => ' = 42;')
    const cancel = vi.fn()
    const view = mountEditor('const x', request, cancel)

    view.dispatch({
      changes: { from: 7, to: 7, insert: 'Value' },
      selection: { anchor: 12 },
    })

    expect(request).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(DEFAULT_AUTOCOMPLETE_DEBOUNCE_MS - 1)
    expect(request).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({
        prefix: 'const xValue',
        suffix: '',
        requestId: expect.any(String),
      }),
    )

    expect(view.state.field(ghostTextField)).toEqual({ pos: 12, text: ' = 42;' })
    const widget = host.querySelector<HTMLElement>('[data-ghost-text="true"]')
    expect(widget?.textContent).toBe(' = 42;')
  })

  it('accepts full ghost text with Tab and falls back to indentWithTab when no ghost text is active', async () => {
    const request = vi.fn(async () => ' world!')
    const view = mountEditor('hello', request)

    // Without active ghost text, Tab indents normally via indentWithTab.
    view.dispatch({ selection: { anchor: 0 } })
    dispatchKey(view, 'Tab')
    expect(view.state.sliceDoc()).toBe('  hello')

    // Type at end of line to trigger ghost text.
    const end = view.state.doc.length
    view.dispatch({
      changes: { from: end, to: end, insert: ',' },
      selection: { anchor: end + 1 },
    })
    await vi.advanceTimersByTimeAsync(DEFAULT_AUTOCOMPLETE_DEBOUNCE_MS)
    expect(view.state.field(ghostTextField)?.text).toBe(' world!')

    // Tab accepts full ghost suggestion and moves cursor to the end.
    dispatchKey(view, 'Tab')
    expect(view.state.sliceDoc()).toBe('  hello, world!')
    expect(view.state.selection.main.head).toBe('  hello, world!'.length)
    expect(view.state.field(ghostTextField)).toBeNull()
    expect(host.querySelector('[data-ghost-text="true"]')).toBeNull()
  })

  it('accepts the next word chunk with Mod-ArrowRight and preserves remaining ghost text', async () => {
    const request = vi.fn(async () => ' foo bar\n  baz')
    const view = mountEditor('const', request)

    view.dispatch({
      changes: { from: 5, to: 5, insert: ' x =' },
      selection: { anchor: 9 },
    })
    await vi.advanceTimersByTimeAsync(DEFAULT_AUTOCOMPLETE_DEBOUNCE_MS)
    expect(view.state.field(ghostTextField)).toEqual({ pos: 9, text: ' foo bar\n  baz' })

    const isMac = /Mac|iPhone|iPod|iPad/i.test(navigator.platform)
    const mod = isMac ? { metaKey: true } : { ctrlKey: true }

    dispatchKey(view, 'ArrowRight', mod)
    expect(view.state.sliceDoc()).toBe('const x = foo')
    expect(view.state.selection.main.head).toBe(13)
    expect(view.state.field(ghostTextField)).toEqual({ pos: 13, text: ' bar\n  baz' })

    dispatchKey(view, 'ArrowRight', mod)
    expect(view.state.sliceDoc()).toBe('const x = foo bar')
    expect(view.state.field(ghostTextField)).toEqual({ pos: 17, text: '\n  baz' })

    dispatchKey(view, 'ArrowRight', mod)
    expect(view.state.sliceDoc()).toBe('const x = foo bar\n  baz')
    expect(view.state.field(ghostTextField)).toBeNull()
  })

  it('dismisses ghost text on Escape', async () => {
    const request = vi.fn(async () => 'return true')
    const view = mountEditor('function ok() { ', request)

    view.dispatch({
      changes: { from: 16, to: 16, insert: '' },
      selection: { anchor: 16 },
    })
    view.dispatch({
      changes: { from: 16, to: 16, insert: ' ' },
      selection: { anchor: 17 },
    })
    await vi.advanceTimersByTimeAsync(DEFAULT_AUTOCOMPLETE_DEBOUNCE_MS)
    expect(view.state.field(ghostTextField)?.text).toBe('return true')

    dispatchKey(view, 'Escape')
    expect(view.state.field(ghostTextField)).toBeNull()
    expect(view.state.sliceDoc()).toBe('function ok() {  ')
  })

  it('cancels in-flight requests and discards stale responses on typing or cursor movement', async () => {
    const first = createDeferred<string | null>()
    const second = createDeferred<string | null>()
    const request = vi.fn<(params: InlineAutocompleteRequestParams) => Promise<string | null>>().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const cancel = vi.fn()
    const view = mountEditor('let a', request, cancel)

    // 1. Trigger first request.
    view.dispatch({
      changes: { from: 5, to: 5, insert: ' = ' },
      selection: { anchor: 8 },
    })
    await vi.advanceTimersByTimeAsync(DEFAULT_AUTOCOMPLETE_DEBOUNCE_MS)
    expect(request).toHaveBeenCalledTimes(1)
    const firstId = request.mock.calls[0][0].requestId

    // 2. Typing while first request is in flight cancels it immediately.
    view.dispatch({
      changes: { from: 8, to: 8, insert: '1' },
      selection: { anchor: 9 },
    })
    expect(cancel).toHaveBeenCalledWith(firstId)

    // Stale resolution from first request is discarded.
    first.resolve('999')
    await Promise.resolve()
    expect(view.state.field(ghostTextField)).toBeNull()

    // 3. Second request fires after debounce.
    await vi.advanceTimersByTimeAsync(DEFAULT_AUTOCOMPLETE_DEBOUNCE_MS)
    expect(request).toHaveBeenCalledTimes(2)
    const secondId = request.mock.calls[1][0].requestId

    // 4. Moving cursor cancels second request and discards its late response.
    view.dispatch({ selection: { anchor: 0 } })
    expect(cancel).toHaveBeenCalledWith(secondId)
    second.resolve('234')
    await Promise.resolve()
    expect(view.state.field(ghostTextField)).toBeNull()
  })
})

describe('EditorPanel type-ahead integration', () => {
  const file: EditorTarget = { root: '/repo', path: 'src/index.ts', fullPath: '/repo/src/index.ts', harness: 'native' }
  const disk = { path: file.path, text: 'const greeting = ', revision: 'r1', truncated: false }
  const readTextFile = vi.fn<ApexApi['projects']['readTextFile']>()
  const writeTextFile = vi.fn<ApexApi['projects']['writeTextFile']>()
  const listFiles = vi.fn<ApexApi['projects']['listFiles']>()
  const complete = vi.fn<NonNullable<ApexApi['editorAutocomplete']>['complete']>()
  const cancel = vi.fn<NonNullable<ApexApi['editorAutocomplete']>['cancel']>()

  let container: HTMLDivElement
  let root: Root

  beforeAll(() => {
    if (typeof Range.prototype.getClientRects === 'function') return
    Range.prototype.getClientRects = () => document.body.getClientRects()
    return () => {
      Reflect.deleteProperty(Range.prototype, 'getClientRects')
    }
  })

  beforeEach(() => {
    vi.useFakeTimers()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    readTextFile.mockReset().mockResolvedValue(disk)
    writeTextFile.mockReset().mockResolvedValue({ path: file.path, revision: 'r2' })
    listFiles.mockReset().mockResolvedValue({ entries: [{ path: file.path, type: 'file' }], skipped: 0 })
    complete.mockReset().mockResolvedValue({ text: '"hello"', model: DEFAULT_EDITOR_AUTOCOMPLETE_MODELS.codex, engine: 'codex-app-server' })
    cancel.mockReset().mockResolvedValue(undefined)
    vi.stubGlobal('apex', {
      projects: { readTextFile, writeTextFile, listFiles },
      editorAutocomplete: { complete, cancel },
    })
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  function findEditorView() {
    const content = container.querySelector<HTMLElement>('[role="textbox"]')
    const view = content && EditorView.findFromDOM(content)
    if (!view) throw new Error('Expected a mounted CodeMirror editor')
    return view
  }

  function findToggleButton() {
    const match = [...container.querySelectorAll<HTMLButtonElement>('[aria-label="Editor status"] button')].find((btn) => btn.hasAttribute('aria-pressed') && /type-ahead/i.test(btn.title))
    if (!match) throw new Error('Missing type-ahead toggle button')
    return match
  }

  async function renderPanel(
    options: {
      enabled?: boolean
      engine?: NativeExternalEngineId
      onToggle?: (enabled: boolean) => void
    } = {},
  ) {
    const actor = createActor(editorPanelMachine).start()
    onTestFinished(() => {
      actor.stop()
    })
    const onToggle = options.onToggle ?? vi.fn()
    const workflow = {
      sessionFile: '/sessions/chat.jsonl',
      attach: vi.fn(),
      excerpts: [],
      receipts: [],
      persistedUserIds: new Set<string>(),
      idle: true,
      pending: false,
      isSide: false,
      finished: new Set<string>(),
      remove: vi.fn(),
      edit: vi.fn(),
      review: vi.fn(),
      createSide: vi.fn(),
      bringBack: vi.fn(),
    }
    const renderTree = (enabled: boolean, engine: NativeExternalEngineId) => (
      <TaskWorkflowContext.Provider value={workflow}>
        <EditorPanel
          actor={actor}
          cwd={file.root}
          harness={file.harness}
          editorAutocompleteEnabled={enabled}
          editorAutocompleteModels={{ ...DEFAULT_EDITOR_AUTOCOMPLETE_MODELS }}
          editorAutocompleteEngine={engine}
          onToggleEditorAutocomplete={onToggle}
          onOpenInEditor={(target) => actor.send({ type: 'OPEN_FILE', file: target })}
          onOpenInVsCode={vi.fn()}
          onBrowse={vi.fn()}
        />
      </TaskWorkflowContext.Provider>
    )

    const initialEnabled = options.enabled ?? true
    const initialEngine = options.engine ?? 'codex-app-server'
    await act(async () => {
      root.render(renderTree(initialEnabled, initialEngine))
      actor.send({ type: 'OPEN_FILE', file })
    })
    await act(async () => vi.dynamicImportSettled())
    return {
      actor,
      onToggle,
      rerender: async (enabled: boolean, engine: NativeExternalEngineId = initialEngine) => {
        await act(async () => {
          root.render(renderTree(enabled, engine))
        })
      },
    }
  }

  it('shows Terra for Codex and Hydrogen for Antigravity, and toggles via onToggleEditorAutocomplete', async () => {
    const onToggle = vi.fn()
    const { rerender } = await renderPanel({ enabled: true, engine: 'codex-app-server', onToggle })

    const codexToggle = findToggleButton()
    expect(container.querySelector('[aria-label="Editor status"]')?.textContent).toContain('1:1')
    expect(codexToggle.textContent?.trim()).toBe('Terra')
    expect(codexToggle.getAttribute('aria-pressed')).toBe('true')
    expect(codexToggle.title).toContain('Codex · Terra')

    await act(async () => codexToggle.click())
    expect(onToggle).toHaveBeenCalledWith(false)

    await rerender(true, 'antigravity-acp')
    const agyToggle = findToggleButton()
    expect(agyToggle.textContent?.trim()).toBe('Hydrogen')
    expect(agyToggle.getAttribute('aria-pressed')).toBe('true')
    expect(agyToggle.title).toContain('Antigravity · Hydrogen')

    await rerender(false, 'antigravity-acp')
    const offToggle = findToggleButton()
    expect(offToggle.textContent?.trim()).toBe('Type-ahead off')
    expect(offToggle.getAttribute('aria-pressed')).toBe('false')
    await act(async () => offToggle.click())
    expect(onToggle).toHaveBeenLastCalledWith(true)
  })

  it('wires CodeEditor to window.apex.editorAutocomplete and disables/cancels requests when toggled off', async () => {
    const pending = createDeferred<EditorAutocompleteResult | null>()
    complete.mockReturnValueOnce(pending.promise)

    const { rerender } = await renderPanel({ enabled: true, engine: 'antigravity-acp' })
    const view = findEditorView()

    act(() => {
      const end = view.state.doc.length
      view.dispatch({
        changes: { from: end, to: end, insert: '"hi' },
        selection: { anchor: end + 3 },
      })
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEFAULT_AUTOCOMPLETE_DEBOUNCE_MS)
    })

    expect(complete).toHaveBeenCalledTimes(1)
    expect(complete).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: file.root,
        path: file.path,
        language: 'typescript',
        prefix: 'const greeting = "hi',
        suffix: '',
        engine: 'antigravity-acp',
        requestId: expect.any(String),
      }),
    )

    // Toggling off while in flight cancels the active request.
    const activeRequestId = complete.mock.calls[0][0].requestId
    await rerender(false, 'antigravity-acp')
    expect(cancel).toHaveBeenCalledWith(activeRequestId)

    // Typing while toggled off does not issue any new autocomplete requests.
    act(() => {
      const end = view.state.doc.length
      view.dispatch({
        changes: { from: end, to: end, insert: '!"' },
        selection: { anchor: end + 2 },
      })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEFAULT_AUTOCOMPLETE_DEBOUNCE_MS + 100)
    })
    expect(complete).toHaveBeenCalledTimes(1)
  })
})

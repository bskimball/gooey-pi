// @vitest-environment jsdom

import { completionStatus, currentCompletions, selectedCompletion } from '@codemirror/autocomplete'
import { defaultKeymap, indentWithTab } from '@codemirror/commands'
import { EditorSelection, EditorState, StateEffect, Transaction } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createActor } from 'xstate'
import { EditorPanel } from '../../apps/desktop/src/components/inspector/EditorPanel'
import { editorPanelMachine, type EditorTarget } from '../../apps/desktop/src/components/inspector/editorPanelMachine'
import { acceptGhostText, acceptGhostTextChunk, dismissGhostText, skipAutocompleteAnnotation, DEFAULT_AUTOCOMPLETE_DEBOUNCE_MS, ghostTextField, inlineAutocomplete, type InlineAutocompleteRequestParams } from '../../apps/desktop/src/components/inspector/inlineAutocomplete'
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

function typeAtCursor(view: EditorView, insert: string) {
  view.dispatch({ ...view.state.replaceSelection(insert), userEvent: 'input.type' })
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
      extensions: [EditorState.allowMultipleSelections.of(true), inlineAutocomplete({ enabled, request, cancel }), keymap.of([indentWithTab, ...defaultKeymap])],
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

  it('keeps the remaining suggestion while typing through it without another request', async () => {
    const request = vi.fn(async () => ' = 42;')
    const cancel = vi.fn()
    const view = mountEditor('const ', request, cancel)
    view.dispatch({ changes: { from: 6, insert: 'x' }, selection: { anchor: 7 } })
    await vi.advanceTimersByTimeAsync(DEFAULT_AUTOCOMPLETE_DEBOUNCE_MS)
    view.dispatch({ changes: { from: 7, insert: ' = ' }, selection: { anchor: 10 } })
    view.dispatch({ changes: { from: 10, insert: '4' }, selection: { anchor: 11 } })
    expect(view.state.field(ghostTextField)).toEqual({ pos: 11, text: '2;' })
    await vi.advanceTimersByTimeAsync(DEFAULT_AUTOCOMPLETE_DEBOUNCE_MS)
    expect(request).toHaveBeenCalledOnce()
    expect(cancel).not.toHaveBeenCalled()
    view.dispatch({ changes: { from: 11, insert: '2;' }, selection: { anchor: 13 } })
    expect(view.state.field(ghostTextField)).toBeNull()
    expect(view.state.sliceDoc()).toBe('const x = 42;')
  })

  it.each(['\n', '\r\n'])('normalizes CRLF during type-through, chunk and full acceptance with %j documents', async separator => {
    const request = vi.fn(async () => 'one\r\ntwo\rthree\r\nfour')
    const view = mountEditor('x', request)
    view.dispatch({ effects: StateEffect.appendConfig.of(EditorState.lineSeparator.of(separator)) })
    view.dispatch({ changes: { from: 1, insert: '.' }, selection: { anchor: 2 } })
    await vi.advanceTimersByTimeAsync(300)
    expect(view.state.field(ghostTextField)?.text).toBe('one\ntwo\nthree\nfour')
    view.dispatch({ changes: { from: 2, insert: 'one' + separator }, selection: { anchor: 6 } })
    expect(view.state.field(ghostTextField)).toEqual({ pos: 6, text: 'two\nthree\nfour' })
    expect(acceptGhostTextChunk(view)).toBe(true)
    expect(acceptGhostTextChunk(view)).toBe(true)
    expect(view.state.selection.main.head).toBe(15)
    expect(acceptGhostText(view)).toBe(true)
    expect(view.state.sliceDoc()).toBe(['x.one', 'two', 'three', 'four'].join(separator))
    expect(view.state.selection.main.head).toBe(view.state.doc.length)
    expect(request).toHaveBeenCalledOnce()
  })

  it('restores cached suggestions on backspace and cursor return without another IPC request', async () => {
    expect(DEFAULT_AUTOCOMPLETE_DEBOUNCE_MS).toBe(300)
    const request = vi.fn(async () => 'foo')
    const view = mountEditor('x', request)
    view.dispatch({ changes: { from: 1, insert: '.' }, selection: { anchor: 2 } })
    await vi.advanceTimersByTimeAsync(300)
    view.dispatch({ changes: { from: 2, insert: 'b' }, selection: { anchor: 3 } })
    view.dispatch({ changes: { from: 2, to: 3 }, selection: { anchor: 2 } })
    await vi.advanceTimersByTimeAsync(0)
    expect(view.state.field(ghostTextField)?.text).toBe('foo')
    view.dispatch({ selection: { anchor: 0 } })
    view.dispatch({ selection: { anchor: 2 } })
    await vi.advanceTimersByTimeAsync(0)
    expect(view.state.field(ghostTextField)?.text).toBe('foo')
    await vi.advanceTimersByTimeAsync(300)
    expect(request).toHaveBeenCalledOnce()
  })

  it('evicts the least recently used context after 16 entries', async () => {
    const request = vi.fn(async () => '!')
    const view = mountEditor('x', request)
    const replace = (insert: string) => view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert }, selection: { anchor: insert.length },
    })
    for (let i = 0; i < 16; i++) {
      replace(String(i))
      await vi.advanceTimersByTimeAsync(300)
    }
    replace('0')
    await vi.advanceTimersByTimeAsync(0)
    replace('16')
    await vi.advanceTimersByTimeAsync(300)
    replace('0')
    await vi.advanceTimersByTimeAsync(0)
    expect(view.state.field(ghostTextField)?.text).toBe('!')
    replace('1')
    await vi.advanceTimersByTimeAsync(0)
    expect(view.state.field(ghostTextField)).toBeNull()
    await vi.advanceTimersByTimeAsync(300)
    expect(request).toHaveBeenCalledTimes(18)
  })

  it.each(['input.type.compose', 'undo', 'redo', 'skip'])('clears matching text and suppresses requests for %s', async event => {
    const request = vi.fn(async () => 'foo')
    const view = mountEditor('x', request)
    view.dispatch({ changes: { from: 1, insert: '.' }, selection: { anchor: 2 } })
    await vi.advanceTimersByTimeAsync(300)
    view.dispatch({
      changes: { from: 2, insert: 'f' }, selection: { anchor: 3 },
      annotations: event === 'skip' ? skipAutocompleteAnnotation.of(true) : Transaction.userEvent.of(event),
    })
    expect(view.state.field(ghostTextField)).toBeNull()
    await vi.advanceTimersByTimeAsync(300)
    expect(request).toHaveBeenCalledOnce()
  })

  it('clears the suggestion and skips edits with multiple cursors', async () => {
    const request = vi.fn(async () => 'foo')
    const view = mountEditor('x', request)
    view.dispatch({ changes: { from: 1, insert: '.' }, selection: { anchor: 2 } })
    await vi.advanceTimersByTimeAsync(300)
    view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(2)], 1) })
    expect(view.state.field(ghostTextField)).toBeNull()
    view.dispatch(view.state.replaceSelection('a'))
    await vi.advanceTimersByTimeAsync(300)
    expect(request).toHaveBeenCalledOnce()
  })

  it('leaves IME keys alone and clears visible text on composition start', async () => {
    const request = vi.fn(async () => 'foo')
    const view = mountEditor('x', request)
    view.dispatch({ changes: { from: 1, insert: '.' }, selection: { anchor: 2 } })
    await vi.advanceTimersByTimeAsync(300)
    vi.spyOn(view, 'composing', 'get').mockReturnValue(true)
    expect(acceptGhostText(view)).toBe(false)
    expect(acceptGhostTextChunk(view)).toBe(false)
    expect(dismissGhostText(view)).toBe(false)
    expect(view.state.field(ghostTextField)?.text).toBe('foo')
    view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    expect(view.state.field(ghostTextField)).toBeNull()
    view.dispatch({ changes: { from: 2, insert: 'a' }, selection: { anchor: 3 } })
    await vi.advanceTimersByTimeAsync(300)
    expect(request).toHaveBeenCalledOnce()
  })

  it('cancels in-flight requests on composition start', async () => {
    const pending = createDeferred<string>()
    const cancel = vi.fn()
    const view = mountEditor('x', () => pending.promise, cancel)
    view.dispatch({ changes: { from: 1, insert: '.' }, selection: { anchor: 2 } })
    await vi.advanceTimersByTimeAsync(300)
    view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    expect(cancel).toHaveBeenCalledOnce()
    pending.resolve('foo')
    await Promise.resolve()
    expect(view.state.field(ghostTextField)).toBeNull()
  })

  it('requests a new completion when typed text diverges', async () => {
    const request = vi.fn(async () => 'foo')
    const view = mountEditor('x', request)
    view.dispatch({ changes: { from: 1, insert: '.' }, selection: { anchor: 2 } })
    await vi.advanceTimersByTimeAsync(DEFAULT_AUTOCOMPLETE_DEBOUNCE_MS)
    view.dispatch({ changes: { from: 2, insert: 'b' }, selection: { anchor: 3 } })
    expect(view.state.field(ghostTextField)).toBeNull()
    await vi.advanceTimersByTimeAsync(DEFAULT_AUTOCOMPLETE_DEBOUNCE_MS)
    expect(request).toHaveBeenCalledTimes(2)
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

  it('resumes after IME commit, then allows manual refresh without duplicate requests', async () => {
    const request = vi.fn(async () => 'word')
    const view = mountEditor('abc', request)
    view.focus()
    view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    view.dispatch({ ...view.state.replaceSelection('文'), userEvent: 'input.type.compose' })
    await vi.advanceTimersByTimeAsync(400)
    expect(request).not.toHaveBeenCalled()
    view.contentDOM.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    await vi.advanceTimersByTimeAsync(400)
    expect(request).toHaveBeenCalledOnce()
    expect(view.state.field(ghostTextField)?.text).toBe('word')
    dispatchKey(view, ']', { altKey: true })
    dispatchKey(view, ']', { altKey: true })
    expect(request).toHaveBeenCalledTimes(2)
  })

  it.each(['different', 'bc', null])('retries against the new prefix after an unusable pending result %s', async result => {
    const pending = createDeferred<string | null>()
    const request = vi.fn<(params: InlineAutocompleteRequestParams) => Promise<string | null>>().mockReturnValueOnce(pending.promise).mockResolvedValue('next')
    const cancel = vi.fn()
    const view = mountEditor('', request, cancel)
    typeAtCursor(view, 'a')
    await vi.advanceTimersByTimeAsync(300)
    typeAtCursor(view, 'b')
    typeAtCursor(view, 'c')
    await vi.advanceTimersByTimeAsync(400)
    expect(request).toHaveBeenCalledOnce()
    expect(cancel).not.toHaveBeenCalled()
    pending.resolve(result)
    await vi.advanceTimersByTimeAsync(299)
    expect(view.state.field(ghostTextField)).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ prefix: 'abc' }))
    expect(view.state.field(ghostTextField)?.text).toBe('next')
  })

  it('cancels in-flight requests and discards stale responses on replacement or cursor movement', async () => {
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

    // A replacement changes the original prefix, unlike appending at the cursor.
    view.dispatch({
      changes: { from: 7, to: 8, insert: ' 1' },
      userEvent: 'input.type',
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
  const warm = vi.fn(async () => undefined)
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
    warm.mockClear()
    cancel.mockReset().mockResolvedValue(undefined)
    vi.stubGlobal('apex', {
      projects: { readTextFile, writeTextFile, listFiles },
      editorAutocomplete: { warm, complete, cancel },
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

  it('retains an in-flight suggestion across typing and rerenders, and gives unselected Tab to ghost text', async () => {
    const pending = createDeferred<EditorAutocompleteResult | null>()
    complete.mockReturnValueOnce(pending.promise)
    const { rerender } = await renderPanel()
    const view = findEditorView()
    act(() => {
      view.dispatch({ selection: { anchor: view.state.doc.length } })
      typeAtCursor(view, 'g')
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    await rerender(true)
    act(() => {
      typeAtCursor(view, 'r')
      typeAtCursor(view, 'e')
    })
    await act(async () => {
      pending.resolve({ text: 'reetUser()', model: 'test', engine: 'codex-app-server' })
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(complete).toHaveBeenCalledOnce()
    expect(cancel).not.toHaveBeenCalled()
    expect(container.querySelector('.cm-ghost-text')?.textContent).toBe('etUser()')
    expect(currentCompletions(view.state).filter(c => c.label === 'greeting')).toMatchObject([{ type: 'variable' }])
    expect(selectedCompletion(view.state)).toBeNull()
    act(() => { dispatchKey(view, 'Tab') })
    expect(view.state.sliceDoc()).toBe('const greeting = greetUser()')
    expect(completionStatus(view.state)).toBeNull()
  })

  it.each(['Tab', 'Enter'])('uses %s for the selected popup item ahead of a visible ghost', async key => {
    await renderPanel()
    const view = findEditorView()
    act(() => {
      view.dispatch({ selection: { anchor: view.state.doc.length } })
      typeAtCursor(view, 'gree')
    })
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
    expect(view.state.field(ghostTextField)).not.toBeNull()
    act(() => { dispatchKey(view, 'ArrowDown') })
    expect(selectedCompletion(view.state)?.label).toBe('greeting')
    act(() => { dispatchKey(view, key) })
    expect(view.state.sliceDoc()).toBe('const greeting = greeting')
    expect(view.state.field(ghostTextField)).toBeNull()
  })

  it('closes the list before dismissing ghost text, then falls back to indentation', async () => {
    await renderPanel()
    const view = findEditorView()
    act(() => { typeAtCursor(view, 'gree') })
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
    expect(completionStatus(view.state)).toBe('active')
    act(() => { dispatchKey(view, 'Escape') })
    expect(completionStatus(view.state)).toBeNull()
    expect(view.state.field(ghostTextField)).not.toBeNull()
    act(() => { dispatchKey(view, 'Escape') })
    expect(view.state.field(ghostTextField)).toBeNull()
    act(() => { dispatchKey(view, 'Tab') })
    expect(view.state.sliceDoc()).toMatch(/^\s+gree/)
  })

  it('shows the type-ahead model of each engine and toggles via onToggleEditorAutocomplete', async () => {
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
    expect(agyToggle.textContent?.trim()).toBe('Helium')
    expect(agyToggle.getAttribute('aria-pressed')).toBe('true')
    expect(agyToggle.title).toContain('Antigravity · Helium')

    await rerender(true, 'claude-agent-sdk')
    expect(findToggleButton().textContent?.trim()).toBe('Haiku')
    expect(findToggleButton().title).toContain('Claude · Haiku')

    await rerender(false, 'antigravity-acp')
    const offToggle = findToggleButton()
    expect(offToggle.textContent?.trim()).toBe('Type-ahead off')
    expect(offToggle.getAttribute('aria-pressed')).toBe('false')
    await act(async () => offToggle.click())
    expect(onToggle).toHaveBeenLastCalledWith(true)
  })

  it('warms on enable, engine switch and editor focus without requesting a completion', async () => {
    const { rerender } = await renderPanel({ enabled: false })
    const view = findEditorView()
    expect(warm).not.toHaveBeenCalled()
    await rerender(true)
    expect(warm).toHaveBeenCalledWith({ cwd: file.root, engine: 'codex-app-server' })
    await rerender(true, 'antigravity-acp')
    expect(warm).toHaveBeenLastCalledWith({ cwd: file.root, engine: 'antigravity-acp' })
    warm.mockClear()
    act(() => { view.contentDOM.dispatchEvent(new FocusEvent('focus')) })
    expect(warm).toHaveBeenCalledWith({ cwd: file.root, engine: 'antigravity-acp' })
    expect(complete).not.toHaveBeenCalled()
  })

  it('drops visible and cached suggestions when changing engines', async () => {
    const { rerender } = await renderPanel()
    const view = findEditorView()
    const end = view.state.doc.length
    await act(async () => {
      view.dispatch({ changes: { from: end, insert: 'x' }, selection: { anchor: end + 1 } })
      await vi.advanceTimersByTimeAsync(300)
    })
    expect(view.state.field(ghostTextField)?.text).toBe('"hello"')
    await rerender(true, 'antigravity-acp')
    expect(view.state.field(ghostTextField)).toBeNull()
    await act(async () => {
      view.dispatch({ selection: { anchor: 0 } })
      view.dispatch({ selection: { anchor: end + 1 } })
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(view.state.field(ghostTextField)).toBeNull()
    expect(complete).toHaveBeenCalledOnce()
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

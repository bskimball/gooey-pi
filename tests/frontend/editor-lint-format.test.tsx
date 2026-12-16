// @vitest-environment jsdom

import { undo } from '@codemirror/commands'
import { diagnosticCount, forEachDiagnostic, type Diagnostic } from '@codemirror/lint'
import { EditorView } from '@codemirror/view'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createActor } from 'xstate'
import { EditorPanel } from '../../apps/desktop/src/components/inspector/EditorPanel'
import { EDITOR_DIAGNOSTICS_DEBOUNCE_MS, editorPanelMachine, type EditorTarget } from '../../apps/desktop/src/components/inspector/editorPanelMachine'
import { TaskWorkflowContext } from '../../apps/desktop/src/lib/task-context'
import type { ApexApi, EditorBridgeState, EditorDiagnosticsResult, EditorFormatResult } from '../../apps/desktop/src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const file: EditorTarget = { root: '/repo', path: 'src/app.ts', fullPath: '/repo/src/app.ts', harness: 'pi' }
const disk = { path: file.path, text: 'const x=1\nconst y=2\n', revision: 'r1', truncated: false }

function createDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('EditorPanel lint diagnostics and formatting', () => {
  const readTextFile = vi.fn<ApexApi['projects']['readTextFile']>()
  const writeTextFile = vi.fn<ApexApi['projects']['writeTextFile']>()
  const formatMock = vi.fn<NonNullable<ApexApi['editorTools']>['format']>()
  const diagnosticsMock = vi.fn<NonNullable<ApexApi['editorTools']>['diagnostics']>()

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
    formatMock.mockReset().mockResolvedValue({ text: disk.text, changed: false, formatter: null })
    diagnosticsMock.mockReset().mockResolvedValue({ source: 'none', diagnostics: [] })
    vi.stubGlobal('apex', {
      projects: { readTextFile, writeTextFile },
      editorTools: { format: formatMock, diagnostics: diagnosticsMock },
    })
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  function button(name: string) {
    const match = [...container.querySelectorAll('button')].find((item) => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === name)
    if (!match) throw new Error(`Missing button "${name}"`)
    return match
  }

  async function click(name: string) {
    await act(async () => {
      button(name).click()
    })
  }

  function editor() {
    const content = container.querySelector<HTMLElement>('[role="textbox"]')
    const view = content && EditorView.findFromDOM(content)
    if (!view) throw new Error('Expected a mounted CodeMirror editor')
    return view
  }

  function edit(text: string) {
    const view = editor()
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }))
  }

  async function renderEditor(options: { editorFormatOnSave?: boolean; editorBridge?: EditorBridgeState } = {}) {
    const actor = createActor(editorPanelMachine).start()
    onTestFinished(() => {
      actor.stop()
    })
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
    const renderTree = (nextOptions: { editorFormatOnSave?: boolean; editorBridge?: EditorBridgeState }) => (
      <TaskWorkflowContext.Provider value={workflow}>
        <EditorPanel
          actor={actor}
          cwd={file.root}
          harness={file.harness}
          editorBridge={nextOptions.editorBridge}
          editorFormatOnSave={nextOptions.editorFormatOnSave}
          onOpenInEditor={(target) => actor.send({ type: 'OPEN_FILE', file: target })}
          onOpenInVsCode={vi.fn()}
          onBrowse={vi.fn()}
        />
      </TaskWorkflowContext.Provider>
    )

    await act(async () => {
      root.render(renderTree(options))
      actor.send({ type: 'OPEN_FILE', file })
    })
    await act(async () => vi.dynamicImportSettled())
    return {
      actor,
      attach: workflow.attach,
      rerender: async (nextOptions: { editorFormatOnSave?: boolean; editorBridge?: EditorBridgeState }) => {
        await act(async () => {
          root.render(renderTree(nextOptions))
        })
      },
    }
  }

  it('formats on save by default, updates the editor buffer, and writes the formatted text', async () => {
    formatMock.mockResolvedValueOnce({
      text: 'const x = 1;\nconst y = 3;\n',
      changed: true,
      formatter: 'oxfmt',
    })
    await renderEditor()

    edit('const x=1\nconst y=3\n')
    expect(container.querySelector('[aria-label="Unsaved"]')).toBeTruthy()

    await click('Save')

    expect(formatMock).toHaveBeenCalledWith(file.root, file.path, 'const x=1\nconst y=3\n', file.harness)
    expect(writeTextFile).toHaveBeenCalledWith(file.root, file.path, 'const x = 1;\nconst y = 3;\n', 'r1', file.harness)
    expect(editor().state.sliceDoc()).toBe('const x = 1;\nconst y = 3;\n')
    expect(container.querySelector('[aria-label="Unsaved"]')).toBeNull()
    expect(button('Save').disabled).toBe(true)
  })

  it.each(['Save', 'Format'])('undoes just the format from %s, preserving the cursor in an unchanged suffix', async (action) => {
    const draft = 'const a=1\r\nconst b = 2;\r\n'
    const formatted = 'const a = 1;\r\nconst b = 2;\r\n'
    formatMock.mockResolvedValueOnce({ text: formatted, changed: true, formatter: 'oxfmt' })
    readTextFile.mockResolvedValueOnce({ ...disk, text: 'initial\r\n' })
    await renderEditor()
    edit(draft)
    const view = editor()
    act(() => view.dispatch({ selection: { anchor: view.state.doc.line(2).from + 6 } }))
    await click(action)
    expect(view.state.sliceDoc()).toBe(formatted)
    expect(view.state.selection.main.head).toBe(view.state.doc.line(2).from + 6)
    act(() => {
      expect(undo(view)).toBe(true)
    })
    expect(view.state.sliceDoc()).toBe(draft)
    expect(button('Save').disabled).toBe(false)
  })

  it('restores the original line endings when undoing a format', async () => {
    const crlf = disk.text.replaceAll('\n', '\r\n')
    readTextFile.mockResolvedValueOnce({ ...disk, text: crlf })
    formatMock.mockResolvedValueOnce({ text: disk.text, changed: true, formatter: 'oxfmt' })
    await renderEditor()
    await click('Format')
    expect(editor().state.sliceDoc()).toBe(disk.text)
    act(() => {
      expect(undo(editor())).toBe(true)
    })
    expect(editor().state.sliceDoc()).toBe(crlf)
    expect(button('Save').disabled).toBe(true)
  })

  it('skips editorTools.format and writes raw draftText when editorFormatOnSave is false', async () => {
    formatMock.mockResolvedValue({
      text: 'formatted\n',
      changed: true,
      formatter: 'oxfmt',
    })
    await renderEditor({ editorFormatOnSave: false })

    edit('const raw=42\n')
    await click('Save')

    expect(formatMock).not.toHaveBeenCalled()
    expect(writeTextFile).toHaveBeenCalledWith(file.root, file.path, 'const raw=42\n', 'r1', file.harness)
    expect(editor().state.sliceDoc()).toBe('const raw=42\n')
  })

  it('still saves original text cleanly when editorTools.format rejects or returns formatter null', async () => {
    await renderEditor()

    formatMock.mockRejectedValueOnce(new Error('Formatter crashed'))
    edit('const a=1\n')
    await click('Save')

    expect(formatMock).toHaveBeenCalledTimes(1)
    expect(writeTextFile).toHaveBeenCalledWith(file.root, file.path, 'const a=1\n', 'r1', file.harness)
    expect(editor().state.sliceDoc()).toBe('const a=1\n')
    expect(container.querySelector('[role="alert"]')).toBeNull()

    formatMock.mockResolvedValueOnce({ text: 'const a=2\n', changed: false, formatter: null })
    edit('const a=2\n')
    await click('Save')

    expect(formatMock).toHaveBeenCalledTimes(2)
    expect(writeTextFile).toHaveBeenLastCalledWith(file.root, file.path, 'const a=2\n', 'r2', file.harness)
    expect(editor().state.sliceDoc()).toBe('const a=2\n')
  })

  it('keeps the buffer open and reports progress while formatting a clean file', async () => {
    const pending = createDeferred<EditorFormatResult>()
    formatMock.mockReturnValueOnce(pending.promise)
    await renderEditor()
    await click('Format')
    expect(container.querySelector('[role="status"]')?.textContent).toBe('Formatting…')
    expect(button('Format').disabled).toBe(true)
    await click(`Switch file: ${file.path}`)
    expect(button(`Close ${file.path}`).disabled).toBe(true)
    await act(async () => pending.resolve({ text: disk.text, changed: false, formatter: null }))
    expect(button(`Close ${file.path}`).disabled).toBe(false)
  })

  it('formats the draft buffer on manual Format click and Shift+Alt+F without saving to disk', async () => {
    const formattedResult: EditorFormatResult = {
      text: 'const x = 1;\nconst y = 2;\n',
      changed: true,
      formatter: 'prettier',
    }
    formatMock.mockResolvedValueOnce(formattedResult)
    await renderEditor()

    const formatButton = button('Format')
    expect(formatButton.disabled).toBe(false)
    expect(formatButton.title).toBe('Format file (Shift+Alt+F)')

    await click('Format')

    expect(formatMock).toHaveBeenCalledWith(file.root, file.path, disk.text, file.harness)
    expect(writeTextFile).not.toHaveBeenCalled()
    expect(editor().state.sliceDoc()).toBe('const x = 1;\nconst y = 2;\n')
    expect(container.querySelector('[aria-label="Unsaved"]')).toBeTruthy()
    expect(button('Save').disabled).toBe(false)

    // Verify Shift+Alt+F keyboard shortcut triggers format as well.
    formatMock.mockResolvedValueOnce({
      text: 'const x = 1;\nconst y = 2;\n// shortcut\n',
      changed: true,
      formatter: 'prettier',
    })
    await act(async () => {
      editor().contentDOM.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'F',
          code: 'KeyF',
          keyCode: 70,
          shiftKey: true,
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      )
      await Promise.resolve()
    })
    expect(formatMock).toHaveBeenCalledTimes(2)
    expect(writeTextFile).not.toHaveBeenCalled()
    expect(editor().state.sliceDoc()).toBe('const x = 1;\nconst y = 2;\n// shortcut\n')
  })

  it('populates CodeMirror lint diagnostics and renders error/warning counts with source tooltip', async () => {
    const initialDiagnostics: EditorDiagnosticsResult = {
      source: 'oxlint',
      diagnostics: [
        { line: 1, column: 7, endLine: 1, endColumn: 8, severity: 'error', message: 'Unused variable x', source: 'oxlint' },
        { line: 2, column: 1, endLine: 2, endColumn: 8, severity: 'warning', message: 'Prefer let', source: 'oxlint' },
        { line: 99, column: 99, endLine: 100, endColumn: 100, severity: 'warning', message: 'Out of bounds clamped' },
      ],
    }
    diagnosticsMock.mockResolvedValueOnce(initialDiagnostics)

    const { rerender } = await renderEditor()

    // Diagnostics are debounced (~300ms).
    expect(diagnosticsMock).not.toHaveBeenCalled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(EDITOR_DIAGNOSTICS_DEBOUNCE_MS)
    })

    expect(diagnosticsMock).toHaveBeenCalledTimes(1)
    expect(diagnosticsMock).toHaveBeenCalledWith(file.root, file.path, file.harness)

    const view = editor()
    expect(diagnosticCount(view.state)).toBe(3)
    const collected: Array<{ from: number; to: number; severity: Diagnostic['severity']; message: string }> = []
    forEachDiagnostic(view.state, (d, from, to) => {
      collected.push({ from, to, severity: d.severity, message: d.message })
    })
    expect(collected).toHaveLength(3)
    expect(collected[0]).toEqual({ from: 6, to: 7, severity: 'error', message: 'Unused variable x' })
    expect(collected[1]).toEqual({ from: 10, to: 17, severity: 'warning', message: 'Prefer let' })
    expect(collected[2]!.from).toBeLessThanOrEqual(collected[2]!.to)
    expect(container.querySelector('.cm-lintRange-error')).not.toBeNull()
    expect(container.querySelector('.cm-lintRange-warning')).not.toBeNull()

    const badge = container.querySelector<HTMLElement>('[data-diagnostics-source="oxlint"]')
    expect(badge).not.toBeNull()
    expect(badge?.title).toBe('Diagnostics via oxlint')
    expect(badge?.getAttribute('aria-label')).toBe('1 error, 2 warnings')
    expect(badge?.textContent).toContain('1')
    expect(badge?.textContent).toContain('2')

    // Re-fetches diagnostics when VS Code bridge updatedAt changes and clears stale markers.
    diagnosticsMock.mockResolvedValueOnce({
      source: 'vscode',
      diagnostics: [{ line: 1, column: 1, endLine: 1, endColumn: 6, severity: 'error', message: 'Type mismatch', source: 'ts' }],
    })
    await rerender({
      editorBridge: {
        connected: true,
        matchingWindow: {
          windowId: 'w1',
          appName: 'VS Code',
          workspaceFolders: [{ name: 'repo', path: file.root }],
          activeFile: null,
          openFiles: [],
          tabCount: 1,
          updatedAt: '2026-12-15T21:00:00Z',
        },
        windows: [],
      },
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(EDITOR_DIAGNOSTICS_DEBOUNCE_MS)
    })

    expect(diagnosticsMock).toHaveBeenCalledTimes(2)
    expect(diagnosticCount(editor().state)).toBe(1)
    const vsCodeBadge = container.querySelector<HTMLElement>('[data-diagnostics-source="vscode"]')
    expect(vsCodeBadge?.title).toBe('Diagnostics via VS Code')
    expect(vsCodeBadge?.getAttribute('aria-label')).toBe('1 error')

    // Re-fetches diagnostics after a successful save and clears markers when resolved.
    diagnosticsMock.mockResolvedValueOnce({ source: 'oxlint', diagnostics: [] })
    edit('export const x = 1\n')
    await click('Save')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(EDITOR_DIAGNOSTICS_DEBOUNCE_MS)
    })
    expect(diagnosticsMock).toHaveBeenCalledTimes(3)
    expect(diagnosticCount(editor().state)).toBe(0)
    expect(container.querySelector('[data-diagnostics-source]')).toBeNull()
  })

  it('lets CodeMirror map existing diagnostics through typing instead of resetting their offsets', async () => {
    diagnosticsMock.mockResolvedValueOnce({
      source: 'oxlint',
      diagnostics: [{ line: 1, column: 7, endLine: 1, endColumn: 8, severity: 'warning', message: 'Unused x' }],
    })
    await renderEditor()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(EDITOR_DIAGNOSTICS_DEBOUNCE_MS)
    })
    const view = editor()
    act(() => view.dispatch({ changes: { from: 0, insert: 'export ' } }))
    const offsets: number[] = []
    forEachDiagnostic(view.state, (_, from) => offsets.push(from))
    expect(offsets).toEqual([13])
  })

  it('jumps to a problem repeatedly and attaches its message with current draft context', async () => {
    diagnosticsMock.mockResolvedValueOnce({
      source: 'vscode',
      diagnostics: [{ line: 2, column: 7, endLine: 2, endColumn: 8, severity: 'info', message: 'Check y', source: 'ts' }],
    })
    const { attach } = await renderEditor()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(EDITOR_DIAGNOSTICS_DEBOUNCE_MS)
    })
    const view = editor()
    for (let attempt = 0; attempt < 2; attempt++) {
      act(() => view.dispatch({ selection: { anchor: 0 } }))
      await click('1 info')
      expect(container.querySelector('[role="dialog"][aria-label="Problems"]')).toBeTruthy()
      await click('info: Check y L2:7')
      expect(view.state.selection.main.head).toBe(view.state.doc.line(2).from + 6)
      expect(container.querySelector('[aria-label="Editor status"]')?.textContent).toContain('2:7')
      expect(container.querySelector('[aria-label="Problems"]')).toBeNull()
    }
    edit('first\nconst y=3\nthird\nfourth\nfifth')
    await click('1 info')
    await click('Ask Apex')
    expect(attach).toHaveBeenCalledWith({
      sessionFile: '/sessions/chat.jsonl',
      source: 'Editor',
      path: file.path,
      range: 'L1-L4',
      text: 'ts info L2:7 · Check y\n\nfirst\nconst y=3\nthird\nfourth',
    })
    expect(container.querySelector('[aria-label="Problems"]')).toBeNull()
    expect(writeTextFile).not.toHaveBeenCalled()
  })

  it('ignores stale diagnostics responses when switching to another file', async () => {
    const firstDiagnostics = createDeferred<EditorDiagnosticsResult>()
    diagnosticsMock.mockReturnValueOnce(firstDiagnostics.promise).mockResolvedValueOnce({ source: 'oxlint', diagnostics: [] })

    const { actor } = await renderEditor()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(EDITOR_DIAGNOSTICS_DEBOUNCE_MS)
    })
    expect(diagnosticsMock).toHaveBeenCalledTimes(1)

    const other: EditorTarget = { root: '/repo', path: 'src/other.ts', fullPath: '/repo/src/other.ts', harness: 'pi' }
    readTextFile.mockResolvedValueOnce({ path: other.path, text: 'export const ok = true\n', revision: 'r1', truncated: false })
    await act(async () => {
      actor.send({ type: 'OPEN_FILE', file: other })
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(EDITOR_DIAGNOSTICS_DEBOUNCE_MS)
    })

    // Resolve stale diagnostics from the first file after switching away.
    await act(async () => {
      firstDiagnostics.resolve({
        source: 'oxlint',
        diagnostics: [{ line: 1, column: 1, endLine: 1, endColumn: 5, severity: 'error', message: 'Stale error' }],
      })
      await Promise.resolve()
    })

    expect(diagnosticCount(editor().state)).toBe(0)
    expect(container.querySelector('[data-diagnostics-source]')).toBeNull()
  })
})

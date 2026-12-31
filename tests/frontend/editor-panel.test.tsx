// @vitest-environment jsdom

import { currentCompletions, startCompletion } from '@codemirror/autocomplete'
import { undo } from '@codemirror/commands'
import { EditorView } from '@codemirror/view'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createActor } from 'xstate'
import { EditorPanel, type EditorSelectionContext } from '../../apps/desktop/src/components/inspector/EditorPanel'
import { editorPanelMachine, type EditorTarget } from '../../apps/desktop/src/components/inspector/editorPanelMachine'
import { InspectorWindowContext } from '../../apps/desktop/src/components/InspectorWindow'
import { FilesPanel } from '../../apps/desktop/src/components/inspector/FilesPanel'
import { TaskWorkflowContext } from '../../apps/desktop/src/lib/task-context'
import type { ApexApi, EditorBridgeState, ProjectRecord } from '../../apps/desktop/src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const file: EditorTarget = { root: '/repo', path: 'src/one.txt', fullPath: '/repo/src/one.txt', harness: 'pi' }
const disk = { path: file.path, text: 'first\nsecond\nthird', revision: 'r1', truncated: false }
const sessionFile = '/sessions/chat.jsonl'
const readTextFile = vi.fn<ApexApi['projects']['readTextFile']>()
const writeTextFile = vi.fn<ApexApi['projects']['writeTextFile']>()
const listFiles = vi.fn<ApexApi['projects']['listFiles']>()
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  readTextFile.mockReset().mockResolvedValue(disk)
  writeTextFile.mockReset().mockResolvedValue({ path: file.path, revision: 'r2' })
  listFiles.mockReset().mockResolvedValue({ entries: [{ path: file.path, type: 'file' }], skipped: 0 })
  vi.stubGlobal('apex', { projects: { readTextFile, writeTextFile, listFiles } })
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

function button(name: string) {
  const match = [...container.querySelectorAll('button')].find((item) => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === name)
  if (!match) throw new Error(`Missing button "${name}"`)
  return match
}

async function click(name: string) {
  await act(async () => button(name).click())
}

async function menuAction(label: string) {
  await click('More actions')
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((entry) => entry.textContent?.includes(label))
  if (!item) throw new Error(`Missing menu item "${label}"`)
  await act(async () => item.click())
}

async function modalAction(label: string) {
  const dialog = document.querySelector('dialog')
  expect(dialog?.textContent).toContain('Unsaved changes')
  const action = [...dialog!.querySelectorAll('button')].find((item) => item.textContent?.trim() === label)
  expect(action?.disabled).toBe(false)
  await act(async () => action!.click())
}

async function filterFiles(query: string) {
  const field = container.querySelector<HTMLInputElement>('input[placeholder="Filter files…"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, query)
    field.dispatchEvent(new Event('input', { bubbles: true }))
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

describe('EditorPanel with editorPanelMachine', () => {
  beforeAll(() => {
    // CodeMirror measures text on animation frames. jsdom only supplies geometry for elements.
    if (typeof Range.prototype.getClientRects === 'function') return
    Range.prototype.getClientRects = () => document.body.getClientRects()
    return () => {
      Reflect.deleteProperty(Range.prototype, 'getClientRects')
    }
  })

  async function renderEditor(editorBridge?: EditorBridgeState, onSelectionChange?: (selection: EditorSelectionContext | null) => void, popup: Window | null = null) {
    const actor = createActor(editorPanelMachine).start()
    onTestFinished(() => {
      actor.stop()
    })
    const onOpenInEditor = vi.fn((target: EditorTarget) => actor.send({ type: 'OPEN_FILE', file: target }))
    const onBrowse = vi.fn()
    const onOpenInVsCode = vi.fn()
    const workflow = {
      sessionFile,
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
    await act(async () => {
      root.render(
        <InspectorWindowContext.Provider value={{ popup, toggle: undefined }}>
          <TaskWorkflowContext.Provider value={workflow}>
            <EditorPanel
              actor={actor}
              cwd={file.root}
              harness={file.harness}
              editorBridge={editorBridge}
              onOpenInEditor={onOpenInEditor}
              onOpenInVsCode={onOpenInVsCode}
              onSelectionChange={onSelectionChange}
              onBrowse={onBrowse}
            />
          </TaskWorkflowContext.Provider>
        </InspectorWindowContext.Provider>,
      )
      if (!editorBridge) actor.send({ type: 'OPEN_FILE', file })
    })
    if (!editorBridge) await act(async () => vi.dynamicImportSettled())
    return { actor, onBrowse, onOpenInEditor, onOpenInVsCode, attach: workflow.attach }
  }

  it('reads the workspace file and displays its relative path and disk contents', async () => {
    await renderEditor()
    expect(readTextFile).toHaveBeenCalledWith(file.root, file.path, file.harness, { maxBytes: 2 * 1024 * 1024 })
    expect(container.querySelector(`[title="${file.fullPath}"]`)?.textContent).toBe(file.path)
    expect(editor().state.sliceDoc()).toBe(disk.text)
    expect(button('Save').disabled).toBe(true)
  })

  it.each([
    ['ts', '// interfaceLabel\n', 'inter', ['interface', 'interfaceLabel']],
    ['js', '// returnValue\n', 'ret', ['return', 'returnValue']],
    ['tsx', 'const maximum = Math', '.', ['max', 'min']],
    ['css', '/* colorToken */\na { ', 'col', ['color', 'colorToken']],
    ['html', '<!-- divider -->\n', '<di', ['div', 'divider']],
    ['md', 'descriptive text\n', 'des', ['descriptive']],
    ['json', '{"description":"', 'des', ['description']],
    ['py', '# importName\n', 'imp', ['import', 'importName']],
  ] as const)('combines available language and document completions for .%s files', async (ext, text, typed, expected) => {
    const { onOpenInEditor } = await renderEditor()
    const path = 'example.' + ext
    readTextFile.mockResolvedValueOnce({ ...disk, path, text })
    await act(async () => onOpenInEditor({ ...file, path, fullPath: file.root + '/' + path }))
    await act(async () => vi.dynamicImportSettled())
    const view = editor()
    act(() => {
      view.dispatch({ selection: { anchor: view.state.doc.length } })
      view.dispatch({ ...view.state.replaceSelection(typed), userEvent: 'input.type' })
    })
    await vi.waitFor(() => expect(currentCompletions(view.state).map(item => item.label)).toEqual(expect.arrayContaining([...expected])))
    const list = document.body.querySelector('.cm-tooltip-autocomplete')
    expect(list).not.toBeNull()
    expect(container.contains(list)).toBe(false)
    await act(async () => onOpenInEditor(file))
    expect(document.body.querySelector('.cm-tooltip-autocomplete')).toBeNull()
  })

  it('opens the word list with Ctrl+Space in the detached Inspector document', async () => {
    const frame = document.createElement('iframe')
    document.body.append(frame)
    onTestFinished(() => frame.remove())
    const popup = frame.contentWindow!
    popup.document.body.append(container)
    await renderEditor(undefined, undefined, popup)
    const view = editor()
    act(() => {
      view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', ctrlKey: true, bubbles: true, cancelable: true }))
    })
    await vi.waitFor(() => expect(popup.document.body.querySelector('.cm-tooltip-autocomplete')?.textContent).toContain('second'))
    expect(document.body.querySelector('.cm-tooltip-autocomplete')).toBeNull()
  })

  it('uses the detached Inspector document to dismiss the file switcher', async () => {
    const frame = document.createElement('iframe')
    document.body.append(frame)
    onTestFinished(() => frame.remove())
    const popup = frame.contentWindow!
    popup.document.body.append(container)
    const { onBrowse } = await renderEditor(undefined, undefined, popup)
    const trigger = `Switch file: ${file.path}`
    await click(trigger)
    expect(button(trigger).getAttribute('aria-expanded')).toBe('true')
    await act(async () => {
      popup.document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    })
    expect(button(trigger).getAttribute('aria-expanded')).toBe('false')
    await click(trigger)
    await act(async () => popup.document.body.click())
    expect(button(trigger).getAttribute('aria-expanded')).toBe('false')
    await click(trigger)
    await click('Browse project files…')
    expect(onBrowse).toHaveBeenCalledOnce()
  })

  it('offers discard, browse and clean close through the overflow menu', async () => {
    const { onBrowse } = await renderEditor()
    edit('unsaved')
    await menuAction('Discard changes')
    expect(editor().state.sliceDoc()).toBe(disk.text)
    await menuAction('Browse Files')
    expect(onBrowse).toHaveBeenCalledOnce()
    await menuAction('Close file')
    expect(container.textContent).toContain('No file open')
    await click('Browse Files')
    expect(onBrowse).toHaveBeenCalledTimes(2)
  })

  it('marks a draft unsaved and uses the returned revision for the next save', async () => {
    await renderEditor()
    edit('draft')
    expect(container.querySelector('[aria-label="Unsaved"]')).toBeTruthy()
    expect(button('Save').disabled).toBe(false)
    await click('Save')
    expect(writeTextFile).toHaveBeenCalledWith(file.root, file.path, 'draft', 'r1', file.harness)
    expect(container.querySelector('[aria-label="Unsaved"]')).toBeNull()
    expect(container.textContent).toContain('Saved')
    expect(button('Save').disabled).toBe(true)
    edit('another draft')
    await click('Save')
    expect(writeTextFile).toHaveBeenLastCalledWith(file.root, file.path, 'another draft', 'r2', file.harness)
  })

  it('keeps a conflicting draft until Reload replaces it with the new disk revision', async () => {
    writeTextFile.mockRejectedValueOnce(new Error('Stale revision'))
    await renderEditor()
    edit('local')
    await click('Save')
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('File changed on disk')
    expect(editor().state.sliceDoc()).toBe('local')
    expect(button('Save').disabled).toBe(true)
    readTextFile.mockResolvedValueOnce({ ...disk, text: 'external', revision: 'r3' })
    await click('Reload')
    expect(readTextFile).toHaveBeenCalledTimes(2)
    expect(editor().state.sliceDoc()).toBe('external')
    expect(container.querySelector('[role="alert"], [aria-label="Unsaved"]')).toBeNull()
    edit('merged')
    await click('Save')
    expect(writeTextFile).toHaveBeenLastCalledWith(file.root, file.path, 'merged', 'r3', file.harness)
  })

  it('discards edits without writing to disk', async () => {
    await renderEditor()
    edit('temporary')
    await click('Discard')
    expect(editor().state.sliceDoc()).toBe(disk.text)
    expect(button('Save').disabled).toBe(true)
    expect(writeTextFile).not.toHaveBeenCalled()
  })

  it('makes a truncated file read-only and rejects edits and saves in the machine', async () => {
    readTextFile.mockResolvedValueOnce({ ...disk, truncated: true })
    const { actor } = await renderEditor()
    expect(container.textContent).toContain('Read-only (truncated)')
    expect(editor().state.readOnly).toBe(true)
    expect(startCompletion(editor())).toBe(false)
    const { id } = actor.getSnapshot().context.openFiles[0]
    act(() => {
      actor.send({ type: 'EDIT', id, text: 'incomplete' })
      actor.send({ type: 'SAVE', id })
    })
    expect(actor.getSnapshot().context.buffers[id].draftText).toBe(disk.text)
    expect(button('Save').disabled).toBe(true)
    expect(writeTextFile).not.toHaveBeenCalled()
  })

  it('keeps independent unsaved drafts when switching file tabs', async () => {
    const { onOpenInEditor } = await renderEditor()
    edit('first draft')
    const other = { ...file, path: 'two.txt', fullPath: '/repo/two.txt' }
    readTextFile.mockResolvedValueOnce({ ...disk, path: other.path, text: 'other' })
    await act(async () => onOpenInEditor(other))
    expect(editor().state.sliceDoc()).toBe('other')
    expect(container.querySelector('[aria-label="Open files"]')).toBeNull()
    expect(button('Switch file: two.txt').textContent).toContain('2')
    await click('Switch file: two.txt')
    expect(button(other.path).getAttribute('aria-pressed')).toBe('true')
    expect(button(`Close ${file.path}`).disabled).toBe(false)
    await click(`Close ${file.path}`)
    await modalAction('Cancel')
    expect(document.querySelector('dialog')).toBeNull()
    expect(container.querySelector('[aria-label="File switcher"]')).toBeNull()
    edit('second draft')
    await click('Switch file: two.txt')
    await click(file.path)
    expect(editor().state.sliceDoc()).toBe('first draft')
    await click(`Switch file: ${file.path}`)
    await click(other.path)
    expect(editor().state.sliceDoc()).toBe('second draft')
    expect(readTextFile).toHaveBeenCalledTimes(2)
    expect(writeTextFile).not.toHaveBeenCalled()
  })

  it('confirms closing a dirty background tab without losing the active file', async () => {
    const { actor, onOpenInEditor } = await renderEditor()
    edit('draft')
    await act(async () => onOpenInEditor({ ...file, path: 'two.txt', fullPath: '/repo/two.txt' }))
    await click('Switch file: two.txt')
    await click('Close src/one.txt')
    await modalAction('Discard changes')
    expect(writeTextFile).not.toHaveBeenCalled()
    expect(actor.getSnapshot().context.openFiles.map((tab) => tab.path)).toEqual(['two.txt'])
    expect(editor().state.sliceDoc()).toBe(disk.text)
  })

  it('keeps a failed save open and closes only once the draft is saved', async () => {
    await renderEditor()
    edit('draft')
    writeTextFile.mockRejectedValueOnce(new Error('Write failed'))
    await click('Switch file: src/one.txt')
    await click('Close src/one.txt')
    await modalAction('Save & close')
    expect(document.querySelector('dialog')?.textContent).toContain('Write failed')
    expect(editor().state.sliceDoc()).toBe('draft')
    await modalAction('Save & close')
    expect(writeTextFile).toHaveBeenLastCalledWith(file.root, file.path, 'draft', disk.revision, file.harness)
    expect(document.querySelector('dialog')).toBeNull()
    expect(container.textContent).toContain('No file open')
  })

  it('restores per-file history and scroll and reconfigures a renamed tab in the same view', async () => {
    const { actor, onOpenInEditor } = await renderEditor()
    const view = editor()
    edit('original draft')
    view.scrollDOM.scrollTop = 52
    await act(async () => onOpenInEditor({ ...file, path: 'two.txt', fullPath: '/repo/two.txt' }))
    edit('other draft')
    await click('Switch file: two.txt')
    await click(file.path)
    expect(editor()).toBe(view)
    expect(view.scrollDOM.scrollTop).toBe(52)
    await act(async () => actor.send({ type: 'PATH_RENAMED', root: file.root, oldPath: file.path, newPath: 'one.ts' }))
    expect(editor()).toBe(view)
    expect(view.contentDOM.getAttribute('aria-label')).toBe('one.ts')
    expect(view.scrollDOM.scrollTop).toBe(52)
    act(() => {
      expect(undo(view)).toBe(true)
    })
    expect(view.state.sliceDoc()).toBe(disk.text)
    expect(button('Save').disabled).toBe(true)
    await click('Switch file: one.ts')
    await click('two.txt')
    expect(view.state.sliceDoc()).toBe('other draft')
    act(() => {
      expect(undo(view)).toBe(true)
    })
    expect(view.state.sliceDoc()).toBe(disk.text)
  })

  it('retains history when the Files panel renames a file while the Editor panel is unmounted', async () => {
    const { actor, onBrowse } = await renderEditor()
    edit('draft')
    await act(async () => root.render(null))
    actor.send({ type: 'PATH_RENAMED', root: file.root, oldPath: file.path, newPath: 'renamed.txt' })
    await act(async () => root.render(<EditorPanel actor={actor} harness={file.harness} onBrowse={onBrowse} />))
    expect(editor().state.sliceDoc()).toBe('draft')
    act(() => {
      expect(undo(editor())).toBe(true)
    })
    expect(editor().state.sliceDoc()).toBe(disk.text)
    expect(button('Save').disabled).toBe(true)
    edit('after rename')
    await click('Save')
    expect(writeTextFile).toHaveBeenCalledWith(file.root, 'renamed.txt', 'after rename', disk.revision, file.harness)
  })

  it('watches open roots, silently refreshes clean files and warns before saving dirty files', async () => {
    const unsubscribe = vi.fn()
    const watchFiles = vi.fn().mockResolvedValue(true)
    const unwatchFiles = vi.fn().mockResolvedValue(true)
    const onFilesChanged = vi.fn<ApexApi['projects']['onFilesChanged']>().mockReturnValue(unsubscribe)
    Object.assign(window.apex.projects, { watchFiles, unwatchFiles, onFilesChanged })
    await renderEditor()
    const view = editor()
    expect(watchFiles).toHaveBeenCalledWith([file.root], file.harness)
    const notify = onFilesChanged.mock.calls[0][0]
    await act(async () => notify({ root: '/unrelated' }))
    expect(readTextFile).toHaveBeenCalledTimes(1)
    readTextFile.mockResolvedValueOnce({ ...disk, revision: 'r2', text: 'updated' })
    await act(async () => notify({ root: file.root }))
    expect(editor()).toBe(view)
    expect(view.state.sliceDoc()).toBe('updated')
    expect(button('Save').disabled).toBe(true)
    edit('draft')
    readTextFile.mockResolvedValueOnce({ ...disk, revision: 'r2', text: 'updated' })
    await act(async () => notify({ root: file.root }))
    expect(container.querySelector('[role="alert"]')).toBeNull()
    readTextFile.mockResolvedValueOnce({ ...disk, revision: 'r3', text: 'another update' })
    await act(async () => notify({ root: file.root }))
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('File changed on disk')
    expect(button('Save').disabled).toBe(true)
    expect(view.state.sliceDoc()).toBe('draft')
    expect(writeTextFile).not.toHaveBeenCalled()
    await act(async () => root.render(null))
    expect(unsubscribe).toHaveBeenCalledOnce()
    expect(unwatchFiles).toHaveBeenCalledOnce()
  })

  it('watches each root once and checks only the affected background buffers', async () => {
    const watchFiles = vi.fn().mockResolvedValue(true)
    const onFilesChanged = vi.fn<ApexApi['projects']['onFilesChanged']>().mockReturnValue(vi.fn())
    Object.assign(window.apex.projects, { watchFiles, onFilesChanged })
    const { onOpenInEditor } = await renderEditor()
    edit('local')
    await act(async () => onOpenInEditor({ ...file, path: 'two.txt', fullPath: '/repo/two.txt' }))
    expect(watchFiles).toHaveBeenCalledOnce()
    await act(async () => onOpenInEditor({ ...file, root: '/workspace', path: 'third.txt', fullPath: '/workspace/third.txt' }))
    expect(watchFiles).toHaveBeenLastCalledWith(['/repo', '/workspace'], file.harness)
    readTextFile.mockClear().mockResolvedValue({ ...disk, revision: 'r2', text: 'remote' })
    const notify = onFilesChanged.mock.calls.at(-1)![0]
    await act(async () => notify({ root: file.root }))
    expect(readTextFile).toHaveBeenCalledTimes(2)
    expect(readTextFile).toHaveBeenCalledWith(file.root, file.path, file.harness, { maxBytes: 2 * 1024 * 1024 })
    expect(readTextFile).toHaveBeenCalledWith(file.root, 'two.txt', file.harness, { maxBytes: 2 * 1024 * 1024 })
    expect(editor().state.sliceDoc()).toBe(disk.text)
    await click('Switch file: third.txt')
    await click('two.txt')
    expect(editor().state.sliceDoc()).toBe('remote')
    await click('Switch file: two.txt')
    await click(file.path)
    expect(editor().state.sliceDoc()).toBe('local')
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('File changed on disk')
  })

  it('opens find and replace and go-to-line, and toggles wrapping without replacing the view', async () => {
    await renderEditor()
    const view = editor()
    expect(view.dom.querySelector('.cm-foldGutter')).toBeTruthy()
    await click('Toggle word wrap')
    expect(view.contentDOM.classList.contains('cm-lineWrapping')).toBe(true)
    await click('Toggle word wrap')
    expect(view.contentDOM.classList.contains('cm-lineWrapping')).toBe(false)
    await menuAction('Find & replace')
    expect(view.dom.querySelector('input[name="search"]')).toBeTruthy()
    expect(view.dom.querySelector('input[name="replace"]')).toBeTruthy()
    await click('Go to line')
    expect(view.dom.querySelector('input[name="line"]')).toBeTruthy()
  })

  it('opens the full path in VS Code at the one-based cursor line and column', async () => {
    const { onOpenInVsCode } = await renderEditor()
    act(() => editor().dispatch({ selection: { anchor: editor().state.doc.line(2).from + 3 } }))
    await click('Open in VS Code')
    expect(onOpenInVsCode).toHaveBeenCalledWith(file.fullPath, 2, 4)
  })

  it('attaches the full draft or only the selected excerpt to the current chat', async () => {
    const { attach } = await renderEditor()
    const excerpt = { source: 'Editor', path: file.path, sessionFile }
    edit('one\ntwo\nthree')
    await menuAction('Attach excerpt to chat')
    expect(attach).toHaveBeenCalledWith({ ...excerpt, range: 'L1-L3', text: 'one\ntwo\nthree' })
    act(() => editor().dispatch({ selection: { anchor: 4, head: 11 } }))
    await click('Live in Composer · L2–L3')
    expect(attach).toHaveBeenLastCalledWith({ ...excerpt, range: 'L2-L3', text: 'two\nthr' })
  })

  it('emits live onSelectionChange automatically and clears on collapse, tab switch, or tab close', async () => {
    const onSelectionChange = vi.fn<(selection: EditorSelectionContext | null) => void>()
    const { onOpenInEditor, attach } = await renderEditor(undefined, onSelectionChange)
    expect(onSelectionChange).not.toHaveBeenCalled()

    // Highlight text without clicking Attach to chat
    act(() => editor().dispatch({ selection: { anchor: 6, head: 15 } }))
    expect(container.textContent).toContain('Live in Composer · L2–L3')
    expect(container.querySelector('[aria-label="Editor status"]')?.textContent).toContain('L2–3')
    expect(attach).not.toHaveBeenCalled()
    expect(onSelectionChange).toHaveBeenLastCalledWith({
      path: file.path,
      fullPath: file.fullPath,
      startLine: 2,
      endLine: 3,
      text: 'second\nth',
      truncated: false,
    })

    // Collapse selection to empty
    act(() => editor().dispatch({ selection: { anchor: 6, head: 6 } }))
    expect(onSelectionChange).toHaveBeenLastCalledWith(null)

    expect(container.textContent).not.toContain('Live in Composer')

    // Re-select and switch to another tab
    act(() => editor().dispatch({ selection: { anchor: 0, head: 5 } }))
    expect(onSelectionChange).toHaveBeenLastCalledWith({
      path: file.path,
      fullPath: file.fullPath,
      startLine: 1,
      endLine: 1,
      text: 'first',
      truncated: false,
    })
    const other = { ...file, path: 'two.txt', fullPath: '/repo/two.txt' }
    readTextFile.mockResolvedValueOnce({ ...disk, path: other.path, text: 'other' })
    await act(async () => onOpenInEditor(other))
    expect(onSelectionChange).toHaveBeenLastCalledWith(null)

    // Select in the new tab and close it
    act(() => editor().dispatch({ selection: { anchor: 0, head: 5 } }))
    expect(onSelectionChange).toHaveBeenLastCalledWith({
      path: other.path,
      fullPath: other.fullPath,
      startLine: 1,
      endLine: 1,
      text: 'other',
      truncated: false,
    })
    await click('Switch file: two.txt')
    await click(`Close ${other.path}`)
    expect(onSelectionChange).toHaveBeenLastCalledWith(null)
  })

  it('truncates live editor selections over 16,000 characters', async () => {
    const onSelectionChange = vi.fn<(selection: EditorSelectionContext | null) => void>()
    const huge = `${'a'.repeat(16_000)}tail`
    readTextFile.mockResolvedValueOnce({ ...disk, text: huge })
    await renderEditor(undefined, onSelectionChange)
    act(() => editor().dispatch({ selection: { anchor: 0, head: huge.length } }))
    expect(onSelectionChange).toHaveBeenLastCalledWith({
      path: file.path,
      fullPath: file.fullPath,
      startLine: 1,
      endLine: 1,
      text: 'a'.repeat(16_000),
      truncated: true,
    })
  })

  it('shows the linked VS Code file and opens it at the active line', async () => {
    const matchingWindow = {
      windowId: 'window',
      appName: 'VS Code',
      workspaceFolders: [{ name: 'repo', path: file.root }],
      activeFile: { path: file.fullPath, relativePath: file.path, languageId: 'plaintext', dirty: false, line: 2, column: 1 },
      openFiles: [
        { path: file.fullPath, relativePath: file.path, active: true, dirty: false, preview: false },
        { path: '/repo/two.txt', relativePath: 'two.txt', active: false, dirty: false, preview: false },
      ],
      tabCount: 1,
      updatedAt: '2026-01-01T00:00:00Z',
    }
    const { onOpenInEditor } = await renderEditor({ connected: true, matchingWindow, windows: [matchingWindow] })
    expect(container.textContent).toContain('No file open')
    expect(container.textContent).toContain('one.txt')
    expect(readTextFile).not.toHaveBeenCalled()
    await click('Open VS Code file')
    await act(async () => vi.dynamicImportSettled())
    expect(onOpenInEditor).toHaveBeenCalledWith({ ...file, line: 2 })
    expect(editor().state.selection.main.head).toBe(editor().state.doc.line(2).from)
    button('VS Code').focus()
    await click('VS Code')
    expect(document.activeElement).toBe(button('Open src/one.txt from VS Code'))
    expect(button('VS Code').getAttribute('aria-expanded')).toBe('true')
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(document.activeElement).toBe(button('VS Code'))
    await click(`Switch file: ${file.path}`)
    expect(document.activeElement).toBe(container.querySelector('[aria-label="File switcher"] input'))
    expect(button('VS Code').getAttribute('aria-expanded')).toBe('false')
    await filterFiles('no-matches')
    expect(container.textContent).toContain('No matching files')
    await click('VS Code')
    expect(document.activeElement).toBe(button('Open src/one.txt from VS Code'))
    await click(`Switch file: ${file.path}`)
    expect(container.textContent).toContain('Live in VS Code')
    expect(container.querySelectorAll('[aria-label="Open src/one.txt from VS Code"]')).toHaveLength(1)
    await filterFiles('sOne')
    expect(container.querySelector('button[aria-label="src/one.txt"]')).toBeTruthy()
    expect(container.querySelector('[aria-label="Open two.txt from VS Code"]')).toBeNull()
    await filterFiles('TwT')
    expect(container.querySelector('button[aria-label="src/one.txt"]')).toBeNull()
    expect(container.querySelector('[aria-label="Open src/one.txt from VS Code"]')).toBeNull()
    await act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(onOpenInEditor).toHaveBeenLastCalledWith({ ...file, path: 'two.txt', fullPath: '/repo/two.txt' })
  })

  it('retargets open tabs on PATH_RENAMED preserving unsaved edits and closes them on PATH_DELETED', async () => {
    const { actor } = await renderEditor()
    edit('unsaved change')

    await act(async () => {
      actor.send({ type: 'PATH_RENAMED', root: file.root, oldPath: 'src', newPath: 'lib' })
    })
    expect(button('Switch file: lib/one.txt')).toBeTruthy()
    expect(editor().state.sliceDoc()).toBe('unsaved change')

    await click('Save')
    expect(writeTextFile).toHaveBeenCalledWith(file.root, 'lib/one.txt', 'unsaved change', disk.revision, file.harness)

    await act(async () => {
      actor.send({ type: 'PATH_DELETED', root: file.root, path: 'lib' })
    })
    expect(container.textContent).toContain('No file open')
  })
})

describe('FilesPanel', () => {
  async function renderFiles() {
    const project: ProjectRecord = {
      id: 'repo',
      name: 'repo',
      path: file.root,
      folders: [file.root],
      primaryFolder: file.root,
      harness: file.harness,
      pinned: false,
      sessionCount: 0,
      createdAt: '',
      lastOpenedAt: '',
    }
    const onOpenInEditor = vi.fn()
    const onOpenInVsCode = vi.fn()
    await act(async () => {
      root.render(<FilesPanel project={project} git={{ isRepo: false, files: [] }} onReveal={vi.fn()} onOpenInEditor={onOpenInEditor} onOpenInVsCode={onOpenInVsCode} />)
    })
    await click('src')
    return { onOpenInEditor, onOpenInVsCode }
  }

  it('opens a file in Editor with its workspace root, paths and harness', async () => {
    const { onOpenInEditor, onOpenInVsCode } = await renderFiles()
    await click('one.txt')
    expect(onOpenInEditor).toHaveBeenCalledWith(file)
    expect(onOpenInVsCode).not.toHaveBeenCalled()
    expect(readTextFile).not.toHaveBeenCalled()
  })

  it('opens the full path only in VS Code from the row action', async () => {
    const { onOpenInEditor, onOpenInVsCode } = await renderFiles()
    await click('Open one.txt in VS Code')
    expect(onOpenInVsCode).toHaveBeenCalledWith(file.fullPath)
    expect(onOpenInEditor).not.toHaveBeenCalled()
  })
})

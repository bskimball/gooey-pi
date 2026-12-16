// @vitest-environment jsdom

import { EditorView } from '@codemirror/view'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createActor } from 'xstate'
import { EditorPanel } from '../../apps/desktop/src/components/inspector/EditorPanel'
import { editorPanelMachine, type EditorTarget } from '../../apps/desktop/src/components/inspector/editorPanelMachine'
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

  async function renderEditor(editorBridge?: EditorBridgeState) {
    const actor = createActor(editorPanelMachine).start()
    onTestFinished(() => {
      actor.stop()
    })
    const onOpenInEditor = vi.fn((target: EditorTarget) => actor.send({ type: 'OPEN_FILE', file: target }))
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
        <TaskWorkflowContext.Provider value={workflow}>
          <EditorPanel actor={actor} cwd={file.root} harness={file.harness} editorBridge={editorBridge} onOpenInEditor={onOpenInEditor} onOpenInVsCode={onOpenInVsCode} onBrowse={vi.fn()} />
        </TaskWorkflowContext.Provider>,
      )
      if (!editorBridge) actor.send({ type: 'OPEN_FILE', file })
    })
    if (!editorBridge) await act(async () => vi.dynamicImportSettled())
    return { actor, onOpenInEditor, onOpenInVsCode, attach: workflow.attach }
  }

  it('reads the workspace file and displays its relative path and disk contents', async () => {
    await renderEditor()
    expect(readTextFile).toHaveBeenCalledWith(file.root, file.path, file.harness)
    expect(container.querySelector(`[title="${file.fullPath}"]`)?.textContent).toBe(file.path)
    expect(editor().state.sliceDoc()).toBe(disk.text)
    expect(button('Save').disabled).toBe(true)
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
    expect(button(`Close ${file.path}`).disabled).toBe(true)
    edit('second draft')
    await click(file.path)
    expect(editor().state.sliceDoc()).toBe('first draft')
    await click(other.path)
    expect(editor().state.sliceDoc()).toBe('second draft')
    expect(readTextFile).toHaveBeenCalledTimes(2)
    expect(writeTextFile).not.toHaveBeenCalled()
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
    await click('Attach to chat')
    expect(attach).toHaveBeenCalledWith({ ...excerpt, range: 'L1-L3', text: 'one\ntwo\nthree' })
    act(() => editor().dispatch({ selection: { anchor: 4, head: 11 } }))
    await click('Attach to chat')
    expect(attach).toHaveBeenLastCalledWith({ ...excerpt, range: 'L2-L3', text: 'two\nthr' })
  })

  it('shows the linked VS Code file and opens it at the active line', async () => {
    const matchingWindow = {
      windowId: 'window',
      appName: 'VS Code',
      workspaceFolders: [{ name: 'repo', path: file.root }],
      activeFile: { path: file.fullPath, relativePath: file.path, languageId: 'plaintext', dirty: false, line: 2, column: 1 },
      openFiles: [],
      tabCount: 1,
      updatedAt: '2026-01-01T00:00:00Z',
    }
    const { onOpenInEditor } = await renderEditor({ connected: true, matchingWindow, windows: [matchingWindow] })
    expect(container.textContent).toContain('VS Code linked')
    expect(container.textContent).toContain('one.txt')
    expect(readTextFile).not.toHaveBeenCalled()
    await click('Open in Editor')
    await act(async () => vi.dynamicImportSettled())
    expect(onOpenInEditor).toHaveBeenCalledWith({ ...file, line: 2 })
    expect(editor().state.selection.main.head).toBe(editor().state.doc.line(2).from)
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

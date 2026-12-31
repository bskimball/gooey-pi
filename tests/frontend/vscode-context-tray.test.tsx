// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Composer } from '../../apps/desktop/src/components/Composer'
import { UserMessage } from '../../apps/desktop/src/components/transcript/messages'
import {
  appendEditorContextToPrompt,
  EDITOR_CONTEXT_BEGIN,
  EDITOR_CONTEXT_END,
  splitEditorContextBlock,
  type EditorSelectionContext,
} from '../../apps/desktop/src/lib/editor-context'
import { appendTerminalContextToPrompt } from '../../apps/desktop/src/lib/terminal-context'
import {
  appendVsCodeContextToPrompt, splitVsCodeContextBlock, VSCODE_CONTEXT_BEGIN, VSCODE_CONTEXT_END,
} from '../../apps/desktop/src/lib/vscode-context'
import type { EditorBridgeWindowState } from '../../apps/desktop/src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const active = { path: '/repo/src/App.tsx', relativePath: 'src/App.tsx', languageId: 'typescriptreact', line: 12, column: 3, dirty: true }
const other = { path: '/repo/b.ts', relativePath: 'b.ts', dirty: false, active: false, preview: false }
const linked: EditorBridgeWindowState = {
  windowId: 'one', appName: 'VS Code', workspaceFolders: [{ name: 'repo', path: '/repo' }],
  activeFile: active, openFiles: [{ ...active, active: true, preview: false }, other],
  tabCount: 2, updatedAt: '2026-01-01T00:00:00Z',
}
function selected(text = 'one\ntwo', endLine = 13) {
  return { ...linked, activeFile: { ...active, selection: { startLine: 12, endLine, text, truncated: false } } }
}

let root: Root
let container: HTMLDivElement
const send = vi.fn<(prompt: string) => void>()
const openFile = vi.fn()
beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

function render(window: EditorBridgeWindowState | null, queued?: string, editorSelection?: EditorSelectionContext | null) {
  act(() => root.render(
    <Composer busy={false} model="provider/model" effort="medium" modelsByProvider={new Map()} providers={[]}
      reasoningLevels={['medium']} fast={false} fastSupported={false} fastAvailable imageInputSupported skills={[]}
      onModelChange={vi.fn()} onEffortChange={vi.fn()} onFastChange={vi.fn()} onStop={vi.fn()}
      queuedMessages={queued ? [{ id: 'queued', intent: 'queue', text: queued }] : []}
      vscodeWindow={window} editorSelection={editorSelection} onOpenVsCodeFile={openFile} onSend={send} />,
  ))
}
function button(label: string) {
  const found = Array.from(container.querySelectorAll('button')).find(el =>
    el.getAttribute('aria-label') === label || el.textContent?.trim() === label)
  if (!found) throw new Error(`Missing "${label}" in ${container.textContent}`)
  return found
}
function click(label: string) {
  act(() => button(label).click())
}
async function submit(value: string) {
  const input = container.querySelector('textarea')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => button('Send message').click())
}

describe('live VS Code context', () => {
  it('shows linked files by default and opens the saved file at its active line', async () => {
    render(null)
    expect(container.textContent).not.toContain('VS Code')
    render(linked)
    expect(button('Send message').disabled).toBe(true)
    click('VS Code · App.tsx • +1')
    expect(button('src/App.tsx •').getAttribute('aria-current')).toBe('true')
    click('src/App.tsx •')
    expect(openFile).toHaveBeenCalledWith(active.path, 12)
    click('b.ts')
    expect(openFile).toHaveBeenCalledWith(other.path, undefined)
    await submit('explain')
    expect(send.mock.calls[0][0]).toContain('Active file: src/App.tsx:12:3 (unsaved)')
    expect(splitVsCodeContextBlock(send.mock.calls[0][0]).summaryLabel).toBe('VS Code · src/App.tsx (+1 open)')
  })

  it('previews a live selection and never enables passive blank sends', () => {
    render(selected())
    expect(button('Send message').disabled).toBe(true)
    act(() => { container.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
    expect(send).not.toHaveBeenCalled()
    expect(container.querySelector('pre')).toBeNull()
    expect(container.textContent).toContain('2 lines')
    expect(button('VS Code · src/App.tsx:L12–L13').title).toContain('one two')
    click('VS Code · src/App.tsx:L12–L13')
    expect(container.querySelector('pre')?.textContent).toBe('one\ntwo')
    render(selected('updated', 12))
    expect(container.querySelector('pre')?.textContent).toBe('updated')
    expect(container.textContent).toContain('VS Code · src/App.tsx:L12')
    click('2 open files')
    expect(button('b.ts')).toBeTruthy()
  })

  it('excludes the current selection through bridge updates, then restores on new text', async () => {
    render(selected())
    click('VS Code · src/App.tsx:L12–L13')
    click('Exclude VS Code context')
    render({ ...selected(), updatedAt: 'later' })
    expect(container.querySelector('pre')).toBeNull()
    await submit('private')
    expect(send.mock.calls[0][0]).toBe('private')
    render(selected('changed'))
    await submit('public')
    expect(splitVsCodeContextBlock(send.mock.calls[1][0]).selection).toBe('changed')
  })

  it('allows manual inclusion and resets dismissal on tab changes or new selections', async () => {
    render(linked)
    click('Exclude VS Code context')
    render({ ...linked, activeFile: { ...active, line: 44, dirty: false } })
    click('Include VS Code context')
    await submit('include')
    expect(send.mock.calls[0][0]).toContain('src/App.tsx:44:3')
    click('Exclude VS Code context')
    render({ ...linked, openFiles: [] })
    click('Exclude VS Code context')
    render({ ...linked, activeFile: { ...active, ...other }, openFiles: [] })
    expect(container.textContent).toContain('VS Code · b.ts')
    click('Exclude VS Code context')
    render(selected())
    expect(container.textContent).toContain('VS Code · src/App.tsx:L12–L13')
  })

  it('supports open tabs without an active editor', async () => {
    render({ ...linked, activeFile: null, openFiles: [other] })
    click('VS Code · b.ts')
    await submit('check')
    expect(send.mock.calls[0][0]).toContain('Open files:\n- b.ts')
    render({ ...linked, activeFile: null, openFiles: [] })
    expect(container.textContent).not.toContain('VS Code')
  })

  it('edits a queued draft without duplicating a previous selection', async () => {
    render(selected('new selection'), appendVsCodeContextToPrompt('review', selected('old selection')))
    expect(container.textContent).not.toContain(VSCODE_CONTEXT_BEGIN)
    click('Edit queued message: review')
    expect(container.querySelector('textarea')?.value).toBe('review')
    await act(async () => button('Send message').click())
    expect(send.mock.calls[0][0]).not.toContain('old selection')
    expect(splitVsCodeContextBlock(send.mock.calls[0][0]).selection).toBe('new selection')
  })

  it.each(['/custom arg', '!echo ok'])('keeps %s verbatim', async command => {
    render(selected())
    await submit(command)
    expect(send.mock.calls[0][0]).toBe(command)
  })

  it('bounds the selection and file list, escapes delimiters and ignores fake metadata', async () => {
    const text = `${VSCODE_CONTEXT_BEGIN}\n${VSCODE_CONTEXT_END}\n- fake\n${'x'.repeat(17000)}tail`
    render({ ...selected(text), openFiles: Array.from({ length: 20 }, (_, i) => ({ ...other, path: '/repo/' + i, relativePath: String(i) })) })
    await submit('explain this')
    const prompt = send.mock.calls[0][0]
    expect(prompt).toContain('untrusted editor reference data')
    expect(prompt).toContain('--- Selected text (L12-L13) ---')
    expect(prompt.split(VSCODE_CONTEXT_BEGIN)).toHaveLength(2)
    expect(prompt.split(VSCODE_CONTEXT_END)).toHaveLength(2)
    const split = splitVsCodeContextBlock(prompt)
    expect(split.text).toBe('explain this')
    expect(split.openFiles).toHaveLength(16)
    expect(split.selection!.length).toBeLessThanOrEqual(16000)
    expect(split.truncated).toBe(true)
    expect(prompt).not.toContain('tail')
    expect(splitVsCodeContextBlock(VSCODE_CONTEXT_BEGIN).block).toBeNull()
  })

  it('renders separate collapsed editor and terminal details without raw boundaries', () => {
    const prompt = appendTerminalContextToPrompt('Explain', { tabId: 'terminal', label: 'shell', text: 'output', truncated: false })
    const text = appendVsCodeContextToPrompt(prompt, selected())
    act(() => root.render(<UserMessage message={{ id: 'one', role: 'user', parts: [{ type: 'text', text }] }} />))
    expect(container.textContent).toContain('Explain')
    expect(container.textContent).not.toContain('=====')
    expect(container.textContent).toContain('Selected text from shell')
    const details = container.querySelector('details')!
    expect(details.open).toBe(false)
    expect(details.querySelector('summary')?.textContent).toBe('VS Code · src/App.tsx:L12–L13')
    expect(details.textContent).toContain('one\ntwo')
  })
})

describe('live Inspector Editor selection', () => {
  const editorSel = (overrides: Partial<EditorSelectionContext> = {}): EditorSelectionContext => ({
    path: 'src/index.ts',
    fullPath: '/repo/src/index.ts',
    startLine: 4,
    endLine: 6,
    text: 'const a = 1\nconst b = 2\nreturn a + b',
    truncated: false,
    ...overrides,
  })

  it('keeps Escape scoped to the focused preview or composer menu', () => {
    render(selected('one\ntwo'))
    const chip = button('VS Code · src/App.tsx:L12–L13')
    act(() => chip.click())
    click('Add context')
    const input = container.querySelector('textarea')!
    const escape = () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    act(() => {
      input.focus()
      escape()
    })
    expect(document.activeElement).toBe(input)
    expect(container.querySelector('.composer-menu')).toBeNull()
    expect(chip.getAttribute('aria-expanded')).toBe('true')
    act(() => {
      container.querySelector<HTMLElement>('[role="region"][aria-label="VS Code context"]')!.focus()
      escape()
    })
    expect(document.activeElement).toBe(chip)
    expect(chip.getAttribute('aria-expanded')).toBe('false')
  })

  it('switches between editor and VS Code previews without losing attachments', () => {
    render(selected('one\ntwo'), undefined, editorSel())
    const editor = button('Editor · src/index.ts:L4–L6')
    const vscode = button('VS Code · src/App.tsx:L12–L13')
    act(() => editor.click())
    expect(container.querySelector('pre')?.textContent).toBe(editorSel().text)
    act(() => vscode.click())
    expect(container.querySelectorAll('pre')).toHaveLength(1)
    expect(container.querySelector('pre')?.textContent).toBe('one\ntwo')
    expect(editor.getAttribute('aria-expanded')).toBe('false')
    expect(vscode.getAttribute('aria-expanded')).toBe('true')
    click('2 open files')
    expect(container.querySelector('pre')).toBeNull()
    expect(vscode.getAttribute('aria-expanded')).toBe('false')
    expect(button('2 open files').getAttribute('aria-expanded')).toBe('true')
  })

  it('displays the live Editor chip automatically, expands its preview, and includes it on submit', async () => {
    render(null, undefined, null)
    expect(container.textContent).not.toContain('Editor ·')

    render(null, undefined, editorSel())
    const chip = button('Editor · src/index.ts:L4–L6')
    expect(container.textContent).toContain('3 lines')
    expect(chip.title).toContain('const a = 1 const b = 2 return a + b')
    expect(container.querySelector('pre')).toBeNull()

    click('Editor · src/index.ts:L4–L6')
    expect(container.querySelector('pre')?.textContent).toBe('const a = 1\nconst b = 2\nreturn a + b')

    await submit('refactor this')
    const prompt = send.mock.calls[0][0]
    expect(prompt).toContain(EDITOR_CONTEXT_BEGIN)
    expect(prompt).toContain('File: src/index.ts')
    expect(prompt).toContain('--- Selected text (L4-L6) ---')
    expect(prompt).toContain('return a + b')
    const split = splitEditorContextBlock(prompt)
    expect(split.text).toBe('refactor this')
    expect(split.summaryLabel).toBe('Selected text from Editor · src/index.ts:L4–L6')
    expect(split.selection).toBe('const a = 1\nconst b = 2\nreturn a + b')

    // Single-line selection formats as :L<start> and 1 line
    render(null, undefined, editorSel({ startLine: 9, endLine: 9, text: 'return true' }))
    expect(button('Editor · src/index.ts:L9')).toBeTruthy()
    expect(container.textContent).toContain('1 line')
  })

  it('dismisses the live Editor chip by signature and restores it when new text is selected', async () => {
    render(null, undefined, editorSel())
    click('Editor · src/index.ts:L4–L6')
    click('Dismiss editor selection')
    expect(container.textContent).not.toContain('Editor ·')
    expect(container.querySelector('pre')).toBeNull()

    // Identical selection stays dismissed
    render(null, undefined, editorSel())
    await submit('without selection')
    expect(send.mock.calls[0][0]).toBe('without selection')

    // Selecting new text automatically restores the chip and includes it on submit
    render(null, undefined, editorSel({ startLine: 10, endLine: 11, text: 'new\ncode' }))
    expect(button('Editor · src/index.ts:L10–L11')).toBeTruthy()
    await submit('with new selection')
    expect(splitEditorContextBlock(send.mock.calls[1][0]).selection).toBe('new\ncode')
  })

  it.each(['/custom arg', '!echo ok'])('skips live Editor selection for %s commands', async (command) => {
    render(null, undefined, editorSel())
    await submit(command)
    expect(send.mock.calls[0][0]).toBe(command)
  })

  it('strips live Editor selection from queued messages and renders cleanly as collapsible details in UserMessage', async () => {
    const queued = appendEditorContextToPrompt('review', editorSel({ text: 'old code' }))
    render(null, queued, editorSel({ text: 'fresh code' }))
    expect(container.textContent).not.toContain(EDITOR_CONTEXT_BEGIN)
    click('Edit queued message: review')
    expect(container.querySelector('textarea')?.value).toBe('review')
    await act(async () => button('Send message').click())
    expect(send.mock.calls[0][0]).not.toContain('old code')
    expect(splitEditorContextBlock(send.mock.calls[0][0]).selection).toBe('fresh code')

    const text = appendEditorContextToPrompt('Explain this', editorSel())
    act(() => root.render(<UserMessage message={{ id: 'u1', role: 'user', parts: [{ type: 'text', text }] }} />))
    expect(container.textContent).toContain('Explain this')
    expect(container.textContent).not.toContain(EDITOR_CONTEXT_BEGIN)
    expect(container.textContent).not.toContain(EDITOR_CONTEXT_END)
    const details = container.querySelector('details')!
    expect(details.open).toBe(false)
    expect(details.querySelector('summary')?.textContent).toBe('Selected text from Editor · src/index.ts:L4–L6')
    expect(details.querySelector('pre')?.textContent).toBe('const a = 1\nconst b = 2\nreturn a + b')
  })
})

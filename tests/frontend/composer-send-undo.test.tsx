// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Composer } from '../../apps/desktop/src/components/Composer'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

describe('Composer send recovery', () => {
  let container: HTMLDivElement
  let root: Root
  beforeEach(() => {
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
    vi.restoreAllMocks()
    localStorage.clear()
  })

  function render(overrides: Partial<ComponentProps<typeof Composer>> = {}) {
    act(() => root.render(<Composer isolatedDraft busy={false} model="test/model" effort="medium"
      modelsByProvider={new Map()} providers={[]} reasoningLevels={['medium']} skills={[]}
      fast={false} fastSupported={false} fastAvailable={false} imageInputSupported
      onStop={vi.fn()} onModelChange={vi.fn()} onEffortChange={vi.fn()} onFastChange={vi.fn()}
      onSend={vi.fn()} {...overrides} />))
    return container.querySelector('textarea')!
  }
  const edit = (text: string) => act(() => {
    const textarea = container.querySelector('textarea')!
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, text)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const send = () => act(async () => { container.querySelector<HTMLButtonElement>('[aria-label="Send message"]')!.click() })
  const undo = (options: KeyboardEventInit = { ctrlKey: true }) => {
    const event = new KeyboardEvent('keydown', { key: 'z', ...options, bubbles: true, cancelable: true })
    act(() => { container.querySelector('textarea')!.dispatchEvent(event) })
    return event.defaultPrevented
  }

  it.each(['codex/test', 'antigravity/test'])('offers %s predictions as editable drafts only on plain Tab', (model) => {
    const onSend = vi.fn()
    const onDismissPrediction = vi.fn()
    const promptPrediction = 'Run the focused tests'
    const textarea = render({ model, promptPrediction, onSend, onDismissPrediction })
    expect(textarea.placeholder).toContain(promptPrediction)
    expect(textarea.value).toBe('')
    for (const options of [{ shiftKey: true }, { ctrlKey: true }, { isComposing: true }]) {
      expect(undo({ key: 'Tab', ...options })).toBe(false)
    }
    expect(onDismissPrediction).not.toHaveBeenCalled()
    expect(undo({ key: 'Tab' })).toBe(true)
    expect(textarea.value).toBe(promptPrediction)
    expect(onDismissPrediction).toHaveBeenCalledOnce()
    edit('Run the focused tests first')
    expect(textarea.value).toBe('Run the focused tests first')
    expect(onSend).not.toHaveBeenCalled()
  })

  it('keeps predictions out of busy composers and existing drafts, and lets Escape dismiss them', () => {
    const props = { model: 'codex/test', promptPrediction: 'Explain the changes', onDismissPrediction: vi.fn() }
    const textarea = render({ ...props, busy: true })
    expect(textarea.placeholder).not.toContain(props.promptPrediction)
    expect(undo({ key: 'Tab' })).toBe(false)
    render(props)
    edit('My own text')
    expect(undo({ key: 'Tab' })).toBe(false)
    expect(textarea.value).toBe('My own text')
    edit('')
    expect(undo({ key: 'Escape' })).toBe(true)
    expect(props.onDismissPrediction).toHaveBeenCalledOnce()
    expect(textarea.value).toBe('')
    render({ ...props, promptPrediction: undefined })
    expect(undo({ key: 'Tab' })).toBe(false)
  })

  it.each(['metaKey', 'ctrlKey'])('recalls the exact text once with %s+Z and expires the quiet status', async (modifier) => {
    vi.useFakeTimers()
    const onSend = vi.fn()
    const textarea = render({ onSend })
    const text = '  keep these spaces  '
    edit(text)
    await send()
    expect(onSend).toHaveBeenCalledTimes(1)
    expect(textarea.value).toBe('')
    expect(undo({ [modifier]: true, shiftKey: true })).toBe(false)
    expect(undo({ [modifier]: true, altKey: true })).toBe(false)
    expect(undo({ [modifier]: true })).toBe(true)
    expect(textarea.value).toBe(text)
    act(() => { vi.advanceTimersByTime(20) })
    expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([text.length, text.length])
    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.textContent).toContain('Restored last sent prompt.')
    act(() => { vi.advanceTimersByTime(4000) })
    expect(container.textContent).not.toContain('Restored last sent prompt.')
    edit('')
    expect(undo()).toBe(false)
  })

  it('leaves native undo alone after an edit, a session switch, or the recall window', async () => {
    vi.useFakeTimers()
    render({ draftKey: 'first' })
    edit('first prompt'); await send()
    edit('new draft'); expect(undo()).toBe(false)
    edit(''); expect(undo()).toBe(false)
    edit('second prompt'); await send()
    render({ draftKey: 'second' }); render({ draftKey: 'first' })
    expect(undo()).toBe(false)
    edit('late'); await send()
    vi.advanceTimersByTime(30_001)
    expect(undo()).toBe(false)
  })

  it('does not re-arm recall when delivery finishes after the next edit', async () => {
    let resolve!: () => void
    const promise = new Promise<void>((res) => { resolve = res })
    render({ onSend: () => promise })
    edit('sent'); await send()
    edit('another draft'); edit('')
    await act(async () => resolve())
    expect(undo()).toBe(false)
  })

  it('restores failed text and images without losing text typed during delivery', async () => {
    let reject!: (reason?: unknown) => void
    const promise = new Promise<void>((_res, rej) => { reject = rej })
    const onSend = vi.fn(() => promise)
    const textarea = render({ onSend })
    const bytes = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])
    const file = new File([bytes], 'draft.png', { type: 'image/png' })
    Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer })
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')!
    Object.defineProperty(input, 'files', { value: [file] })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    edit('review this'); await send()
    expect(onSend.mock.calls[0]).toEqual(['review this', [{ type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' }], 'queue'])
    expect(container.textContent).not.toContain('draft.png')
    edit('new draft')
    await act(async () => reject(new Error('Offline')))
    expect(textarea.value).toBe('review this\n\nnew draft')
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Message was not sent (Offline). Your draft and images were restored.')
    expect(container.textContent).toContain('draft.png')
    edit('')
    expect(undo()).toBe(false)
  })
})

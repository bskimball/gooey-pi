// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Composer } from '../../apps/desktop/src/components/Composer'
import { saveComposerDraft } from '../../apps/desktop/src/lib/composer-draft'
import { extractRecentComposerTurns } from '../../apps/desktop/src/hooks/useComposerTypeahead'
import type { ComposerAutocompleteRequest, ComposerAutocompleteResult, TranscriptMessage } from '../../packages/core/src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

it('keeps the last four nonempty user and assistant turns, in order, limited to 400 characters', () => {
  const message = (role: TranscriptMessage['role'], text: string): TranscriptMessage =>
    ({ id: text, role, parts: [{ type: 'text', text }] })
  expect(extractRecentComposerTurns([
    message('user', 'too old'),
    message('assistant', '  first  '),
    message('user', 'second'),
    message('tool', 'ignored'),
    message('system', 'ignored'),
    message('assistant', ' \n '),
    { id: 'tool', role: 'assistant', parts: [{ type: 'toolCall', name: 'read' }, { type: 'thinking', text: 'private' }] },
    { id: 'mixed', role: 'assistant', parts: [{ type: 'thinking', text: 'private' }, { type: 'text', text: 'third' }] },
    message('user', '  ' + 'x'.repeat(450)),
  ])).toEqual([
    { role: 'assistant', text: 'first' }, { role: 'user', text: 'second' },
    { role: 'assistant', text: 'third' }, { role: 'user', text: 'x'.repeat(400) },
  ])
})

describe('Composer typeahead', () => {
  const engine = 'codex-app-server'
  const typeahead = { enabled: true, engine, cwd: '/repo', recentTurns: [{ role: 'user', text: 'Review' }] } as const
  const result = { engine, model: 'test', text: ' the focused tests' } as const
  const complete = vi.fn<(request: ComposerAutocompleteRequest) => Promise<ComposerAutocompleteResult | null>>()
  const cancel = vi.fn(async (_id: string) => {})
  let root: Root
  let container: HTMLDivElement
  let input: HTMLTextAreaElement

  beforeEach(() => {
    vi.useFakeTimers()
    complete.mockReset().mockResolvedValue(result)
    cancel.mockClear()
    vi.stubGlobal('apex', { composerAutocomplete: { complete, cancel } })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
    vi.useRealTimers()
    localStorage.clear()
    sessionStorage.clear()
  })

  function render(props: Partial<ComponentProps<typeof Composer>> = {}, focus = true) {
    act(() => root.render(<Composer isolatedDraft busy={false} model="codex/test" effort="medium"
      modelsByProvider={new Map()} providers={[]} reasoningLevels={['medium']} skills={[]}
      fast={false} fastSupported={false} fastAvailable={false} imageInputSupported
      onStop={vi.fn()} onModelChange={vi.fn()} onEffortChange={vi.fn()} onFastChange={vi.fn()}
      onSend={vi.fn()} typeahead={typeahead} {...props} />))
    input = container.querySelector('textarea')!
    if (focus) act(() => input.focus())
  }
  const ghost = () => container.querySelector('[data-composer-ghost-text="true"]')
  const edit = (value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const tick = (ms = 350) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  function key(key: string, options: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown', { key, ...options, bubbles: true, cancelable: true })
    act(() => { input.dispatchEvent(event) })
    return event.defaultPrevented
  }
  function select(start: number, end = start) {
    act(() => {
      input.setSelectionRange(start, end)
      document.dispatchEvent(new Event('selectionchange'))
    })
  }

  it('debounces edits, renders an accessible suggestion and keeps the mirror scrolled with the textarea', async () => {
    render()
    edit('Run')
    await tick(300)
    edit('Run it')
    input.scrollTop = 40
    await tick(349)
    expect(complete).not.toHaveBeenCalled()
    await tick(1)
    expect(complete).toHaveBeenCalledExactlyOnceWith({
      requestId: expect.any(String), cwd: '/repo', engine, draft: 'Run it', recentTurns: typeahead.recentTurns,
    })
    expect(ghost()?.textContent).toBe(result.text)
    const mirror = ghost()!.parentElement!
    expect(mirror.getAttribute('aria-hidden')).toBe('true')
    expect(mirror.textContent).toBe('Run it' + result.text)
    expect(mirror.scrollTop).toBe(40)
    input.scrollTop = 75
    input.dispatchEvent(new Event('scroll'))
    expect(mirror.scrollTop).toBe(75)
    expect(input.getAttribute('aria-autocomplete')).toBe('both')
    expect(input.getAttribute('aria-description')).toContain(result.text)
  })

  it.each(['Tab', 'ArrowRight'])('accepts a live suggestion with plain %s', async shortcut => {
    render()
    edit('Run')
    await tick()
    for (const options of [{ shiftKey: true }, { altKey: true }, { isComposing: true }]) {
      expect(key(shortcut, options)).toBe(false)
    }
    expect(key(shortcut)).toBe(true)
    expect(input.value).toBe('Run the focused tests')
    expect(ghost()).toBeNull()
    expect(input.getAttribute('aria-autocomplete')).toBe('list')
    expect(input.hasAttribute('aria-description')).toBe(false)
  })

  it('accepts chunks with Ctrl or Cmd and types through without another request', async () => {
    render()
    edit('Run')
    await tick()
    expect(key('ArrowRight', { ctrlKey: true })).toBe(true)
    expect(input.value).toBe('Run the')
    expect(ghost()?.textContent).toBe(' focused tests')
    await tick()
    expect(key('ArrowRight', { metaKey: true })).toBe(true)
    expect(input.value).toBe('Run the focused')
    expect(ghost()?.textContent).toBe(' tests')
    edit('Run the focused te')
    expect(ghost()?.textContent).toBe('sts')
    await tick()
    expect(complete).toHaveBeenCalledOnce()
    expect(cancel).not.toHaveBeenCalled()
    edit('Run the focused team')
    expect(ghost()).toBeNull()
    await tick()
    expect(complete).toHaveBeenCalledTimes(2)
  })

  it.each(['restored', 'inserted'])('waits for focus on a %s draft', async source => {
    if (source === 'restored') saveComposerDraft('session', { text: 'Run' }, true)
    const props = source === 'restored'
      ? { draftKey: 'session' }
      : { insertDraft: { id: 'editor', text: 'Run', prepend: true as const } }
    render(props, false)
    expect(input.value).toBe('Run')
    expect(document.activeElement).not.toBe(input)
    await tick()
    expect(complete).not.toHaveBeenCalled()
    render({ ...props, promptPrediction: 'Run tests' }, false)
    expect(ghost()).toBeNull()
    render({ ...props, focusSignal: 1 }, false)
    await tick()
    expect(complete).toHaveBeenCalledOnce()
  })

  it('reads the latest turns only at debounce expiry and only truncates the IPC draft', async () => {
    const stale = vi.fn(() => typeahead.recentTurns)
    const getRecentTurns = vi.fn(() => [{ role: 'assistant', text: 'Latest' }] as const)
    render({ typeahead: { ...typeahead, getRecentTurns: stale } })
    edit('Run')
    await tick(200)
    const draft = 'Run' + 'x'.repeat(1500)
    edit(draft)
    await tick(349)
    render({ typeahead: { ...typeahead, getRecentTurns }, promptPrediction: 'Other' })
    expect(stale).not.toHaveBeenCalled()
    expect(getRecentTurns).not.toHaveBeenCalled()
    await tick(1)
    expect(getRecentTurns).toHaveBeenCalledOnce()
    expect(complete).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      draft: draft.slice(-1500), recentTurns: [{ role: 'assistant', text: 'Latest' }],
    }))
    expect(ghost()?.textContent).toBe(result.text)
  })

  it('keeps an in-flight request when a nonmatching prediction arrives', async () => {
    let resolve!: (result: ComposerAutocompleteResult) => void
    complete.mockReturnValueOnce(new Promise(done => { resolve = done }))
    render()
    edit('Run')
    await tick()
    render({ promptPrediction: 'Review' })
    await tick()
    expect(cancel).not.toHaveBeenCalled()
    expect(complete).toHaveBeenCalledOnce()
    await act(async () => { resolve(result) })
    expect(ghost()?.textContent).toBe(result.text)
  })

  it('pauses after accepting the entire completion until the next edit', async () => {
    render()
    edit('Run')
    await tick()
    key('Tab')
    await tick(700)
    expect(complete).toHaveBeenCalledOnce()
    edit(input.value + ' please')
    await tick()
    expect(complete).toHaveBeenCalledTimes(2)
  })

  it('recovers immediately on backspace and typo correction until the original entry expires', async () => {
    render()
    edit('Run')
    await tick()
    edit('Run the')
    edit('Run t')
    expect(ghost()?.textContent).toBe('he focused tests')
    edit('Run tx')
    expect(ghost()).toBeNull()
    edit('Run th')
    expect(ghost()?.textContent).toBe('e focused tests')
    await tick(29_999)
    edit('Run')
    expect(ghost()?.textContent).toBe(result.text)
    expect(complete).toHaveBeenCalledOnce()
    await tick(1)
    edit('Run typo')
    edit('Run')
    expect(ghost()).toBeNull()
    await tick()
    expect(complete).toHaveBeenCalledTimes(2)
  })

  it('prefers an exact cached draft over a newer prefix and scopes reuse to the engine and cwd', async () => {
    complete.mockResolvedValueOnce({ ...result, text: ' suite' })
    render()
    edit('Run the')
    await tick()
    edit('Run')
    await tick()
    edit('Run the')
    expect(ghost()?.textContent).toBe(' suite')
    render({ typeahead: { ...typeahead, cwd: '/other' } })
    expect(ghost()).toBeNull()
    render({ typeahead: { ...typeahead, engine: 'antigravity-acp' } })
    expect(ghost()).toBeNull()
    render()
    expect(ghost()?.textContent).toBe(' suite')
    await tick()
    expect(complete).toHaveBeenCalledTimes(2)
  })

  it('evicts the least recently used of eight entries and clears on draft change', async () => {
    render({ draftKey: 'a' })
    for (let i = 0; i < 8; i++) {
      edit('Task ' + i)
      await tick()
    }
    edit('Task 0')
    edit('Task 8')
    await tick()
    edit('Task 0')
    expect(ghost()?.textContent).toBe(result.text)
    edit('Task 1')
    expect(ghost()).toBeNull()
    edit('Task 0')
    render({ draftKey: 'b' })
    expect(ghost()).toBeNull()
    await tick()
    expect(complete).toHaveBeenCalledTimes(10)
  })

  it('clears cached completions on submit and resumes at the restored caret after failure', async () => {
    const onSend = vi.fn().mockRejectedValue(new Error('offline'))
    render({ onSend })
    edit('Run')
    await tick()
    key('Enter')
    await tick(0)
    expect(onSend).toHaveBeenCalledOnce()
    expect(input.value).toBe('Run')
    expect(input.selectionStart).toBe(3)
    expect(input.selectionEnd).toBe(3)
    expect(ghost()).toBeNull()
    await tick()
    expect(complete).toHaveBeenCalledTimes(2)
    expect(ghost()?.textContent).toBe(result.text)
  })

  it.each(['ctrlKey', 'metaKey'])('accepts a Unicode word and dismisses the completed prediction with %s', modifier => {
    const onDismissPrediction = vi.fn()
    render({ promptPrediction: 'Find café', onDismissPrediction })
    edit('Find')
    expect(key('ArrowRight', { [modifier]: true })).toBe(true)
    expect(input.value).toBe('Find café')
    expect(onDismissPrediction).toHaveBeenCalledOnce()
  })

  it('dismisses a matching prediction on Escape', () => {
    const onDismissPrediction = vi.fn()
    render({ promptPrediction: 'Run tests', onDismissPrediction })
    edit('Run')
    expect(key('Escape')).toBe(true)
    expect(onDismissPrediction).toHaveBeenCalledOnce()
    expect(ghost()).toBeNull()
  })

  it('ignores prefix predictions for non-native models', () => {
    render({ model: 'pi/test', promptPrediction: 'Run tests' })
    edit('Run')
    expect(ghost()).toBeNull()
  })

  it('dismisses until the draft changes', async () => {
    render()
    edit('Run')
    await tick()
    expect(key('Escape')).toBe(true)
    select(1)
    select(3)
    await tick()
    expect(ghost()).toBeNull()
    expect(complete).toHaveBeenCalledOnce()
    edit('Runs')
    await tick()
    expect(complete).toHaveBeenCalledTimes(2)
  })

  it.each(['Tab', 'ArrowRight'])('immediately completes a prediction with %s and dismisses it', async shortcut => {
    const onDismissPrediction = vi.fn()
    render({ promptPrediction: 'Run tests', onDismissPrediction })
    edit('R')
    expect(ghost()?.textContent).toBe('un tests')
    edit('Run')
    await tick()
    expect(complete).not.toHaveBeenCalled()
    expect(key(shortcut)).toBe(true)
    expect(input.value).toBe('Run tests')
    expect(onDismissPrediction).toHaveBeenCalledOnce()
  })

  it('falls back to live requests on divergence and cancels when the prediction matches again', async () => {
    complete.mockImplementationOnce(() => new Promise(() => {}))
    render({ promptPrediction: 'Run tests' })
    edit('Run')
    expect(ghost()?.textContent).toBe(' tests')
    edit('Run all')
    expect(ghost()).toBeNull()
    await tick()
    expect(complete).toHaveBeenCalledOnce()
    edit('Run t')
    expect(ghost()?.textContent).toBe('ests')
    expect(cancel).toHaveBeenCalledWith(complete.mock.calls[0][0].requestId)
    key('Escape')
    expect(ghost()).toBeNull()
    await tick()
    expect(complete).toHaveBeenCalledOnce()
  })

  it.each(['ab ', '  /unknown test', '!git status', '  !git status', 'foo @someone', 'foo $skill'])('skips live completion for %s even after closing menus', async value => {
    render()
    edit(value)
    key('Escape')
    await tick()
    expect(complete).not.toHaveBeenCalled()
  })

  it.each([['/ne', '/new '], ['@de', '@demo '], ['$de', '$demo ']])('gives the %s menu priority over predictions', async (value, expected) => {
    render({ promptPrediction: value + ' prediction', skills: [
      { id: 'a', name: 'demo', kind: 'extension', location: 'user', enabled: true, description: '' },
      { id: 'b', name: 'demo', kind: 'skill', location: 'user', enabled: true, description: '' },
    ] })
    edit(value)
    expect(input.getAttribute('aria-expanded')).toBe('true')
    expect(ghost()).toBeNull()
    expect(key('Escape')).toBe(true)
    expect(input.getAttribute('aria-expanded')).toBe('false')
    edit('')
    edit(value)
    expect(key('Tab')).toBe(true)
    expect(input.value).toBe(expected)
    expect(complete).not.toHaveBeenCalled()
  })

  it('suppresses selections, mid-draft carets, IME and blur', async () => {
    render()
    edit('Run')
    select(1)
    await tick()
    select(1, 3)
    await tick()
    select(3)
    act(() => { input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })) })
    await tick()
    expect(complete).not.toHaveBeenCalled()
    act(() => { input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })) })
    await tick()
    expect(ghost()?.textContent).toBe(result.text)
    act(() => input.blur())
    expect(ghost()).toBeNull()
    await tick()
    expect(complete).toHaveBeenCalledOnce()
  })

  it('respects the setting, busy, loading and disabled states', async () => {
    render({ typeahead: { ...typeahead, enabled: false } })
    edit('Run')
    await tick()
    for (const props of [{ busy: true }, { admitting: true }, { loading: true }, { disabled: true }]) {
      render(props)
      await tick()
    }
    expect(complete).not.toHaveBeenCalled()
  })

  it('clears dismissal when switching drafts and keeps predictions independent of live completion', async () => {
    const props = { typeahead: { ...typeahead, enabled: false }, promptPrediction: 'Run tests' }
    render({ ...props, draftKey: 'one' })
    edit('Run')
    expect(ghost()?.textContent).toBe(' tests')
    key('Escape')
    expect(ghost()).toBeNull()
    render({ ...props, draftKey: 'two' })
    expect(ghost()?.textContent).toBe(' tests')
    act(() => input.blur())
    expect(ghost()).toBeNull()
    await tick()
    expect(complete).not.toHaveBeenCalled()
  })

  it('cancels the pending debounce on blur and recovers after failed and empty completions', async () => {
    complete.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(null)
    render()
    edit('Run')
    await tick(300)
    act(() => input.blur())
    await tick()
    expect(complete).not.toHaveBeenCalled()
    act(() => input.focus())
    for (const draft of ['Run it', 'Run this']) {
      edit(draft)
      await tick()
      expect(ghost()).toBeNull()
    }
    edit('Run these')
    await tick()
    expect(ghost()?.textContent).toBe(result.text)
    expect(complete).toHaveBeenCalledTimes(3)
  })

  it.each(['edit', 'caret', 'blur', 'submit', 'switch', 'unmount', 'disable', 'busy'])('cancels on %s and ignores late results', async action => {
    let resolve!: (result: ComposerAutocompleteResult) => void
    complete.mockReturnValueOnce(new Promise(done => { resolve = done }))
    render()
    edit('Run')
    await tick()
    if (action === 'edit') edit('Run more')
    if (action === 'caret') select(1)
    if (action === 'blur') act(() => input.blur())
    if (action === 'submit') key('Enter')
    if (action === 'switch') render({ draftKey: 'other' })
    if (action === 'disable') render({ typeahead: { ...typeahead, enabled: false } })
    if (action === 'busy') render({ busy: true })
    if (action === 'unmount') act(() => root.render(null))
    expect(cancel).toHaveBeenCalledExactlyOnceWith(complete.mock.calls[0][0].requestId)
    await act(async () => { resolve(result) })
    expect(ghost()).toBeNull()
  })
})

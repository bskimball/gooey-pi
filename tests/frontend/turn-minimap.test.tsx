// @vitest-environment jsdom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { Transcript } from '../../apps/desktop/src/components/Transcript'
import { TurnMinimap } from '../../apps/desktop/src/components/transcript/TurnMinimap'
import type { TranscriptMessage } from '../../apps/desktop/src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const props = { git: { files: [], isRepo: false }, onOpenChanges: () => {}, onSuggestion: () => {} }
const prompt = (id: string, text: string): TranscriptMessage => ({ id, role: 'user', parts: [{ type: 'text', text }] })
const marker = (i: number): TranscriptMessage => ({ ...prompt(`read-${i}`, 'Read by agent'), kind: 'steer-read-marker' })

describe('turn minimap', () => {
  it('pins once per live resize without measuring prompts until scrollback or settlement', () => {
    const container = document.createElement('main')
    const root = createRoot(container)
    const observers = new Set<ResizeObserverCallback>()
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) {
        if (target.classList.contains('transcript__inner')) observers.add(this.callback)
      }
      disconnect() { observers.delete(this.callback) }
    })
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
    const resize = () => act(() => {
      for (const callback of observers) callback([], {} as ResizeObserver)
      vi.advanceTimersToNextFrame()
    })
    const messages = [prompt('one', 'First'), prompt('two', 'Second')]
    // Isolate the minimap from the separate sticky TurnNavigator's prompt measurements.
    const externalScrollRef = { current: null }
    const render = (text: string, streaming = true) => act(() => {
      root.render(<Transcript {...props} externalScrollRef={externalScrollRef} messages={[...messages, { id: 'answer', role: 'assistant', streaming, parts: [{ type: 'text', text }] }]} />)
    })
    try {
      render('A')
      const scroller = container.querySelector<HTMLDivElement>('.transcript')!
      const height = vi.fn(() => 800)
      Object.defineProperties(scroller, { scrollHeight: { get: height }, clientHeight: { value: 200 } })
      const measure = vi.spyOn(scroller.querySelectorAll('.message--user')[1], 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 90))
      const current = () => container.querySelector('nav [aria-current]')?.getAttribute('aria-label')
      render('AB')
      resize()
      act(() => { scroller.dispatchEvent(new Event('scroll')) })
      expect(height).toHaveBeenCalledTimes(1)
      expect(scroller.scrollTop).toBe(600)
      expect(current()).toContain('Second')
      expect(measure).not.toHaveBeenCalled()

      const scroll = (top: number) => act(() => {
        scroller.scrollTop = top
        scroller.dispatchEvent(new Event('scroll'))
      })
      scroll(250)
      resize()
      expect(current()).toContain('First')
      expect(measure).toHaveBeenCalled()
      scroll(600)
      measure.mockClear()
      resize()
      expect(current()).toContain('Second')
      expect(measure).not.toHaveBeenCalled()
      render('Done', false)
      resize()
      expect(measure).toHaveBeenCalled()
      expect(current()).toContain('First')
    } finally {
      act(() => root.unmount())
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  it('skips settled prompts while streaming but refreshes edits and replacements at the same index', async () => {
    const container = document.createElement('main')
    const root = createRoot(container)
    const scrollRef = { current: null }
    const onRevealOlder = vi.fn()
    const readRole = vi.fn(() => 'user' as const)
    const first = { ...prompt('first', 'Start'), get role() { return readRole() } }
    const second = prompt('second', 'Continue')
    const render = (middle: TranscriptMessage, text: string) => act(async () => {
      const messages: TranscriptMessage[] = [first, middle, { id: 'answer', role: 'assistant', streaming: true, parts: [{ type: 'text', text }] }]
      root.render(<TurnMinimap messages={messages} hiddenCount={0} scrollRef={scrollRef} onRevealOlder={onRevealOlder} />)
    })
    try {
      await render(second, 'A')
      readRole.mockClear()
      await render(second, 'AB')
      expect(readRole).not.toHaveBeenCalled()
      await render(prompt('second', 'Edited'), 'AB')
      expect(container.querySelectorAll('button')[1].getAttribute('aria-label')).toBe('Turn 2 of 2: Edited')
      await render(marker(1), 'AB')
      expect(container.querySelector('nav')).toBeNull()
      await render(second, 'AB')
      expect(container.querySelectorAll('button')).toHaveLength(2)
    } finally {
      await act(async () => root.unmount())
    }
  })

  it('stays out of empty and one-prompt transcripts, including those with steering receipts', () => {
    for (const messages of [[], [prompt('first', 'Start'), marker(1)]]) {
      expect(renderToStaticMarkup(<Transcript {...props} messages={messages} />)).not.toContain('Conversation turns')
    }
  })

  it('maps the visible row window to all turns, then reveals a prompt more than one history page back', async () => {
    const messages: TranscriptMessage[] = [
      prompt('old', '  Initial\n   request  '),
      ...Array.from({ length: 500 }, (_, i) => marker(i)),
      { ...prompt('steer', 'Continue'), steerState: 'read' },
      { id: 'attachment', role: 'user', parts: [{ type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' }] },
    ]
    const container = document.createElement('main')
    document.body.append(container)
    const root = createRoot(container)
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
    const frame = () => act(() => vi.advanceTimersToNextFrame())
    try {
      await act(async () => root.render(<Transcript {...props} messages={messages} />))
      const nav = container.querySelector('nav[aria-label="Conversation turns"]')!
      const scroller = container.querySelector('.transcript')!
      expect(nav.parentElement).toBe(scroller.parentElement)
      const [old, steer, attachment] = nav.querySelectorAll('button')
      expect(Array.from(nav.querySelectorAll('button'), (tick) => tick.getAttribute('aria-label'))).toEqual(['Turn 1 of 3: Initial request', 'Turn 2 of 3: Continue', 'Turn 3 of 3: Attached context'])
      const rows = scroller.querySelectorAll<HTMLElement>('.message--user')
      expect(rows).toHaveLength(2)
      let lastTop = 80
      vi.spyOn(rows[1], 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, lastTop, 60, 15))
      await frame()
      expect(steer.getAttribute('aria-current')).toBe('true')
      lastTop = 10
      scroller.dispatchEvent(new Event('scroll'))
      await frame()
      expect(attachment.getAttribute('aria-current')).toBe('true')
      rows[1].scrollIntoView = vi.fn()
      await act(async () => attachment.click())
      expect(rows[1].scrollIntoView).toHaveBeenCalledWith({ behavior: 'auto', block: 'start' })

      await act(async () => attachment.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
      expect(nav.querySelector('[role="tooltip"]')?.textContent).toContain('Attached context')
      await act(async () => old.focus())
      expect(nav.querySelector('[role="tooltip"]')?.textContent).toBe('1 / 3Initial requestOlder turn')
      await act(async () => old.click())
      const revealed = scroller.querySelector<HTMLElement>('.message--user')!
      expect(revealed.textContent).toContain('Initial')
      revealed.scrollIntoView = vi.fn()
      await frame()
      expect(revealed.scrollIntoView).toHaveBeenCalledWith({ behavior: 'auto', block: 'start' })
      expect(nav.querySelector('[role="tooltip"]')?.textContent).not.toContain('Older turn')
    } finally {
      await act(async () => root.unmount())
      vi.useRealTimers()
      container.remove()
    }
  })
})

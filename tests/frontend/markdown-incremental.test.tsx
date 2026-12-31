// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { splitStreamingMarkdownBlocks } from '../../apps/desktop/src/components/markdown-blocks'
import * as contentMotion from '../../apps/desktop/src/components/ContentMotion'
import { MarkdownText, STREAMING_PARSE_INTERVAL_MS } from '../../apps/desktop/src/components/MarkdownText'
import { Transcript } from '../../apps/desktop/src/components/Transcript'
import { tokenizeSyntaxText } from '../../apps/desktop/src/lib/syntax-text'
import type { TranscriptMessage } from '../../apps/desktop/src/types/api'

describe('splitStreamingMarkdownBlocks', () => {
  it('returns empty frozen array for empty, single-block, or trailing-blank-line text', () => {
    expect(splitStreamingMarkdownBlocks('')).toEqual({ frozen: [], active: '' })
    expect(splitStreamingMarkdownBlocks('Hello world')).toEqual({ frozen: [], active: 'Hello world' })
    expect(splitStreamingMarkdownBlocks('Line 1\nLine 2')).toEqual({ frozen: [], active: 'Line 1\nLine 2' })
    expect(splitStreamingMarkdownBlocks('Paragraph 1\n\n')).toEqual({ frozen: [], active: 'Paragraph 1\n\n' })
  })

  it('splits completed top-level paragraphs across LF, CRLF, and multi-blank-line boundaries', () => {
    expect(splitStreamingMarkdownBlocks('First\n\nSecond\n\n\nThird')).toEqual({
      frozen: ['First', 'Second'],
      active: 'Third',
    })
    expect(splitStreamingMarkdownBlocks('First\r\n\r\nSecond\r\n\r\nThird')).toEqual({
      frozen: ['First', 'Second'],
      active: 'Third',
    })
  })

  it('never splits blank lines inside fenced code blocks (backtick, tilde, nested, or unclosed)', () => {
    const withClosedFences = [
      'Intro',
      '',
      '```ts',
      'const a = 1',
      '',
      'const b = 2',
      '```',
      '',
      '~~~md',
      '```',
      '',
      'still inside tilde',
      '~~~',
      '',
      '````md',
      '```',
      '',
      'still inside 4-backtick',
      '````',
      '',
      'Outro',
    ].join('\n')

    expect(splitStreamingMarkdownBlocks(withClosedFences)).toEqual({
      frozen: [
        'Intro',
        '```ts\nconst a = 1\n\nconst b = 2\n```',
        '~~~md\n```\n\nstill inside tilde\n~~~',
        '````md\n```\n\nstill inside 4-backtick\n````',
      ],
      active: 'Outro',
    })

    const withUnclosedFence = 'Intro\n\n```html\n<div>one</div>\n\n<div>two'
    expect(splitStreamingMarkdownBlocks(withUnclosedFence)).toEqual({
      frozen: ['Intro'],
      active: '```html\n<div>one</div>\n\n<div>two',
    })
  })

  it('keeps loose lists and indented list continuations together, then splits after the list ends', () => {
    const looseList = [
      'Intro',
      '',
      '- item one',
      '',
      '  indented continuation',
      '',
      '- item two',
      '',
      'After list',
    ].join('\n')

    expect(splitStreamingMarkdownBlocks(looseList)).toEqual({
      frozen: ['Intro', '- item one\n\n  indented continuation\n\n- item two'],
      active: 'After list',
    })

    const orderedList = '1. First\n\n2. Second\n\nTrailing paragraph'
    expect(splitStreamingMarkdownBlocks(orderedList)).toEqual({
      frozen: ['1. First\n\n2. Second'],
      active: 'Trailing paragraph',
    })
  })

  it('keeps blockquotes, tables, indented code blocks, and adjacent image galleries intact', () => {
    expect(splitStreamingMarkdownBlocks('> Quote 1\n\n> Quote 2\n\nAfter')).toEqual({
      frozen: ['> Quote 1\n\n> Quote 2'],
      active: 'After',
    })

    const table = '| A | B |\n| --- | --- |\n| 1 | 2 |\n\nSummary'
    expect(splitStreamingMarkdownBlocks(table)).toEqual({
      frozen: ['| A | B |\n| --- | --- |\n| 1 | 2 |'],
      active: 'Summary',
    })

    const indentedCode = '    const x = 1\n\n    const y = 2\n\nParagraph'
    expect(splitStreamingMarkdownBlocks(indentedCode)).toEqual({
      frozen: ['    const x = 1\n\n    const y = 2'],
      active: 'Paragraph',
    })

    const gallery = 'Intro\n\n![one](a.png)\n\n![two](b.png)\n\nOutro'
    expect(splitStreamingMarkdownBlocks(gallery)).toEqual({
      frozen: ['Intro', '![one](a.png)\n\n![two](b.png)'],
      active: 'Outro',
    })
  })

  it('falls back to single-block parsing when reference-link definitions exist outside code fences', () => {
    const withRefDef = 'Read [the docs][docs].\n\nMore text.\n\n[docs]: https://example.com'
    expect(splitStreamingMarkdownBlocks(withRefDef)).toEqual({
      frozen: [],
      active: withRefDef,
    })

    const withFootnoteDef = 'Note[^1].\n\nBody.\n\n[^1]: Footnote body.'
    expect(splitStreamingMarkdownBlocks(withFootnoteDef)).toEqual({
      frozen: [],
      active: withFootnoteDef,
    })

    const refInsideFence = 'Intro\n\n```md\n[docs]: https://example.com\n```\n\nOutro'
    expect(splitStreamingMarkdownBlocks(refInsideFence)).toEqual({
      frozen: ['Intro', '```md\n[docs]: https://example.com\n```'],
      active: 'Outro',
    })
  })
})

describe('MarkdownText incremental streaming rendering', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
    delete globalThis.IS_REACT_ACT_ENVIRONMENT
  })

  it('preserves frozen DOM nodes and flat .prose children while streaming updates the active block', () => {
    const render = (text: string, streaming = true) => act(() => {
      root.render(createElement(MarkdownText, { text, streaming }))
    })

    render('# Heading\n\nFirst paragraph.\n\n```ts\nconst x = 1\n```\n\nActive start')
    const prose = container.querySelector('.prose')!
    const heading = container.querySelector('.prose > h1')!
    const firstParagraph = container.querySelector('.prose > p')!
    const codeBlock = container.querySelector('.prose > pre')!
    expect(heading.textContent).toBe('Heading')
    expect(firstParagraph.textContent).toBe('First paragraph.')
    expect(codeBlock.textContent?.trim()).toBe('const x = 1')

    act(() => vi.advanceTimersByTime(STREAMING_PARSE_INTERVAL_MS))
    render('# Heading\n\nFirst paragraph.\n\n```ts\nconst x = 1\n```\n\nActive start with more streamed tokens')

    expect(container.querySelector('.prose')).toBe(prose)
    expect(container.querySelector('.prose > h1')).toBe(heading)
    expect(container.querySelector('.prose > p')).toBe(firstParagraph)
    expect(container.querySelector('.prose > pre')).toBe(codeBlock)
    const paragraphs = container.querySelectorAll('.prose > p')
    expect(paragraphs).toHaveLength(2)
    expect(paragraphs[1]?.textContent).toBe('Active start with more streamed tokens')

    render('# Heading\n\nFirst paragraph.\n\n```ts\nconst x = 1\n```\n\nActive start with more streamed tokens.', false)
    expect(container.querySelector('.prose')).toBe(prose)
    expect(container.querySelectorAll('.prose > p')).toHaveLength(2)
    expect(container.querySelectorAll('.prose > p')[1]?.textContent).toBe('Active start with more streamed tokens.')
  })

  it('fades only the committed append and leaves frozen blocks, replacements and reduced motion alone', () => {
    const instant = vi.spyOn(contentMotion, 'useInstantMotion').mockReturnValue(false)
    const render = (tail: string, streaming = true) => act(() => {
      root.render(<MarkdownText streaming={streaming} text={'First paragraph.\n\n' + tail} />)
    })
    const tick = () => act(() => vi.advanceTimersByTime(STREAMING_PARSE_INTERVAL_MS))
    try {
      render('Check **status**')
      const frozen = container.querySelector('.prose > p')
      const active = container.querySelector('.prose > p:last-child')!
      expect(active.querySelector('span')).toBeNull()
      render('Check **status** and')
      render('Check **status** and logs')
      expect(active.textContent).toBe('Check status')
      tick()
      expect(active.querySelector('span')?.textContent).toBe(' and logs')
      expect(active.querySelector('strong')?.textContent).toBe('status')
      render('Check **status** and logs again')
      tick()
      expect(active.querySelectorAll('span')).toHaveLength(1)
      expect(active.querySelector('span')?.textContent).toBe(' again')
      render('A different answer replaces the stream')
      tick()
      expect(active.querySelector('span')).toBeNull()
      instant.mockReturnValue(true)
      render('A different answer replaces the stream instantly')
      tick()
      expect(active.querySelector('span')).toBeNull()
      render('A different answer replaces the stream instantly.', false)
      expect(container.querySelector('.prose > p:last-child')).toBe(active)
      expect(active.textContent).toBe('A different answer replaces the stream instantly.')
      expect(container.querySelector('.prose > p')).toBe(frozen)
    } finally {
      instant.mockRestore()
    }
  })

  it('resolves reference links cleanly while streaming by falling back to single-block parsing', () => {
    act(() => {
      root.render(createElement(MarkdownText, {
        text: 'See [Apex][apex] for details.\n\nSecond paragraph.\n\n[apex]: https://example.com/apex',
        streaming: true,
      }))
    })
    const link = container.querySelector('a')
    expect(link?.getAttribute('href')).toBe('https://example.com/apex')
    expect(link?.textContent).toBe('Apex')
  })
})

describe('tokenizeSyntaxText bounded LRU cache', () => {
  it('returns the cached token array on repeated calls and evicts oldest entries past 128', () => {
    const sample = '{"cacheKey": "hit", "count": 42, "ok": true}'
    const first = tokenizeSyntaxText(sample)
    const second = tokenizeSyntaxText(sample)
    expect(second).toBe(first)

    for (let i = 0; i < 140; i += 1) {
      tokenizeSyntaxText(`{"evict": ${i}}`)
    }
    const afterEviction = tokenizeSyntaxText(sample)
    expect(afterEviction).not.toBe(first)
    expect(afterEviction).toEqual(first)
  })

  it('skips caching inputs larger than 64KB', () => {
    const large = `"${'a'.repeat(70_000)}"`
    const first = tokenizeSyntaxText(large)
    const second = tokenizeSyntaxText(large)
    expect(second).not.toBe(first)
    expect(second).toEqual(first)
  })
})

describe('useTranscriptScroll rAF coalescing', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    delete globalThis.IS_REACT_ACT_ENVIRONMENT
  })

  it('skips redundant scrollTop writes on repeated ResizeObserver notifications for unchanged height', () => {
    const OriginalResizeObserver = globalThis.ResizeObserver
    let resizeCb: ResizeObserverCallback | undefined

    class MockResizeObserver {
      private readonly cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) { this.cb = cb }
      observe(target: Element) {
        if (target.classList.contains('transcript__inner')) resizeCb = this.cb
      }
      unobserve() {}
      disconnect() {}
    }

    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver
    try {
      const messages: TranscriptMessage[] = [
        { id: 'live', role: 'assistant', streaming: true, parts: [{ type: 'text', text: 'Streaming...' }] },
      ]
      act(() => {
        root.render(createElement(Transcript, {
          messages,
          git: { isRepo: false, files: [] },
          active: true,
          onOpenChanges: () => undefined,
          onSuggestion: () => undefined,
        }))
      })

      const scroller = container.querySelector<HTMLDivElement>('.transcript')!
      let scrollHeight = 600
      let top = 0
      const scrollTopSet = vi.fn((value: number) => { top = value })
      Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => 200 })
      Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => scrollHeight })
      Object.defineProperty(scroller, 'scrollTop', {
        configurable: true,
        get: () => top,
        set: scrollTopSet,
      })

      scrollHeight = 800
      act(() => {
        resizeCb?.([], {} as ResizeObserver)
        resizeCb?.([], {} as ResizeObserver)
        resizeCb?.([], {} as ResizeObserver)
      })
      expect(scrollTopSet).toHaveBeenCalledTimes(1)
      expect(scroller.scrollTop).toBe(600)

      // Scrolling away pauses pinning even on further growth.
      top = 300
      act(() => { scroller.dispatchEvent(new Event('scroll')) })
      scrollHeight = 950
      act(() => { resizeCb?.([], {} as ResizeObserver) })
      expect(scrollTopSet).toHaveBeenCalledTimes(1)
      expect(scroller.scrollTop).toBe(300)
    } finally {
      globalThis.ResizeObserver = OriginalResizeObserver
    }
  })
})

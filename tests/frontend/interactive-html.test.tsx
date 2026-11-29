// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HtmlFence } from '../../apps/desktop/src/components/HtmlFence'
import { MarkdownText, unclosedTrailingFenceStartLine } from '../../apps/desktop/src/components/MarkdownText'
import { InteractiveChatProvider } from '../../apps/desktop/src/components/InteractiveChatContext'
import { INTERACTIVE_PREVIEW_POLICY, interactivePreviewUrl } from '../../packages/core/src/interactive-preview'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('interactive HTML', () => {
  let container: HTMLDivElement
  let root: Root
  beforeEach(() => { sessionStorage.clear(); container = document.createElement('div'); document.body.append(container); root = createRoot(container) })
  afterEach(() => { act(() => root.unmount()); container.remove() })

  it('loads real project previews only on request, preserves the guest on collapse, and stops it explicitly', () => {
    Object.defineProperty(window, 'apex', { configurable: true, value: {} })
    try {
      const render = (url = 'http://127.0.0.1:5173/agents', sessionKey = 'one') => root.render(<InteractiveChatProvider sessionKey={sessionKey} onSendFeedback={async () => {}}><MarkdownText text={'```apex-preview\n' + JSON.stringify({ title: 'Real agents', url }) + '\n```'} /></InteractiveChatProvider>)
      const click = (label: string) => act(() => { [...container.querySelectorAll('button')].find((item) => item.textContent === label)!.click() })
      act(() => render())
      expect(container.querySelector('webview')).toBeNull()
      click('Load preview')
      const guest = container.querySelector('webview')!
      expect(guest.getAttribute('src')).toBe('http://127.0.0.1:5173/agents')
      expect(guest.getAttribute('partition')).toMatch(/^apex-project-preview-/)
      expect(guest.hasAttribute('preload')).toBe(false)
      act(() => guest.dispatchEvent(new Event('did-finish-load')))
      expect(container.textContent).not.toContain('Loading project preview')
      click('Collapse')
      click('Expand')
      click('Enlarge')
      expect(container.querySelector('webview')).toBe(guest)
      click('Reload preview')
      const reloaded = container.querySelector('webview')!
      expect(reloaded).not.toBe(guest)
      expect(reloaded.getAttribute('partition')).not.toBe(guest.getAttribute('partition'))
      act(() => reloaded.dispatchEvent(new Event('did-fail-load')))
      expect(container.textContent).toContain('Check that the project server is running')
      click('Stop preview')
      expect(container.querySelector('webview')).toBeNull()
      click('Load preview')
      act(() => render('http://127.0.0.1:5174/other'))
      expect(container.querySelector('webview')).toBeNull()
      click('Load preview')
      act(() => render('http://127.0.0.1:5174/other', 'two'))
      expect(container.querySelector('webview')).toBeNull()
    } finally { Reflect.deleteProperty(window, 'apex') }
  })

  it('keeps partial and unsafe project fences as source instead of mounting a guest', () => {
    for (const source of ['{', '{"title":"Remote","url":"https://example.com"}']) {
      act(() => root.render(<MarkdownText text={'```apex-preview\n' + source + '\n```'} />))
      expect(container.querySelector('webview')).toBeNull()
      expect(container.querySelector('pre code')?.textContent).toContain(source)
      expect(container.textContent).not.toContain('Load preview')
    }
  })

  it('isolates scripts with a policy before untrusted content', () => {
    act(() => root.render(<HtmlFence source={'</head><script>window.test = 1</script>'} />))
    const frame = container.querySelector('iframe')!
    expect(frame.getAttribute('sandbox')).toBe('')
    const doc = frame.getAttribute('srcdoc')!
    expect(doc.indexOf('Content-Security-Policy')).toBeLessThan(doc.indexOf('</head><script>'))
    expect(INTERACTIVE_PREVIEW_POLICY).toContain("connect-src 'none'")
    expect(INTERACTIVE_PREVIEW_POLICY).toContain('sandbox allow-scripts')
    expect(new URL(interactivePreviewUrl('<script>1</script>')).searchParams.get('html')).toBe('<script>1</script>')
    expect(doc).toContain("form-action 'none'")
  })

  it('uses the dedicated preview protocol in the desktop app', () => {
    Object.defineProperty(window, 'apex', { configurable: true, value: {} })
    try {
      act(() => root.render(<HtmlFence source="<script>1</script>" />))
      const frame = container.querySelector('iframe')!
      expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
      expect(new URL(frame.getAttribute('src')!).searchParams.get('html')).toBe('<script>1</script>')
      expect(frame.hasAttribute('srcdoc')).toBe(false)
    } finally {
      Reflect.deleteProperty(window, 'apex')
    }
  })

  it('keeps a failed draft, sends it on retry, and isolates sessions', async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined)
    const render = (sessionKey: string) => root.render(<InteractiveChatProvider sessionKey={sessionKey} onSendFeedback={send}><HtmlFence source="<button>Blue</button>" /></InteractiveChatProvider>)
    act(() => render('one'))
    const input = container.querySelector('textarea')!
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    act(() => { setter.call(input, 'Choose blue'); input.dispatchEvent(new Event('input', { bubbles: true })) })
    const button = [...container.querySelectorAll('button')].find((item) => item.textContent === 'Send feedback')!
    await act(async () => { button.click() })
    expect(input.value).toBe('Choose blue')
    expect(container.textContent).toContain('Could not send feedback')
    act(() => render('other'))
    expect(container.querySelector('textarea')!.value).toBe('')
    act(() => render('one'))
    expect(container.querySelector('textarea')!.value).toBe('Choose blue')
    const retry = [...container.querySelectorAll('button')].find((item) => item.textContent === 'Send feedback')!
    await act(async () => { retry.click() })
    expect(send).toHaveBeenCalledWith('Choose blue')
    expect(container.textContent).toContain('Sent')
    act(() => render('two'))
    expect(container.querySelector('textarea')!.value).toBe('')
    expect(container.textContent).not.toContain('Sent')
  })

  it('accepts bounded drafts only from its own frame and preserves user edits and failed sends', async () => {
    Object.defineProperty(window, 'apex', { configurable: true, value: {} })
    const send = vi.fn().mockRejectedValue(new Error('offline'))
    try {
      const render = (sessionKey: string) => root.render(<InteractiveChatProvider sessionKey={sessionKey} onSendFeedback={send}><HtmlFence source="<button>Choose</button>" /></InteractiveChatProvider>)
      act(() => render('bridge-one'))
      const frame = container.querySelector('iframe')!.contentWindow!
      const input = container.querySelector('textarea')!
      const offer = (source: Window, text: unknown) => act(() => { window.dispatchEvent(new MessageEvent('message', { source, data: { type: 'apex:feedback', text } })) })
      offer(window, 'Wrong frame')
      offer(frame, 'x'.repeat(4001))
      offer(frame, { invalid: true })
      expect(input.value).toBe('')
      offer(frame, 'Choose blue')
      expect(input.value).toBe('Choose blue')
      expect(send).not.toHaveBeenCalled()
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      act(() => { setter.call(input, 'My own answer'); input.dispatchEvent(new Event('input', { bubbles: true })) })
      offer(frame, 'Replace user text')
      expect(input.value).toBe('My own answer')
      act(() => { setter.call(input, ''); input.dispatchEvent(new Event('input', { bubbles: true })) })
      offer(frame, 'Choose green')
      const button = [...container.querySelectorAll('button')].find((item) => item.textContent === 'Send feedback')!
      await act(async () => { button.click() })
      offer(frame, 'Replace failed draft')
      expect(input.value).toBe('Choose green')
      expect(send).toHaveBeenCalledWith('Choose green')
      act(() => render('bridge-two'))
      offer(frame, 'Late message from previous session')
      expect(container.querySelector('textarea')!.value).toBe('')
    } finally { Reflect.deleteProperty(window, 'apex') }
  })

  it('does not erase a newer saved draft when an earlier send finishes after remounting', async () => {
    let finish!: () => void
    const send = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    const render = (sessionKey: string) => root.render(<InteractiveChatProvider sessionKey={sessionKey} onSendFeedback={send}><HtmlFence source="A preview" /></InteractiveChatProvider>)
    const type = (text: string) => act(() => {
      const input = container.querySelector('textarea')!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => render('returning'))
    type('First answer')
    act(() => { [...container.querySelectorAll('button')].find((item) => item.textContent === 'Send feedback')!.click() })
    act(() => render('elsewhere'))
    act(() => render('returning'))
    type('')
    type('First answer')
    await act(async () => finish())
    act(() => render('elsewhere'))
    act(() => render('returning'))
    expect(container.querySelector('textarea')!.value).toBe('First answer')
  })

  it('holds an unclosed streaming html fence behind a steady skeleton instead of remounting iframes', () => {
    vi.useFakeTimers()
    try {
      const render = (text: string, streaming = true) => root.render(
        <InteractiveChatProvider sessionKey="stream-html" onSendFeedback={async () => {}}>
          <MarkdownText text={text} streaming={streaming} />
        </InteractiveChatProvider>,
      )

      act(() => render('Preview:\n\n```html\n<style>body{background:#141518}</style>\n<div>First'))
      expect(container.querySelector('iframe')).toBeNull()
      const skeleton = container.querySelector('[role="status"]')!
      expect(skeleton).not.toBeNull()
      expect(skeleton.textContent).toContain('Rendering HTML preview')

      act(() => {
        vi.advanceTimersByTime(150)
        render('Preview:\n\n```html\n<style>body{background:#141518}</style>\n<div>First</div>\n<div>Second')
      })
      expect(container.querySelector('iframe')).toBeNull()
      expect(container.querySelector('[role="status"]')).toBe(skeleton)

      act(() => {
        vi.advanceTimersByTime(150)
        render('Preview:\n\n```html\n<style>body{background:#141518}</style>\n<div>First</div>\n<div>Second</div>\n```\n\nDone.')
      })
      const firstFrame = container.querySelector('iframe')!
      expect(firstFrame).not.toBeNull()
      expect(container.querySelector('[role="status"]')).toBeNull()

      // A second unclosed html fence below keeps the first iframe mounted and shows a skeleton for the second.
      act(() => {
        vi.advanceTimersByTime(150)
        render('Preview:\n\n```html\n<style>body{background:#141518}</style>\n<div>First</div>\n<div>Second</div>\n```\n\nSecond:\n\n```html\n<div>Streaming second')
      })
      expect(container.querySelectorAll('iframe')).toHaveLength(1)
      expect(container.querySelector('iframe')).toBe(firstFrame)
      expect(container.querySelector('[role="status"]')?.textContent).toContain('Rendering HTML preview')
    } finally {
      vi.useRealTimers()
    }
  })

  it('tracks unclosed trailing fences accurately across closed and open blocks', () => {
    expect(unclosedTrailingFenceStartLine('Plain text')).toBeNull()
    expect(unclosedTrailingFenceStartLine('```html\n<div>ok</div>\n```')).toBeNull()
    expect(unclosedTrailingFenceStartLine('Intro\n\n```html\n<div>partial')).toBe(3)
    expect(unclosedTrailingFenceStartLine('```html\n<div>a</div>\n```\n\n```html\n<div>b')).toBe(5)
  })
})


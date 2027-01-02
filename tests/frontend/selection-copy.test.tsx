// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ContextExcerpt } from '../../apps/desktop/src/components/ContextExcerpt'
import { SessionPeekPanel } from '../../apps/desktop/src/components/right-dock/SessionPeekPanel'
import { TaskWorkflowContext, type TaskWorkflowContextValue } from '../../apps/desktop/src/lib/task-context'
import type { SessionRecord } from '../../apps/desktop/src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
const writeText = vi.fn<(text: string) => Promise<void>>()
const execCommand = vi.fn<(command: string) => boolean>()
const originals = [
  [navigator, 'clipboard', Object.getOwnPropertyDescriptor(navigator, 'clipboard')],
  [document, 'execCommand', Object.getOwnPropertyDescriptor(document, 'execCommand')],
  [Range.prototype, 'getBoundingClientRect', Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect')],
] as const

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  writeText.mockReset().mockResolvedValue(undefined)
  execCommand.mockReset().mockReturnValue(false)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand })
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  window.getSelection()?.removeAllRanges()
  for (const [target, key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(target, key, descriptor)
    else Reflect.deleteProperty(target, key)
  }
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const button = (label: string) => [...container.querySelectorAll('button')].find((item) => item.textContent?.trim() === label)

async function select(element: Element, start: number, end: number) {
  const node = element.firstChild!
  await act(async () => {
    window.getSelection()!.setBaseAndExtent(node, start, node, end)
    element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  })
}

async function click(label: string) {
  await act(async () => {
    button(label)!.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

async function renderExcerpt(overrides: Partial<TaskWorkflowContextValue> = {}) {
  const workflow = { sessionFile: '/main.jsonl', isSide: false, pending: false, attach: vi.fn(), bringBack: vi.fn(), startNewSession: vi.fn(), ...overrides } as unknown as TaskWorkflowContextValue
  await act(async () => root.render(
    <TaskWorkflowContext.Provider value={workflow}>
      <ContextExcerpt source="Assistant narrative" text="Only selected answer"><p>Only selected answer</p></ContextExcerpt>
    </TaskWorkflowContext.Provider>,
  ))
  return container.querySelector('p')!
}

describe('ContextExcerpt Copy', () => {
  it('copies only the selected text, keeps the selection and resets its feedback', async () => {
    await select(await renderExcerpt(), 5, 13)
    const mouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    await act(async () => { button('Copy')!.dispatchEvent(mouseDown) })
    expect(mouseDown.defaultPrevented).toBe(true)

    vi.useFakeTimers()
    await act(async () => {
      button('Copy')!.click()
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(writeText.mock.calls).toEqual([['selected']])
    expect(button('Copied')).toBeDefined()
    expect(window.getSelection()!.toString()).toBe('selected')
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500) })
    expect(button('Copy')).toBeDefined()
  })

  it('keeps the toolbar and selection when the clipboard fallback takes the selection', async () => {
    writeText.mockRejectedValue(new Error('Write permission denied'))
    let fallbackText = ''
    execCommand.mockImplementation(() => {
      fallbackText = document.querySelector<HTMLTextAreaElement>('body > textarea[readonly]')!.value
      window.getSelection()!.removeAllRanges()
      return true
    })
    await select(await renderExcerpt(), 5, 13)
    await click('Copy')
    expect(fallbackText).toBe('selected')
    expect(window.getSelection()!.toString()).toBe('selected')
    expect(button('Copied')).toBeDefined()
  })

  it('reports a failed copy and allows a retry', async () => {
    writeText.mockRejectedValueOnce(new Error('Write permission denied'))
    await select(await renderExcerpt(), 5, 13)
    await click('Copy')
    expect(button('Failed')?.getAttribute('aria-label')).toBe('Copy failed')
    await click('Failed')
    expect(button('Copied')).toBeDefined()
  })

  it.each([[false, 300], [true, 205]])('clamps the floating toolbar inside the excerpt (side: %s)', async (isSide, left) => {
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect(560, 100, 40, 16) })
    const paragraph = await renderExcerpt({ isSide })
    vi.spyOn(container.querySelector('.context-excerpt')!, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 200))
    await select(paragraph, 5, 13)
    const toolbar = container.querySelector<HTMLElement>('[role="toolbar"][aria-label="Selection actions"]')!
    expect(toolbar.textContent).toContain('Copy')
    expect(toolbar.style.left).toBe(`${left}px`)
  })
})

describe('SessionPeekPanel Copy', () => {
  const session: SessionRecord = { id: 'peek', harness: 'pi', filePath: '/peek.jsonl', projectPath: '/repo', title: 'Peeked', createdAt: '2026-01-01', updatedAt: '2026-01-01', status: 'idle', depth: 0, preview: 'Peeked preview text' }

  it.each([true, false])('copies peeked text (quoting available: %s)', async (canQuote) => {
    await act(async () => root.render(
      <SessionPeekPanel instant session={session} messages={[]} loading={false} onSwapToMain={vi.fn()} onQuoteToMain={canQuote ? vi.fn() : undefined} onClose={vi.fn()} />,
    ))
    const preview = [...container.querySelectorAll('span')].find((item) => item.textContent === session.preview)!
    await select(preview, 7, 14)
    expect(Boolean(button('Quote to Main'))).toBe(canQuote)
    await click('Copy')
    expect(writeText.mock.calls).toEqual([['preview']])
    expect(button('Copied')).toBeDefined()
  })
})

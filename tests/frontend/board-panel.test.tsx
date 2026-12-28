// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SpecialistsPanel } from '@/components/inspector/SpecialistsPanel'
import type { BoardItem, BoardPost, BoardUpdate } from '@/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let container: HTMLDivElement
let notify: () => void
const unsubscribe = vi.fn()
const board = { id: 'board', scope: 'session', scopeKey: 'thread', name: 'default' }
let items: BoardItem[]
const api = {
  list: vi.fn(async () => [board]),
  get: vi.fn(async () => ({ board, items })),
  ensure: vi.fn(async () => board),
  onChanged: vi.fn((listener: () => void) => {
    notify = listener
    return unsubscribe
  }),
  update: vi.fn(async (input: BoardUpdate) => {
    items = items.map((item) => (item.id === input.itemId ? { ...item, status: input.status, claimedByRole: null } : item))
    notify()
  }),
  post: vi.fn(async (input: BoardPost) => {
    items = [...items, { ...items[0], ...input, id: 'new', status: 'open' }]
    notify()
  }),
  removeItem: vi.fn(async (id: string) => {
    items = items.filter((i) => i.id !== id)
    notify()
  }),
}
const click = async (selector: string) =>
  act(async () => {
    const button = container.querySelector<HTMLButtonElement>(selector)
    expect(button, selector).toBeTruthy()
    button!.click()
  })
const action = async (label: string) =>
  act(async () => {
    const button = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === label)
    expect(button, label).toBeTruthy()
    button!.click()
  })
const render = async (sessionKey = 'thread') => act(async () => root.render(<SpecialistsPanel sessionKey={sessionKey} cwd="/repo" messages={[]} selectedId={null} onSelect={vi.fn()} />))

beforeEach(async () => {
  items = [
    {
      id: 'job',
      boardId: 'board',
      title: 'Verify login',
      kind: 'task',
      body: 'Run tests',
      status: 'claimed',
      claimedByRole: 'Reviewer',
      claimedByRuntime: 'worker',
      createdBy: 'user',
      createdAt: '',
      updatedAt: '',
    },
  ]
  vi.stubGlobal('apex', { boards: api })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await render()
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('keeps Workers selected by default, then releases, completes and reopens tasks', async () => {
  expect(container.querySelector('[data-value="workers"]')?.getAttribute('aria-checked')).toBe('true')
  expect(container.querySelector('[data-value="board"]')?.textContent).toContain('1')
  await click('[data-value="board"]')
  expect(container.textContent).toContain('Claimed by Reviewer')
  await action('Release')
  expect(api.update).toHaveBeenCalledWith({ itemId: 'job', status: 'open' })
  await action('Mark done')
  expect(container.textContent).toContain('Done')
  await action('Reopen')
  expect(container.textContent).toContain('Open')
  await click('[aria-label="Delete Verify login"]')
  expect(api.removeItem).toHaveBeenCalledWith('job')
  expect(container.textContent).toContain('No items yet')
})

it('retains the current task and allows retry after an update fails', async () => {
  await click('[data-value="board"]')
  api.update.mockRejectedValueOnce(new Error('Update failed'))
  await action('Mark done')
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Update failed')
  expect(container.textContent).toContain('Claimed by Reviewer')
  await action('Mark done')
  expect(container.querySelector('[role="alert"]')).toBeNull()
  expect(container.textContent).toContain('Done')
})

it('selects the right scope and refreshes live changes without losing the draft', async () => {
  await click('[data-value="board"]')
  await click('[data-value="project"]')
  expect(api.list).toHaveBeenLastCalledWith({ scope: 'project', scopeKey: '/repo' })
  await click('[data-value="global"]')
  await click('[data-value="note"]')
  const input = container.querySelector('input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Readme')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  items = [{ ...items[0], status: 'blocked' }]
  await act(async () => notify())
  expect(container.textContent).toContain('Blocked')
  await action('Add note')
  expect(api.ensure).toHaveBeenCalledWith({ scope: 'global', scopeKey: 'global' })
  expect(api.post).toHaveBeenCalledWith({ boardId: 'board', title: 'Readme', kind: 'note', body: '' })
  expect(container.querySelectorAll('article')).toHaveLength(2)
  await render('another')
  expect(unsubscribe).toHaveBeenCalled()
  expect(api.list).toHaveBeenLastCalledWith({ scope: 'session', scopeKey: 'another' })
})

// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { ChangesPanel } from '../../apps/desktop/src/components/inspector/ChangesPanel'
import { TaskWorkflowContext, type TaskWorkflowContextValue } from '../../apps/desktop/src/lib/task-context'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let host: HTMLDivElement
const file = (path: string) => ({ path, status: 'M', staged: false, additions: 1, deletions: 1 })
const text = '@@ -15 +22 @@\n-old value\n+new value'
const attach = vi.fn()
const openExternal = vi.fn()
const refresh = vi.fn()
const git = {
  diff: vi.fn(async () => ({ text })),
  branchDiff: vi.fn(async () => ({ baseRef: 'main', files: [file('branch.ts')], diff: text })),
  commits: vi.fn(async () => [{ sha: 'abcdef123', shortSha: 'abcdef1', subject: 'Latest', filesChanged: 1, author: 'Reviewer' }]),
  commitDiff: vi.fn(async () => ({ files: [file('commit.ts')], text })),
  push: vi.fn(async () => ({ ok: true })),
  prStatus: vi.fn(async () => ({ available: true, authenticated: true })),
  createPr: vi.fn(async () => ({ available: true, authenticated: true, pr: { number: 5, url: 'https://github.com/a/b/pull/5' } })),
}
beforeEach(async () => {
  vi.clearAllMocks()
  vi.stubGlobal('apex', { git, app: { openExternal } })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const workflow = { sessionFile: '/session', attach } as unknown as TaskWorkflowContextValue
  await act(async () => root.render(<TaskWorkflowContext.Provider value={workflow}>
    <ChangesPanel cwd="/repo" git={{ isRepo: true, files: [file('one.ts'), file('two.ts')], ahead: 2 }} onRefreshGit={refresh} />
  </TaskWorkflowContext.Provider>))
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})
function click(label: string) {
  const button = [...document.querySelectorAll('button')].find(node => node.textContent?.trim() === label || node.getAttribute('aria-label') === label || node.title === label)
  if (!button) throw new Error('Missing ' + label + ' in ' + document.body.textContent)
  return act(async () => button.click())
}
function enter(selector: string, value: string) {
  const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!
  return act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('reviews branch and commit files without offering stage or undo', async () => {
  await click('Branch')
  expect(git.branchDiff).toHaveBeenCalledWith('/repo', 'branch.ts')
  expect(host.textContent).toContain('Compared with main')
  expect(host.textContent).not.toContain('Undo changes')
  await click('Commits')
  expect(git.commitDiff).toHaveBeenCalledWith('/repo', 'abcdef123', 'commit.ts')
  expect(host.textContent).toContain('Latest')
  await click('Unstaged')
  expect(host.textContent).toContain('Stage all')
})

it('focuses find, highlights matches, steps forward and backward, then closes', async () => {
  const pane = host.querySelector<HTMLElement>('.diff-pane')!
  function key(key: string, shiftKey = false) {
    return act(async () => { (pane.querySelector('[role="search"] input') ?? pane).dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: key === 'f', shiftKey, bubbles: true })) })
  }
  await key('f')
  await enter('[role="search"] input', 'VALUE')
  expect(host.textContent).toContain('1 of 2')
  expect(pane.querySelector('[data-find-active]')?.textContent).toBe('value')
  const scroll = vi.fn()
  const next = pane.querySelectorAll('mark')[1]
  Object.defineProperty(next, 'scrollIntoView', { value: scroll })
  await key('Enter')
  expect(scroll).toHaveBeenCalledWith({ block: 'center', inline: 'nearest' })
  expect(host.textContent).toContain('2 of 2')
  await key('Enter', true)
  expect(host.textContent).toContain('1 of 2')
  await key('Escape')
  expect(pane.querySelector('[role="search"]')).toBeNull()
  await click('Find in diff')
  expect(pane.querySelector('[role="search"]')).toBeTruthy()
})

it('keeps the query without stealing focus from a selected file while its diff loads', async () => {
  await click('Find in diff')
  const field = host.querySelector<HTMLInputElement>('[role="search"] input')!
  await enter('[role="search"] input', 'value')
  let resolve!: (value: { text: string }) => void
  git.diff.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  const second = host.querySelector<HTMLElement>('[title="two.ts"]')!.closest('button')!
  await act(async () => {
    second.focus()
    second.click()
  })
  expect(host.querySelector('.diff-loading')).toBeTruthy()
  expect(host.contains(field)).toBe(true)
  await act(async () => resolve({ text: '@@ -1 +1 @@\n-old\n+new value' }))
  expect(document.activeElement).toBe(second)
  expect(field.value).toBe('value')
  expect(host.querySelector('[role="search"] output')?.textContent).toBe('1 of 1')
  await click('Find in diff')
  expect(document.activeElement).toBe(field)
})

it('batches line and hunk evidence from two files into one Composer attachment', async () => {
  await click('Comment on line 22')
  await enter('textarea', 'First note')
  await click('Add comment')
  await act(async () => host.querySelector<HTMLElement>('[title="two.ts"]')!.click())
  await click('Comment on hunk -15 +22')
  await enter('textarea', 'Second note')
  await click('Add comment')
  expect(host.textContent).toContain('2 comments')
  await click('Send review to agent')
  expect(attach).toHaveBeenCalledTimes(1)
  expect(attach.mock.calls[0][0]).toMatchObject({ sessionFile: '/session', text: expect.stringMatching(/one.ts.*line 22.*new value.*First note.*two.ts.*@@ -15 \+22 @@.*Second note/s) })
})

it('opens an existing PR and reports unavailable GitHub CLI without opening the form', async () => {
  const url = 'https://github.com/a/b/pull/8'
  const existing = { available: true, authenticated: true, pr: { url, number: 8 } }
  git.prStatus.mockResolvedValueOnce(existing)
  await click('PR')
  expect(openExternal).toHaveBeenCalledWith(url)
  expect(document.body.textContent).not.toContain('Create pull request')
  const unavailable = { available: false, authenticated: false, error: 'Install gh' }
  git.prStatus.mockResolvedValueOnce(unavailable)
  await click('PR #8')
  expect(document.body.textContent).toContain('Install gh')
  expect(git.createPr).not.toHaveBeenCalled()
})

it('pushes, refreshes and creates a PR from the modal', async () => {
  await click('Push ↑2')
  expect(git.push).toHaveBeenCalledWith('/repo')
  expect(refresh).toHaveBeenCalledOnce()
  await click('PR')
  expect(document.body.textContent).toContain('Create pull request')
  await enter('[role="dialog"] input', 'Review changes')
  await click('Create PR')
  expect(git.createPr).toHaveBeenCalledWith('/repo', { title: 'Review changes', body: '', draft: false })
  expect(openExternal).toHaveBeenCalledWith('https://github.com/a/b/pull/5')
})

// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ChangesPanel } from '../../apps/desktop/src/components/inspector/ChangesPanel'
import { EditDiff, type DiffLine } from '../../apps/desktop/src/components/transcript/edit-diff'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

function button(label: string) {
  const found = [...host.querySelectorAll('button')].find((item) => item.textContent === label)
  if (!found) throw new Error(`Missing button: ${label}`)
  return found
}

const click = (label: string) => act(() => button(label).click())
const marks = () => [...host.querySelectorAll('mark')].map((item) => item.textContent)

it('keeps the paired edit visible across the split preview boundary and restores the compact view', async () => {
  const diff: DiffLine[] = [
    ...Array.from({ length: 9 }, (_, n) => ({ kind: 'context' as const, text: `context ${n}` })),
    { kind: 'remove', text: 'return oldName;' }, { kind: 'add', text: 'return newName;' },
    { kind: 'gap', text: '⋯' }, { kind: 'add', text: 'last line' },
  ]
  await act(() => root.render(<EditDiff diff={diff} />))
  expect(host.querySelector('[role="radiogroup"][aria-label="Diff view mode"]')).not.toBeNull()
  expect(button('Unified').getAttribute('aria-checked')).toBe('true')
  expect(marks()).toEqual(['oldName'])
  await click('Split')
  expect(button('Split').getAttribute('aria-checked')).toBe('true')
  expect(marks()).toEqual(['oldName', 'newName'])
  await click('Show all 13 diff lines ▸')
  expect(host.querySelectorAll('.is-gap')).toHaveLength(1)
  expect(host.textContent).toContain('last line')
  await click('Unified')
  expect(marks()).toEqual(['oldName', 'newName'])
  await click('Show fewer lines')
  expect(host.textContent).not.toContain('last line')
  expect(host.querySelectorAll('.activity-edit-diff__line')).toHaveLength(10)
})

it('retains raw patch coordinates in unified view and pairs source line numbers in split view', async () => {
  const text = ['diff --git a/a.ts b/a.ts', '--- a/a.ts', '+++ b/a.ts', '@@ -20,2 +40,3 @@',
    ' context', '-const path = before;', '\\ No newline at end of file', '+const path = after;', '+added only', '\\ No newline at end of file'].join('\r\n')
  vi.stubGlobal('apex', { git: { diff: vi.fn(async () => ({ text })) } })
  await act(async () => root.render(<ChangesPanel cwd="/repo" git={{ isRepo: true, files: [
    { path: 'a.ts', status: 'M', additions: 2, deletions: 1, staged: false },
  ] }} onRefreshGit={() => {}} />))
  const patch = () => host.querySelector('.diff-view')
  expect(patch()?.querySelectorAll('[data-context-line-kind="diff display lines"]')).toHaveLength(10)
  expect(patch()?.querySelector('[data-context-line="6"].diff-line--remove code')?.textContent).toBe('-const path = before;')
  expect(marks()).toEqual(['before', 'after'])
  await click('Split')
  expect(patch()?.classList.contains('diff-view--split')).toBe(true)
  expect(patch()?.querySelector('.diff-line--hunk code')?.textContent).toBe('@@ -20,2 +40,3 @@')
  expect([...host.querySelectorAll('.diff-line--remove i, .diff-line--add i')].map((i) => i.textContent)).toEqual(['21', '41', '42'])
  expect(patch()?.querySelector('.diff-line--remove')?.nextElementSibling?.querySelector('mark')?.textContent).toBe('after')
  expect(patch()?.querySelector('[aria-hidden="true"]')?.nextElementSibling?.textContent).toContain('added only')
  expect(marks()).toEqual(['before', 'after'])
  await click('Unified')
  expect(patch()?.querySelector('[data-context-line="10"] code')?.textContent).toBe('\\ No newline at end of file')
})

// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ScheduledPage } from '../../apps/desktop/src/pages/ScheduledPage'
import type { AutomationScheduleRecord } from '../../apps/desktop/src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const schedule: AutomationScheduleRecord = {
  schemaVersion: 1, id: 'schedule', harness: 'pi', revision: 1, title: 'Triage', prompt: 'Review issues',
  target: { kind: 'project', projectId: 'sample' },
  timing: { kind: 'once', at: '2030-01-01T00:00:00Z' },
  execution: { model: 'auto', thinking: 'auto', speed: 'normal' },
  status: 'active', createdBy: 'user', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', runs: [],
}
const onDelete = vi.fn(async (_id: string) => {})
let container: HTMLDivElement
let root: Root

beforeEach(async () => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  onDelete.mockClear()
  await act(async () => root.render(
    <ScheduledPage harness="pi" schedules={[schedule]} projects={[]} sessions={[]} models={[]} lastSelectedModel=""
      onCreate={vi.fn()} onUpdate={vi.fn()} onPause={vi.fn()} onResume={vi.fn()} onDelete={onDelete}
      onRunNow={vi.fn()} onOpenSession={vi.fn()} onPreview={async timing => ({ timing, occurrences: [] })} />,
  ))
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

async function click(label: string) {
  const button = [...document.querySelectorAll('button')].find(item =>
    item.getAttribute('aria-label') === label || item.textContent?.trim() === label)
  if (!button) throw new Error(`Missing ${label}`)
  await act(async () => button.click())
}

it('keeps the draft mounted until the user confirms discarding it', async () => {
  await click('New schedule')
  const title = document.querySelector<HTMLInputElement>('dialog input[type="text"]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, 'Unfinished')
    title.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await click('Cancel')
  expect(document.querySelectorAll('dialog[open]')).toHaveLength(2)
  await click('Keep editing')
  expect(document.querySelector('dialog input[type="text"]')).toBe(title)
  expect(title.value).toBe('Unfinished')
  await click('Cancel')
  await click('Discard changes')
  expect(document.querySelector('dialog[open]')).toBeNull()
})

it('requires explicit confirmation before deleting the named schedule', async () => {
  await click('Open Triage')
  await click('Delete')
  expect(document.querySelector('dialog h2')?.textContent).toContain('Triage')
  await click('Cancel')
  expect(onDelete).not.toHaveBeenCalled()
  await click('Delete')
  await click('Delete schedule')
  expect(onDelete).toHaveBeenCalledExactlyOnceWith(schedule.id)
  expect(document.querySelector('dialog[open]')).toBeNull()
})

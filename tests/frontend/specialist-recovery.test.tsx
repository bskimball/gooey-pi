// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SidebarSubagents } from '@/components/SidebarSubagents'
import { SpecialistsPanel } from '@/components/inspector/SpecialistsPanel'
import { extractPiSessionWidgets } from '@/components/inspector/session-summary'
import { collapsedFinishedCapacity, SummaryAgentsSection } from '@/components/inspector/SummaryAgentsSection'
import { FailureDismissals } from '@/hooks/useDismissedFailures'
import type { ApexModelDescriptor, SessionRecord, SpecialistRosterEntry, TranscriptMessage } from '@/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const parent = 'native://codex/parent'
const request = { taskId: 'ntask_one', parentSessionFile: parent }
const failure: SpecialistRosterEntry = {
  id: 'launch', taskId: request.taskId, agent: 'Researcher', mission: 'Check results',
  status: 'error', activity: 'Provider offline', model: 'codex/a', nativeConfirmed: true,
  lastActivityAt: Date.now() - 120_000, sessionFile: 'native://codex/agent',
}
const messages: TranscriptMessage[] = [{
  id: 'm', role: 'assistant', parts: [
    { type: 'toolCall', id: failure.id, name: 'apex_delegate_task', args: { role: failure.agent, task: failure.mission } },
    { type: 'toolResult', name: 'apex_delegate_task', text: JSON.stringify({ taskId: request.taskId, status: 'running', childThreadFile: failure.sessionFile }) },
  ],
}]
const models: ApexModelDescriptor[] = ['a', 'b', 'c', 'd'].map((id) => ({
  key: 'codex/' + id, provider: 'codex', id, name: 'Model ' + id, reasoning: true, input: ['text'],
  availableThinkingLevels: ['high'], contextWindow: 100, maxTokens: 20, available: id !== 'c', enabled: id !== 'd', fastModeSupported: false,
}))
let root: Root
let container: HTMLDivElement
const onSelect = vi.fn()
const cancelNativeTask = vi.fn(async () => {})
const retryNativeTask = vi.fn(async () => ({ taskId: 'ntask_two' }))
const refreshNativeTask = vi.fn(async () => ({ confirmed: false }))
beforeEach(() => {
  vi.clearAllMocks()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  vi.stubGlobal('apex', { specialists: { retryNativeTask, cancelNativeTask, refreshNativeTask } })
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

function button(label: string) {
  return [...container.querySelectorAll('button')].find((node) => node.textContent === label)
}

const click = (label: string) => act(async () => button(label)!.click())

it('keeps a failure outside Finished and shares session-scoped dismissals with the background sidebar', async () => {
  const render = (filePath: string, entries: SpecialistRosterEntry[], loading = false) => act(async () => root.render(
    <FailureDismissals>
      <SummaryAgentsSection sessionKey={filePath} loading={loading} specialists={entries} onOpenSpecialist={onSelect} />
      <SidebarSubagents session={{ filePath, title: 'Parent' } as SessionRecord} specialists={entries} selected={false} onOpen={vi.fn()} />
    </FailureDismissals>,
  ))
  const roster = [failure, { ...failure, id: 'done', agent: 'Writer', taskId: 'other', status: 'done' as const }]
  await render(parent, roster)
  expect(container.querySelector('[aria-expanded="false"]')?.textContent).toContain('Finished')
  expect(container.querySelector('[aria-label="Finished agents"]')?.children).toHaveLength(1)
  const failed = container.querySelector('[aria-label="Failed agents"]')!
  expect(failed.textContent).toContain('Provider offline')
  expect(failed.querySelector('time')?.dateTime).toBe(new Date(failure.lastActivityAt!).toISOString())
  expect(container.textContent).toContain('1 failed')
  await act(async () => failed.querySelector('button')!.click())
  expect(onSelect).toHaveBeenCalledWith('launch')
  await click('Retry')
  expect(retryNativeTask).toHaveBeenCalledWith(request)
  expect(container.querySelector('.session-subagent.is-error')).toBeTruthy()
  await click('Dismiss')
  expect(container.querySelector('[aria-label="Failed agents"]')).toBeNull()
  expect(container.querySelector('[aria-label="Finished agents"]')?.children).toHaveLength(2)
  expect(container.querySelector('.session-subagent.is-error')).toBeNull()
  await render('native://codex/other', roster)
  expect(button('Dismiss')).toBeTruthy()
  // Switching back while the transcript is still loading must not wipe the dismissal.
  await render(parent, [], true)
  await render(parent, roster, false)
  expect(button('Dismiss')).toBeUndefined()
  await render(parent, [], false)
  await render(parent, roster, false)
  expect(button('Dismiss')).toBeTruthy()
})

it('offers only Dismiss for non-native and unavailable assignments', async () => {
  await act(async () => root.render(<SummaryAgentsSection sessionKey={parent} onOpenSpecialist={onSelect}
    specialists={[{ ...failure, nativeConfirmed: false }, { ...failure, id: 'pi', taskId: 'task_1', sessionFile: undefined, nativeConfirmed: undefined }]} />))
  expect(button('Retry')).toBeUndefined()
  expect(button('Dismiss')).toBeTruthy()
})

function panel(entries: SpecialistRosterEntry[], selectedId = failure.id) {
  return act(async () => root.render(<SpecialistsPanel messages={messages} sessionKey={parent} trackedSpecialists={entries}
    selectedId={selectedId} models={models} onSelect={onSelect} />))
}

it('checks a quiet runtime without inferring death, then stops it and retries the stopped assignment', async () => {
  const running = { ...failure, status: 'running' as const, lastActivityAt: Date.now() - 86_400_000, activity: undefined }
  await panel([running])
  expect(container.textContent).toContain('Last activity')
  expect(container.textContent).not.toContain('Status unconfirmed')
  await click('Refresh status')
  expect(refreshNativeTask).toHaveBeenCalledWith(request)
  expect(container.textContent).toContain('Status unconfirmed')
  expect(button('Retry')).toBeUndefined()
  refreshNativeTask.mockResolvedValueOnce({ confirmed: true })
  await click('Refresh status')
  expect(container.textContent).not.toContain('Status unconfirmed')
  await click('Stop')
  expect(cancelNativeTask).toHaveBeenCalledWith(request)
  await panel([{ ...running, status: 'stopped' }])
  expect(button('Stop')).toBeUndefined()
  await click('Retry')
  expect(retryNativeTask).toHaveBeenCalledWith(request)
  expect(onSelect).toHaveBeenCalledWith('ntask_two')
})

it('shows unconfirmed saved work immediately and retains failure evidence from a later wait receipt', async () => {
  await panel([{ ...failure, nativeConfirmed: false, status: 'running' }])
  expect(container.textContent).toContain('Status unconfirmed')
  expect(button('Refresh status')).toBeTruthy()
  const completedAt = Date.now() - 60_000
  const widgets = extractPiSessionWidgets([...messages, {
    id: 'later', role: 'assistant', parts: [
      { type: 'toolCall', name: 'apex_task_wait', args: { taskId: request.taskId } },
      { type: 'toolResult', name: 'apex_task_wait', completedAt, text: JSON.stringify({ taskId: request.taskId, status: 'failed', error: 'Timeout' }) },
    ],
  }])
  expect(widgets.specialists[0]).toMatchObject({ status: 'error', activity: 'Timeout', lastActivityAt: completedAt })
})

it('offers live alternatives, selects the fresh retry and retains its parent link without a new transcript receipt', async () => {
  await panel([failure])
  expect(container.textContent).toContain('Provider offline')
  await click('Retry with…')
  const choices = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  expect(choices).toHaveLength(1)
  expect(choices[0].textContent).toContain('Model b')
  await act(async () => choices[0].click())
  expect(retryNativeTask).toHaveBeenCalledWith({ ...request, modelOverride: 'codex/b' })
  expect(onSelect).toHaveBeenCalledWith('ntask_two')
  await panel([{ ...failure, retriedBy: 'ntask_two' }, {
    ...failure, id: 'ntask_two', taskId: 'ntask_two', retryOf: failure.taskId, status: 'running', model: 'codex/b', activity: undefined,
  }], 'ntask_two')
  expect(container.textContent).toContain('Retry of ntask_one')
  expect(button('Stop')).toBeTruthy()
})

it('blocks repeated commands during a pending retry and allows recovery after rejection', async () => {
  let reject!: (cause: Error) => void
  retryNativeTask.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
  await panel([failure])
  await click('Retry')
  await click('Retry')
  expect(retryNativeTask).toHaveBeenCalledTimes(1)
  await act(async () => reject(new Error('Provider unavailable')))
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Provider unavailable')
  await click('Retry')
  expect(retryNativeTask).toHaveBeenCalledTimes(2)
  expect(container.querySelector('[role="alert"]')).toBeNull()
})

it('sizes the collapsed finished strip to fit available width and keeps token icons neutral inside status circles', async () => {
  expect(collapsedFinishedCapacity(0, 10)).toBe(8)
  expect(collapsedFinishedCapacity(120, 5)).toBe(5)
  expect(collapsedFinishedCapacity(120, 8)).toBe(4)
  expect(collapsedFinishedCapacity(300, 10)).toBe(8)
  await act(async () => root.render(
    <SummaryAgentsSection
      sessionKey={parent}
      specialists={[{ ...failure, id: 'done-1', status: 'done' }, { ...failure, id: 'done-2', status: 'done' }]}
      onOpenSpecialist={onSelect}
    />,
  ))
  const token = container.querySelector<HTMLElement>('.summary-agent-token.is-done')!
  expect(token).toBeTruthy()
  const iconWrap = token.firstElementChild as HTMLElement
  expect(iconWrap.dataset.tone).toBe('neutral')
  await act(async () => root.render(
    <SummaryAgentsSection
      sessionKey={parent}
      specialists={[
        { ...failure, id: 'run-1', status: 'running' },
        { ...failure, id: 'wait-1', status: 'waiting' },
        { ...failure, id: 'done-1', status: 'done' },
      ]}
      onOpenSpecialist={onSelect}
    />,
  ))
  const runningToken = container.querySelector<HTMLElement>('.summary-agent-list .summary-agent-token.is-running')!
  const waitingToken = container.querySelector<HTMLElement>('.summary-agent-list .summary-agent-token.is-waiting')!
  const doneToken = container.querySelector<HTMLElement>('.summary-agent-token.is-done')!
  expect(runningToken).toBeTruthy()
  expect(waitingToken).toBeTruthy()
  expect(doneToken).toBeTruthy()
  expect((runningToken.firstElementChild as HTMLElement).dataset.tone).toBe('neutral')
  expect((waitingToken.firstElementChild as HTMLElement).dataset.tone).toBe('neutral')
  expect((doneToken.firstElementChild as HTMLElement).dataset.tone).toBe('neutral')
  expect(runningToken.className).not.toBe(doneToken.className)
  expect(waitingToken.className).not.toBe(doneToken.className)
})

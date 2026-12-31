// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as contentMotion from '@/components/ContentMotion'
import { NativeSubAgentComposer } from '@/components/inspector/NativeSubAgentComposer'
import { SpecialistsPanel } from '@/components/inspector/SpecialistsPanel'
import { SummaryAgentsSection } from '@/components/inspector/SummaryAgentsSection'
import { SummaryPlan } from '@/components/inspector/SummaryPlan'
import { extractPiSessionWidgets } from '@/components/inspector/session-summary'
import type { TranscriptMessage } from '@/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const messages: TranscriptMessage[] = [{
  id: 'parent',
  role: 'assistant',
  parts: [
    { type: 'toolCall', name: 'task_start', args: { agent: 'Explorer', prompt: 'Trace saved sessions' } },
    { type: 'toolResult', name: 'task_start', text: 'started task_1', details: { worker: { model: 'codex/astra' } } },
    { type: 'toolCall', name: 'task_start', args: { agent: 'Reviewer', prompt: 'Confirm export format' } },
    { type: 'toolResult', name: 'task_start', text: 'started task_2', details: {
      worker: { sessionFile: 'native://claude/review', waiting_ui_requests: [{ id: 'question' }] },
    } },
  ],
}]

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

it('limits running effects to the tab engine and name and preserves the status and task labels', async () => {
  const instant = vi.spyOn(contentMotion, 'useInstantMotion').mockReturnValue(false)
  const render = () => act(async () => root.render(<SpecialistsPanel messages={messages} selectedId="task_1" onSelect={vi.fn()} />))
  await render()
  const running = container.querySelector<HTMLButtonElement>('[role="tab"].is-running')!
  const waiting = container.querySelector<HTMLButtonElement>('[role="tab"].is-waiting')!
  expect(running.title).toBe('Trace saved sessions · astra · Reported running')
  expect(waiting.getAttribute('aria-label')).toContain('Waiting for input. Confirm export format')
  expect(container.querySelector('.run-state')?.textContent).toBe('Reported running')
  expect(container.querySelector('.specialist-turn__working')?.textContent).toBe('Awaiting a recorded update…')
  expect(container.querySelector('.status-mark')).toBeNull()
  const logo = running.querySelector('svg')!.parentElement!
  const name = running.querySelector('strong')!
  const glow = logo.className
  const shimmer = name.className
  const waitingLogo = waiting.querySelector('svg')!.parentElement!
  const waitingTone = waitingLogo.className
  instant.mockReturnValue(true)
  await render()
  expect(logo.className).not.toBe(glow)
  expect(name.className).not.toBe(shimmer)
  expect(waitingLogo.className).toBe(waitingTone)
  expect(logo.className).not.toBe(waitingTone)
})

it('keeps keyboard focus on the intended agent while an earlier pill exits', async () => {
  vi.spyOn(contentMotion, 'useInstantMotion').mockReturnValue(false)
  const onSelect = vi.fn()
  const observer: TranscriptMessage = { id: 'other', role: 'assistant', parts: [
    { type: 'toolCall', name: 'task_start', args: { agent: 'Observer', prompt: 'Check the layout' } },
    { type: 'toolResult', name: 'task_start', text: 'started task_3' },
  ] }
  const render = (parts: TranscriptMessage['parts']) => act(() => root.render(
    <SpecialistsPanel messages={[{ ...messages[0], parts }, observer]} selectedId="task_1" onSelect={onSelect} />,
  ))
  render(messages[0].parts)
  const removed = container.querySelector<HTMLButtonElement>('[role="tab"].is-waiting')!
  const active = container.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')!
  const last = container.querySelector<HTMLButtonElement>('[role="tab"][aria-label^="Observer"]')!
  render(messages[0].parts.slice(0, 2))
  expect(removed.getAttribute('aria-hidden')).toBe('true')
  expect(removed.tabIndex).toBe(-1)
  act(() => { active.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
  expect(document.activeElement).toBe(last)
  expect(onSelect).toHaveBeenCalledWith(last.dataset.specialistPill)
})

it('does not refresh the next agent when an earlier send finishes', async () => {
  let complete!: (result: { ok: boolean; status: string }) => void
  const dispatch = vi.fn(() => new Promise<{ ok: boolean; status: string }>(done => { complete = done }))
  const onSent = vi.fn()
  const render = (id: string) => act(async () => root.render(
    <NativeSubAgentComposer taskId={id} agent={id} live dispatch={dispatch} onSent={onSent} />,
  ))
  await render('first')
  const input = container.querySelector('input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Check again')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
  expect(dispatch).toHaveBeenCalledWith('first', 'Check again')
  await render('second')
  await act(async () => complete({ ok: true, status: 'running' }))
  expect(onSent).not.toHaveBeenCalled()
  expect(container.querySelector('input')?.value).toBe('')
})

it('pulses only the running Overview ring and keeps all rings steady with reduced motion', async () => {
  const { specialists: live } = extractPiSessionWidgets(messages)
  const specialists = [...live, { ...live[0], id: 'task_3', status: 'done' as const }]
  const onOpen = vi.fn()
  const instant = vi.spyOn(contentMotion, 'useInstantMotion').mockReturnValue(false)
  const render = () => act(async () => root.render(<SummaryAgentsSection specialists={specialists} onOpenSpecialist={onOpen} />))
  await render()
  expect([...container.querySelectorAll('.summary-agents__heading .summary-agents__count')].map(el => el.textContent)).toEqual(['1 running', '1 waiting'])
  const waiting = container.querySelector<HTMLButtonElement>('button.is-waiting')!
  expect(waiting.title).toBe('Waiting for input')
  expect(waiting.textContent).toContain('Confirm export format')
  expect(waiting.textContent).toContain('Needs input')
  expect(container.querySelector('.status-mark')).toBeNull()
  const marks = () => [...container.querySelectorAll('button span[aria-hidden] > svg')].map(svg => svg.parentElement!.className)
  const runningRing = container.querySelector('.summary-agent-token.is-running[data-status="running"]')!
  const waitingRing = waiting.querySelector('.summary-agent-token.is-waiting[data-status="waiting"]')!
  const finishedRing = container.querySelector('.summary-agent-token.is-done')!
  const pulsing = [...runningRing.classList]
  const warning = waitingRing.className
  const finished = finishedRing.className
  const tones = marks()
  expect(new Set(tones).size).toBe(1)
  const names = () => [...container.querySelectorAll('.summary-agent-list strong')].map(el => el.className)
  const steadyNames = names()
  instant.mockReturnValue(true)
  await render()
  expect(marks()).toEqual(tones)
  expect(names()).toEqual(steadyNames)
  expect(pulsing).toEqual(expect.arrayContaining([...runningRing.classList]))
  expect(pulsing.length).toBeGreaterThan(runningRing.classList.length)
  expect(waitingRing.className).toBe(warning)
  expect(finishedRing.className).toBe(finished)
  expect(waiting.textContent).toContain('Confirm export format')
  expect(waiting.textContent).toContain('Needs input')
  await act(async () => waiting.click())
  expect(onOpen).toHaveBeenCalledWith('task_2')
})

it('distinguishes finished and failed engines without adding a second status icon', async () => {
  const settled: TranscriptMessage = {
    id: 'settled',
    role: 'assistant',
    parts: [
      { type: 'toolCall', name: 'task_wait', args: { id: 'task_1' } },
      { type: 'toolResult', name: 'task_wait', text: 'lifecycle: settled\n--- result ---\nDone' },
      { type: 'toolCall', name: 'task_wait', args: { id: 'task_2' } },
      { type: 'toolResult', name: 'task_wait', text: 'lifecycle: failed', isError: true },
    ],
  }
  await act(async () => root.render(<SpecialistsPanel messages={[...messages, settled]} selectedId="task_1" onSelect={vi.fn()} />))
  const done = container.querySelector<HTMLButtonElement>('[role="tab"].is-done')!
  const failed = container.querySelector<HTMLButtonElement>('[role="tab"].is-error')!
  expect(done.title).toContain('Finished')
  expect(failed.title).toContain('Failed')
  expect(done.querySelectorAll('svg')).toHaveLength(1)
  expect(failed.querySelectorAll('svg')).toHaveLength(1)
  expect(done.querySelector('svg')!.parentElement!.className).not.toBe(failed.querySelector('svg')!.parentElement!.className)
})

it('highlights only nonzero progress with an in-progress task and motion enabled', async () => {
  const instant = vi.spyOn(contentMotion, 'useInstantMotion').mockReturnValue(false)
  const render = async (status: string, first = 'completed') => {
    await act(async () => root.render(<SummaryPlan todos={[
      { id: '1', content: 'Trace', status: first },
      { id: '2', content: 'Verify', status },
    ]} />))
    return container.querySelector<HTMLElement>('.summary-plan > div[aria-hidden] > div')!
  }
  const fill = await render('in_progress')
  const highlight = fill.className
  expect(fill.style.transform).toBe('scaleX(0.5)')
  expect(container.querySelector('.is-current')?.getAttribute('aria-label')).toBe('Verify, in progress')
  expect(container.querySelector('.status-mark--running')).toBeNull()
  expect(container.querySelectorAll('.is-current svg circle')).toHaveLength(2)
  instant.mockReturnValue(true)
  const steady = (await render('in_progress')).className
  expect(steady).not.toBe(highlight)
  instant.mockReturnValue(false)
  expect((await render('in_progress', 'pending')).className).toBe(steady)
  expect((await render('blocked')).className).toBe(steady)
  expect((await render('pending')).className).toBe(steady)
  expect((await render('completed')).className).not.toBe(highlight)
})

// @vitest-environment jsdom

import * as stylex from '@stylexjs/stylex'
import { shimmer } from 'apex-ui/styles/motion.stylex'
import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as contentMotion from '@/components/ContentMotion'
import { Transcript } from '@/components/Transcript'
import { activeWorkLabel } from '@/components/transcript/timeline'
import type { MessagePart, SpecialistRosterEntry, TranscriptMessage } from '@/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const noop = () => undefined
const prompt: TranscriptMessage = { id: 'prompt', role: 'user', parts: [{ type: 'text', text: 'Review the changes' }] }
const launch: MessagePart[] = [
  { type: 'toolCall', name: 'apex_delegate_task', id: 'launch', args: { role: 'Integrated Features Review', wait: false } },
  { type: 'toolResult', name: 'apex_delegate_task', text: JSON.stringify({ taskId: 'ntask-a', status: 'running' }) },
]
const wait: MessagePart = { type: 'toolCall', name: 'apex_task_wait', args: { taskIds: ['ntask-a'] } }
const tracked: SpecialistRosterEntry = { id: 'launch', taskId: 'ntask-a', agent: 'Integrated Features Review', mission: 'Review', status: 'running' }
const visibleStatus = '.work-disclosure__status:not(.sr-only)'

describe('live transcript activity', () => {
  let container: HTMLDivElement
  let root: Root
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

  function render(parts?: MessagePart[], props: Partial<ComponentProps<typeof Transcript>> = {}) {
    const messages: TranscriptMessage[] = [prompt]
    if (parts) messages.push({ id: 'assistant', role: 'assistant', parts, streaming: props.active !== false })
    act(() => root.render(<Transcript messages={messages} active git={{ isRepo: false, files: [] }} onOpenChanges={noop} onSuggestion={noop} {...props} />))
    return container.querySelector(visibleStatus)
  }

  it('keeps an absorbed native wait below the last thought until the result settles', () => {
    const parts: MessagePart[] = [...launch, { type: 'thinking', text: 'Checking progress' }, wait]
    const status = render(parts)
    expect(status?.textContent).toBe('Waiting for Integrated Features Review')
    expect(status?.getAttribute('role')).toBe('status')
    expect(status?.querySelector('svg')).toBeNull()
    expect(container.querySelectorAll('.subagent-lane')).toHaveLength(1)
    expect(container.querySelector('.work-group.is-live, .activity-line--tool')).toBeNull()
    expect(container.querySelector('.work-disclosure__live')?.lastElementChild).toBe(status)
    const result: MessagePart = { type: 'toolResult', name: 'apex_task_wait', text: JSON.stringify({ settled: [{ taskId: 'ntask-a', status: 'done' }] }) }
    expect(render([...parts, { ...result, streaming: true }])?.textContent).toBe('Waiting for Integrated Features Review')
    expect(render([...parts, result])?.textContent).toBe('Thinking')
    expect(render([...parts, result], { active: false })).toBeNull()
    expect(container.querySelector('.work-disclosure__status')).toBeNull()
  })

  it('uses the task_start name for a folded task_wait even with whitespace deltas', () => {
    const status = render([
      { type: 'toolCall', name: 'task_start', args: { agent: 'scout', prompt: 'Review' } },
      { type: 'toolResult', name: 'task_start', text: 'started task_1' },
      { type: 'text', text: 'Review is underway.' },
      { type: 'toolCall', name: 'task_wait', args: { id: 'task_1' } },
      { type: 'text', text: '  ' },
    ])
    expect(status?.textContent).toBe('Waiting for scout')
    expect(container.querySelectorAll('.subagent-lane')).toHaveLength(1)
  })

  it('counts distinct requested handles, including those outside the visible turn', () => {
    expect(render([...launch, { ...wait, args: { taskIds: ['ntask-a', 'ntask-b', 'ntask-c', 'ntask-b'] } }])?.textContent).toBe('Waiting for 3 sub-agents')
    expect(render([{ type: 'toolCall', name: 'task_wait', args: { ids: ['task_1', 'task_2'] } }])?.textContent).toBe('Waiting for 2 sub-agents')
    expect(render([wait])?.textContent).toBe('Waiting for sub-agent')
  })

  it('resolves a wrapped wait against the paired delegate without a roster', () => {
    const wrapped: MessagePart = { type: 'toolCall', name: 'mcp', args: { ToolName: 'mcp__apex__apex_task_wait', Arguments: { taskId: 'ntask-a' } } }
    expect(activeWorkLabel([...launch, wrapped])).toBe('Waiting for Integrated Features Review')
    expect(render([...launch, wrapped])?.textContent).toBe('Waiting for Integrated Features Review')
    expect(container.querySelectorAll('.subagent-lane')).toHaveLength(1)
  })

  it('uses live tracked specialists before a first assistant segment and honors settled roster updates', () => {
    expect(render()?.textContent).toBe('Thinking')
    expect(render([])?.textContent).toBe('Thinking')
    expect(render(undefined, { trackedSpecialists: [tracked] })?.textContent).toBe('Waiting for Integrated Features Review')
    expect(render(launch, { trackedSpecialists: [tracked] })?.textContent).toBe('Waiting for Integrated Features Review')
    expect(render([...launch, { type: 'toolCall', name: 'apex_task_wait' }], { trackedSpecialists: [tracked] })?.textContent).toBe('Waiting for Integrated Features Review')
    expect(render([wait], { trackedSpecialists: [tracked] })?.textContent).toBe('Waiting for Integrated Features Review')
    expect(render(launch, { trackedSpecialists: [{ ...tracked, status: 'done' }] })?.textContent).toBe('Thinking')
    expect(render([wait], { active: false, trackedSpecialists: [tracked] })).toBeNull()
  })

  it('leaves stale launches in history and shows activity between non-streaming segments', () => {
    const history: TranscriptMessage[] = [{ id: 'prior', role: 'assistant', parts: launch }, prompt]
    expect(render(undefined, { messages: history })?.textContent).toBe('Thinking')
    const segment: TranscriptMessage = { id: 'segment', role: 'assistant', streaming: false, parts: [{ type: 'text', text: 'I will inspect that.' }] }
    expect(render(undefined, { messages: [...history, segment] })?.textContent).toBe('Thinking')
    expect(render(undefined, { messages: [...history, { ...segment, streaming: true }] })).toBeNull()
  })

  it('leaves system compaction and visible questions as the only indicators', () => {
    const compaction: TranscriptMessage = { id: 'compaction', role: 'system', streaming: true, parts: [{ type: 'compaction', status: 'running' }] }
    expect(render(undefined, { messages: [prompt, compaction] })).toBeNull()
    expect(container.querySelector('.activity-line--compaction.is-running')?.textContent).toContain('Compacting context')
    expect(render([{ type: 'toolCall', name: 'ask_user', args: { questions: [{ question: 'Which channel?' }] } }], { showTools: false })).toBeNull()
    expect(container.textContent).toContain('Which channel?')
  })

  it('does not compete with a visible tool, reasoning or reply, and fills hidden and completed steps', () => {
    const thought: MessagePart = { type: 'thinking', text: 'Review' }
    const tool: MessagePart = { type: 'toolCall', name: 'read_file', args: { path: 'private.txt' } }
    expect(render([thought])).toBeNull()
    expect(container.querySelector('.work-group.is-live')?.textContent).toBe('Thinking')
    expect(render([thought, tool])).toBeNull()
    expect(container.querySelector('.work-group.is-live')?.textContent).toContain('Running read_file')
    expect(render([thought, tool], { showTools: false })?.textContent).toBe('Working')
    expect(container.textContent).not.toContain('private.txt')
    expect(container.querySelector('.work-group.is-running')).toBeNull()
    expect(render([tool, { type: 'toolResult', name: tool.name, text: 'done' }])?.textContent).toBe('Thinking')
    expect(render([thought], { showReasoning: false })?.textContent).toBe('Thinking')
    expect(render([...launch, wait], { showTools: false })?.textContent).toBe('Waiting for Integrated Features Review')
    expect(render([...launch, { type: 'text', text: 'Here are the results.' }])).toBeNull()
  })

  it('shows the same wait beside Jump to latest and clears it on settlement', () => {
    render([...launch, wait])
    const scroller = container.querySelector<HTMLElement>('.transcript')!
    Object.defineProperties(scroller, { scrollHeight: { value: 800 }, clientHeight: { value: 200 } })
    for (const top of [600, 480]) {
      scroller.scrollTop = top
      act(() => scroller.dispatchEvent(new Event('scroll')))
    }
    const jump = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Jump to latest')!
    expect(jump.parentElement?.textContent).toContain('Waiting for Integrated Features Review')
    expect(scroller.contains(jump)).toBe(false)
    render([...launch, { ...wait, args: { taskIds: ['ntask-a', 'ntask-b'] } }], { showTools: false })
    expect(jump.parentElement?.textContent).toContain('Waiting for 2 sub-agents')
    render([...launch, wait], { active: false })
    expect(jump.parentElement?.textContent).toContain('New output')
    expect(container.textContent).not.toContain('Waiting for')
  })

  it('shimmers just the verb and removes the effect for reduced motion', () => {
    const motion = vi.spyOn(contentMotion, 'useInstantMotion').mockReturnValue(false)
    const shimmerClasses = stylex.props(shimmer.text).className!.split(' ')
    const shimmers = (status: Element | null) => [...status!.querySelectorAll('span')].filter((span) => shimmerClasses.every((name) => span.classList.contains(name)))
    expect(shimmers(render([...launch, wait])).map((span) => span.textContent)).toEqual(['Waiting'])
    motion.mockReturnValue(true)
    const reduced = render([...launch, wait])
    expect(shimmers(reduced)).toHaveLength(0)
    expect(reduced?.textContent).toBe('Waiting for Integrated Features Review')
  })
})

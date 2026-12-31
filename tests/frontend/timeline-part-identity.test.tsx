// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssistantMessage, renderNarrativeWithActivity } from '../../apps/desktop/src/components/transcript/messages'
import { Transcript } from '../../apps/desktop/src/components/Transcript'
import * as contentMotion from '../../apps/desktop/src/components/ContentMotion'
import { WorkTimeline } from '../../apps/desktop/src/components/transcript/timeline'
import { applyApexEvent, replayApexEvents } from '../../apps/desktop/src/lib/events'
import type { TranscriptMessage } from '../../apps/desktop/src/types/api'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function renderTimeline(message: TranscriptMessage): void {
  act(() => {
    root.render(createElement(WorkTimeline, { parts: message.parts, showReasoning: true, showTools: true }))
  })
}

describe('timeline part identity', () => {
  it('projects live Antigravity snapshots onto stable native rows without duplicating Pi calls', () => {
    const toolName = 'antigravity_acp_turn'
    const first = { id: 'native-1', source: 'native', name: 'read', title: 'File activity-marker.txt', status: 'running' }
    const second = { id: 'native-2', source: 'native', name: 'task_start', title: 'Native lookup', status: 'failed' }
    const third = { id: 'native-3', source: 'native', name: 'read', title: 'Read logs', status: 'interrupted' }
    const child = { id: 'pi-1', source: 'pi', name: 'bash', title: 'Not another tool row', status: 'completed' }
    const transport = { toolName, toolCallId: 'turn-1' }
    const childExecution = { toolName: 'bash', toolCallId: child.id, parentToolCallId: transport.toolCallId }
    const payload = (acpActivity: object[], text = 'Antigravity finished its turn.') => ({ details: { acpActivity }, content: [{ type: 'text', text }] })
    const delta = (text: string) => ({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } })
    let messages = replayApexEvents([], [
      { type: 'agent_start' },
      { type: 'message_update', assistantMessageEvent: { type: 'toolcall_end', toolCall: { id: transport.toolCallId, name: toolName } } },
      { type: 'tool_execution_start', ...transport, args: { ticket: 'private' } },
      { type: 'tool_execution_update', ...transport, partialResult: payload([first]) },
    ])
    renderTimeline(messages[0])
    const nativeRow = container.querySelector('.activity-line--tool')
    expect(nativeRow?.textContent).toContain('File activity-marker.txt')
    expect(nativeRow?.querySelector('.activity-tool__state')?.textContent?.trim()).toBe('running')

    for (const text of ['The final', 'The final answer.']) {
      const partialResult = { content: [{ type: 'text', text }], details: { acpActivity: [first], acpReply: true } }
      messages = applyApexEvent(messages, { type: 'tool_execution_update', ...transport, partialResult })
      expect(messages[0].parts.filter(part => part.type === 'text').map(part => part.text)).toEqual([text])
    }
    for (const event of [
      { type: 'tool_execution_start', ...childExecution, args: { command: 'echo child' } },
      { type: 'tool_execution_end', ...childExecution, result: 'child' },
      { type: 'tool_execution_update', ...transport, partialResult: payload([first, second, child]) },
      { type: 'tool_execution_end', ...transport, result: payload([{ ...first, status: 'completed' }, second, third, child]) },
      { type: 'tool_execution_end', ...transport, toolCallId: 'turn-2', result: payload([{ ...first, title: 'Read once more', status: 'completed' }]) },
      delta('The final answer.'),
      { type: 'agent_end' },
    ]) messages = applyApexEvent(messages, event)

    expect(messages[0].parts.filter(part => part.type === 'text').map(part => part.text)).toEqual(['The final answer.'])
    renderTimeline(messages[0])
    expect(container.querySelector('.activity-line--tool')).toBe(nativeRow)
    expect([...container.querySelectorAll('.activity-line--tool .activity-tool__state')].map((state) => state.textContent?.trim())).toEqual([
      'done', 'done', 'failed', 'interrupted', 'done',
    ])
    expect(container.querySelectorAll('.activity-line--shell')).toHaveLength(1)
    expect(container.textContent).toContain('Native lookup')
    expect(container.textContent).toContain('Read once more')
    expect(container.textContent).toContain('The final answer.')
    expect(container.textContent).not.toMatch(/antigravity_acp_turn|private|Not another tool row|Antigravity finished/)

    act(() => root.render(<AssistantMessage message={messages[0]} showReasoning showTools />))
    const workSummary = container.querySelector<HTMLButtonElement>('.work-group__summary')
    act(() => workSummary?.click())
    expect(container.querySelectorAll('.activity-line--tool')).toHaveLength(5)
    expect(container.textContent).toContain('File activity-marker.txt')
    expect(container.textContent).not.toMatch(/antigravity_acp_turn|private|Not another tool row|Antigravity finished/)
  })

  it('keeps transport notices readable with tool rows hidden and separate from the next answer', () => {
    const transport = { type: 'tool_execution_end', toolName: 'antigravity_acp_turn', toolCallId: 'turn-1' }
    const messages = replayApexEvents([], [
      { ...transport, result: { details: { checkpoint: true }, content: [{ type: 'text', text: 'Saved for steering.' }] } },
      { ...transport, toolCallId: 'turn-2', isError: true, result: { content: [{ type: 'text', text: 'Antigravity disconnected.' }] } },
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'The final answer.' } },
      { type: 'agent_end' },
    ])
    act(() => root.render(<AssistantMessage message={messages[0]} showReasoning={false} showTools={false} />))
    expect([...container.querySelectorAll('.message__content p')].map((paragraph) => paragraph.textContent)).toEqual([
      'Saved for steering.', 'Antigravity disconnected.', 'The final answer.',
    ])
  })

  it('does not render settled coalesced assistant rows during tail streaming', () => {
    const readHistoricalText = vi.fn(() => 'Settled answer')
    const history: TranscriptMessage[] = [
      { id: 'question', role: 'user', parts: [{ type: 'text', text: 'Earlier question' }] },
      { id: 'segment-a', role: 'assistant', parts: [{ type: 'text', get text() { return readHistoricalText() } }] },
      { id: 'segment-b', role: 'assistant', parts: [{ type: 'text', text: 'Continuation' }] },
      { id: 'next-question', role: 'user', parts: [{ type: 'text', text: 'Continue' }] },
    ]
    const git = { isRepo: false, files: [] }
    const noop = () => undefined
    const update = (text: string) => act(() => root.render(<Transcript
      messages={[...history, { id: 'live', role: 'assistant', streaming: true, parts: [{ type: 'text', text }] }]}
      git={git} active onOpenChanges={noop} onSuggestion={noop}
    />))
    update('First token')
    expect(readHistoricalText).toHaveBeenCalled()
    readHistoricalText.mockClear()
    for (let index = 0; index < 10; index++) update(`More tokens ${index}`)
    expect(readHistoricalText).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Settled answer')
  })

  it('defers closed tool formatting and retains expanded rows across unrelated updates', () => {
    const toJSON = vi.fn(() => ({ command: 'echo done' }))
    const parts: TranscriptMessage['parts'] = Array.from({ length: 80 }, (_, index) => [
      { type: 'toolCall' as const, id: `tool-${index}`, name: 'probe', args: { command: 'echo done', toJSON } },
      { type: 'toolResult' as const, name: 'probe', text: 'done' },
    ]).flat()
    renderTimeline({ id: 'tools', role: 'assistant', parts })
    for (let update = 0; update < 10; update++) {
      renderTimeline({ id: 'tools', role: 'assistant', parts: [...parts, { type: 'thinking', text: `Update ${update}` }] })
    }
    expect(toJSON).not.toHaveBeenCalled()
    const summary = container.querySelector<HTMLButtonElement>('.activity-tool__summary')
    expect(summary).not.toBeNull()
    act(() => summary?.click())
    expect(toJSON).toHaveBeenCalledTimes(1)
    const details = container.querySelector('.activity-tool__details')
    renderTimeline({ id: 'tools', role: 'assistant', parts: [...parts, { type: 'thinking', text: 'New thought' }] })
    expect(container.querySelector('.activity-tool__details')).toBe(details)
    expect(toJSON).toHaveBeenCalledTimes(1)
    const updated = [...parts]
    updated[1] = { type: 'toolResult', name: 'probe', text: 'changed result', isError: true }
    renderTimeline({ id: 'tools', role: 'assistant', parts: updated })
    expect(details?.querySelector('[role="group"][aria-label="Error"] pre')?.textContent).toBe('changed result')
    expect(details?.querySelector('[aria-label="Output"]')).toBeNull()
    expect(container.querySelector('.activity-line--tool')?.classList.contains('is-error')).toBe(true)
  })

  it('keeps live tool lines mounted as the preview rolls and leaves scrolling on the details', () => {
    const motion = vi.spyOn(contentMotion, 'useInstantMotion').mockReturnValue(false)
    const draw = (text: string, streaming = true) => renderTimeline({
      id: 'log', role: 'assistant', parts: [
        { type: 'toolCall', id: 'cmd', name: 'bash', args: { command: 'npm test' } },
        { type: 'toolResult', name: 'bash', text, streaming },
      ],
    })
    try {
      const lines = Array.from({ length: 10 }, (_, index) => 'line ' + index)
      draw(lines.join('\n'))
      const tail = container.querySelector<HTMLElement>('.activity-tool__tail')!
      const second = tail.children[1]
      const last = tail.lastElementChild
      draw(lines.join('\n') + ' complete\nnext')
      expect(tail.firstElementChild).toBe(second)
      expect(tail.children[8]).toBe(last)
      expect(tail.textContent).toBe(lines.slice(1).join('\n') + ' complete\nnext')
      act(() => container.querySelector<HTMLButtonElement>('.activity-tool__summary')!.click())
      const details = container.querySelector<HTMLElement>('.activity-tool__details')!
      expect(details.style.overflow).toBe('')
      draw('Finished', false)
      expect(container.querySelector('.activity-tool__details')).toBe(details)
      expect(details.querySelector('pre')?.textContent).toBe('Finished')
    } finally {
      motion.mockRestore()
    }
  })

  it('folds back-to-back settled reads and searches into one row and keeps commands visible', () => {
    renderTimeline({
      id: 'runs', role: 'assistant', parts: [
        { type: 'toolCall', id: 'read-1', name: 'read', args: { path: 'a.ts' } },
        { type: 'toolResult', name: 'read', text: 'a' },
        { type: 'toolCall', id: 'grep-1', name: 'ffgrep', args: { pattern: 'b' } },
        { type: 'toolResult', name: 'ffgrep', text: 'b' },
        { type: 'toolCall', id: 'bash-1', name: 'bash', args: { command: 'npm test' } },
        { type: 'toolResult', name: 'bash', text: 'ok' },
        { type: 'toolCall', id: 'bash-2', name: 'bash', args: { command: 'npm run lint' } },
        { type: 'toolResult', name: 'bash', text: 'failed', isError: true },
        { type: 'toolCall', id: 'bash-3', name: 'bash', args: { command: 'npm run build' } },
      ],
    })
    const runs = [...container.querySelectorAll<HTMLButtonElement>('.activity-run__summary')]
    expect(runs.map((run) => run.textContent)).toEqual(['Read 1 file, 1 searcha.ts, b'])
    // Commands never fold: each reads as `$ command`, and only the failed one keeps its output tail.
    expect([...container.querySelectorAll('.timeline-page__body > .activity-line--shell .activity-tool__command')].map((row) => row.textContent)).toEqual(['$ npm test', '$ npm run lint', '$ npm run build'])
    expect([...container.querySelectorAll('.activity-tool__tail')].map((tail) => tail.textContent)).toEqual(['failed'])
    act(() => runs[0].click())
    expect(runs[0].getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelectorAll('.activity-run__items .activity-line--tool')).toHaveLength(2)
  })

  it('folds running explore tools in place without remounting the timeline page when they settle', () => {
    act(() => {
      root.render(createElement(WorkTimeline, {
        parts: [
          { type: 'toolCall', id: 'read-1', name: 'read', args: { path: 'a.ts' } },
          { type: 'toolCall', id: 'grep-1', name: 'ffgrep', args: { pattern: 'b' } },
        ],
        showReasoning: true,
        showTools: true,
        streaming: true,
      }))
    })
    const pageBody = container.querySelector('.timeline-page__body')
    const runRow = container.querySelector('.activity-run')
    expect(pageBody).not.toBeNull()
    expect(runRow?.classList.contains('is-running')).toBe(true)
    expect(container.querySelectorAll('.timeline-page__body > *')).toHaveLength(1)

    act(() => {
      root.render(createElement(WorkTimeline, {
        parts: [
          { type: 'toolCall', id: 'read-1', name: 'read', args: { path: 'a.ts' } },
          { type: 'toolResult', name: 'read', text: 'a' },
          { type: 'toolCall', id: 'grep-1', name: 'ffgrep', args: { pattern: 'b' } },
          { type: 'toolResult', name: 'ffgrep', text: 'b' },
        ],
        showReasoning: true,
        showTools: true,
        streaming: true,
      }))
    })
    expect(container.querySelector('.timeline-page__body')).toBe(pageBody)
    expect(container.querySelector('.activity-run')).toBe(runRow)
    expect(runRow?.classList.contains('is-done')).toBe(true)
    expect(container.querySelectorAll('.timeline-page__body > *')).toHaveLength(1)
  })

  it('observes .transcript__inner during streaming and pins delayed growth only while pinned to bottom', () => {
    const observed: Element[] = []
    let innerResizeCallback: ResizeObserverCallback | undefined
    const OriginalResizeObserver = globalThis.ResizeObserver
    class MockResizeObserver {
      private readonly cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) { this.cb = cb }
      observe(target: Element) {
        observed.push(target)
        if (target.classList.contains('transcript__inner')) innerResizeCallback = this.cb
      }
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver
    try {
      const git = { isRepo: false, files: [] }
      const noop = () => undefined
      act(() => {
        root.render(createElement(Transcript, {
          messages: [{ id: 'live', role: 'assistant', streaming: true, parts: [{ type: 'thinking', text: 'Initial thought.' }] }],
          git,
          active: true,
          onOpenChanges: noop,
          onSuggestion: noop,
        }))
      })

      const scroller = container.querySelector<HTMLDivElement>('.transcript')!
      const inner = container.querySelector<HTMLDivElement>('.transcript__inner')!
      expect(observed).toContain(inner)
      expect(observed.some((element) => element.classList.contains('sr-only'))).toBe(false)

      let scrollHeight = 600
      Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => 200 })
      Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => scrollHeight })

      // Delayed Markdown flush increases content height without re-rendering Transcript:
      scrollHeight = 760
      act(() => { innerResizeCallback?.([], {} as ResizeObserver) })
      expect(scroller.scrollTop).toBe(560)

      // A short scroll is enough to pause, even within the old 120px follow threshold.
      scroller.scrollTop = 500
      // Simulate a resize from a streaming flush before Chromium delivers the scroll event.
      act(() => { innerResizeCallback?.([], {} as ResizeObserver) })
      expect(scroller.scrollTop).toBe(500)
      act(() => { scroller.dispatchEvent(new Event('scroll')) })

      scrollHeight = 900
      act(() => { innerResizeCallback?.([], {} as ResizeObserver) })
      expect(scroller.scrollTop).toBe(500)
      const jump = [...container.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Jump to latest')
      if (!jump) throw new Error('Missing Jump to latest while reading older output')
      expect(scroller.contains(jump)).toBe(false)

      // Removing the jump row expands the viewport. Chromium clamps scrollTop
      // before it delivers scroll/resize events, even if a queue opens first.
      let queued = false
      let top = scroller.scrollTop
      Object.defineProperties(scroller, {
        clientHeight: { configurable: true, get: () => container.contains(jump) || queued ? 200 : 238 },
        scrollTop: {
          configurable: true,
          get: () => Math.min(top, scrollHeight - scroller.clientHeight),
          set: (value: number) => { top = value },
        },
      })
      act(() => jump.click())
      expect(container.contains(jump)).toBe(false)
      expect(scroller.scrollTop).toBe(662)
      top = scroller.scrollTop
      queued = true
      act(() => { scroller.dispatchEvent(new Event('scroll')) })
      act(() => { innerResizeCallback?.([], {} as ResizeObserver) })
      expect(scroller.scrollTop).toBe(700)
      scrollHeight = 950
      act(() => { innerResizeCallback?.([], {} as ResizeObserver) })
      expect(scroller.scrollTop).toBe(750)
    } finally {
      globalThis.ResizeObserver = OriginalResizeObserver
    }
  })

  it('stays pinned through post-turn reconciliation and delayed receipt growth after streaming ends', () => {
    let innerResizeCallback: ResizeObserverCallback | undefined
    const OriginalResizeObserver = globalThis.ResizeObserver
    class MockResizeObserver {
      private readonly cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) { this.cb = cb }
      observe(target: Element) {
        if (target.classList.contains('transcript__inner')) innerResizeCallback = this.cb
      }
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver
    try {
      const git = { isRepo: false, files: [] }
      const noop = () => undefined
      act(() => {
        root.render(createElement(Transcript, {
          messages: [
            { id: 'user-1', role: 'user', parts: [{ type: 'text', text: 'Analyze this' }] },
            { id: 'stream-1', role: 'assistant', streaming: true, parts: [{ type: 'text', text: 'Working...' }] },
          ],
          git,
          active: true,
          onOpenChanges: noop,
          onSuggestion: noop,
        }))
      })

      const scroller = container.querySelector<HTMLDivElement>('.transcript')!
      let scrollHeight = 1200
      Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => 400 })
      Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => scrollHeight })
      act(() => { innerResizeCallback?.([], {} as ResizeObserver) })
      expect(scroller.scrollTop).toBe(800)

      // agent_end settles streaming and active -> false
      act(() => {
        root.render(createElement(Transcript, {
          messages: [
            { id: 'user-1', role: 'user', parts: [{ type: 'text', text: 'Analyze this' }] },
            { id: 'stream-1', role: 'assistant', streaming: false, completedAt: 2_000, parts: [{ type: 'text', text: 'Done.' }] },
          ],
          git,
          active: false,
          onOpenChanges: noop,
          onSuggestion: noop,
        }))
      })
      expect(scroller.scrollTop).toBe(800)

      // Post-turn disk reconciliation replaces streamed IDs with persisted IDs (same length) and adds height.
      scrollHeight = 1320
      act(() => {
        root.render(createElement(Transcript, {
          messages: [
            { id: 'disk-u-1', role: 'user', parts: [{ type: 'text', text: 'Analyze this' }] },
            { id: 'disk-a-1', role: 'assistant', streaming: false, completedAt: 2_000, parts: [{ type: 'text', text: 'Done.\nFinal line.' }] },
          ],
          git,
          active: false,
          onOpenChanges: noop,
          onSuggestion: noop,
        }))
      })
      expect(scroller.scrollTop).toBe(920)

      // Delayed receipt / changes-card growth after live=false stays pinned while at bottom.
      scrollHeight = 1380
      act(() => { innerResizeCallback?.([], {} as ResizeObserver) })
      expect(scroller.scrollTop).toBe(980)
    } finally {
      globalThis.ResizeObserver = OriginalResizeObserver
    }
  })

  it('shows edit diffs inline by default and labels ranged reads', () => {
    renderTimeline({
      id: 'edits', role: 'assistant', parts: [
        { type: 'toolCall', id: 'read-1', name: 'read', args: { path: 'src/a.ts', offset: 10, limit: 5 } },
        { type: 'toolResult', name: 'read', text: 'a' },
        { type: 'toolCall', id: 'edit-1', name: 'edit', args: { path: 'src/a.ts', edits: [{ oldText: 'keep\nold line\ntail', newText: 'keep\nnew line\nadded\ntail' }] } },
        { type: 'toolResult', name: 'edit', text: 'ok' },
      ],
    })
    expect(container.querySelector('.activity-tool__range')?.textContent).toBe(':10–14')
    const counts = container.querySelector('.activity-tool__diff-counts')
    expect(counts?.textContent).toBe('+2−1')
    const lines = [...container.querySelectorAll('.activity-edit-diff__line')]
    expect(lines.map((line) => [...line.classList].find((name) => name.startsWith('is-'))?.slice(3))).toEqual(['context', 'remove', 'add', 'add', 'context'])
    act(() => container.querySelector<HTMLButtonElement>('.activity-line--tool:last-child .activity-tool__summary')?.click())
    expect(container.querySelector('.activity-edit-diff')).toBeNull()
  })

  it.each([true, 'current-step'] as const)('shows a thought-only history on the first expansion (%s)', (presentation) => {
    act(() => root.render(renderNarrativeWithActivity([{ type: 'thinking', text: 'No tools needed.' }], 'only', true, true, false, presentation)))
    act(() => container.querySelector<HTMLButtonElement>('.work-group__summary')?.click())
    expect(container.querySelector('[aria-label="Tool activity history"]')?.textContent).toContain('No tools needed.')
  })

  it('copies the promoted final report when reasoning trails it', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    act(() => {
      root.render(createElement(AssistantMessage, {
        message: {
          id: 'copy-final-report', role: 'assistant', completedAt: 2_000,
          parts: [
            { type: 'thinking', text: 'Earlier reasoning.' },
            { type: 'text', text: 'Primary final report.' },
            { type: 'thinking', text: 'Trailing reasoning.' },
          ],
        },
        showReasoning: true,
        showTools: true,
      }))
    })

    const copy = container.querySelector('[aria-label="Copy assistant message"]') as HTMLButtonElement
    expect(copy).not.toBeNull()
    await act(async () => { copy.click() })
    expect(writeText).toHaveBeenCalledWith('Primary final report.')
  })

  it('only shows the tool copy action after expanding and copies its contents', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    renderTimeline({
      id: 'copy-tool', role: 'assistant', parts: [
        { type: 'toolCall', id: 'tool-1', name: 'Read', args: { path: 'src/App.tsx' } },
        { type: 'toolResult', name: 'Read', text: 'file contents' },
      ],
    })

    expect(container.querySelector('[aria-label="Copy tool contents"]')).toBeNull()
    const summary = container.querySelector('.activity-tool__summary') as HTMLButtonElement
    act(() => { summary.click() })
    const copy = container.querySelector('[aria-label="Copy tool contents"]') as HTMLButtonElement
    expect(copy).not.toBeNull()
    expect(container.querySelector('[role="group"][aria-label="Input"] pre')?.textContent).toBe('{\n  "path": "src/App.tsx"\n}')
    expect(container.querySelector('[role="group"][aria-label="Output"] pre')?.textContent).toBe('file contents')

    await act(async () => { copy.click() })
    expect(writeText).toHaveBeenCalledWith('{\n  "path": "src/App.tsx"\n}\n\nfile contents')
    expect(container.querySelector('[aria-label="Copied tool contents"]')).not.toBeNull()
  })

  it('keeps an expanded activity panel attached to its content when a tool result is spliced in', () => {
    const streamed = replayApexEvents([], [
      { type: 'agent_start' },
      { type: 'tool_execution_start', toolCallId: 'tool-1', toolName: 'Read', args: { path: 'a.ts' } },
      {
        type: 'custom_message', customType: 'agent_message', content: 'fallback',
        details: { message: 'Subagent finished the review.', from: { sessionName: 'reviewer' } },
      },
    ])
    renderTimeline(streamed[0])
    const agentButton = [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Message from agent'))
    expect(agentButton).toBeDefined()
    act(() => { agentButton!.click() })
    expect(container.querySelector('.activity-agent__details')?.textContent).toContain('Subagent finished the review.')

    // The tool result splices in between the tool call and the agent message.
    const finished = replayApexEvents(streamed, [
      { type: 'tool_execution_end', toolCallId: 'tool-1', toolName: 'Read', result: 'done' },
    ])
    expect(finished[0].parts.map((part) => part.type)).toEqual(['toolCall', 'toolResult', 'agentMessage'])
    renderTimeline(finished[0])

    expect(container.querySelector('.activity-agent__details')?.textContent).toContain('Subagent finished the review.')
  })

  it('mints stable ids for reducer-created parts and preserves them across updates', () => {
    const streamed = replayApexEvents([], [
      { type: 'agent_start' },
      { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'plan' } },
      { type: 'tool_execution_start', toolCallId: 'tool-1', toolName: 'Read', args: { path: 'a.ts' } },
    ])
    const ids = streamed[0].parts.map((part) => part.partId)
    expect(ids.every((id) => typeof id === 'string' && id.length > 0)).toBe(true)
    expect(new Set(ids).size).toBe(ids.length)

    const finished = replayApexEvents(streamed, [
      { type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: ' more' } },
      { type: 'tool_execution_end', toolCallId: 'tool-1', toolName: 'Read', result: 'done' },
    ])
    expect(finished[0].parts[0].partId).toBe(ids[0])
    expect(finished[0].parts[1].partId).toBe(ids[1])
  })
})

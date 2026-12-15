// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssistantMessage } from '../../apps/desktop/src/components/transcript/messages'
import { pairSubagentCalls } from '../../apps/desktop/src/components/transcript/subagent-lane'
import { summarizeWork, WorkGroup } from '../../apps/desktop/src/components/transcript/work-group'
import type { MessagePart, TranscriptMessage } from '../../apps/desktop/src/types/api'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../../apps/desktop/src/components/ui', async () => {
  const actual = await vi.importActual<typeof import('../../apps/desktop/src/components/ui')>('../../apps/desktop/src/components/ui')
  const { createElement: element } = await import('react')
  return { ...actual, PiMark: ({ size = 24 }: { size?: number }) => element('span', { className: 'pi-mark', style: { width: size, height: size } }) }
})

describe('summarizeWork unrecovered failure accounting', () => {
  it('suppresses failure when retried successfully with the same normalized tool name', () => {
    const parts: MessagePart[] = [
      { type: 'toolCall', id: '1', name: 'mcp__apex__edit', args: { path: 'a.ts' } },
      { type: 'toolResult', name: 'mcp__apex__edit', text: 'oldText not found', isError: true },
      { type: 'toolCall', id: '2', name: 'edit', args: { path: 'a.ts' } },
      { type: 'toolResult', name: 'edit', text: 'ok' },
    ]
    const summary = summarizeWork(parts, [0, 2], false, true)
    expect(summary.failures).toBe(0)
  })

  it('suppresses failure when a later tool in the same non-generic family succeeds even on a failed turn', () => {
    const parts: MessagePart[] = [
      { type: 'toolCall', id: '1', name: 'edit', args: { path: 'a.ts' } },
      { type: 'toolResult', name: 'edit', text: 'failed', isError: true },
      { type: 'toolCall', id: '2', name: 'write', args: { path: 'a.ts' } },
      { type: 'toolResult', name: 'write', text: 'ok' },
    ]
    const summary = summarizeWork(parts, [0, 2], false, true)
    expect(summary.failures).toBe(0)
  })

  it('does not treat unrelated generic MCP tools as same-family recovery on a failed turn', () => {
    const parts: MessagePart[] = [
      { type: 'toolCall', id: '1', name: 'mcp__custom__alpha' },
      { type: 'toolResult', name: 'mcp__custom__alpha', text: 'boom', isError: true },
      { type: 'toolCall', id: '2', name: 'mcp__custom__beta' },
      { type: 'toolResult', name: 'mcp__custom__beta', text: 'ok' },
    ]
    expect(summarizeWork(parts, [0, 2], false, true).failures).toBe(1)
    expect(summarizeWork(parts, [0, 2], false, false).failures).toBe(0)
  })

  it('suppresses failure while a streaming retry of the same tool is in flight', () => {
    const parts: MessagePart[] = [
      { type: 'toolCall', id: '1', name: 'bash', args: { command: 'npm test' } },
      { type: 'toolResult', name: 'bash', text: 'exit 1', isError: true },
      { type: 'toolCall', id: '2', name: 'bash', args: { command: 'npm test' } },
    ]
    expect(summarizeWork(parts, [0, 2], true, false).failures).toBe(0)
    // Once settled without result, it is no longer an in-flight retry
    expect(summarizeWork(parts, [0, 2], false, false).failures).toBe(1)
  })

  it('counts trailing failed tool calls as unrecovered', () => {
    const parts: MessagePart[] = [
      { type: 'toolCall', id: '1', name: 'read', args: { path: 'a.ts' } },
      { type: 'toolResult', name: 'read', text: 'ok' },
      { type: 'toolCall', id: '2', name: 'bash', args: { command: 'npm test' } },
      { type: 'toolResult', name: 'bash', text: 'exit 1', isError: true },
    ]
    expect(summarizeWork(parts, [0, 2], false, false).failures).toBe(1)
  })
})

describe('WorkGroup & AssistantMessage recovered failure rendering', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  it('reuses earlier work during text deltas and refreshes a corrected tool result', () => {
    const call: MessagePart = { type: 'toolCall', id: '1', name: 'read', args: { path: 'index.ts' } }
    const readFailure = vi.fn(() => false)
    const result: MessagePart = { type: 'toolResult', name: 'read', text: 'ok', get isError() { return readFailure() } }
    const render = (text: string, output: MessagePart) => {
      const message: TranscriptMessage = { id: 'reply', role: 'assistant', streaming: true, parts: [call, output, { type: 'text', text }] }
      act(() => root.render(createElement(AssistantMessage, { message, showReasoning: true, showTools: true })))
    }
    render('First answer', result)
    expect(readFailure).toHaveBeenCalled()
    readFailure.mockClear()
    render('First update', result)
    expect(container.textContent).toContain('First update')
    expect(readFailure).not.toHaveBeenCalled()
    expect(container.querySelector('.work-group__summary')?.textContent).not.toContain('failed')
    render('First update', { type: 'toolResult', name: 'read', text: 'Missing file', isError: true })
    expect(container.querySelector('.work-group__summary')?.textContent).toContain('1 failed')
  })

  it('hides failed badge when retried successfully while keeping the failed attempt visible when expanded', async () => {
    const parts: MessagePart[] = [
      { type: 'toolCall', id: '1', name: 'edit', args: { path: 'src/app.ts' } },
      { type: 'toolResult', name: 'edit', text: 'Could not match target', isError: true },
      { type: 'toolCall', id: '2', name: 'edit', args: { path: 'src/app.ts' } },
      { type: 'toolResult', name: 'edit', text: 'Updated src/app.ts' },
    ]
    act(() => {
      root.render(
        createElement(WorkGroup, {
          parts,
          showReasoning: true,
          showTools: true,
          streaming: false,
          live: false,
          subagents: pairSubagentCalls(parts),
        }),
      )
    })

    const summary = container.querySelector<HTMLButtonElement>('.work-group__summary')!
    expect(summary.textContent).not.toContain('failed')

    // Expanding the group still shows the failed attempt row truthfully
    await act(async () => {
      summary.click()
    })
    const failedRow = container.querySelector('.work-group__body .activity-line--tool.is-error')
    expect(failedRow).not.toBeNull()
    expect(failedRow?.querySelector('.activity-tool__state')?.textContent?.trim()).toBe('failed')
  })

  it('hides failed badge when a different subsequent tool succeeds on a healthy turn', () => {
    const message: TranscriptMessage = {
      id: 'healthy-turn',
      role: 'assistant',
      parts: [
        { type: 'toolCall', id: '1', name: 'edit', args: { path: 'a.ts' } },
        { type: 'toolResult', name: 'edit', text: 'Target missing', isError: true },
        { type: 'toolCall', id: '2', name: 'bash', args: { command: 'npm test' } },
        { type: 'toolResult', name: 'bash', text: 'pass' },
      ],
    }
    act(() => {
      root.render(createElement(AssistantMessage, { message, showReasoning: true, showTools: true }))
    })
    const summary = container.querySelector('.work-group__summary')
    expect(summary?.textContent).not.toContain('failed')
  })

  it('shows 1 failed in summary for a trailing failed tool call', () => {
    const message: TranscriptMessage = {
      id: 'trailing-fail',
      role: 'assistant',
      parts: [
        { type: 'toolCall', id: '1', name: 'read', args: { path: 'a.ts' } },
        { type: 'toolResult', name: 'read', text: 'contents' },
        { type: 'toolCall', id: '2', name: 'bash', args: { command: 'npm test' } },
        { type: 'toolResult', name: 'bash', text: '1 failing test', isError: true },
      ],
    }
    act(() => {
      root.render(createElement(AssistantMessage, { message, showReasoning: true, showTools: true }))
    })
    const summary = container.querySelector('.work-group__summary')
    expect(summary?.textContent).toContain('1 failed')
  })

  it('shows 1 failed in summary when turnFailed (message.errorMessage) is set and the failed tool was not retried', () => {
    const message: TranscriptMessage = {
      id: 'failed-turn',
      role: 'assistant',
      errorMessage: 'Turn aborted after tool failure',
      parts: [
        { type: 'toolCall', id: '1', name: 'edit', args: { path: 'a.ts' } },
        { type: 'toolResult', name: 'edit', text: 'Patch failed', isError: true },
        { type: 'toolCall', id: '2', name: 'read', args: { path: 'a.ts' } },
        { type: 'toolResult', name: 'read', text: 'contents' },
      ],
    }
    act(() => {
      root.render(createElement(AssistantMessage, { message, showReasoning: true, showTools: true }))
    })
    const summary = container.querySelector('.work-group__summary')
    expect(summary?.textContent).toContain('1 failed')
  })

  it('does not flash 1 failed while a streaming retry of the same tool is running', () => {
    const parts: MessagePart[] = [
      { type: 'toolCall', id: '1', name: 'bash', args: { command: 'npm test' } },
      { type: 'toolResult', name: 'bash', text: 'flaky error', isError: true },
      { type: 'toolCall', id: '2', name: 'bash', args: { command: 'npm test' } },
    ]
    act(() => {
      root.render(
        createElement(WorkGroup, {
          parts,
          showReasoning: true,
          showTools: true,
          streaming: true,
          live: true,
          subagents: pairSubagentCalls(parts),
        }),
      )
    })
    const summary = container.querySelector('.work-group__summary')
    expect(summary?.textContent).not.toContain('failed')
  })

  it('keeps newline-separated failed call and retry in one WorkGroup without showing 1 failed', () => {
    const message: TranscriptMessage = {
      id: 'newline-retry',
      role: 'assistant',
      parts: [
        { type: 'toolCall', id: '1', name: 'bash', args: { command: 'npm test' } },
        { type: 'toolResult', name: 'bash', text: 'exit 1', isError: true },
        { type: 'text', text: '\n\n' },
        { type: 'toolCall', id: '2', name: 'bash', args: { command: 'npm test' } },
        { type: 'toolResult', name: 'bash', text: 'ok' },
      ],
    }
    act(() => {
      root.render(createElement(AssistantMessage, { message, showReasoning: true, showTools: true }))
    })
    const groups = container.querySelectorAll('.work-group__summary')
    expect(groups).toHaveLength(1)
    expect(groups[0]?.textContent).not.toContain('failed')
  })
})

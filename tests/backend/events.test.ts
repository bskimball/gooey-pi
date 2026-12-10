import { describe, expect, it, vi } from 'vitest'
import { applyApexEvent, createApexEventBuffer, replayApexEvents, resetTranscriptIdsForTests } from '../../apps/desktop/src/lib/events'
import { extractPiSessionWidgets } from '../../apps/desktop/src/components/inspector/session-summary'
import type { TranscriptMessage } from '../../apps/desktop/src/types/api'

const streamingMessage = (): TranscriptMessage => ({
  id: 'assistant-1', role: 'assistant', timestamp: 1, streaming: true, parts: [{ type: 'text', text: 'partial' }],
})

describe('agent transport events', () => {
  it('finalizes the stream and shows transport errors', () => {
    const messages = applyApexEvent([streamingMessage()], { type: 'transport_error', error: 'Malformed agent output' })

    expect(messages[0].streaming).toBe(false)
    expect(messages.at(-1)?.role).toBe('system')
    expect(messages.at(-1)?.parts).toMatchObject([{ type: 'text', text: 'Malformed agent output' }])
  })

  it('keeps the stream open when the desktop rate limiter drops events', () => {
    const messages = applyApexEvent([streamingMessage()], { type: 'transport_limit', kind: 'count', error: 'Prime Agent event rate exceeded the desktop limit' })

    expect(messages[0].streaming).toBe(true)
    expect(messages.at(-1)?.role).toBe('assistant')
  })

  it('explains an unexpected runtime exit without duplicating an existing error', () => {
    const exited = applyApexEvent([streamingMessage()], { type: 'runtime_exit', code: 2, expected: false })
    expect(exited.at(-1)?.parts[0]).toMatchObject({ type: 'text', text: 'The agent stopped unexpectedly (exit code 2). Send the message again to restart it.' })

    const afterTransportError = applyApexEvent(exited, { type: 'runtime_exit', code: 2, expected: false })
    expect(afterTransportError).toHaveLength(exited.length)
  })

  it('nests live agent messages in the streaming assistant activity', () => {
    const event = {
      type: 'custom_message', customType: 'agent_message', content: 'fallback',
      details: { message: 'Review complete.', from: { sessionName: 'reviewer' } },
    }
    const applied = applyApexEvent([streamingMessage()], event)
    expect(applied[0].parts.at(-1)).toMatchObject({ type: 'agentMessage', text: 'Review complete.', agentName: 'reviewer' })

    const buffered = createApexEventBuffer()
    buffered.push(event)
    expect(buffered.replay([streamingMessage()])[0].parts.at(-1)).toMatchObject({ type: 'agentMessage', text: 'Review complete.', agentName: 'reviewer' })
  })

  it('renders live intercom_message custom events both while streaming and when idle', () => {
    const idleEvent = {
      type: 'message_end',
      message: {
        role: 'custom',
        customType: 'intercom_message',
        content: '**From work** (/work)\n\nExecute the handoff.',
        details: { bodyText: 'Execute the handoff.', from: { id: '1234567890', name: 'work' } },
      },
    }
    const idleResult = applyApexEvent([], idleEvent)
    expect(idleResult).toHaveLength(1)
    expect(idleResult[0]).toMatchObject({
      role: 'agent',
      agentName: 'work',
      parts: [{ type: 'text', text: 'Execute the handoff.' }],
    })

    const streamingResult = applyApexEvent([streamingMessage()], idleEvent)
    expect(streamingResult).toHaveLength(1)
    expect(streamingResult[0].parts.at(-1)).toMatchObject({
      type: 'agentMessage',
      agentName: 'work',
      text: 'Execute the handoff.',
    })
  })

  it('replays live events over an older transcript load result', () => {
    const pendingLoadEvents = createApexEventBuffer()
    pendingLoadEvents.push({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: ' plus live output' } })
    pendingLoadEvents.push({ type: 'agent_end' })

    const loaded = pendingLoadEvents.replay([streamingMessage()])
    expect(pendingLoadEvents.size).toBe(2)
    expect(loaded[0].parts).toEqual([{ type: 'text', text: 'partial plus live output' }])
    expect(loaded[0].streaming).toBe(false)
  })

  it('keeps automatic continuations in the same assistant turn after an agent end', () => {
    const events: Record<string, unknown>[] = [
      { type: 'agent_end' },
      {
        type: 'custom_message', customType: 'agent_message', content: 'fallback',
        details: { message: 'Child work finished.', from: { sessionName: 'reviewer' } },
      },
      { type: 'agent_end' },
      { type: 'turn_start' },
      { type: 'tool_execution_start', toolCallId: 'next-tool', toolName: 'Read', args: { path: 'next.ts' } },
      { type: 'tool_execution_end', toolCallId: 'next-tool', toolName: 'Read', result: 'done' },
      { type: 'agent_end' },
    ]
    const assertContinuousTurn = (messages: TranscriptMessage[]) => {
      expect(messages).toHaveLength(1)
      expect(messages[0]).toMatchObject({ id: 'assistant-1', role: 'assistant', streaming: false })
      expect(messages[0].parts.map((part) => part.type)).toEqual(['text', 'agentMessage', 'toolCall', 'toolResult'])
    }

    assertContinuousTurn(events.reduce((messages, event) => applyApexEvent(messages, event), [streamingMessage()]))
    const buffered = createApexEventBuffer()
    for (const event of events) buffered.push(event)
    assertContinuousTurn(buffered.replay([streamingMessage()]))
  })

  it('renders compaction start and completion without leaving a silent assistant stream', () => {
    const started = applyApexEvent([streamingMessage()], { type: 'compaction_start', reason: 'overflow' })
    expect(started[0]).toMatchObject({ role: 'assistant', streaming: false, parts: [{ type: 'text', text: 'partial' }] })
    expect(started.at(-1)).toMatchObject({
      role: 'system', streaming: true,
      parts: [{ type: 'compaction', status: 'running', reason: 'overflow' }],
    })

    const finished = applyApexEvent(started, {
      type: 'compaction_end', reason: 'overflow', willRetry: true, aborted: false,
      result: { summary: 'Earlier work was summarized.', tokensBefore: 99_175, firstKeptEntryId: 'kept-1' },
    })
    expect(finished.at(-1)).toMatchObject({ role: 'system', streaming: false, completedAt: expect.any(Number) })
    expect(finished.at(-1)?.parts[0]).toMatchObject({
      type: 'compaction', status: 'done', reason: 'overflow', tokensBefore: 99_175,
      summary: 'Earlier work was summarized.', willRetry: true,
    })
  })

  it('does not duplicate the persisted failure outcome and end event', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_786_074_279_000)
    const events: Record<string, unknown>[] = [
      { type: 'compaction_start', reason: 'threshold' },
      {
        type: 'message_end',
        message: { role: 'custom', customType: 'compaction_outcome', content: 'Auto-compaction skipped: no model', details: { reason: 'threshold', outcome: 'skipped' } },
      },
      { type: 'compaction_end', reason: 'threshold', aborted: false, errorSeverity: 'warning', errorMessage: 'Auto-compaction skipped: no model' },
    ]
    resetTranscriptIdsForTests()
    const sequential = events.reduce((current, event) => applyApexEvent(current, event), [streamingMessage()])
    const buffered = createApexEventBuffer()
    for (const event of events) buffered.push(event)
    resetTranscriptIdsForTests()
    expect(buffered.replay([streamingMessage()])).toEqual(sequential)
    expect(sequential.filter((message) => message.parts.some((part) => part.type === 'compaction'))).toHaveLength(1)
    expect(sequential.at(-1)?.parts[0]).toMatchObject({ type: 'compaction', status: 'failed', outcome: 'skipped' })
    now.mockRestore()
  })

  it('mints distinct message ids for turns created in the same millisecond', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_786_074_279_000)
    const events: Record<string, unknown>[] = [
      { type: 'agent_start' },
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'first' } },
      { type: 'agent_end' },
      { type: 'error', message: 'boundary failed' },
      { type: 'agent_start' },
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'second' } },
    ]
    const assertDistinctIds = (messages: TranscriptMessage[]) => {
      expect(messages.length).toBeGreaterThanOrEqual(3)
      expect(new Set(messages.map((message) => message.id)).size).toBe(messages.length)
    }

    assertDistinctIds(events.reduce<TranscriptMessage[]>((current, event) => applyApexEvent(current, event), []))
    assertDistinctIds(replayApexEvents([], events))
    now.mockRestore()
  })

  it('suppresses a duplicate system row for consecutive transport failures', () => {
    const sequential = [
      { type: 'error', message: 'first failure' },
      { type: 'transport_error', error: 'second failure' },
    ].reduce((current, event) => applyApexEvent(current, event), [streamingMessage()])
    expect(sequential.filter((message) => message.role === 'system')).toHaveLength(1)

    const batched = replayApexEvents([streamingMessage()], [
      { type: 'error', message: 'first failure' },
      { type: 'transport_error', error: 'second failure' },
    ])
    expect(batched.filter((message) => message.role === 'system')).toHaveLength(1)
  })

  it('does not duplicate a compaction already present in an authoritative reload', () => {
    const loaded: TranscriptMessage[] = [{
      id: 'persisted-compaction', role: 'system',
      parts: [{ type: 'compaction', status: 'done', reason: 'overflow', tokensBefore: 99_175, firstKeptEntryId: 'kept-1', summary: 'Earlier work.' }],
    }]
    const replayed = createApexEventBuffer()
    replayed.push({ type: 'compaction_start', reason: 'overflow' })
    replayed.push({ type: 'compaction_end', reason: 'overflow', aborted: false, willRetry: true, result: { summary: 'Earlier work.', tokensBefore: 99_175, firstKeptEntryId: 'kept-1' } })
    const result = replayed.replay(loaded)
    expect(result).toHaveLength(1)
    expect(result[0].id).toBe('persisted-compaction')
  })

  it('projects live async-task-settled custom message_end events so sub-agents settle immediately', () => {
    const events: Record<string, unknown>[] = [
      { type: 'agent_start' },
      { type: 'tool_execution_start', toolCallId: 'start-1', toolName: 'task_start', args: { agent: 'scout', prompt: 'Inspect' } },
      { type: 'tool_execution_end', toolCallId: 'start-1', toolName: 'task_start', result: { content: [{ type: 'text', text: 'started task_1' }], details: { worker: { id: 'task_1', instanceId: 'inst-1', generation: 1 } } } },
      { type: 'agent_end' },
      {
        type: 'message_end',
        message: {
          role: 'custom',
          customType: 'async-task-settled',
          timestamp: 1_786_074_280_000,
          content: 'Async RPC worker settled:\ntask_1: settled  agent=scout  gen=1  turns=3',
          details: { workers: [{ id: 'task_1', agent: 'scout', lifecycle: 'settled', generation: 1, turns: 3 }] },
        },
      },
    ]
    const live = replayApexEvents([], events)
    expect(live.every((message) => !message.streaming)).toBe(true)
    expect(extractPiSessionWidgets(live).specialists).toEqual([
      expect.objectContaining({ id: 'worker:inst-1', taskId: 'task_1', status: 'done', generation: 1 }),
    ])
  })

  it('pairs out-of-order parallel task_start completions by toolCallId', () => {
    const events: Record<string, unknown>[] = [
      { type: 'agent_start' },
      { type: 'tool_execution_start', toolCallId: 'start-1', toolName: 'task_start', args: { agent: 'sidekick', prompt: 'Support page' } },
      { type: 'tool_execution_start', toolCallId: 'start-2', toolName: 'task_start', args: { agent: 'sidekick', prompt: 'Resources page' } },
      { type: 'tool_execution_start', toolCallId: 'start-3', toolName: 'task_start', args: { agent: 'sidekick', prompt: 'About page' } },
      { type: 'tool_execution_start', toolCallId: 'start-4', toolName: 'task_start', args: { agent: 'sidekick', prompt: 'Contact page' } },
      { type: 'tool_execution_end', toolCallId: 'start-1', toolName: 'task_start', result: { content: [{ type: 'text', text: 'started task_1' }], details: { worker: { id: 'task_1', instanceId: 'inst-1', generation: 1 } } } },
      { type: 'tool_execution_end', toolCallId: 'start-4', toolName: 'task_start', result: { content: [{ type: 'text', text: 'started task_4' }], details: { worker: { id: 'task_4', instanceId: 'inst-4', generation: 1 } } } },
    ]
    const live = replayApexEvents([], events)
    expect(extractPiSessionWidgets(live).specialists).toEqual([
      expect.objectContaining({ id: 'worker:inst-1', taskId: 'task_1', launchCallId: 'start-1', mission: 'Support page', status: 'running' }),
      expect.objectContaining({ id: 'start-2', launchCallId: 'start-2', mission: 'Resources page', status: 'running' }),
      expect.objectContaining({ id: 'start-3', launchCallId: 'start-3', mission: 'About page', status: 'running' }),
      expect.objectContaining({ id: 'worker:inst-4', taskId: 'task_4', launchCallId: 'start-4', mission: 'Contact page', status: 'running' }),
    ])
  })
})

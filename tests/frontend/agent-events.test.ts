import type { TranscriptMessage } from 'apex-core/types/api'
import { describe, expect, it } from 'vitest'
import { AGENT_EVENT_QUEUE_LIMIT, admitAgentEvent, contextUsageFromEvent, sessionUsageFromEvent, type PendingAgentEvent } from '../../apps/desktop/src/app/agent-events'
import { applyApexEvent, replayApexEvents } from '../../apps/desktop/src/lib/events'
import { contextDialLabel, formatSessionCost } from '../../apps/desktop/src/lib/format-cost'

describe('context usage events', () => {
  it('accepts bounded authoritative usage and preserves post-compaction unknowns', () => {
    expect(contextUsageFromEvent({
      type: 'context_usage', contextUsage: { tokens: 50_000, contextWindow: 100_000, percent: 50 },
    })).toEqual({ tokens: 50_000, contextWindow: 100_000, percent: 50 })
    expect(contextUsageFromEvent({
      type: 'context_usage', contextUsage: { tokens: null, contextWindow: 100_000, percent: null },
    })).toEqual({ tokens: null, contextWindow: 100_000, percent: null })
  })

  it('rejects malformed, negative, and unrelated payloads', () => {
    expect(contextUsageFromEvent({ type: 'message_end' })).toBeNull()
    expect(contextUsageFromEvent({ type: 'context_usage', contextUsage: { tokens: -1, contextWindow: 100, percent: 0 } })).toBeNull()
    expect(contextUsageFromEvent({ type: 'context_usage', contextUsage: { tokens: 1, contextWindow: 0, percent: 1 } })).toBeNull()
    expect(contextUsageFromEvent({ type: 'context_usage', contextUsage: { tokens: 1, contextWindow: 100, percent: Number.NaN } })).toBeNull()
  })
})

describe('session usage events', () => {
  const tokens = { input: 10_000, output: 2_000, cacheRead: 500, cacheWrite: 100, total: 12_600 }

  it('accepts cost with or without a token breakdown and a null cost', () => {
    expect(sessionUsageFromEvent({ type: 'session_usage', sessionUsage: { cost: 0.42, tokens } })).toEqual({ cost: 0.42, tokens })
    expect(sessionUsageFromEvent({ type: 'session_usage', sessionUsage: { cost: 0.42 } })).toEqual({ cost: 0.42 })
    expect(sessionUsageFromEvent({ type: 'session_usage', sessionUsage: { cost: null, tokens } })).toEqual({ cost: null, tokens })
  })

  it('rejects malformed, negative, and unrelated payloads', () => {
    expect(sessionUsageFromEvent({ type: 'context_usage', sessionUsage: { cost: 1 } })).toBeNull()
    expect(sessionUsageFromEvent({ type: 'session_usage' })).toBeNull()
    expect(sessionUsageFromEvent({ type: 'session_usage', sessionUsage: { cost: -1 } })).toBeNull()
    expect(sessionUsageFromEvent({ type: 'session_usage', sessionUsage: { cost: Number.NaN } })).toBeNull()
    expect(sessionUsageFromEvent({ type: 'session_usage', sessionUsage: { cost: '1' } })).toBeNull()
    expect(sessionUsageFromEvent({ type: 'session_usage', sessionUsage: { cost: 1, tokens: { ...tokens, output: -1 } } })).toBeNull()
    expect(sessionUsageFromEvent({ type: 'session_usage', sessionUsage: { cost: 1, tokens: { input: 1 } } })).toBeNull()
  })

  it('formats cost, treats a zero cost with spent tokens as unavailable pricing, and hides empty sessions', () => {
    expect(formatSessionCost({ cost: 0.4321, tokens })).toBe('$0.43')
    expect(formatSessionCost({ cost: 0.001, tokens })).toBe('<$0.01')
    expect(formatSessionCost({ cost: 0, tokens })).toBe('Pricing unavailable')
    expect(formatSessionCost({ cost: null, tokens })).toBe('Pricing unavailable')
    expect(formatSessionCost({ cost: 0, tokens: { ...tokens, total: 0 } })).toBeNull()
    expect(formatSessionCost({ cost: null })).toBeNull()
    expect(formatSessionCost(undefined)).toBeNull()
  })

  it('appends the session cost to the context dial label only when known', () => {
    const contextUsage = { tokens: 12_000, contextWindow: 100_000, percent: 12 }
    expect(contextDialLabel(contextUsage, undefined)).toBe('12,000 / 100,000 tokens')
    expect(contextDialLabel(contextUsage, { cost: 0.42, tokens })).toBe('12,000 / 100,000 tokens \u00b7 $0.42 session cost')
    expect(contextDialLabel(contextUsage, { cost: 0, tokens })).toBe('12,000 / 100,000 tokens \u00b7 pricing unavailable')
    expect(contextDialLabel({ tokens: null, contextWindow: 100_000, percent: null }, { cost: 0.42 })).toBe('Context usage unavailable until the next response')
  })
})

describe('agent event admission bound', () => {
  it('admits frame events until the queue bound and reports overflow past it', () => {
    const queue: PendingAgentEvent[] = []
    expect(admitAgentEvent(1, { type: 'message_update' }, null, queue, 2)).toBe('frame')
    expect(admitAgentEvent(1, { type: 'message_update' }, null, queue, 2)).toBe('frame')
    expect(admitAgentEvent(1, { type: 'message_update' }, null, queue, 2)).toBe('overflow')
    expect(queue).toHaveLength(2)
  })

  it('keeps routing to a pending transcript load regardless of queue depth', () => {
    const queue: PendingAgentEvent[] = Array.from({ length: 2 }, () => ({ generation: 1, event: {} }))
    const buffered: Record<string, unknown>[] = []
    const pendingLoad = { generation: 1, eventBuffer: { push: (event: Record<string, unknown>) => { buffered.push(event) } } }
    expect(admitAgentEvent(1, { type: 'message_update' }, pendingLoad as never, queue, 2)).toBe('transcript')
    expect(buffered).toHaveLength(1)
  })

  it('enforces the default queue limit when no override is supplied', () => {
    const queue: PendingAgentEvent[] = []
    queue.length = AGENT_EVENT_QUEUE_LIMIT - 1
    expect(admitAgentEvent(1, { type: 'message_update' }, null, queue)).toBe('frame')
    expect(admitAgentEvent(1, { type: 'message_update' }, null, queue)).toBe('overflow')
    expect(queue).toHaveLength(AGENT_EVENT_QUEUE_LIMIT)
  })
})

describe('desktop user message snapshots', () => {
  const image = { type: 'image', mimeType: 'image/png', data: 'YQ==' } as const
  const text = { type: 'text', text: 'Inspect this button' } as const
  const message: TranscriptMessage = { id: 'desktop-user', role: 'user', parts: [text, image] }

  it('shows a browser annotation after agent, goal and tool rows', () => {
    const previous: TranscriptMessage[] = [
      { id: 'agent', role: 'agent', parts: [] },
      { id: 'goal', role: 'goal', parts: [] },
      { id: 'tool', role: 'tool', parts: [] },
    ]
    const messages = [...previous, message]
    expect(replayApexEvents(previous, [{ type: 'desktop_user_message', message, messages }])).toEqual(messages)
  })

  it('keeps unrelated accepted steers and consumes only one matching text and image delivery', () => {
    const first: TranscriptMessage = { ...message, id: 'first', steerState: 'accepted', parts: [{ type: 'text', text: 'Inspect ' }, { type: 'text', text: 'this button' }, image] }
    const second = { ...first, id: 'second' }
    const unrelated: TranscriptMessage = { ...message, id: 'other', parts: [text, { ...image, data: 'Yg==' }] }
    const pending = replayApexEvents([first, second], [{ type: 'desktop_user_message', message: unrelated, messages: [unrelated] }])
    expect(pending).toEqual([unrelated, first, second])
    const messages = [unrelated, message]
    expect(replayApexEvents(pending, [{ type: 'desktop_user_message', message, messages }])).toEqual([...messages, second])
  })
})

describe('provider fallback events', () => {
  it('adds a notice for an applied fallback and resumes streaming below it', () => {
    const messages = replayApexEvents([], [
      { type: 'agent_start' },
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'before' } },
      { type: 'retry_fallback_applied', from: 'anthropic/claude-opus', to: 'anthropic/claude-sonnet', role: 'fallback' },
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'after' } },
    ])

    expect(messages).toHaveLength(3)
    expect(messages[0]?.parts).toEqual([{ type: 'text', text: 'before', partId: expect.any(String) }])
    expect(messages[1]).toMatchObject({
      role: 'system',
      parts: [{ type: 'text', text: 'Switched to anthropic/claude-sonnet due to a provider fallback (original: anthropic/claude-opus)' }],
    })
    expect(messages[2]?.parts).toEqual([{ type: 'text', text: 'after', partId: expect.any(String) }])
  })

  it('does not add a row for a succeeded fallback', () => {
    const messages = replayApexEvents([], [
      { type: 'agent_start' },
      { type: 'retry_fallback_succeeded', model: 'anthropic/claude-sonnet', role: 'fallback' },
    ])

    expect(messages).toHaveLength(1)
    expect(messages[0]?.role).toBe('assistant')
  })

  it('deduplicates identical applied fallback notices', () => {
    const messages = replayApexEvents([], [
      { type: 'retry_fallback_applied', from: 'anthropic/claude-opus', to: 'anthropic/claude-sonnet', role: 'fallback' },
      { type: 'retry_fallback_applied', from: 'anthropic/claude-opus', to: 'anthropic/claude-sonnet', role: 'fallback' },
    ])

    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      role: 'system',
      parts: [{ type: 'text', text: 'Switched to anthropic/claude-sonnet due to a provider fallback (original: anthropic/claude-opus)' }],
    })
  })

  it('ignores unrelated model events without finalizing streaming', () => {
    const messages = replayApexEvents([], [
      { type: 'agent_start' },
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'before' } },
      { type: 'model_changed' },
      { type: 'model_change', model: 'anthropic/claude-haiku', role: 'default' },
      { type: 'model_change', model: 'anthropic/claude-haiku', role: 'fallback' },
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'after' } },
    ])

    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      role: 'assistant',
      streaming: true,
      parts: [{ type: 'text', text: 'beforeafter', partId: expect.any(String) }],
    })
  })
})

describe('consecutive assistant runs and messages', () => {
  it('opens a new assistant message on agent_start after a settled turn', () => {
    const events: Record<string, unknown>[] = [
      { type: 'agent_start' },
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'First update.' } },
      { type: 'agent_end' },
      { type: 'agent_start' },
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Second update.' } },
      { type: 'agent_end' },
    ]
    const batched = replayApexEvents([], events)
    const sequential = events.reduce<TranscriptMessage[]>((current, event) => applyApexEvent(current, event), [])

    for (const result of [batched, sequential]) {
      expect(result).toHaveLength(2)
      expect(result[0]).toMatchObject({ role: 'assistant', streaming: false, parts: [{ type: 'text', text: 'First update.' }] })
      expect(result[1]).toMatchObject({ role: 'assistant', streaming: false, parts: [{ type: 'text', text: 'Second update.' }] })
    }
  })

  it('starts a new assistant message on message_start after a text-only assistant message', () => {
    const events: Record<string, unknown>[] = [
      { type: 'agent_start' },
      { type: 'message_start', message: { role: 'assistant' } },
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'First message.' } },
      { type: 'message_end', message: { role: 'assistant', stopReason: 'stop' } },
      { type: 'message_start', message: { role: 'assistant' } },
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Second message.' } },
      { type: 'message_end', message: { role: 'assistant', stopReason: 'stop' } },
      { type: 'agent_end' },
    ]
    const batched = replayApexEvents([], events)
    const sequential = events.reduce<TranscriptMessage[]>((current, event) => applyApexEvent(current, event), [])

    for (const result of [batched, sequential]) {
      expect(result).toHaveLength(2)
      expect(result[0]).toMatchObject({ role: 'assistant', streaming: false, parts: [{ type: 'text', text: 'First message.' }] })
      expect(result[1]).toMatchObject({ role: 'assistant', streaming: false, parts: [{ type: 'text', text: 'Second message.' }] })
    }
  })
})

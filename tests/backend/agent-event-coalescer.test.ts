import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentEventCoalescer } from '../../apps/desktop/electron/main/agent-event-coalescer'
import type { ApexEventEnvelope } from '../../apps/desktop/src/types/api'

const update = (delta: string, sequence: number, runtimeId = 'a', type = 'text_delta'): ApexEventEnvelope => ({
  runtimeId,
  sequence,
  event: { type: 'message_update', assistantMessageEvent: { type, delta } },
})

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it('uses one fixed deadline for interleaved streams and retains the latest sequence without mutating the input', () => {
  const sent: ApexEventEnvelope[] = []
  const queue = new AgentEventCoalescer((item) => sent.push(item))
  const first = update('one', 1)
  queue.push(first)
  queue.push(update('two', 2, 'b', 'thinking_delta'))
  vi.advanceTimersByTime(15)
  queue.push(update('!', 3))
  queue.push(update('?', 4, 'b', 'thinking_delta'))
  expect(vi.getTimerCount()).toBe(1)
  expect(sent).toEqual([])
  vi.advanceTimersByTime(1)
  expect(sent).toEqual([update('one!', 3), update('two?', 4, 'b', 'thinking_delta')])
  expect(first).toEqual(update('one', 1))
})

it('flushes only the affected runtime before barriers and emits the changed delta type immediately', () => {
  const sent: ApexEventEnvelope[] = []
  const queue = new AgentEventCoalescer((item) => sent.push(item))
  const events = [update('a', 1), update('b', 3, 'a', 'thinking_delta'), update('c', 4), { runtimeId: 'a', event: { type: 'message_end' }, sequence: 5 }]
  queue.push(update('other', 2, 'b'))
  for (const event of events) queue.push(event)
  expect(sent).toEqual(events)
  queue.dispose()
  queue.push(update('late', 6))
  expect(sent).toEqual([...events, update('other', 2, 'b')])
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps current Pi snapshots and never merges unknown metadata or different content blocks', () => {
  const sent: ApexEventEnvelope[] = []
  const queue = new AgentEventCoalescer((item) => sent.push(item))
  const snapshot = (delta: string, contentIndex: number, text: string) => ({
    runtimeId: 'a',
    event: { type: 'message_update', message: { text }, assistantMessageEvent: { type: 'text_delta', delta, contentIndex, partial: { text } } },
  })
  queue.push(snapshot('x', 0, 'x'))
  queue.push(snapshot('y', 0, 'xy'))
  queue.push(snapshot('z', 1, 'z'))
  const extra = { runtimeId: 'a', event: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '!', extra: true } } }
  queue.push(extra)
  expect(sent).toEqual([snapshot('xy', 0, 'xy'), snapshot('z', 1, 'z'), extra])
})

it('bounds merged UTF-8 bytes without dropping data', () => {
  const send = vi.fn()
  const queue = new AgentEventCoalescer(send)
  queue.push(update('é'.repeat(32_767), 1))
  queue.push(update('abc', 2))
  expect(send).toHaveBeenCalledTimes(2)
  expect(send).toHaveBeenLastCalledWith(update('abc', 2))
})

it('coalesces Native envelopes stamped with harness while keeping harnesses separated', () => {
  const sent: ApexEventEnvelope[] = []
  const queue = new AgentEventCoalescer((item) => sent.push(item))
  queue.push({ ...update('hel', 1, 'nat-1'), harness: 'native' })
  queue.push({ ...update('lo', 2, 'nat-1'), harness: 'native' })
  vi.advanceTimersByTime(16)
  expect(sent).toEqual([{ ...update('hello', 2, 'nat-1'), harness: 'native' }])
  queue.push({ ...update('a', 3, 'shared'), harness: 'pi' })
  queue.push({ ...update('b', 4, 'shared'), harness: 'native' })
  vi.advanceTimersByTime(16)
  expect(sent.slice(1)).toEqual([
    { ...update('a', 3, 'shared'), harness: 'pi' },
    { ...update('b', 4, 'shared'), harness: 'native' },
  ])
})

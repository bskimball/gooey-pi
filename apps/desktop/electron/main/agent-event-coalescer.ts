import { isRecord } from 'apex-core/validation'
import type { ApexEventEnvelope } from '../../src/types/api'

const MAX_DELTA_BYTES = 64 * 1024

function streamingDelta(envelope: ApexEventEnvelope) {
  const { event } = envelope
  const update = event.assistantMessageEvent
  if (event.type !== 'message_update' || !isRecord(update)) return
  const { type, delta, contentIndex } = update
  if ((type !== 'text_delta' && type !== 'thinking_delta') || typeof delta !== 'string') return
  // Pi's message and partial are cumulative snapshots. Keep the newest, never merge unknown payloads.
  if (Object.keys(envelope).some((key) => !['runtimeId', 'event', 'sequence', 'harness'].includes(key))) return
  if (envelope.harness !== undefined && envelope.harness !== 'pi' && envelope.harness !== 'native') return
  if (Object.keys(event).some((key) => !['type', 'assistantMessageEvent', 'message'].includes(key))) return
  if (Object.keys(update).some((key) => !['type', 'delta', 'contentIndex', 'partial'].includes(key))) return
  if (contentIndex !== undefined && !Number.isSafeInteger(contentIndex)) return
  if (event.message !== undefined && !isRecord(event.message)) return
  if (update.partial !== undefined && !isRecord(update.partial)) return
  return { type, delta, contentIndex, update, bytes: Buffer.byteLength(delta) }
}

interface Pending {
  envelope: ApexEventEnvelope
  stream: NonNullable<ReturnType<typeof streamingDelta>>
}

export class AgentEventCoalescer {
  private readonly pending = new Map<string, Pending>()
  private timer?: NodeJS.Timeout
  private disposed = false

  constructor(
    private readonly emit: (envelope: ApexEventEnvelope) => void,
    private readonly flushIntervalMs = 16,
  ) {}

  push(envelope: ApexEventEnvelope): void {
    if (this.disposed) return
    const { runtimeId, event } = envelope
    const stream = streamingDelta(envelope)
    const previous = this.pending.get(runtimeId)
    if (!stream || stream.bytes >= MAX_DELTA_BYTES) {
      this.flush(runtimeId)
      this.emit(envelope)
      return
    }
    if (previous) {
      const prior = previous.stream
      if (
        previous.envelope.harness !== envelope.harness ||
        prior.type !== stream.type ||
        prior.contentIndex !== stream.contentIndex ||
        prior.bytes + stream.bytes > MAX_DELTA_BYTES ||
        (previous.envelope.event.message !== undefined && event.message === undefined) ||
        (prior.update.partial !== undefined && stream.update.partial === undefined)
      ) {
        this.flush(runtimeId)
        this.emit(envelope)
        return
      }
      stream.delta = prior.delta + stream.delta
      stream.bytes += prior.bytes
      envelope = { ...envelope, event: { ...event, assistantMessageEvent: { ...stream.update, delta: stream.delta } } }
    }
    this.pending.set(runtimeId, { envelope, stream })
    this.timer ??= setTimeout(() => this.flush(), this.flushIntervalMs).unref()
  }

  flush(runtimeId?: string): void {
    if (runtimeId === undefined) {
      for (const id of [...this.pending.keys()]) this.flush(id)
      return
    }
    const entry = this.pending.get(runtimeId)
    if (!entry) return
    this.pending.delete(runtimeId)
    if (!this.pending.size) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    this.emit(entry.envelope)
  }

  dispose(): void {
    this.disposed = true
    this.flush()
  }
}

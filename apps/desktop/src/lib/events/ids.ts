import type { MessagePart } from 'apex-core/types/api'

/** Resume the local sequence from existing IDs so replay is independent of other sessions and batch boundaries. */
export function createTranscriptIds(messageId?: string) {
  const prefix = messageId === undefined ? '-local-' : `-${messageId}-local-`
  let sequence = 0
  function next(kind: string) {
    return `${kind}${prefix}${++sequence}`
  }
  return {
    next,
    reserve(id: string) {
      const index = id.lastIndexOf(prefix)
      if (index < 0) return
      const ordinal = Number(id.slice(index + prefix.length))
      if (Number.isSafeInteger(ordinal)) sequence = Math.max(sequence, ordinal)
    },
    withPartId<Part extends MessagePart>(part: Part): Part {
      return { ...part, partId: next('part') }
    },
  }
}

/** Retained for older replay tests. Each replay now owns its sequence. */
export function resetTranscriptIdsForTests(): void {}

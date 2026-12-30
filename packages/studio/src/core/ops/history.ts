import type { Actor, StudioDocument, StudioOp, StudioTransaction } from '../schema/index'
import { applyStudioTransaction } from './apply'

export interface StudioHistoryEntry {
  txId: string
  actor: Actor
  label: string
  at: number
  forwardOps: readonly StudioOp[]
  inverseOps: readonly StudioOp[]
}

export class StudioHistory {
  private readonly past: StudioHistoryEntry[] = []
  private readonly future: StudioHistoryEntry[] = []
  constructor(private readonly maxEntries = 100) {
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 0) throw new RangeError('Invalid history capacity')
  }
  get undoDepth() {
    return this.past.length
  }
  get redoDepth() {
    return this.future.length
  }
  get canUndo() {
    return this.undoDepth > 0
  }
  get canRedo() {
    return this.redoDepth > 0
  }
  peekUndo() {
    return this.past.at(-1)
  }
  peekRedo() {
    return this.future.at(-1)
  }
  clear() {
    this.past.length = 0
    this.future.length = 0
  }
  push(entry: StudioHistoryEntry) {
    this.future.length = 0
    this.past.push(entry)
    if (this.past.length > this.maxEntries) this.past.shift()
  }
  undo(doc: StudioDocument, nextSeq: number, now = Date.now()) {
    return this.replay('undo', doc, nextSeq, now)
  }
  redo(doc: StudioDocument, nextSeq: number, now = Date.now()) {
    return this.replay('redo', doc, nextSeq, now)
  }
  private replay(direction: 'undo' | 'redo', doc: StudioDocument, nextSeq: number, at: number) {
    const undo = direction === 'undo'
    const from = undo ? this.past : this.future
    const to = undo ? this.future : this.past
    const entry = from.at(-1)
    if (!entry) return null
    const transaction: StudioTransaction = {
      txId: [direction, entry.txId, nextSeq].join('-'),
      ...(undo ? { undoOf: entry.txId } : {}),
      actor: entry.actor,
      label: (undo ? 'Undo ' : 'Redo ') + entry.label,
      seq: nextSeq,
      at,
      ops: undo ? entry.inverseOps : entry.forwardOps,
    }
    const { document } = applyStudioTransaction(doc, transaction)
    from.pop()
    to.push(entry)
    return { document, entry, transaction }
  }
}

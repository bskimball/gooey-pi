import { assign, setup, transition } from 'xstate'
import type { CoordinatorAlertItem, SessionWatchRecord } from 'apex-core/types/api'

type LifecycleEvent = { type: 'start' | 'failed' | 'completed' }
const watchLifecycle = setup<Pick<SessionWatchRecord, 'persistent'>, LifecycleEvent>({}).createMachine({
  context: { persistent: false },
  initial: 'watching',
  states: {
    watching: {
      on: {
        failed: { guard: ({ context }) => !context.persistent, target: 'triggered' },
        completed: { guard: ({ context }) => !context.persistent, target: 'resolved' },
      },
    },
    triggered: { on: { start: 'watching' } },
    resolved: { type: 'final' },
  },
})

export function nextWatchState(row: SessionWatchRecord, type: LifecycleEvent['type']) {
  const current = watchLifecycle.resolveState({ value: row.state, context: { persistent: row.persistent } })
  return transition(watchLifecycle, current, { type })[0].value
}

export interface WatchEvidence {
  item: CoordinatorAlertItem
  watch: SessionWatchRecord
  dialogTitle?: string
  error?: string
  assistant?: string
  urgent: boolean
}

/** One actor per batch. The outer deadline never restarts when more evidence arrives. */
export const watchBatchMachine = setup({
  types: {
    context: {} as { entries: WatchEvidence[]; sla: number },
    input: {} as { sla: number },
    events: {} as { type: 'ADD'; entry: WatchEvidence } | { type: 'FINISH'; digest?: string },
  },
  delays: { sla: ({ context }) => context.sla },
  actions: {
    append: assign({
      entries: ({ context: { entries }, event }) => {
        if (event.type !== 'ADD') return entries
        const next = event.entry
        const nextIsDialog = next.item.event === 'waiting_for_user'
        const index = entries.findIndex(
          (entry) => entry.watch.id === next.watch.id && (entry.item.event === 'waiting_for_user') === nextIsDialog,
        )
        if (index < 0) return [...entries, next]
        const updated = entries.slice()
        updated[index] = { ...next, urgent: entries[index].urgent || next.urgent }
        return updated
      },
    }),
    wake: () => {},
    deliver: () => {},
  },
}).createMachine({
  id: 'watchBatch',
  context: ({ input }) => ({ entries: [], sla: input.sla }),
  initial: 'collecting',
  states: {
    collecting: {
      initial: 'normal',
      after: { 2000: '#watchBatch.briefing' },
      on: { ADD: { actions: 'append' } },
      states: {
        normal: { on: { ADD: { guard: ({ event }) => event.entry.urgent, target: 'urgent', actions: 'append' } } },
        urgent: { after: { 500: '#watchBatch.briefing' } },
      },
    },
    briefing: {
      entry: 'wake',
      after: { sla: 'delivered' },
      on: { FINISH: 'delivered' },
    },
    delivered: { type: 'final', entry: 'deliver' },
  },
})

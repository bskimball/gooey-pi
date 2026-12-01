import type { QuotaOverview } from 'apex-core/types/api'
import { assign, setup } from 'xstate'

export type QuotaRefreshResult = Omit<QuotaOverview, 'refreshing'>

type Context = { overview: QuotaOverview; pending: Promise<QuotaOverview> | null }
type Event = { type: 'START' } | { type: 'REFRESH'; pending: Promise<QuotaOverview> } | { type: 'SUCCEEDED'; overview: QuotaRefreshResult } | { type: 'FAILED' } | { type: 'DISPOSE' }

export const quotaLifecycleMachine = setup({
  types: { context: {} as Context, events: {} as Event, input: {} as QuotaOverview },
  actions: {
    clearRefresh: assign({
      pending: null,
      overview: ({ context }) => (context.overview.refreshing ? { ...context.overview, refreshing: false } : context.overview),
    }),
  },
}).createMachine({
  id: 'quotaMonitor',
  initial: 'stopped',
  context: ({ input }) => ({ overview: input, pending: null }),
  on: { DISPOSE: { target: '.disposed', actions: 'clearRefresh' } },
  states: {
    stopped: { on: { START: 'idle' } },
    idle: {
      on: {
        REFRESH: {
          target: 'refreshing',
          actions: assign({ pending: ({ event }) => event.pending, overview: ({ context }) => ({ ...context.overview, refreshing: true }) }),
        },
      },
    },
    refreshing: {
      on: {
        SUCCEEDED: {
          target: 'idle',
          actions: assign({ pending: null, overview: ({ event }) => ({ ...event.overview, refreshing: false }) }),
        },
        FAILED: { target: 'idle', actions: 'clearRefresh' },
      },
    },
    disposed: { type: 'final' },
  },
})

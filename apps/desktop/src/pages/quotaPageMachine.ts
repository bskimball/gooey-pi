import { assign, fromPromise, setup } from 'xstate'
import type { ApexApi, QuotaOverview } from '@/types/api'

export type Metric = 'quota' | 'activity'
type Context = { filter: string; metric: Metric; inspected: string | null; error: string | null }
type Event = { type: 'FILTER'; id: string } | { type: 'METRIC'; metric: Metric } | { type: 'INSPECT'; id: string } | { type: 'REFRESH' }

export function createQuotaPageMachine(quota: ApexApi['quota'] | null, cacheOverview: (snapshot: QuotaOverview) => void) {
  return setup({
    types: { context: {} as Context, events: {} as Event },
    actors: {
      refreshOverview: fromPromise(() => {
        if (!quota) throw new Error('Desktop telemetry unavailable')
        return quota.refresh()
      }),
    },
  }).createMachine({
    id: 'quotaPage',
    initial: 'idle',
    context: { filter: 'all', metric: 'quota', inspected: null, error: null },
    on: {
      FILTER: { actions: assign({ filter: ({ event }) => event.id }) },
      METRIC: { actions: assign({ metric: ({ event }) => event.metric, inspected: null }) },
      INSPECT: { actions: assign({ inspected: ({ event }) => event.id }) },
    },
    states: {
      idle: { on: { REFRESH: 'refreshing' } },
      refreshing: {
        entry: assign({ error: null }),
        invoke: {
          src: 'refreshOverview',
          onDone: { target: 'idle', actions: ({ event }) => cacheOverview(event.output) },
          onError: { target: 'error', actions: assign({ error: ({ event }) => (event.error instanceof Error ? event.error.message : 'Quota refresh failed. Try again.') }) },
        },
      },
      error: { on: { REFRESH: 'refreshing' } },
    },
  })
}

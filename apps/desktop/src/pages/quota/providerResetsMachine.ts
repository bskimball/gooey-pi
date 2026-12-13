import { assertEvent, assign, fromPromise, setup } from 'xstate'
import type { ApexApi, QuotaResetOutcome } from '@/types/api'

type Review = { type: 'REVIEW'; quota: Pick<ApexApi['quota'], 'useCodexReset'> }
const actors = {
  redeem: fromPromise<QuotaResetOutcome, Review['quota']>(async ({ input }) => input.useCodexReset()),
}

export const providerResetsMachine = setup<{ outcome: QuotaResetOutcome | null }, Review, typeof actors>({ actors }).createMachine({
  id: 'providerResets',
  initial: 'idle',
  context: { outcome: null },
  states: {
    idle: { on: { REVIEW: 'pending' } },
    pending: {
      entry: assign({ outcome: null }),
      invoke: {
        src: 'redeem',
        input: ({ event }) => {
          assertEvent(event, 'REVIEW')
          return event.quota
        },
        onDone: { target: 'done', actions: assign({ outcome: ({ event }) => event.output }) },
        onError: { target: 'done', actions: assign({ outcome: 'unknown' }) },
      },
    },
    done: { on: { REVIEW: 'pending' } },
  },
})

import { assign, fromPromise, setup } from 'xstate'
import { errorMessage } from '@/lib/errors'

type Reset = () => Promise<void> | void
type Event = { type: 'REQUEST' } | { type: 'CANCEL' } | { type: 'CONFIRM'; reset: Reset }
const types: { events?: Event; context?: { resetError: string } } = {}

export const browserResetMachine = setup({
  types,
  actors: { reset: fromPromise<void, Reset>(async ({ input }) => input()) },
}).createMachine({
  id: 'browserReset',
  context: { resetError: '' },
  initial: 'idle',
  states: {
    idle: { on: { REQUEST: 'confirming' } },
    confirming: { entry: assign({ resetError: '' }), on: { CANCEL: 'idle', CONFIRM: 'resetting' } },
    resetting: {
      entry: assign({ resetError: '' }),
      invoke: {
        src: 'reset',
        input: ({ event }) => {
          if (event.type !== 'CONFIRM') throw new Error('Reset requires confirmation')
          return event.reset
        },
        onDone: 'idle',
        onError: { target: 'error', actions: assign({ resetError: ({ event }) => errorMessage(event.error) }) },
      },
    },
    error: { on: { CANCEL: 'idle', CONFIRM: 'resetting', REQUEST: 'confirming' } },
  },
})

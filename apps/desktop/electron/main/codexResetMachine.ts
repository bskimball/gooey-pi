import { randomUUID } from 'node:crypto'
import { assign, setup, type ActorRefFrom } from 'xstate'

type Retry = { credit: string; key: string }
type Context = { reader: string | undefined; retry: Retry | undefined }
type Event =
  | { type: 'OBSERVE'; reader: string | undefined }
  | { type: 'REDEEM' }
  | { type: 'SUBMIT'; retry: Retry }
  | { type: 'NO_USABLE_CREDIT' }
  | { type: 'CONFIRMED' }
  | { type: 'REFRESH' }
  | { type: 'FINISH' }

export const codexResetMachine = setup<Context, Event>({}).createMachine({
  id: 'codexReset',
  initial: 'idle',
  context: { reader: undefined, retry: undefined },
  on: { OBSERVE: { actions: assign({ reader: ({ event }) => event.reader }) } },
  states: {
    idle: { on: { REDEEM: 'busy' } },
    busy: {
      initial: 'reviewing',
      on: { FINISH: 'idle' },
      states: {
        reviewing: {
          on: {
            SUBMIT: { target: 'submitted', actions: assign({ retry: ({ event }) => event.retry }) },
            NO_USABLE_CREDIT: 'refreshRequired',
          },
        },
        submitted: {
          on: {
            CONFIRMED: { target: 'refreshRequired', actions: assign({ retry: undefined }) },
            REFRESH: 'refreshing',
          },
        },
        refreshRequired: { on: { REFRESH: 'refreshing' } },
        refreshing: { entry: assign({ reader: undefined }) },
      },
    },
  },
})

// A lost response may have spent this credit. Only a decoded result clears its request ID.
export function submitCredit(actor: ActorRefFrom<typeof codexResetMachine>, credit: string): string {
  const { retry } = actor.getSnapshot().context
  const key = retry?.credit === credit ? retry.key : randomUUID()
  actor.send({ type: 'SUBMIT', retry: { credit, key } })
  return key
}

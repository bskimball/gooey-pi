import { assign, fromPromise, raise, setup } from 'xstate'
import { errorMessage } from '@/lib/errors'
import type { HandoffApi, HandoffRecord } from '@/types/api'
import type { HandoffDialogProps } from './HandoffDialog'

export interface Draft extends Omit<HandoffDialogProps, 'api' | 'onClose' | 'onSent'> {
  onAccepted?(): void
}
export interface Confirmation {
  type: 'close' | 'return'
  record: HandoffRecord
}

interface Context {
  api?: HandoffApi
  records: HandoffRecord[]
  failure?: string
  draft?: Draft
  action?: Confirmation
}

type Event =
  | { type: 'RESET'; api?: HandoffApi }
  | { type: 'REFRESH' }
  | { type: 'COMPOSE'; draft: Draft }
  | { type: 'CONFIRM'; action: Confirmation }
  | { type: 'DISMISS' }
  | { type: 'SUBMIT' }
  | { type: 'FAILED' }
  | { type: 'FINISHED' }

const actors = {
  list: fromPromise<HandoffRecord[], HandoffApi | undefined>(({ input }) => (input ? input.list() : Promise.resolve([]))),
}

export const handoffHubMachine = setup<Context, Event, typeof actors>({ actors }).createMachine({
  id: 'handoffHub',
  type: 'parallel',
  context: { records: [] },
  states: {
    records: {
      initial: 'idle',
      on: {
        RESET: { target: '.loading', actions: assign(({ event }) => ({ api: event.api, records: [], failure: undefined })) },
        REFRESH: { target: '.loading' },
      },
      states: {
        idle: {},
        loading: {
          invoke: {
            src: 'list',
            input: ({ context }) => context.api,
            onDone: { target: 'ready', actions: assign(({ event }) => ({ records: event.output, failure: undefined })) },
            onError: { target: 'failed', actions: assign(({ event }) => ({ records: [], failure: errorMessage(event.error) })) },
          },
        },
        ready: {},
        failed: {},
      },
    },
    modal: {
      initial: 'idle',
      on: {
        RESET: '.idle',
        COMPOSE: { target: '.composing', actions: assign(({ event }) => ({ draft: event.draft, action: undefined })) },
        CONFIRM: { target: '.confirming', actions: assign(({ event }) => ({ action: event.action, draft: undefined })) },
      },
      states: {
        idle: { entry: assign({ draft: undefined, action: undefined }) },
        composing: { on: { DISMISS: 'idle', FINISHED: { target: 'idle', actions: raise({ type: 'REFRESH' }) } } },
        confirming: { on: { DISMISS: 'idle', SUBMIT: 'submitting' } },
        submitting: { on: { FAILED: 'confirming', FINISHED: { target: 'idle', actions: raise({ type: 'REFRESH' }) } } },
      },
    },
  },
})

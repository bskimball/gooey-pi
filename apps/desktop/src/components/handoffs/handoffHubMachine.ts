import { assign, fromPromise, raise, setup } from 'xstate'
import { errorMessage } from '@/lib/errors'
import type { HandoffApi, HandoffAttentionKind, HandoffOpenAlertPayload, HandoffRecord } from '@/types/api'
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
  hydrated: boolean
  seenAttention: Record<string, string>
  pendingAlert?: HandoffRecord
  openAlert?: HandoffOpenAlertPayload
  failure?: string
  draft?: Draft
  action?: Confirmation
}

type Event =
  | { type: 'RESET'; api?: HandoffApi }
  | { type: 'REFRESH' }
  | { type: 'OPEN_ALERT'; payload: HandoffOpenAlertPayload }
  | { type: 'ACK_ALERT' }
  | { type: 'ACK_OPEN' }
  | { type: 'COMPOSE'; draft: Draft }
  | { type: 'CONFIRM'; action: Confirmation }
  | { type: 'DISMISS' }
  | { type: 'SUBMIT' }
  | { type: 'FAILED' }
  | { type: 'FINISHED' }

export function attentionKind(record: HandoffRecord): HandoffAttentionKind | undefined {
  if (record.status === 'proposed' || record.status === 'needs_user') return record.status
  if (record.status === 'ready' && !record.returnedAt) return 'ready'
}

function loaded(context: Context, records: HandoffRecord[]) {
  const seenAttention: Record<string, string> = {}
  let pendingAlert: HandoffRecord | undefined
  for (const record of records) {
    const kind = attentionKind(record)
    if (!kind) continue
    seenAttention[record.id] = kind
    if (!context.hydrated || context.seenAttention[record.id] === kind || context.openAlert?.handoffId === record.id) continue
    if (kind === 'proposed' && context.draft?.proposal?.id === record.id) continue
    if (kind === 'ready' && context.action?.type === 'return' && context.action.record.id === record.id) continue
    if (!pendingAlert || record.updatedAt > pendingAlert.updatedAt) pendingAlert = record
  }
  return { records, hydrated: true, seenAttention, pendingAlert, failure: undefined }
}

const actors = {
  list: fromPromise<HandoffRecord[], HandoffApi | undefined>(({ input }) => (input ? input.list() : Promise.resolve([]))),
}

export const handoffHubMachine = setup<Context, Event, typeof actors>({ actors }).createMachine({
  id: 'handoffHub',
  type: 'parallel',
  context: { records: [], hydrated: false, seenAttention: {} },
  states: {
    records: {
      initial: 'idle',
      on: {
        RESET: {
          target: '.loading',
          actions: assign(({ event }) => ({ api: event.api, records: [], failure: undefined, hydrated: false, seenAttention: {}, pendingAlert: undefined, openAlert: undefined })),
        },
        OPEN_ALERT: [
          {
            guard: ({ context, event }) => context.records.some((r) => r.id === event.payload.handoffId && (event.payload.kind === 'needs_user' || attentionKind(r) === event.payload.kind)),
            actions: assign({ openAlert: ({ event }) => event.payload }),
          },
          { target: '.loading', actions: assign({ openAlert: ({ event }) => event.payload }) },
        ],
        ACK_ALERT: { actions: assign({ pendingAlert: undefined }) },
        ACK_OPEN: { actions: assign({ openAlert: undefined }) },
        REFRESH: { target: '.loading' },
      },
      states: {
        idle: {},
        loading: {
          invoke: {
            src: 'list',
            input: ({ context }) => context.api,
            onDone: { target: 'ready', actions: assign(({ context, event }) => loaded(context, event.output)) },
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

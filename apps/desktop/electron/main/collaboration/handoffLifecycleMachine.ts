import type { HandoffRecord } from 'apex-core/types/api'
import { setup, transition } from 'xstate'

export type DeliveryOutcome =
  | { type: 'DELIVERY_SUCCEEDED'; status: 'queued' | 'delivered' }
  | { type: 'DELIVERY_SUCCEEDED'; status: 'ready'; returnedAt: string }
  | { type: 'DELIVERY_FAILED' }
  | { type: 'DELIVERY_DEFERRED' }

type Event =
  | { type: 'REVISE' }
  | { type: 'BEGIN_SEND' }
  | { type: 'BEGIN_RETURN' }
  | DeliveryOutcome
  | { type: 'RECOVER_INTERRUPTED' }
  | { type: 'UPDATE_PROGRESS'; status: 'working' | 'needs_user' | 'ready' }
  | { type: 'CLOSE' }

const lifecycle = setup<Pick<HandoffRecord, 'returnedAt'>, Event>({})
const active = lifecycle.createStateConfig({
  tags: 'active',
  on: {
    UPDATE_PROGRESS: [
      { guard: ({ event }) => event.status === 'working', target: 'working' },
      { guard: ({ event }) => event.status === 'needs_user', target: 'needs_user' },
      { guard: ({ event }) => event.status === 'ready', target: 'ready' },
    ],
    CLOSE: 'closed',
  },
})

const handoffLifecycleMachine = lifecycle.createMachine({
  id: 'handoffLifecycle',
  initial: 'proposed',
  states: {
    proposed: {
      on: {
        REVISE: 'proposed',
        BEGIN_SEND: { guard: ({ context }) => !context.returnedAt, target: 'sending' },
        CLOSE: 'closed',
      },
    },
    sending: {
      on: {
        DELIVERY_SUCCEEDED: [
          { guard: ({ event }) => event.status === 'queued', target: 'queued' },
          { guard: ({ event }) => event.status === 'delivered', target: 'delivered' },
          { guard: ({ event }) => event.status === 'ready', target: 'ready' },
        ],
        DELIVERY_FAILED: 'failed',
        DELIVERY_DEFERRED: 'ready',
        RECOVER_INTERRUPTED: 'failed',
      },
    },
    queued: active,
    delivered: active,
    working: active,
    needs_user: active,
    ready: {
      on: {
        BEGIN_RETURN: { guard: ({ context }) => !context.returnedAt, target: 'sending' },
        CLOSE: 'closed',
      },
    },
    closed: { on: { CLOSE: 'closed' } },
    failed: { on: { CLOSE: 'closed' } },
  },
})

function restore(row: HandoffRecord) {
  return handoffLifecycleMachine.resolveState({ value: row.status, context: { returnedAt: row.returnedAt } })
}

export function isActiveHandoff(row: HandoffRecord): boolean {
  return restore(row).hasTag('active')
}

export function nextHandoffStatus(row: HandoffRecord, event: Event): HandoffRecord['status'] {
  const current = restore(row)
  if (!current.can(event)) {
    switch (event.type) {
      case 'REVISE':
        throw new Error('Only proposals can be revised')
      case 'BEGIN_SEND':
      case 'BEGIN_RETURN':
        throw new Error('Handoff is not available for delivery')
      case 'UPDATE_PROGRESS':
        throw new Error(current.hasTag('active') ? 'Invalid handoff status' : 'Handoff is not active')
      case 'CLOSE':
        throw new Error('Handoff delivery is in progress')
      default:
        throw new Error('Handoff changed during delivery')
    }
  }
  const [next] = transition(handoffLifecycleMachine, current, event)
  return next.value
}

import { assign, fromPromise, setup } from 'xstate'
import { errorMessage } from '@/lib/errors'
import type { HandoffDestination, PromptDeliveryIntent } from '@/types/api'
import type { HandoffDialogProps } from './HandoffDialog'
import { isWaitingDestination, resolveDestinationSessionId } from './handoff-meta'

type Input = Omit<HandoffDialogProps, 'onClose' | 'onSent'>
interface Fields {
  assignment: string
  context: string
  deliverable: string
  due: string
  sourceLabel: string
  intent: PromptDeliveryIntent
  showOptional: boolean
  selectedTargetId: string
  destinationQuery: string
}
interface Context extends Fields {
  input: Input
  destinations: HandoffDestination[]
  destinationsError: string
  sendError: string
}

type Event = { type: 'LOAD'; input: Input } | { type: 'CHANGE'; fields: Partial<Fields> } | { type: 'RETRY' | 'EDIT' | 'REVIEW' | 'SEND' | 'SENT' } | { type: 'SEND_FAILED'; error: string }

function fields({ proposal, initialText, initialTargetSessionId, initialSearch, initialContext, initialDeliverable, initialDue, initialSourceLabel, initialIntent }: Input): Fields {
  const context = (proposal ? proposal.context : initialContext) ?? ''
  const deliverable = (proposal ? proposal.deliverable : initialDeliverable) ?? ''
  const due = (proposal ? proposal.due : initialDue) ?? ''
  const sourceLabel = (proposal ? proposal.sourceLabel : initialSourceLabel) ?? ''
  return {
    assignment: proposal?.assignment ?? initialText,
    context,
    deliverable,
    due,
    sourceLabel,
    intent: proposal?.intent ?? initialIntent ?? 'queue',
    showOptional: Boolean(context || deliverable || due || sourceLabel),
    selectedTargetId: proposal?.target.sessionId ?? initialTargetSessionId ?? '',
    destinationQuery: proposal ? '' : (initialSearch ?? ''),
  }
}

function resolveSelection({ input, selectedTargetId, destinationQuery }: Context, destinations: HandoffDestination[]) {
  const { proposal, initialTargetSessionId, initialSearch } = input
  const target = proposal
    ? resolveDestinationSessionId(destinations, proposal.target.sessionId, proposal.target.kind)
    : initialTargetSessionId
      ? resolveDestinationSessionId(destinations, initialTargetSessionId, initialTargetSessionId === 'chief' ? 'chief' : undefined)
      : ''
  if (!proposal && initialTargetSessionId && target) destinationQuery = ''
  if (!selectedTargetId || !destinations.some((item) => item.sessionId === selectedTargetId)) {
    selectedTargetId = target
    if (!proposal && !initialTargetSessionId) {
      const query = initialSearch?.trim().toLowerCase()
      if (query) {
        const matches = destinations.filter((item) => [item.projectName, item.title].join(' ').toLowerCase() === query)
        if (matches.length === 1) selectedTargetId = matches[0].sessionId
      } else if (destinations.length === 1 && !isWaitingDestination(destinations[0].status)) {
        selectedTargetId = destinations[0].sessionId
      }
    }
  }
  return { destinations, selectedTargetId, destinationQuery }
}

export const handoffDialogMachine = setup({
  types: { context: {} as Context, events: {} as Event, input: {} as Input },
  actors: {
    load: fromPromise<HandoffDestination[], Input>(({ input }) => input.api.destinations(input.sourceSessionId)),
  },
}).createMachine({
  id: 'handoffDialog',
  type: 'parallel',
  context: ({ input }) => ({ input, ...fields(input), destinations: [], destinationsError: '', sendError: '' }),
  states: {
    destinations: {
      initial: 'loading',
      on: {
        LOAD: { target: '.loading', actions: assign(({ event }) => ({ input: event.input })) },
        RETRY: '.loading',
      },
      states: {
        loading: {
          entry: assign({ destinationsError: '' }),
          invoke: {
            src: 'load',
            input: ({ context }) => context.input,
            onDone: { target: 'loaded', actions: assign(({ context, event }) => resolveSelection(context, event.output)) },
            onError: { target: 'error', actions: assign(({ event }) => ({ destinations: [], destinationsError: errorMessage(event.error) })) },
          },
        },
        loaded: {},
        error: {},
      },
    },
    flow: {
      initial: 'compose',
      on: {
        LOAD: {
          guard: ({ context: { input }, event }) =>
            input.proposal?.id !== event.input.proposal?.id ||
            input.sourceSessionId !== event.input.sourceSessionId ||
            input.initialTargetSessionId !== event.input.initialTargetSessionId ||
            input.initialContext !== event.input.initialContext ||
            input.initialDeliverable !== event.input.initialDeliverable ||
            input.initialDue !== event.input.initialDue ||
            input.initialSourceLabel !== event.input.initialSourceLabel ||
            input.initialIntent !== event.input.initialIntent ||
            input.parentId !== event.input.parentId ||
            input.initialSearch !== event.input.initialSearch,
          target: '.compose',
          actions: assign(({ event }) => ({ ...fields(event.input), sendError: '' })),
        },
      },
      states: {
        compose: {
          on: {
            CHANGE: { actions: assign(({ event }) => ({ ...event.fields, sendError: '' })) },
            REVIEW: { target: 'review', actions: assign({ sendError: '' }) },
            SEND: { target: 'sending', actions: assign({ sendError: '' }) },
          },
        },
        review: {
          on: {
            EDIT: { target: 'compose', actions: assign({ sendError: '' }) },
            SEND: { target: 'sending', actions: assign({ sendError: '' }) },
          },
        },
        sending: {
          on: {
            SENT: [
              { guard: ({ context }) => Boolean(context.input.proposal), target: 'review' },
              { target: 'compose' },
            ],
            SEND_FAILED: [
              { guard: ({ context }) => Boolean(context.input.proposal), target: 'review', actions: assign(({ event }) => ({ sendError: event.error })) },
              { target: 'compose', actions: assign(({ event }) => ({ sendError: event.error })) },
            ],
          },
        },
      },
    },
  },
})

import { assign, setup, transition } from 'xstate'

/**
 * One specialist's lifecycle as reported by the parent's task_* receipts and
 * durable worker sidecars. Replaying events through this machine guarantees
 * that a terminal outcome is only reopened by a newer generation, never by a
 * stale settlement, late abort/close, or same-generation running snapshot.
 */
export type SpecialistStatus = 'running' | 'waiting' | 'done' | 'error' | 'stopped' | 'closed'

export interface SpecialistContext {
  generation: number | undefined
}

export interface SpecialistState {
  status: SpecialistStatus
  generation?: number
}

export type SpecialistEvent =
  | { type: 'NEW_GENERATION'; generation?: number }
  | { type: 'RUNNING'; generation?: number }
  | { type: 'UI_REQUESTS'; waiting: boolean; generation?: number }
  | { type: 'SETTLED'; generation?: number }
  | { type: 'FAILED'; generation?: number }
  | { type: 'ABORTED'; generation?: number }
  | { type: 'CLOSED'; generation?: number }

const isCurrentOrNewer = (current: number | undefined, incoming: number | undefined): boolean =>
  incoming === undefined || current === undefined || incoming >= current

const isNewer = (current: number | undefined, incoming: number | undefined): boolean =>
  incoming !== undefined && current !== undefined && incoming > current

export const specialistMachine = setup({
  types: {
    context: {} as SpecialistContext,
    events: {} as SpecialistEvent,
  },
  guards: {
    isCurrentOrNewerGeneration: ({ context, event }) => isCurrentOrNewer(context.generation, event.generation),
    isNewerGeneration: ({ context, event }) => isNewer(context.generation, event.generation),
    waiting: ({ context, event }) =>
      event.type === 'UI_REQUESTS' && event.waiting && isCurrentOrNewer(context.generation, event.generation),
    notWaiting: ({ context, event }) =>
      event.type === 'UI_REQUESTS' && !event.waiting && isCurrentOrNewer(context.generation, event.generation),
  },
  actions: {
    syncGeneration: assign({
      generation: ({ context, event }) => {
        if (event.generation === undefined) return context.generation
        return context.generation === undefined || event.generation > context.generation
          ? event.generation
          : context.generation
      },
    }),
    advanceGeneration: assign({
      generation: ({ context, event }) => {
        if (event.generation !== undefined) {
          return context.generation === undefined ? event.generation : Math.max(context.generation, event.generation)
        }
        return context.generation !== undefined ? context.generation + 1 : undefined
      },
    }),
  },
}).createMachine({
  id: 'specialist',
  initial: 'running',
  context: { generation: undefined },
  on: {
    NEW_GENERATION: { target: '.running', actions: 'advanceGeneration' },
  },
  states: {
    running: {
      on: {
        RUNNING: { actions: 'syncGeneration' },
        SETTLED: { guard: 'isCurrentOrNewerGeneration', target: 'done', actions: 'syncGeneration' },
        FAILED: { guard: 'isCurrentOrNewerGeneration', target: 'error', actions: 'syncGeneration' },
        ABORTED: { guard: 'isCurrentOrNewerGeneration', target: 'stopped', actions: 'syncGeneration' },
        CLOSED: { guard: 'isCurrentOrNewerGeneration', target: 'closed', actions: 'syncGeneration' },
        UI_REQUESTS: { guard: 'waiting', target: 'waiting', actions: 'syncGeneration' },
      },
    },
    waiting: {
      on: {
        RUNNING: { actions: 'syncGeneration' },
        SETTLED: { guard: 'isCurrentOrNewerGeneration', target: 'done', actions: 'syncGeneration' },
        FAILED: { guard: 'isCurrentOrNewerGeneration', target: 'error', actions: 'syncGeneration' },
        ABORTED: { guard: 'isCurrentOrNewerGeneration', target: 'stopped', actions: 'syncGeneration' },
        CLOSED: { guard: 'isCurrentOrNewerGeneration', target: 'closed', actions: 'syncGeneration' },
        UI_REQUESTS: { guard: 'notWaiting', target: 'running', actions: 'syncGeneration' },
      },
    },
    done: {
      on: {
        RUNNING: { guard: 'isNewerGeneration', target: 'running', actions: 'syncGeneration' },
        FAILED: { guard: 'isNewerGeneration', target: 'error', actions: 'syncGeneration' },
        ABORTED: { guard: 'isNewerGeneration', target: 'stopped', actions: 'syncGeneration' },
      },
    },
    error: {
      on: {
        RUNNING: { guard: 'isNewerGeneration', target: 'running', actions: 'syncGeneration' },
        SETTLED: { guard: 'isNewerGeneration', target: 'done', actions: 'syncGeneration' },
        ABORTED: { guard: 'isNewerGeneration', target: 'stopped', actions: 'syncGeneration' },
      },
    },
    stopped: {
      on: {
        RUNNING: { guard: 'isNewerGeneration', target: 'running', actions: 'syncGeneration' },
        SETTLED: { guard: 'isNewerGeneration', target: 'done', actions: 'syncGeneration' },
        FAILED: { guard: 'isNewerGeneration', target: 'error', actions: 'syncGeneration' },
      },
    },
    closed: {
      on: {
        RUNNING: { guard: 'isNewerGeneration', target: 'running', actions: 'syncGeneration' },
        SETTLED: { guard: 'isCurrentOrNewerGeneration', target: 'done', actions: 'syncGeneration' },
        FAILED: { guard: 'isCurrentOrNewerGeneration', target: 'error', actions: 'syncGeneration' },
        ABORTED: { guard: 'isCurrentOrNewerGeneration', target: 'stopped', actions: 'syncGeneration' },
      },
    },
  },
})

export function applySpecialistTransition(
  state: SpecialistState,
  events: readonly SpecialistEvent[],
): SpecialistState {
  let snapshot = specialistMachine.resolveState({
    value: state.status,
    context: { generation: state.generation },
  })
  for (const event of events) [snapshot] = transition(specialistMachine, snapshot, event)
  return {
    status: snapshot.value as SpecialistStatus,
    ...(snapshot.context.generation !== undefined ? { generation: snapshot.context.generation } : {}),
  }
}

export function applySpecialistEvents(
  status: SpecialistStatus,
  events: readonly SpecialistEvent[],
  generation?: number,
): SpecialistStatus {
  return applySpecialistTransition({ status, generation }, events).status
}

export const isLiveSpecialist = (status: SpecialistStatus): boolean => status === 'running' || status === 'waiting'

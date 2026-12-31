import { assign, initialTransition, setup, transition } from 'xstate'

export type LiveHarnessChipAction =
  | 'checkChanges'
  | 'applyUi'
  | 'rebuildAndRestart'
  | 'reloadSkills'
  | 'dismissRollback'
  | 'revealLog'

export type LiveHarnessFeedbackTone = 'info' | 'success' | 'warning' | 'error'

export interface LiveHarnessChipFeedback {
  id: number
  tone: LiveHarnessFeedbackTone
  message: string
  detail?: string
}

export interface LiveHarnessChipContext {
  activeAction: LiveHarnessChipAction | null
  actionToken: symbol | null
  feedback: LiveHarnessChipFeedback | null
  nextFeedbackId: number
}

export type LiveHarnessChipEvent =
  | { type: 'OPEN_MENU' }
  | { type: 'CLOSE_MENU' }
  | { type: 'SET_MENU_OPEN'; open: boolean }
  | { type: 'TOGGLE_MENU' }
  | { type: 'OPEN_ROLLBACK_DETAILS' }
  | { type: 'CLOSE_ROLLBACK_DETAILS' }
  | { type: 'TOGGLE_ROLLBACK_DETAILS' }
  | { type: 'SYNC_ROLLBACK_PRESENCE'; hasRollbackNotice: boolean }
  | {
      type: 'START_ACTION'
      action: LiveHarnessChipAction
      token: symbol
      keepMenuOpen?: boolean
    }
  | {
      type: 'ACTION_SUCCEEDED'
      token: symbol
      feedback?: {
        tone: LiveHarnessFeedbackTone
        message: string
        detail?: string
      }
    }
  | {
      type: 'ACTION_FAILED'
      token: symbol
      message: string
      detail?: string
    }
  | { type: 'DISMISS_FEEDBACK'; id?: number }

export const liveHarnessChipMachine = setup({
  types: {
    context: {} as LiveHarnessChipContext,
    events: {} as LiveHarnessChipEvent,
  },
  guards: {
    wantsMenuOpen: ({ event }) => event.type === 'SET_MENU_OPEN' && event.open,
    wantsMenuClosed: ({ event }) => event.type === 'SET_MENU_OPEN' && !event.open,
    rollbackCleared: ({ event }) => event.type === 'SYNC_ROLLBACK_PRESENCE' && !event.hasRollbackNotice,
    canStartAndCloseMenu: ({ context, event }) =>
      context.actionToken === null && event.type === 'START_ACTION' && !event.keepMenuOpen,
    matchesActionToken: ({ context, event }) =>
      (event.type === 'ACTION_SUCCEEDED' || event.type === 'ACTION_FAILED') &&
      context.actionToken === event.token,
    matchesFeedbackId: ({ context, event }) =>
      event.type === 'DISMISS_FEEDBACK' &&
      (event.id === undefined || context.feedback?.id === event.id),
  },
  actions: {
    beginAction: assign(({ event }) => {
      if (event.type !== 'START_ACTION') return {}
      return {
        activeAction: event.action,
        actionToken: event.token,
        feedback: null,
      }
    }),
    finishSuccess: assign(({ context, event }) => {
      if (event.type !== 'ACTION_SUCCEEDED') return {}
      if (!event.feedback) {
        return {
          activeAction: null,
          actionToken: null,
        }
      }
      return {
        activeAction: null,
        actionToken: null,
        feedback: {
          id: context.nextFeedbackId,
          tone: event.feedback.tone,
          message: event.feedback.message,
          detail: event.feedback.detail,
        },
        nextFeedbackId: context.nextFeedbackId + 1,
      }
    }),
    finishFailure: assign(({ context, event }) => {
      if (event.type !== 'ACTION_FAILED') return {}
      return {
        activeAction: null,
        actionToken: null,
        feedback: {
          id: context.nextFeedbackId,
          tone: 'error' as const,
          message: event.message,
          detail: event.detail,
        },
        nextFeedbackId: context.nextFeedbackId + 1,
      }
    }),
    clearFeedback: assign({ feedback: null }),
  },
}).createMachine({
  id: 'liveHarnessChip',
  type: 'parallel',
  context: {
    activeAction: null,
    actionToken: null,
    feedback: null,
    nextFeedbackId: 1,
  },
  on: {
    DISMISS_FEEDBACK: {
      guard: 'matchesFeedbackId',
      actions: 'clearFeedback',
    },
  },
  states: {
    menu: {
      initial: 'closed',
      states: {
        closed: {
          on: {
            OPEN_MENU: 'open',
            TOGGLE_MENU: 'open',
            SET_MENU_OPEN: {
              guard: 'wantsMenuOpen',
              target: 'open',
            },
          },
        },
        open: {
          on: {
            CLOSE_MENU: 'closed',
            TOGGLE_MENU: 'closed',
            SET_MENU_OPEN: {
              guard: 'wantsMenuClosed',
              target: 'closed',
            },
            START_ACTION: {
              guard: 'canStartAndCloseMenu',
              target: 'closed',
            },
          },
        },
      },
    },
    rollbackDetails: {
      initial: 'collapsed',
      states: {
        collapsed: {
          on: {
            OPEN_ROLLBACK_DETAILS: 'expanded',
            TOGGLE_ROLLBACK_DETAILS: 'expanded',
          },
        },
        expanded: {
          on: {
            CLOSE_ROLLBACK_DETAILS: 'collapsed',
            TOGGLE_ROLLBACK_DETAILS: 'collapsed',
            SYNC_ROLLBACK_PRESENCE: {
              guard: 'rollbackCleared',
              target: 'collapsed',
            },
          },
        },
      },
    },
    action: {
      initial: 'idle',
      states: {
        idle: {
          on: {
            START_ACTION: {
              target: 'acting',
              actions: 'beginAction',
            },
          },
        },
        acting: {
          on: {
            ACTION_SUCCEEDED: {
              guard: 'matchesActionToken',
              target: 'idle',
              actions: 'finishSuccess',
            },
            ACTION_FAILED: {
              guard: 'matchesActionToken',
              target: 'idle',
              actions: 'finishFailure',
            },
          },
        },
      },
    },
  },
})

export const [initialLiveHarnessChipState] = initialTransition(liveHarnessChipMachine)

export type LiveHarnessChipSnapshot = typeof initialLiveHarnessChipState

export function transitionLiveHarnessChip(
  state: LiveHarnessChipSnapshot,
  event: LiveHarnessChipEvent,
): LiveHarnessChipSnapshot {
  const [next] = transition(liveHarnessChipMachine, state, event)
  return next
}

export function isLiveHarnessMenuOpen(state: LiveHarnessChipSnapshot): boolean {
  return state.matches({ menu: 'open' })
}

export function isLiveHarnessRollbackDetailsOpen(state: LiveHarnessChipSnapshot): boolean {
  return state.matches({ rollbackDetails: 'expanded' })
}

export function isLiveHarnessChipActing(state: LiveHarnessChipSnapshot): boolean {
  return state.matches({ action: 'acting' })
}

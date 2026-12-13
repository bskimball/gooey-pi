import { assign, setup } from 'xstate'

export interface ScopeAlertUnread {
  count: number
  urgent: boolean
}

export interface CoordinatorAlertsContext {
  unreadByScope: Record<string, ScopeAlertUnread>
}

export type CoordinatorAlertsEvent =
  | { type: 'RECORD_UNREAD'; scopeId: string; count: number; urgent: boolean }
  | { type: 'CLEAR_SCOPE'; scopeId: string }
  | { type: 'CLEAR_ALL' }

export const coordinatorAlertsMachine = setup({
  types: {
    context: {} as CoordinatorAlertsContext,
    events: {} as CoordinatorAlertsEvent,
  },
}).createMachine({
  id: 'coordinatorAlerts',
  initial: 'active',
  context: {
    unreadByScope: {},
  },
  states: {
    active: {
      on: {
        RECORD_UNREAD: {
          actions: assign(({ context, event }) => {
            const previous = context.unreadByScope[event.scopeId]
            const nextCount = (previous?.count ?? 0) + Math.max(1, event.count)
            const nextUrgent = Boolean(previous?.urgent || event.urgent)
            return {
              unreadByScope: {
                ...context.unreadByScope,
                [event.scopeId]: { count: nextCount, urgent: nextUrgent },
              },
            }
          }),
        },
        CLEAR_SCOPE: {
          actions: assign(({ context, event }) => {
            if (!context.unreadByScope[event.scopeId]) return {}
            const next = { ...context.unreadByScope }
            delete next[event.scopeId]
            return { unreadByScope: next }
          }),
        },
        CLEAR_ALL: {
          actions: assign(() => ({ unreadByScope: {} })),
        },
      },
    },
  },
})

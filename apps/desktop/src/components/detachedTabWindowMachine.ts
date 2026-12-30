import { assign, initialTransition, setup, transition } from 'xstate'
import type { RightDockTabId } from 'apex-core/right-dock-layout'

export type DetachedTabId = RightDockTabId

export type DetachedWindowCloseIntent = 'dock' | 'dockSilent' | 'silent' | 'close'

export type DetachedTabSlot =
  | { status: 'preparing'; requestId: number; epoch: number }
  | { status: 'open'; window: Window; intent: DetachedWindowCloseIntent }

export interface DetachedTabWindowContext {
  epoch: number
  nextRequestId: number
  slots: Partial<Record<DetachedTabId, DetachedTabSlot>>
}

export type DetachedTabWindowEvent =
  | { type: 'REQUEST_OPEN'; tab: DetachedTabId }
  | { type: 'OPEN_SUCCEEDED'; tab: DetachedTabId; requestId: number; window: Window }
  | { type: 'OPEN_FAILED'; tab: DetachedTabId; requestId: number }
  | { type: 'SET_INTENT'; tab: DetachedTabId; intent: DetachedWindowCloseIntent }
  | { type: 'PREPARE_DOCK_ALL'; activateTab?: DetachedTabId }
  | { type: 'WINDOW_CLOSED'; tab: DetachedTabId; window: Window }
  | { type: 'SESSION_DEACTIVATED' }
  | { type: 'INVALIDATE_TAB'; tab: DetachedTabId }

function omitSlot(
  slots: Partial<Record<DetachedTabId, DetachedTabSlot>>,
  tab: DetachedTabId,
): Partial<Record<DetachedTabId, DetachedTabSlot>> {
  if (!(tab in slots)) return slots
  const next = { ...slots }
  delete next[tab]
  return next
}

const machine = setup({
  types: {
    context: {} as DetachedTabWindowContext,
    events: {} as DetachedTabWindowEvent,
  },
  actions: {
    requestOpen: assign(({ context, event }) => {
      if (event.type !== 'REQUEST_OPEN') return {}
      const requestId = context.nextRequestId + 1
      return {
        nextRequestId: requestId,
        slots: {
          ...context.slots,
          [event.tab]: { status: 'preparing', requestId, epoch: context.epoch },
        },
      }
    }),
    openSucceeded: assign(({ context, event }) => {
      if (event.type !== 'OPEN_SUCCEEDED') return {}
      return {
        slots: {
          ...context.slots,
          [event.tab]: { status: 'open', window: event.window, intent: 'dock' },
        },
      }
    }),
    openFailed: assign(({ context, event }) => {
      if (event.type !== 'OPEN_FAILED') return {}
      return { slots: omitSlot(context.slots, event.tab) }
    }),
    setIntent: assign(({ context, event }) => {
      if (event.type !== 'SET_INTENT') return {}
      const slot = context.slots[event.tab]
      if (!slot) return {}
      if (slot.status === 'preparing') {
        return event.intent === 'dock' ? {} : { slots: omitSlot(context.slots, event.tab) }
      }
      return {
        slots: {
          ...context.slots,
          [event.tab]: { ...slot, intent: event.intent },
        },
      }
    }),
    prepareDockAll: assign(({ context, event }) => {
      if (event.type !== 'PREPARE_DOCK_ALL') return {}
      const next: Partial<Record<DetachedTabId, DetachedTabSlot>> = {}
      for (const [tab, slot] of Object.entries(context.slots) as [DetachedTabId, DetachedTabSlot | undefined][]) {
        if (slot?.status !== 'open') continue
        // Preserve explicit close intents even if dock-all runs concurrently.
        const intent: DetachedWindowCloseIntent =
          slot.intent === 'close' ? 'close' : tab === event.activateTab ? 'dock' : 'dockSilent'
        next[tab] = { ...slot, intent }
      }
      return { slots: next }
    }),
    windowClosed: assign(({ context, event }) => {
      if (event.type !== 'WINDOW_CLOSED') return {}
      return { slots: omitSlot(context.slots, event.tab) }
    }),
    sessionDeactivated: assign(({ context }) => {
      const next: Partial<Record<DetachedTabId, DetachedTabSlot>> = {}
      for (const [tab, slot] of Object.entries(context.slots) as [DetachedTabId, DetachedTabSlot | undefined][]) {
        if (slot?.status === 'open') {
          next[tab] = { ...slot, intent: slot.intent === 'close' ? 'close' : 'silent' }
        }
      }
      return {
        epoch: context.epoch + 1,
        slots: next,
      }
    }),
    invalidateTab: assign(({ context, event }) => {
      if (event.type !== 'INVALIDATE_TAB') return {}
      return { slots: omitSlot(context.slots, event.tab) }
    }),
  },
}).createMachine({
  context: { epoch: 0, nextRequestId: 0, slots: {} },
  initial: 'active',
  states: {
    active: {
      on: {
        REQUEST_OPEN: {
          guard: ({ context, event }) => !context.slots[event.tab],
          actions: 'requestOpen',
        },
        OPEN_SUCCEEDED: {
          guard: ({ context, event }) => {
            const slot = context.slots[event.tab]
            return slot?.status === 'preparing' && slot.requestId === event.requestId && slot.epoch === context.epoch
          },
          actions: 'openSucceeded',
        },
        OPEN_FAILED: {
          guard: ({ context, event }) => {
            const slot = context.slots[event.tab]
            return slot?.status === 'preparing' && slot.requestId === event.requestId
          },
          actions: 'openFailed',
        },
        SET_INTENT: {
          guard: ({ context, event }) => Boolean(context.slots[event.tab]),
          actions: 'setIntent',
        },
        PREPARE_DOCK_ALL: {
          actions: 'prepareDockAll',
        },
        WINDOW_CLOSED: {
          guard: ({ context, event }) => {
            const slot = context.slots[event.tab]
            return slot?.status === 'open' && slot.window === event.window
          },
          actions: 'windowClosed',
        },
        SESSION_DEACTIVATED: {
          actions: 'sessionDeactivated',
        },
        INVALIDATE_TAB: {
          guard: ({ context, event }) => context.slots[event.tab]?.status === 'preparing',
          actions: 'invalidateTab',
        },
      },
    },
  },
})

export const initialDetachedTabWindows = initialTransition(machine)[0]

export function reduceDetachedTabWindows(
  state: typeof initialDetachedTabWindows,
  event: DetachedTabWindowEvent,
) {
  return transition(machine, state, event)[0]
}

export function extractOpenPopups(
  state: typeof initialDetachedTabWindows,
): Partial<Record<DetachedTabId, Window>> {
  const popups: Partial<Record<DetachedTabId, Window>> = {}
  for (const [tab, slot] of Object.entries(state.context.slots) as [DetachedTabId, DetachedTabSlot | undefined][]) {
    if (slot?.status === 'open') {
      popups[tab] = slot.window
    }
  }
  return popups
}

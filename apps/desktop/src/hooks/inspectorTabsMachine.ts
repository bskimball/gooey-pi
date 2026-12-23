import { assign, initialTransition, setup, transition } from 'xstate'
import type { InspectorTab } from '@/types/api'

interface InspectorTabs {
  activeTab: InspectorTab
  openTabs: readonly InspectorTab[]
  detachedTabs: readonly InspectorTab[]
}

type TabEvent =
  | { type: 'default' | 'select' | 'close' | 'detach' | 'closeDetached'; tab: InspectorTab }
  | { type: 'dock'; tab: InspectorTab; activate?: boolean }
  | { type: 'dockAll'; activate?: boolean }

function dockedOf(openTabs: readonly InspectorTab[], detachedTabs: readonly InspectorTab[]): InspectorTab[] {
  return openTabs.filter((id) => !detachedTabs.includes(id))
}

const machine = setup({
  types: { context: {} as InspectorTabs, events: {} as TabEvent },
  actions: {
    select: assign(({ context, event }) => {
      if (event.type !== 'default' && event.type !== 'select') return {}
      if (context.detachedTabs.includes(event.tab)) return {}
      return {
        activeTab: event.tab,
        openTabs: context.openTabs.includes(event.tab) ? context.openTabs : [...context.openTabs, event.tab],
      }
    }),
    close: assign(({ context: { activeTab, openTabs, detachedTabs }, event }) => {
      if (event.type !== 'close') return {}
      const docked = dockedOf(openTabs, detachedTabs)
      const index = docked.indexOf(event.tab)
      const fallback = docked[index - 1] ?? docked.find((id) => id !== event.tab) ?? 'summary'
      return {
        activeTab: activeTab === event.tab ? fallback : activeTab,
        openTabs: openTabs.filter((id) => id !== event.tab),
      }
    }),
    detach: assign(({ context: { activeTab, openTabs, detachedTabs }, event }) => {
      if (event.type !== 'detach') return {}
      const nextOpen = openTabs.includes(event.tab) ? openTabs : [...openTabs, event.tab]
      const nextDetached = detachedTabs.includes(event.tab) ? detachedTabs : [...detachedTabs, event.tab]
      if (activeTab !== event.tab) {
        return { openTabs: nextOpen, detachedTabs: nextDetached }
      }
      const previousDocked = dockedOf(openTabs, detachedTabs)
      const previousIndex = previousDocked.indexOf(event.tab)
      const remainingDocked = dockedOf(nextOpen, nextDetached)
      const nextActive =
        (previousIndex > 0 ? previousDocked[previousIndex - 1] : undefined) ??
        remainingDocked[0] ??
        'summary'
      return {
        activeTab: nextActive,
        openTabs: nextOpen,
        detachedTabs: nextDetached,
      }
    }),
    dock: assign(({ context: { activeTab, openTabs, detachedTabs }, event }) => {
      if (event.type !== 'dock') return {}
      const nextOpen = openTabs.includes(event.tab) ? openTabs : [...openTabs, event.tab]
      const nextDetached = detachedTabs.filter((id) => id !== event.tab)
      const remainingDocked = dockedOf(nextOpen, nextDetached)
      const nextActive =
        event.activate === false
          ? (remainingDocked.includes(activeTab) ? activeTab : remainingDocked[0] ?? event.tab)
          : event.tab
      return {
        activeTab: nextActive,
        openTabs: nextOpen,
        detachedTabs: nextDetached,
      }
    }),
    closeDetached: assign(({ context: { openTabs, detachedTabs }, event }) => {
      if (event.type !== 'closeDetached') return {}
      return {
        openTabs: openTabs.filter((id) => id !== event.tab),
        detachedTabs: detachedTabs.filter((id) => id !== event.tab),
      }
    }),
    dockAll: assign(({ context: { activeTab, openTabs, detachedTabs }, event }) => {
      if (event.type !== 'dockAll' || detachedTabs.length === 0) return {}
      const hadDocked = dockedOf(openTabs, detachedTabs).length > 0
      const nextActive =
        event.activate === false
          ? (openTabs.includes(activeTab) ? activeTab : openTabs[0] ?? 'summary')
          : hadDocked && openTabs.includes(activeTab) && !detachedTabs.includes(activeTab)
            ? activeTab
            : detachedTabs[detachedTabs.length - 1] ?? openTabs[0] ?? 'summary'
      return {
        activeTab: nextActive,
        detachedTabs: [],
      }
    }),
  },
}).createMachine({
  context: { activeTab: 'summary', openTabs: ['summary'], detachedTabs: [] },
  initial: 'followingDefault',
  states: {
    // A slow settings load must not replace a selection already made in this session.
    followingDefault: { on: { default: { actions: 'select' } } },
    customized: {},
  },
  on: {
    select: { target: '.customized', actions: 'select' },
    close: {
      guard: ({ context, event }) =>
        event.tab !== 'summary' &&
        context.openTabs.includes(event.tab) &&
        !context.detachedTabs.includes(event.tab),
      target: '.customized',
      actions: 'close',
    },
    detach: {
      guard: ({ context, event }) =>
        context.openTabs.includes(event.tab) && !context.detachedTabs.includes(event.tab),
      target: '.customized',
      actions: 'detach',
    },
    closeDetached: {
      guard: ({ context, event }) =>
        event.tab !== 'summary' && context.detachedTabs.includes(event.tab),
      target: '.customized',
      actions: 'closeDetached',
    },
    dock: {
      guard: ({ context, event }) => context.detachedTabs.includes(event.tab),
      target: '.customized',
      actions: 'dock',
    },
    dockAll: {
      guard: ({ context }) => context.detachedTabs.length > 0,
      target: '.customized',
      actions: 'dockAll',
    },
  },
})

export const initialInspectorTabs = initialTransition(machine)[0]

export function reduceInspectorTabs(state: typeof initialInspectorTabs, event: TabEvent) {
  return transition(machine, state, event)[0]
}

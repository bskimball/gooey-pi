import { assign, initialTransition, setup, transition } from 'xstate'
import type { InspectorTab } from '@/types/api'

interface InspectorTabs {
  activeTab: InspectorTab
  openTabs: readonly InspectorTab[]
}

type TabEvent = { type: 'default' | 'select' | 'close'; tab: InspectorTab }

const machine = setup({
  types: { context: {} as InspectorTabs, events: {} as TabEvent },
  actions: {
    select: assign(({ context, event }) => ({
      activeTab: event.tab,
      openTabs: context.openTabs.includes(event.tab) ? context.openTabs : [...context.openTabs, event.tab],
    })),
    close: assign(({ context: { activeTab, openTabs }, event }) => ({
      activeTab: activeTab === event.tab ? openTabs[openTabs.indexOf(event.tab) - 1] ?? 'summary' : activeTab,
      openTabs: openTabs.filter((id) => id !== event.tab),
    })),
  },
}).createMachine({
  context: { activeTab: 'summary', openTabs: ['summary'] },
  initial: 'followingDefault',
  states: {
    // A slow settings load must not replace a selection already made in this session.
    followingDefault: { on: { default: { actions: 'select' } } },
    customized: {},
  },
  on: {
    select: { target: '.customized', actions: 'select' },
    close: {
      guard: ({ context, event }) => event.tab !== 'summary' && context.openTabs.includes(event.tab),
      target: '.customized',
      actions: 'close',
    },
  },
})

export const initialInspectorTabs = initialTransition(machine)[0]

export function reduceInspectorTabs(state: typeof initialInspectorTabs, event: TabEvent) {
  return transition(machine, state, event)[0]
}

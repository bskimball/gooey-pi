import { assign, createActor, setup } from 'xstate'
import { classifyCheckoutChanges, type LiveHarnessStatus, type LiveHarnessRollbackNotice } from 'apex-core/live-harness'

type Context = Pick<LiveHarnessStatus, 'changeKind' | 'changedFiles' | 'gitHead' | 'lastAppliedAt' | 'lastSkillsReloadedAt' | 'lastError' | 'rollbackNotice'>

type Event =
  | { type: 'CHECK_START' }
  | { type: 'CHECK_DONE'; files: string[]; head?: string }
  | { type: 'APPLY_UI_START' }
  | { type: 'APPLY_UI_DONE'; at: string }
  | { type: 'RESTART_START' }
  | { type: 'RESTART_DONE'; at?: string }
  | { type: 'RELOAD_SKILLS_START' }
  | { type: 'RELOAD_SKILLS_DONE'; at: string }
  | { type: 'FAIL'; error: string }
  | { type: 'DISMISS_ROLLBACK' }
  | { type: 'SET_ROLLBACK'; notice: LiveHarnessRollbackNotice }

const ready = {
  CHECK_START: 'checking',
  APPLY_UI_START: 'applyingUi',
  RESTART_START: 'rebuildingRestart',
  RELOAD_SKILLS_START: 'reloadingSkills',
} as const

function changes(changedFiles: string[]) {
  return { changedFiles, changeKind: classifyCheckoutChanges(changedFiles) }
}

export const liveHarnessMachine = setup({
  types: { context: {} as Context, events: {} as Event },
  actions: {
    applied: assign(({ context, event }) => {
      if (event.type === 'RESTART_DONE') {
        return event.at ? { ...changes([]), lastAppliedAt: event.at } : {}
      }
      if (event.type !== 'APPLY_UI_DONE' && event.type !== 'RELOAD_SKILLS_DONE') return {}
      const kind = event.type === 'APPLY_UI_DONE' ? 'ui' : 'assets'
      const remaining = context.changedFiles.filter((file) => classifyCheckoutChanges([file]) !== kind)
      return {
        ...changes(remaining),
        lastAppliedAt: event.at,
        ...(event.type === 'RELOAD_SKILLS_DONE' ? { lastSkillsReloadedAt: event.at } : {}),
      }
    }),
  },
}).createMachine({
  id: 'liveHarness',
  initial: 'idle',
  context: () => changes([]),
  on: {
    FAIL: { target: '.error', actions: assign({ lastError: ({ event }) => event.error }) },
    SET_ROLLBACK: { actions: assign({ rollbackNotice: ({ event }) => event.notice }) },
    DISMISS_ROLLBACK: { actions: assign({ rollbackNotice: undefined }) },
  },
  states: {
    idle: { on: ready },
    error: { on: ready, exit: assign({ lastError: undefined }) },
    checking: {
      on: {
        CHECK_DONE: {
          target: 'idle',
          actions: assign(({ event }) => ({ ...changes(event.files), gitHead: event.head })),
        },
      },
    },
    applyingUi: { on: { APPLY_UI_DONE: { target: 'idle', actions: 'applied' } } },
    rebuildingRestart: { on: { RESTART_DONE: { target: 'idle', actions: 'applied' } } },
    reloadingSkills: { on: { RELOAD_SKILLS_DONE: { target: 'idle', actions: 'applied' } } },
  },
})

export function createLiveHarnessActor() {
  return createActor(liveHarnessMachine).start()
}

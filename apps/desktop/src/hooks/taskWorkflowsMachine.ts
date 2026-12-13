import { replaceEqualDeep } from '@tanstack/react-query'
import { assign, setup } from 'xstate'
import type { FinishedTask, FinishReview, RewindPreview, RunReceipt, SideConversation } from '@/types/api'
import type { TaskExcerpt } from '@/lib/task-context'

export type TaskDialog =
  | { kind: 'rewind'; preview: RewindPreview; runtimeId: string; sessionFile: string }
  | { kind: 'finish'; review: FinishReview; runtimeId: string; sessionFile: string }
  | { kind: 'history'; receipt: RunReceipt; sessionFile: string }

type Failure = { sessionFile?: string; message: string }
type Draft = { sessionFile: string; id: number; text: string }
interface SessionData {
  receipts: RunReceipt[]
  persistedUserIds: ReadonlySet<string>
  side: SideConversation | null
  children: SideConversation[]
}
interface Context extends SessionData {
  refreshSequence: number
  finishedTasks: FinishedTask[]
  contexts: Record<string, TaskExcerpt[]>
  draft: Draft | undefined
  dialog: TaskDialog | null
  failure: Failure | undefined
}

type Event =
  | { type: 'SESSION'; sessionFile?: string }
  | { type: 'REFRESH' }
  | { type: 'INVALIDATE' }
  | { type: 'MARKERS'; sequence: number; markers: FinishedTask[]; hasSession: boolean }
  | { type: 'REFRESHED'; sequence: number; data: SessionData }
  | { type: 'REFRESH_FAILED'; sequence: number; failure: Failure }
  | { type: 'RUN'; sessionFile?: string }
  | { type: 'END' }
  | { type: 'FAILURE'; failure: Failure }
  | { type: 'DIALOG'; dialog: TaskDialog | null }
  | { type: 'FINISHED'; task: FinishedTask }
  | { type: 'DRAFT'; draft: Draft }
  | { type: 'INSERTED'; id: number }
  | { type: 'ATTACH'; target: string; excerpt: TaskExcerpt }
  | { type: 'REMOVE'; target: string; ids: readonly string[] }

const emptySession: SessionData = { receipts: [], persistedUserIds: new Set(), side: null, children: [] }
const types: { context?: Context; events?: Event } = {}
export const taskWorkflowsMachine = setup({
  types,
  guards: {
    current: ({ context, event }) => 'sequence' in event && context.refreshSequence === event.sequence,
  },
}).createMachine({
  id: 'taskWorkflows',
  type: 'parallel',
  context: {
    ...emptySession,
    refreshSequence: 0,
    finishedTasks: [],
    contexts: {},
    draft: undefined,
    dialog: null,
    failure: undefined,
  },
  on: {
    SESSION: {
      actions: assign(({ context, event }) => ({
        ...emptySession,
        dialog: null,
        failure: context.failure?.sessionFile === event.sessionFile ? context.failure : undefined,
      })),
    },
    DIALOG: { actions: assign({ dialog: ({ event }) => event.dialog }) },
    FAILURE: { actions: assign({ failure: ({ event }) => event.failure }) },
    FINISHED: {
      actions: assign(({ context, event }) => ({
        finishedTasks: [...context.finishedTasks.filter((task) => task.sessionFile !== event.task.sessionFile), event.task],
        dialog: null,
      })),
    },
    DRAFT: { actions: assign({ draft: ({ event }) => event.draft, dialog: null }) },
    INSERTED: { guard: ({ context, event }) => context.draft?.id === event.id, actions: assign({ draft: undefined }) },
    ATTACH: {
      actions: assign(({ context: { contexts }, event: { target, excerpt } }) => ({
        contexts: { ...contexts, [target]: [...(contexts[target] ?? []), excerpt] },
      })),
    },
    REMOVE: {
      actions: assign(({ context: { contexts }, event: { target, ids } }) => ({
        contexts: { ...contexts, [target]: (contexts[target] ?? []).filter((excerpt) => !ids.includes(excerpt.id)) },
      })),
    },
  },
  states: {
    operation: {
      initial: 'idle',
      states: {
        idle: {
          on: { RUN: { target: 'confirming', actions: assign({ failure: ({ event }) => ({ sessionFile: event.sessionFile, message: '' }) }) } },
        },
        confirming: { on: { END: 'idle' } },
      },
    },
    refresh: {
      initial: 'idle',
      on: {
        INVALIDATE: { target: '.idle', actions: assign({ refreshSequence: ({ context }) => context.refreshSequence + 1 }) },
        REFRESH: { target: '.markers', actions: assign({ refreshSequence: ({ context }) => context.refreshSequence + 1 }) },
        REFRESH_FAILED: { guard: 'current', target: '.idle', actions: assign({ failure: ({ event }) => event.failure }) },
      },
      states: {
        idle: {},
        markers: {
          on: {
            MARKERS: {
              guard: 'current',
              target: 'session',
              actions: assign({ finishedTasks: ({ context, event }) => replaceEqualDeep(context.finishedTasks, event.markers) }),
            },
          },
        },
        session: {
          always: { guard: ({ event }) => event.type === 'MARKERS' && !event.hasSession, target: 'idle' },
          on: {
            REFRESHED: {
              guard: 'current',
              target: 'idle',
              actions: assign(({ context, event: { data } }) => {
                const ids = data.persistedUserIds
                const previous = context.persistedUserIds
                return {
                  receipts: replaceEqualDeep(context.receipts, data.receipts),
                  persistedUserIds: previous.size === ids.size && [...ids].every((id) => previous.has(id)) ? previous : ids,
                  side: replaceEqualDeep(context.side, data.side),
                  children: replaceEqualDeep(context.children, data.children),
                }
              }),
            },
          },
        },
      },
    },
  },
})

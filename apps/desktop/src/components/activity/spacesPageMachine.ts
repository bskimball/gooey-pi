import { assign, setup } from 'xstate'
import type { SpaceRecord } from '@/types/api'

interface Context {
  spaces: SpaceRecord[]
  selectedId: string
  tracking: boolean
  listRevision: number
  listError?: string
  refreshRevision: number
  refreshError?: string
  mutationGeneration: number
  error?: string
  name: string
  projectId: string
  objective: string
  threadQuery: string
}

type Event =
  | { type: 'LOAD' | 'RETRY_LIST' | 'RETRY_REFRESH' | 'TRACK' | 'CREATE' | 'CANCEL' | 'TOGGLE_LINKS' | 'SAVE' }
  | { type: 'LOADED'; spaces: SpaceRecord[]; selectedId: string }
  | { type: 'LIST_FAILED'; error: string }
  | { type: 'REFRESHED'; spaces: SpaceRecord[]; generation: number }
  | { type: 'REFRESH_FAILED'; error: string; generation: number }
  | { type: 'SELECT'; id: string }
  | { type: 'EDIT'; objective: string }
  | { type: 'CHANGE'; fields: Partial<Pick<Context, 'name' | 'projectId' | 'objective' | 'threadQuery'>> }
  | { type: 'CREATED'; space: SpaceRecord }
  | { type: 'UPDATED'; space: SpaceRecord }
  | { type: 'SAVE_FAILED'; error: string }

export const spacesPageMachine = setup<Context, Event>({}).createMachine({
  id: 'spacesPage',
  type: 'parallel',
  context: { spaces: [], selectedId: 'global', tracking: false, listRevision: 0, refreshRevision: 0, mutationGeneration: 0, name: '', projectId: '', objective: '', threadQuery: '' },
  on: {
    TRACK: { actions: assign(({ context }) => ({ tracking: !context.tracking })) },
    CHANGE: { actions: assign(({ event }) => event.fields) },
  },
  states: {
    list: {
      initial: 'loading',
      on: {
        LOAD: { target: '.loading', actions: assign({ listError: undefined }) },
        RETRY_LIST: { actions: assign(({ context }) => ({ listRevision: context.listRevision + 1 })) },
        RETRY_REFRESH: { actions: assign(({ context }) => ({ refreshRevision: context.refreshRevision + 1 })) },
      },
      states: {
        loading: {
          on: {
            LOADED: { target: 'ready', actions: assign(({ event }) => ({ spaces: event.spaces, selectedId: event.selectedId })) },
            LIST_FAILED: { target: 'error', actions: assign(({ event }) => ({ listError: event.error })) },
          },
        },
        ready: {
          on: {
            REFRESHED: {
              guard: ({ context, event }) => context.mutationGeneration === event.generation,
              actions: assign(({ event }) => ({ spaces: event.spaces, refreshError: undefined })),
            },
            REFRESH_FAILED: {
              guard: ({ context, event }) => context.mutationGeneration === event.generation,
              actions: assign(({ event }) => ({ refreshError: event.error })),
            },
          },
        },
        error: {},
      },
    },
    editor: {
      initial: 'idle',
      on: {
        SELECT: { target: '.idle', actions: assign(({ event }) => ({ tracking: false, selectedId: event.id, threadQuery: '', error: undefined })) },
        CREATE: { target: '.creating', actions: assign({ tracking: false, objective: '', error: undefined }) },
        EDIT: { target: '.editing', actions: assign(({ event }) => ({ objective: event.objective, error: undefined })) },
        TOGGLE_LINKS: { target: '.linking', actions: assign({ threadQuery: '', error: undefined }) },
        CANCEL: { target: '.idle', actions: assign({ error: undefined }) },
      },
      states: {
        idle: {},
        creating: { on: { CREATED: { target: 'idle', actions: assign({ name: '', objective: '', tracking: false, threadQuery: '' }) } } },
        editing: { on: { UPDATED: 'idle' } },
        linking: { on: { TOGGLE_LINKS: { target: 'idle', actions: assign({ threadQuery: '', error: undefined }) } } },
      },
    },
    mutation: {
      initial: 'idle',
      states: {
        idle: { on: { SAVE: 'saving' } },
        saving: {
          // Invalidate refreshes that started either before or during this write.
          entry: assign(({ context }) => ({ mutationGeneration: context.mutationGeneration + 1, error: undefined })),
          exit: assign(({ context }) => ({ mutationGeneration: context.mutationGeneration + 1 })),
          on: {
            UPDATED: { target: 'idle', actions: assign(({ context, event }) => ({ spaces: context.spaces.map((space) => (space.id === event.space.id ? event.space : space)) })) },
            CREATED: { target: 'idle', actions: assign(({ context, event }) => ({ spaces: [...context.spaces, event.space], selectedId: event.space.id })) },
            SAVE_FAILED: { target: 'idle', actions: assign(({ event }) => ({ error: event.error })) },
          },
        },
      },
    },
  },
})

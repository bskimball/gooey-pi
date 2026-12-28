import { assign, fromPromise, setup } from 'xstate'
import type { ApexApi, BoardScope, BoardSnapshot, BoardPost, BoardUpdate } from '@/types/api'

type Input = { api: ApexApi['boards']; sessionKey?: string; cwd?: string }
type Target = { scope: BoardScope; scopeKey: string }
type Mutation = { type: 'post'; draft: Omit<BoardPost, 'boardId'> } | { type: 'update'; update: BoardUpdate } | { type: 'remove'; itemId: string }
type Context = Input & {
  target: Target
  snapshots: BoardSnapshot[]
  error?: string
  posted: number
}

export const boardPanelMachine = setup({
  types: {
    input: {} as Input,
    context: {} as Context,
    events: {} as Mutation | { type: 'scope'; target: Target } | { type: 'refresh' },
  },
  actors: {
    load: fromPromise(async ({ input }: { input: Context }) => {
      const boards = await input.api.list(input.target)
      return Promise.all(boards.map((board) => input.api.get(board.id)))
    }),
    mutate: fromPromise(async ({ input }: { input: { context: Context; event: Mutation } }) => {
      const {
        context: { api, target },
        event,
      } = input
      switch (event.type) {
        case 'post': {
          const board = await api.ensure(target)
          await api.post({ boardId: board.id, ...event.draft })
          break
        }
        case 'update':
          await api.update(event.update)
          break
        case 'remove':
          await api.removeItem(event.itemId)
          break
      }
      return event.type
    }),
  },
}).createMachine({
  initial: 'loading',
  context: ({ input }) => ({
    ...input,
    target: input.sessionKey ? { scope: 'session', scopeKey: input.sessionKey } : input.cwd ? { scope: 'project', scopeKey: input.cwd } : { scope: 'global', scopeKey: 'global' },
    snapshots: [],
    posted: 0,
  }),
  on: {
    scope: { target: '.loading', actions: assign({ target: ({ event }) => event.target, snapshots: [], error: undefined }) },
    refresh: { target: '.loading', actions: assign({ error: undefined }) },
  },
  states: {
    loading: {
      on: { post: 'saving' },
      invoke: {
        src: 'load',
        input: ({ context }) => context,
        onDone: { target: 'ready', actions: assign({ snapshots: ({ event }) => event.output }) },
        onError: { target: 'failed', actions: assign({ error: ({ event }) => String(event.error) }) },
      },
    },
    failed: {},
    ready: { on: { post: 'saving', update: 'saving', remove: 'saving' } },
    saving: {
      // A committed mutation always reloads, including changes signalled while saving.
      on: { refresh: {}, scope: {} },
      invoke: {
        src: 'mutate',
        input: ({ context, event }) => {
          if (event.type === 'refresh' || event.type === 'scope') throw new Error('Expected a board mutation')
          return { context, event }
        },
        onDone: { target: 'loading', actions: assign({ posted: ({ context, event }) => context.posted + Number(event.output === 'post'), error: undefined }) },
        onError: { target: 'loading', actions: assign({ error: ({ event }) => String(event.error) }) },
      },
    },
  },
})

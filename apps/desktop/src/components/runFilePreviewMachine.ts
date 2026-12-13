import { assign, fromPromise, setup } from 'xstate'
import type { RunHistoricalFile } from '@/types/api'
import { errorMessage } from '@/lib/errors'

type Selection = { type: 'SELECT'; sessionFile: string; anchor: string; path: string }
type Event = Selection | { type: 'RESET' } | { type: 'RESTORE'; restore: boolean }
interface Context {
  restore: boolean
  path: string
  file: RunHistoricalFile | undefined
  fileError: string
}
const initial: Context = { restore: false, path: '', file: undefined, fileError: '' }
const types: { context?: Context; events?: Event } = {}

export const runFilePreviewMachine = setup({
  types,
  actors: {
    read: fromPromise<RunHistoricalFile, Selection>(({ input }) => window.apex.sessions.readRunFile(input.sessionFile, input.anchor, input.path)),
  },
}).createMachine({
  id: 'runFilePreview',
  context: initial,
  initial: 'idle',
  on: {
    RESET: { target: '.idle', actions: assign(() => initial) },
    RESTORE: { actions: assign({ restore: ({ event }) => event.restore }) },
    SELECT: {
      guard: ({ context, event }) => Boolean(event.path && event.path !== context.path),
      target: '.loading',
      reenter: true,
      actions: assign({ path: ({ event }) => event.path, file: undefined, fileError: '' }),
    },
  },
  states: {
    idle: {},
    loading: {
      invoke: {
        src: 'read',
        input: ({ event }) => {
          if (event.type !== 'SELECT') throw new Error('Missing file selection')
          return event
        },
        onDone: { target: 'loaded', actions: assign({ file: ({ event }) => event.output }) },
        onError: { target: 'error', actions: assign({ fileError: ({ event }) => errorMessage(event.error) }) },
      },
    },
    loaded: {},
    error: {},
  },
})

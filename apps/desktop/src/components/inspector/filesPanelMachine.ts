import { assign, fromPromise, setup } from 'xstate'
import { errorMessage } from '@/lib/errors'
import type { ApexApi, HarnessId } from '@/types/api'
import type { FileTreeNode } from './FilesPanel'

interface TreeContext {
  loadToken: number
  query: string
  treeRoots: FileTreeNode[]
  expandedIds: Set<string>
  error: string
  skipped: number
  visibleLimit: number
  selectedFile: FileTreeNode | null
}

type TreeEvent =
  | { type: 'LOAD' }
  | { type: 'CLEAR' }
  | { type: 'LOADED'; token: number; treeRoots: FileTreeNode[]; skipped: number }
  | { type: 'FAILED'; token: number; error: string }
  | { type: 'QUERY'; query: string }
  | { type: 'SELECT'; file: FileTreeNode | null }
  | { type: 'TOGGLE'; id: string }
  | { type: 'EXPAND'; ids: Set<string> }
  | { type: 'MORE'; count: number }

function emptyTree(loadToken: number) {
  return { loadToken, treeRoots: [], expandedIds: new Set<string>(), error: '', skipped: 0, visibleLimit: 1_000, selectedFile: null }
}

const treeTypes: { context?: TreeContext; events?: TreeEvent } = {}
export const filesPanelMachine = setup({
  types: treeTypes,
  actions: { resetTree: assign(({ context }) => emptyTree(context.loadToken + 1)) },
  guards: { current: ({ context, event }) => 'token' in event && event.token === context.loadToken },
}).createMachine({
  id: 'filesPanel',
  initial: 'idle',
  context: () => ({ ...emptyTree(0), query: '' }),
  on: {
    LOAD: { target: '.loading', actions: 'resetTree' },
    CLEAR: { target: '.idle', actions: 'resetTree' },
    QUERY: { actions: assign({ query: ({ event }) => event.query }) },
    SELECT: { actions: assign({ selectedFile: ({ event }) => event.file }) },
    EXPAND: { actions: assign({ expandedIds: ({ event }) => new Set(event.ids) }) },
    TOGGLE: {
      actions: assign(({ context, event }) => {
        const expandedIds = new Set(context.expandedIds)
        if (expandedIds.has(event.id)) expandedIds.delete(event.id)
        else expandedIds.add(event.id)
        return { expandedIds }
      }),
    },
    MORE: { actions: assign({ visibleLimit: ({ context, event }) => Math.min(event.count, context.visibleLimit + 1_000) }) },
  },
  states: {
    idle: {},
    loading: {
      on: {
        LOADED: {
          guard: 'current',
          target: 'loaded',
          actions: assign(({ event }) => ({ treeRoots: event.treeRoots, skipped: event.skipped })),
        },
        FAILED: { guard: 'current', target: 'error', actions: assign({ error: ({ event }) => event.error }) },
      },
    },
    loaded: {},
    error: {},
  },
})

type FileInput = { root: string; path: string; harness: HarnessId }
type Content = Awaited<ReturnType<ApexApi['projects']['readTextFile']>>
interface FileContext extends FileInput {
  revision: number
  content: Content | undefined
  error: string
}
const types: { input?: FileInput; context?: FileContext; events?: { type: 'RETRY' } } = {}

export const currentFilePreviewMachine = setup({
  types,
  actors: {
    read: fromPromise<Content, FileInput>(async ({ input }) => {
      if (!window.apex) throw new Error('File preview is available in the desktop app.')
      return window.apex.projects.readTextFile(input.root, input.path, input.harness)
    }),
  },
}).createMachine({
  id: 'currentFilePreview',
  initial: 'loading',
  context: ({ input }) => ({ ...input, revision: 0, content: undefined, error: '' }),
  states: {
    loading: {
      invoke: {
        src: 'read',
        input: ({ context }) => context,
        onDone: { target: 'loaded', actions: assign({ content: ({ event }) => event.output }) },
        onError: { target: 'error', actions: assign({ error: ({ event }) => errorMessage(event.error) }) },
      },
    },
    loaded: {},
    error: {
      on: { RETRY: { target: 'loading', actions: assign({ revision: ({ context }) => context.revision + 1, error: '' }) } },
    },
  },
})

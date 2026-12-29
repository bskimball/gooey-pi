import { assign, fromPromise, raise, setup } from 'xstate'
import type { DesignBoardDocument as Board, DesignBoardBundle } from 'apex-core/design'

export const tools = { pen: 'P', rect: 'B', arrow: 'A', text: 'T', eraser: 'E' } as const
export type Tool = keyof typeof tools
export const inks = { Ink: '#202632', Blue: '#2458cf', Green: '#138353', Red: '#c93445', Orange: '#d16a15', Purple: '#8145bd' }
type Input = { board: DesignBoardBundle; save: (file: string, document: Board, revision: string) => Promise<string> }
type Context = Input & {
  tool: Tool
  color: string
  strokeWidth: number
  editor?: { x: number; y: number; text: string }
  past: Board[]
  future: Board[]
  error?: string
  shareError?: string
}
type Event =
  | { type: 'TOOL'; tool: Tool }
  | { type: 'COLOR'; color: string }
  | { type: 'WIDTH'; width: number }
  | { type: 'EDIT'; editor?: Context['editor'] }
  | { type: 'COMMIT'; elements: Board['elements'] }
  | { type: 'UNDO' | 'REDO' | 'FLUSH' | 'DIRTY' }
  | { type: 'EXTERNAL' | 'RELOAD'; board: DesignBoardBundle }
  | { type: 'SHARE'; run: () => Promise<void> }
const push = (history: Board[], value: Board) => [...history.slice(-49), value]
const reload = (board: DesignBoardBundle) => ({ board, past: [], future: [], error: undefined, editor: undefined })
export const designWhiteboardMachine = setup({
  types: { context: {} as Context, events: {} as Event, input: {} as Input },
  actors: {
    persist: fromPromise(async ({ input: { save, board } }: { input: Input }) => ({ document: board.document, revision: await save(board.file, board.document, board.revision) })),
    share: fromPromise(({ input }: { input: () => Promise<void> }) => input()),
  },
}).createMachine({
  context: ({ input }) => ({ ...input, ...reload(input.board), tool: 'pen', color: inks.Ink, strokeWidth: 3 }),
  type: 'parallel',
  on: {
    TOOL: { actions: assign(({ event }) => ({ tool: event.tool, editor: undefined })) },
    COLOR: { actions: assign(({ event }) => ({ color: event.color })) },
    WIDTH: { actions: assign(({ event }) => ({ strokeWidth: event.width })) },
    EDIT: { actions: assign(({ event }) => ({ editor: event.editor })) },
  },
  states: {
    sharing: {
      initial: 'idle',
      states: {
        idle: { on: { SHARE: { target: 'sending', actions: assign({ shareError: undefined }) } } },
        sending: {
          invoke: {
            src: 'share',
            input: ({ event }) => {
              if (event.type !== 'SHARE') throw Error('Expected share')
              return event.run
            },
            onDone: 'idle',
            onError: { target: 'idle', actions: assign(({ event }) => ({ shareError: String(event.error) })) },
          },
        },
      },
    },
    storage: {
      initial: 'clean',
      on: {
        COMMIT: {
          actions: [
            assign(({ context: c, event }) => ({
              past: push(c.past, c.board.document),
              future: [],
              editor: undefined,
              board: { ...c.board, document: { ...c.board.document, elements: event.elements } },
            })),
            raise({ type: 'DIRTY' }),
          ],
        },
        UNDO: {
          guard: ({ context: c }) => !!c.past.length,
          actions: [
            assign(({ context: c }) => ({ past: c.past.slice(0, -1), future: push(c.future, c.board.document), board: { ...c.board, document: c.past.at(-1)! } })),
            raise({ type: 'DIRTY' }),
          ],
        },
        REDO: {
          guard: ({ context: c }) => !!c.future.length,
          actions: [
            assign(({ context: c }) => ({ future: c.future.slice(0, -1), past: push(c.past, c.board.document), board: { ...c.board, document: c.future.at(-1)! } })),
            raise({ type: 'DIRTY' }),
          ],
        },
      },
      states: {
        clean: {
          on: {
            EXTERNAL: { guard: ({ context, event }) => context.board.revision !== event.board.revision, actions: assign(({ event }) => reload(event.board)) },
            DIRTY: 'waiting',
          },
        },
        waiting: { after: { 400: 'saving' }, on: { DIRTY: { target: 'waiting', reenter: true }, FLUSH: 'saving' } },
        saving: {
          invoke: {
            src: 'persist',
            input: ({ context }) => ({ board: context.board, save: context.save }),
            onDone: [
              {
                guard: ({ event, context }) => event.output.document !== context.board.document,
                target: 'saving',
                reenter: true,
                actions: assign(({ context, event }) => ({ board: { ...context.board, revision: event.output.revision } })),
              },
              { target: 'clean', actions: assign(({ context, event }) => ({ error: undefined, board: { ...context.board, revision: event.output.revision } })) },
            ],
            onError: { target: 'failed', actions: assign(({ event }) => ({ error: String(event.error) })) },
          },
        },
        failed: { on: { FLUSH: 'saving', DIRTY: 'waiting', RELOAD: { target: 'clean', actions: assign(({ event }) => reload(event.board)) } } },
      },
    },
  },
})

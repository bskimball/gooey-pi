import { assign, fromPromise, setup } from 'xstate'
import { writeClipboardText } from '@/lib/clipboard'
import { renderSafeMermaidSvg } from '@/lib/mermaid-svg'

interface Input {
  source: string
}

interface Context extends Input {
  svg: string | null
  error: string | null
  showSource: boolean
  enlarged: boolean
}

type Event = { type: 'TOGGLE_SOURCE' } | { type: 'TOGGLE_SIZE' } | { type: 'COPY' }

const types: { input?: Input; context?: Context; events?: Event } = {}

export const mermaidFenceMachine = setup({
  types,
  actors: {
    renderDiagram: fromPromise<string, { source: string }>(({ input }) => renderSafeMermaidSvg(input.source)),
    copySource: fromPromise<void, { source: string }>(({ input }) => writeClipboardText(input.source)),
  },
}).createMachine({
  id: 'mermaidFence',
  type: 'parallel',
  context: ({ input }) => ({
    source: input.source,
    svg: null,
    error: null,
    showSource: false,
    enlarged: false,
  }),
  states: {
    render: {
      initial: 'loading',
      states: {
        loading: {
          invoke: {
            src: 'renderDiagram',
            input: ({ context }) => ({ source: context.source }),
            onDone: {
              target: 'ready',
              actions: assign({ svg: ({ event }) => event.output, error: null }),
            },
            onError: {
              target: 'error',
              actions: assign({
                svg: null,
                error: ({ event }) => (event.error instanceof Error ? event.error.message : 'Unable to render Mermaid diagram'),
              }),
            },
          },
        },
        ready: {},
        error: {},
      },
    },
    view: {
      on: {
        TOGGLE_SOURCE: { actions: assign({ showSource: ({ context }) => !context.showSource }) },
        TOGGLE_SIZE: { actions: assign({ enlarged: ({ context }) => !context.enlarged }) },
      },
    },
    copy: {
      initial: 'idle',
      states: {
        idle: { on: { COPY: 'copying' } },
        copying: {
          invoke: {
            src: 'copySource',
            input: ({ context }) => ({ source: context.source }),
            onDone: 'copied',
            onError: 'idle',
          },
        },
        copied: {
          after: { 1800: 'idle' },
          on: { COPY: 'copying' },
        },
      },
    },
  },
})

import { assign, fromPromise, setup } from 'xstate'
import { writeClipboardText } from '@/lib/clipboard'
import { renderSafeMermaidSvg } from '@/lib/mermaid-svg'

const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3] as const

export type MermaidZoom = 'fit' | number

function stepZoom(current: MermaidZoom, delta: 1 | -1): number {
  const base = current === 'fit' ? 1 : current
  if (delta > 0) {
    return ZOOM_STEPS.find((step) => step > base + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]
  }
  for (let i = ZOOM_STEPS.length - 1; i >= 0; i -= 1) {
    if (ZOOM_STEPS[i] < base - 0.001) return ZOOM_STEPS[i]
  }
  return ZOOM_STEPS[0]
}

interface Input {
  source: string
}

interface Context extends Input {
  svg: string | null
  error: string | null
  showSource: boolean
  lightboxOpen: boolean
  zoom: MermaidZoom
}

type Event =
  | { type: 'TOGGLE_SOURCE' }
  | { type: 'OPEN_LIGHTBOX' }
  | { type: 'CLOSE_LIGHTBOX' }
  | { type: 'ZOOM_IN' }
  | { type: 'ZOOM_OUT' }
  | { type: 'ZOOM_ACTUAL' }
  | { type: 'ZOOM_FIT' }
  | { type: 'COPY' }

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
    lightboxOpen: false,
    zoom: 'fit',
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
        OPEN_LIGHTBOX: { actions: assign({ lightboxOpen: true, zoom: 'fit' }) },
        CLOSE_LIGHTBOX: { actions: assign({ lightboxOpen: false }) },
        ZOOM_IN: { actions: assign({ zoom: ({ context }) => stepZoom(context.zoom, 1) }) },
        ZOOM_OUT: { actions: assign({ zoom: ({ context }) => stepZoom(context.zoom, -1) }) },
        ZOOM_ACTUAL: { actions: assign({ zoom: 1 }) },
        ZOOM_FIT: { actions: assign({ zoom: 'fit' }) },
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

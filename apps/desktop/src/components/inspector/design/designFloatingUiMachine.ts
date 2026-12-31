import { assign, setup } from 'xstate'
import type { DesignSidebarTab } from './DesignInspectorSidebar'

export const designFloatingUiMachine = setup({
  types: {
    context: {} as { tab: DesignSidebarTab },
    events: {} as { type: 'OPEN'; tab?: DesignSidebarTab } | { type: 'CLOSE' } | { type: 'SHADE' },
  },
}).createMachine({
  initial: 'expanded',
  context: { tab: 'style' },
  on: {
    OPEN: { target: '.expanded', actions: assign({ tab: ({ context, event }) => event.tab ?? context.tab }) },
    CLOSE: '.rail',
  },
  states: {
    expanded: { on: { SHADE: 'shaded' } },
    shaded: { on: { SHADE: 'expanded' } },
    rail: {},
  },
})

export const MIN_WIDTH = 220
export const MAX_WIDTH = 420
const dock = { right: 12, top: 12, width: 264 }
interface Point {
  x: number
  y: number
}
interface Bounds {
  width: number
  height: number
  paletteHeight: number
}
interface Geometry extends Bounds {
  box: typeof dock
  origin: Point & typeof dock
}

function constrain(box: typeof dock, bounds: Bounds) {
  if (!bounds.width || !bounds.height) return box
  const width = Math.min(Math.max(MIN_WIDTH, box.width), Math.max(0, bounds.width - 24))
  const right = Math.max(12, Math.min(box.right, bounds.width - width - 12))
  const top = Math.max(12, Math.min(box.top, bounds.height - bounds.paletteHeight - 52))
  return { width, right, top }
}

// Keep high-frequency pointer updates local to the palette, away from the artboard tree.
export const paletteGeometryMachine = setup({
  types: {
    context: {} as Geometry,
    events: {} as ({ type: 'DRAG' | 'RESIZE' } & Point & Bounds) | ({ type: 'MOVE' } & Point) | ({ type: 'MEASURE' } & Bounds) | { type: 'END' | 'RESET' | 'CANCEL' },
  },
  actions: {
    start: assign(({ context, event }) => {
      if (event.type !== 'DRAG' && event.type !== 'RESIZE') return {}
      const { width, height, paletteHeight, x, y } = event
      return { width, height, paletteHeight, origin: { ...context.box, x, y } }
    }),
  },
}).createMachine({
  initial: 'idle',
  context: { width: 0, height: 0, paletteHeight: 0, box: dock, origin: { ...dock, x: 0, y: 0 } },
  on: {
    MEASURE: {
      actions: assign(({ context, event }) => ({
        width: event.width,
        height: event.height,
        paletteHeight: event.paletteHeight,
        box: constrain(context.box, event),
      })),
    },
    RESET: { target: '.idle', actions: assign({ box: ({ context }) => constrain(dock, context) }) },
    END: '.idle',
    CANCEL: { target: '.idle', actions: assign({ box: ({ context }) => constrain({ width: context.origin.width, right: context.origin.right, top: context.origin.top }, context) }) },
  },
  states: {
    idle: { on: { DRAG: { target: 'dragging', actions: 'start' }, RESIZE: { target: 'resizing', actions: 'start' } } },
    dragging: {
      on: {
        MOVE: {
          actions: assign({
            box: ({ context, event }) => {
              const { origin } = context
              return constrain({ width: origin.width, right: origin.right + origin.x - event.x, top: origin.top + event.y - origin.y }, context)
            },
          }),
        },
      },
    },
    resizing: {
      on: {
        MOVE: {
          actions: assign({
            box: ({ context, event }) => {
              const { origin, box, width } = context
              const next = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, width - box.right - 12, origin.width + origin.x - event.x))
              return constrain({ ...box, width: next }, context)
            },
          }),
        },
      },
    },
  },
})

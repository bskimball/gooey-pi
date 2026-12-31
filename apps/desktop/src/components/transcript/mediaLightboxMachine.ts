import { assign, setup } from 'xstate'

export const MEDIA_ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3] as const
export const MEDIA_SWIPE_THRESHOLD_PX = 48
const MAX_PAN_OFFSET_PX = 2400

export type MediaZoom = 'fit' | number

export function numericMediaZoom(zoom: MediaZoom): number {
  return zoom === 'fit' ? 1 : zoom
}

export function isMediaZoomed(zoom: MediaZoom): boolean {
  return zoom !== 'fit' && zoom > 1.001
}

export function stepMediaZoom(current: MediaZoom, delta: 1 | -1): number {
  const base = numericMediaZoom(current)
  if (delta > 0) {
    return MEDIA_ZOOM_STEPS.find((step) => step > base + 0.001) ?? MEDIA_ZOOM_STEPS[MEDIA_ZOOM_STEPS.length - 1]
  }
  for (let i = MEDIA_ZOOM_STEPS.length - 1; i >= 0; i -= 1) {
    if (MEDIA_ZOOM_STEPS[i] < base - 0.001) return MEDIA_ZOOM_STEPS[i]
  }
  return MEDIA_ZOOM_STEPS[0]
}

function clampPan(value: number): number {
  return Math.max(-MAX_PAN_OFFSET_PX, Math.min(MAX_PAN_OFFSET_PX, value))
}

function clampIndex(index: number, count: number): number {
  if (count <= 0) return 0
  return Math.max(0, Math.min(count - 1, index))
}

export interface LightboxZoomContext {
  zoom: MediaZoom
  panX: number
  panY: number
  dragging: boolean
  dragPointerId: number | null
  dragStartX: number
  dragStartY: number
  dragOriginPanX: number
  dragOriginPanY: number
}

export type LightboxZoomEvent =
  | { type: 'ZOOM_IN' }
  | { type: 'ZOOM_OUT' }
  | { type: 'ZOOM_ACTUAL' }
  | { type: 'ZOOM_FIT' }
  | { type: 'TOGGLE_DOUBLE_CLICK' }
  | { type: 'WHEEL_ZOOM'; deltaY: number }
  | { type: 'PAN_START'; pointerId: number; clientX: number; clientY: number }
  | { type: 'PAN_MOVE'; pointerId: number; clientX: number; clientY: number }
  | { type: 'PAN_END'; pointerId?: number }
  | { type: 'RESET' }

const zoomTypes: { context?: LightboxZoomContext; events?: LightboxZoomEvent } = {}

export const lightboxZoomMachine = setup({
  types: zoomTypes,
}).createMachine({
  id: 'lightboxZoom',
  initial: 'ready',
  context: {
    zoom: 'fit',
    panX: 0,
    panY: 0,
    dragging: false,
    dragPointerId: null,
    dragStartX: 0,
    dragStartY: 0,
    dragOriginPanX: 0,
    dragOriginPanY: 0,
  },
  states: {
    ready: {
      on: {
        ZOOM_IN: {
          actions: assign({
            zoom: ({ context }) => stepMediaZoom(context.zoom, 1),
          }),
        },
        ZOOM_OUT: {
          actions: assign(({ context }) => {
            const next = stepMediaZoom(context.zoom, -1)
            return next <= 1
              ? { zoom: next, panX: 0, panY: 0, dragging: false, dragPointerId: null }
              : { zoom: next }
          }),
        },
        ZOOM_ACTUAL: {
          actions: assign({
            zoom: 1,
            panX: 0,
            panY: 0,
            dragging: false,
            dragPointerId: null,
          }),
        },
        ZOOM_FIT: {
          actions: assign({
            zoom: 'fit' as MediaZoom,
            panX: 0,
            panY: 0,
            dragging: false,
            dragPointerId: null,
          }),
        },
        TOGGLE_DOUBLE_CLICK: {
          actions: assign(({ context }) =>
            isMediaZoomed(context.zoom)
              ? { zoom: 'fit' as MediaZoom, panX: 0, panY: 0, dragging: false, dragPointerId: null }
              : { zoom: 2, panX: 0, panY: 0, dragging: false, dragPointerId: null },
          ),
        },
        WHEEL_ZOOM: {
          actions: assign(({ context, event }) => {
            if (event.deltaY === 0) return {}
            const next = stepMediaZoom(context.zoom, event.deltaY < 0 ? 1 : -1)
            return next <= 1
              ? { zoom: next, panX: 0, panY: 0, dragging: false, dragPointerId: null }
              : { zoom: next }
          }),
        },
        PAN_START: {
          guard: ({ context }) => isMediaZoomed(context.zoom) && !context.dragging,
          actions: assign(({ context, event }) => ({
            dragging: true,
            dragPointerId: event.pointerId,
            dragStartX: event.clientX,
            dragStartY: event.clientY,
            dragOriginPanX: context.panX,
            dragOriginPanY: context.panY,
          })),
        },
        PAN_MOVE: {
          guard: ({ context, event }) => context.dragging && context.dragPointerId === event.pointerId,
          actions: assign(({ context, event }) => ({
            panX: clampPan(context.dragOriginPanX + (event.clientX - context.dragStartX)),
            panY: clampPan(context.dragOriginPanY + (event.clientY - context.dragStartY)),
          })),
        },
        PAN_END: {
          guard: ({ context, event }) =>
            context.dragging && (event.pointerId === undefined || context.dragPointerId === event.pointerId),
          actions: assign({
            dragging: false,
            dragPointerId: null,
          }),
        },
        RESET: {
          actions: assign({
            zoom: 'fit' as MediaZoom,
            panX: 0,
            panY: 0,
            dragging: false,
            dragPointerId: null,
          }),
        },
      },
    },
  },
})

export interface MediaCarouselContext {
  count: number
  visible: number
  expanded: number | null
  direction: -1 | 0 | 1
  swipeLocked: boolean
  swiping: boolean
  swipePointerId: number | null
  swipeStartX: number
  swipeStartY: number
  swipeOffsetX: number
}

export type MediaCarouselEvent =
  | { type: 'SYNC_COUNT'; count: number }
  | { type: 'SET_VISIBLE'; index: number }
  | { type: 'OPEN_LIGHTBOX'; index: number }
  | { type: 'CLOSE_LIGHTBOX' }
  | { type: 'GO_EXPANDED'; index: number }
  | { type: 'STEP_EXPANDED'; delta: -1 | 1 }
  | { type: 'SET_SWIPE_LOCKED'; locked: boolean }
  | { type: 'SWIPE_START'; pointerId: number; clientX: number; clientY: number }
  | { type: 'SWIPE_MOVE'; pointerId: number; clientX: number; clientY: number }
  | { type: 'SWIPE_END'; pointerId?: number; clientX?: number }
  | { type: 'SWIPE_CANCEL'; pointerId?: number }

const carouselTypes: { input?: { count: number }; context?: MediaCarouselContext; events?: MediaCarouselEvent } = {}

export const mediaCarouselMachine = setup({
  types: carouselTypes,
}).createMachine({
  id: 'mediaCarousel',
  initial: 'active',
  context: ({ input }) => ({
    count: Math.max(0, input.count),
    visible: 0,
    expanded: null,
    direction: 0,
    swipeLocked: false,
    swiping: false,
    swipePointerId: null,
    swipeStartX: 0,
    swipeStartY: 0,
    swipeOffsetX: 0,
  }),
  states: {
    active: {
      on: {
        SYNC_COUNT: {
          actions: assign(({ context, event }) => {
            const count = Math.max(0, event.count)
            return {
              count,
              visible: clampIndex(context.visible, count),
              expanded: context.expanded === null ? null : clampIndex(context.expanded, count),
            }
          }),
        },
        SET_VISIBLE: {
          actions: assign(({ context, event }) => ({
            visible: clampIndex(event.index, context.count),
          })),
        },
        OPEN_LIGHTBOX: {
          actions: assign(({ context, event }) => ({
            expanded: clampIndex(event.index, context.count),
            direction: 0 as const,
            swipeLocked: false,
            swiping: false,
            swipePointerId: null,
            swipeOffsetX: 0,
          })),
        },
        CLOSE_LIGHTBOX: {
          actions: assign(({ context }) => ({
            visible: context.expanded === null ? context.visible : clampIndex(context.expanded, context.count),
            expanded: null,
            direction: 0 as const,
            swipeLocked: false,
            swiping: false,
            swipePointerId: null,
            swipeOffsetX: 0,
          })),
        },
        GO_EXPANDED: {
          guard: ({ context }) => context.expanded !== null,
          actions: assign(({ context, event }) => {
            const next = clampIndex(event.index, context.count)
            const current = context.expanded ?? 0
            const direction: -1 | 0 | 1 = next > current ? 1 : next < current ? -1 : 0
            return {
              expanded: next,
              direction,
              swipeLocked: false,
              swiping: false,
              swipePointerId: null,
              swipeOffsetX: 0,
            }
          }),
        },
        STEP_EXPANDED: {
          guard: ({ context }) => context.expanded !== null,
          actions: assign(({ context, event }) => {
            const current = context.expanded ?? 0
            const next = clampIndex(current + event.delta, context.count)
            if (next === current) return {}
            return {
              expanded: next,
              direction: event.delta,
              swipeLocked: false,
              swiping: false,
              swipePointerId: null,
              swipeOffsetX: 0,
            }
          }),
        },
        SET_SWIPE_LOCKED: {
          actions: assign(({ event }) =>
            event.locked
              ? { swipeLocked: true, swiping: false, swipePointerId: null, swipeOffsetX: 0 }
              : { swipeLocked: false },
          ),
        },
        SWIPE_START: {
          guard: ({ context }) =>
            context.expanded !== null && !context.swipeLocked && !context.swiping && context.count > 1,
          actions: assign(({ event }) => ({
            swiping: true,
            swipePointerId: event.pointerId,
            swipeStartX: event.clientX,
            swipeStartY: event.clientY,
            swipeOffsetX: 0,
          })),
        },
        SWIPE_MOVE: {
          guard: ({ context, event }) =>
            context.swiping &&
            !context.swipeLocked &&
            context.expanded !== null &&
            context.swipePointerId === event.pointerId,
          actions: assign(({ context, event }) => {
            const dx = event.clientX - context.swipeStartX
            const dy = event.clientY - context.swipeStartY
            if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 16 && Math.abs(context.swipeOffsetX) < 8) {
              return { swiping: false, swipePointerId: null, swipeOffsetX: 0 }
            }
            const current = context.expanded ?? 0
            const atLeadingEdge = current === 0 && dx > 0
            const atTrailingEdge = current >= context.count - 1 && dx < 0
            const offset = atLeadingEdge || atTrailingEdge ? Math.round(dx * 0.28) : Math.round(dx)
            return { swipeOffsetX: offset }
          }),
        },
        SWIPE_END: {
          guard: ({ context, event }) =>
            context.swiping &&
            context.expanded !== null &&
            (event.pointerId === undefined || context.swipePointerId === event.pointerId),
          actions: assign(({ context, event }) => {
            const current = context.expanded ?? 0
            const rawDx = event.clientX !== undefined ? event.clientX - context.swipeStartX : context.swipeOffsetX
            let next = current
            let direction: -1 | 0 | 1 = 0
            if (!context.swipeLocked) {
              if (rawDx <= -MEDIA_SWIPE_THRESHOLD_PX && current < context.count - 1) {
                next = current + 1
                direction = 1
              } else if (rawDx >= MEDIA_SWIPE_THRESHOLD_PX && current > 0) {
                next = current - 1
                direction = -1
              }
            }
            return {
              expanded: next,
              direction,
              swipeLocked: next !== current ? false : context.swipeLocked,
              swiping: false,
              swipePointerId: null,
              swipeOffsetX: 0,
            }
          }),
        },
        SWIPE_CANCEL: {
          guard: ({ context, event }) =>
            context.swiping && (event.pointerId === undefined || context.swipePointerId === event.pointerId),
          actions: assign({
            swiping: false,
            swipePointerId: null,
            swipeOffsetX: 0,
          }),
        },
      },
    },
  },
})

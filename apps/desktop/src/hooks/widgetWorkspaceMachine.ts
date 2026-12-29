import { assign, setup } from 'xstate'
import type { WidgetBundle, WidgetListing, WidgetRecord, WidgetScope } from '@/types/api'

export interface WidgetWorkspaceContext {
  widgets: WidgetRecord[]
  root: string
  scope: WidgetScope
  activeSlug: string | null
  activeBundle: WidgetBundle | null
  isVisible: boolean
  frameRevision: number
  error: string | null
}

export type WidgetWorkspaceEvent =
  | { type: 'SET_VISIBLE'; visible: boolean }
  | { type: 'LOAD_STARTED' }
  | { type: 'WIDGETS_LOADED'; list: WidgetListing }
  | { type: 'SELECT_WIDGET'; slug: string | null }
  | { type: 'WIDGET_LOADED'; bundle: WidgetBundle }
  | { type: 'WIDGET_SAVED'; bundle: WidgetBundle }
  | { type: 'WIDGET_DELETED'; slug: string }
  | { type: 'STATE_UPDATED'; slug: string; state: unknown; hasState: boolean }
  | { type: 'REFRESH_FRAME' }
  | { type: 'LOAD_FAILED'; error: string }
  | { type: 'RESET' }

function initialContext(): WidgetWorkspaceContext {
  return {
    widgets: [],
    root: '',
    scope: 'global',
    activeSlug: null,
    activeBundle: null,
    isVisible: false,
    frameRevision: 0,
    error: null,
  }
}

export function shouldMountWidgetFrame(context: Pick<WidgetWorkspaceContext, 'isVisible' | 'activeBundle'>): boolean {
  return context.isVisible && context.activeBundle !== null
}

function upsertWidgetRecord(widgets: readonly WidgetRecord[], record: WidgetRecord): WidgetRecord[] {
  const exists = widgets.some((w) => w.slug === record.slug)
  const next = exists
    ? widgets.map((w) => (w.slug === record.slug ? record : w))
    : [record, ...widgets]
  return [...next].sort((a, b) => b.updatedAt - a.updatedAt)
}

export const widgetWorkspaceMachine = setup({
  types: {
    context: {} as WidgetWorkspaceContext,
    events: {} as WidgetWorkspaceEvent,
  },
}).createMachine({
  id: 'widgetWorkspace',
  type: 'parallel',
  context: initialContext,
  states: {
    lifecycle: {
      initial: 'idle',
      states: {
        idle: {},
        loading: {},
        ready: {},
        error: {},
      },
      on: {
        LOAD_STARTED: {
          target: '.loading',
          actions: assign({ error: null }),
        },
        WIDGETS_LOADED: {
          target: '.ready',
          actions: assign(({ context, event: { list } }) => {
            const stillExists = context.activeSlug !== null && list.widgets.some((w) => w.slug === context.activeSlug)
            const nextSlug = stillExists ? context.activeSlug : (list.widgets[0]?.slug ?? null)
            const keepBundle = nextSlug !== null && context.activeBundle?.widget.slug === nextSlug
            return {
              root: list.root,
              scope: list.scope,
              widgets: list.widgets,
              activeSlug: nextSlug,
              activeBundle: keepBundle ? context.activeBundle : null,
              error: null,
            }
          }),
        },
        SELECT_WIDGET: {
          actions: assign(({ context, event }) => ({
            activeSlug: event.slug,
            activeBundle: event.slug && context.activeBundle?.widget.slug === event.slug ? context.activeBundle : null,
            error: null,
          })),
        },
        WIDGET_LOADED: {
          target: '.ready',
          actions: assign(({ context, event: { bundle } }) => ({
            activeSlug: bundle.widget.slug,
            activeBundle: bundle,
            widgets: upsertWidgetRecord(context.widgets, bundle.widget),
            error: null,
          })),
        },
        WIDGET_SAVED: {
          target: '.ready',
          actions: assign(({ context, event: { bundle } }) => ({
            activeSlug: bundle.widget.slug,
            activeBundle: bundle,
            widgets: upsertWidgetRecord(context.widgets, bundle.widget),
            frameRevision: context.frameRevision + 1,
            error: null,
          })),
        },
        WIDGET_DELETED: {
          target: '.ready',
          actions: assign(({ context, event: { slug } }) => {
            const remaining = context.widgets.filter((w) => w.slug !== slug)
            const wasActive = context.activeSlug === slug
            return {
              widgets: remaining,
              activeSlug: wasActive ? (remaining[0]?.slug ?? null) : context.activeSlug,
              activeBundle: wasActive ? null : context.activeBundle,
              error: null,
            }
          }),
        },
        STATE_UPDATED: {
          actions: assign(({ context, event }) => ({
            widgets: context.widgets.map((w) => (w.slug === event.slug ? { ...w, hasState: event.hasState } : w)),
            activeBundle: context.activeBundle && context.activeBundle.widget.slug === event.slug
              ? {
                  ...context.activeBundle,
                  state: event.state,
                  widget: { ...context.activeBundle.widget, hasState: event.hasState },
                }
              : context.activeBundle,
          })),
        },
        REFRESH_FRAME: {
          actions: assign(({ context }) => ({ frameRevision: context.frameRevision + 1 })),
        },
        LOAD_FAILED: {
          target: '.error',
          actions: assign(({ event }) => ({ error: event.error })),
        },
        RESET: {
          target: '.idle',
          actions: assign(({ context }) => ({
            ...initialContext(),
            isVisible: context.isVisible,
          })),
        },
      },
    },
    frame: {
      initial: 'hibernated',
      states: {
        hibernated: {
          always: {
            guard: ({ context }) => shouldMountWidgetFrame(context),
            target: 'mounted',
          },
        },
        mounted: {
          always: {
            guard: ({ context }) => !shouldMountWidgetFrame(context),
            target: 'hibernated',
          },
        },
      },
      on: {
        SET_VISIBLE: {
          actions: assign(({ event }) => ({ isVisible: event.visible })),
        },
      },
    },
  },
})

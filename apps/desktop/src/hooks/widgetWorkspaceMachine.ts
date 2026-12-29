import { assign, setup } from 'xstate'
import type { WidgetBundle, WidgetListing, WidgetRecord, WidgetScope } from '@/types/api'

export interface WidgetWorkspaceContext {
  widgets: WidgetRecord[]
  root: string
  scope: WidgetScope
  activeSlug: string | null
  activeBundle: WidgetBundle | null
  activeCwd: string | undefined
  isVisible: boolean
  frameRevision: number
  error: string | null
}

export type WidgetWorkspaceEvent =
  | { type: 'SET_VISIBLE'; visible: boolean }
  | { type: 'LOAD_STARTED' }
  | { type: 'WIDGETS_LOADED'; list: WidgetListing }
  | { type: 'SELECT_WIDGET'; slug: string | null }
  | { type: 'WIDGET_LOADED'; bundle: WidgetBundle; cwd?: string; forceReload?: boolean }
  | { type: 'WIDGET_SAVED'; bundle: WidgetBundle; cwd?: string }
  | { type: 'WIDGET_DELETED'; slug: string }
  | { type: 'STATE_UPDATED'; slug: string; state?: unknown; hasState: boolean; stateRevision?: string; updateState?: boolean }
  | { type: 'STATE_SAVE_FAILED'; error: string }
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
    activeCwd: undefined,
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
              activeCwd: keepBundle ? context.activeCwd : undefined,
              error: null,
            }
          }),
        },
        SELECT_WIDGET: {
          actions: assign(({ context, event }) => {
            const keepBundle = Boolean(event.slug && context.activeBundle?.widget.slug === event.slug)
            return {
              activeSlug: event.slug,
              activeBundle: keepBundle ? context.activeBundle : null,
              activeCwd: keepBundle ? context.activeCwd : undefined,
              error: null,
            }
          }),
        },
        WIDGET_LOADED: {
          target: '.ready',
          actions: assign(({ context, event: { bundle, cwd, forceReload } }) => {
            const nextCwd = bundle.widget.scope === 'project' ? cwd : undefined
            const prev = context.activeBundle
            const sameWidget =
              prev !== null &&
              prev.widget.slug === bundle.widget.slug &&
              context.activeCwd === nextCwd
            const unchangedContent =
              sameWidget &&
              !forceReload &&
              prev.revision === bundle.revision &&
              (prev.stateRevision ?? '') === (bundle.stateRevision ?? '')
            const nextBundle: WidgetBundle = unchangedContent && prev.frameUrl
              ? { ...bundle, frameUrl: prev.frameUrl }
              : bundle
            return {
              activeSlug: nextBundle.widget.slug,
              activeBundle: nextBundle,
              activeCwd: nextCwd,
              widgets: upsertWidgetRecord(context.widgets, nextBundle.widget),
              error: null,
            }
          }),
        },
        WIDGET_SAVED: {
          target: '.ready',
          actions: assign(({ context, event: { bundle, cwd } }) => ({
            activeSlug: bundle.widget.slug,
            activeBundle: bundle,
            activeCwd: bundle.widget.scope === 'project' ? cwd : undefined,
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
              activeCwd: wasActive ? undefined : context.activeCwd,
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
                  ...(event.updateState === false ? {} : { state: event.state }),
                  ...(event.stateRevision !== undefined ? { stateRevision: event.stateRevision } : {}),
                  widget: { ...context.activeBundle.widget, hasState: event.hasState },
                }
              : context.activeBundle,
            ...(event.updateState === false ? {} : { error: null }),
          })),
        },
        STATE_SAVE_FAILED: {
          actions: assign(({ event }) => ({ error: event.error })),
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

import { assign, fromPromise, setup } from 'xstate'

type Input = { draftKey: string | null }
type Draft = { text: string; revision: string }
type Submit = { type: 'SUBMIT'; deliver: (text: string) => Promise<void> }
type Event =
  | Submit
  | { type: 'EDIT'; text: string }
  | { type: 'PREPARE'; text: string }
  | { type: 'TOGGLE_EXPANDED' }
  | { type: 'TOGGLE_SOURCE' }
  | { type: 'TOGGLE_SIZE' }
  | { type: 'FRAME_LOADED' }
  | { type: 'RESET_FRAME' }
interface Context extends Input {
  expanded: boolean
  showSource: boolean
  enlarged: boolean
  frameLoaded: boolean
  revision: number
  draft: string
  draftRevision: string | null
  userEdited: boolean
}

function readDraft(key: string | null): Draft | null {
  try {
    const value: unknown = key ? JSON.parse(sessionStorage.getItem(key) ?? 'null') : null
    return value && typeof value === 'object' && 'text' in value && typeof value.text === 'string' && 'revision' in value && typeof value.revision === 'string'
      ? { text: value.text, revision: value.revision }
      : null
  } catch {
    return null
  }
}

function saveDraft(key: string | null, text: string): string | null {
  try {
    if (!key) return null
    const revision = crypto.randomUUID()
    sessionStorage.setItem(key, JSON.stringify({ text, revision }))
    return revision
  } catch {
    return null
  }
}

const types: { input?: Input; context?: Context; events?: Event } = {}
export const htmlFenceMachine = setup({
  types,
  actors: {
    submit: fromPromise<void, { context: Context; deliver: Submit['deliver'] }>(async ({ input }) => {
      const { draft, draftKey, draftRevision } = input.context
      await input.deliver(draft.trim())
      // A completed send can outlive the card; never erase a newer draft.
      try {
        if (draftKey && draftRevision && readDraft(draftKey)?.revision === draftRevision) sessionStorage.removeItem(draftKey)
      } catch {
        /* Storage is optional. */
      }
    }),
  },
}).createMachine({
  id: 'htmlFence',
  type: 'parallel',
  context: ({ input }) => {
    const saved = readDraft(input.draftKey)
    return {
      ...input,
      expanded: true,
      showSource: false,
      enlarged: false,
      frameLoaded: typeof window === 'undefined',
      revision: 0,
      draft: saved?.text ?? '',
      draftRevision: saved?.revision ?? null,
      userEdited: Boolean(saved?.text),
    }
  },
  states: {
    view: {
      on: {
        TOGGLE_EXPANDED: { actions: assign(({ context }) => ({ expanded: !context.expanded, frameLoaded: context.expanded && context.frameLoaded })) },
        TOGGLE_SOURCE: { actions: assign(({ context }) => ({ showSource: !context.showSource, frameLoaded: !context.showSource && context.frameLoaded })) },
        TOGGLE_SIZE: { actions: assign({ enlarged: ({ context }) => !context.enlarged }) },
        FRAME_LOADED: { actions: assign({ frameLoaded: true }) },
        RESET_FRAME: { actions: assign({ frameLoaded: false, revision: ({ context }) => context.revision + 1 }) },
      },
    },
    feedback: {
      initial: 'idle',
      on: {
        EDIT: {
          target: '.idle',
          actions: assign(({ context, event }) => ({ draft: event.text, userEdited: Boolean(event.text), draftRevision: saveDraft(context.draftKey, event.text) })),
        },
        PREPARE: {
          guard: ({ context }) => !context.userEdited,
          target: '.prepared',
          actions: assign(({ context, event }) => ({ draft: event.text, draftRevision: saveDraft(context.draftKey, event.text) })),
        },
        SUBMIT: { guard: ({ context }) => Boolean(context.draft.trim()), target: '.sending' },
      },
      states: {
        idle: {},
        prepared: {},
        sending: {
          on: { EDIT: {}, PREPARE: {}, SUBMIT: {} },
          invoke: {
            src: 'submit',
            input: ({ context, event }) => {
              if (event.type !== 'SUBMIT') throw new Error('Missing feedback submission')
              return { context, deliver: event.deliver }
            },
            onDone: { target: 'sent', actions: assign({ draft: '', userEdited: false }) },
            onError: { target: 'failed', actions: assign({ userEdited: true }) },
          },
        },
        sent: {},
        failed: {},
      },
    },
  },
})

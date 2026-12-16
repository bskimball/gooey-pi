import { Annotation, Prec, StateEffect, StateField, Transaction, type Extension } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, WidgetType, keymap, type ViewUpdate } from '@codemirror/view'
import { assign, createActor, setup } from 'xstate'

export const DEFAULT_AUTOCOMPLETE_DEBOUNCE_MS = 450
export const MAX_AUTOCOMPLETE_PREFIX_CHARS = 4000
export const MAX_AUTOCOMPLETE_SUFFIX_CHARS = 2000

export interface GhostTextSuggestion {
  pos: number
  text: string
}

export interface InlineAutocompleteRequestParams {
  requestId: string
  prefix: string
  suffix: string
}

export interface InlineAutocompleteConfig {
  enabled: boolean
  debounceMs?: number
  maxPrefixChars?: number
  maxSuffixChars?: number
  request(params: InlineAutocompleteRequestParams): Promise<string | null>
  cancel(requestId: string): void
}

export const setGhostText = StateEffect.define<GhostTextSuggestion | null>()
export const skipAutocompleteAnnotation = Annotation.define<boolean>()
const ghostAcceptAnnotation = Annotation.define<boolean>()

class GhostTextWidget extends WidgetType {
  constructor(readonly text: string) {
    super()
  }

  eq(other: GhostTextWidget): boolean {
    return other.text === this.text
  }

  toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.className = 'cm-ghost-text'
    span.setAttribute('data-ghost-text', 'true')
    span.setAttribute('aria-hidden', 'true')
    span.textContent = this.text
    return span
  }

  ignoreEvent(): boolean {
    return true
  }
}

export const ghostTextField = StateField.define<GhostTextSuggestion | null>({
  create: () => null,
  update(value, tr) {
    let next = value
    let hasEffect = false
    for (const effect of tr.effects) {
      if (effect.is(setGhostText)) {
        hasEffect = true
        next = effect.value
      }
    }
    if (hasEffect) {
      if (!next || !next.text || tr.state.readOnly) return null
      const main = tr.state.selection.main
      if (!main.empty || main.head !== next.pos || next.pos < 0 || next.pos > tr.state.doc.length) return null
      return next
    }
    if (!value) return null
    if (tr.docChanged || tr.state.readOnly) return null
    if (tr.selection) {
      const main = tr.state.selection.main
      if (!main.empty || main.head !== value.pos) return null
    }
    return value
  },
  provide: (field) =>
    EditorView.decorations.from(field, (ghost) => {
      if (!ghost || !ghost.text) return Decoration.none
      return Decoration.set([
        Decoration.widget({
          widget: new GhostTextWidget(ghost.text),
          side: 1,
        }).range(ghost.pos),
      ])
    }),
})

const ghostTextTheme = EditorView.baseTheme({
  '.cm-ghost-text': {
    color: 'var(--text-tertiary)',
    opacity: '0.72',
    pointerEvents: 'none',
    whiteSpace: 'pre',
    fontFamily: 'var(--font-family-code)',
    userSelect: 'none',
  },
})

/** Extract the next word or line chunk for partial ghost-text acceptance. */
export function nextGhostChunk(text: string): string {
  if (!text) return ''
  const match = /^(?:\r?\n[ \t]*|[ \t]+)?(?:[\w$]+|[^\s\w$]+)/.exec(text)
  if (match && match[0].length > 0) return match[0]
  const whitespace = /^(?:\r?\n[ \t]*|[ \t]+)/.exec(text)
  if (whitespace && whitespace[0].length > 0) return whitespace[0]
  return text
}

export function acceptGhostText(view: EditorView): boolean {
  const ghost = view.state.field(ghostTextField, false)
  if (!ghost || !ghost.text || view.state.readOnly) return false
  const nextPos = ghost.pos + ghost.text.length
  view.dispatch({
    changes: { from: ghost.pos, to: ghost.pos, insert: ghost.text },
    selection: { anchor: nextPos },
    effects: setGhostText.of(null),
    annotations: [ghostAcceptAnnotation.of(true), Transaction.userEvent.of('input.complete')],
  })
  return true
}

export function acceptGhostTextChunk(view: EditorView): boolean {
  const ghost = view.state.field(ghostTextField, false)
  if (!ghost || !ghost.text || view.state.readOnly) return false
  const chunk = nextGhostChunk(ghost.text)
  if (!chunk) return false
  const remainder = ghost.text.slice(chunk.length)
  const nextPos = ghost.pos + chunk.length
  view.dispatch({
    changes: { from: ghost.pos, to: ghost.pos, insert: chunk },
    selection: { anchor: nextPos },
    effects: setGhostText.of(remainder ? { pos: nextPos, text: remainder } : null),
    annotations: [ghostAcceptAnnotation.of(true), Transaction.userEvent.of('input.complete')],
  })
  return true
}

export function dismissGhostText(view: EditorView): boolean {
  const ghost = view.state.field(ghostTextField, false)
  if (!ghost) return false
  view.dispatch({ effects: setGhostText.of(null) })
  return true
}

const ghostTextKeymap = Prec.high(
  keymap.of([
    { key: 'Tab', run: acceptGhostText },
    { key: 'Mod-ArrowRight', run: acceptGhostTextChunk },
    { key: 'Escape', run: dismissGhostText },
  ]),
)

const autocompleteLifecycleMachine = setup({
  types: {
    context: {} as {
      activeRequestId: string | null
      expectedVersion: number | null
      expectedPos: number | null
    },
    events: {} as
      | { type: 'SCHEDULE' }
      | { type: 'START_REQUEST'; requestId: string; version: number; pos: number }
      | { type: 'COMPLETE'; requestId: string }
      | { type: 'CANCEL' },
  },
}).createMachine({
  id: 'inlineAutocompleteLifecycle',
  initial: 'idle',
  context: {
    activeRequestId: null,
    expectedVersion: null,
    expectedPos: null,
  },
  states: {
    idle: {
      on: {
        SCHEDULE: 'debouncing',
        CANCEL: 'idle',
      },
    },
    debouncing: {
      on: {
        SCHEDULE: 'debouncing',
        START_REQUEST: {
          target: 'requesting',
          actions: assign({
            activeRequestId: ({ event }) => event.requestId,
            expectedVersion: ({ event }) => event.version,
            expectedPos: ({ event }) => event.pos,
          }),
        },
        CANCEL: 'idle',
      },
    },
    requesting: {
      on: {
        COMPLETE: {
          guard: ({ context, event }) => context.activeRequestId === event.requestId,
          target: 'idle',
          actions: assign({
            activeRequestId: null,
            expectedVersion: null,
            expectedPos: null,
          }),
        },
        SCHEDULE: {
          target: 'debouncing',
          actions: assign({
            activeRequestId: null,
            expectedVersion: null,
            expectedPos: null,
          }),
        },
        CANCEL: {
          target: 'idle',
          actions: assign({
            activeRequestId: null,
            expectedVersion: null,
            expectedPos: null,
          }),
        },
      },
    },
  },
})

let fallbackRequestSequence = 0

function createRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  fallbackRequestSequence += 1
  return `editor-ac-${fallbackRequestSequence}-${Date.now()}`
}

export function inlineAutocomplete(config?: InlineAutocompleteConfig): Extension {
  if (!config || !config.enabled) return []

  const debounceMs = config.debounceMs ?? DEFAULT_AUTOCOMPLETE_DEBOUNCE_MS
  const maxPrefixChars = config.maxPrefixChars ?? MAX_AUTOCOMPLETE_PREFIX_CHARS
  const maxSuffixChars = config.maxSuffixChars ?? MAX_AUTOCOMPLETE_SUFFIX_CHARS

  const requesterPlugin = ViewPlugin.fromClass(
    class InlineAutocompleteController {
      private readonly actor = createActor(autocompleteLifecycleMachine).start()
      private timer: ReturnType<typeof setTimeout> | null = null
      private docVersion = 0
      private destroyed = false

      constructor(private readonly view: EditorView) {}

      private canRequest(): boolean {
        const { state } = this.view
        return (
          !this.destroyed &&
          config.enabled &&
          !state.readOnly &&
          state.facet(EditorView.editable) &&
          state.selection.main.empty &&
          state.doc.length > 0
        )
      }

      cancelPending(): void {
        if (this.timer !== null) {
          clearTimeout(this.timer)
          this.timer = null
        }
        const activeRequestId = this.actor.getSnapshot().context.activeRequestId
        this.actor.send({ type: 'CANCEL' })
        if (activeRequestId) {
          config.cancel(activeRequestId)
        }
      }

      private schedule(): void {
        this.cancelPending()
        this.actor.send({ type: 'SCHEDULE' })
        this.timer = setTimeout(() => {
          this.timer = null
          this.fireRequest()
        }, debounceMs)
      }

      private fireRequest(): void {
        if (!this.canRequest()) {
          this.actor.send({ type: 'CANCEL' })
          return
        }
        const { state } = this.view
        const pos = state.selection.main.head
        const prefix = state.sliceDoc(Math.max(0, pos - maxPrefixChars), pos)
        const suffix = state.sliceDoc(pos, Math.min(state.doc.length, pos + maxSuffixChars))
        const requestId = createRequestId()
        const version = this.docVersion

        this.actor.send({ type: 'START_REQUEST', requestId, version, pos })

        void Promise.resolve(config.request({ requestId, prefix, suffix })).then(
          (suggestion) => {
            const snapshot = this.actor.getSnapshot()
            if (
              this.destroyed ||
              !snapshot.matches('requesting') ||
              snapshot.context.activeRequestId !== requestId
            ) {
              return
            }
            const { expectedVersion, expectedPos } = snapshot.context
            this.actor.send({ type: 'COMPLETE', requestId })
            if (
              expectedVersion !== this.docVersion ||
              expectedPos === null ||
              !this.canRequest() ||
              this.view.state.selection.main.head !== expectedPos
            ) {
              return
            }
            if (typeof suggestion === 'string' && suggestion.length > 0) {
              this.view.dispatch({
                effects: setGhostText.of({ pos: expectedPos, text: suggestion }),
              })
            }
          },
          () => {
            if (!this.destroyed) {
              this.actor.send({ type: 'COMPLETE', requestId })
            }
          },
        )
      }

      update(update: ViewUpdate): void {
        if (update.docChanged) {
          this.docVersion += 1
        }
        const isGhostAccept = update.transactions.some((tr) => tr.annotation(ghostAcceptAnnotation))
        const isSkipped = update.transactions.some((tr) => tr.annotation(skipAutocompleteAnnotation))
        const clearedGhost = update.transactions.some((tr) =>
          tr.effects.some((effect) => effect.is(setGhostText) && effect.value === null),
        )

        if (update.state.readOnly || !update.state.facet(EditorView.editable)) {
          this.cancelPending()
          return
        }

        if (update.docChanged) {
          if (isGhostAccept || isSkipped) {
            this.cancelPending()
            return
          }
          if (this.canRequest()) {
            this.schedule()
          } else {
            this.cancelPending()
          }
          return
        }

        if (update.selectionSet || clearedGhost) {
          this.cancelPending()
        }
      }

      destroy(): void {
        this.destroyed = true
        this.cancelPending()
        this.actor.stop()
      }
    },
  )

  const blurHandler = EditorView.domEventHandlers({
    blur(_event, view) {
      view.plugin(requesterPlugin)?.cancelPending()
      if (view.state.field(ghostTextField, false)) {
        view.dispatch({ effects: setGhostText.of(null) })
      }
    },
  })

  return [ghostTextField, ghostTextTheme, ghostTextKeymap, requesterPlugin, blurHandler]
}

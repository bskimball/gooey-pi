import { Annotation, Prec, StateEffect, StateField, Transaction, type Extension } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, WidgetType, keymap, type ViewUpdate } from '@codemirror/view'
import { assign, createActor, setup } from 'xstate'
import { nextGhostChunk } from '@/lib/ghost-text'

export { nextGhostChunk }

export const DEFAULT_AUTOCOMPLETE_DEBOUNCE_MS = 300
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

function suppressAutocomplete(tr: Transaction) {
  return tr.annotation(skipAutocompleteAnnotation) || tr.isUserEvent('input.type.compose') ||
    tr.isUserEvent('undo') || tr.isUserEvent('redo')
}

export const ghostTextField = StateField.define<GhostTextSuggestion | null>({
  create: () => null,
  update(value, tr) {
    if (tr.state.selection.ranges.length !== 1 || suppressAutocomplete(tr)) return null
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
      return { ...next, text: next.text.replace(/\r\n?/g, '\n') }
    }
    if (!value) return null
    if (tr.state.readOnly) return null
    if (tr.docChanged) {
      const main = tr.newSelection.main
      const length = tr.newDoc.length - tr.startState.doc.length
      if (!main.empty || length <= 0 || length >= value.text.length || main.head !== value.pos + length) return null
      let matches = true
      tr.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
        matches &&= from === value.pos && to === from && inserted.length === length && value.text.startsWith(inserted.toString())
      }, true)
      return matches ? { pos: main.head, text: value.text.slice(length) } : null
    }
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

// CodeMirror splits strings only on the file's configured line separator.
function insertion(view: EditorView, text: string) {
  const { state } = view
  return state.toText(state.lineBreak === '\n' ? text : text.replaceAll('\n', state.lineBreak))
}

export function acceptGhostText(view: EditorView): boolean {
  if (view.composing) return false
  const ghost = view.state.field(ghostTextField, false)
  if (!ghost || !ghost.text || view.state.readOnly) return false
  const insert = insertion(view, ghost.text)
  const nextPos = ghost.pos + insert.length
  view.dispatch({
    changes: { from: ghost.pos, to: ghost.pos, insert },
    selection: { anchor: nextPos },
    effects: setGhostText.of(null),
    annotations: [ghostAcceptAnnotation.of(true), Transaction.userEvent.of('input.complete')],
  })
  return true
}

export function acceptGhostTextChunk(view: EditorView): boolean {
  if (view.composing) return false
  const ghost = view.state.field(ghostTextField, false)
  if (!ghost || !ghost.text || view.state.readOnly) return false
  const chunk = nextGhostChunk(ghost.text)
  if (!chunk) return false
  const remainder = ghost.text.slice(chunk.length)
  const insert = insertion(view, chunk)
  const nextPos = ghost.pos + insert.length
  view.dispatch({
    changes: { from: ghost.pos, to: ghost.pos, insert },
    selection: { anchor: nextPos },
    effects: setGhostText.of(remainder ? { pos: nextPos, text: remainder } : null),
    annotations: [ghostAcceptAnnotation.of(true), Transaction.userEvent.of('input.complete')],
  })
  return true
}

export function dismissGhostText(view: EditorView): boolean {
  if (view.composing) return false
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
      | { type: 'TYPE'; version: number; pos: number }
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
        TYPE: {
          actions: assign({
            expectedVersion: ({ event }) => event.version,
            expectedPos: ({ event }) => event.pos,
          }),
        },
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

function contextKey(prefix: string, suffix: string) {
  return prefix.slice(-512) + '\0' + suffix.slice(0, 256)
}

function typedAtCursor(update: ViewUpdate) {
  const before = update.startState.selection.main.head
  const after = update.state.selection.main.head
  if (after <= before || !update.transactions.every(tr => tr.isUserEvent('input.type'))) return false
  let contiguous = true
  update.changes.iterChanges((from, to, _fromB, toB) => {
    contiguous &&= from === before && to === before && toB === after
  }, true)
  return contiguous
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
      private readonly cache = new Map<string, string>()
      private docVersion = 0
      private destroyed = false

      constructor(private readonly view: EditorView) {}

      private canRequest(): boolean {
        const { state } = this.view
        return (
          !this.destroyed &&
          config.enabled &&
          !this.view.composing &&
          state.selection.ranges.length === 1 &&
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

      private cacheKey(): string {
        const { state } = this.view
        const pos = state.selection.main.head
        const prefix = state.sliceDoc(Math.max(0, pos - Math.min(512, maxPrefixChars)), pos)
        const suffix = state.sliceDoc(pos, Math.min(state.doc.length, pos + Math.min(256, maxSuffixChars)))
        return contextKey(prefix, suffix)
      }

      private schedule(cacheOnly = false): void {
        this.cancelPending()
        const key = this.cacheKey()
        const cached = this.cache.get(key)
        if (!cached && cacheOnly) return
        this.actor.send({ type: 'SCHEDULE' })
        this.timer = setTimeout(() => {
          this.timer = null
          if (!cached) return this.fireRequest()
          this.actor.send({ type: 'CANCEL' })
          if (!this.canRequest() || key !== this.cacheKey()) return
          this.cache.delete(key)
          this.cache.set(key, cached)
          this.view.dispatch({ effects: setGhostText.of({ pos: this.view.state.selection.main.head, text: cached }) })
        }, cached ? 0 : debounceMs)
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

        void config.request({ requestId, prefix, suffix }).catch(() => null).then(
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
            const typed = this.view.state.doc.sliceString(pos, expectedPos)
            const text = suggestion?.replace(/\r\n?/g, '\n') ?? ''
            if (text) {
              this.cache.set(contextKey(prefix, suffix), text)
              if (this.cache.size > 16) this.cache.delete(this.cache.keys().next().value!)
            }
            if (typed && (!text.startsWith(typed) || text === typed)) {
              this.schedule()
            } else if (text.length > typed.length) {
              this.view.dispatch({
                effects: setGhostText.of({ pos: expectedPos, text: text.slice(typed.length) }),
              })
            }
          },
        )
      }

      update(update: ViewUpdate): void {
        if (update.docChanged) {
          this.docVersion += 1
        }
        const isGhostAccept = update.transactions.some((tr) => tr.annotation(ghostAcceptAnnotation))
        const isSkipped = update.transactions.some(suppressAutocomplete)
        const clearedGhost = update.transactions.some((tr) =>
          tr.effects.some((effect) => effect.is(setGhostText) && effect.value === null),
        )

        if (isGhostAccept || isSkipped || !this.canRequest()) {
          this.cancelPending()
          return
        }

        if (update.state.field(ghostTextField, false)) return
        // A native turn can take seconds. Keep it alive across plain typing,
        // but only display a result that matches every intervening character.
        if (update.docChanged && this.actor.getSnapshot().matches('requesting') && typedAtCursor(update)) {
          this.actor.send({ type: 'TYPE', version: this.docVersion, pos: update.state.selection.main.head })
        } else if (update.docChanged) this.schedule()
        else if (clearedGhost) this.cancelPending()
        else if (update.selectionSet && update.startState.selection.main.head !== update.state.selection.main.head) this.schedule(true)
      }

      resumeAfterComposition(): void {
        if (this.view.hasFocus && this.canRequest()) this.schedule()
      }

      requestNow(): boolean {
        if (!this.canRequest()) return false
        if (this.actor.getSnapshot().matches('requesting')) return true
        dismissGhostText(this.view)
        this.cancelPending()
        this.actor.send({ type: 'SCHEDULE' })
        this.fireRequest()
        return true
      }

      destroy(): void {
        this.destroyed = true
        this.cache.clear()
        this.cancelPending()
        this.actor.stop()
      }
    },
  )

  function clearSuggestion(_event: Event, view: EditorView) {
    view.plugin(requesterPlugin)?.cancelPending()
    if (view.state.field(ghostTextField, false)) {
      view.dispatch({ effects: setGhostText.of(null) })
    }
  }
  const handlers = EditorView.domEventHandlers({
    blur: clearSuggestion,
    compositionstart: clearSuggestion,
    compositionend(_event, view) {
      // Allow CodeMirror to flush the final composition transaction first.
      setTimeout(() => view.plugin(requesterPlugin)?.resumeAfterComposition(), 0)
    },
  })

  const manual = keymap.of([{ key: 'Alt-]', run: view => view.plugin(requesterPlugin)?.requestNow() ?? false }])
  return [ghostTextField, ghostTextTheme, ghostTextKeymap, manual, requesterPlugin, handlers]
}

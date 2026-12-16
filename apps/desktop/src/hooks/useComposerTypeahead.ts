import { useActorRef, useSelector } from '@xstate/react'
import { useLayoutEffect, type KeyboardEvent } from 'react'
import { assign, fromPromise, setup } from 'xstate'
import { nextGhostChunk } from '@/lib/ghost-text'
import type {
  ComposerAutocompleteContextTurn,
  ComposerAutocompleteRequest,
  NativeExternalEngineId,
  TranscriptMessage,
} from '@/types/api'

export function extractRecentComposerTurns(messages: readonly TranscriptMessage[]): ComposerAutocompleteContextTurn[] {
  const turns: ComposerAutocompleteContextTurn[] = []
  for (let i = messages.length - 1; i >= 0 && turns.length < 4; i--) {
    const { role, parts } = messages[i]
    if (role !== 'user' && role !== 'assistant') continue
    const text = parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n').trim()
    if (text) turns.push({ role, text: text.slice(0, 400) })
  }
  return turns.reverse()
}

export interface ComposerTypeaheadConfig {
  enabled: boolean
  engine: NativeExternalEngineId
  cwd?: string
  getRecentTurns?: () => readonly ComposerAutocompleteContextTurn[]
  recentTurns?: readonly ComposerAutocompleteContextTurn[]
}

interface Options extends Partial<ComposerTypeaheadConfig> {
  enabled: boolean
  draftKey?: string
  value: string
  selectionStart: number
  selectionEnd: number
  promptPrediction?: string
  suppressed: boolean
}

type Ghost = { draft: string; text: string }
type CacheEntry = { key: string; ghost: Ghost; expiresAt: number }
const cacheLimit = 8
const cacheLifetime = 30_000

interface Context extends Partial<ComposerTypeaheadConfig> {
  cache: readonly CacheEntry[]
  draftKey?: string
  activeRequestId: string | null
  expectedDraft: string | null
  liveGhost: Ghost | null
  dismissedDraft: string | null
  pausedDraft: string | null
}

type Event =
  | { type: 'sync'; options: Options }
  | { type: 'dismiss' | 'blur' | 'submit' | 'accept'; draft: string }

function eligible({ value, suppressed, selectionStart, selectionEnd }: Options) {
  return !suppressed && value.length > 0 && selectionStart === value.length && selectionEnd === value.length
}

function predictionSuffix({ value, promptPrediction }: Options) {
  return promptPrediction?.startsWith(value) ? promptPrediction.slice(value.length) : ''
}

function remainingGhost(ghost: Ghost | null, value: string) {
  if (!ghost || !value.startsWith(ghost.draft)) return null
  const typed = value.slice(ghost.draft.length)
  return ghost.text.startsWith(typed) ? ghost.text.slice(typed.length) || null : null
}

function cacheKey({ engine, cwd }: Context, draft: string) {
  return `${engine}\0${cwd}\0${draft}`
}

function promote(cache: readonly CacheEntry[], entry: CacheEntry) {
  if (cache[0] === entry) return cache
  return [entry, ...cache.filter(item => item.key !== entry.key)].slice(0, cacheLimit)
}

const cleared = { activeRequestId: null, expectedDraft: null, liveGhost: null }

function syncDraft(context: Context, options: Options): Context {
  const { value, draftKey, cwd, engine, recentTurns, getRecentTurns, enabled } = options
  const sameDraftKey = context.draftKey === draftKey
  const dismissedDraft = sameDraftKey && context.dismissedDraft === value ? value : null
  const pausedDraft = sameDraftKey && context.pausedDraft === value ? value : null
  const cache = sameDraftKey ? context.cache : []
  const next = { ...cleared, draftKey, cwd, engine, recentTurns, getRecentTurns, dismissedDraft, pausedDraft, cache }
  if (!eligible(options) || dismissedDraft || pausedDraft || predictionSuffix(options)) return next
  if (!enabled || !cwd || !engine) return next
  const trimmedStart = value.trimStart()
  if (trimmedStart.startsWith('/') || trimmedStart.startsWith('!')) return next
  if (cache.length) {
    const now = Date.now()
    const scope = cacheKey(next, '')
    const key = scope + value
    const hit = cache.find(entry => entry.expiresAt > now && entry.key === key)
      ?? cache.find(entry => entry.expiresAt > now && entry.key.startsWith(scope) && remainingGhost(entry.ghost, value))
    if (hit) return { ...next, liveGhost: hit.ghost, cache: promote(cache, hit) }
  }
  if (trimmedStart.trimEnd().length < 3 || /(?:^|\s)[@$][^\s]*$/.test(value)) return next
  return { ...next, expectedDraft: value }
}

const pendingSync = { guard: 'sameRequest', actions: 'updateTurns' } as const

export const composerTypeaheadMachine = setup({
  types: {} as { context: Context; events: Event },
  guards: {
    sameRequest: ({ context, event }) => {
      if (event.type !== 'sync' || event.options.value !== context.expectedDraft) return false
      const next = syncDraft(context, event.options)
      return next.expectedDraft !== null && next.expectedDraft === context.expectedDraft &&
        next.draftKey === context.draftKey && next.cwd === context.cwd && next.engine === context.engine
    },
  },
  actions: {
    updateTurns: assign(({ event }) => event.type === 'sync'
      ? { getRecentTurns: event.options.getRecentTurns, recentTurns: event.options.recentTurns }
      : {}),
  },
  actors: {
    complete: fromPromise(async ({ input, signal }: { input: ComposerAutocompleteRequest; signal: AbortSignal }) => {
      const api = window.apex?.composerAutocomplete
      const { requestId, draft } = input
      const cancel = () => { void Promise.resolve(api?.cancel(requestId)).catch(() => undefined) }
      signal.addEventListener('abort', cancel, { once: true })
      try {
        const result = await api?.complete({ ...input, draft: input.draft.slice(-1500) })
        return { requestId, draft, text: result?.text }
      } finally {
        signal.removeEventListener('abort', cancel)
      }
    }),
  },
}).createMachine({
  id: 'composerTypeahead',
  initial: 'idle',
  context: () => ({ ...cleared, dismissedDraft: null, pausedDraft: null, cache: [] }),
  on: {
    sync: { target: '.idle', actions: assign(({ context, event }) => syncDraft(context, event.options)) },
    blur: { target: '.idle', actions: assign(({ event }) => ({ ...cleared, pausedDraft: event.draft })) },
    submit: { target: '.idle', actions: assign(({ event }) => ({ ...cleared, cache: [], dismissedDraft: null, pausedDraft: event.draft })) },
    dismiss: { target: '.idle', actions: assign(({ event }) => ({ ...cleared, dismissedDraft: event.draft })) },
    accept: { target: '.idle', actions: assign(({ event }) => ({ ...cleared, pausedDraft: event.draft, dismissedDraft: null })) },
  },
  states: {
    idle: {
      always: { guard: ({ context }) => context.expectedDraft !== null, target: 'debouncing' },
    },
    debouncing: {
      on: { sync: pendingSync },
      after: { 350: { target: 'requesting', actions: assign({ activeRequestId: () => crypto.randomUUID() }) } },
    },
    requesting: {
      on: { sync: pendingSync },
      invoke: {
        src: 'complete',
        input: ({ context }) => ({
          requestId: context.activeRequestId!,
          draft: context.expectedDraft!,
          cwd: context.cwd!,
          engine: context.engine!,
          recentTurns: (context.getRecentTurns?.() ?? context.recentTurns ?? []).slice(),
        }),
        onDone: {
          target: 'idle',
          actions: assign(({ context, event }) => {
            const { requestId, draft, text } = event.output
            if (requestId !== context.activeRequestId || draft !== context.expectedDraft || !text) return cleared
            const liveGhost = { draft, text }
            const entry = { ghost: liveGhost, key: cacheKey(context, draft), expiresAt: Date.now() + cacheLifetime }
            return { ...cleared, liveGhost, cache: promote(context.cache, entry) }
          }),
        },
        onError: { target: 'idle', actions: assign(cleared) },
      },
    },
  },
})

export function useComposerTypeahead(options: Options) {
  const actor = useActorRef(composerTypeaheadMachine)
  const { draftKey, value, selectionStart, selectionEnd, suppressed, promptPrediction, enabled, cwd, engine } = options
  const { getRecentTurns, recentTurns } = options
  useLayoutEffect(() => {
    const incoming = { draftKey, value, selectionStart, selectionEnd, suppressed, promptPrediction, enabled, cwd, engine, getRecentTurns, recentTurns }
    if (!eligible(incoming) || (!enabled && !promptPrediction)) {
      const snapshot = actor.getSnapshot()
      const { context } = snapshot
      if (snapshot.matches('idle') && context.liveGhost === null && context.dismissedDraft === null &&
          context.pausedDraft === null && context.draftKey === draftKey) return
    }
    actor.send({ type: 'sync', options: incoming })
  }, [actor, draftKey, value, selectionStart, selectionEnd, suppressed, promptPrediction, enabled, cwd, engine, getRecentTurns, recentTurns])

  const ghostText = useSelector(actor, ({ context }) => {
    if (!eligible(options)) return null
    if (context.draftKey === draftKey && (context.dismissedDraft === value || context.pausedDraft === value)) return null
    const prediction = predictionSuffix(options)
    if (prediction) return prediction
    if (!enabled || context.draftKey !== draftKey || context.engine !== engine || context.cwd !== cwd) return null
    return remainingGhost(context.liveGhost, value)
  })
  return {
    ghostText,
    acceptFull() {
      if (ghostText) actor.send({ type: 'accept', draft: value + ghostText })
      return ghostText
    },
    acceptChunk() {
      if (!ghostText) return null
      const chunk = nextGhostChunk(ghostText)
      if (chunk === ghostText) actor.send({ type: 'accept', draft: value + chunk })
      return chunk
    },
    dismiss: () => actor.send({ type: 'dismiss', draft: value }),
    handleBlur: () => actor.send({ type: 'blur', draft: value }),
    handleSubmit: (draft: string) => actor.send({ type: 'submit', draft }),
  }
}

export function handleTypeaheadKey(
  event: KeyboardEvent<HTMLTextAreaElement>,
  typeahead: ReturnType<typeof useComposerTypeahead>,
  setDraft: (text: string) => void,
  promptPrediction?: string,
  onDismissPrediction?: () => void,
) {
  if (!typeahead.ghostText || event.nativeEvent.isComposing || event.defaultPrevented || event.altKey || event.shiftKey) return false
  const modified = event.ctrlKey || event.metaKey
  if (event.key !== 'ArrowRight' && (modified || (event.key !== 'Tab' && event.key !== 'Escape'))) return false
  event.preventDefault()
  if (event.key === 'Escape') {
    typeahead.dismiss()
    if (event.currentTarget.value + typeahead.ghostText === promptPrediction) onDismissPrediction?.()
  } else {
    const accepted = modified ? typeahead.acceptChunk() : typeahead.acceptFull()
    if (accepted) {
      const draft = event.currentTarget.value + accepted
      setDraft(draft)
      if (draft === promptPrediction) onDismissPrediction?.()
    }
  }
  return true
}

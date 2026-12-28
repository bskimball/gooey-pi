import * as S from 'effect/Schema'

const Draft = S.Struct({
  text: S.String,
  model: S.optional(S.String),
  effort: S.optional(S.String),
  fast: S.optional(S.Boolean),
})
export type ComposerDraftSnapshot = typeof Draft.Type

const decode = S.decodeUnknownSync(S.fromJsonString(S.Struct({ ...Draft.fields, savedAt: S.optional(S.Number) })))
const legacy = 'prime-work.composer-draft'
const prefix = 'prime-work.composer-draft.v2:'
const maxBytes = 64 * 1024
const listeners = new Set<(discarded?: string) => void>()

export function composerDraftStorageKey(scope: string): string {
  return prefix + scope
}

function notify(discarded?: string) {
  for (const listener of listeners) listener(discarded)
}

function onStorage(event: StorageEvent) {
  if (event.key === null || event.key.startsWith(prefix)) notify()
}

export function subscribeComposerDrafts(listener: (discarded?: string) => void) {
  listeners.add(listener)
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    if (!listeners.size) window.removeEventListener('storage', onStorage)
  }
}

function storage(name: 'localStorage' | 'sessionStorage') {
  try { return window[name] } catch { return undefined }
}

function get(store: Storage | undefined, key: string) {
  try { return store?.getItem(key) } catch { return null }
}

function remove(store: Storage | undefined, key: string) {
  try { store?.removeItem(key) } catch { /* unavailable */ }
}

function put(store: Storage | undefined, key: string, raw: string) {
  try {
    if (!store) return false
    store.setItem(key, raw)
    return true
  } catch { return false }
}

function entries() {
  const keys = new Set<string>()
  for (const store of [storage('localStorage'), storage('sessionStorage')]) {
    if (!store) continue
    try {
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i)
        if (key?.startsWith(prefix)) keys.add(key)
      }
    } catch { /* unavailable */ }
  }
  return keys
}

function scoped(key: string) {
  const local = storage('localStorage')
  const session = storage('sessionStorage')
  for (const store of [local, session]) {
    const raw = get(store, key)
    if (!raw) continue
    try {
      const draft = decode(raw)
      if (draft.text.trim() && new TextEncoder().encode(raw).length <= maxBytes) {
        if (store === session && put(local, key, raw)) remove(session, key)
        return draft
      }
    } catch { /* ignore corrupt snapshots */ }
    remove(store, key)
  }
  return null
}

function boundedKeys() {
  const drafts = new Map<string, number>()
  for (const key of entries()) {
    const draft = scoped(key)
    if (draft) drafts.set(key, draft.savedAt ?? 0)
  }
  for (const [key] of [...drafts].sort((a, b) => a[1] - b[1]).slice(0, -50)) {
    remove(storage('localStorage'), key)
    remove(storage('sessionStorage'), key)
    drafts.delete(key)
  }
  return drafts.keys()
}

export function listComposerDraftScopes(): Set<string> {
  return new Set(Array.from(boundedKeys(), key => key.slice(prefix.length)))
}

export function hasComposerDraft(scope: string): boolean {
  return !!scoped(composerDraftStorageKey(scope))
}

export function readComposerDraft(scope: string, isolated = false): ComposerDraftSnapshot | null {
  const draft = scoped(composerDraftStorageKey(scope))
  if (draft) {
    const { savedAt: _, ...snapshot } = draft
    return snapshot
  }
  const text = !isolated && get(storage('sessionStorage'), legacy)
  return text ? { text } : null
}

// Editing a queued message can put opaque attachment tokens back in the textarea.
function persistableText(text: string) {
  if (/^\s*\/secret(?:\s|$)/i.test(text)) return ''
  return text.replace(/\n[^\n:]{1,80}: \[\[apex-secret:[^\]]+\]\]/g, '').replace(/\[\[apex-secret:[^\]]+\]\]/g, '')
}

export function saveComposerDraftFromDom(): void {
  const textarea = document.querySelector<HTMLTextAreaElement>('.composer textarea:not([data-isolated-draft])')
  if (!textarea?.value) return
  const scope = textarea.dataset.composerDraftKey
  if (scope) saveComposerDraft(scope, { text: textarea.value }, true)
  else put(storage('sessionStorage'), legacy, persistableText(textarea.value))
}

export function saveComposerDraft(scope: string, snapshot: ComposerDraftSnapshot, isolated = false): void {
  const key = composerDraftStorageKey(scope)
  const previous = scoped(key)
  const text = persistableText(snapshot.text)
  const raw = JSON.stringify({
    text,
    model: snapshot.model || previous?.model,
    effort: snapshot.effort ?? previous?.effort,
    fast: snapshot.fast ?? previous?.fast,
    savedAt: Date.now(),
  })
  if (!text.trim() || new TextEncoder().encode(raw).length > maxBytes) {
    clearComposerDraft(scope, isolated)
    return
  }
  const session = storage('sessionStorage')
  const local = storage('localStorage')
  if (put(local, key, raw)) remove(session, key)
  else if (put(session, key, raw)) remove(local, key)
  if (!isolated) put(session, legacy, text)
  if (!previous) {
    boundedKeys()
    notify()
  }
}

export function restoreComposerDraft(scope: string, snapshot: ComposerDraftSnapshot, isolated = false): void {
  if (!hasComposerDraft(scope)) saveComposerDraft(scope, snapshot, isolated)
}

export function clearComposerDraft(scope: string, isolated = false): void {
  const key = composerDraftStorageKey(scope)
  const existed = hasComposerDraft(scope)
  remove(storage('localStorage'), key)
  remove(storage('sessionStorage'), key)
  if (!isolated) remove(storage('sessionStorage'), legacy)
  if (existed) notify()
}

export function discardComposerDraft(scope: string): void {
  const text = readComposerDraft(scope, true)?.text
  clearComposerDraft(scope, text !== get(storage('sessionStorage'), legacy))
  notify(scope)
}

export function takeComposerDraft(): string {
  const session = storage('sessionStorage')
  const draft = get(session, legacy) ?? ''
  remove(session, legacy)
  return draft
}

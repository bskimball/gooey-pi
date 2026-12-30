import { useSyncExternalStore } from 'react'
import * as Schema from 'effect/Schema'

const storageKey = 'apex.ink-bloom'
const decodePreferences = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))
const backdropSchema = Schema.Literals(['particle-rays', 'soft-aurora', 'none'])
export type ChatBackdropStyle = typeof backdropSchema.Type
export const isChatBackdropStyle = Schema.is(backdropSchema)
const defaults = { enabled: true, intensity: 80, sidebar: true, workspace: true, inspector: true, backdropStyle: 'particle-rays' as ChatBackdropStyle }
type InkBloom = typeof defaults
const areas = ['sidebar', 'workspace', 'inspector'] as const
const listeners = new Set<() => void>()
let current = defaults

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useInkBloom() {
  return useSyncExternalStore(subscribe, () => current, () => defaults)
}

// The detached inspector mirrors root classes and inline variables from the main window.
function apply(next: InkBloom) {
  current = next
  const root = document.documentElement
  root.classList.toggle('ink-bloom-off', !next.enabled)
  for (const area of areas) root.classList.toggle(`ink-bloom-no-${area}`, !next[area])
  root.style.setProperty('--ink-bloom-intensity', String(next.intensity / 100))
  for (const listener of listeners) listener()
}

export function restoreInkBloom() {
  const next = { ...defaults }
  try {
    const saved = localStorage.getItem(storageKey)
    if (saved === 'off') next.enabled = false
    else if (saved) {
      const data = decodePreferences(saved)
      if (data.backdropStyle === 'ink-only') next.backdropStyle = 'none'
      else if (isChatBackdropStyle(data.backdropStyle)) next.backdropStyle = data.backdropStyle
      for (const key of ['enabled', ...areas] as const) {
        const value = data[key]
        if (typeof value === 'boolean') next[key] = value
      }
      if (typeof data.intensity === 'number' && Number.isFinite(data.intensity)) {
        next.intensity = Math.max(0, Math.min(100, data.intensity))
      }
    }
  } catch {
    // Use defaults for unavailable or corrupt local preferences.
  }
  apply(next)
}

export function updateInkBloom(patch: Partial<InkBloom>) {
  apply({ ...current, ...patch })
  try {
    localStorage.setItem(storageKey, JSON.stringify(current))
  } catch {
    // The preference still applies for this window.
  }
}

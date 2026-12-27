import * as Schema from 'effect/Schema'
import type { PromptShortcut } from './types/api'

export const MAX_SHORTCUTS = 200
export const MAX_SHORTCUT_PROMPT = 16_384
export const SHORTCUT_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/

// Project roots come from the catalog. Preserve POSIX case and the separator on drive roots.
export function shortcutProjectPath(raw: string): string {
  const windows = /^(?:[A-Za-z]:[\\/]|\\\\|\/\/)/.test(raw)
  const path = windows ? raw.replaceAll('\\', '/').toLowerCase() : raw
  return path.replace(/\/+$/, '') + (/^(?:[a-z]:)?\/+$/.test(path) ? '/' : '')
}

const boundedText = (max: number) => Schema.NonEmptyString.check(
  Schema.isMaxLength(max), Schema.makeFilter(text => Boolean(text.trim()) && !text.includes('\0')),
)
const timestamp = boundedText(64).check(Schema.makeFilter(value => Number.isFinite(Date.parse(value))))
const decodeShortcut = Schema.decodeUnknownOption(Schema.Struct({
  id: boundedText(128),
  name: Schema.String.check(Schema.isPattern(SHORTCUT_NAME)),
  prompt: boundedText(MAX_SHORTCUT_PROMPT),
  scope: Schema.Literals(['project', 'global']),
  projectPath: Schema.optional(boundedText(4096)),
  createdAt: timestamp,
  updatedAt: timestamp,
}).check(Schema.makeFilter(entry => entry.scope === 'project' ? !!entry.projectPath : entry.projectPath === undefined)))

/** Recover valid entries independently on startup. IPC patches must succeed as a whole. */
export function readPromptShortcuts(value: unknown): PromptShortcut[] {
  if (!Array.isArray(value)) return []
  const ids = new Set<string>()
  const names = new Set<string>()
  const result: PromptShortcut[] = []
  for (const raw of value.slice(0, MAX_SHORTCUTS)) {
    const decoded = decodeShortcut(raw)
    if (decoded._tag === 'None') continue
    const entry = decoded.value
    const path = entry.projectPath && shortcutProjectPath(entry.projectPath)
    const key = (path ?? '') + '\0' + entry.name
    if (ids.has(entry.id) || names.has(key)) continue
    ids.add(entry.id)
    names.add(key)
    result.push(path ? { ...entry, projectPath: path } : entry)
  }
  return result
}

export function requirePromptShortcuts(value: unknown): PromptShortcut[] {
  if (!Array.isArray(value) || value.length > MAX_SHORTCUTS) throw new TypeError('Invalid promptShortcuts list')
  const decoded = readPromptShortcuts(value)
  if (decoded.length !== value.length) throw new TypeError('Invalid or duplicate promptShortcuts entry')
  return decoded
}

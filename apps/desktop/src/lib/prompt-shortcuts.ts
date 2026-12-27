import { MAX_SHORTCUT_PROMPT, MAX_SHORTCUTS, SHORTCUT_NAME, shortcutProjectPath } from 'apex-core/prompt-shortcuts'
import type { PromptShortcut } from '@/types/api'
import { isReservedShortcutName } from './composer-commands'

export function normalizeShortcutName(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9_-]/g, '').replace(/^[-_]+/, '')
}

export function suggestShortcutName(prompt: string): string {
  const words = prompt.match(/[a-z0-9][a-z0-9_-]*/gi) ?? []
  return words.slice(0, 2).join('-').toLowerCase().slice(0, 40).replace(/[-_]+$/, '')
}

export function matchesShortcutScope(entry: PromptShortcut, scope: PromptShortcut['scope'], projectPath?: string): boolean {
  return entry.scope === scope && (scope === 'global' || Boolean(projectPath && entry.projectPath &&
    shortcutProjectPath(entry.projectPath) === shortcutProjectPath(projectPath)))
}

export function resolveShortcutsForProject(shortcuts: readonly PromptShortcut[], projectPath?: string): PromptShortcut[] {
  const byName = new Map<string, PromptShortcut>()
  for (const entry of shortcuts) {
    if (isReservedShortcutName(entry.name)) continue
    if (entry.scope === 'global' ? !byName.has(entry.name) : matchesShortcutScope(entry, 'project', projectPath)) {
      byName.set(entry.name, entry)
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name))
}

export type ShortcutDraft = Pick<PromptShortcut, 'name' | 'prompt' | 'scope' | 'projectPath'>

export function checkShortcut(shortcuts: readonly PromptShortcut[], draft: ShortcutDraft) {
  const { prompt, scope, projectPath } = draft
  const name = normalizeShortcutName(draft.name)
  const existing = shortcuts.find(entry => entry.name === name && matchesShortcutScope(entry, scope, projectPath))
  let error: string | undefined
  if (!SHORTCUT_NAME.test(name)) error = 'Use 1–40 letters, numbers, hyphens or underscores. Start with a letter or number.'
  else if (isReservedShortcutName(name)) error = `/${name} is a built-in command. Choose another name.`
  else if (scope === 'project' && !projectPath) error = 'Select a project first.'
  else if (!prompt.trim() || prompt.includes('\0')) error = 'Enter a prompt without null characters.'
  else if (prompt.length > MAX_SHORTCUT_PROMPT) error = 'Shorten the prompt to 16,384 characters or fewer.'
  else if (!existing && shortcuts.length >= MAX_SHORTCUTS) error = 'You have 200 shortcuts. Delete one to add another.'
  return { name, existing, error }
}

export function upsertPromptShortcut(shortcuts: readonly PromptShortcut[], input: PromptShortcut): PromptShortcut[] {
  const { name, existing, error } = checkShortcut(shortcuts, input)
  if (error) throw new TypeError(error)
  if (existing) {
    return shortcuts.map(entry => entry === existing ? { ...entry, prompt: input.prompt, updatedAt: input.updatedAt } : entry)
  }
  const { projectPath, ...entry } = input
  return [...shortcuts, { ...entry, name, ...(entry.scope === 'project' && projectPath ? { projectPath: shortcutProjectPath(projectPath) } : {}) }]
}

export function deletePromptShortcut(shortcuts: readonly PromptShortcut[], id: string): PromptShortcut[] {
  return shortcuts.filter(entry => entry.id !== id)
}

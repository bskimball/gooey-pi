import { describe, expect, it } from 'vitest'
import {
  checkShortcut, deletePromptShortcut, normalizeShortcutName, resolveShortcutsForProject, suggestShortcutName, upsertPromptShortcut,
} from '../../apps/desktop/src/lib/prompt-shortcuts'
import { BUILTIN_COMPOSER_COMMANDS } from '../../apps/desktop/src/lib/composer-commands'
import type { PromptShortcut } from '../../apps/desktop/src/types/api'

const global: PromptShortcut = {
  id: 'global', name: 'ship', scope: 'global', prompt: 'Publish everywhere',
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
}
const local: PromptShortcut = { ...global, id: 'local', scope: 'project', projectPath: 'C:\\Dev\\pi-desktop\\', prompt: 'Ship Apex' }

describe('prompt shortcuts', () => {
  it('normalizes pasted names and suggests short slugs', () => {
    expect(normalizeShortcutName('  /__Ship   NOW!_2  ')).toBe('ship-now_2')
    expect(normalizeShortcutName('/!!!')).toBe('')
    expect(suggestShortcutName('  Bump the version, commit and push')).toBe('bump-the')
    expect(suggestShortcutName('???')).toBe('')
    expect(suggestShortcutName('X'.repeat(100))).toHaveLength(40)
    expect(checkShortcut([], { ...global, name: 'x'.repeat(41) }).error).toBeTruthy()
    expect(checkShortcut([], { ...local, projectPath: undefined }).error).toBeTruthy()
    expect(checkShortcut([], { ...global, prompt: ' \n ' }).error).toBeTruthy()
    expect(checkShortcut([], { ...global, prompt: 'x'.repeat(16385) }).error).toBeTruthy()
  })

  it('prefers the matching project regardless of order and retains distinct sorted names', () => {
    const cleanup = { ...global, id: 'a', name: 'cleanup' }
    for (const list of [[local, global, cleanup], [global, cleanup, local]]) {
      expect(resolveShortcutsForProject(list, 'c:/dev/PI-DESKTOP')).toEqual([cleanup, local])
      expect(resolveShortcutsForProject(list, 'C:/Dev/Work')).toEqual([cleanup, global])
      expect(resolveShortcutsForProject(list, undefined)).toEqual([cleanup, global])
    }
    expect(resolveShortcutsForProject([{ ...local, projectPath: '/Work' }], '/work')).toEqual([])
  })

  it('upserts within one scope, retaining identity and creation time, and deletes only the selected id', () => {
    const first = upsertPromptShortcut([global], local)
    expect(first[1].projectPath).toBe('c:/dev/pi-desktop')
    const now = '2026-01-02T00:00:00Z'
    const updated = upsertPromptShortcut(first, { ...local, id: 'new', name: '/SHIP', prompt: 'edited', createdAt: now, updatedAt: now })
    expect(updated).toEqual([global, { ...first[1], prompt: 'edited', updatedAt: now }])
    expect(deletePromptShortcut(updated, local.id)).toEqual([global])
    expect(first[1].prompt).toBe(local.prompt)
    expect(upsertPromptShortcut([], { ...global, projectPath: '/Work' })).toEqual([global])
    const full = Array.from({ length: 200 }, (_, i) => ({ ...global, name: 'name' + i, id: String(i) }))
    expect(() => upsertPromptShortcut(full, global)).toThrow(/200/)
    expect(upsertPromptShortcut(full, full[0])).toHaveLength(200)
  })

  it.each([...BUILTIN_COMPOSER_COMMANDS.map(item => item.name), 'btw', 'finish', 'mode', 'orchestrate', 'goal', 'plan', 'clear', 'mcp-auth'])('protects /%s even on imported shortcuts', name => {
    expect(() => upsertPromptShortcut([], { ...global, name: '/' + name.toUpperCase() })).toThrow(/built-in/)
    expect(resolveShortcutsForProject([{ ...global, name }], '/Work')).toEqual([])
  })
})

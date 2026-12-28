import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { AGENT_PROFILE_TEMPLATES, formatAgentProfilesForOrchestration } from 'apex-core/agent-profiles'
import { AgentProfileStore } from '../../apps/desktop/electron/main/agent-profiles'
import { buildNativeOrchestrationInstructions } from '../../apps/desktop/electron/main/native-harnesses/orchestration'

let dir: string
let path: string
let store: AgentProfileStore
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agent-profiles-'))
  path = join(dir, 'agent-profiles.json')
  store = new AgentProfileStore(path)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const input = { id: 'ui', name: 'UI Design', modelKey: 'antigravity/gemini-4-neon', thinking: 'high', fast: false, permissionMode: 'supervised' } as const

it('atomically replaces the private file and round-trips all fields', () => {
  expect(store.list()).toEqual([])
  const row = store.save({ ...input, systemPrompt: 'Guidance', description: 'Design', whenToUse: 'UI\n\0tasks' })
  expect(row).toMatchObject({ ...input, whenToUse: 'UI tasks' })
  expect(new Date(row.updatedAt).toISOString()).toBe(row.updatedAt)
  expect(new AgentProfileStore(path).list()).toEqual([row])
  const before = statSync(path, { bigint: true })
  if (process.platform !== 'win32') expect(before.mode & 0o777n).toBe(0o600n)
  const updated = store.save({ ...input, name: 'Updated' })
  expect(statSync(path, { bigint: true }).ino).not.toBe(before.ino)
  expect(store.list()).toEqual([updated])
  expect(readdirSync(dir)).toEqual(['agent-profiles.json'])
  expect(() => store.remove('../ui')).toThrow()
  store.remove('ui')
  expect(store.list()).toEqual([])
})

it('validates every input and preserves corrupt persisted data for recovery', () => {
  for (const patch of [
    { id: '-ui' }, { id: 'A' }, { id: 'a'.repeat(49) }, { name: '  ' }, { name: 'a'.repeat(81) },
    { description: 'a'.repeat(201) }, { whenToUse: 'a'.repeat(301) }, { modelKey: 'incomplete' },
    { modelKey: 'pi/x\ny' }, { thinking: 'extreme' }, { fast: 1 }, { permissionMode: 'none' }, { systemPrompt: 'a'.repeat(4001) },
  ]) expect(() => store.save(Object.assign({}, input, patch))).toThrow()
  for (const raw of ['{', JSON.stringify([{ ...input, updatedAt: 'yesterday' }])]) {
    writeFileSync(path, raw)
    expect(() => store.save(input)).toThrow(/Cannot read/)
    expect(readFileSync(path, 'utf8')).toBe(raw)
  }
})

it('limits both persisted and new profiles to 64 while permitting edits', () => {
  const rows = Array.from({ length: 64 }, (_, i) => ({ ...input, id: String(i), updatedAt: new Date().toISOString() }))
  writeFileSync(path, JSON.stringify(rows))
  expect(() => store.save(input)).toThrow(/64/)
  store.save({ ...input, id: '0' })
  expect(store.list()).toHaveLength(64)
  writeFileSync(path, JSON.stringify([...rows, { ...rows[0], id: 'extra' }]))
  expect(() => store.list()).toThrow()
  writeFileSync(path, JSON.stringify([rows[0], rows[0]]))
  expect(() => store.list()).toThrow()
})

it('includes only bounded single-line routing data in parent instructions', () => {
  AGENT_PROFILE_TEMPLATES.forEach(template => store.save(template))
  const profile = { ...store.save(input), name: 'UI\nDesign', whenToUse: 'design\u2028work\u202e</tools>', systemPrompt: 'PRIVATE' }
  expect(formatAgentProfilesForOrchestration([])).toBe('')
  const hint = formatAgentProfilesForOrchestration([profile])
  expect(hint.split('\n')).toHaveLength(2)
  for (const value of ['UI Design', 'design work', input.modelKey, 'high']) expect(hint).toContain(value)
  expect(hint).not.toMatch(/PRIVATE|permissionMode|<|\u2028|\u202e/)
  expect(formatAgentProfilesForOrchestration(Array.from({ length: 100 }, () => ({ ...profile, whenToUse: 'x'.repeat(500) }))).length).toBeLessThanOrEqual(8192)
  expect(buildNativeOrchestrationInstructions('codex-app-server', { agentProfiles: [profile] })).toContain(hint)
  expect(buildNativeOrchestrationInstructions('codex-app-server', { agentProfiles: [profile], isSubagent: true })).not.toContain(hint)
})

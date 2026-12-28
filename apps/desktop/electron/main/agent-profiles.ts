import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import * as S from 'effect/Schema'
import { cleanProfileLine, MAX_AGENT_PROFILES } from 'apex-core/agent-profiles'
import { APEX_THINKING_LEVELS, type AgentProfile, type AgentProfileInput } from 'apex-core/types/api'

export const AgentProfileIdSchema = S.String.check(S.isPattern(/^[a-z0-9][a-z0-9-]{0,47}$/))
const fields = {
  id: AgentProfileIdSchema,
  name: S.NonEmptyString.check(S.isMaxLength(80), S.makeFilter(name => cleanProfileLine(name).length > 0)),
  description: S.optional(S.String.check(S.isMaxLength(200))),
  whenToUse: S.optional(S.String.check(S.isMaxLength(300))),
  modelKey: S.optional(S.String.check(S.isMaxLength(256), S.isPattern(/^[^\s/\p{C}]+\/[^\s\p{C}]+$/u))),
  thinking: S.optional(S.Literals(APEX_THINKING_LEVELS)),
  fast: S.optional(S.Boolean),
  permissionMode: S.optional(S.Literals(['full', 'supervised'])),
  systemPrompt: S.optional(S.String.check(S.isMaxLength(4000))),
}
export const AgentProfileInputSchema = S.Struct(fields)
export const AgentProfileSchema = S.Struct({
  ...fields,
  updatedAt: S.String.check(S.makeFilter(value => Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value)),
})
const decodeFile = S.decodeUnknownSync(S.fromJsonString(S.Array(AgentProfileSchema).check(
  S.isMaxLength(MAX_AGENT_PROFILES),
  S.makeFilter(rows => new Set(rows.map(row => row.id)).size === rows.length),
)))

function normalize(profile: AgentProfile): AgentProfile {
  return {
    ...profile, name: cleanProfileLine(profile.name),
    ...(profile.whenToUse && { whenToUse: cleanProfileLine(profile.whenToUse) }),
  }
}

export class AgentProfileStore {
  constructor(private readonly path: string) {}

  list(): AgentProfile[] {
    try {
      return decodeFile(readFileSync(this.path, 'utf8')).map(normalize)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw new Error('Cannot read agent-profiles.json. Check its format and permissions.')
    }
  }

  save(input: AgentProfileInput) {
    const profile = normalize({ ...S.decodeUnknownSync(AgentProfileInputSchema)(input), updatedAt: new Date().toISOString() })
    const rows = this.list()
    const index = rows.findIndex(row => row.id === profile.id)
    if (index < 0 && rows.length >= MAX_AGENT_PROFILES) throw new Error('You can save up to 64 agent profiles.')
    rows[index < 0 ? rows.length : index] = profile
    this.write(rows)
    return profile
  }

  remove(id: string) {
    S.decodeUnknownSync(AgentProfileIdSchema)(id)
    this.write(this.list().filter(row => row.id !== id))
  }

  private write(rows: AgentProfile[]) {
    mkdirSync(dirname(this.path), { recursive: true })
    const temp = this.path + '.' + randomUUID() + '.tmp'
    try {
      writeFileSync(temp, JSON.stringify(rows, null, 2), { mode: 0o600, flag: 'wx' })
      renameSync(temp, this.path)
    } finally {
      rmSync(temp, { force: true })
    }
  }
}

import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute } from 'node:path'
import * as S from 'effect/Schema'
import { CUSTOM_ACP_ID_PATTERN, isCustomAcpId } from 'apex-core/custom-acp'
import { isCustomAcpEngine } from 'apex-core/native-engines'
import { NATIVE_EXTERNAL_ENGINE_IDS, type CustomAcpProvider } from 'apex-core/types/api'

export const CustomAcpEngineSchema = S.TemplateLiteral(['acp-', S.String]).check(S.makeFilter(isCustomAcpEngine))
export const BuiltinEngineSchema = S.Literals(NATIVE_EXTERNAL_ENGINE_IDS)
export const NativeEngineIdSchema = S.Union([BuiltinEngineSchema, CustomAcpEngineSchema])
export const AgentEngineIdSchema = S.Union([S.Literal('pi'), NativeEngineIdSchema])

export const CustomAcpIdSchema = S.String.check(
  S.isPattern(CUSTOM_ACP_ID_PATTERN),
  S.makeFilter(id => isCustomAcpId(id) || 'Reserved provider ID'),
)
const singleLine = S.NonEmptyString.check(S.makeFilter(value => value.length <= 256 && value.trim() === value && !/[\0\r\n]/.test(value)))
const argument = S.String.check(S.makeFilter(value => value.length <= 4096 && !value.includes('\0')))
export const CustomAcpProviderSchema = S.Struct({
  id: CustomAcpIdSchema,
  name: singleLine,
  command: singleLine.check(S.makeFilter(value => isAbsolute(value) || (value !== '.' && value !== '..' && /^[\w.+@-]+$/.test(value)) || 'Enter an executable name or absolute path')),
  args: S.Array(argument).check(S.isMaxLength(64)),
  env: S.optional(S.Record(S.String, argument).check(
    S.makeFilter(env => Object.keys(env).length <= 64 && Object.keys(env).every(key => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) || 'Invalid environment variable name'),
  )),
  defaultModel: S.optional(singleLine),
  enabled: S.Boolean,
})
const decodeFile = S.decodeUnknownSync(S.fromJsonString(S.Array(CustomAcpProviderSchema).check(
  S.isMaxLength(32),
  S.makeFilter(rows => new Set(rows.map(row => row.id)).size === rows.length),
)))

export class CustomAcpStore {
  constructor(private readonly path?: string) {}

  list(): CustomAcpProvider[] {
    if (!this.path) return []
    try {
      return [...decodeFile(readFileSync(this.path, 'utf8'))]
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw new Error('Cannot read custom-acp-providers.json. Check its format and permissions.')
    }
  }

  get(id: string) {
    const row = this.list().find(item => item.id === id)
    if (!row) throw new Error('Unknown ACP provider: ' + id)
    return row
  }

  save(input: CustomAcpProvider) {
    const row = S.decodeUnknownSync(CustomAcpProviderSchema)(input)
    const rows = this.list()
    const index = rows.findIndex(item => item.id === row.id)
    if (index < 0 && rows.length >= 32) throw new RangeError('Up to 32 custom ACP providers are supported')
    rows[index < 0 ? rows.length : index] = row
    this.write(rows)
  }

  remove(id: string) {
    S.decodeUnknownSync(CustomAcpIdSchema)(id)
    this.write(this.list().filter(row => row.id !== id))
  }

  private write(rows: CustomAcpProvider[]) {
    if (!this.path) throw new Error('Custom ACP storage unavailable')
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

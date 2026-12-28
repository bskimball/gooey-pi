import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import type { McpHubScope, McpHubServerSummary, McpHubServerTarget } from 'apex-core/types/api'
import * as S from 'effect/Schema'
import type { McpHubTool } from './client-pool'
import { integrationConfig } from './integrations'

export const serverId = S.String.check(
  S.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
  S.makeFilter((id) => !['__proto__', 'prototype', 'constructor'].includes(id)),
)
export const serverScope = S.Literals(['global', 'project'])
const strings = (limit: number) => S.Record(S.String, S.String).check(S.makeFilter((value) => Object.keys(value).length <= limit))
const command = S.String.check(
  S.isMaxLength(1024),
  S.makeFilter((value) => Boolean(value.trim()) && !value.includes('\0')),
)
const projectPathSchema = S.String.check(
  S.isMaxLength(1024),
  S.makeFilter((value) => Boolean(value.trim()) && !value.includes('\0')),
)
const url = S.String.check(
  S.isMaxLength(2048),
  S.makeFilter((value) => {
    if (!URL.canParse(value)) return false
    const parsed = new URL(value)
    return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password
  }),
)

function destination(value: string) {
  const { origin, pathname } = new URL(value)
  return origin + pathname
}
export const serverFields = {
  scope: S.optional(serverScope),
  projectPath: S.optional(projectPathSchema),
  enabled: S.optional(S.Boolean),
  description: S.optional(S.String),
  command: S.optional(command),
  args: S.optional(S.Array(S.String).check(S.isMaxLength(64))),
  env: S.optional(strings(64)),
  cwd: S.optional(S.String),
  url: S.optional(url),
  headers: S.optional(strings(32)),
}
const common = {
  id: serverId,
  scope: serverFields.scope,
  projectPath: serverFields.projectPath,
  enabled: serverFields.enabled,
  description: serverFields.description,
}
const stdio = { ...common, transport: S.Literal('stdio'), command, args: serverFields.args, env: serverFields.env, cwd: serverFields.cwd }
const http = { ...common, transport: S.Literal('http'), url, headers: serverFields.headers }
const stored = { enabled: S.Boolean, updatedAt: S.NonEmptyString }
const persistedRecordSchema = S.Union([S.Struct({ ...stdio, ...stored, managedComputerUse: S.optional(S.Literal(true)) }), S.Struct({ ...http, ...stored, integration: S.optional(integrationConfig) })])
type PersistedMcpHubServerRecord = typeof persistedRecordSchema.Type
export type McpHubServerRecord =
  | (Omit<Extract<PersistedMcpHubServerRecord, { transport: 'stdio' }>, 'scope' | 'projectPath'> & { scope: McpHubScope; projectPath?: string })
  | (Omit<Extract<PersistedMcpHubServerRecord, { transport: 'http' }>, 'scope' | 'projectPath'> & { scope: McpHubScope; projectPath?: string })
const strict = { onExcessProperty: 'error' } as const
const input = S.decodeUnknownOption(S.Union([S.Struct(stdio), S.Struct(http)]), strict)
const readRecords = S.decodeUnknownOption(S.fromJsonString(S.Array(persistedRecordSchema)), strict)

export function normalizeMcpProjectPath(rawPath: string): string {
  const trimmed = rawPath.trim()
  if (!trimmed || trimmed.includes('\0')) throw new TypeError('Invalid project path for MCP server')
  const absolute = resolve(trimmed)
  try {
    return realpathSync.native(absolute)
  } catch {
    return absolute
  }
}

export function mcpProjectPathKey(rawPath: string): string {
  const resolved = normalizeMcpProjectPath(rawPath)
  const stripped = resolved.length > 3 && resolved.endsWith(sep) ? resolved.slice(0, -1) : resolved
  return process.platform === 'win32' ? stripped.toLowerCase() : stripped
}

export function mcpHubRecordKey(id: string, scope: McpHubScope = 'global', projectPath?: string): string {
  if (scope === 'project') {
    if (!projectPath) throw new TypeError('Project-scoped MCP server requires projectPath')
    return `project:${mcpProjectPathKey(projectPath)}:${id}`
  }
  return `global:${id}`
}

export function isCwdWithinProject(cwd: string, projectPath: string): boolean {
  const cwdKey = mcpProjectPathKey(cwd)
  const rootKey = mcpProjectPathKey(projectPath)
  if (cwdKey === rootKey) return true
  const prefix = rootKey.endsWith(sep) ? rootKey : `${rootKey}${sep}`
  return cwdKey.startsWith(prefix)
}

function normalizeScope(scope?: McpHubScope, projectPath?: string): { scope: McpHubScope; projectPath?: string } {
  const resolvedScope: McpHubScope = scope ?? (projectPath ? 'project' : 'global')
  if (resolvedScope === 'project') {
    if (!projectPath?.trim()) throw new TypeError('Project-scoped MCP server requires projectPath')
    return { scope: 'project', projectPath: normalizeMcpProjectPath(projectPath) }
  }
  if (projectPath?.trim()) throw new TypeError('Global MCP server must not specify projectPath')
  return { scope: 'global' }
}

const sensitive = /token|key|secret|auth|password|sig/i
function maskedDestination(record: McpHubServerRecord, secrets: string[] = []) {
  if (record.transport === 'http') {
    const parsed = new URL(record.url)
    let changed = false
    for (const [key, value] of [...parsed.searchParams]) {
      if (!sensitive.test(key)) continue
      secrets.push(value, encodeURIComponent(value))
      parsed.searchParams.set(key, '***')
      changed = true
    }
    return { url: changed ? parsed.href : record.url, headerKeys: Object.keys(record.headers ?? {}).sort() }
  }
  const args = record.args?.slice()
  for (let i = 0; args && i < args.length; i++) {
    const arg = args[i]
    const [flag] = arg.split('=', 1)
    if (!flag.startsWith('--') || !sensitive.test(flag)) continue
    if (arg.includes('=')) {
      secrets.push(arg.slice(flag.length + 1))
      args[i] = `${flag}=***`
    } else if (i + 1 < args.length) {
      secrets.push(args[++i])
      args[i] = '***'
    }
  }
  return { command: record.command, args, cwd: record.cwd, envKeys: Object.keys(record.env ?? {}).sort() }
}

export function redactError(record: McpHubServerRecord, error: unknown) {
  let message = error instanceof Error ? error.message : String(error)
  const secrets = Object.values((record.transport === 'http' ? record.headers : record.env) ?? {})
  maskedDestination(record, secrets)
  for (const value of secrets) {
    if (value) message = message.replaceAll(value, '[redacted]').replaceAll(value.replace(/^Bearer /i, '') || value, '[redacted]')
  }
  return message.slice(0, 2048)
}

const computerUseDescription = 'Cua Driver desktop computer-use automation'
export function isManagedComputerUse(record: McpHubServerRecord) {
  if (record.id !== 'computer-use' || record.scope !== 'global' || record.transport !== 'stdio') return false
  // Older Hub registrations predate the explicit ownership marker.
  return record.managedComputerUse || (record.description === computerUseDescription && record.args?.length === 1 && record.args[0] === 'mcp' && !record.cwd && !record.env)
}

export function summarizeMcpHubServer(record: McpHubServerRecord, runtime?: Pick<McpHubServerSummary, 'status' | 'toolCount' | 'cachedToolCount' | 'lastError'>): McpHubServerSummary {
  const { id, scope, projectPath, transport, enabled, description, updatedAt } = record
  return {
    id,
    scope,
    ...(projectPath ? { projectPath } : {}),
    transport,
    enabled,
    description,
    updatedAt,
    ...maskedDestination(record),
    ...(isManagedComputerUse(record) ? { managedComputerUse: true } : {}),
    ...(record.transport === 'http' && record.integration ? { integration: record.integration.id, readOnly: record.integration.readOnly } : {}),
    status: enabled ? (runtime?.status ?? 'idle') : 'disabled',
    ...(enabled && runtime?.cachedToolCount !== undefined ? { cachedToolCount: runtime.cachedToolCount } : {}),
    toolCount: enabled ? (runtime?.toolCount ?? 0) : 0,
    ...(enabled && runtime?.lastError ? { lastError: redactError(record, runtime.lastError) } : {}),
  }
}

export function serverFingerprint(record: McpHubServerRecord) {
  const config = record.transport === 'stdio'
    ? [record.transport, record.command, record.args ?? [], record.cwd, record.env]
    : [record.transport, record.url, record.headers, record.integration]
  return createHash('sha256').update(JSON.stringify(config)).digest('hex')
}

// Session-only metadata. Never serialize arbitrary downstream schemas into the settings file.
export type ToolCatalog = Map<string, { fingerprint: string; tools: McpHubTool[] }>

export class McpHubStore {
  readonly catalog: ToolCatalog = new Map()
  private records = new Map<string, McpHubServerRecord>()

  constructor(private readonly filePath: string) {
    if (!existsSync(filePath)) return
    const rawText = readFileSync(filePath, 'utf8')
    const decoded = readRecords(rawText)
    if (decoded._tag === 'Some') {
      for (const rawRecord of decoded.value) {
        const scoped = normalizeScope(rawRecord.scope, rawRecord.projectPath)
        const record: McpHubServerRecord = { ...rawRecord, ...scoped }
        const key = mcpHubRecordKey(record.id, record.scope, record.projectPath)
        if (this.records.has(key)) {
          const existing = this.records.get(key)!
          if (record.updatedAt > existing.updatedAt) this.records.set(key, record)
          continue
        }
        this.records.set(key, record)
      }
      return
    }
    // Preserve valid records when legacy configs contain HTTP URL userinfo (disable them) or duplicate canonical paths,
    // while still rejecting genuinely corrupt/malformed entries.
    let parsed: unknown
    try {
      parsed = JSON.parse(rawText)
    } catch {
      throw new Error('Invalid MCP Hub configuration')
    }
    if (!Array.isArray(parsed)) throw new Error('Invalid MCP Hub configuration')
    for (const item of parsed) {
      const single = S.decodeUnknownOption(persistedRecordSchema)(item)
      if (single._tag === 'Some') {
        const scoped = normalizeScope(single.value.scope, single.value.projectPath)
        const record: McpHubServerRecord = { ...single.value, ...scoped }
        const key = mcpHubRecordKey(record.id, record.scope, record.projectPath)
        if (!this.records.has(key)) this.records.set(key, record)
        continue
      }
      if (
        typeof item === 'object' && item !== null && !Array.isArray(item)
        && (item as Record<string, unknown>).transport === 'http'
        && typeof (item as Record<string, unknown>).url === 'string'
        && URL.canParse((item as Record<string, unknown>).url as string)
      ) {
        const parsedUrl = new URL((item as Record<string, unknown>).url as string)
        if (parsedUrl.username || parsedUrl.password) {
          parsedUrl.username = ''
          parsedUrl.password = ''
          const sanitized = S.decodeUnknownOption(persistedRecordSchema)({
            ...(item as Record<string, unknown>),
            url: parsedUrl.toString(),
            enabled: false,
          })
          if (sanitized._tag === 'Some') {
            const scoped = normalizeScope(sanitized.value.scope, sanitized.value.projectPath)
            const record: McpHubServerRecord = { ...sanitized.value, ...scoped, enabled: false }
            this.records.set(mcpHubRecordKey(record.id, record.scope, record.projectPath), record)
            console.warn(`Disabled legacy MCP Hub server "${record.id}" because its URL contained credentials`)
            continue
          }
        }
      }
      throw new Error('Invalid MCP Hub configuration')
    }
  }

  list(projectPath?: string): McpHubServerRecord[] {
    const all = [...this.records.values()]
    const filtered = projectPath?.trim() ? all.filter((record) => record.scope === 'global' || (record.projectPath ? isCwdWithinProject(projectPath, record.projectPath) : false)) : all
    return [...filtered.filter((record) => record.scope === 'global'), ...filtered.filter((record) => record.scope === 'project')]
  }

  effectiveForProject(cwd?: string): McpHubServerRecord[] {
    const byId = new Map<string, McpHubServerRecord>()
    for (const record of this.records.values()) {
      if (record.scope === 'global') byId.set(record.id, record)
    }
    if (cwd?.trim()) {
      const matchingProject = [...this.records.values()]
        .filter((record): record is McpHubServerRecord & { projectPath: string } => record.scope === 'project' && Boolean(record.projectPath) && isCwdWithinProject(cwd, record.projectPath!))
        .sort((a, b) => mcpProjectPathKey(a.projectPath).length - mcpProjectPathKey(b.projectPath).length)
      for (const record of matchingProject) byId.set(record.id, record)
    }
    return [...byId.values()]
  }

  get(id: string, target?: McpHubServerTarget): McpHubServerRecord | undefined {
    if (target?.scope === 'project') {
      if (!target.projectPath?.trim()) return undefined
      return this.records.get(mcpHubRecordKey(id, 'project', target.projectPath))
    }
    if (target?.scope === 'global') return this.records.get(mcpHubRecordKey(id, 'global'))
    if (target?.projectPath?.trim()) {
      const exact = this.records.get(mcpHubRecordKey(id, 'project', target.projectPath))
      if (exact) return exact
      const enclosing = [...this.records.values()]
        .filter(
          (record): record is McpHubServerRecord & { projectPath: string } =>
            record.id === id && record.scope === 'project' && Boolean(record.projectPath) && isCwdWithinProject(target.projectPath!, record.projectPath!),
        )
        .sort((a, b) => mcpProjectPathKey(b.projectPath).length - mcpProjectPathKey(a.projectPath).length)[0]
      if (enclosing) return enclosing
    }
    return this.records.get(mcpHubRecordKey(id, 'global'))
  }

  upsert(raw: unknown) {
    const parsed = input(raw)
    if (parsed._tag === 'None') throw new TypeError('Invalid MCP server: check id, transport, command or HTTP(S) URL and options')
    const value = parsed.value
    if (value.id === 'computer-use') throw new Error('Manage Computer Use in Settings or choose another server ID.')
    const scoped = normalizeScope(value.scope, value.projectPath)
    const key = mcpHubRecordKey(value.id, scoped.scope, scoped.projectPath)
    const previous = this.records.get(key)
    if (previous?.transport === 'http' && previous.integration) throw new Error('Manage this integration in MCP Hub settings.')
    const metadata = { enabled: value.enabled ?? previous?.enabled ?? true, updatedAt: new Date().toISOString() }
    const record: McpHubServerRecord =
      value.transport === 'stdio'
        ? { ...value, ...scoped, ...metadata, env: value.env ?? (previous?.transport === 'stdio' && previous.command === value.command ? previous.env : undefined) }
        : { ...value, ...scoped, ...metadata, headers: value.headers ?? (previous?.transport === 'http' && destination(previous.url) === destination(value.url) ? previous.headers : undefined) }
    this.persist(new Map(this.records).set(key, record))
    return record
  }

  registerComputerUse(executable: string) {
    const existing = this.get('computer-use')
    if (existing && !isManagedComputerUse(existing)) throw new Error('A custom server already uses computer-use. Rename or remove it first.')
    if (!S.is(command)(executable)) throw new Error('Invalid Computer Use executable')
    const record: McpHubServerRecord = {
      id: 'computer-use', scope: 'global', transport: 'stdio', command: executable, args: ['mcp'],
      managedComputerUse: true, description: computerUseDescription, enabled: true, updatedAt: new Date().toISOString(),
    }
    this.persist(new Map(this.records).set(mcpHubRecordKey(record.id), record))
    return record
  }

  setEnabled(id: string, enabled: boolean, target?: McpHubServerTarget) {
    const previous = this.get(id, target)
    if (!previous) throw new Error('Unknown MCP server')
    const record = { ...previous, enabled, updatedAt: new Date().toISOString() }
    this.persist(new Map(this.records).set(mcpHubRecordKey(record.id, record.scope, record.projectPath), record))
    return record
  }

  saveIntegration(record: Extract<McpHubServerRecord, { transport: 'http' }>, previous: McpHubServerRecord | undefined) {
    if (!record.integration || this.get(record.id) !== previous) throw new Error('MCP server changed during connection. Try again.')
    if (previous && (previous.transport !== 'http' || !previous.integration)) throw new Error(`A custom server already uses ${record.id}. Rename or remove it first.`)
    this.persist(new Map(this.records).set(mcpHubRecordKey(record.id, 'global'), record))
  }

  remove(id: string, target?: McpHubServerTarget) {
    const existing = this.get(id, target)
    if (!existing) return false
    const key = mcpHubRecordKey(existing.id, existing.scope, existing.projectPath)
    const next = new Map(this.records)
    if (!next.delete(key)) return false
    this.persist(next)
    return true
  }

  private persist(records: Map<string, McpHubServerRecord>) {
    mkdirSync(dirname(this.filePath), { recursive: true })
    const temp = `${this.filePath}.${randomUUID()}.tmp`
    try {
      writeFileSync(temp, JSON.stringify([...records.values()], null, 2), { mode: 0o600, flag: 'wx' })
      renameSync(temp, this.filePath)
      this.records = records
      for (const [key, cached] of this.catalog) {
        const record = records.get(key)
        if (!record || cached.fingerprint !== serverFingerprint(record)) this.catalog.delete(key)
      }
    } finally {
      rmSync(temp, { force: true })
    }
  }
}

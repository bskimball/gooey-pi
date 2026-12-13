import type { McpHubServerSummary, McpHubServerTarget, McpHubTestResult, McpHubToolMatch } from 'apex-core/types/api'
import * as S from 'effect/Schema'
import { McpHubClientPool, type McpHubTool } from './client-pool'
import { McpHubStore, mcpHubRecordKey, redactError, serverFields, serverId, summarizeMcpHubServer, type McpHubServerRecord } from './store'

export interface McpHubImageBlock {
  data: string
  mimeType: string
}

export interface McpHubToolCallOutput {
  server: string
  tool: string
  ok: boolean
  text: string
  isError?: boolean
  images?: McpHubImageBlock[]
}

const MAX_IMAGES = 4
const MAX_IMAGE_BASE64_BYTES = 8 * 1024 * 1024
const target = { server: serverId, tool: S.NonEmptyString }
const object = S.Record(S.String, S.Unknown)
export const searchArgs = S.Struct({ query: S.optional(S.String), server: S.optional(serverId), limit: S.optional(S.Int.check(S.isGreaterThan(0), S.isLessThanOrEqualTo(40))) })
export const describeArgs = S.Struct({ items: S.NonEmptyArray(S.Struct(target)).check(S.isMaxLength(20)) })
export const callArgs = S.Struct({ calls: S.NonEmptyArray(S.Struct({ ...target, arguments: S.optional(object) })).check(S.isMaxLength(16)) })
export const manageArgs = S.Struct({
  action: S.Literals(['add', 'update', 'remove', 'enable', 'disable', 'test', 'list']), id: S.optional(serverId),
  transport: S.optional(S.Literals(['stdio', 'http'])), ...serverFields,
}).check(S.makeFilter(({ action, id, transport, command, url, scope: _scope, projectPath: _projectPath, ...options }) => {
  if (action !== 'list' && !id) return false
  if (action !== 'add' && action !== 'update') return !transport && !command && !url && !Object.keys(options).length
  return transport === 'http' || url ? Boolean(url && !command && transport !== 'stdio') : Boolean(command)
}))
const parseManage = S.decodeUnknownOption(manageArgs, { onExcessProperty: 'error' })
const schemaSummary = S.decodeUnknownOption(S.Struct({ required: S.optional(S.Array(S.String)), properties: S.optional(object) }))
const callResult = S.decodeUnknownOption(S.Struct({ content: S.optional(S.Array(object)), isError: S.optional(S.Boolean), structuredContent: S.optional(S.Unknown) }))
const textBlock = S.decodeUnknownOption(S.Struct({ text: S.String }))
const imageBlock = S.decodeUnknownOption(S.Struct({ type: S.Literal('image'), data: S.NonEmptyString, mimeType: S.NonEmptyString }))

function match(server: string, tool: McpHubTool): McpHubToolMatch {
  const schema = schemaSummary(tool.inputSchema)
  const required = schema._tag === 'Some' ? schema.value.required : undefined
  const keys = required?.length ? required : schema._tag === 'Some' ? Object.keys(schema.value.properties ?? {}) : []
  return { server, tool: tool.name, description: (tool.description ?? '').slice(0, 300), inputSummary: keys.slice(0, 8).join(', ').slice(0, 160) }
}

function bounded(text: string) {
  const bytes = Buffer.from(text)
  return bytes.length <= 65536 ? text : `${bytes.subarray(0, 65520).toString('utf8')}\n[truncated]`
}

function formatResult(raw: unknown) {
  const result = callResult(raw)
  if (result._tag === 'None') throw new Error('Invalid MCP tool result')
  const { content, structuredContent, isError } = result.value
  const images: McpHubImageBlock[] = []
  const textParts: string[] = []
  for (const block of content ?? []) {
    const img = imageBlock(block)
    if (img._tag === 'Some') {
      if (images.length < MAX_IMAGES && img.value.data.length <= MAX_IMAGE_BASE64_BYTES) {
        images.push({ data: img.value.data, mimeType: img.value.mimeType })
      }
      continue
    }
    const plain = textBlock(block)
    textParts.push(plain._tag === 'Some' ? plain.value.text : JSON.stringify(block))
  }
  const text = textParts.join('\n')
    || (structuredContent !== undefined ? JSON.stringify(structuredContent) : '')
    || (images.length ? `[Returned ${images.length} ${images.length === 1 ? 'image' : 'images'}]` : JSON.stringify(raw))
  return { ok: !isError, text: bounded(text), isError, ...(images.length ? { images } : {}) }
}

export class McpHubService {
  private readonly listeners = new Set<() => void>()
  constructor(private readonly store: McpHubStore, private readonly pool = new McpHubClientPool()) {}

  onChanged(listener: () => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private changed() { for (const listener of this.listeners) listener() }
  private summary(record: McpHubServerRecord) { return summarizeMcpHubServer(record, this.pool.getState(record)) }
  private requireServer(id: string, target?: McpHubServerTarget) {
    const record = this.store.get(id, target)
    if (!record) throw new Error(`Unknown MCP server: ${id}`)
    return record
  }

  listServers(projectPath?: string): McpHubServerSummary[] {
    return this.store.list(projectPath).map(record => this.summary(record))
  }

  async upsertServer(input: unknown): Promise<McpHubTestResult> {
    const record = this.store.upsert(input)
    const target: McpHubServerTarget = { scope: record.scope, projectPath: record.projectPath }
    if (record.enabled) return this.testServer(record.id, target)
    await this.pool.disconnect(record)
    this.changed()
    return { ok: true, server: this.summary(record), tools: [] }
  }

  async syncComputerUseServer(executable: string | null, enabled: boolean): Promise<McpHubServerSummary | null> {
    const existing = this.store.get('computer-use', { scope: 'global' })
    if (enabled && executable) {
      const record = this.store.upsert({
        id: 'computer-use',
        scope: 'global',
        transport: 'stdio',
        command: executable,
        args: ['mcp'],
        enabled: true,
        description: existing?.description || 'Cua Driver desktop computer-use automation',
      })
      if (existing && (existing.transport !== 'stdio' || existing.command !== executable)) {
        await this.pool.disconnect(record)
      }
      this.changed()
      return this.summary(record)
    }
    if (!enabled && existing?.enabled) {
      return this.setEnabled('computer-use', false, { scope: 'global' })
    }
    return existing ? this.summary(existing) : null
  }

  async removeServer(id: string, target?: McpHubServerTarget) {
    const existing = this.store.get(id, target)
    const removed = this.store.remove(id, target)
    if (existing) await this.pool.disconnect(existing)
    if (removed) this.changed()
    return removed
  }

  async setEnabled(id: string, enabled: boolean, target?: McpHubServerTarget) {
    const record = this.store.setEnabled(id, enabled, target)
    if (!enabled) await this.pool.disconnect(record)
    this.changed()
    return this.summary(record)
  }

  async testServer(id: string, target?: McpHubServerTarget): Promise<McpHubTestResult> {
    const record = this.requireServer(id, target)
    try {
      const tools = await this.pool.connect(record, true)
      return { ok: true, server: this.summary(record), tools: tools.map(tool => match(id, tool)) }
    } catch (error) {
      return { ok: false, server: this.summary(record), tools: [], error: redactError(record, error) }
    } finally { this.changed() }
  }

  async searchTools(options: { query?: string; server?: string; limit?: number; projectPath?: string } = {}): Promise<McpHubToolMatch[]> {
    const terms = options.query?.toLowerCase().split(/\s+/).filter(Boolean) ?? []
    const servers = this.store.effectiveForProject(options.projectPath).filter(record => record.enabled && (!options.server || record.id === options.server))
    const groups = await Promise.all(servers.map(async record => {
      const status = this.pool.getState(record).status
      if (status === 'error') return []
      try {
        const tools = await this.pool.listTools(record)
        return tools.flatMap(tool => {
          const name = tool.name.toLowerCase()
          const score = terms.reduce((total, term) => total + (name === term ? 10 : name.includes(term) ? 5 : record.id.toLowerCase().includes(term) ? 3 : tool.description?.toLowerCase().includes(term) ? 1 : 0), 0)
          return score || !terms.length ? [{ score, record, tool }] : []
        })
      } catch { return [] } finally { if (status === 'idle') this.changed() }
    }))
    return groups.flat().sort((a, b) => b.score - a.score).slice(0, Math.min(40, Math.max(0, options.limit ?? 15))).map(({ record, tool }) => match(record.id, tool))
  }

  async describeTools(items: readonly { server: string; tool: string }[], projectPath?: string) {
    if (items.length > 20) throw new RangeError('Describe at most 20 tools')
    const effective = new Map(this.store.effectiveForProject(projectPath).map(record => [record.id, record]))
    const results = await Promise.all(items.map(async ({ server, tool }) => {
      const record = effective.get(server)
      const tools = record?.enabled ? await this.pool.listTools(record).catch(() => []) : []
      const found = tools.find(candidate => candidate.name === tool)
      return found ? { server, tool, description: found.description ?? '', inputSchema: found.inputSchema ?? { type: 'object' } } : { server, tool }
    }))
    return { tools: results.filter(item => 'inputSchema' in item), missing: results.filter(item => !('inputSchema' in item)) }
  }

  async callTools(calls: readonly { server: string; tool: string; arguments?: Record<string, unknown> }[], projectPath?: string): Promise<McpHubToolCallOutput[]> {
    if (calls.length > 16) throw new RangeError('Call at most 16 tools')
    const effective = new Map(this.store.effectiveForProject(projectPath).map(record => [record.id, record]))
    return Promise.all(calls.map(async ({ server, tool, arguments: args }) => {
      const record = effective.get(server)
      if (!record?.enabled) return { server, tool, ok: false, text: 'Unknown or disabled MCP server' }
      try {
        return { server, tool, ...formatResult(await this.pool.callTool(record, tool, args ?? {})) }
      } catch (error) {
        return { server, tool, ok: false, text: redactError(record, error) }
      }
    }))
  }

  async manage(rawInput: unknown, cwd?: string): Promise<Record<string, unknown>> {
    const parsed = parseManage(rawInput)
    if (parsed._tag === 'None') throw new TypeError('Invalid MCP Hub action or server parameters')
    const { action, id, scope, projectPath, ...config } = parsed.value
    const resolvedProjectPath = scope === 'project' ? (projectPath ?? cwd) : projectPath
    if (scope === 'project' && !resolvedProjectPath?.trim()) {
      throw new TypeError('Project-scoped MCP server requires an active project path')
    }
    const target: McpHubServerTarget = scope === 'project'
      ? { scope: 'project', projectPath: resolvedProjectPath }
      : scope === 'global'
        ? { scope: 'global' }
        : { projectPath: cwd }
    if (action === 'list') return { ok: true, action, servers: this.listServers(cwd) }
    if (!id) throw new TypeError('Missing MCP server id')
    if (action === 'remove') return { ok: await this.removeServer(id, target), action, id, scope: scope ?? 'auto' }
    if (action === 'enable' || action === 'disable') {
      const server = await this.setEnabled(id, action === 'enable', target)
      return { ok: true, action, server }
    }
    const transport = config.transport ?? (config.url ? 'http' : config.command ? 'stdio' : undefined)
    const upsertScope = scope ?? (resolvedProjectPath ? 'project' : 'global')
    const result = action === 'test'
      ? await this.testServer(id, target)
      : await this.upsertServer({
          id,
          ...config,
          transport,
          scope: upsertScope,
          ...(upsertScope === 'project' ? { projectPath: resolvedProjectPath } : {}),
        })
    return { ok: result.ok, action, server: result.server, toolCount: result.tools.length, sampleTools: result.tools.slice(0, 5), error: result.error }
  }

  async close() { await this.pool.closeAll() }
}

export { mcpHubRecordKey }

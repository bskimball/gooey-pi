import type { McpHubServerSummary, McpHubServerTarget, McpHubTestResult, McpHubToolMatch } from 'apex-core/types/api'
import * as S from 'effect/Schema'
import { integrationInput } from './integrations'
import { McpHubClientPool, type McpCallResult, type McpHubTool } from './client-pool'
import { McpHubStore, isManagedComputerUse, mcpHubRecordKey, mcpProjectPathKey, normalizeMcpProjectPath, redactError, serverFields, serverId, summarizeMcpHubServer, type McpHubServerRecord } from './store'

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

export interface McpHubPromptServer {
  id: string
  description?: string
  integration?: 'exa' | 'context7' | 'github'
  readOnly?: boolean
  managedComputerUse?: boolean
}

const MAX_PROMPT_SERVERS = 12
const MAX_PROMPT_DESC_CHARS = 80

function sanitizePromptText(value: string): string {
  return value.replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim()
}

export function formatMcpHubServerGuidance(servers?: readonly McpHubPromptServer[]): string {
  const list = servers?.filter((server) => Boolean(server.id.trim())) ?? []
  if (!list.length) return ''
  const shown = list.slice(0, MAX_PROMPT_SERVERS).map((server) => {
    const id = sanitizePromptText(server.id)
    const preset = server.integration ?? (id === 'exa' || id === 'context7' || id === 'github' ? id : undefined)
    if (preset === 'exa') return `${id} (use for deeper semantic/code research or full-page extraction when native web search falls short)`
    if (preset === 'context7') return `${id} (prefer for up-to-date library/framework docs and code examples)`
    if (preset === 'github') return `${id} (prefer for GitHub repos, issues, PRs and workflows${server.readOnly ? '; read-only' : ''})`
    const rawDesc = server.description ? sanitizePromptText(server.description) : ''
    const desc = rawDesc.length > MAX_PROMPT_DESC_CHARS ? `${rawDesc.slice(0, MAX_PROMPT_DESC_CHARS - 1).trimEnd()}…` : rawDesc
    return desc ? `${id} (${desc})` : id
  })
  const extra = list.length > MAX_PROMPT_SERVERS ? `; +${list.length - MAX_PROMPT_SERVERS} more via apex_mcp_list_servers` : ''
  return `Configured MCP Hub servers: ${shown.join('; ')}${extra}. Prefer native tools for computer use and quick web search. Use these MCP Hub servers when relevant via apex_mcp_search({"query":...,"server":...}) → apex_mcp_describe({"items":[{"server":...,"tool":...}]}) → apex_mcp_call({"calls":[{"server":...,"tool":...,"arguments":{...}}]}).`
}

export type NativeComputerUse = 'available' | 'unavailable' | 'denied' | 'unknown'

export interface McpHubContext {
  // Set by the host only. Omitted for harnesses without a native route.
  nativeComputerUse?: () => NativeComputerUse | Promise<NativeComputerUse>
  callerCwd?: string
  allowManage?: boolean
  confirmManage?: (summary: string, input: unknown) => Promise<boolean>
  authorizeProjectPath?: (path: string) => Promise<string>
  signal?: AbortSignal
}

function decode<T extends S.ConstraintDecoder<unknown>>(schema: T, params: unknown): T['Type'] {
  const decoded = S.decodeUnknownOption(schema, { onExcessProperty: 'error' })(params)
  if (decoded._tag === 'None') throw new TypeError('Invalid MCP Hub parameters')
  return decoded.value
}

const MAX_IMAGES = 4
const MAX_IMAGE_BASE64_BYTES = 8 * 1024 * 1024
const target = { server: serverId, tool: S.NonEmptyString }
const object = S.Record(S.String, S.Unknown)
export const searchArgs = S.Struct({ query: S.optional(S.String), server: S.optional(serverId), limit: S.optional(S.Int.check(S.isGreaterThan(0), S.isLessThanOrEqualTo(40))) })
export const describeArgs = S.Struct({ items: S.NonEmptyArray(S.Struct(target)).check(S.isMaxLength(20)) })
export const callArgs = S.Struct({ calls: S.NonEmptyArray(S.Struct({ ...target, arguments: S.optional(object) })).check(S.isMaxLength(16)) })
export const manageArgs = S.Struct({
  action: S.Literals(['add', 'update', 'remove', 'enable', 'disable', 'test', 'list']),
  id: S.optional(serverId),
  transport: S.optional(S.Literals(['stdio', 'http'])),
  ...serverFields,
}).check(
  S.makeFilter(({ action, id, transport, command, url, scope: _scope, projectPath: _projectPath, ...options }) => {
    if (action !== 'list' && !id) return false
    if (action !== 'add' && action !== 'update') return !transport && !command && !url && !Object.keys(options).length
    return transport === 'http' || url ? Boolean(url && !command && transport !== 'stdio') : Boolean(command)
  }),
)
const parseManage = S.decodeUnknownOption(manageArgs, { onExcessProperty: 'error' })
const schemaSummary = S.decodeUnknownOption(S.Struct({ required: S.optional(S.Array(S.String)), properties: S.optional(object) }))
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

function formatResult(raw: McpCallResult) {
  const { content, structuredContent, isError } = raw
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
  const text =
    textParts.join('\n') ||
    raw.text ||
    (structuredContent !== undefined ? JSON.stringify(structuredContent) : '') ||
    (images.length ? `[Returned ${images.length} ${images.length === 1 ? 'image' : 'images'}]` : JSON.stringify(raw))
  return { ok: !isError, text: bounded(text), isError, ...(images.length ? { images } : {}) }
}

export class McpHubService {
  private readonly listeners = new Set<() => void>()
  constructor(
    private readonly store: McpHubStore,
    private readonly pool = new McpHubClientPool(),
    private readonly hooks: Pick<McpHubContext, 'authorizeProjectPath' | 'confirmManage'> & { computerUseEnabled?: () => boolean } = {},
  ) {
    pool.attachCatalog(store.catalog, () => this.changed())
  }

  private async computerUseRoute(context: McpHubContext, cwd?: string) {
    if (!context.nativeComputerUse) return undefined
    if (!this.store.get('computer-use', { projectPath: cwd })?.enabled) return 'unknown'
    return context.nativeComputerUse()
  }

  private effectiveServers(cwd?: string, native?: NativeComputerUse) {
    // Apply routing after project shadowing, before any connection or discovery.
    return this.store.effectiveForProject(cwd).filter((record) => {
      if (record.id !== 'computer-use') return true
      return isManagedComputerUse(record) && record.enabled && (native === undefined || native === 'unavailable') && (this.hooks.computerUseEnabled?.() ?? true)
    })
  }

  private effectiveSummaries(cwd?: string, native?: NativeComputerUse) {
    return this.effectiveServers(cwd, native).map((record) => this.summary(record))
  }

  async executeHubTool(name: 'apex_mcp_call', params: unknown, context?: McpHubContext): Promise<McpHubToolCallOutput[]>
  async executeHubTool(name: string, params: unknown, context?: McpHubContext): Promise<unknown>
  async executeHubTool(name: string, params: unknown, context: McpHubContext = {}) {
    const { callerCwd, signal } = context
    signal?.throwIfAborted()
    if (name === 'apex_mcp_manage') return this.manage(params, callerCwd, context)
    const authorize = context.authorizeProjectPath ?? this.hooks.authorizeProjectPath
    const cwd = callerCwd === undefined ? undefined : normalizeMcpProjectPath(authorize ? await authorize(callerCwd) : callerCwd)
    const nativeComputerUse = await this.computerUseRoute(context, cwd)
    signal?.throwIfAborted()
    switch (name) {
      case 'apex_mcp_search':
        return this.searchTools({ ...decode(searchArgs, params), projectPath: cwd }, signal, nativeComputerUse)
      case 'apex_mcp_describe':
        return this.describeTools(decode(describeArgs, params).items, cwd, signal, nativeComputerUse)
      case 'apex_mcp_call':
        return this.callTools(decode(callArgs, params).calls, cwd, signal, nativeComputerUse)
      case 'apex_mcp_list':
      case 'apex_mcp_list_servers':
        decode(S.Struct({}), params)
        return this.effectiveSummaries(cwd, nativeComputerUse)
      default:
        throw new TypeError('Unsupported MCP Hub method')
    }
  }

  onChanged(listener: () => void) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private changed() {
    for (const listener of this.listeners) listener()
  }
  private summary(record: McpHubServerRecord) {
    return summarizeMcpHubServer(record, this.pool.getState(record))
  }
  private requireServer(id: string, target?: McpHubServerTarget) {
    const record = this.store.get(id, target)
    if (!record) throw new Error(`Unknown MCP server: ${id}`)
    return record
  }

  listServers(projectPath?: string): McpHubServerSummary[] {
    return this.store.list(projectPath).map((record) => this.summary(record))
  }

  listPromptServers(cwd?: string, native?: NativeComputerUse): McpHubPromptServer[] {
    const normalizedCwd = cwd?.trim() ? normalizeMcpProjectPath(cwd) : undefined
    return this.effectiveServers(normalizedCwd, native)
      .filter((record) => record.enabled)
      .map((record) => ({
        id: record.id,
        ...(record.description ? { description: record.description } : {}),
        ...(record.transport === 'http' && record.integration ? { integration: record.integration.id, readOnly: record.integration.readOnly } : {}),
        ...(isManagedComputerUse(record) ? { managedComputerUse: true } : {}),
      }))
  }

  async connectIntegration(raw: unknown): Promise<McpHubTestResult> {
    const input = integrationInput(raw)
    const previous = this.store.get(input.id)
    if (previous && (previous.transport !== 'http' || !previous.integration)) throw new Error(`A custom server already uses ${input.id}. Rename or remove it first.`)
    const { record, tools } = await this.pool.activate(input, (candidate) => this.store.saveIntegration(candidate, previous))
    this.changed()
    return { ok: true, server: this.summary(record), tools: tools.map((tool) => match(record.id, tool)) }
  }

  async upsertServer(input: unknown, signal?: AbortSignal): Promise<McpHubTestResult> {
    signal?.throwIfAborted()
    const record = this.store.upsert(input)
    const target: McpHubServerTarget = { scope: record.scope, projectPath: record.projectPath }
    if (record.enabled) return this.testServer(record.id, target, signal)
    await this.pool.disconnect(record)
    this.changed()
    return { ok: true, server: this.summary(record), tools: [] }
  }

  restoreComputerUseServer(executable: string) {
    const existing = this.store.get('computer-use', { scope: 'global' })
    if (existing && (!isManagedComputerUse(existing) || (existing.enabled && existing.transport === 'stdio' && existing.command === executable))) return
    this.store.registerComputerUse(executable)
  }

  async syncComputerUseServer(enabled: boolean, executablePath: string | null): Promise<McpHubTestResult | null>
  async syncComputerUseServer(executablePath: string | null, enabled: boolean): Promise<(McpHubServerSummary & McpHubTestResult) | null>
  async syncComputerUseServer(first: boolean | string | null, second: boolean | string | null) {
    const enabled = typeof first === 'boolean' ? first : second
    const executable = typeof first === 'boolean' ? second : first
    const existing = this.store.get('computer-use', { scope: 'global' })
    if (existing && !isManagedComputerUse(existing)) return null
    let result: McpHubTestResult
    if (enabled && typeof executable === 'string' && executable) {
      this.store.registerComputerUse(executable)
      result = await this.testServer('computer-use', { scope: 'global' })
    } else {
      if (!existing || enabled) return null
      const server = existing.enabled ? await this.setEnabled('computer-use', false, { scope: 'global' }) : this.summary(existing)
      result = { ok: true, server, tools: [] }
    }
    return typeof first === 'boolean' ? result : { ...result.server, ...result }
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

  async testServer(id: string, target?: McpHubServerTarget, signal?: AbortSignal): Promise<McpHubTestResult> {
    const record = this.requireServer(id, target)
    try {
      const tools = await this.pool.connect(record, true, signal)
      return { ok: true, server: this.summary(record), tools: tools.map((tool) => match(id, tool)) }
    } catch (error) {
      signal?.throwIfAborted()
      return { ok: false, server: this.summary(record), tools: [], error: redactError(record, error) }
    } finally {
      this.changed()
    }
  }

  async searchTools(options: { query?: string; server?: string; limit?: number; projectPath?: string } = {}, signal?: AbortSignal, native?: NativeComputerUse): Promise<McpHubToolMatch[]> {
    const terms = options.query?.toLowerCase().split(/\s+/).filter(Boolean) ?? []
    const servers = this.effectiveServers(options.projectPath, native).filter((record) => record.enabled && (!options.server || record.id === options.server))
    const groups = await Promise.all(
      servers.map(async (record) => {
        try {
          const tools = await this.pool.listTools(record, signal)
          return tools.flatMap((tool) => {
            const name = tool.name.toLowerCase()
            const score = terms.reduce(
              (total, term) => total + (name === term ? 10 : name.includes(term) ? 5 : record.id.toLowerCase().includes(term) ? 3 : tool.description?.toLowerCase().includes(term) ? 1 : 0),
              0,
            )
            return score || !terms.length ? [{ score, record, tool }] : []
          })
        } catch {
          signal?.throwIfAborted()
          return []
        }
      }),
    )
    return groups
      .flat()
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.min(40, Math.max(0, options.limit ?? 15)))
      .map(({ record, tool }) => match(record.id, tool))
  }

  async describeTools(items: readonly { server: string; tool: string }[], projectPath?: string, signal?: AbortSignal, native?: NativeComputerUse) {
    if (items.length > 20) throw new RangeError('Describe at most 20 tools')
    const effective = new Map(this.effectiveServers(projectPath, native).map((record) => [record.id, record]))
    const results = await Promise.all(
      items.map(async ({ server, tool }) => {
        const record = effective.get(server)
        const tools = record?.enabled
          ? await this.pool.listTools(record, signal).catch(() => {
              signal?.throwIfAborted()
              return []
            })
          : []
        const found = tools.find((candidate) => candidate.name === tool)
        return found ? { server, tool, description: found.description ?? '', inputSchema: found.inputSchema ?? { type: 'object' } } : { server, tool }
      }),
    )
    return { tools: results.filter((item) => 'inputSchema' in item), missing: results.filter((item) => !('inputSchema' in item)) }
  }

  async callTools(
    calls: readonly { server: string; tool: string; arguments?: Record<string, unknown> }[],
    projectPath?: string,
    signal?: AbortSignal,
    native?: NativeComputerUse,
  ): Promise<McpHubToolCallOutput[]> {
    if (calls.length > 16) throw new RangeError('Call at most 16 tools')
    const effective = new Map(this.effectiveServers(projectPath, native).map((record) => [record.id, record]))
    return Promise.all(
      calls.map(async ({ server, tool, arguments: args }) => {
        const record = effective.get(server)
        if (!record?.enabled) return { server, tool, ok: false, text: 'Unknown or disabled MCP server' }
        try {
          return { server, tool, ...formatResult(await this.pool.callTool(record, tool, args ?? {}, undefined, signal)) }
        } catch (error) {
          signal?.throwIfAborted()
          return { server, tool, ok: false, text: redactError(record, error) }
        }
      }),
    )
  }

  async manage(rawInput: unknown, cwd?: string, context: McpHubContext = {}): Promise<Record<string, unknown>> {
    if (context.allowManage === false) throw new Error('Permission denied: MCP Hub management is not allowed')
    const { signal } = context
    signal?.throwIfAborted()
    const parsed = parseManage(rawInput)
    if (parsed._tag === 'None') throw new TypeError('Invalid MCP Hub action or server parameters')
    const { action, id, scope, projectPath, ...config } = parsed.value
    const authorize = context.authorizeProjectPath ?? this.hooks.authorizeProjectPath
    const confirm = context.confirmManage ?? this.hooks.confirmManage
    const root = cwd === undefined ? undefined : normalizeMcpProjectPath(authorize ? await authorize(cwd) : cwd)
    const upsertScope = scope ?? (projectPath ? 'project' : 'global')
    if (scope === 'global' && projectPath) throw new TypeError('Global MCP server must not specify projectPath')
    const scopeError = 'MCP server is outside the authorized project scope'
    if (root && projectPath && mcpProjectPathKey(root) !== mcpProjectPathKey(projectPath)) throw new Error(scopeError)
    const resolvedProjectPath = upsertScope === 'project' ? (root ?? (projectPath && authorize ? await authorize(projectPath) : projectPath)) : undefined
    if (upsertScope === 'project' && !resolvedProjectPath?.trim()) throw new TypeError('Project-scoped MCP server requires an active project path')
    signal?.throwIfAborted()
    if (action === 'list') return { ok: true, action, servers: this.effectiveSummaries(root, await this.computerUseRoute(context, root)) }
    if (!id) throw new TypeError('Missing MCP server id')
    // Management can connect even disabled servers. Only Settings may opt into Computer Use.
    if (id === 'computer-use') throw new Error('Manage Computer Use in Settings')
    const target: McpHubServerTarget = resolvedProjectPath ? { scope: 'project', projectPath: resolvedProjectPath } : scope === 'global' ? { scope } : { projectPath: root }
    const upsert = action === 'add' || action === 'update'
    const mutationTarget = upsert ? { scope: upsertScope, projectPath: resolvedProjectPath } : target
    const existing = this.store.get(id, mutationTarget)
    if (root && existing?.projectPath && mcpProjectPathKey(root) !== mcpProjectPathKey(existing.projectPath)) throw new Error(scopeError)
    if (existing?.transport === 'http' && existing.integration && action !== 'test') throw new Error('Manage this integration in MCP Hub settings.')
    if (confirm && (upsert || action === 'enable')) {
      const input = upsert ? { ...parsed.value, scope: upsertScope, projectPath: resolvedProjectPath } : this.summary(this.requireServer(id, target))
      const approved = await confirm(`${action} MCP server ${id}`, input)
      signal?.throwIfAborted()
      if (approved !== true) throw new Error('MCP server change was not confirmed')
      if (this.store.get(id, mutationTarget) !== existing) throw new Error('MCP server changed during confirmation')
    }
    if (action === 'remove') return { ok: await this.removeServer(id, target), action, id, scope: scope ?? 'auto' }
    if (action === 'enable' || action === 'disable') {
      const server = await this.setEnabled(id, action === 'enable', target)
      return { ok: true, action, server }
    }
    const transport = config.transport ?? (config.url ? 'http' : config.command ? 'stdio' : undefined)
    const result =
      action === 'test'
        ? await this.testServer(id, target, signal)
        : await this.upsertServer(
            {
              id,
              ...config,
              transport,
              scope: upsertScope,
              ...(upsertScope === 'project' ? { projectPath: resolvedProjectPath } : {}),
            },
            signal,
          )
    return { ok: result.ok, action, server: result.server, toolCount: result.tools.length, sampleTools: result.tools.slice(0, 5), error: result.error }
  }

  async close() {
    await this.pool.closeAll()
  }
}

export { mcpHubRecordKey }

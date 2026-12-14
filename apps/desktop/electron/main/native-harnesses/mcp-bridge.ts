import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { isAllowedTabUrl } from 'apex-core/browser/service-support'
import * as Schema from 'effect/Schema'
import { callArgs, describeArgs, manageArgs, searchArgs, type McpHubService } from '../mcp-hub/service'
import type { AcpMcpServerConfig } from './antigravity-acp'
import { delegationArgs, NativeToolError, timeoutSec, type NativeMcpOrchestrator } from './orchestration'
import { isNativeSessionFile, type NativeSessionRecord } from './session-store'

export interface NativeMcpServices {
  orchestrator?: NativeMcpOrchestrator
  mcpHub?: Pick<McpHubService, 'searchTools' | 'describeTools' | 'callTools' | 'listServers' | 'manage'>
  threadHistory?: { read(threadFile: string, options: { offset?: number; limit?: number; query?: string }): unknown }
  git?: {
    status(cwd: string): unknown
    diff(cwd: string, path: string, staged: boolean): unknown
  }
  browser?: {
    listTabs(sessionKey: string): unknown
    readPage(sessionKey: string, params: Record<string, unknown>): unknown
    navigate?(sessionKey: string, params: Record<string, unknown>): unknown
  }
  design?: { listWorkspaces(cwd: string): unknown }
}

export type NativeMcpTenant = Pick<NativeSessionRecord, 'cwd' | 'engine'> & { sessionKey?: string; threadFile?: string; runtimeId?: string; isSubagent?: boolean; isChild?: boolean; permissionMode?: 'full' | 'supervised' }
type TenantScope = NativeMcpTenant
const DEFAULT_WAIT_SEC = 300
// Antigravity's MCP client aborts tool calls after 3 minutes; Codex is configured below with tool_timeout_sec: 900.
const MAX_BLOCKING_WAIT_SEC: Record<NativeMcpTenant['engine'], number> = { 'antigravity-acp': 150, 'codex-app-server': 840 }
const MAX_BODY = 4 * 1024 * 1024
const MAX_TEXT = 64 * 1024
const object = Schema.Record(Schema.String, Schema.Unknown)
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))
const decodeRequest = Schema.decodeUnknownOption(
  Schema.Struct({
    jsonrpc: Schema.Literal('2.0'),
    id: Schema.optional(Schema.Union([Schema.String, Schema.Finite])),
    method: Schema.NonEmptyString,
    params: Schema.optional(object),
  }),
)
const decodeCall = Schema.decodeUnknownOption(Schema.Struct({ name: Schema.NonEmptyString, arguments: Schema.optional(object) }))
const noArgs = Schema.Record(Schema.String, Schema.Never)
const tabId = Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(64)))
const readArgs = Schema.Struct({ tabId, mode: Schema.optional(Schema.Literals(['text', 'interactive'])) })
const navigateArgs = Schema.Struct({ tabId, url: Schema.NonEmptyString.check(Schema.isMaxLength(2048), Schema.makeFilter(isAllowedTabUrl)) })
const diffArgs = Schema.Struct({
  path: Schema.NonEmptyString.check(
    Schema.isMaxLength(4096),
    Schema.makeFilter((path) => !path.includes(':') && !path.includes('\0') && path.split(/[\\/]/).every((part) => part !== '' && part !== '.' && part !== '..')),
  ),
  staged: Schema.optional(Schema.Boolean),
})

type ToolAnnotations = { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean }
const READ_ONLY: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
const SAFE_ACTION: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: false }

function tool<S extends Schema.ConstraintDecoder<unknown>>(
  name: string,
  description: string,
  schema: S,
  run: (args: S['Type']) => unknown,
  annotations: ToolAnnotations = READ_ONLY,
) {
  const decode = Schema.decodeUnknownOption(schema, { onExcessProperty: 'error' })
  const inputSchema = { ...Schema.toJsonSchemaDocument(schema).schema, additionalProperties: false }
  return {
    definition: { name, description, inputSchema, annotations },
    prepare(input: unknown) {
      const args = decode(input)
      return args._tag === 'Some' ? () => run(args.value) : undefined
    },
  }
}

const taskArgs = Schema.Struct({ taskId: Schema.NonEmptyString })
const waitArgs = Schema.Struct({
  taskId: Schema.optional(Schema.NonEmptyString),
  taskIds: Schema.optional(Schema.NonEmptyArray(Schema.NonEmptyString)), timeoutSec,
}).check(Schema.makeFilter(({ taskId, taskIds }) => Boolean(taskId) !== Boolean(taskIds)))

const turnIndex = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const historyArgs = Schema.Struct({
  fromTurn: Schema.optional(turnIndex),
  toTurn: Schema.optional(turnIndex),
  offset: Schema.optional(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))),
  limit: Schema.optional(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(50))),
  query: Schema.optional(Schema.String),
}).check(Schema.makeFilter(({ fromTurn, toTurn, offset, limit }) => (fromTurn === undefined && toTurn === undefined) ||
  (offset === undefined && limit === undefined && fromTurn !== undefined && toTurn !== undefined && fromTurn <= toTurn && toTurn - fromTurn < 50)))

function desktopTools({ git, browser, design, orchestrator, threadHistory, mcpHub }: NativeMcpServices, scope: TenantScope, pendingThread = false) {
  const { cwd } = scope
  const child = scope.isChild || scope.isSubagent
  const tools = []
  if (orchestrator && !child) {
    // A blocking wait must return before the engine's MCP client abandons the call,
    // or the parent loses the taskId while the child keeps running.
    const maxWaitSec = MAX_BLOCKING_WAIT_SEC[scope.engine]
    const boundedWait = (seconds?: number) => Math.min(seconds ?? DEFAULT_WAIT_SEC, maxWaitSec)
    tools.push(tool('apex_orchestrator_capabilities', 'List live providers and models for delegation.', noArgs, () => orchestrator.capabilities(), READ_ONLY))
    tools.push(tool('apex_delegate_task', `Delegate a task. Use wait: false for parallel work. A wait returns after at most ${maxWaitSec}s; if the task is still running, call apex_task_wait with its taskId. Omit role or use a concise task role like Reviewer, Scout, Oracle, or Builder (never "Sub-Agent").`, delegationArgs, (input) => {
      if (!isNativeSessionFile(scope.threadFile)) throw new NativeToolError('Parent thread is not bound yet.')
      return orchestrator.delegate(scope, input.wait === false ? input : { ...input, timeoutSec: boundedWait(input.timeoutSec) })
    }, SAFE_ACTION))
    tools.push(tool('apex_task_wait', `Wait for any task. Supply taskId or taskIds. Returns after at most ${maxWaitSec}s; call again for tasks in stillRunning.`, waitArgs, (args) =>
      orchestrator.wait(args.taskId ? [args.taskId] : [...(args.taskIds ?? [])], boundedWait(args.timeoutSec), scope), READ_ONLY))
    tools.push(tool('apex_task_status', 'Read a delegated task status.', taskArgs, ({ taskId }) => orchestrator.status(taskId, scope), READ_ONLY))
    tools.push(tool('apex_task_cancel', 'Stop a delegated task.', taskArgs, ({ taskId }) => orchestrator.cancel(taskId, scope), SAFE_ACTION))
  }
  // A daemon may cache tools/list before thread/start returns its new session ID.
  if (threadHistory && !child && (scope.threadFile || pendingThread)) {
    tools.push(tool('apex_read_thread', 'Read earlier messages by zero-based index, optionally filtering by text or tool name.', historyArgs, args => {
      if (!scope.threadFile) throw new NativeToolError('Thread history is not ready yet.')
      if (args.fromTurn !== undefined && args.toTurn !== undefined) return threadHistory.read(scope.threadFile, { offset: args.fromTurn, limit: args.toTurn - args.fromTurn + 1, query: args.query })
      return threadHistory.read(scope.threadFile, args)
    }))
  }
  if (mcpHub) {
    tools.push(tool('apex_mcp_search', 'Find tools on enabled global and project MCP Hub servers. Filter by query or server.', searchArgs, args => mcpHub.searchTools({ ...args, projectPath: cwd }), READ_ONLY))
    tools.push(tool('apex_mcp_describe', 'Read input schemas for up to 20 MCP Hub tools.', describeArgs, args => mcpHub.describeTools(args.items, cwd), READ_ONLY))
    tools.push(tool('apex_mcp_call', 'Run up to 16 MCP Hub tools concurrently with their arguments.', callArgs, async args => {
      const results = await mcpHub.callTools(args.calls, cwd)
      const images: Array<{ type: 'image'; data: string; mimeType: string }> = []
      const summary = results.map(({ images: itemImages, ...rest }) => {
        if (itemImages?.length) {
          for (const img of itemImages) images.push({ type: 'image', data: img.data, mimeType: img.mimeType })
          return { ...rest, imageCount: itemImages.length }
        }
        return rest
      })
      if (!images.length) return summary
      let text = JSON.stringify(summary)
      if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT)}\n[truncated]`
      return { __mcpContent: [{ type: 'text' as const, text }, ...images], isError: results.every(item => !item.ok) }
    }, SAFE_ACTION))
    tools.push(tool('apex_mcp_list_servers', 'List configured global and project MCP Hub servers and connection status without credentials.', noArgs, () => mcpHub.listServers(cwd), READ_ONLY))
    if (!child) tools.push(tool('apex_mcp_manage', 'Manage global or project-only MCP servers at user request. Set scope to "project" for project-only servers or "global" for all projects.', manageArgs, args => {
      if (scope.permissionMode === 'supervised') throw new NativeToolError('Manage MCP servers in Settings while supervised.')
      return mcpHub.manage(args, cwd)
    }, SAFE_ACTION))
  }
  if (git) {
    tools.push(tool('apex_git_status', 'Get Git status for this workspace.', noArgs, () => git.status(cwd), READ_ONLY))
    tools.push(tool('apex_git_diff', 'Get a diff for one workspace-relative file.', diffArgs, ({ path, staged }) => git.diff(cwd, path, staged ?? false), READ_ONLY))
  }
  if (browser && (scope.threadFile || scope.sessionKey || pendingThread)) {
    const sessionKey = () => {
      if (!isNativeSessionFile(scope.threadFile)) throw new NativeToolError('Browser session is not bound yet.')
      return scope.threadFile
    }
    tools.push(tool('apex_browser_tabs', 'List browser tabs available to this session.', noArgs, () => browser.listTabs(sessionKey()), READ_ONLY))
    tools.push(tool('apex_browser_read_page', 'Read text or interactive elements from the active or specified tab.', readArgs, (args) => browser.readPage(sessionKey(), args), READ_ONLY))
    const navigate = browser.navigate?.bind(browser)
    if (navigate) tools.push(tool('apex_browser_navigate', 'Navigate the active or specified tab to an HTTP(S) URL.', navigateArgs, (args) => navigate(sessionKey(), args), SAFE_ACTION))
  }
  if (design) tools.push(tool('apex_design_list', 'List Design workspaces for this project.', noArgs, () => design.listWorkspaces(cwd), READ_ONLY))
  return tools
}

type Tenant = { scope: TenantScope; authorization: Buffer; tools: ReturnType<typeof desktopTools>; active: Set<ServerResponse> }

function json(res: ServerResponse, body: unknown, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}

async function readBody(req: IncomingMessage) {
  if (Number(req.headers['content-length']) > MAX_BODY) return undefined
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > MAX_BODY) return undefined
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

type McpContentBlock = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }

function isCustomMcpContent(value: unknown): value is { __mcpContent: McpContentBlock[]; isError?: boolean } {
  return Boolean(value && typeof value === 'object' && '__mcpContent' in value && Array.isArray((value as { __mcpContent?: unknown }).__mcpContent))
}

async function callTool(res: ServerResponse, id: string | number, run: () => unknown, stream: boolean) {
  if (stream) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform' })
    res.flushHeaders()
    const timer = setInterval(() => res.write(': keepalive\n\n'), 10_000)
    timer.unref()
    res.once('close', () => clearInterval(timer))
  }
  let content: McpContentBlock[]
  let isError = false
  try {
    const value = await run()
    if (isCustomMcpContent(value)) {
      content = value.__mcpContent
      isError = Boolean(value.isError)
    } else {
      let text = typeof value === 'string' ? value : JSON.stringify(value ?? null)
      if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT)}\n[truncated]`
      content = [{ type: 'text', text }]
    }
  } catch (error) {
    isError = true
    const text = error instanceof NativeToolError ? error.message : 'Apex could not complete this tool call.'
    content = [{ type: 'text', text }]
  }
  if (res.destroyed) return
  const reply = { jsonrpc: '2.0', id, result: { isError, content } }
  if (stream) res.end(`event: message\ndata: ${JSON.stringify(reply)}\n\n`)
  else json(res, reply)
}

export class ApexNativeMcpBridge {
  private readonly tenants = new Map<string, Tenant>()
  private readonly server = createServer({ headersTimeout: 10_000, requestTimeout: 960_000 }, (req, res) => {
    req.on('error', () => res.destroy())
    res.on('error', () => res.destroy())
    void this.handle(req, res).catch(() => {
      if (res.headersSent || res.destroyed) res.destroy()
      else res.writeHead(500, { connection: 'close' }).end()
    })
  })

  constructor(private readonly services: NativeMcpServices = {}) {}

  async start(): Promise<void> {
    if (this.server.listening) return
    this.server.listen(0, '127.0.0.1')
    await once(this.server, 'listening')
  }

  async close(): Promise<void> {
    this.tenants.clear()
    if (!this.server.listening) return
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve())
      this.server.closeAllConnections()
    })
  }

  bindTenantRuntime(tenantKey: string, runtimeId: string, threadFile?: string) {
    const tenant = this.tenants.get(tenantKey)
    if (!tenant) return
    tenant.scope.runtimeId = runtimeId
    if (threadFile) {
      tenant.scope.threadFile = threadFile
      tenant.scope.sessionKey = threadFile
      tenant.tools = desktopTools(this.services, tenant.scope)
    }
  }

  setPermissionMode(runtimeId: string, mode: 'full' | 'supervised') {
    for (const { scope } of this.tenants.values()) if (scope.runtimeId === runtimeId) scope.permissionMode = mode
  }

  registerTenant(input: TenantScope, pendingThread = false) {
    const scope = { ...input }
    const address = this.server.address()
    if (!address || typeof address === 'string') throw new Error('Start the native MCP bridge before registering tenants')
    const tenantKey = randomUUID()
    const token = randomBytes(24).toString('base64url')
    const authorization = `Bearer ${token}`
    const url = `http://127.0.0.1:${address.port}/mcp/${tenantKey}`
    const active = new Set<ServerResponse>()
    this.tenants.set(tenantKey, { scope, authorization: Buffer.from(authorization), tools: desktopTools(this.services, scope, pendingThread), active })
    return {
      tenantKey,
      token,
      url,
      acpServerConfig: { type: 'http', name: 'apex', url, headers: [{ name: 'Authorization', value: authorization }] } satisfies AcpMcpServerConfig,
      codexMcpConfig: { url, http_headers: { Authorization: authorization }, default_tools_approval_mode: input.permissionMode ? 'prompt' : 'approve', tool_timeout_sec: 900 },
      release: () => {
        this.tenants.delete(tenantKey)
        for (const response of active) response.destroy()
      },
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const tenant = this.tenants.get(req.url?.match(/^\/mcp\/([^/?]+)$/)?.[1] ?? '')
    const authorization = Buffer.from(req.headers.authorization ?? '')
    if (!tenant || authorization.length !== tenant.authorization.length || !timingSafeEqual(authorization, tenant.authorization)) {
      res.writeHead(401, { 'www-authenticate': 'Bearer' }).end()
      return
    }
    if (req.headers.origin && req.headers.origin !== `http://127.0.0.1:${req.socket.localPort}`) return res.writeHead(403).end()
    if (req.method === 'DELETE') return res.writeHead(200).end()
    if (req.method !== 'POST') return res.writeHead(405, { allow: 'POST, DELETE' }).end()
    tenant.active.add(res)
    res.once('close', () => tenant.active.delete(res))
    const body = await readBody(req)
    if (res.destroyed) return
    if (body === undefined) {
      // Discard the remaining upload without buffering or resetting the socket before the 413 arrives.
      req.resume()
      return res.writeHead(413).end()
    }
    const parsed = decodeJson(body)
    if (parsed._tag === 'None') return json(res, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400)
    const request = decodeRequest(parsed.value)
    if (request._tag === 'None') return json(res, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } }, 400)
    const { method, id, params } = request.value
    // Includes notifications/initialized. Notifications must never invoke a tool.
    if (id === undefined) return res.writeHead(202).end()
    const reply = { jsonrpc: '2.0', id }
    switch (method) {
      case 'initialize':
        return json(res, { ...reply, result: { protocolVersion: '2025-06-18', serverInfo: { name: 'apex', version: '1.0.0' }, capabilities: { tools: { listChanged: false } } } })
      case 'ping':
        return json(res, { ...reply, result: {} })
      case 'tools/list':
        return json(res, { ...reply, result: { tools: tenant.tools.map(({ definition }) => definition) } })
      case 'tools/call': {
        const call = decodeCall(params)
        if (call._tag === 'Some') {
          const entry = tenant.tools.find(({ definition }) => definition.name === call.value.name)
          const run = entry?.prepare(call.value.arguments ?? {})
          if (run) return callTool(res, id, run, req.headers.accept?.includes('text/event-stream') ?? false)
        }
        return json(res, { ...reply, error: { code: -32602, message: 'Unknown tool or invalid arguments' } })
      }
      default:
        return json(res, { ...reply, error: { code: -32601, message: 'Method not found' } })
    }
  }
}

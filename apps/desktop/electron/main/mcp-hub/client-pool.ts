import { spawn } from 'node:child_process'
import type { McpIntegrationInput } from 'apex-core/types/api'
import * as S from 'effect/Schema'
import { assign, createActor, setup, waitFor, type ActorRefFrom } from 'xstate'
import { safeChildEnvironment } from '../process-utils'
import { integrationHeaders, prepareIntegration, validateIntegration, type IntegrationAuth } from './integrations'
import { mcpHubRecordKey, redactError, serverFingerprint, type ToolCatalog, type McpHubServerRecord } from './store'

const MAX_BYTES = 8 * 1024 * 1024
const TIMEOUT = 30_000
const version = '2025-03-26'
const rpc = S.Struct({
  jsonrpc: S.Literal('2.0'),
  id: S.optional(S.Union([S.Finite, S.String, S.Null])),
  result: S.optional(S.Unknown),
  error: S.optional(S.Struct({ message: S.String })),
})
const decode = S.decodeUnknownOption(S.fromJsonString(rpc))
const object = S.Record(S.String, S.Unknown)
const handshake = S.decodeUnknownOption(
  S.Struct({
    protocolVersion: S.optional(S.NonEmptyString),
    capabilities: S.optional(object),
    serverInfo: S.optional(S.Struct({ name: S.NonEmptyString, version: S.String })),
  }),
)
const tool = S.Struct({ name: S.NonEmptyString, description: S.optional(S.String), inputSchema: S.optional(object), annotations: S.optional(S.Struct({ readOnlyHint: S.optional(S.Boolean) })) })
const block = S.Union([
  S.Struct({ type: S.optional(S.Literal('text')), text: S.String }),
  S.Struct({ type: S.Literal('image'), data: S.NonEmptyString, mimeType: S.NonEmptyString }),
  object.check(S.makeFilter((value) => S.is(S.NonEmptyString)(value.type) && value.type !== 'text' && value.type !== 'image')),
])
const callResult = S.Struct({
  content: S.optional(S.Array(block)),
  structuredContent: S.optional(object),
  isError: S.optional(S.Boolean),
  text: S.optional(S.String),
}).check(S.makeFilter((value) => value.content !== undefined || value.structuredContent !== undefined || value.text !== undefined))
const callResponse = S.decodeUnknownOption(callResult)
export type McpCallResult = typeof callResult.Type
const page = S.decodeUnknownOption(S.Struct({ tools: S.Array(tool), nextCursor: S.optional(S.NullOr(S.String)) }))
export type McpHubTool = typeof tool.Type
export interface McpHubClient {
  request(method: string, params: Record<string, unknown>, timeoutMs?: number, signal?: AbortSignal): Promise<unknown>
  notify(method: string): Promise<void> | void
  close(): Promise<void> | void
}

class RpcError extends Error {}
function result(frame: typeof rpc.Type) {
  if (frame.error) throw new RpcError(frame.error.message)
  if (frame.result === undefined) throw new Error('Missing MCP result')
  return frame.result
}

function stdioClient(record: Extract<McpHubServerRecord, { transport: 'stdio' }>, onFailure: (error: Error) => void): McpHubClient {
  const child = spawn(record.command, record.args ?? [], {
    shell: false,
    windowsHide: true,
    cwd: record.cwd,
    env: safeChildEnvironment(record.env),
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  const pending = new Map<number, (error?: Error, frame?: typeof rpc.Type) => void>()
  let buffer = ''
  let sequence = 0
  let closed: Error | undefined
  function stop(error: Error) {
    if (closed) return
    closed = error
    onFailure(error)
    for (const finish of pending.values()) finish(error)
    child.stdin.destroy()
    if (child.exitCode === null && child.signalCode === null) {
      child.kill()
      const timer = setTimeout(() => child.kill('SIGKILL'), 1500)
      timer.unref()
      child.once('close', () => clearTimeout(timer))
    }
  }
  child.on('error', stop)
  child.stdin.on('error', stop)
  child.stdout.on('error', stop)
  const exited = (code: number | null) => stop(new Error(`MCP process exited (${code})`))
  child.once('exit', exited)
  child.once('close', exited)
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    buffer += chunk
    if (Buffer.byteLength(buffer) > MAX_BYTES) return stop(new Error('MCP response too large'))
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.trim()) continue
      const frame = decode(line)
      if (frame._tag === 'None') return stop(new Error('Invalid MCP response'))
      if (typeof frame.value.id === 'number') pending.get(frame.value.id)?.(undefined, frame.value)
    }
  })
  return {
    request(method, params, timeoutMs = TIMEOUT, signal) {
      return new Promise((resolve, reject) => {
        signal?.throwIfAborted()
        if (closed) return reject(closed)
        const id = ++sequence
        const line = JSON.stringify({ jsonrpc: '2.0', id, method, params })
        const timer = setTimeout(() => finish(new Error(`MCP ${method} timed out`)), timeoutMs)
        function cancel() {
          finish(signal?.reason)
          if (!closed) child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id } })}\n`)
        }
        signal?.addEventListener('abort', cancel, { once: true })
        function finish(error?: Error, frame?: typeof rpc.Type) {
          signal?.removeEventListener('abort', cancel)
          clearTimeout(timer)
          pending.delete(id)
          if (!frame) return reject(error)
          try {
            resolve(result(frame))
          } catch (cause) {
            reject(cause)
          }
        }
        pending.set(id, finish)
        child.stdin.write(`${line}\n`)
      })
    },
    notify(method) {
      if (closed) throw closed
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`)
    },
    close: () => stop(new Error('MCP client closed')),
  }
}

async function readResponse(response: Response, id: number) {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Empty MCP response')
  const sse = response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')
  const decoder = new TextDecoder()
  let buffer = ''
  let size = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      size += value?.length ?? 0
      if (size > MAX_BYTES) throw new Error('MCP response too large')
      buffer += decoder.decode(value, { stream: !done })
      if (sse) {
        const events = buffer.split(/\r?\n\r?\n/)
        buffer = done ? '' : (events.pop() ?? '')
        for (const event of events) {
          const data = event
            .split(/\r?\n/)
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trimStart())
            .join('\n')
          if (!data) continue
          const frame = decode(data)
          if (frame._tag === 'Some' && frame.value.id === id) return result(frame.value)
        }
      }
      if (done) {
        const frame = decode(buffer)
        if (frame._tag === 'Some' && frame.value.id === id) return result(frame.value)
        throw new Error('Missing matching MCP response')
      }
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

function httpClient(record: Extract<McpHubServerRecord, { transport: 'http' }>, auth?: IntegrationAuth): McpHubClient {
  validateIntegration(record)
  const credentials = record.integration ? integrationHeaders(record.integration, auth) : record.headers
  let session: string | null = null
  let sequence = 0
  const controller = new AbortController()
  function headers() {
    const values = new Headers(credentials)
    values.set('content-type', 'application/json')
    values.set('accept', 'application/json, text/event-stream')
    values.set('mcp-protocol-version', version)
    if (session) values.set('mcp-session-id', session)
    return values
  }
  async function post(method: string, params?: Record<string, unknown>, timeoutMs = TIMEOUT, signal?: AbortSignal) {
    const id = params ? ++sequence : undefined
    const response = await fetch(record.url, {
      method: 'POST',
      headers: headers(),
      redirect: 'error',
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]),
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error(record.integration ? `MCP HTTP ${response.status}` : `MCP HTTP ${response.status} ${response.statusText}`)
    }
    session = response.headers.get('mcp-session-id') ?? session
    if (id === undefined) return response.body?.cancel()
    if (!record.integration) return readResponse(response, id)
    try {
      const payload = await readResponse(response, id)
      const serialized = JSON.stringify(payload)
      if (Object.values(credentials ?? {}).some((value) => serialized.includes(value.replace(/^Bearer /, '')))) throw new Error('Credential in response')
      return payload
    } catch {
      throw new RpcError('Integration returned an invalid or unsuccessful response.')
    }
  }
  return {
    request: post,
    notify: async (method) => {
      await post(method)
    },
    async close() {
      controller.abort()
      if (session)
        await fetch(record.url, { method: 'DELETE', headers: headers(), redirect: 'error', signal: AbortSignal.timeout(2000) })
          .then((r) => r.body?.cancel())
          .catch(() => {})
    },
  }
}

async function initialize(client: McpHubClient) {
  const initialized = handshake(await client.request('initialize', { protocolVersion: version, capabilities: {}, clientInfo: { name: 'apex-mcp-hub', version: '1.0.0' } }))
  if (initialized._tag === 'None') throw new Error('Invalid MCP initialize response')
  await client.notify('notifications/initialized')
  const tools: McpHubTool[] = []
  let cursor: string | undefined
  do {
    const response = page(await client.request('tools/list', cursor ? { cursor } : {}))
    if (response._tag === 'None') throw new Error('Invalid MCP tools/list response')
    tools.push(...response.value.tools)
    const next = response.value.nextCursor
    if (next && (next === cursor || tools.length > 10000 || !response.value.tools.length)) throw new Error('Invalid MCP pagination')
    cursor = next ?? undefined
  } while (cursor)
  return tools
}

type ConnectionEvent = { type: 'connect' } | { type: 'ready'; tools: McpHubTool[] } | { type: 'fail'; message: string } | { type: 'close' }
const connection = setup({
  types: {} as { events: ConnectionEvent; context: { tools: McpHubTool[]; lastError?: string; retryAt: number } },
}).createMachine({
  initial: 'disconnected',
  context: { tools: [], retryAt: 0 },
  on: { close: '.closed' },
  states: {
    disconnected: { on: { connect: 'connecting' } },
    connecting: {
      on: {
        ready: { target: 'connected', actions: assign({ tools: ({ event }) => event.tools }) },
        fail: { target: 'failed', actions: assign({ lastError: ({ event }) => event.message, retryAt: () => Date.now() + 5000 }) },
      },
    },
    connected: { on: { fail: { target: 'failed', actions: assign({ tools: [], lastError: ({ event }) => event.message }) } } },
    failed: {},
    closed: { type: 'final' },
  },
})

interface Entry {
  actor: ActorRefFrom<typeof connection>
  fingerprint: string
  idleTimer?: NodeJS.Timeout
  waiters: number
  client?: McpHubClient
}

export class McpHubClientPool {
  private readonly servers = new Map<string, Entry>()
  private catalog: ToolCatalog = new Map()
  private changed?: () => void

  attachCatalog(catalog: ToolCatalog, changed: () => void) {
    this.catalog = catalog
    this.changed = changed
  }

  constructor(private readonly options: { idleTimeoutMs?: number; createClient?: (record: McpHubServerRecord) => McpHubClient; auth?: IntegrationAuth } = {}) {}

  async activate(input: McpIntegrationInput, save: (record: Extract<McpHubServerRecord, { transport: 'http' }>) => void) {
    if (!this.options.auth) throw new Error('Secure integration storage unavailable.')
    const record = await prepareIntegration(input, this.options.auth)
    // Keep the previous connection live until discovery and atomic persistence both succeed.
    const candidate = new McpHubClientPool(this.options)
    const key = mcpHubRecordKey(record.id, 'global')
    try {
      const tools = await candidate.connect(record)
      const entry = candidate.servers.get(key)
      if (!entry) throw new Error('MCP client disconnected')
      save(record)
      void this.disconnect(key).catch(() => {})
      candidate.servers.delete(key)
      this.servers.set(key, entry)
      this.catalog.set(key, { fingerprint: entry.fingerprint, tools })
      return { record, tools }
    } finally {
      await candidate.closeAll()
    }
  }

  getState(keyOrRecord: string | McpHubServerRecord | Pick<McpHubServerRecord, 'id' | 'scope' | 'projectPath'>) {
    const key = typeof keyOrRecord === 'string' ? keyOrRecord : mcpHubRecordKey(keyOrRecord.id, keyOrRecord.scope, keyOrRecord.projectPath)
    const fingerprint = typeof keyOrRecord !== 'string' && 'transport' in keyOrRecord ? serverFingerprint(keyOrRecord) : undefined
    const entry = this.servers.get(key)
    const snapshot = fingerprint && entry?.fingerprint !== fingerprint ? undefined : entry?.actor.getSnapshot()
    const cached = this.catalog.get(key)
    const cachedToolCount = fingerprint && cached?.fingerprint !== fingerprint ? undefined : cached?.tools.length
    const status = snapshot?.matches('failed') ? 'error' : snapshot?.matches('connected') ? 'connected' : 'idle'
    return { status, cachedToolCount, toolCount: snapshot?.context.tools.length ?? 0, lastError: snapshot?.context.lastError } as const
  }

  private fail(entry: Entry, record: McpHubServerRecord, error: unknown) {
    const state = entry.actor.getSnapshot()
    if (!state.matches('connecting') && !state.matches('connected')) return
    clearTimeout(entry.idleTimer)
    entry.actor.send({ type: 'fail', message: redactError(record, error) })
    const client = entry.client
    entry.client = undefined
    this.changed?.()
    void Promise.resolve()
      .then(() => client?.close())
      .catch(() => {})
  }

  private async open(record: McpHubServerRecord, entry: Entry, closing: Promise<void>) {
    const fail = (error: unknown) => this.fail(entry, record, error)
    try {
      await closing
      if (!entry.actor.getSnapshot().matches('connecting')) return
      const client = this.options.createClient?.(record) ?? (record.transport === 'stdio' ? stdioClient(record, fail) : httpClient(record, this.options.auth))
      entry.client = client
      const discovered = await initialize(client)
      const tools = record.transport === 'http' && record.integration?.readOnly ? discovered.filter((item) => item.annotations?.readOnlyHint !== false) : discovered
      if (!entry.actor.getSnapshot().matches('connecting')) return
      this.catalog.set(mcpHubRecordKey(record.id, record.scope, record.projectPath), { fingerprint: entry.fingerprint, tools })
      entry.actor.send({ type: 'ready', tools })
      this.changed?.()
    } catch (error) {
      fail(error)
    }
  }

  async connect(record: McpHubServerRecord, forceRefresh = false, signal?: AbortSignal) {
    signal?.throwIfAborted()
    if (!record.enabled) throw new Error('MCP server disabled')
    const key = mcpHubRecordKey(record.id, record.scope, record.projectPath)
    const fingerprint = serverFingerprint(record)
    let entry = this.servers.get(key)
    const current = entry?.actor.getSnapshot()
    if (!entry || entry.fingerprint !== fingerprint || forceRefresh || (current?.matches('failed') && current.context.retryAt <= Date.now())) {
      const closing = this.disconnect(key)
      entry = { fingerprint, actor: createActor(connection).start(), waiters: 0 }
      entry.actor.send({ type: 'connect' })
      this.servers.set(key, entry)
      void this.open(record, entry, closing)
    }
    clearTimeout(entry.idleTimer)
    entry.waiters++
    try {
      const state = await waitFor(entry.actor, (snapshot) => !snapshot.matches('connecting'), { signal })
      signal?.throwIfAborted()
      if (!state.matches('connected')) throw new Error(state.context.lastError ?? 'MCP client disconnected')
      return state.context.tools
    } finally {
      this.release(record, key, entry)
      if (!entry.waiters && signal?.aborted && entry.actor.getSnapshot().matches('connecting')) await this.disconnect(key)
    }
  }

  private release(record: McpHubServerRecord, key: string, entry: Entry) {
    if (--entry.waiters || record.transport !== 'stdio' || !entry.actor.getSnapshot().matches('connected')) return
    entry.idleTimer = setTimeout(() => {
      if (entry.waiters || this.servers.get(key) !== entry) return
      void this.disconnect(key).catch(() => {})
      this.changed?.()
    }, this.options.idleTimeoutMs ?? 300_000)
    entry.idleTimer.unref()
  }

  async disconnect(keyOrRecord: string | Pick<McpHubServerRecord, 'id' | 'scope' | 'projectPath'>) {
    const key = typeof keyOrRecord === 'string' ? keyOrRecord : mcpHubRecordKey(keyOrRecord.id, keyOrRecord.scope, keyOrRecord.projectPath)
    const entry = this.servers.get(key)
    clearTimeout(entry?.idleTimer)
    this.servers.delete(key)
    entry?.actor.send({ type: 'close' })
    await entry?.client?.close()
  }

  async listTools(record: McpHubServerRecord, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const cached = this.catalog.get(mcpHubRecordKey(record.id, record.scope, record.projectPath))
    if (record.enabled && cached?.fingerprint === serverFingerprint(record)) return cached.tools
    return this.connect(record, false, signal)
  }

  async callTool(record: McpHubServerRecord, toolName: string, args: Record<string, unknown>, timeoutMs = TIMEOUT, signal?: AbortSignal) {
    const key = mcpHubRecordKey(record.id, record.scope, record.projectPath)
    const ready = this.connect(record, false, signal)
    const entry = this.servers.get(key)
    const tools = await ready
    signal?.throwIfAborted()
    if (!entry?.client || entry !== this.servers.get(key)) throw new Error('MCP client disconnected')
    const selected = tools.find((tool) => tool.name === toolName)
    if (!selected) throw new Error('Unknown MCP tool')
    if (record.transport === 'http' && record.integration?.id === 'github' && !record.integration.readOnly && !selected.annotations?.readOnlyHint) {
      const approved = await this.options.auth?.confirmGithubWrite(toolName, args)
      signal?.throwIfAborted()
      if (!approved || entry !== this.servers.get(key)) throw new Error('GitHub action not approved or connection changed.')
    }
    clearTimeout(entry.idleTimer)
    entry.waiters++
    try {
      const response = callResponse(await entry.client.request('tools/call', { name: toolName, arguments: args }, timeoutMs, signal))
      if (response._tag === 'None') throw new Error('Invalid MCP tools/call response')
      return response.value
    } catch (error) {
      if (!signal?.aborted && !(error instanceof RpcError)) this.fail(entry, record, error)
      throw error
    } finally {
      this.release(record, key, entry)
    }
  }

  async closeAll() {
    await Promise.all([...this.servers.keys()].map((id) => this.disconnect(id)))
  }
}

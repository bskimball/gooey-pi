import { spawn } from 'node:child_process'
import * as S from 'effect/Schema'
import { safeChildEnvironment } from '../process-utils'
import { mcpHubRecordKey, redactError, type McpHubServerRecord } from './store'

const MAX_BYTES = 8 * 1024 * 1024
const TIMEOUT = 30_000
const version = '2025-03-26'
const rpc = S.Struct({
  jsonrpc: S.Literal('2.0'), id: S.optional(S.Union([S.Finite, S.String, S.Null])),
  result: S.optional(S.Unknown), error: S.optional(S.Struct({ message: S.String })),
})
const decode = S.decodeUnknownOption(S.fromJsonString(rpc))
const tool = S.Struct({ name: S.NonEmptyString, description: S.optional(S.String), inputSchema: S.optional(S.Unknown) })
const page = S.decodeUnknownOption(S.Struct({ tools: S.Array(tool), nextCursor: S.optional(S.NullOr(S.String)) }))
export type McpHubTool = typeof tool.Type
export interface McpHubClient {
  request(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<unknown>
  notify(method: string): Promise<void> | void
  close(): Promise<void> | void
}

function result(frame: typeof rpc.Type) {
  if (frame.error) throw new Error(frame.error.message)
  if (frame.result === undefined) throw new Error('Missing MCP result')
  return frame.result
}

function stdioClient(record: Extract<McpHubServerRecord, { transport: 'stdio' }>): McpHubClient {
  const child = spawn(record.command, record.args ?? [], {
    shell: false, windowsHide: true, cwd: record.cwd, env: safeChildEnvironment(record.env), stdio: ['pipe', 'pipe', 'ignore'],
  })
  const pending = new Map<number, (error?: Error, frame?: typeof rpc.Type) => void>()
  let buffer = ''
  let sequence = 0
  let closed: Error | undefined
  function stop(error: Error) {
    if (closed) return
    closed = error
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
  child.once('close', code => stop(new Error(`MCP process exited (${code})`)))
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
    request(method, params, timeoutMs = TIMEOUT) {
      return new Promise((resolve, reject) => {
        if (closed) return reject(closed)
        const id = ++sequence
        const line = JSON.stringify({ jsonrpc: '2.0', id, method, params })
        const timer = setTimeout(() => finish(new Error(`MCP ${method} timed out`)), timeoutMs)
        function finish(error?: Error, frame?: typeof rpc.Type) {
          clearTimeout(timer)
          pending.delete(id)
          if (!frame) return reject(error)
          try { resolve(result(frame)) } catch (cause) { reject(cause) }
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
        buffer = done ? '' : events.pop() ?? ''
        for (const event of events) {
          const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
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

function httpClient(record: Extract<McpHubServerRecord, { transport: 'http' }>): McpHubClient {
  let session: string | null = null
  let sequence = 0
  const controller = new AbortController()
  function headers() {
    const values = new Headers(record.headers)
    values.set('content-type', 'application/json')
    values.set('accept', 'application/json, text/event-stream')
    values.set('mcp-protocol-version', version)
    if (session) values.set('mcp-session-id', session)
    return values
  }
  async function post(method: string, params?: Record<string, unknown>, timeoutMs = TIMEOUT) {
    const id = params ? ++sequence : undefined
    const response = await fetch(record.url, {
      method: 'POST', headers: headers(), redirect: 'error', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]),
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error(`MCP HTTP ${response.status} ${response.statusText}`)
    }
    session = response.headers.get('mcp-session-id') ?? session
    if (id === undefined) return response.body?.cancel()
    return readResponse(response, id)
  }
  return {
    request: post, notify: async method => { await post(method) },
    async close() {
      controller.abort()
      if (session) await fetch(record.url, { method: 'DELETE', headers: headers(), redirect: 'error', signal: AbortSignal.timeout(2000) }).then(r => r.body?.cancel()).catch(() => {})
    },
  }
}

async function initialize(client: McpHubClient) {
  await client.request('initialize', { protocolVersion: version, capabilities: {}, clientInfo: { name: 'apex-mcp-hub', version: '1.0.0' } })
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

interface ConnectedServer {
  client?: McpHubClient
  ready: Promise<McpHubTool[]>
  tools?: McpHubTool[]
  lastError?: string
}

export class McpHubClientPool {
  private readonly servers = new Map<string, ConnectedServer>()
  constructor(private readonly options: { createClient?: (record: McpHubServerRecord) => McpHubClient } = {}) {}

  getState(keyOrRecord: string | Pick<McpHubServerRecord, 'id' | 'scope' | 'projectPath'>) {
    const key = typeof keyOrRecord === 'string' ? keyOrRecord : mcpHubRecordKey(keyOrRecord.id, keyOrRecord.scope, keyOrRecord.projectPath)
    const entry = this.servers.get(key)
    const status = entry?.lastError ? 'error' : entry?.tools ? 'connected' : 'idle'
    return { status, toolCount: entry?.tools?.length ?? 0, lastError: entry?.lastError } as const
  }

  async connect(record: McpHubServerRecord, forceRefresh = false) {
    if (!record.enabled) throw new Error('MCP server disabled')
    const key = mcpHubRecordKey(record.id, record.scope, record.projectPath)
    const current = this.servers.get(key)
    if (!forceRefresh && current && !current.lastError) return current.ready
    const closing = this.disconnect(key)
    const entry: ConnectedServer = { ready: closing.then(async () => {
      if (this.servers.get(key) !== entry) throw new Error('MCP client disconnected')
      try {
        const client = this.options.createClient?.(record) ?? (record.transport === 'stdio' ? stdioClient(record) : httpClient(record))
        entry.client = client
        entry.tools = await initialize(client)
        return entry.tools
      } catch (error) {
        entry.lastError = redactError(record, error)
        if (this.servers.get(key) === entry) await entry.client?.close()
        throw new Error(entry.lastError)
      }
    }) }
    this.servers.set(key, entry)
    return entry.ready
  }

  async disconnect(keyOrRecord: string | Pick<McpHubServerRecord, 'id' | 'scope' | 'projectPath'>) {
    const key = typeof keyOrRecord === 'string' ? keyOrRecord : mcpHubRecordKey(keyOrRecord.id, keyOrRecord.scope, keyOrRecord.projectPath)
    const entry = this.servers.get(key)
    this.servers.delete(key)
    if (entry && !entry.lastError) await entry.client?.close()
  }

  listTools(record: McpHubServerRecord) { return this.connect(record) }

  async callTool(record: McpHubServerRecord, toolName: string, args: Record<string, unknown>, timeoutMs = TIMEOUT) {
    const key = mcpHubRecordKey(record.id, record.scope, record.projectPath)
    const ready = this.connect(record)
    const entry = this.servers.get(key)
    const tools = await ready
    if (!entry?.client || entry !== this.servers.get(key)) throw new Error('MCP client disconnected')
    if (!tools.some(tool => tool.name === toolName)) throw new Error('Unknown MCP tool')
    return entry.client.request('tools/call', { name: toolName, arguments: args }, timeoutMs)
  }

  async closeAll() { await Promise.all([...this.servers.keys()].map(id => this.disconnect(id))) }
}

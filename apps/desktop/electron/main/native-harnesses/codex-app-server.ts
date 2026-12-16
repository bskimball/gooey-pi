import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { waitFor } from 'xstate'
import * as S from 'effect/Schema'
import { StrictJsonlDecoder } from 'apex-core/jsonl'
import { RPC_WRITE_FRAME_LIMIT_BYTES } from 'apex-core/jsonl-limits'
import type { ApexEventEnvelope, ApexServiceTier, RuntimeInfo, TranscriptMessage } from 'apex-core/types/api'
import { createCodexDaemon } from './codexDaemonMachine'
import { startPromptPrediction } from './prompt-prediction'
import type { NativeComputerUse } from '../mcp-hub/service'
import {
  codexFailure,
  decodeFrame,
  decodeInitialize,
  decodeModelList,
  decodePermissions,
  decodeSteer,
  decodeThread,
  decodeTurn,
  decodeUnsubscribe,
  isApproval,
  isResolved,
  isTurn,
  isTurnError,
  mapCodexModelsToCatalog,
  thinkingLevel,
  translateCodexNotification,
} from './codex-protocol'

export function resolveCodexExecutable(configuredPath?: string): string {
  const override = configuredPath?.trim() || process.env.CODEX_BINARY?.trim()
  const name = process.platform === 'win32' ? 'codex.exe' : 'codex'
  const dirs = [
    ...(process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, 'Programs', 'OpenAI', 'Codex', 'bin')] : []),
    join(homedir(), '.codex', 'packages', 'standalone', 'current', 'bin'),
    ...(process.env.PATH ?? '').split(delimiter).filter(Boolean),
  ]
  const candidates = override ? [override] : dirs.map((dir) => join(dir, name))
  for (const path of candidates) {
    try {
      accessSync(path, constants.X_OK)
      if (statSync(path).isFile()) return resolve(path)
    } catch {
      /* Continue searching the executable locations. */
    }
  }
  throw new Error('Codex executable not found. Configure a path or set CODEX_BINARY.')
}

interface Child extends Pick<ChildProcessWithoutNullStreams, 'stdin' | 'stdout' | 'stderr' | 'kill'> {
  once(event: 'error', listener: (error: Error) => void): void
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): void
}
interface ClientOptions {
  executable?: string
  version?: string
  spawn?: (executable: string, args: string[], options: { stdio: ['pipe', 'pipe', 'pipe']; windowsHide: true }) => Child
  onEvent: (event: ApexEventEnvelope) => void
  approvalPolicy?: 'never' | 'on-request'
  sandbox?: 'read-only' | 'workspace-write' | 'danger-full-access'
  backgroundCompaction?: () => boolean
  backoffMs?: number
  timeoutMs?: number
}

export interface CodexMcpServerConfig {
  url: string
  http_headers?: Record<string, string>
}

export interface ThreadOptions {
  permissionMode?: 'full' | 'supervised'
  cwd: string
  threadSource?: 'user' | 'subagent'
  ephemeral?: boolean
  promptPredictions?: () => boolean
  developerInstructions?: string
  parentTurnId?: string
  model?: string
  thinking?: string
  fast?: boolean
  threadId?: string
  mcpServers?: Record<string, CodexMcpServerConfig>
}

interface Thread {
  runtime: RuntimeInfo
  promptPredictions?: () => boolean
  prediction?: ReturnType<typeof startPromptPrediction>
  approvalPolicyOverride?: 'never' | 'on-request'
  parentTurnId?: string
  mcpServers?: Record<string, CodexMcpServerConfig>
  turnId?: string
  lastCompleted?: string
  reportedError?: { turnId: string; failure: ReturnType<typeof codexFailure> }
  outputs: Map<string, string>
  sequence: number
}

type RpcId = string | number
type RpcObject = Record<string, unknown>
interface Pending {
  resolve: (result: RpcObject) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}
const tier = S.NullOr(S.Literals(['auto', 'default', 'priority', 'scale', 'flex']))
const isTier = S.is(tier)
const decodeCommand = S.decodeUnknownSync(
  S.Union([
    S.Struct({
      type: S.Literals(['prompt', 'steer']),
      message: S.String,
      streamingBehavior: S.optional(S.String),
      images: S.optional(S.Array(S.Struct({ data: S.NonEmptyString, mimeType: S.NonEmptyString }))),
    }),
    S.Struct({ type: S.Literals(['abort', 'compact']) }),
    S.Struct({ type: S.Literal('set_permission_mode'), mode: S.Literals(['full', 'supervised']) }),
    S.Struct({ type: S.Literal('set_model'), modelId: S.NonEmptyString, provider: S.optional(S.String) }),
    S.Struct({ type: S.Literal('set_thinking_level'), level: S.NonEmptyString }),
    S.Struct({ type: S.Literal('set_service_tier'), serviceTier: tier }),
    S.Struct({ type: S.Literal('extension_ui_response'), id: S.NonEmptyString, value: S.optional(S.String), confirmed: S.optional(S.Boolean), cancelled: S.optional(S.Boolean) }),
  ]),
)
const decodeQuestions = S.decodeUnknownOption(S.NonEmptyArray(S.Struct({
  id: S.NonEmptyString, question: S.optional(S.String), header: S.optional(S.String),
  options: S.optional(S.NullOr(S.Array(S.Struct({ label: S.NonEmptyString })))),
})))
const isUsage = S.is(S.Struct({ contextUsage: S.Struct({ tokens: S.Int, percent: S.Number, contextWindow: S.Int }) }))
const isPartial = S.is(S.Struct({ toolCallId: S.String, partialResult: S.Struct({ content: S.Array(S.Struct({ text: S.String })) }) }))
const isItem = S.is(S.Struct({ item: S.Struct({ id: S.String }) }))

function modelInfo(model: string) {
  const id = model.replace(/^codex\//, '')
  return { provider: 'codex', id, name: id }
}

function wireTier(value: ApexServiceTier | undefined) {
  return value === 'default' || value === 'auto' ? null : value
}

export function normalizeCodexRuntimeCwd(
  requestedCwd: string,
  reportedCwd = requestedCwd,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === 'win32' && resolve(requestedCwd).toLowerCase() === resolve(reportedCwd).toLowerCase()) {
    return requestedCwd
  }
  return reportedCwd
}

const threadSummary = S.Struct({
  threadSource: S.optional(S.NullOr(S.String)),
  source: S.optional(S.Unknown),
  id: S.NonEmptyString, cwd: S.optional(S.String), title: S.optional(S.String), preview: S.optional(S.String),
  createdAt: S.optional(S.Finite), updatedAt: S.optional(S.Finite), model: S.optional(S.String),
})
function isSubagentThreadSummary(row: typeof threadSummary.Type): boolean {
  if (row.threadSource === 'subagent') return true
  if (typeof row.source === 'string' && row.source.toLowerCase() === 'subagent') return true
  if (row.source && typeof row.source === 'object' && ('subAgent' in row.source || 'subagent' in row.source)) return true
  return false
}
const decodeSummary = S.decodeUnknownOption(threadSummary)
const readOnlyApex = new Set(['apex_read_thread', 'apex_mcp_list', 'apex_mcp_list_servers', 'apex_mcp_search', 'apex_mcp_describe', 'apex_task_status', 'apex_task_wait'])
const decodeMetadata = S.decodeUnknownSync(S.Struct({ thread: threadSummary }))
const decodeThreadPage = S.decodeUnknownSync(S.Struct({ data: S.Array(S.Unknown), nextCursor: S.optional(S.NullOr(S.String)) }))
const decodeHistory = S.decodeUnknownSync(S.Struct({ thread: S.Struct({
  id: S.optional(S.String), cwd: S.optional(S.String),
  turns: S.Array(S.Struct({ items: S.Array(S.Unknown) })),
}) }))
const isUser = S.is(S.Struct({ type: S.Literal('userMessage'), content: S.Array(S.Unknown) }))
const isText = S.is(S.Struct({ type: S.Literal('text'), text: S.String }))
const isAgent = S.is(S.Struct({ type: S.Literal('agentMessage'), text: S.String }))
const isReasoning = S.is(S.Struct({ type: S.Literal('reasoning'), summary: S.optional(S.Array(S.String)), content: S.optional(S.Array(S.String)) }))
const isIdentified = S.is(S.Struct({ id: S.NonEmptyString }))
const decodeToolResult = S.decodeUnknownSync(S.Struct({ content: S.Array(S.Struct({ text: S.String })) }))

function historyMessage(threadId: string, item: unknown, index: number): TranscriptMessage[] {
  const id = isIdentified(item) ? item.id : `${threadId}:${index}`
  if (isUser(item)) {
    const parts = item.content.filter(isText).map(({ text }) => ({ type: 'text' as const, text }))
    return parts.length ? [{ id, role: 'user', parts }] : []
  }
  if (isAgent(item)) return [{ id, role: 'assistant', parts: [{ type: 'text', text: item.text }] }]
  if (isReasoning(item)) {
    const text = item.summary?.join('\n') || item.content?.join('\n')
    return text ? [{ id, role: 'assistant', parts: [{ type: 'thinking', text }] }] : []
  }
  const params = { threadId, turnId: `${index}`, item }
  const [start] = translateCodexNotification({ method: 'item/started', params })
  const [end] = translateCodexNotification({ method: 'item/completed', params })
  if (!start || !end || typeof start.toolName !== 'string') return []
  const result = decodeToolResult(end.result)
  const name = start.toolName
  return [
    { id, role: 'assistant', parts: [{ type: 'toolCall', id, name, args: start.args }] },
    { id: `${id}:result`, role: 'tool', parts: [{ type: 'toolResult', toolCallId: id, name, text: result.content.map((part) => part.text).join('\n'), isError: end.isError === true }] },
  ]
}

const featurePage = S.decodeUnknownOption(S.Struct({
  data: S.Array(S.Struct({ name: S.NonEmptyString, enabled: S.Boolean })),
  nextCursor: S.optional(S.NullOr(S.String)),
}))
const installedPlugins = S.decodeUnknownOption(S.Struct({
  marketplaces: S.Array(S.Struct({ plugins: S.Array(S.Struct({ id: S.NonEmptyString, installed: S.Boolean, enabled: S.Boolean })) })),
  marketplaceLoadErrors: S.optional(S.Array(S.Unknown)),
}))

export class CodexAppServerClient {
  private readonly daemon
  private child?: Child
  private nextId = 0
  private readonly pending = new Map<RpcId, Pending>()
  private readonly threads = new Map<string, Thread>()
  private readonly dialogs = new Map<string, { id: RpcId; thread: Thread; turnId: string; reply: (approved: boolean, value?: string) => void }>()

  constructor(private readonly options: ClientOptions) {
    this.daemon = createCodexDaemon({ connect: () => this.connect(), backoffMs: options.backoffMs })
  }

  get snapshot() {
    return this.daemon.getSnapshot()
  }

  private async ready() {
    this.daemon.send({ type: 'START' })
    const state = await waitFor(this.daemon, (s) => s.matches('ready') || s.matches('failed') || s.matches('stopped'), { timeout: Infinity })
    if (!state.matches('ready')) throw new Error(state.matches('stopped') ? 'Codex client disposed' : (state.context.lastError ?? 'Codex startup failed'))
  }

  private async connect() {
    const executable = this.options.spawn ? (this.options.executable ?? 'codex') : resolveCodexExecutable(this.options.executable)
    const launch: NonNullable<ClientOptions['spawn']> = this.options.spawn ?? spawn
    const child = launch(executable, ['app-server'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    this.child = child
    const fail = (error: Error) => this.disconnect(child, error)
    const decoder = new StrictJsonlDecoder((line) => {
      if (child === this.child) this.receive(decodeFrame(line))
    })
    child.once('error', fail)
    child.once('exit', (code, signal) => fail(new Error(`Codex exited (${code ?? signal})`)))
    child.stdin.on('error', fail)
    child.stderr.on('error', fail).resume()
    child.stdout.on('error', fail).once('end', () => fail(new Error('Codex stdout closed')))
    child.stdout.on('data', (chunk: Buffer) => {
      try {
        decoder.push(chunk)
      } catch {
        fail(new Error('Invalid Codex RPC frame'))
      }
    })
    try {
      decodeInitialize(await this.request('initialize', { clientInfo: { name: 'apex', title: 'Apex Desktop', version: this.options.version ?? '0.0.0' }, capabilities: { experimentalApi: true } }))
      this.write({ method: 'initialized' })
      // Reattach persisted threads, never replay a prompt or an approval after an uncertain delivery.
      await Promise.all(
        [...this.threads].map(async ([threadId, thread]) => {
          try {
            const hasMcpServers = thread.mcpServers !== undefined && Object.keys(thread.mcpServers).length > 0
            const result = decodeThread(
              await this.request('thread/resume', {
                threadId,
                cwd: thread.runtime.cwd,
                approvalPolicy: this.threadApprovalPolicy(hasMcpServers, thread.approvalPolicyOverride),
                sandbox: this.sandbox(thread.approvalPolicyOverride),
                excludeTurns: true,
                config: this.threadConfig(thread.mcpServers),
              }),
            )
            if (normalizeCodexRuntimeCwd(thread.runtime.cwd, result.thread.cwd) !== thread.runtime.cwd) throw new Error('Codex workspace changed')
            if (result.thread.id !== threadId) throw new Error('Codex resumed a different thread')
          } catch (error) {
            if (child !== this.child) throw error
            this.threads.delete(threadId)
            this.countThreads()
            this.emit(thread, { type: 'runtime_exit', error: 'Could not resume Codex thread' })
          }
        }),
      )
    } catch (error) {
      fail(new Error('Codex handshake failed'))
      throw error
    }
  }

  private disconnect(child: Child, error: Error) {
    if (child !== this.child) return
    this.child = undefined
    child.kill()
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
    this.dialogs.clear()
    if (this.snapshot.matches('stopped')) return
    this.daemon.send({ type: 'CRASH', error: error.message })
    for (const thread of this.threads.values()) {
      thread.prediction?.stop()
      thread.outputs.clear()
      thread.reportedError = undefined
      if (!thread.turnId) continue
      thread.turnId = undefined
      thread.runtime.isStreaming = false
      this.emit(thread, { type: 'transport_error', error: error.message })
      this.emit(thread, { type: 'agent_end', stopReason: 'error', errorMessage: error.message })
    }
  }

  private write(frame: RpcObject) {
    const child = this.child
    if (!child) throw new Error('Codex is disconnected')
    const line = `${JSON.stringify(frame)}\n`
    if (Buffer.byteLength(line) + child.stdin.writableLength > RPC_WRITE_FRAME_LIMIT_BYTES) throw new Error('Codex write limit exceeded')
    child.stdin.write(line, (error) => {
      if (error) this.disconnect(child, error)
    })
  }

  private request(method: string, params: RpcObject, timeoutMs = this.options.timeoutMs ?? 60_000, id = ++this.nextId): Promise<RpcObject> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Codex ${method} timed out`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.write({ id, method, params })
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error)
      }
    })
  }

  private receive(frame: ReturnType<typeof decodeFrame>) {
    if ('method' in frame) {
      if (frame.id !== undefined) this.approval(frame.id, frame.method, frame.params)
      else this.notify(frame.method, frame.params)
      return
    }
    const pending = this.pending.get(frame.id)
    if (!pending) return
    this.pending.delete(frame.id)
    clearTimeout(pending.timer)
    if ('error' in frame) pending.reject(new Error(frame.error.message))
    else pending.resolve(frame.result)
  }

  private emit(thread: Thread, event: RpcObject) {
    this.options.onEvent({ runtimeId: thread.runtime.runtimeId, event, sequence: ++thread.sequence })
  }

  private notify(method: string, params: RpcObject) {
    const thread = typeof params.threadId === 'string' ? this.threads.get(params.threadId) : undefined
    if (!thread) return
    if (method === 'serverRequest/resolved' && isResolved(params)) {
      for (const [key, dialog] of this.dialogs) if (dialog.thread === thread && dialog.id === params.requestId) this.dialogs.delete(key)
      return
    }
    const itemId = typeof params.itemId === 'string' ? params.itemId : isItem(params) ? params.item.id : undefined
    const turnId = isTurn(params) ? params.turn.id : params.turnId
    if (thread.turnId && thread.turnId !== turnId && method !== 'turn/started') return
    if (!thread.turnId && turnId && thread.lastCompleted === turnId && (method === 'turn/completed' || method === 'error')) return
    const events = translateCodexNotification(
      { method, params },
      {
        previousOutput: itemId ? thread.outputs.get(itemId) : undefined,
        errorReported: !!thread.reportedError && thread.reportedError.turnId === turnId,
        failure: thread.reportedError?.turnId === turnId ? thread.reportedError?.failure : undefined,
      },
    )
    if (method === 'turn/started' && isTurn(params)) {
      thread.turnId = params.turn.id
      thread.runtime.isStreaming = true
    } else if (method === 'turn/completed' && isTurn(params)) {
      thread.lastCompleted = params.turn.id
      thread.turnId = undefined
      thread.reportedError = undefined
      thread.runtime.isStreaming = false
      thread.outputs.clear()
      for (const [key, dialog] of this.dialogs) if (dialog.thread === thread && dialog.turnId === params.turn.id) this.dialogs.delete(key)
    } else if (method === 'error' && isTurnError(params) && !params.willRetry) thread.reportedError = { turnId: params.turnId, failure: codexFailure(params.error) }
    else if (method === 'item/completed' && itemId) thread.outputs.delete(itemId)
    for (const event of events) {
      if (isPartial(event)) thread.outputs.set(event.toolCallId, event.partialResult.content[0].text.slice(-64_000))
      if (isUsage(event)) thread.runtime.contextUsage = event.contextUsage
      this.emit(thread, event)
    }
    if (method === 'turn/completed' && isTurn(params)) {
      if (params.turn.status === 'completed' && events.some(event => event.type === 'agent_end' && event.stopReason === 'stop')) {
        thread.prediction?.send({ type: 'completed', turnId: params.turn.id })
      } else thread.prediction?.stop()
    }
  }

  private async samplePrompt(threadId: string, expectedTurnId: string, signal: AbortSignal) {
    const requestId = ++this.nextId
    const cancel = () => {
      const pending = this.pending.get(requestId)
      if (!pending) return
      this.pending.delete(requestId)
      clearTimeout(pending.timer)
      pending.reject(signal.reason)
      void this.request('thread/sample/cancel', { requestId }, 3000).catch(() => undefined)
    }
    signal.addEventListener('abort', cancel, { once: true })
    try {
      return await this.request('thread/sample', {
        threadId, expectedTurnId, effort: 'low', disableMcp: true,
        prompt: 'Write the most likely next user message in their language and style, in at most 20 words. Return plain text only. No tools or commands. Return nothing if the next step is unclear.',
      }, undefined, requestId)
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }

  private get approvalPolicy() {
    return this.options.approvalPolicy ?? 'on-request'
  }

  private sandbox(policy = this.approvalPolicy) {
    if (this.options.sandbox === 'read-only') return 'read-only'
    return policy === 'never' ? this.options.sandbox ?? 'danger-full-access' : 'workspace-write'
  }

  private turnSandbox(policy = this.approvalPolicy) {
    switch (this.sandbox(policy)) {
      case 'danger-full-access': return { type: 'dangerFullAccess' }
      case 'read-only': return { type: 'readOnly', networkAccess: false }
      case 'workspace-write': return {
        type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false,
      }
    }
  }

  private threadConfig(mcpServers: ThreadOptions['mcpServers']) {
    return {
      'features.async_compaction': this.options.backgroundCompaction?.() ?? true,
      ...(mcpServers && Object.keys(mcpServers).length ? { mcp_servers: mcpServers } : {}),
    }
  }

  private threadApprovalPolicy(hasMcpServers: boolean, policy = this.approvalPolicy) {
    // Under bare 'never', Codex auto-declines non-readonly MCP tool calls before sending elicitation.
    // Granular mode with mcp_elicitations: true lets our handler auto-approve Apex's own loopback MCP tools
    // while keeping commands, file changes, and rules fully autonomous (matching T3 Code #37104/#54040).
    if (policy === 'never' && hasMcpServers) {
      return {
        granular: {
          sandbox_approval: false,
          rules: false,
          skill_approval: false,
          request_permissions: false,
          mcp_elicitations: true,
        },
      }
    }
    return policy
  }

  private approval(id: RpcId, method: string, params: RpcObject) {
    const thread = typeof params.threadId === 'string' ? this.threads.get(params.threadId) : undefined
    const supervised = (thread?.approvalPolicyOverride ?? this.approvalPolicy) === 'on-request'
    const turnId = thread?.turnId
    const tool = params.toolName ?? params.tool
    const autoApprove = params.serverName === 'apex' && (!supervised || (typeof tool === 'string' && readOnlyApex.has(tool)))
    if (method === 'mcpServer/elicitation/request') {
      const serverName = typeof params.serverName === 'string' ? params.serverName : ''
      const mode = typeof params.mode === 'string' ? params.mode : ''
      if (autoApprove && mode !== 'url') {
        this.write({ id, result: { action: 'accept', content: {}, _meta: null } })
      } else if (supervised && thread && turnId && params.turnId === turnId && mode === 'form') {
        const key = randomUUID()
        this.dialogs.set(key, { id, thread, turnId, reply: approved => this.write({ id, result: { action: approved ? 'accept' : 'cancel', content: approved ? {} : null, _meta: null } }) })
        this.emit(thread, { type: 'extension_ui_request', method: 'confirm', id: key, title: `Allow ${serverName}${typeof tool === 'string' ? `/${tool}` : ''}?`, message: typeof params.message === 'string' ? params.message : 'Allow this MCP tool call?' })
      } else {
        this.write({ id, result: { action: 'cancel', content: null, _meta: null } })
      }
      return
    }
    if (method === 'item/tool/requestUserInput') {
      const decoded = decodeQuestions(params.questions)
      const questions = decoded._tag === 'Some' ? decoded.value : []
      const answers = new Map<string, { answers: string[] }>()
      const finish = () => this.write({ id, result: { answers: Object.fromEntries(answers) } })
      if ((!supervised || autoApprove) && questions.every(q => q.id.startsWith('mcp_tool_call_approval_'))) {
        for (const q of questions) answers.set(q.id, { answers: [q.options?.find(opt => /^allow\b/i.test(opt.label))?.label ?? 'Allow'] })
        finish()
      } else if (supervised && thread && turnId && params.turnId === turnId) {
        const ask = (index: number): void => {
          const q = questions[index]
          if (!q) return finish()
          const key = randomUUID()
          const options = q.options?.map(opt => opt.label)
          this.dialogs.set(key, { id, thread, turnId, reply: (_, value) => {
            if (!value || (options?.length && !options.includes(value))) return finish()
            answers.set(q.id, { answers: [value] })
            ask(index + 1)
          } })
          this.emit(thread, { type: 'extension_ui_request', method: options?.length ? 'select' : 'input', id: key, title: q.question || q.header || 'Codex question', options })
        }
        ask(0)
      } else finish()
      return
    }
    const command = method === 'item/commandExecution/requestApproval'
    const permissions = method === 'item/permissions/requestApproval'
    if (!command && !permissions && method !== 'item/fileChange/requestApproval') {
      this.write({ id, error: { code: -32601, message: 'Unsupported Codex server request' } })
      return
    }
    if (!isApproval(params)) {
      this.write({ id, error: { code: -32602, message: 'Invalid approval request' } })
      return
    }
    let title = command ? 'Allow Codex command?' : 'Allow Codex file changes?'
    const network = params.networkApprovalContext
    let detail = command ? [params.kind, params.command, network && `${network.protocol}://${network.host}`].filter(Boolean).join('\n') : params.grantRoot
    let reply = (approved: boolean) => this.write({ id, result: { decision: approved ? 'accept' : 'decline' } })
    if (permissions) {
      const profile = decodePermissions(params.permissions)
      if (profile._tag === 'None') {
        this.write({ id, result: { permissions: {}, scope: 'turn' } })
        return
      }
      const grant = { network: profile.value.network ?? undefined, fileSystem: profile.value.fileSystem ?? undefined }
      title = 'Grant Codex permissions for this turn?'
      detail = JSON.stringify(grant, null, 2)
      reply = (approved) => this.write({ id, result: { permissions: approved ? grant : {}, scope: 'turn' } })
    }
    const message = [detail, params.cwd ?? thread?.runtime.cwd, params.reason].filter(Boolean).join('\n')
    if (!thread || thread.turnId !== params.turnId || !supervised || !message || message.length > 4000) {
      reply(false)
      return
    }
    const key = randomUUID()
    this.dialogs.set(key, { id, thread, turnId: params.turnId, reply })
    this.emit(thread, { type: 'extension_ui_request', method: 'confirm', id: key, title, message })
  }

  respondToDialog(requestId: string, approved: boolean, value?: string): boolean {
    const dialog = this.dialogs.get(requestId)
    if (!dialog) return false
    dialog.reply(approved === true, value)
    this.dialogs.delete(requestId)
    return true
  }

  private countThreads() {
    this.daemon.send({ type: 'THREADS', count: this.threads.size })
  }

  startThread(options: ThreadOptions) {
    return this.open(options.threadId ? 'thread/resume' : 'thread/start', options)
  }

  resumeThread(threadId: string, options: ThreadOptions) {
    return this.open('thread/resume', { ...options, threadId })
  }
  forkThread(threadId: string, options: ThreadOptions) {
    return this.open('thread/fork', { ...options, threadId })
  }

  private async open(method: 'thread/start' | 'thread/resume' | 'thread/fork', options: ThreadOptions) {
    await this.ready()
    const { cwd, threadId, model, thinking, fast, mcpServers } = options
    const hasMcpServers = mcpServers !== undefined && Object.keys(mcpServers).length > 0
    const policy = options.permissionMode === undefined ? this.approvalPolicy : options.permissionMode === 'full' ? 'never' : 'on-request'
    const resumed = method === 'thread/resume' && threadId ? this.threads.get(threadId) : undefined
    if (resumed?.runtime.isStreaming && policy !== (resumed.approvalPolicyOverride ?? this.approvalPolicy)) {
      throw new Error('Wait for the Codex turn to finish before changing permissions')
    }
    const response = decodeThread(
      await this.request(method, {
        cwd,
        threadId,
        model: model && modelInfo(model).id,
        approvalPolicy: this.threadApprovalPolicy(hasMcpServers, policy),
        sandbox: this.sandbox(policy),
        ...(method === 'thread/start' ? {
          threadSource: options.threadSource ?? 'user',
          ...(options.ephemeral ? { ephemeral: true } : {}),
          ...(options.developerInstructions ? { developerInstructions: options.developerInstructions } : {}),
        } : {}),
        serviceTier: fast === undefined ? undefined : fast ? 'priority' : null,
        config: this.threadConfig(mcpServers),
      }),
    )
    const { thread } = response
    if (method === 'thread/resume' && thread.id !== threadId) throw new Error('Codex resumed a different thread')
    const existing = this.threads.get(thread.id)
    if (normalizeCodexRuntimeCwd(cwd, thread.cwd) !== cwd) throw new Error('Codex thread belongs to another workspace')
    if (existing) {
      existing.approvalPolicyOverride = policy
      existing.runtime.permissionMode = policy === 'never' ? 'full' : 'supervised'
      existing.mcpServers = mcpServers
      return structuredClone(existing.runtime)
    }
    const turnId = thread.turns?.find((turn) => turn.status === 'inProgress')?.id
    const runtime: RuntimeInfo = {
      runtimeId: `codex:${thread.id}`,
      permissionMode: policy === 'never' ? 'full' : 'supervised',
      harness: 'native',
      sessionId: thread.id,
      sessionFile: thread.path ?? undefined,
      cwd: normalizeCodexRuntimeCwd(cwd, thread.cwd),
      isStreaming: !!turnId,
      model: modelInfo(response.model),
      thinkingLevel: thinkingLevel(thinking ?? response.reasoningEffort),
      serviceTier: response.serviceTier === 'fast' ? 'priority' : isTier(response.serviceTier) ? response.serviceTier : undefined,
    }
    this.threads.set(thread.id, { runtime, promptPredictions: options.threadSource === 'subagent' ? undefined : options.promptPredictions, approvalPolicyOverride: options.permissionMode ? policy : undefined, parentTurnId: options.parentTurnId, mcpServers: hasMcpServers ? mcpServers : undefined, turnId, outputs: new Map(), sequence: 0 })
    this.countThreads()
    return structuredClone(runtime)
  }

  async computerUseCapability(runtimeId: string): Promise<NativeComputerUse> {
    const threadId = runtimeId.slice('codex:'.length)
    const thread = this.threads.get(threadId)
    if (!thread || thread.runtime.runtimeId !== runtimeId) return 'unknown'
    try {
      const page = featurePage(await this.request('experimentalFeature/list', { threadId, limit: 500 }, 2500))
      if (page._tag === 'None') return 'unknown'
      const feature = page.value.data.find(({ name }) => name === 'computer_use')
      // The feature is a policy gate, not evidence that the desktop provider is installed.
      if (!feature) return 'unknown'
      if (!feature.enabled) return 'denied'
      const inventory = installedPlugins(await this.request('plugin/installed', { cwds: [thread.runtime.cwd] }, 2500))
      if (inventory._tag === 'None' || inventory.value.marketplaceLoadErrors?.length || this.threads.get(threadId) !== thread) return 'unknown'
      const provider = inventory.value.marketplaces.flatMap(({ plugins }) => plugins).find(({ id }) => id === 'computer-use@openai-bundled')
      if (!provider?.installed) return 'unavailable'
      return provider.enabled ? 'available' : 'denied'
    } catch {
      return 'unknown'
    }
  }

  getActiveTurnId(runtimeId: string) {
    return runtimeId.startsWith('codex:') ? this.threads.get(runtimeId.slice('codex:'.length))?.turnId : undefined
  }

  listRuntimes() {
    return [...this.threads.values()].map((thread) => structuredClone(thread.runtime))
  }

  async listThreads(options: { cwd?: string; limit?: number } = {}): Promise<Array<typeof threadSummary.Type>> {
    try {
      await this.ready()
      const data: unknown[] = []
      const cursors = new Set<string>()
      let cursor: string | undefined
      for (let page = 0; page < 5 && data.length < 250; page++) {
        const result = decodeThreadPage(await this.request('thread/list', {
          cursor, limit: Math.min(50, options.limit ?? 50), ...(options.cwd ? { cwd: normalizeCodexRuntimeCwd(options.cwd) } : {}),
        }))
        data.push(...result.data.slice(0, 250 - data.length))
        if (!result.nextCursor || cursors.has(result.nextCursor)) break
        cursor = result.nextCursor
        cursors.add(cursor)
      }
      return data.flatMap((row) => {
        const decoded = decodeSummary(row)
        return decoded._tag === 'Some' && !isSubagentThreadSummary(decoded.value) ? [decoded.value] : []
      })
    } catch { return [] }
  }

  async sessionCwd(threadId: string) {
    await this.ready()
    const { thread } = decodeMetadata(await this.request('thread/read', { threadId, includeTurns: false }))
    if (thread.id !== threadId || !thread.cwd) throw new Error('Cannot verify Codex workspace')
    return thread.cwd
  }

  async readThread(threadId: string, expectedCwd?: string): Promise<TranscriptMessage[]> {
    try {
      await this.ready()
      const { thread } = decodeHistory(await this.request('thread/read', { threadId, includeTurns: true }))
      if (expectedCwd && (thread.id !== threadId || !thread.cwd || normalizeCodexRuntimeCwd(expectedCwd, thread.cwd) !== expectedCwd)) throw new Error('Cannot verify Codex history workspace')
      return thread.turns.flatMap((turn) => turn.items).flatMap((item, index) => historyMessage(threadId, item, index))
    } catch (error) {
      if (expectedCwd) throw error
      return []
    }
  }

  async listModels() {
    await this.ready()
    const models = []
    const cursors = new Set<string>()
    let cursor: string | null = null
    do {
      const page = decodeModelList(await this.request('model/list', { cursor }))
      models.push(...page.data)
      cursor = page.nextCursor
      if (cursor !== null) {
        if (cursors.has(cursor)) throw new Error('Repeated Codex model cursor')
        cursors.add(cursor)
      }
    } while (cursor !== null)
    return mapCodexModelsToCatalog(models, this.options.version, new Date().toISOString())
  }

  async sendCommand(runtimeId: string, raw: RpcObject): Promise<RpcObject> {
    const command = decodeCommand(raw)
    await this.ready()
    const threadId = runtimeId.slice('codex:'.length)
    const thread = this.threads.get(threadId)
    if (!thread || thread.runtime.runtimeId !== runtimeId) throw new Error('Unknown Codex runtime')
    const { runtime, turnId } = thread
    switch (command.type) {
      case 'compact':
        thread.prediction?.stop()
        try {
          await this.request('thread/compact/start', { threadId })
          this.emit(thread, { type: 'extension_ui_request', method: 'notify', message: 'Context compaction started.', notifyType: 'info' })
        } catch (error) {
          return { type: 'response', command: command.type, success: false, error: error instanceof Error ? error.message : String(error) }
        }
        break
      case 'set_permission_mode':
        if (runtime.isStreaming && command.mode !== runtime.permissionMode) throw new Error('Wait for the Codex turn to finish before changing permissions')
        thread.approvalPolicyOverride = command.mode === 'full' ? 'never' : 'on-request'
        runtime.permissionMode = command.mode
        break
      case 'extension_ui_response':
        if (this.dialogs.get(command.id)?.thread !== thread || !this.respondToDialog(command.id, command.confirmed === true && !command.cancelled, command.cancelled ? undefined : command.value)) throw new Error('Unknown Codex approval')
        break
      case 'set_model':
        runtime.model = modelInfo(command.modelId)
        break
      case 'set_thinking_level': {
        const level = thinkingLevel(command.level)
        if (!level) throw new Error('Invalid thinking level')
        runtime.thinkingLevel = level
        break
      }
      case 'set_service_tier':
        runtime.serviceTier = command.serviceTier
        break
      case 'abort':
        if (turnId) await this.request('turn/interrupt', { threadId, turnId })
        break
      case 'prompt':
      case 'steer': {
        const input = [{ type: 'text', text: command.message, text_elements: [] }, ...(command.images ?? []).map((image) => ({ type: 'image', url: `data:${image.mimeType};base64,${image.data}` }))]
        if (turnId) {
          decodeSteer(await this.request('turn/steer', { threadId, expectedTurnId: turnId, input }))
        } else {
          if (command.type === 'steer') throw new Error('No active Codex turn')
          // The sandbox is fixed as soon as we send turn/start, before Codex returns a turn ID.
          if (runtime.isStreaming) throw new Error('Codex turn is starting')
          thread.prediction?.stop()
          thread.prediction = thread.promptPredictions?.() ? startPromptPrediction({
            enabled: thread.promptPredictions,
            sample: (id, signal) => this.samplePrompt(threadId, id, signal),
            offer: text => {
              if (!runtime.isStreaming && this.threads.get(threadId) === thread) this.emit(thread, { type: 'prompt_prediction', text })
            },
          }) : undefined
          const { parentTurnId } = thread
          thread.parentTurnId = undefined
          runtime.isStreaming = true
          const { turn } = await this.request('turn/start', {
            threadId,
            ...(parentTurnId ? { parentTurnId } : {}),
            approvalPolicy: this.threadApprovalPolicy(!!thread.mcpServers, thread.approvalPolicyOverride),
            sandboxPolicy: this.turnSandbox(thread.approvalPolicyOverride),
            input,
            model: runtime.model?.id,
            effort: runtime.thinkingLevel === 'off' ? 'none' : runtime.thinkingLevel,
            serviceTier: wireTier(runtime.serviceTier),
          }).then(decodeTurn).catch(error => {
            thread.prediction?.stop()
            runtime.isStreaming = !!thread.turnId
            throw error
          })
          // A short turn can complete in the same stdout chunk as its response.
          if (turn.status !== 'inProgress' && thread.lastCompleted !== turn.id) {
            this.notify('turn/completed', { threadId, turn })
          } else if (turn.status === 'inProgress' && thread.lastCompleted !== turn.id && !thread.turnId) {
            thread.turnId = turn.id
            runtime.isStreaming = true
          }
        }
        break
      }
    }
    return { type: 'response', command: command.type, success: true }
  }

  async stopThread(runtimeId: string) {
    const threadId = runtimeId.slice('codex:'.length)
    const thread = this.threads.get(threadId)
    if (!thread || thread.runtime.runtimeId !== runtimeId) return false
    thread.prediction?.stop()
    if (thread.turnId) await this.sendCommand(runtimeId, { type: 'abort' })
    await this.ready()
    for (const [key, dialog] of this.dialogs) if (dialog.thread === thread) this.respondToDialog(key, false)
    decodeUnsubscribe(await this.request('thread/unsubscribe', { threadId }))
    this.threads.delete(threadId)
    this.countThreads()
    return true
  }

  dispose() {
    this.daemon.send({ type: 'STOP' })
    if (this.child) this.disconnect(this.child, new Error('Codex client disposed'))
    this.threads.clear()
  }
}

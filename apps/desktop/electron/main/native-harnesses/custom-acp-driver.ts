import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { homedir } from 'node:os'
import { isDeepStrictEqual } from 'node:util'
import * as S from 'effect/Schema'
import { createActor, setup } from 'xstate'
import type { ApexModelCatalog, CustomAcpProvider, CustomAcpProbe, RuntimeInfo } from 'apex-core/types/api'
import { safeChildEnvironment, waitForProcessExit } from '../process-utils'
import {
  AcpJsonRpcPeer, decodeAcpInitializeResult, decodeAcpNewSessionResult, decodeAcpPermissionRequest,
  decodeAcpPromptResult, decodeAcpSessionUpdateParams, findAcpConfigOption, flattenAcpConfigValues,
  sanitizeAcpDisplayText, type AcpJsonRpcHandlers, type AcpNewSessionResult, type AcpSessionUpdate,
} from './acp-jsonrpc'
import { createAcpTranslationState, translateAcpSessionUpdate } from './antigravity-acp'
import { workspaceKey } from './session-store'
import { CustomAcpProviderSchema } from './custom-acp-store'
import type { EngineDriverHost, EngineLaunch, NativeEngineDriver } from './engine-driver'

const decodeProvider = S.decodeUnknownSync(CustomAcpProviderSchema)
const decodeCapabilities = S.decodeUnknownSync(S.Struct({
  agentCapabilities: S.optional(S.Struct({ loadSession: S.optional(S.Boolean) })),
}))
const timeoutMs = 10_000
const cancelled = { outcome: { outcome: 'cancelled' } }
const selected = (optionId: string) => ({ outcome: { outcome: 'selected', optionId } })

function advertisedModels(result: AcpNewSessionResult) {
  const values = flattenAcpConfigValues(findAcpConfigOption(result.configOptions, 'model'))
  return [...new Set([...values.map(row => row.value), ...(result.models?.availableModels ?? []).map(row => row.modelId)])]
}

// Windows can search the workspace before PATH for bare executable names.
function executable(command: string, env: NodeJS.ProcessEnv) {
  if (process.platform !== 'win32' || isAbsolute(command)) return command
  const path = env.PATH ?? env.Path ?? ''
  const files = /\.(exe|com)$/i.test(command) ? [command] : [command + '.exe', command + '.com']
  for (const directory of path.split(delimiter)) {
    const folder = directory.replace(/^"|"$/g, '')
    if (!isAbsolute(folder)) continue
    for (const file of files) {
      const candidate = join(folder, file)
      if (statSync(candidate, { throwIfNoEntry: false })?.isFile()) return candidate
    }
  }
  throw new Error('Cannot find ' + command + ' on PATH. Enter an absolute executable path.')
}

function connect(input: CustomAcpProvider, cwd: string, handlers: AcpJsonRpcHandlers) {
  const provider = decodeProvider(input)
  const extra = process.platform === 'win32'
    ? Object.fromEntries(Object.entries(provider.env ?? {}).map(([key, value]) => [key.toUpperCase(), value]))
    : provider.env
  const env = safeChildEnvironment(extra)
  const child = spawn(executable(provider.command, env), provider.args, {
    cwd, env, windowsHide: true, shell: false, stdio: 'pipe',
  })
  child.stderr.resume()
  const peer = new AcpJsonRpcPeer(child.stdout, child.stdin, handlers)
  child.once('error', error => peer.close(error))
  child.once('close', code => peer.close(new Error('Agent exited with code ' + code)))
  return {
    peer,
    initialize: (version: string) => peer.request('initialize', {
      protocolVersion: 1, clientInfo: { name: 'Apex', version }, clientCapabilities: {},
    }, { timeoutMs, decode: raw => {
      const info = decodeAcpInitializeResult(raw)
      if (info.protocolVersion !== 1) throw new Error('Expected ACP protocol version 1')
      return { ...info, loadSession: decodeCapabilities(raw).agentCapabilities?.loadSession, models: advertisedModels(decodeAcpNewSessionResult(raw)) }
    } }),
    async close() {
      peer.close(new Error('Connection closed'))
      child.stdin.end()
      if (!child.pid || await waitForProcessExit(child, 200)) return
      child.kill()
      if (!await waitForProcessExit(child, 500)) child.kill('SIGKILL')
    },
  }
}

export async function probe(input: CustomAcpProvider): Promise<CustomAcpProbe> {
  let connection: ReturnType<typeof connect> | undefined
  try {
    connection = connect(input, homedir(), { onRequest: () => cancelled, onNotification() {} })
    const { agentInfo, models } = await connection.initialize('1.0.0')
    // ACP usually advertises model options on session/new, not initialize.
    if (!models.length) {
      const session = await connection.peer.request('session/new', { cwd: homedir(), mcpServers: [] },
        { timeoutMs: 3000, decode: decodeAcpNewSessionResult }).catch(() => undefined)
      if (session) models.push(...advertisedModels(session))
    }
    return { ok: true, agentName: agentInfo?.name, agentVersion: agentInfo?.version, models }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  } finally {
    await connection?.close()
  }
}

const lifecycle = setup({
  actions: { disconnect: () => {} },
  types: { events: {} as { type: 'READY' | 'PROMPT' | 'ABORT' | 'END' | 'CLOSE' } },
}).createMachine({
  initial: 'opening',
  on: { CLOSE: '.closed' },
  states: {
    opening: { on: { READY: 'idle' } },
    idle: { on: { PROMPT: 'streaming' } },
    streaming: { on: { ABORT: 'cancelling', END: 'idle' } },
    cancelling: { on: { END: 'idle' }, after: { 5000: { actions: 'disconnect' } } },
    closed: { type: 'final' },
  },
})

const promptSchema = S.Struct({
  message: S.String,
  images: S.optional(S.Array(S.Struct({ type: S.Literal('image'), data: S.String, mimeType: S.String }))),
})

class AcpSession {
  private readonly state = createActor(lifecycle.provide({
    actions: { disconnect: () => this.connection.peer.close(new Error('Agent did not acknowledge cancellation')) },
  })).start()
  private readonly connection
  private readonly translation
  private readonly permissions = new Map<string, (value?: unknown) => void>()
  private sessionId = ''
  private configId?: string
  private initialModel?: string
  private instructions = ''
  private sequence = 0
  readonly runtime: RuntimeInfo

  constructor(readonly provider: CustomAcpProvider, private launch: EngineLaunch,
    private host: EngineDriverHost, onExit: (error: Error) => void) {
    const id = 'acp-' + provider.id
    this.runtime = {
      harness: 'native', runtimeId: id + ':' + randomUUID(), cwd: launch.cwd, isStreaming: false,
      permissionMode: launch.permissionMode, model: null, fastModeSupported: false,
    }
    this.translation = createAcpTranslationState([launch.tenant.acpServerConfig])
    this.connection = connect(provider, launch.cwd, {
      onRequest: (method, params) => this.permission(method, params),
      onNotification: (method, params) => {
        if (method !== 'session/update' || !this.state.getSnapshot().matches('streaming')) return
        const data = decodeAcpSessionUpdateParams(params)
        if (data && data.sessionId === this.sessionId) this.translate(data.update)
      },
      onClose: error => {
        if (!this.state.getSnapshot().matches('closed')) onExit(error)
      },
    })
  }

  private emit(event: Record<string, unknown>) {
    this.host.onEvent({ runtimeId: this.runtime.runtimeId, sequence: ++this.sequence, event })
  }

  private translate(update: AcpSessionUpdate) {
    for (const event of translateAcpSessionUpdate(update, this.translation)) this.emit(event)
    this.runtime.contextUsage = this.translation.contextUsage
  }

  async open(version: string) {
    const { cwd, tenant, sessionId, model } = this.launch
    const init = await this.connection.initialize(version)
    this.runtime.imageInputSupported = init.agentCapabilities?.promptCapabilities?.image ?? false
    const http = init.agentCapabilities?.mcpCapabilities?.http
    const params = { cwd, mcpServers: http ? [tenant.acpServerConfig] : [] }
    const load = sessionId && init.loadSession
    const result = await this.connection.peer.request(load ? 'session/load' : 'session/new',
      load ? { ...params, sessionId } : params, { timeoutMs, decode: decodeAcpNewSessionResult })
    const remoteId = load ? sessionId : result.sessionId
    if (!remoteId) throw new Error('Missing ACP session ID')
    if (result.cwd && workspaceKey(result.cwd) !== workspaceKey(cwd)) throw new Error('Agent returned a session from another workspace')
    this.sessionId = remoteId
    // Process-local IDs can repeat. A new binding tells the manager to replay prior context.
    this.runtime.sessionId = init.loadSession ? remoteId : randomUUID()
    if (http || this.launch.isSubagent) this.instructions = this.launch.instructions
    const config = findAcpConfigOption(result.configOptions, 'model')
    this.configId = config?.id
    this.initialModel = config?.currentValue ?? result.models?.currentModelId
    await this.setModel(model)
    if (this.connection.peer.isClosed) throw new Error('Agent disconnected during startup')
    this.state.send({ type: 'READY' })
    return [...new Set([...init.models, ...advertisedModels(result)])]
  }

  private async setModel(model: string) {
    const id = model === 'default' ? this.provider.defaultModel ?? this.initialModel ?? 'default' : model
    if (id !== 'default' && id !== (this.runtime.model?.id ?? this.initialModel)) {
      const sessionId = this.sessionId
      if (this.configId) {
        await this.connection.peer.request('session/set_config_option', { sessionId, configId: this.configId, value: id }, { timeoutMs })
      } else {
        await this.connection.peer.request('session/set_model', { sessionId, modelId: id }, { timeoutMs })
      }
    }
    this.runtime.model = { provider: 'acp-' + this.provider.id, id, name: id }
  }

  private permission(method: string, params: unknown) {
    if (method !== 'session/request_permission') throw new Error('Unsupported ACP request')
    const request = decodeAcpPermissionRequest(params)
    if (!request || request.sessionId !== this.sessionId || !this.state.getSnapshot().matches('streaming')) return cancelled
    const options = request.options ?? []
    if (!options.length) return cancelled
    if (this.runtime.permissionMode === 'full') {
      const allow = options.find(row => row.kind === 'allow_once') ?? options.find(row => row.kind === 'allow_always')
      return allow ? selected(allow.optionId) : cancelled
    }
    const id = 'acp-perm-' + randomUUID()
    const labels = options.map(row => row.name || row.kind || row.optionId)
    return new Promise(resolve => {
      this.permissions.set(id, value => {
        this.permissions.delete(id)
        const match = options.find((row, i) => labels[i] === value || row.optionId === value)
        resolve(match ? selected(match.optionId) : cancelled)
        this.emit({ type: 'extension_ui_resolved', id, ...(match
          ? { value: match.name || match.optionId, optionId: match.optionId }
          : { cancelled: true }) })
      })
      this.emit({
        type: 'extension_ui_request', id, method: 'select', options: labels,
        title: 'Allow ' + sanitizeAcpDisplayText(request.toolCall?.title ?? this.provider.name) + '?',
        toolCall: request.toolCall, permissionOptions: options,
      })
    })
  }

  private cancelPermissions() {
    for (const reply of this.permissions.values()) reply()
  }

  private async prompt(command: unknown) {
    const { message, images } = S.decodeUnknownSync(promptSchema)(command)
    if (images?.length && !this.runtime.imageInputSupported) throw new Error('Agent does not support images')
    if (!this.state.getSnapshot().matches('idle')) return { accepted: false }
    this.state.send({ type: 'PROMPT' })
    this.runtime.isStreaming = true
    this.emit({ type: 'agent_start' })
    this.emit({ type: 'turn_start' })
    let stopReason = 'error'
    try {
      const prompt = [{ type: 'text', text: message }, ...(images ?? [])]
      if (this.instructions) prompt.unshift({ type: 'text', text: this.instructions })
      const result = await this.connection.peer.request('session/prompt', { sessionId: this.sessionId, prompt },
        { decode: decodeAcpPromptResult })
      this.instructions = ''
      stopReason = result.stopReason === 'cancelled' ? 'aborted' : result.stopReason
      this.emit({ type: 'message_end', message: { role: 'assistant', stopReason }, usage: result.usage })
      return { stopReason }
    } catch (error) {
      if (this.state.getSnapshot().matches('closed')) return { stopReason: 'aborted' }
      this.emit({ type: 'error', error: String(error) })
      throw error
    } finally {
      this.cancelPermissions()
      this.runtime.isStreaming = false
      if (!this.state.getSnapshot().matches('closed')) {
        this.state.send({ type: 'END' })
        for (const toolCallId of this.translation.tools.keys()) this.translate({ sessionUpdate: 'tool_call_update', toolCallId, status: 'cancelled' })
        this.emit({ type: 'turn_end', stopReason })
        this.emit({ type: 'agent_end', stopReason })
      }
    }
  }

  async command(command: Record<string, unknown> & { type: string }) {
    switch (command.type) {
      case 'prompt':
      case 'follow_up': return this.prompt(command)
      case 'compact': return this.prompt({ message: '/compact' })
      case 'steer': return { accepted: false }
      case 'abort':
        if (!this.state.getSnapshot().matches('streaming')) return { cancelled: false }
        this.state.send({ type: 'ABORT' })
        this.cancelPermissions()
        this.connection.peer.notify('session/cancel', { sessionId: this.sessionId })
        return { cancelled: true }
      case 'set_permission_mode':
        this.runtime.permissionMode = S.decodeUnknownSync(S.Literals(['full', 'supervised']))(command.mode)
        return this.runtime
      case 'extension_ui_response': {
        const reply = this.permissions.get(String(command.id))
        reply?.(command.cancelled || command.confirmed === false ? undefined : command.optionId ?? command.value)
        return { success: Boolean(reply) }
      }
      case 'set_model':
        await this.setModel(S.decodeUnknownSync(S.NonEmptyString)(command.modelId))
        return this.runtime
      case 'set_thinking_level':
      case 'set_service_tier': return {}
      default: throw new Error('Unsupported ACP command: ' + command.type)
    }
  }

  async close() {
    this.state.send({ type: 'CLOSE' })
    this.cancelPermissions()
    await this.connection.close()
  }
}

export class CustomAcpDriver implements NativeEngineDriver {
  readonly supervisedByDefault = true
  readonly reportsStop = false
  readonly workspaceCatalog = false
  private readonly sessions = new Map<string, AcpSession>()
  private inventory?: { provider: CustomAcpProvider; models: string[] }

  constructor(private getProvider: () => CustomAcpProvider, private host: EngineDriverHost, private version = '1.0.0') {}

  get started() { return this.sessions.size > 0 }
  daemon() { return this.started ? { value: 'ready' } : undefined }
  executable() { return this.getProvider().command }
  listRuntimes() { return [...this.sessions.values()].map(row => ({ ...row.runtime })) }

  async start(launch: EngineLaunch) {
    this.host.assertActive()
    const provider = this.getProvider()
    if (!provider.enabled) throw new Error('ACP provider is disabled')
    const session = new AcpSession(provider, launch, this.host, error => {
      const runtimeId = session.runtime.runtimeId
      if (!this.sessions.delete(runtimeId)) return
      this.host.onEvent({ runtimeId, event: { type: 'runtime_exit', expected: false, error: error.message } })
      void session.close()
    })
    try {
      const models = await session.open(this.version)
      this.host.assertActive()
      if (models.length) this.rememberModels(provider, models)
      this.sessions.set(session.runtime.runtimeId, session)
      return { ...session.runtime }
    } catch (error) {
      await session.close()
      throw error
    }
  }

  async command(id: string, command: Record<string, unknown> & { type: string }) {
    const session = this.sessions.get(id)
    if (!session) throw new Error('Unknown ACP runtime')
    return { type: 'response', command: command.type, success: true, ...await session.command(command) }
  }

  async stop(id: string) {
    const session = this.sessions.get(id)
    if (!session) return false
    this.sessions.delete(id)
    await session.close()
    return true
  }

  detach(id: string) { return this.stop(id) }
  async dispose() { await Promise.all([...this.sessions.keys()].map(id => this.stop(id))) }

  async sessionCwd(id: string) {
    const session = this.listRuntimes().find(row => row.sessionId === id)
    if (!session) throw new Error('Unknown ACP session')
    return session.cwd
  }

  rememberModels(provider: CustomAcpProvider, models: string[]) {
    this.inventory = { provider, models }
  }

  async listModels(): Promise<ApexModelCatalog> {
    const provider = this.getProvider()
    if (!provider.enabled) throw new Error('ACP provider is disabled')
    const id = 'acp-' + provider.id
    const discovered = isDeepStrictEqual(provider, this.inventory?.provider) ? this.inventory?.models : []
    const models = [...new Set([provider.defaultModel ?? 'default', ...discovered ?? []])]
    return {
      apexVersion: this.version, refreshedAt: new Date().toISOString(),
      providers: [{ id, name: provider.name, authMethod: 'external', configured: true, enabled: true,
        modelCount: models.length, availableModelCount: models.length }],
      models: models.map(model => ({
        key: id + '/' + model, provider: id, id: model, name: model, reasoning: false, input: ['text'],
        contextWindow: 0, maxTokens: 0, availableThinkingLevels: [], fastModeSupported: false, available: true, enabled: true,
      })),
    }
  }
}

import { randomUUID } from 'node:crypto'
import type { ModelInfo } from '@anthropic-ai/claude-agent-sdk'
import { NATIVE_ENGINES } from 'apex-core/native-engines'
import type { ApexModelCatalog, ApexModelDescriptor } from 'apex-core/types/api'
import * as S from 'effect/Schema'
import { claudeEnvironment, claudeSettingSources, resolveClaudeExecutable } from './claude-environment'
import { claudeHistory } from './claude-messages'
import { ClaudeSession, PromptStream, withTimeout, type ClaudeSdk } from './claude-session'
import type { EngineDriverHost, EngineLaunch, EngineThreadSummary, NativeEngineDriver } from './engine-driver'
import { workspaceKey } from './session-store'

export interface ClaudeDriverOptions {
  version: string
  promptPredictions?: () => boolean
  resolve?: () => string
  loadSdk?: () => Promise<ClaudeSdk>
}

const { provider, name: providerName } = NATIVE_ENGINES['claude-agent-sdk']
const CONTEXT_WINDOW = 200_000
const MAX_TOKENS = 64_000
const THREAD_LIMIT = 200

const decodeCommand = S.decodeUnknownSync(S.Union([
  S.Struct({
    type: S.Literals(['prompt', 'steer', 'follow_up']), message: S.String,
    images: S.optional(S.Array(S.Struct({ data: S.NonEmptyString, mimeType: S.NonEmptyString }))),
  }),
  S.Struct({ type: S.Literal('compact') }),
  S.Struct({ type: S.Literal('abort'), waitForEnd: S.optional(S.Boolean) }),
  S.Struct({ type: S.Literal('set_model'), modelId: S.NonEmptyString }),
  S.Struct({ type: S.Literal('set_thinking_level'), level: S.String }),
  S.Struct({ type: S.Literal('set_permission_mode'), mode: S.Literals(['full', 'supervised']) }),
  S.Struct({ type: S.Literal('set_service_tier'), serviceTier: S.optional(S.NullOr(S.String)) }),
  S.Struct({ type: S.Literal('extension_ui_response'), id: S.String, confirmed: S.optional(S.Boolean) }),
]))

export function claudeCatalog(models: readonly ModelInfo[], version: string): ApexModelCatalog {
  const rows = models.map((model): ApexModelDescriptor => {
    // "Default" follows the user's plan, so say which model that is today.
    const resolved = model.value === 'default' && Boolean(model.resolvedModel)
      ? models.find((other) => other !== model && other.resolvedModel === model.resolvedModel)
      : undefined
    return {
      key: `${provider}/${model.value}`, provider, id: model.value, name: resolved ? `Default (${resolved.displayName})` : model.displayName,
      reasoning: Boolean(model.supportedEffortLevels?.length), input: ['text', 'image'], contextWindow: CONTEXT_WINDOW, maxTokens: MAX_TOKENS,
      availableThinkingLevels: [...model.supportedEffortLevels ?? []], fastModeSupported: model.supportsFastMode === true, available: true, enabled: true,
    }
  })
  return {
    apexVersion: version, refreshedAt: new Date().toISOString(), models: rows,
    providers: [{ id: provider, name: providerName, authMethod: 'external', configured: rows.length > 0, modelCount: rows.length, availableModelCount: rows.length, enabled: true }],
  }
}

/** Runs the user's own Claude Code through the Agent SDK, one process per live conversation. */
export class ClaudeDriver implements NativeEngineDriver {
  readonly workspaceCatalog = false
  readonly reportsStop = false
  readonly supervisedByDefault = false
  private readonly sessions = new Map<string, ClaudeSession>()
  private sdk?: Promise<ClaudeSdk>

  constructor(private readonly options: ClaudeDriverOptions, private readonly host: EngineDriverHost) {}

  get started() { return this.sessions.size > 0 }

  executable(cwd?: string) { return this.options.resolve ? this.options.resolve() : resolveClaudeExecutable(cwd ? { cwd } : {}) }

  /** Loaded on first use: the SDK is larger than the rest of the main bundle. */
  private load(): Promise<ClaudeSdk> {
    this.host.assertActive()
    return this.sdk ??= (this.options.loadSdk ?? (() => import('@anthropic-ai/claude-agent-sdk')))()
  }

  daemon() {
    const sessions = [...this.sessions.values()]
    return sessions.length ? { value: 'ready', lastError: sessions.map((session) => session.lastError).filter(Boolean).at(-1) } : undefined
  }

  listRuntimes() { return [...this.sessions.values()].map((session) => session.info()) }

  async start({ cwd, sessionId, model, thinking, fast, permissionMode, instructions, tenant, predictions, hubServers }: EngineLaunch) {
    const sdk = await this.load()
    if (sessionId) {
      const saved = await sdk.getSessionInfo(sessionId)
      if (!saved) throw new Error('This Claude conversation no longer exists')
      if (!saved.cwd || workspaceKey(saved.cwd) !== workspaceKey(cwd)) throw new Error('This Claude conversation belongs to another workspace')
    }
    const id = sessionId ?? randomUUID()
    const runtimeId = `${provider}:${id}`
    const session = new ClaudeSession({
      sdk, cwd, model, thinking, fast, permissionMode, instructions, sessionId: id, resume: Boolean(sessionId),
      executable: this.executable(cwd), env: claudeEnvironment(), settingSources: claudeSettingSources(cwd),
      mcp: tenant, hubServers: hubServers ?? [],
      predictions: predictions ? this.options.promptPredictions : undefined,
      onEvent: (event) => { if (this.sessions.get(runtimeId) === session) this.host.onEvent({ runtimeId, event }) },
    })
    await this.sessions.get(runtimeId)?.close()
    try {
      await session.open()
      this.host.assertActive()
    } catch (error) {
      await session.close()
      throw error
    }
    this.sessions.set(runtimeId, session)
    return session.info()
  }

  async stop(backendId: string) {
    const session = this.sessions.get(backendId)
    if (!session) return false
    this.sessions.delete(backendId)
    await session.close()
    return true
  }

  async detach(backendId: string) { return this.stop(backendId) }

  async command(backendId: string, raw: Record<string, unknown> & { type: string }): Promise<Record<string, unknown>> {
    const session = this.sessions.get(backendId)
    if (!session) throw new Error('Claude session is not running')
    const command = decodeCommand(raw)
    const respond = (result: Record<string, unknown> = {}) => ({ type: 'response', command: command.type, success: true, ...result })
    switch (command.type) {
      case 'prompt': return respond(await session.prompt(command.message, command.images))
      case 'steer': return respond(session.steer(command.message, command.images))
      case 'follow_up': return respond(await session.followUp(command.message, command.images))
      case 'compact': return respond(await session.prompt('/compact'))
      case 'abort': await session.abort(command.waitForEnd); return respond({ cancelled: true })
      case 'set_model': await session.setModel(command.modelId.replace(/^claude\//, '')); break
      case 'set_thinking_level': await session.setThinking(command.level); break
      case 'set_permission_mode': await session.setPermissionMode(command.mode); break
      case 'set_service_tier': await session.setFast(command.serviceTier === 'priority'); break
      case 'extension_ui_response': return respond({ success: session.respond(command.id, command.confirmed === true) })
    }
    return respond({ ...session.info() })
  }

  commands(backendId: string) { return this.sessions.get(backendId)?.commands ?? [] }

  async listModels(): Promise<ApexModelCatalog> {
    const { query } = await this.load()
    const prompts = new PromptStream()
    // Reading the list costs no tokens: no prompt is ever sent.
    const probe = query({
      prompt: prompts,
      options: {
        env: claudeEnvironment(), pathToClaudeCodeExecutable: this.executable(),
        settingSources: [], strictMcpConfig: true, persistSession: false, tools: [],
      },
    })
    try {
      const models = await withTimeout(probe.supportedModels(), 10_000, 'Claude model discovery timed out')
      return claudeCatalog(models, this.options.version)
    } finally {
      prompts.end()
      probe.close()
    }
  }

  async sessionCwd(sessionId: string) {
    const cwd = this.sessions.get(`${provider}:${sessionId}`)?.cwd ?? (await (await this.load()).getSessionInfo(sessionId))?.cwd
    if (!cwd) throw new Error('Cannot verify the Claude conversation workspace')
    return cwd
  }

  async listThreads(): Promise<EngineThreadSummary[]> {
    const threads = await (await this.load()).listSessions({ limit: THREAD_LIMIT })
    return threads.map(({ sessionId: id, cwd, customTitle, summary, firstPrompt, createdAt, lastModified }) => ({
      id, cwd, title: customTitle ?? summary, preview: firstPrompt, createdAt, updatedAt: lastModified,
    }))
  }

  async readThread(sessionId: string, cwd?: string) {
    try {
      const sdk = await this.load()
      if (cwd) {
        const saved = (await sdk.getSessionInfo(sessionId))?.cwd
        if (!saved || workspaceKey(saved) !== workspaceKey(cwd)) throw new Error('Cannot verify the Claude conversation workspace')
      }
      return claudeHistory(await sdk.getSessionMessages(sessionId))
    } catch (error) {
      if (cwd) throw error
      return []
    }
  }

  async dispose() {
    const sessions = [...this.sessions.values()]
    this.sessions.clear()
    await Promise.all(sessions.map((session) => session.close()))
  }
}

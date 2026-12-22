import { NATIVE_ENGINES } from 'apex-core/native-engines'
import { CodexAppServerClient, resolveCodexExecutable } from './codex-app-server'
import type { EngineDriverHost, EngineLaunch, NativeEngineDriver } from './engine-driver'

export interface CodexDriverOptions {
  version: string
  backgroundCompaction?: () => boolean
  promptPredictions?: () => boolean
  approvalPolicy?: 'never' | 'on-request'
  sandbox?: 'read-only' | 'workspace-write' | 'danger-full-access'
  client?: CodexAppServerClient
  resolve?: () => string
}

export class CodexDriver implements NativeEngineDriver {
  readonly workspaceCatalog = false
  readonly reportsStop = false
  private client?: CodexAppServerClient

  constructor(private readonly options: CodexDriverOptions, private readonly host: EngineDriverHost) {
    this.client = options.client
  }

  get started() { return Boolean(this.client) }
  get supervisedByDefault() { return this.options.approvalPolicy === 'on-request' }

  executable() { return this.options.resolve ? this.options.resolve() : resolveCodexExecutable() }

  private ensure(): CodexAppServerClient {
    this.host.assertActive()
    return this.client ??= new CodexAppServerClient({
      version: this.options.version,
      backgroundCompaction: this.options.backgroundCompaction,
      approvalPolicy: this.options.approvalPolicy ?? 'never',
      sandbox: this.options.sandbox,
      onEvent: this.host.onEvent,
    })
  }

  daemon() {
    const snapshot = this.client?.snapshot
    return snapshot && { value: snapshot.value, lastError: snapshot.context.lastError }
  }

  listRuntimes() { return this.client?.listRuntimes() ?? [] }

  async start({ sessionId, tenant, instructions, isSubagent, predictions, parentTurnId, parentBackendId, cwd, model, thinking, fast, permissionMode }: EngineLaunch) {
    const client = this.ensure()
    return client.startThread({
      cwd, model, thinking, permissionMode, fast, threadId: sessionId, mcpServers: { apex: tenant.codexMcpConfig },
      developerInstructions: instructions, threadSource: isSubagent ? 'subagent' : 'user',
      promptPredictions: predictions ? this.options.promptPredictions : undefined,
      parentTurnId: parentTurnId ?? (parentBackendId?.startsWith(`${NATIVE_ENGINES['codex-app-server'].provider}:`) ? client.getActiveTurnId(parentBackendId) : undefined),
    })
  }

  async stop(backendId: string) { return this.client ? this.client.stopThread(backendId) : false }

  async detach(backendId: string) { return this.ensure().stopThread(backendId) }

  async command(backendId: string, command: Record<string, unknown> & { type: string }) {
    const result = await this.ensure().sendCommand(backendId, command.type === 'follow_up' ? { ...command, type: 'steer' } : command)
    // Codex does not echo an answered approval.
    if (command.type === 'extension_ui_response' && result.success !== false) {
      this.host.onEvent({ runtimeId: backendId, event: { type: 'extension_ui_resolved', id: command.id } })
    }
    return result
  }

  async listModels() { return this.ensure().listModels() }
  async sessionCwd(sessionId: string) { return this.ensure().sessionCwd(sessionId) }
  async listThreads() { return this.ensure().listThreads() }
  async readThread(sessionId: string, cwd?: string) { return this.ensure().readThread(sessionId, cwd) }
  async computerUse(backendId: string) { return this.client ? this.client.computerUseCapability(backendId) : 'unknown' as const }
  async dispose() { this.client?.dispose() }
}

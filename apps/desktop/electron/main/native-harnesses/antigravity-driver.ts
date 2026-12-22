import { AntigravityAcpClient, resolveAgyExecutable, type AntigravityCommand } from './antigravity-acp'
import type { EngineDriverHost, EngineLaunch, NativeEngineDriver } from './engine-driver'

export interface AntigravityDriverOptions {
  version: string
  promptPredictions?: () => boolean
  autoApprove?: boolean
  client?: AntigravityAcpClient
  resolve?: () => string
}

export class AntigravityDriver implements NativeEngineDriver {
  readonly workspaceCatalog = true
  readonly reportsStop = true
  private readonly autoApprove: boolean
  private client?: AntigravityAcpClient

  constructor(private readonly options: AntigravityDriverOptions, private readonly host: EngineDriverHost) {
    this.client = options.client
    this.autoApprove = options.autoApprove ?? true
  }

  get started() { return Boolean(this.client) }
  get supervisedByDefault() { return !this.autoApprove }

  executable() { return this.options.resolve ? this.options.resolve() : resolveAgyExecutable() }

  private ensure(cwd?: string): AntigravityAcpClient {
    this.host.assertActive()
    return this.client ??= new AntigravityAcpClient({
      cwd,
      clientVersion: this.options.version,
      autoApprove: this.autoApprove,
      deferOverflow: true,
      onEvent: this.host.onEvent,
    })
  }

  daemon() {
    const snapshot = this.client?.getDaemonSnapshot()
    return snapshot && { value: snapshot.value, lastError: snapshot.context.lastError }
  }

  listRuntimes() { return this.client?.listRuntimes() ?? [] }

  async start({ cwd, sessionId, model, permissionMode, thinking, tenant, instructions, predictions }: EngineLaunch) {
    return this.ensure(cwd).startSession({
      cwd, sessionId, model, permissionMode, thinkingLevel: thinking, mcpServers: [tenant.acpServerConfig], systemPromptAppend: instructions,
      promptPredictions: predictions ? this.options.promptPredictions : undefined,
    })
  }

  async stop(backendId: string) {
    if (!this.client) return false
    await this.client.stopSession(backendId)
    return true
  }

  async detach(backendId: string) {
    await this.ensure().stopSession(backendId, true)
    return true
  }

  async command(backendId: string, command: Record<string, unknown> & { type: string }): Promise<Record<string, unknown>> {
    const client = this.ensure()
    if (command.type === 'extension_ui_response') {
      const id = typeof command.id === 'string' ? command.id : ''
      const resolved = client.ownsPermission?.(backendId, id) !== false && client.respondToPermission(id, {
        value: typeof command.value === 'string' ? command.value : undefined,
        cancelled: command.cancelled === true || command.confirmed === false,
      })
      return { type: 'response', command: command.type, success: resolved }
    }
    if (command.type === 'set_service_tier') return { type: 'response', command: command.type, success: true }
    const result = await client.sendCommand(backendId, command as AntigravityCommand)
    return { type: 'response', command: command.type, success: true, ...(typeof result === 'object' ? result : {}) }
  }

  async listModels(cwd?: string) { return this.ensure(cwd).discoverModels(cwd) }
  async sessionCwd(sessionId: string) { return this.ensure().sessionCwd(sessionId) }
  async dispose() { await this.client?.dispose().catch(() => undefined) }
}

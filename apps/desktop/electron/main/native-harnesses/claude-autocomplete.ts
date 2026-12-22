import { randomUUID } from 'node:crypto'
import type { Query, SDKMessage } from '@anthropic-ai/claude-agent-sdk'
import type { ApexEventEnvelope } from 'apex-core/types/api'
import { claudeEnvironment, resolveClaudeExecutable } from './claude-environment'
import { PromptStream, type ClaudeSdk } from './claude-session'

const OPEN_TIMEOUT_MS = 20_000
const IDLE_MS = 15 * 60_000

export interface ClaudeAutocompleteOptions {
  onEvent(envelope: ApexEventEnvelope): void
  resolve?: () => string
  loadSdk?: () => Promise<Pick<ClaudeSdk, 'query'>>
}

interface Child {
  query: Query
  prompts: PromptStream
  interrupted: boolean
  idle?: ReturnType<typeof setTimeout>
}

/**
 * Bare Claude processes for type-ahead: no tools, settings, hooks, MCP servers or memory, and nothing
 * saved to disk. Chat sessions load all of those, which would slow suggestions down and leak into them.
 */
export class ClaudeAutocompleteClient {
  private readonly children = new Map<string, Child>()
  private disposed = false

  constructor(private readonly options: ClaudeAutocompleteOptions) {}

  async start({ cwd, model, instruction }: { cwd: string; model: string; instruction: string }) {
    const sdk = await (this.options.loadSdk ?? (() => import('@anthropic-ai/claude-agent-sdk')))()
    if (this.disposed) throw new Error('Claude type-ahead is closed')
    const prompts = new PromptStream()
    const query = sdk.query({
      prompt: prompts,
      options: {
        cwd, model, env: claudeEnvironment(), pathToClaudeCodeExecutable: this.options.resolve ? this.options.resolve() : resolveClaudeExecutable({ cwd }),
        systemPrompt: instruction, thinking: { type: 'disabled' }, includePartialMessages: true,
        tools: [], settingSources: [], strictMcpConfig: true, persistSession: false,
        // Auto memory loads even without setting sources.
        settings: { autoMemoryEnabled: false }, settingsDelivery: 'initialize',
      },
    })
    const runtimeId = `claude:${randomUUID()}`
    const child: Child = { query, prompts, interrupted: false }
    this.children.set(runtimeId, child)
    const exited = this.pump(runtimeId, child).then(() => { throw new Error('Claude Code exited before type-ahead was ready') })
    exited.catch(() => undefined)
    // Closing the process ends the pump, which rejects the race below.
    const timeout = setTimeout(() => this.stop(runtimeId), OPEN_TIMEOUT_MS)
    try {
      await Promise.race([query.initializationResult(), exited])
    } catch (error) {
      this.stop(runtimeId)
      throw error
    } finally { clearTimeout(timeout) }
    this.rest(runtimeId, child)
    return { runtimeId }
  }

  prompt(runtimeId: string, message: string) {
    const child = this.child(runtimeId)
    clearTimeout(child.idle)
    child.interrupted = false
    child.prompts.push({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: message } })
  }

  async interrupt(runtimeId: string) {
    const child = this.child(runtimeId)
    child.interrupted = true
    await child.query.interrupt()
  }

  stop(runtimeId: string) {
    const child = this.children.get(runtimeId)
    if (!child) return
    this.children.delete(runtimeId)
    clearTimeout(child.idle)
    child.prompts.end()
    child.query.close()
  }

  dispose() {
    this.disposed = true
    for (const runtimeId of [...this.children.keys()]) this.stop(runtimeId)
  }

  private child(runtimeId: string) {
    const child = this.children.get(runtimeId)
    if (!child) throw new Error('Claude type-ahead is not running')
    return child
  }

  /** An unused process still holds memory, and a new one is ready in well under a second. */
  private rest(runtimeId: string, child: Child) {
    clearTimeout(child.idle)
    child.idle = setTimeout(() => this.exit(runtimeId), IDLE_MS)
    child.idle.unref?.()
  }

  private exit(runtimeId: string) {
    if (!this.children.has(runtimeId)) return
    this.stop(runtimeId)
    this.options.onEvent({ runtimeId, event: { type: 'runtime_exit' } })
  }

  private async pump(runtimeId: string, child: Child) {
    try {
      for await (const message of child.query) if (this.children.get(runtimeId) === child) this.receive(runtimeId, child, message)
    } catch { /* A crash is reported as an exit. Suggestions are best effort. */ }
    this.exit(runtimeId)
  }

  private receive(runtimeId: string, child: Child, message: SDKMessage) {
    if (message.type === 'stream_event') {
      const { event } = message
      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
        this.options.onEvent({ runtimeId, event: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: event.delta.text } } })
      }
    } else if (message.type === 'result') {
      this.rest(runtimeId, child)
      const stopReason = child.interrupted ? 'aborted' : message.is_error ? 'error' : 'stop'
      this.options.onEvent({ runtimeId, event: { type: 'agent_end', stopReason } })
    }
  }
}

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PassThrough } from 'node:stream'
import type { ApexEventEnvelope } from 'apex-core/types/api'
import { EditorAutocompleteService } from '../../apps/desktop/electron/main/native-harnesses/editor-autocomplete'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AcpJsonRpcPeer,
  decodeAcpSessionUpdateParams,
  JsonRpcClosedError,
  JsonRpcRemoteError,
  MAX_ACP_FRAME_BYTES,
} from '../../apps/desktop/electron/main/native-harnesses/acp-jsonrpc'
import {
  initialTurn,
  isContextOverflowError,
  PROMPT_TIMEOUT_ERROR_CODE,
  PromptTimeoutError,
  trackTurn,
} from '../../apps/desktop/electron/main/native-harnesses/continuity'
import {
  ANTIGRAVITY_PROVIDER_ID,
  ANTIGRAVITY_SUBAGENT_TOOL_NAME,
  AntigravityAcpClient,
  classifyAntigravitySubagentTool,
  createAcpTranslationState,
  hydrateAntigravitySpilledOutputs,
  isAllowedAntigravityTier,
  isAntigravityAuthError,
  mapAcpModelsToCatalog,
  resolveAgyExecutable,
  resolveAntigravitySpilledOutput,
  sanitizeAgyEnv,
  translateAcpSessionUpdate,
  type AcpProcessSpawner,
} from '../../apps/desktop/electron/main/native-harnesses/antigravity-acp'

interface RpcMessage {
  jsonrpc: '2.0'
  id?: number | string
  method?: string
  params?: Record<string, unknown>
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

class FakeAgyServer {
  readonly clientToServer = new PassThrough()
  readonly serverToClient = new PassThrough()
  readonly received: RpcMessage[] = []
  readonly spawnCalls: Array<{ executable: string; argv: readonly string[]; cwd: string; env: NodeJS.ProcessEnv }> = []
  terminated = false

  private buffer = ''
  private resolveExit!: (info: { code: number | null; signal: string | null }) => void
  readonly exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
    this.resolveExit = resolve
  })

  private readonly requestHandlers = new Map<string, (params: Record<string, unknown>, id: number | string) => void>()
  private readonly responseWaiters = new Map<number | string, (msg: RpcMessage) => void>()
  private serverRequestId = 9000

  constructor() {
    this.clientToServer.setEncoding('utf8')
    this.clientToServer.on('data', (chunk: string) => {
      this.buffer += chunk
      let idx = this.buffer.indexOf('\n')
      while (idx >= 0) {
        const line = this.buffer.slice(0, idx).trim()
        this.buffer = this.buffer.slice(idx + 1)
        if (line) {
          const msg = JSON.parse(line) as RpcMessage
          this.received.push(msg)
          if (msg.method !== undefined && msg.id !== undefined) {
            const handler = this.requestHandlers.get(msg.method)
            if (handler) {
              handler(msg.params ?? {}, msg.id)
            } else {
              this.respond(msg.id, {})
            }
          } else if (msg.method === undefined && msg.id !== undefined) {
            const waiter = this.responseWaiters.get(msg.id)
            if (waiter) {
              this.responseWaiters.delete(msg.id)
              waiter(msg)
            }
          }
        }
        idx = this.buffer.indexOf('\n')
      }
    })
  }

  onRequest(method: string, handler: (params: Record<string, unknown>, id: number | string) => void): void {
    this.requestHandlers.set(method, handler)
  }

  respond(id: number | string, result: unknown): void {
    this.serverToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`)
  }

  respondError(id: number | string, code: number, message: string): void {
    this.serverToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`)
  }

  notify(method: string, params: unknown): void {
    this.serverToClient.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
  }

  sendServerRequest(method: string, params: unknown): Promise<RpcMessage> {
    const id = ++this.serverRequestId
    return new Promise((resolve) => {
      this.responseWaiters.set(id, resolve)
      this.serverToClient.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  spawner: AcpProcessSpawner = (executable, argv, options) => {
    this.spawnCalls.push({ executable, argv, cwd: options.cwd, env: options.env })
    return {
      stdin: this.clientToServer,
      stdout: this.serverToClient,
      exited: this.exited,
      terminate: () => {
        this.terminated = true
        this.serverToClient.end()
        this.resolveExit({ code: 0, signal: null })
      },
    }
  }
}

function defaultInitResult(overrides: Record<string, unknown> = {}) {
  return {
    protocolVersion: 1,
    agentInfo: { name: 'antigravity', version: '1.5.22' },
    agentCapabilities: {
      promptCapabilities: { image: true },
      sessionCapabilities: { resume: {}, load: {} },
      mcpCapabilities: { http: true },
      _meta: { antigravity: { systemPrompt: { append: true } } },
    },
    ...overrides,
  }
}

function defaultSessionResult(sessionId = 'sess-1') {
  return {
    sessionId,
    configOptions: [
      {
        id: 'model',
        category: 'model',
        currentValue: 'gemini-4-neon',
        options: [
          { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
          { value: 'gemini-3-pro', name: 'Gemini 3 Pro' },
        ],
      },
      {
        id: 'thought_level',
        category: 'thought_level',
        currentValue: 'medium',
        options: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
        ],
      },
    ],
    models: {
      currentModelId: 'gemini-4-neon',
      availableModels: [
        { modelId: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
        { modelId: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
        { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
        { modelId: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (xhigh)' },
        { modelId: 'gemini-3-pro-low', name: 'Gemini 3 Pro (Low)' },
        { modelId: 'gemini-3-pro-high', name: 'Gemini 3 Pro (High)' },
      ],
    },
  }
}

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('Antigravity ACP environment hygiene & executable resolution', () => {
  it('strips Google/Gemini API key and Vertex env vars case-insensitively', () => {
    const cleaned = sanitizeAgyEnv({
      PATH: '/usr/bin',
      HOME: '/home/dev',
      GEMINI_API_KEY: 'secret-1',
      google_api_key: 'secret-2',
      GOOGLE_GENAI_USE_VERTEXAI: '1',
      GOOGLE_APPLICATION_CREDENTIALS: '/tmp/creds.json',
      GOOGLE_CLOUD_PROJECT: 'my-proj',
      GOOGLE_CLOUD_LOCATION: 'us-central1',
      APEX_KEEP: 'ok',
    })

    expect(cleaned.PATH).toBe('/usr/bin')
    expect(cleaned.NO_PROXY).toBe('127.0.0.1,localhost')
    expect(cleaned.APEX_KEEP).toBe('ok')
    expect(cleaned.GEMINI_API_KEY).toBeUndefined()
    expect(cleaned.google_api_key).toBeUndefined()
    expect(cleaned.GOOGLE_GENAI_USE_VERTEXAI).toBeUndefined()
    expect(cleaned.GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined()
    expect(cleaned.GOOGLE_CLOUD_PROJECT).toBeUndefined()
    expect(cleaned.GOOGLE_CLOUD_LOCATION).toBeUndefined()
  })

  it('resolves an executable outside the workspace and rejects binaries inside the workspace', () => {
    const workspace = mkdtempSync(join(tmpdir(), 'apex-agy-ws-'))
    const externalBin = mkdtempSync(join(tmpdir(), 'apex-agy-bin-'))
    tempDirs.push(workspace, externalBin)

    const exeName = process.platform === 'win32' ? 'agy.exe' : 'agy'
    const workspaceExe = join(workspace, exeName)
    const externalExe = join(externalBin, exeName)
    writeFileSync(workspaceExe, '#!/bin/sh\necho fake\n')
    writeFileSync(externalExe, '#!/bin/sh\necho fake\n')
    if (process.platform !== 'win32') {
      chmodSync(workspaceExe, 0o755)
      chmodSync(externalExe, 0o755)
    }

    expect(() =>
      resolveAgyExecutable(undefined, {
        cwd: workspace,
        env: { PATH: workspace },
        homeDir: workspace,
      }),
    ).toThrow(/outside the workspace/i)

    const resolvedFromPath = resolveAgyExecutable(undefined, {
      cwd: workspace,
      env: { PATH: `${workspace}${process.platform === 'win32' ? ';' : ':'}${externalBin}` },
      homeDir: workspace,
    })
    expect(resolvedFromPath).toContain(exeName)
    expect(resolvedFromPath.startsWith(workspace)).toBe(false)

    const resolvedFromEnv = resolveAgyExecutable(undefined, {
      cwd: workspace,
      env: { AGY_BINARY: externalExe },
      homeDir: workspace,
    })
    expect(resolvedFromEnv).toBe(resolvedFromPath)
  })
})

describe('AcpJsonRpcPeer framing, timeouts, and abort handling', () => {
  it('enforces the 16 MiB frame limit and rejects pending requests on close', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    let closedErr: Error | undefined

    const peer = new AcpJsonRpcPeer(input, output, {
      onRequest: () => null,
      onNotification: () => undefined,
      onClose: (err) => {
        closedErr = err
      },
    })

    const pending = peer.request('slow/op', {})
    const oversized = 'a'.repeat(MAX_ACP_FRAME_BYTES + 16)
    input.write(oversized)

    await expect(pending).rejects.toThrow(JsonRpcClosedError)
    expect(peer.isClosed).toBe(true)
    expect(closedErr?.message).toMatch(/16 MiB/)
  })

  it('supports request timeout and AbortSignal cancellation', async () => {
    const input = new PassThrough()
    const output = new PassThrough()
    const peer = new AcpJsonRpcPeer(input, output, {
      onRequest: () => null,
      onNotification: () => undefined,
    })

    await expect(peer.request('hang/timeout', {}, { timeoutMs: 25 })).rejects.toThrow(/no response within 25ms/)

    const controller = new AbortController()
    const abortedReq = peer.request('hang/abort', {}, { signal: controller.signal })
    controller.abort(new Error('user aborted'))
    await expect(abortedReq).rejects.toThrow('user aborted')

    peer.close(new Error('done'))
  })
})

describe('Pure translators: translateAcpSessionUpdate & mapAcpModelsToCatalog', () => {
  it('uses ACP titles for generic kinds, upgrades placeholders, and preserves established tool names', () => {
    const state = createAcpTranslationState()
    const call = { sessionUpdate: 'tool_call', toolCallId: 'a', kind: ' OTHER ', title: ' update_steps ' } as const
    expect(translateAcpSessionUpdate(call, state)[0].toolName).toBe('update_steps')
    const update = { sessionUpdate: 'tool_call_update', toolCallId: 'a', kind: 'other' } as const
    expect(translateAcpSessionUpdate(update, state)[0].toolName).toBe('update_steps')
    expect(translateAcpSessionUpdate({ ...call, title: ' ' }, state)[0].toolName).toBe('tool')
    state.tools.set('a', { toolCallId: 'a', toolName: 'other', args: {} })
    expect(translateAcpSessionUpdate({ ...update, title: 'manage_task' }, state)[0].toolName).toBe('manage_task')
    state.tools.set('b', { toolCallId: 'b', toolName: 'tool', args: {} })
    expect(translateAcpSessionUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'b', kind: 'read', title: 'Read file' }, state)[0].toolName).toBe('read')
    state.tools.set('c', { toolCallId: 'c', toolName: 'execute', args: {} })
    expect(translateAcpSessionUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'c', title: 'Ran npm test', status: 'completed' }, state)[0].toolName).toBe('execute')
    state.tools.set('m', { toolCallId: 'm', toolName: 'mcp__apex__apex_task_status', args: {} })
    expect(translateAcpSessionUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'm', title: 'Task status' }, state)[0].toolName).toBe('mcp__apex__apex_task_status')
    expect(translateAcpSessionUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'm', kind: 'execute', status: 'completed' }, state)[0].toolName).toBe('mcp__apex__apex_task_status')
  })

  it.each([
    [true, 'cancelled', false],
    [true, 'failed', true],
    [false, 'cancelled', true],
    ['true', 'cancelled', true],
  ] as const)('handles IsDaemon=%s and %s with isError=%s', (IsDaemon, status, isError) => {
    const state = createAcpTranslationState()
    translateAcpSessionUpdate({ sessionUpdate: 'tool_call', toolCallId: 'd', title: 'run_command', rawInput: { IsDaemon } }, state)
    expect(translateAcpSessionUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'd', rawInput: {}, status }, state))
      .toMatchObject([{ type: 'tool_execution_end', toolName: 'run_command', isError }])
  })

  it('retains sparse tool output and completes tools which start in terminal status', () => {
    const state = createAcpTranslationState()
    translateAcpSessionUpdate({ sessionUpdate: 'tool_call', toolCallId: 'a', rawOutput: 'retained' }, state)
    const end = translateAcpSessionUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'completed' }, state)
    expect(end).toMatchObject([{ type: 'tool_execution_end', result: { content: [{ text: 'retained' }] } }])
    expect(translateAcpSessionUpdate({ sessionUpdate: 'tool_call', toolCallId: 'b', status: 'failed' }, state))
      .toMatchObject([{ type: 'tool_execution_start' }, { type: 'tool_execution_end', isError: true }])
    expect(state.tools.size).toBe(0)
  })

  it('translates text chunks, thought chunks, tool lifecycle, usage, and config updates', () => {
    const state = createAcpTranslationState()

    expect(
      translateAcpSessionUpdate(
        { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Planning...' } },
        state,
      ),
    ).toEqual([{ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'Planning...' } }])

    expect(
      translateAcpSessionUpdate(
        { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello!' } },
        state,
      ),
    ).toEqual([{ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Hello!' } }])

    expect(
      translateAcpSessionUpdate(
        {
          sessionUpdate: 'tool_call',
          toolCallId: 'tc-1',
          kind: 'execute',
          title: 'Run tests',
          rawInput: { command: 'npm test' },
        },
        state,
      ),
    ).toEqual([
      {
        type: 'tool_execution_start',
        toolCallId: 'tc-1',
        toolName: 'execute',
        args: { command: 'npm test' },
      },
    ])

    expect(
      translateAcpSessionUpdate(
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc-1',
          status: 'in_progress',
          rawOutput: 'running...',
        },
        state,
      ),
    ).toEqual([
      {
        type: 'tool_execution_update',
        toolCallId: 'tc-1',
        toolName: 'execute',
        args: { command: 'npm test' },
        partialResult: { content: [{ type: 'text', text: 'running...' }], details: 'running...' },
      },
    ])

    expect(
      translateAcpSessionUpdate(
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc-1',
          status: 'completed',
          rawOutput: [{ type: 'text', text: 'all green' }],
        },
        state,
      ),
    ).toEqual([
      {
        type: 'tool_execution_end',
        toolCallId: 'tc-1',
        toolName: 'execute',
        result: { content: [{ type: 'text', text: 'all green' }], details: [{ type: 'text', text: 'all green' }] },
        isError: false,
      },
    ])

    expect(
      translateAcpSessionUpdate(
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc-2',
          kind: 'edit',
          status: 'failed',
          rawOutput: { error: 'permission denied' },
        },
        state,
      ),
    ).toEqual([
      {
        type: 'tool_execution_end',
        toolCallId: 'tc-2',
        toolName: 'edit',
        result: {
          content: [{ type: 'text', text: 'permission denied' }],
          details: { error: 'permission denied' },
        },
        isError: true,
      },
    ])

    expect(translateAcpSessionUpdate({ sessionUpdate: 'usage_update', used: 25000, size: 100000 }, state)).toEqual([
      {
        type: 'context_usage',
        tokens: 25000,
        contextWindow: 100000,
        percent: 25,
        contextUsage: { tokens: 25000, contextWindow: 100000, percent: 25 },
      },
    ])

    expect(
      translateAcpSessionUpdate(
        {
          sessionUpdate: 'config_option_update',
          configOptions: [
            { id: 'model', category: 'model', currentValue: 'gemini-4-neon' },
            { id: 'thought_level', category: 'thought_level', currentValue: 'high' },
          ],
        },
        state,
      ),
    ).toEqual([])
    expect(state.currentModelId).toBe('gemini-4-neon')
    expect(state.currentThinkingLevel).toBe('high')
  })

  it('classifies Antigravity start_subagent tool_call and preserves antigravity_subagent across start, update, and end', () => {
    const state = createAcpTranslationState()

    expect(
      classifyAntigravitySubagentTool({
        kind: 'other',
        title: 'Run helper subagent',
        rawInput: { subagent_type: 'explore', task: 'Map files' },
      }),
    ).toBe(true)
    expect(
      classifyAntigravitySubagentTool({
        kind: 'execute',
        title: 'Run tests',
        rawInput: { command: 'npm test' },
      }),
    ).toBe(false)

    expect(
      translateAcpSessionUpdate(
        {
          sessionUpdate: 'tool_call',
          toolCallId: 'sub-1',
          kind: 'start_subagent',
          title: 'Explore architecture',
          rawInput: { role: 'scout', task: 'Trace native harness lifecycle' },
        },
        state,
      ),
    ).toEqual([
      {
        type: 'tool_execution_start',
        toolCallId: 'sub-1',
        toolName: ANTIGRAVITY_SUBAGENT_TOOL_NAME,
        args: { title: 'Explore architecture', role: 'scout', task: 'Trace native harness lifecycle' },
      },
    ])

    expect(
      translateAcpSessionUpdate(
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'sub-1',
          status: 'in_progress',
          rawOutput: 'Reading manager.ts...',
        },
        state,
      ),
    ).toEqual([
      {
        type: 'tool_execution_update',
        toolCallId: 'sub-1',
        toolName: ANTIGRAVITY_SUBAGENT_TOOL_NAME,
        args: { title: 'Explore architecture', role: 'scout', task: 'Trace native harness lifecycle' },
        partialResult: { content: [{ type: 'text', text: 'Reading manager.ts...' }], details: 'Reading manager.ts...' },
      },
    ])

    expect(
      translateAcpSessionUpdate(
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'sub-1',
          status: 'completed',
          rawOutput: [{ type: 'text', text: 'Architecture summary ready.' }],
        },
        state,
      ),
    ).toEqual([
      {
        type: 'tool_execution_end',
        toolCallId: 'sub-1',
        toolName: ANTIGRAVITY_SUBAGENT_TOOL_NAME,
        result: {
          content: [{ type: 'text', text: 'Architecture summary ready.' }],
          details: [{ type: 'text', text: 'Architecture summary ready.' }],
        },
        isError: false,
      },
    ])
  })

  it.each([
    ['apex', 'apex'],
    ['apex_4b41E2e4', 'apex'],
    ['other_4b41e2e4', 'other_4b41e2e4'],
    ['apex_4b41e2e', 'apex_4b41e2e'],
    ['apex_4b41e2eg', 'apex_4b41e2eg'],
  ])('translates MCP server %s consistently when ACP repeats rawInput', (serverName, expected) => {
    const state = createAcpTranslationState([{ type: 'http', name: 'apex' }])
    const call = { toolCallId: 'call', rawInput: { ServerName: serverName, ToolName: 'apex_task_wait' } }
    const toolName = `mcp__${expected}__apex_task_wait`
    expect(translateAcpSessionUpdate({ ...call, sessionUpdate: 'tool_call' }, state)[0]).toMatchObject({ type: 'tool_execution_start', toolName })
    expect(translateAcpSessionUpdate({ ...call, sessionUpdate: 'tool_call_update' }, state)[0]).toMatchObject({ type: 'tool_execution_update', toolName })
    expect(translateAcpSessionUpdate({ ...call, sessionUpdate: 'tool_call_update', status: 'completed' }, state)[0]).toMatchObject({ type: 'tool_execution_end', toolName })
  })

  it('unwraps Antigravity MCP execute tool calls and decodes ACP array content on tool_call_update', () => {
    const state = createAcpTranslationState()
    const startDecoded = decodeAcpSessionUpdateParams({
      sessionId: 'sess-1',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'mcp-call-1',
        kind: 'execute',
        rawInput: {
          ServerName: 'apex',
          ToolName: 'apex_delegate_task',
          Arguments: { model: 'codex/gpt-6.3-astra', role: 'Astra', thinking: 'high', task: 'Check status', wait: false },
        },
      },
    })
    expect(startDecoded).toBeDefined()
    expect(translateAcpSessionUpdate(startDecoded!.update, state)).toEqual([
      {
        type: 'tool_execution_start',
        toolCallId: 'mcp-call-1',
        toolName: 'mcp__apex__apex_delegate_task',
        args: { model: 'codex/gpt-6.3-astra', role: 'Astra', thinking: 'high', task: 'Check status', wait: false },
      },
    ])

    const endJson = JSON.stringify({ taskId: 'ntask_1', status: 'running', model: 'codex/gpt-6.3-astra', thinking: 'high' })
    const endDecoded = decodeAcpSessionUpdateParams({
      sessionId: 'sess-1',
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'mcp-call-1',
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: endJson } }],
      },
    })
    expect(endDecoded).toBeDefined()
    expect(translateAcpSessionUpdate(endDecoded!.update, state)).toEqual([
      {
        type: 'tool_execution_end',
        toolCallId: 'mcp-call-1',
        toolName: 'mcp__apex__apex_delegate_task',
        result: {
          content: [{ type: 'text', text: endJson }],
          details: [{ type: 'content', content: { type: 'text', text: endJson } }],
        },
        isError: false,
      },
    ])
  })

  it('maps ACP models and effort levels into an ApexModelCatalog with provider antigravity', () => {
    const catalog = mapAcpModelsToCatalog(defaultSessionResult(), { acceptsImages: true, apexVersion: '2.0.0' })
    expect(catalog.apexVersion).toBe('2.0.0')
    expect(catalog.providers).toEqual([
      {
        id: ANTIGRAVITY_PROVIDER_ID,
        name: 'Antigravity',
        authMethod: 'oauth',
        configured: true,
        modelCount: 2,
        availableModelCount: 2,
        enabled: true,
      },
    ])

    const neon = catalog.models.find((m) => m.id === 'gemini-4-neon')
    expect(neon).toMatchObject({
      key: 'antigravity/gemini-4-neon',
      provider: 'antigravity',
      id: 'gemini-4-neon',
      name: 'Gemini 4 Neon',
      reasoning: true,
      input: ['text', 'image'],
      availableThinkingLevels: ['low', 'medium', 'high', 'xhigh'],
      available: true,
      enabled: true,
    })
  })
})

describe('Antigravity prompt inactivity', () => {
  let client: AntigravityAcpClient | undefined

  afterEach(async () => {
    vi.useRealTimers()
    await client?.dispose()
    client = undefined
  })

  async function startTurn(autoApprove = false) {
    const server = new FakeAgyServer()
    server.onRequest('initialize', (_, id) => server.respond(id, defaultInitResult()))
    server.onRequest('session/new', (_, id) => server.respond(id, defaultSessionResult()))
    const prompts: Array<number | string> = []
    server.onRequest('session/prompt', (_, id) => prompts.push(id))
    const dialogs: string[] = []
    const activeClient = new AntigravityAcpClient({
      spawner: server.spawner, autoApprove, requestTimeoutMs: 5000, promptTimeoutMs: 100,
      onEvent: ({ event }) => {
        if (event.type === 'extension_ui_request' && typeof event.id === 'string') dialogs.push(event.id)
      },
    })
    client = activeClient
    const { runtimeId } = await activeClient.startSession({ cwd: '/repo' })
    vi.useFakeTimers()
    const turn = activeClient.sendCommand(runtimeId, { type: 'prompt', message: 'Delegate' })
    const update = (sessionId = 'sess-1') => server.notify('session/update', {
      sessionId, update: { sessionUpdate: 'usage_update', used: 1, size: 100 },
    })
    const permission = (toolCallId: string) => server.sendServerRequest('session/request_permission', {
      sessionId: 'sess-1', toolCall: { toolCallId, title: 'Run tests', kind: 'execute' },
      options: [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }],
    })
    const cancels = () => server.received.filter(m => m.method === 'session/cancel')
    return { client: activeClient, server, runtimeId, prompts, dialogs, turn, update, permission, cancels }
  }

  it('keeps a prompt alive across repeated updates beyond the original deadline', async () => {
    const { server, prompts, turn, update, cancels } = await startTurn()
    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(80)
      update()
    }
    server.respond(prompts[0]!, { stopReason: 'end_turn' })
    await expect(turn).resolves.toMatchObject({ stopReason: 'end_turn' })
    expect(cancels()).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels a silent prompt even when another session reports activity', async () => {
    const { turn, update, cancels } = await startTurn()
    const rejected = expect(turn).rejects.toThrow('session/prompt: no response within 100ms')
    await vi.advanceTimersByTimeAsync(99)
    update('another-session')
    expect(cancels()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    await rejected
    expect(cancels()).toMatchObject([{ params: { sessionId: 'sess-1' } }])
  })

  it('waits for every permission dialog before restarting the full idle interval', async () => {
    const { client: activeClient, turn, permission, dialogs, update, cancels } = await startTurn()
    const rejected = expect(turn).rejects.toThrow('no response within 100ms')
    await vi.advanceTimersByTimeAsync(80)
    const first = permission('one')
    const second = permission('two')
    await vi.advanceTimersByTimeAsync(300)
    expect(dialogs).toHaveLength(2)
    activeClient.respondToPermission(dialogs[0]!, { optionId: 'allow' })
    await first
    update()
    await vi.advanceTimersByTimeAsync(300)
    expect(cancels()).toHaveLength(0)
    activeClient.respondToPermission(dialogs[1]!, { optionId: 'allow' })
    await second
    await vi.advanceTimersByTimeAsync(99)
    expect(cancels()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    await rejected
    expect(cancels()).toHaveLength(1)
  })

  it('counts automatic permission approval as activity', async () => {
    const { turn, permission, server, prompts } = await startTurn(true)
    await vi.advanceTimersByTimeAsync(80)
    await permission('auto')
    await vi.advanceTimersByTimeAsync(80)
    server.respond(prompts[0]!, { stopReason: 'end_turn' })
    await expect(turn).resolves.toMatchObject({ stopReason: 'end_turn' })
  })

  it('disposes the original timer and refreshes the steering prompt on updates', async () => {
    const { client: activeClient, server, runtimeId, prompts, turn, update, cancels } = await startTurn()
    await vi.advanceTimersByTimeAsync(80)
    await activeClient.sendCommand(runtimeId, { type: 'steer', message: 'Continue' })
    expect(prompts).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(80)
    update()
    await vi.advanceTimersByTimeAsync(80)
    server.respond(prompts[1]!, { stopReason: 'end_turn' })
    await expect(turn).resolves.toMatchObject({ stopReason: 'end_turn' })
    expect(cancels()).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('Antigravity stalled-tool watchdog and timeout diagnostics', () => {
  let client: AntigravityAcpClient | undefined

  afterEach(async () => {
    vi.useRealTimers()
    await client?.dispose()
    client = undefined
  })

  async function startWatchdogTurn(options: {
    promptTimeoutMs?: number
    stalledToolTimeoutMs?: number
    autoApprove?: boolean
    agentVersion?: string
  } = {}) {
    const server = new FakeAgyServer()
    server.onRequest('initialize', (_, id) =>
      server.respond(
        id,
        defaultInitResult(options.agentVersion ? { agentInfo: { name: 'antigravity', version: options.agentVersion } } : {}),
      ),
    )
    server.onRequest('session/new', (_, id) => server.respond(id, defaultSessionResult()))
    const prompts: Array<{ id: number | string; params: Record<string, unknown> }> = []
    server.onRequest('session/prompt', (params, id) => prompts.push({ id, params }))
    const events: ApexEventEnvelope[] = []
    const dialogs: string[] = []
    const activeClient = new AntigravityAcpClient({
      spawner: server.spawner,
      autoApprove: options.autoApprove ?? false,
      requestTimeoutMs: 5_000,
      promptTimeoutMs: options.promptTimeoutMs ?? 500,
      stalledToolTimeoutMs: options.stalledToolTimeoutMs ?? 50,
      onEvent: (env) => {
        events.push(env)
        if (env.event.type === 'extension_ui_request' && typeof env.event.id === 'string') dialogs.push(env.event.id)
      },
    })
    client = activeClient
    const { runtimeId } = await activeClient.startSession({ cwd: '/repo' })
    vi.useFakeTimers()
    const turn = activeClient.sendCommand(runtimeId, { type: 'prompt', message: 'Inspect live UI' })
    const notify = (update: Record<string, unknown>) =>
      server.notify('session/update', { sessionId: 'sess-1', update })
    const permission = (toolCallId: string) => server.sendServerRequest('session/request_permission', {
      sessionId: 'sess-1',
      toolCall: { toolCallId, title: 'Run eval', kind: 'execute' },
      options: [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }],
    })
    const cancels = () => server.received.filter((m) => m.method === 'session/cancel')
    return { client: activeClient, server, runtimeId, prompts, events, dialogs, turn, notify, permission, cancels }
  }

  it('nudges once via prompt steer without leaking raw commands or contaminating provider tool output', async () => {
    const { server, prompts, events, turn, notify, cancels } = await startWatchdogTurn()
    notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'call-hung',
      kind: 'execute',
      rawInput: {
        CommandLine: 'curl -H "Authorization: Bearer super-secret-token" https://example.test | agent-browser --cdp 9333 eval --stdin',
        toolSummary: 'Inspect live EditCard rows',
      },
    })
    notify({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-hung',
      status: 'in_progress',
      rawOutput: 'partial stdout',
    })

    await vi.advanceTimersByTimeAsync(49)
    expect(prompts).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(1)
    expect(prompts).toHaveLength(2)
    const steerPayload = JSON.stringify(prompts[1]!.params)
    expect(steerPayload).toContain('[Apex watchdog]')
    expect(steerPayload).toContain('Inspect live EditCard rows')
    expect(steerPayload).not.toContain('super-secret-token')
    expect(steerPayload).not.toContain('Authorization')
    expect(events).toContainEqual(expect.objectContaining({
      event: expect.objectContaining({
        type: 'tool_execution_update',
        toolCallId: 'call-hung',
        partialResult: {
          content: [{ type: 'text', text: expect.stringContaining('partial stdout\n[Apex watchdog]') }],
          details: 'partial stdout',
        },
      }),
    }))

    // Subsequent completion without fresh output must preserve original provider output, not the watchdog note.
    notify({ sessionUpdate: 'tool_call_update', toolCallId: 'call-hung', status: 'completed' })
    expect(events).toContainEqual(expect.objectContaining({
      event: expect.objectContaining({
        type: 'tool_execution_end',
        toolCallId: 'call-hung',
        isError: false,
        result: {
          content: [{ type: 'text', text: 'partial stdout' }],
          details: 'partial stdout',
        },
      }),
    }))
    server.respond(prompts[1]!.id, { stopReason: 'end_turn' })
    await expect(turn).resolves.toMatchObject({ stopReason: 'end_turn' })
    expect(cancels()).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('triggers recovery even under periodic unrelated notifications and cancels if tool stays stuck', async () => {
    const { prompts, events, turn, notify, cancels } = await startWatchdogTurn()
    const rejected = expect(turn).rejects.toThrow(
      /session\/prompt: no response within 50ms \(stalled while running execute \("Inspect live DOM"\); did not recover after automatic nudge and was cancelled\)/,
    )
    notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'call-stuck',
      kind: 'execute',
      rawInput: {
        CommandLine: 'TOKEN=secret-123 agent-browser --cdp 9333 eval --stdin',
        toolSummary: 'Inspect live DOM',
      },
    })

    // Periodic usage_update and daemon updates must not starve the stalled-tool watchdog.
    notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'daemon-noisy',
      kind: 'execute',
      rawInput: { CommandLine: 'npm run dev:inspect', IsDaemon: true },
    })
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(10)
      notify({ sessionUpdate: 'usage_update', used: 100 + i, size: 1000 })
      notify({ sessionUpdate: 'tool_call_update', toolCallId: 'daemon-noisy', status: 'in_progress', rawOutput: `tick ${i}` })
    }
    await vi.advanceTimersByTimeAsync(10)
    expect(prompts).toHaveLength(2)
    expect(cancels()).toHaveLength(0)

    // Even if unrelated updates and thinking continue without closing the stuck tool, the second interval aborts.
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(10)
      notify({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Still waiting...' } })
    }
    await vi.advanceTimersByTimeAsync(10)
    await rejected
    expect(prompts).toHaveLength(2)
    expect(cancels()).toMatchObject([{ params: { sessionId: 'sess-1' } }])
    const errorEvent = events.find((e) => e.event.type === 'error')?.event
    expect(errorEvent).toMatchObject({
      type: 'error',
      errorCode: PROMPT_TIMEOUT_ERROR_CODE,
      error: expect.stringContaining('Inspect live DOM'),
    })
    expect(String(errorEvent?.error)).not.toContain('secret-123')
    expect(events).toContainEqual(expect.objectContaining({
      event: expect.objectContaining({
        type: 'agent_end',
        stopReason: 'error',
        errorCode: PROMPT_TIMEOUT_ERROR_CODE,
        errorMessage: expect.stringContaining('Inspect live DOM'),
      }),
    }))
    expect(vi.getTimerCount()).toBe(0)
  })

  it('never misclassifies overflow-looking timeout diagnostics as context overflow', async () => {
    const { events, turn, notify } = await startWatchdogTurn({ agentVersion: '1.4.0' })
    notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'ctx-1',
      kind: 'execute',
      rawInput: { toolSummary: 'Check context window token limit' },
    })
    const settled = turn.catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(50)
    const error = await settled
    expect(error).toBeInstanceOf(PromptTimeoutError)
    expect(isContextOverflowError(error)).toBe(false)
    let state = initialTurn
    for (const { event } of events) state = trackTurn(state, event)
    expect(state.matches('failed')).toBe(true)
    expect(state.matches('overflow')).toBe(false)
  })

  it('ignores IsDaemon and Apex delegation waits while still watching unrelated servers with matching suffixes', async () => {
    const { server, prompts, turn, notify, cancels } = await startWatchdogTurn({ promptTimeoutMs: 300, stalledToolTimeoutMs: 50 })
    notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'daemon-1',
      kind: 'execute',
      rawInput: { CommandLine: 'npm run dev:inspect', IsDaemon: true },
    })
    notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'wait-1',
      kind: 'execute',
      rawInput: { ServerName: 'apex', ToolName: 'apex_task_wait', Arguments: { taskId: 'ntask_1' } },
    })
    notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'wait-bare',
      kind: 'execute',
      rawInput: { ToolName: 'apex_delegate_task', Arguments: { task: 'x' } },
    })

    await vi.advanceTimersByTimeAsync(150)
    expect(prompts).toHaveLength(1)
    expect(cancels()).toHaveLength(0)

    // An unrelated MCP server whose tool name ends with __apex_task_wait is still watchable.
    notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'other-server-wait',
      kind: 'execute',
      rawInput: { ServerName: 'thirdparty', ToolName: 'apex_task_wait', Arguments: {} },
    })
    await vi.advanceTimersByTimeAsync(50)
    expect(prompts).toHaveLength(2)

    server.respond(prompts[1]!.id, { stopReason: 'end_turn' })
    await expect(turn).resolves.toMatchObject({ stopReason: 'end_turn' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not re-arm the watchdog on late updates after abort with waitForEnd', async () => {
    const { client: activeClient, server, runtimeId, prompts, turn, notify } = await startWatchdogTurn({
      promptTimeoutMs: 300,
      stalledToolTimeoutMs: 50,
    })
    notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'call-1',
      kind: 'execute',
      rawInput: { toolSummary: 'Long command' },
    })
    await activeClient.sendCommand(runtimeId, { type: 'abort', waitForEnd: true })
    // Late nonterminal tool update arrives before daemon sends terminal prompt reply.
    notify({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-1',
      status: 'in_progress',
      rawOutput: 'late output',
    })
    await vi.advanceTimersByTimeAsync(200)
    expect(prompts).toHaveLength(1)

    server.respond(prompts[0]!.id, { stopReason: 'cancelled' })
    await expect(turn).resolves.toMatchObject({ stopReason: 'cancelled' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels the daemon turn and settles cleanly without leaking timers if an automatic watchdog steer is rejected', async () => {
    const { server, prompts, turn, notify, cancels } = await startWatchdogTurn()
    const rejected = expect(turn).rejects.toThrow('steer rejected')
    notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'call-reject',
      kind: 'execute',
      rawInput: { toolSummary: 'Hung command' },
    })
    await vi.advanceTimersByTimeAsync(50)
    expect(prompts).toHaveLength(2)
    server.respondError(prompts[1]!.id, -32000, 'steer rejected')
    await rejected
    expect(cancels()).toMatchObject([{ params: { sessionId: 'sess-1' } }])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not leak Turn 1 daemon tools or late non-terminal updates into Turn 2 watchdog deadlines', async () => {
    const { client: activeClient, server, runtimeId, prompts, turn, notify, cancels } = await startWatchdogTurn({
      promptTimeoutMs: 500,
      stalledToolTimeoutMs: 50,
    })
    // Turn 1 starts an IsDaemon tool and finishes.
    notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'daemon-turn-1',
      kind: 'execute',
      rawInput: { CommandLine: 'npm run dev:inspect', IsDaemon: true },
    })
    server.respond(prompts[0]!.id, { stopReason: 'end_turn' })
    await expect(turn).resolves.toMatchObject({ stopReason: 'end_turn' })

    // Late non-terminal daemon output arrives after Turn 1 ended without original rawInput.
    notify({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'daemon-turn-1',
      status: 'in_progress',
      rawOutput: 'dev server ready',
    })
    await vi.advanceTimersByTimeAsync(100)

    // Turn 2 streams normally and must never be nudged or cancelled by Turn 1's daemon.
    const turn2 = activeClient.sendCommand(runtimeId, { type: 'prompt', message: 'Next turn' })
    expect(prompts).toHaveLength(2)
    notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Working...' } })
    await vi.advanceTimersByTimeAsync(150)
    expect(prompts).toHaveLength(2)
    expect(cancels()).toHaveLength(0)

    server.respond(prompts[1]!.id, { stopReason: 'end_turn' })
    await expect(turn2).resolves.toMatchObject({ stopReason: 'end_turn' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('resets nudged state when a stalled tool resumes real output, and omits single-token ACP titles from diagnostics', async () => {
    const { server, prompts, turn, notify, cancels } = await startWatchdogTurn()
    notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'token-title',
      kind: 'other',
      title: 'ghp_SecretSingleTokenTitle123456',
      rawInput: { toolSummary: 'Sync repo' },
    })

    // First stall triggers nudge #1 without leaking single-token title.
    await vi.advanceTimersByTimeAsync(50)
    expect(prompts).toHaveLength(2)
    const steerText = (prompts[1]!.params.prompt as Array<{ text?: string }>)[0]?.text ?? ''
    expect(steerText).toContain('tool ("Sync repo")')
    expect(steerText).not.toContain('ghp_SecretSingleTokenTitle123456')

    // Tool resumes producing fresh output -> clears nudged state for this tool.
    notify({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'token-title',
      status: 'in_progress',
      rawOutput: 'fetched 50 objects',
    })

    // A later stall gets a fresh nudge (#2) instead of aborting prematurely.
    await vi.advanceTimersByTimeAsync(50)
    expect(prompts).toHaveLength(3)
    expect(cancels()).toHaveLength(0)

    server.respond(prompts[2]!.id, { stopReason: 'end_turn' })
    await expect(turn).resolves.toMatchObject({ stopReason: 'end_turn' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('pauses the stalled-tool watchdog while waiting on a permission dialog', async () => {
    const { client: activeClient, server, prompts, dialogs, turn, notify, permission } = await startWatchdogTurn()
    notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'perm-tool',
      kind: 'execute',
      rawInput: { CommandLine: 'npm test', toolSummary: 'Run unit tests' },
    })
    await vi.advanceTimersByTimeAsync(30)
    const pendingPerm = permission('perm-tool')
    await vi.advanceTimersByTimeAsync(200)
    expect(prompts).toHaveLength(1)

    activeClient.respondToPermission(dialogs[0]!, { optionId: 'allow' })
    await pendingPerm
    await vi.advanceTimersByTimeAsync(49)
    expect(prompts).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(prompts).toHaveLength(2)

    server.respond(prompts[1]!.id, { stopReason: 'end_turn' })
    await expect(turn).resolves.toMatchObject({ stopReason: 'end_turn' })
  })

  it('preserves activity refresh for every tool approved across overlapping permission dialogs', async () => {
    const { client: activeClient, server, prompts, dialogs, turn, notify, permission } = await startWatchdogTurn()
    notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'perm-one',
      kind: 'execute',
      rawInput: { toolSummary: 'First command' },
    })
    notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'perm-two',
      kind: 'execute',
      rawInput: { toolSummary: 'Second command' },
    })
    await vi.advanceTimersByTimeAsync(45)
    const first = permission('perm-one')
    const second = permission('perm-two')
    await vi.advanceTimersByTimeAsync(100)
    expect(dialogs).toHaveLength(2)

    // Approving perm-one while perm-two is still open must preserve perm-one's full fresh budget on resume.
    activeClient.respondToPermission(dialogs[0]!, { optionId: 'allow' })
    await first
    await vi.advanceTimersByTimeAsync(100)
    expect(prompts).toHaveLength(1)

    activeClient.respondToPermission(dialogs[1]!, { optionId: 'allow' })
    await second
    await vi.advanceTimersByTimeAsync(49)
    expect(prompts).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(prompts).toHaveLength(2)

    server.respond(prompts[1]!.id, { stopReason: 'end_turn' })
    await expect(turn).resolves.toMatchObject({ stopReason: 'end_turn' })
  })

  it('never leaks command-bearing ACP titles into watchdog steers or timeout diagnostics', async () => {
    const { prompts, turn, notify, cancels } = await startWatchdogTurn()
    const rejected = expect(turn).rejects.toThrow(
      /session\/prompt: no response within 50ms \(stalled while running tool \("Fetch profile"\); did not recover after automatic nudge and was cancelled\)/,
    )
    notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'title-secret',
      kind: 'other',
      title: 'curl -H "Authorization: Bearer top-secret-jwt" https://api.example/me',
      rawInput: { toolSummary: 'Fetch profile' },
    })

    await vi.advanceTimersByTimeAsync(50)
    expect(prompts).toHaveLength(2)
    expect(JSON.stringify(prompts[1]!.params)).not.toContain('top-secret-jwt')
    expect(JSON.stringify(prompts[1]!.params)).not.toContain('Authorization')

    await vi.advanceTimersByTimeAsync(50)
    await rejected
    expect(cancels()).toHaveLength(1)
  })

  it('aborts with tool diagnostics when daemon lacks promptSteer support', async () => {
    const { prompts, turn, notify, cancels } = await startWatchdogTurn({ agentVersion: '1.4.0' })
    const rejected = expect(turn).rejects.toThrow(
      /session\/prompt: no response within 50ms \(stalled while running execute \("Long script"\); cancelled the stalled turn\)/,
    )
    notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'legacy-1',
      kind: 'execute',
      rawInput: { toolSummary: 'Long script' },
    })

    await vi.advanceTimersByTimeAsync(50)
    await rejected
    expect(prompts).toHaveLength(1)
    expect(cancels()).toHaveLength(1)
  })

  it('enriches hard promptTimeoutMs errors with sanitized safe tool labels without raw commands', async () => {
    const { turn, notify, cancels } = await startWatchdogTurn({ promptTimeoutMs: 100, stalledToolTimeoutMs: 0 })
    const rejected = expect(turn).rejects.toThrow(
      /session\/prompt: no response within 100ms \(stalled while running execute \("Run \\u202ebad"\); cancelled the stalled turn\)/,
    )
    notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'hard-1',
      kind: 'execute',
      rawInput: { toolSummary: 'Run \u202ebad', CommandLine: 'echo SECRET_VALUE' },
    })

    await vi.advanceTimersByTimeAsync(100)
    await rejected
    expect(cancels()).toHaveLength(1)
  })

  it('does not falsely nudge or cancel a backgrounded run_command once the model moves on', async () => {
    const { server, prompts, turn, notify, cancels } = await startWatchdogTurn({
      promptTimeoutMs: 5_000,
      stalledToolTimeoutMs: 50,
    })
    notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'bg-build-1',
      kind: 'execute',
      rawInput: {
        CommandLine: 'npm run package:win',
        WaitMsBeforeAsync: 10_000,
        NotificationTimeoutSeconds: 300,
        toolSummary: 'Build Windows installer',
      },
    })
    // Command backgrounds and the model tells the user it is waiting for completion.
    await vi.advanceTimersByTimeAsync(10)
    notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Building the Windows installer now.' } })

    // Even well past 2x stalledToolTimeoutMs (with no updates on bg-build-1), the watchdog stays quiet.
    await vi.advanceTimersByTimeAsync(400)
    expect(prompts).toHaveLength(1)
    expect(cancels()).toHaveLength(0)

    notify({ sessionUpdate: 'tool_call_update', toolCallId: 'bg-build-1', status: 'completed', rawOutput: 'Built installer' })
    server.respond(prompts[0]!.id, { stopReason: 'end_turn' })
    await expect(turn).resolves.toMatchObject({ stopReason: 'end_turn' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('honors NotificationTimeoutSeconds on silent run_command calls before firing the stalled-tool watchdog', async () => {
    const { server, prompts, turn, notify, cancels } = await startWatchdogTurn({
      promptTimeoutMs: 5_000,
      stalledToolTimeoutMs: 50,
    })
    notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'silent-bg-1',
      kind: 'execute',
      rawInput: {
        CommandLine: 'npm run package:win',
        WaitMsBeforeAsync: 10_000,
        NotificationTimeoutSeconds: 0.2,
        toolSummary: 'Build silent installer',
      },
    })

    // Default 50ms timeout passes without nudging because NotificationTimeoutSeconds (200ms) + grace (50ms) = 250ms.
    await vi.advanceTimersByTimeAsync(249)
    expect(prompts).toHaveLength(1)
    expect(cancels()).toHaveLength(0)

    // At 250ms, if still completely silent, the watchdog nudges.
    await vi.advanceTimersByTimeAsync(1)
    expect(prompts).toHaveLength(2)
    expect(cancels()).toHaveLength(0)

    server.respond(prompts[1]!.id, { stopReason: 'end_turn' })
    await expect(turn).resolves.toMatchObject({ stopReason: 'end_turn' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('treats active post-nudge agent responses as recovery instead of aborting prematurely', async () => {
    const { server, prompts, turn, notify, cancels } = await startWatchdogTurn({
      promptTimeoutMs: 5_000,
      stalledToolTimeoutMs: 50,
    })
    notify({
      sessionUpdate: 'tool_call',
      toolCallId: 'slow-1',
      kind: 'execute',
      rawInput: { toolSummary: 'Long packaging step' },
    })

    // First stall triggers nudge #1.
    await vi.advanceTimersByTimeAsync(50)
    expect(prompts).toHaveLength(2)
    expect(cancels()).toHaveLength(0)

    // Agent responds to the nudge by checking status with another tool and reporting progress.
    await vi.advanceTimersByTimeAsync(20)
    notify({ sessionUpdate: 'tool_call', toolCallId: 'check-1', kind: 'other', rawInput: { Action: 'status' } })
    notify({ sessionUpdate: 'tool_call_update', toolCallId: 'check-1', status: 'completed', rawOutput: 'RUNNING' })
    notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Still packaging, waiting for completion.' } })

    // Advancing 49ms from the agent's last response must not abort (fresh interval + nudged state cleared).
    await vi.advanceTimersByTimeAsync(49)
    expect(prompts).toHaveLength(2)
    expect(cancels()).toHaveLength(0)

    // Only after a full new 50ms stall does nudge #2 fire (not an immediate abort).
    await vi.advanceTimersByTimeAsync(1)
    expect(prompts).toHaveLength(3)
    expect(cancels()).toHaveLength(0)

    server.respond(prompts[2]!.id, { stopReason: 'end_turn' })
    await expect(turn).resolves.toMatchObject({ stopReason: 'end_turn' })
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('AntigravityAcpClient end-to-end protocol lifecycle', () => {
  it.each([true, false])('drops Neon effort when switching to Hydrogen (configOptions returned: %s)', async withOptions => {
    const server = new FakeAgyServer()
    const initial = defaultSessionResult()
    const hydrogen = 'gemini-4-hydrogen'
    initial.configOptions[0].options.push({ value: hydrogen, name: 'Hydrogen' })
    initial.models.availableModels.push({ modelId: hydrogen, name: 'Hydrogen' })
    expect(mapAcpModelsToCatalog(initial).models.find(model => model.id === hydrogen))
      .toMatchObject({ reasoning: false, availableThinkingLevels: [] })
    server.onRequest('initialize', (_params, id) => server.respond(id, defaultInitResult()))
    server.onRequest('session/new', (_params, id) => server.respond(id, initial))
    server.onRequest('session/set_config_option', (params, id) => {
      if (params.configId !== 'model') return server.respondError(id, -1, 'unsupported thought_level')
      server.respond(id, withOptions ? { configOptions: [{ id: 'model', category: 'model', currentValue: hydrogen }] } : {})
    })
    server.onRequest('session/close', (_params, id) => server.respond(id, {}))
    const client = new AntigravityAcpClient({ spawner: server.spawner, onEvent: vi.fn() })
    try {
      const runtime = await client.startSession({ cwd: '/repo', model: hydrogen, thinkingLevel: 'low' })
      expect(runtime).toMatchObject({ model: { id: hydrogen }, availableThinkingLevels: [] })
      expect(runtime.thinkingLevel).toBeUndefined()
      expect(server.received.filter(message => message.method === 'session/set_config_option')).toEqual([
        expect.objectContaining({ params: expect.objectContaining({ configId: 'model', value: hydrogen }) }),
      ])
    } finally {
      await client.dispose()
    }
  })

  it('skips effort configuration when Hydrogen has no thought level option', async () => {
    const server = new FakeAgyServer()
    server.onRequest('initialize', (_params, id) => server.respond(id, defaultInitResult()))
    server.onRequest('session/new', (_params, id) => server.respond(id, {
      sessionId: 'hydrogen',
      configOptions: [{ id: 'model', category: 'model', currentValue: 'gemini-4-hydrogen' }],
    }))
    server.onRequest('session/set_config_option', (_params, id) => server.respond(id, {}))
    server.onRequest('session/close', (_params, id) => server.respond(id, {}))
    const client = new AntigravityAcpClient({ spawner: server.spawner, onEvent: vi.fn() })
    try {
      await client.startSession({ cwd: '/repo', model: 'gemini-4-hydrogen', thinkingLevel: 'low' })
      expect(server.received.map(message => message.method)).not.toContain('session/set_config_option')
    } finally {
      await client.dispose()
    }
  })

  it('cancels a private autocomplete prompt before closing its session', async () => {
    const server = new FakeAgyServer()
    server.onRequest('initialize', (_params, id) => server.respond(id, defaultInitResult()))
    server.onRequest('session/new', (_params, id) => server.respond(id, defaultSessionResult('inline')))
    server.onRequest('session/set_config_option', (_params, id) => server.respond(id, {}))
    server.onRequest('session/close', (_params, id) => server.respond(id, {}))
    let started!: () => void
    const prompting = new Promise<void>(resolve => { started = resolve })
    server.onRequest('session/prompt', () => started())
    const service = new EditorAutocompleteService({
      authorizeCwd: async cwd => cwd,
      getSettings: () => ({ editorAutocomplete: true, composerAutocomplete: true, editorAutocompleteModels: { codex: '', antigravity: '', claude: '' } }),
      getAntigravityClient: (cwd, onEvent) => new AntigravityAcpClient({ cwd, spawner: server.spawner, onEvent }),
    })
    try {
      const result = service.complete({ requestId: 'a', cwd: '/repo', engine: 'antigravity-acp', path: 'a.ts', language: 'typescript', prefix: 'x.', suffix: '' })
      await prompting
      service.cancel('a')
      expect(await result).toBeNull()
      expect(server.received.slice(-2)).toMatchObject([
        { method: 'session/cancel', params: { sessionId: 'inline' } },
        { method: 'session/close', params: { sessionId: 'inline' } },
      ])
    } finally {
      await service.dispose()
    }
  })

  it('completes initialize handshake, strips env secrets, opens/resumes sessions, and sets model/effort', async () => {
    const server = new FakeAgyServer()
    server.onRequest('initialize', (_params, id) => server.respond(id, defaultInitResult()))
    server.onRequest('session/new', (_params, id) => server.respond(id, defaultSessionResult('sess-new')))
    server.onRequest('session/resume', (params, id) =>
      server.respond(id, defaultSessionResult(String(params.sessionId))),
    )
    server.onRequest('session/set_config_option', (params, id) => {
      const configId = String(params.configId)
      const value = String(params.value)
      server.respond(id, {
        configOptions: [
          { id: 'model', category: 'model', currentValue: configId === 'model' ? value : 'gemini-4-neon' },
          { id: 'thought_level', category: 'thought_level', currentValue: configId === 'thought_level' ? value : 'high' },
        ],
      })
    })
    server.onRequest('session/close', (_params, id) => server.respond(id, {}))

    const prevKey = process.env.GEMINI_API_KEY
    process.env.GEMINI_API_KEY = 'must-be-stripped'
    const events: ApexEventEnvelope[] = []
    const client = new AntigravityAcpClient({
      clientVersion: '1.2.3',
      spawner: server.spawner,
      onEvent: (env) => events.push(env),
    })

    try {
      expect(client.getDaemonSnapshot().value).toBe('idle')

      const runtime = await client.startSession({
        cwd: '/repo/demo',
        mcpServers: [{ type: 'http', name: 'apex', url: 'http://127.0.0.1:4321/mcp' }],
        model: 'antigravity/gemini-4-neon',
        thinkingLevel: 'high',
      })

      expect(server.spawnCalls).toHaveLength(1)
      expect(server.spawnCalls[0]!.argv).toEqual(['acp', '--stdio', '--process-per-session', '--sandbox'])
      expect(server.spawnCalls[0]!.env.GEMINI_API_KEY).toBeUndefined()

      expect(client.getDaemonSnapshot().value).toBe('ready')
      expect(client.getDaemonSnapshot().context.capabilities).toMatchObject({
        image: true,
        resume: true,
        mcpHttp: true,
        systemPromptAppend: true,
        promptSteer: true,
      })

      expect(runtime.runtimeId).toBe('antigravity:sess-new')
      expect(runtime.model?.id).toBe('gemini-4-neon')
      expect(runtime.thinkingLevel).toBe('high')

      const initCall = server.received.find((m) => m.method === 'initialize')
      expect(initCall?.params).toMatchObject({
        protocolVersion: 1,
        clientInfo: { name: 'apex', version: '1.2.3' },
      })

      const newSessionCall = server.received.find((m) => m.method === 'session/new')
      expect(newSessionCall?.params).toMatchObject({
        cwd: '/repo/demo',
        mcpServers: [{ type: 'http', name: 'apex', url: 'http://127.0.0.1:4321/mcp' }],
      })

      const resumed = await client.startSession({ cwd: '/repo/demo', sessionId: 'sess-existing' })
      expect(resumed.runtimeId).toBe('antigravity:sess-existing')
      expect(server.received.some((m) => m.method === 'session/resume' && m.params?.sessionId === 'sess-existing')).toBe(
        true,
      )
      expect(client.listRuntimes()).toHaveLength(2)

      await client.sendCommand('antigravity:sess-new', { type: 'set_model', modelId: 'gemini-3-pro' })
      await client.sendCommand('antigravity:sess-new', { type: 'set_thinking_level', level: 'low' })

      const catalog = await client.discoverModels('/repo/demo')
      expect(catalog.models.some((m) => m.id === 'gemini-4-neon')).toBe(true)

      await client.stopSession('antigravity:sess-new')
      expect(client.listRuntimes()).toHaveLength(1)
      expect(events.some((e) => e.runtimeId === 'antigravity:sess-new' && e.event.type === 'runtime_exit')).toBe(true)

      await client.dispose()
      expect(client.getDaemonSnapshot().value).toBe('stopped')
      expect(server.terminated).toBe(true)
    } finally {
      if (prevKey === undefined) delete process.env.GEMINI_API_KEY
      else process.env.GEMINI_API_KEY = prevKey
    }
  })

  it('retires the crashed generation and refuses auth recovery while another session is active', async () => {
    const server = new FakeAgyServer()
    server.onRequest('initialize', (_, id) => server.respond(id, defaultInitResult()))
    server.onRequest('session/new', (_, id) => server.respond(id, defaultSessionResult('live')))
    const events: ApexEventEnvelope[] = []
    const client = new AntigravityAcpClient({ spawner: server.spawner, onEvent: event => events.push(event) })
    const runtime = await client.startSession({ cwd: '/repo', permissionMode: 'supervised' })
    expect(runtime.permissionMode).toBe('supervised')
    server.onRequest('session/new', (_, id) => server.respondError(id, 401, 'unauthorized'))
    await expect(client.startSession({ cwd: '/repo' })).rejects.toThrow('agy login')
    expect(server.terminated).toBe(false)
    server.notify('session/update', { sessionId: 'live', update: { sessionUpdate: 'tool_call', toolCallId: 'a' } })
    server.serverToClient.end()
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(events.slice(-2).map(e => e.event.type)).toEqual(['tool_execution_end', 'runtime_exit'])
    expect(client.listRuntimes()).toEqual([])
    await expect(client.sendCommand(runtime.runtimeId, { type: 'prompt', message: 'stale' })).rejects.toThrow('Unknown')
    expect(server.spawnCalls).toHaveLength(1)
    await client.dispose()
  })

  it('keeps the original runtime on a failed sandbox switch and never relaunches after disposal', async () => {
    const source = new FakeAgyServer(), target = new FakeAgyServer()
    for (const server of [source, target]) {
      server.onRequest('initialize', (_, id) => server.respond(id, defaultInitResult()))
      server.onRequest('session/resume', (_, id) => server.respond(id, defaultSessionResult()))
    }
    source.onRequest('session/new', (_, id) => source.respond(id, defaultSessionResult()))
    target.onRequest('session/set_config_option', () => target.serverToClient.end())
    const events: ApexEventEnvelope[] = []
    const client = new AntigravityAcpClient({
      spawner: (exe, argv, options) => (argv.includes('--sandbox') ? source : target).spawner(exe, argv, options),
      onEvent: event => events.push(event),
    })
    const { runtimeId } = await client.startSession({ cwd: '/repo', permissionMode: 'supervised', model: 'gemini-3-pro' })
    const switchMode = () => client.sendCommand(runtimeId, { type: 'set_permission_mode', mode: 'full' })
    await expect(switchMode()).rejects.toThrow()
    expect(events.some(({ event }) => event.type === 'runtime_exit')).toBe(false)
    expect(client.listRuntimes()).toMatchObject([{ runtimeId, permissionMode: 'supervised', model: { id: 'gemini-3-pro' } }])
    const switching = switchMode()
    const disposed = client.dispose()
    await expect(switching).rejects.toThrow('disposed')
    await disposed
    expect(source.spawnCalls).toHaveLength(1)
    expect(target.spawnCalls).toHaveLength(1)
    expect(client.listRuntimes()).toEqual([])
  })

  it('rolls back a session whose initial model configuration fails', async () => {
    const server = new FakeAgyServer()
    server.onRequest('initialize', (_, id) => server.respond(id, defaultInitResult()))
    server.onRequest('session/new', (_, id) => server.respond(id, defaultSessionResult()))
    server.onRequest('session/set_config_option', (_, id) => server.respondError(id, -1, 'unsupported model'))
    const client = new AntigravityAcpClient({ spawner: server.spawner })
    await expect(client.startSession({ cwd: '/repo', model: 'unsupported' })).rejects.toThrow('unsupported model')
    expect(client.listRuntimes()).toEqual([])
    expect(client.getDaemonSnapshot().context.activeSessions).toEqual([])
    await client.dispose()
  })

  it.each([
    { enabled: true, stopReason: 'end_turn', hint: 'Run the tests', expected: true },
    { enabled: false, stopReason: 'end_turn', hint: 'Run the tests', expected: false },
    { enabled: true, stopReason: 'cancelled', hint: 'Run the tests', expected: false },
    { enabled: true, stopReason: 'end_turn', hint: '/compact', expected: false },
  ])('keeps predictions separate from streamed replies ($enabled, $stopReason, $hint)', async ({ enabled, stopReason, hint, expected }) => {
    const server = new FakeAgyServer()
    const events: ApexEventEnvelope[] = []
    const client = new AntigravityAcpClient({ spawner: server.spawner, onEvent: (env) => events.push(env) })
    server.onRequest('initialize', (_, id) => server.respond(id, defaultInitResult()))
    server.onRequest('session/new', (_, id) => server.respond(id, defaultSessionResult('predict')))
    server.onRequest('session/prompt', (_, id) => {
      for (const text of 'Done.\\n<!--apex-next: ' + hint + ' -->') {
        server.notify('session/update', { sessionId: 'predict', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } })
      }
      server.respond(id, { stopReason })
    })
    const runtime = await client.startSession({ cwd: '/repo', systemPromptAppend: 'Keep this.', promptPredictions: () => enabled })
    const request = JSON.stringify(server.received.find(({ method }) => method === 'session/new'))
    expect(request).toContain('Keep this.')
    expect(request.includes('<!--apex-next:')).toBe(enabled)
    await client.sendCommand(runtime.runtimeId, { type: 'prompt', message: 'Fix it' })
    const updates = events.flatMap(({ event }) => event.type === 'message_update' ? [event.assistantMessageEvent] : [])
    expect(updates.map(update => (update as { delta: string }).delta).join('')).toBe(enabled ? 'Done.\\n' : 'Done.\\n<!--apex-next: ' + hint + ' -->')
    expect(events.filter(({ event }) => event.type === 'prompt_prediction')).toHaveLength(expected ? 1 : 0)
    if (expected) expect(events.slice(-2).map(({ event }) => event)).toEqual([{ type: 'agent_end', stopReason }, { type: 'prompt_prediction', text: hint }])
    expect(server.received.filter(({ method }) => method === 'session/prompt')).toHaveLength(1)
    await client.dispose()
  })

  it('streams chunks, tools, usage, and handles interactive permission dialog roundtrip', async () => {
    const server = new FakeAgyServer()
    server.onRequest('initialize', (_params, id) => server.respond(id, defaultInitResult()))
    server.onRequest('session/new', (_params, id) => server.respond(id, defaultSessionResult('sess-stream')))
    server.onRequest('session/close', (_params, id) => server.respond(id, {}))

    const events: ApexEventEnvelope[] = []
    const client = new AntigravityAcpClient({
      spawner: server.spawner,
      onEvent: (env) => events.push(env),
    })

    const runtime = await client.startSession({ cwd: '/repo/demo' })

    server.onRequest('session/prompt', (_params, id) => {
      server.notify('session/update', {
        sessionId: 'sess-stream',
        update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Checking files' } },
      })
      server.notify('session/update', {
        sessionId: 'sess-stream',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'tool-1',
          kind: 'execute',
          title: 'Run vitest',
          rawInput: { command: 'npx vitest' },
        },
      })

      void server
        .sendServerRequest('session/request_permission', {
          sessionId: 'sess-stream',
          toolCall: { toolCallId: 'tool-1', title: 'Run vitest', kind: 'execute' },
          options: [
            { optionId: 'allow-1', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'deny-1', name: 'Deny', kind: 'reject_once' },
          ],
        })
        .then((permReply) => {
          expect(permReply.result).toEqual({ outcome: { outcome: 'selected', optionId: 'allow-1' } })
          server.notify('session/update', {
            sessionId: 'sess-stream',
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'tool-1',
              status: 'completed',
              rawOutput: '10 passed',
            },
          })
          server.notify('session/update', {
            sessionId: 'sess-stream',
            update: { sessionUpdate: 'usage_update', used: 1200, size: 100000 },
          })
          server.notify('session/update', {
            sessionId: 'sess-stream',
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'All tests passed.' } },
          })
          server.respond(id, { stopReason: 'end_turn', usage: { inputTokens: 1000, outputTokens: 200 } })
        })
    })

    const unsubscribe = client.subscribe((env) => {
      if (env.event.type === 'extension_ui_request' && typeof env.event.id === 'string') {
        expect(env.event.method).toBe('select')
        expect(env.event.options).toEqual(['Allow once', 'Deny'])
        client.respondToPermission(env.event.id, { value: 'Allow once' })
      }
    })

    const result = await client.sendCommand(runtime.runtimeId, { type: 'prompt', message: 'Run the tests' })
    unsubscribe()

    expect(result).toMatchObject({ stopReason: 'end_turn' })
    const types = events.map((e) => e.event.type)
    expect(types).toContain('agent_start')
    expect(types).toContain('turn_start')
    expect(types).toContain('message_update')
    expect(types).toContain('tool_execution_start')
    expect(types).toContain('extension_ui_request')
    expect(types).toContain('extension_ui_resolved')
    expect(types).toContain('tool_execution_end')
    expect(types).toContain('context_usage')
    expect(types).toContain('message_end')
    expect(types).toContain('agent_end')

    await client.dispose()
  })

  it.each(['success', 'failure'])('finishes a steered turn on %s even if the original delegation prompt never replies', async (outcome) => {
    const server = new FakeAgyServer()
    server.onRequest('initialize', (_, id) => server.respond(id, defaultInitResult()))
    server.onRequest('session/new', (_, id) => server.respond(id, defaultSessionResult('live')))
    server.onRequest('session/close', (_, id) => server.respond(id, {}))
    const events: ApexEventEnvelope[] = []
    const client = new AntigravityAcpClient({ spawner: server.spawner, onEvent: event => events.push(event) })
    try {
      const { runtimeId } = await client.startSession({ cwd: '/repo' })
      server.onRequest('session/prompt', () => {
        server.notify('session/update', { sessionId: 'live', update: { sessionUpdate: 'tool_call', toolCallId: 'delegate' } })
      })
      const turn = client.sendCommand(runtimeId, { type: 'prompt', message: 'Delegate' })
      server.onRequest('session/prompt', (_, id) => {
        if (outcome === 'failure') server.respondError(id, -32000, 'steer failed')
        else server.respond(id, { stopReason: 'end_turn' })
      })
      await client.sendCommand(runtimeId, { type: 'follow_up', message: 'Continue' })
      if (outcome === 'failure') await expect(turn).rejects.toThrow('steer failed')
      else await expect(turn).resolves.toMatchObject({ stopReason: 'end_turn' })
      expect(client.listRuntimes()[0]?.isStreaming).toBe(false)
      expect(events.filter(e => e.event.type === 'agent_end')).toHaveLength(1)
      expect(events.filter(e => e.event.type === 'tool_execution_end')).toHaveLength(1)
      expect(server.received.some(m => m.method === 'session/cancel')).toBe(false)
    } finally {
      await client.dispose()
    }
  })

  it('supports mid-turn concurrent session/prompt steering and session/cancel abort', async () => {
    const server = new FakeAgyServer()
    server.onRequest('initialize', (_params, id) => server.respond(id, defaultInitResult()))
    server.onRequest('session/new', (_params, id) => server.respond(id, defaultSessionResult('sess-steer')))
    server.onRequest('session/close', (_params, id) => server.respond(id, {}))

    const promptIds: Array<number | string> = []
    server.onRequest('session/prompt', (_params, id) => {
      promptIds.push(id)
      if (promptIds.length === 2) {
        // agy 1.5+ ends the superseded prompt and continues under the steering prompt.
        server.respond(promptIds[0]!, { stopReason: 'end_turn' })
        server.notify('session/update', {
          sessionId: 'sess-steer',
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Steered answer.' } },
        })
        server.respond(promptIds[1]!, { stopReason: 'end_turn' })
      }
    })

    const events: ApexEventEnvelope[] = []
    const client = new AntigravityAcpClient({
      spawner: server.spawner,
      onEvent: (env) => events.push(env),
    })

    const runtime = await client.startSession({ cwd: '/repo/demo' })
    const turnPromise = client.sendCommand(runtime.runtimeId, { type: 'prompt', message: 'First task' })

    // Wait a tick for the initial session/prompt to be dispatched.
    await new Promise((resolve) => setTimeout(resolve, 10))
    const image = { type: 'image' as const, mimeType: 'image/png', data: 'YQ==' }
    const steerResult = await client.sendCommand(runtime.runtimeId, { type: 'follow_up', message: 'Actually focus on X', images: [image] })
    expect(server.received.filter(m => m.method === 'session/prompt').at(-1)?.params?.prompt).toContainEqual(image)
    expect(steerResult).toEqual({ accepted: true, steers: 1 })

    const finalResult = await turnPromise
    expect(finalResult).toEqual({ stopReason: 'end_turn' })
    expect(promptIds).toHaveLength(2)
    expect(
      events.some(
        (e) =>
          e.event.type === 'message_update' &&
          (e.event.assistantMessageEvent as { delta?: string } | undefined)?.delta === 'Steered answer.',
      ),
    ).toBe(true)

    await client.sendCommand(runtime.runtimeId, { type: 'abort' })
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(
      server.received.some((m) => m.method === 'session/cancel' && m.params?.sessionId === 'sess-steer'),
    ).toBe(true)

    await client.dispose()
  })

  it('verifies Google One subscription tiers and honors PI_AGY_ALLOWED_TIER_PREFIXES', async () => {
    expect(isAllowedAntigravityTier(undefined, {})).toBe(true)
    expect(isAllowedAntigravityTier('', {})).toBe(true)
    expect(isAllowedAntigravityTier('g1-pro-tier', {})).toBe(true)
    expect(isAllowedAntigravityTier('G1-ULTRA', {})).toBe(true)
    expect(isAllowedAntigravityTier('free-tier', {})).toBe(false)
    expect(isAllowedAntigravityTier('enterprise-pro', { PI_AGY_ALLOWED_TIER_PREFIXES: 'g1-, enterprise-' })).toBe(true)
    expect(isAllowedAntigravityTier('free-tier', { PI_AGY_ALLOWED_TIER_PREFIXES: 'g1-, enterprise-' })).toBe(false)

    const server = new FakeAgyServer()
    server.onRequest('initialize', (_params, id) => server.respond(id, defaultInitResult()))
    server.onRequest('session/close', (_params, id) => server.respond(id, {}))

    let nextTier = { id: 'free-tier', name: 'Free Tier' }
    server.onRequest('session/new', (_params, id) =>
      server.respond(id, {
        ...defaultSessionResult('sess-tier'),
        _meta: { antigravity: { tier: nextTier } },
      }),
    )

    const client = new AntigravityAcpClient({ spawner: server.spawner })
    const prevPrefixes = process.env.PI_AGY_ALLOWED_TIER_PREFIXES
    try {
      delete process.env.PI_AGY_ALLOWED_TIER_PREFIXES
      await expect(client.startSession({ cwd: '/repo/demo' })).rejects.toThrow(/free-tier.*PI_AGY_ALLOWED_TIER_PREFIXES/i)
      expect(server.received.some((m) => m.method === 'session/close' && m.params?.sessionId === 'sess-tier')).toBe(true)
      expect(client.listRuntimes()).toHaveLength(0)

      process.env.PI_AGY_ALLOWED_TIER_PREFIXES = 'g1-, corp-'
      nextTier = { id: 'corp-team', name: 'Corp Team' }
      const allowed = await client.startSession({ cwd: '/repo/demo' })
      expect(allowed.runtimeId).toBe('antigravity:sess-tier')
    } finally {
      if (prevPrefixes === undefined) delete process.env.PI_AGY_ALLOWED_TIER_PREFIXES
      else process.env.PI_AGY_ALLOWED_TIER_PREFIXES = prevPrefixes
      await client.dispose()
    }
  })

  it('detects auth errors and performs a one-shot daemon restart retry before surfacing agy login guidance', async () => {
    expect(isAntigravityAuthError(new JsonRpcRemoteError('session/new', { code: -32000, message: 'Auth required' }))).toBe(true)
    expect(isAntigravityAuthError(new Error('HTTP 401 Unauthorized'))).toBe(true)
    expect(isAntigravityAuthError(new Error('User is unauthenticated, please login'))).toBe(true)
    expect(isAntigravityAuthError(new Error('HTTP 403 Forbidden'))).toBe(true)
    expect(isAntigravityAuthError(new Error('Workspace path not found'))).toBe(false)

    // Case 1: first attempt fails with auth error, one-shot retry succeeds on restarted daemon.
    const servers: FakeAgyServer[] = []
    const spawner: AcpProcessSpawner = (executable, argv, options) => {
      const server = new FakeAgyServer()
      const idx = servers.length
      servers.push(server)
      server.onRequest('initialize', (_params, id) => server.respond(id, defaultInitResult()))
      server.onRequest('session/close', (_params, id) => server.respond(id, {}))
      server.onRequest('session/new', (_params, id) => {
        if (idx === 0) {
          server.respondError(id, -32000, 'Authentication required')
          return
        }
        server.respond(id, {
          ...defaultSessionResult('sess-recovered'),
          _meta: { antigravity: { tier: { id: 'g1-ultra-tier', name: 'Google AI Ultra' } } },
        })
      })
      return server.spawner(executable, argv, options)
    }

    const client = new AntigravityAcpClient({ spawner })
    const runtime = await client.startSession({ cwd: 'C:\\Users\\Dev\\Project' })
    expect(servers).toHaveLength(2)
    expect(servers[0]!.terminated).toBe(true)
    expect(runtime.runtimeId).toBe('antigravity:sess-recovered')
    expect(runtime.cwd).toBe('C:\\Users\\Dev\\Project')
    await client.dispose()

    // Case 2: both initial attempt and retry fail with auth error -> surfaces agy login message after 2 attempts.
    const failingServers: FakeAgyServer[] = []
    const failingSpawner: AcpProcessSpawner = (executable, argv, options) => {
      const server = new FakeAgyServer()
      failingServers.push(server)
      server.onRequest('initialize', (_params, id) => server.respond(id, defaultInitResult()))
      server.onRequest('session/new', (_params, id) => server.respondError(id, -32000, 'Unauthenticated'))
      return server.spawner(executable, argv, options)
    }

    const failingClient = new AntigravityAcpClient({ spawner: failingSpawner })
    await expect(failingClient.startSession({ cwd: '/repo/demo' })).rejects.toThrow(/agy login/i)
    expect(failingServers).toHaveLength(2)
    await failingClient.dispose()
  })

  it('gracefully omits systemPromptAppend when daemon does not advertise systemPrompt.append capability', async () => {
    const server = new FakeAgyServer()
    server.onRequest('initialize', (_params, id) =>
      server.respond(
        id,
        defaultInitResult({
          agentCapabilities: {
            promptCapabilities: { image: true },
            sessionCapabilities: { resume: {}, load: {} },
            mcpCapabilities: { http: true },
          },
        }),
      ),
    )
    server.onRequest('session/new', (_params, id) => server.respond(id, defaultSessionResult('sess-no-append')))
    server.onRequest('session/close', (_params, id) => server.respond(id, {}))

    const client = new AntigravityAcpClient({ spawner: server.spawner })
    const runtime = await client.startSession({
      cwd: '/repo/demo',
      systemPromptAppend: 'Use apex_delegate_task for parallel work.',
    })
    expect(runtime.runtimeId).toBe('antigravity:sess-no-append')

    const newSessionCall = server.received.find((m) => m.method === 'session/new')
    expect(newSessionCall?.params?._meta).toBeUndefined()

    await client.dispose()
  })
})

describe('Antigravity spilled tool output', () => {
  it('reads spill files inside the brain directory and restores them in live and stored transcripts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agy-spill-'))
    try {
      const brain = join(dir, 'brain')
      const steps = join(brain, 'session-1', '.system_generated', 'steps', '57')
      mkdirSync(steps, { recursive: true })
      const snapshot = JSON.stringify({ taskId: 'ntask_2', status: 'completed', report: 'Ship it' })
      writeFileSync(join(steps, 'output.txt'), snapshot)
      const reference = pathToFileURL(join(steps, 'output.txt')).href
      const outside = join(dir, 'elsewhere', '.system_generated', 'steps', '1')
      mkdirSync(outside, { recursive: true })
      writeFileSync(join(outside, 'output.txt'), 'secret')

      expect(resolveAntigravitySpilledOutput(reference, brain)).toBe(snapshot)
      expect(resolveAntigravitySpilledOutput(pathToFileURL(join(outside, 'output.txt')).href, brain)).toBeUndefined()
      expect(resolveAntigravitySpilledOutput('Exa responded in 120ms', brain)).toBeUndefined()

      const state = createAcpTranslationState()
      state.resolveSpilledOutput = (text) => resolveAntigravitySpilledOutput(text, brain)
      translateAcpSessionUpdate({ sessionUpdate: 'tool_call', toolCallId: 't1', status: 'in_progress', rawInput: { ServerName: 'apex', ToolName: 'apex_task_status', Arguments: { taskId: 'ntask_2' } } }, state)
      const [end] = translateAcpSessionUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', rawOutput: reference }, state)
      expect(end).toMatchObject({ type: 'tool_execution_end', toolName: 'mcp__apex__apex_task_status', result: { content: [{ type: 'text', text: snapshot }] } })

      const untouched = { id: 'a', parts: [{ type: 'text', text: reference }] }
      const stored = [untouched, { id: 'b', parts: [{ type: 'toolResult', toolCallId: 't1', name: 'mcp__apex__apex_task_status', text: reference, isError: false }] }]
      const hydrated = hydrateAntigravitySpilledOutputs(stored, (text) => resolveAntigravitySpilledOutput(text, brain))
      expect(hydrated[0]).toBe(untouched)
      expect(hydrated[1].parts[0]).toMatchObject({ type: 'toolResult', text: snapshot })
      expect(hydrateAntigravitySpilledOutputs([untouched], (text) => resolveAntigravitySpilledOutput(text, brain))).toEqual([untouched])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

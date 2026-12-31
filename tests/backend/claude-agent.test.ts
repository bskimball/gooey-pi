import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import type { Options, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApexEventEnvelope } from '../../packages/core/src/types/api'
import { createCompositeAgentManager } from '../../apps/desktop/electron/main/collaboration/composite-harness'
import { claudeCatalog, ClaudeDriver } from '../../apps/desktop/electron/main/native-harnesses/claude-driver'
import { claudeEnvironment, claudeSettingSources, resolveClaudeExecutable } from '../../apps/desktop/electron/main/native-harnesses/claude-environment'
import { claudeHistory } from '../../apps/desktop/electron/main/native-harnesses/claude-messages'
import { ClaudeSession, type ClaudeSdk } from '../../apps/desktop/electron/main/native-harnesses/claude-session'
import type { EngineLaunch } from '../../apps/desktop/electron/main/native-harnesses/engine-driver'

type Event = ApexEventEnvelope['event']
const cleanup: Array<() => unknown> = []
afterEach(async () => { vi.useRealTimers(); for (const run of cleanup.splice(0).reverse()) await run() })

const models = [
  { value: 'default', resolvedModel: 'claude-opus-5-6', displayName: 'Default (recommended)', description: '', supportedEffortLevels: ['low', 'high'] },
  { value: 'opus', resolvedModel: 'claude-opus-5-6', displayName: 'Opus 5.6', description: '', supportedEffortLevels: ['low', 'high'] },
  { value: 'fable', resolvedModel: 'claude-fable-5-2', displayName: 'Fable 5.2', description: '', supportsFastMode: true },
] as Parameters<typeof claudeCatalog>[0]

/** One fake Claude process. Tests play its messages back in the order the real CLI sent them. */
class FakeProcess {
  readonly prompts: SDKUserMessage[] = []
  private readonly out: SDKMessage[] = []
  private wake?: () => void
  private ended = false
  closed = false
  failure?: Error
  readonly interrupt = vi.fn(async () => ({ still_queued: [] as string[] }))
  readonly setModel = vi.fn(async () => undefined)
  readonly setPermissionMode = vi.fn(async () => undefined)
  readonly applyFlagSettings = vi.fn(async () => undefined)
  readonly getContextUsage = vi.fn(async () => ({ totalTokens: 50_000, maxTokens: 200_000 }))
  readonly supportedModels = vi.fn(async () => models)
  initializationResult = async (): Promise<unknown> => {
    if (this.failure) throw this.failure
    return { models, commands: [{ name: 'deploy', description: 'Ship it' }, { name: 'cost', description: 'Built in', builtin: true }] }
  }

  constructor(readonly options: Options, prompt: AsyncIterable<SDKUserMessage>) {
    void (async () => { for await (const message of prompt) this.prompts.push(message) })()
  }

  close = () => { this.closed = true; this.exit() }
  exit() { this.ended = true; this.wake?.() }

  async play(...messages: Array<Record<string, unknown>>) {
    this.out.push(...messages as unknown as SDKMessage[])
    this.wake?.()
    await settle()
  }

  async *[Symbol.asyncIterator]() {
    for (;;) {
      const next = this.out.shift()
      if (next) yield next
      else if (this.ended) return
      else await new Promise<void>((resolve) => { this.wake = resolve })
    }
  }

  uuid(index: number) { return this.prompts[index].uuid }
  lifecycle(index: number, state: string) { return { type: 'command_lifecycle', command_uuid: this.uuid(index), state } }
}

const settle = async () => { for (let i = 0; i < 200; i++) await Promise.resolve() }
const init = { type: 'system', subtype: 'init' }
const result = (extra = {}) => ({ type: 'result', subtype: 'success', is_error: false, result: '', stop_reason: 'end_turn', usage: { input_tokens: 1 }, ...extra })
const stream = (event: Record<string, unknown>) => ({ type: 'stream_event', parent_tool_use_id: null, event })
const say = (text: string, id = 'm1') => [
  stream({ type: 'message_start', message: { id } }),
  stream({ type: 'content_block_start', content_block: { type: 'text' } }),
  stream({ type: 'content_block_delta', delta: { type: 'text_delta', text } }),
  { type: 'assistant', parent_tool_use_id: null, message: { id, content: [{ type: 'text', text }] } },
]
const toolUse = (id: string, name: string, input: unknown) => ({ type: 'assistant', parent_tool_use_id: null, message: { id: 'm1', content: [{ type: 'tool_use', id, name, input }] } })
const toolResult = (id: string, content: unknown, is_error = false) => ({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error }] } })

const cwd = join(tmpdir(), 'claude-workspace')

function fakeSdk(sdkOverrides: Partial<Record<keyof ClaudeSdk, unknown>> = {}, configure?: (process: FakeProcess) => void) {
  const processes: FakeProcess[] = []
  const sdk = {
    query: ({ prompt, options }: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => {
      const process = new FakeProcess(options, prompt)
      configure?.(process)
      processes.push(process)
      return process
    },
    getSessionInfo: async (sessionId: string) => ({ sessionId, cwd }),
    getSessionMessages: async () => [],
    listSessions: async () => [],
    ...sdkOverrides,
  } as unknown as ClaudeSdk
  return { sdk, processes }
}

async function open(overrides: Partial<EngineLaunch> = {}, sdkOverrides: Partial<Record<keyof ClaudeSdk, unknown>> = {}, configure?: (process: FakeProcess) => void, promptPredictions = () => true) {
  const events: Event[] = []
  const { sdk, processes } = fakeSdk(sdkOverrides, configure)
  const driver = new ClaudeDriver(
    { version: '1.0.0', resolve: () => '/bin/claude', loadSdk: async () => sdk, promptPredictions },
    { onEvent: ({ event }) => events.push(event), assertActive: () => undefined },
  )
  cleanup.push(() => driver.dispose())
  const start = () => driver.start({
    cwd, model: 'opus', permissionMode: 'full', instructions: 'Use Apex tools.', isSubagent: false, predictions: true,
    tenant: { url: 'http://127.0.0.1:1/mcp/x', token: 'secret' } as EngineLaunch['tenant'], ...overrides,
  })
  const runtime = await start()
  const send = async (command: Record<string, unknown> & { type: string }) => {
    const response = driver.command(runtime.runtimeId, command)
    await settle()
    return response
  }
  return { driver, events, processes, runtime, send, process: processes[0], types: () => events.map(({ type }) => type) }
}

describe('Claude turns', () => {
  it('launches the installed CLI with Apex instructions and no built-in delegation', async () => {
    const { process, runtime } = await open({ thinking: 'high', hubServers: ['github', 'apex'] })
    expect(process.options).toMatchObject({
      cwd, model: 'opus', effort: 'high', pathToClaudeCodeExecutable: '/bin/claude', permissionMode: 'bypassPermissions',
      systemPrompt: { preset: 'claude_code', append: 'Use Apex tools.' },
      env: { MCP_TOOL_TIMEOUT: '3600000' },
      mcpServers: { apex: { type: 'http', timeout: 3_600_000, headers: { Authorization: 'Bearer secret' } } },
      settings: { deniedMcpServers: [{ serverName: 'github' }] },
    })
    expect(process.options.disallowedTools).toEqual(expect.arrayContaining(['Agent', 'Task', 'EnterWorktree']))
    expect(process.options.sessionId).toBe(runtime.sessionId)
    expect(process.options.resume).toBeUndefined()
    expect(runtime).toMatchObject({ runtimeId: `claude:${runtime.sessionId}`, model: { provider: 'claude', id: 'opus', name: 'Opus 5.6' }, isStreaming: false })
  })

  it('streams text once and pairs tool calls with their results', async () => {
    const { process, events, send, types, driver } = await open()
    expect(await send({ type: 'prompt', message: 'Hi' })).toMatchObject({ success: true, accepted: true })
    expect(driver.listRuntimes()[0].isStreaming).toBe(true)
    await process.play(process.lifecycle(0, 'started'), init, ...say('Looking'), toolUse('t1', 'Read', { file_path: '/a.ts' }), toolResult('t1', 'contents'), ...say('Done', 'm2'), result())
    expect(types()).toEqual([
      'agent_start', 'turn_start', 'message_update', 'tool_execution_start', 'tool_execution_end', 'message_update', 'message_end', 'agent_end', 'context_usage',
    ])
    expect(events[3]).toMatchObject({ toolName: 'Read', args: { path: '/a.ts' } })
    expect(events[4]).toMatchObject({ toolCallId: 't1', isError: false, result: { content: [{ type: 'text', text: 'contents' }] } })
    expect(events.at(-2)).toEqual({ type: 'agent_end', stopReason: 'end_turn' })
    expect(events.at(-1)).toMatchObject({ tokens: 50_000, percent: 25 })
    expect(driver.listRuntimes()[0].isStreaming).toBe(false)
  })

  it('ignores sub-agent traffic and shows text that was never streamed', async () => {
    const { process, events, send } = await open()
    await send({ type: 'prompt', message: 'Hi' })
    await process.play(init, { ...toolUse('child', 'Bash', {}), parent_tool_use_id: 't0' }, { type: 'assistant', parent_tool_use_id: null, message: { id: 'solo', content: [{ type: 'text', text: 'Whole' }] } })
    expect(events.slice(2)).toEqual([{ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Whole' } }])
  })

  it('folds a steer into the running turn', async () => {
    const { process, send, types } = await open()
    await send({ type: 'prompt', message: 'One' })
    await process.play(process.lifecycle(0, 'started'), init)
    expect(await send({ type: 'steer', message: 'Two' })).toMatchObject({ accepted: true })
    expect(process.prompts[1].priority).toBe('next')
    await process.play(process.lifecycle(1, 'started'), process.lifecycle(1, 'completed'), result())
    expect(types().filter((type) => type === 'agent_end')).toHaveLength(1)
  })

  it('keeps the run open for a steer that missed the turn and for follow-ups', async () => {
    const { process, send, types } = await open()
    await send({ type: 'prompt', message: 'One' })
    await process.play(process.lifecycle(0, 'started'), init)
    await send({ type: 'steer', message: 'Two' })
    await send({ type: 'follow_up', message: 'Three' })
    expect(process.prompts).toHaveLength(2)
    await process.play(result())
    expect(process.prompts).toHaveLength(3)
    expect(types()).not.toContain('agent_end')
    await process.play(process.lifecycle(1, 'started'), init, result(), process.lifecycle(2, 'started'), init, result())
    expect(types().filter((type) => type === 'agent_end')).toHaveLength(1)
    expect(types().filter((type) => type === 'agent_start')).toHaveLength(1)
  })

  it('refuses a steer while idle and a second prompt while busy', async () => {
    const { send } = await open()
    expect(await send({ type: 'steer', message: 'x' })).toMatchObject({ accepted: false })
    await send({ type: 'prompt', message: 'One' })
    await expect(send({ type: 'prompt', message: 'Two' })).rejects.toThrow('already working')
  })

  it('aborts, closes open tools and stops a steer that outlived the interrupt', async () => {
    const { process, events, send, types } = await open()
    await send({ type: 'prompt', message: 'One' })
    await process.play(process.lifecycle(0, 'started'), init, toolUse('t1', 'Bash', { command: 'sleep 9' }))
    await send({ type: 'steer', message: 'Two' })
    process.interrupt.mockResolvedValueOnce({ still_queued: [process.uuid(1)!] })
    const aborted = send({ type: 'abort', waitForEnd: true })
    await settle()
    expect(events.at(-1)).toMatchObject({ type: 'tool_execution_end', toolCallId: 't1', isError: true })
    await process.play(result({ stop_reason: null }))
    await aborted
    expect(events.find(({ type }) => type === 'agent_end')).toEqual({ type: 'agent_end', stopReason: 'aborted' })
    await process.play(process.lifecycle(1, 'started'), init, ...say('Zombie'), result(), process.lifecycle(1, 'completed'))
    expect(process.interrupt).toHaveBeenCalledTimes(2)
    expect(types().filter((type) => type === 'agent_start')).toHaveLength(1)
    expect(types()).not.toContain('message_update')
  })

  it('replaces a process that ignores the interrupt', async () => {
    vi.useFakeTimers()
    const { process, processes, send, types } = await open()
    await send({ type: 'prompt', message: 'One' })
    await process.play(init)
    await send({ type: 'abort' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(process.closed).toBe(true)
    expect(types()).toContain('agent_end')
    await send({ type: 'prompt', message: 'Two' })
    expect(processes[1].options.resume).toBe(process.options.sessionId)
  })

  it('shows a turn Claude starts by itself', async () => {
    const { process, types } = await open()
    await process.play(init, ...say('The build finished'), result())
    expect(types().slice(0, 3)).toEqual(['agent_start', 'turn_start', 'message_update'])
    expect(types()).toContain('agent_end')
  })

  it('reports failures, with sign-in guidance when Claude is signed out', async () => {
    const { process, events, send, driver } = await open()
    await send({ type: 'prompt', message: 'One' })
    await process.play(init, { type: 'assistant', parent_tool_use_id: null, error: 'authentication_failed', message: { id: 'e', content: [{ type: 'text', text: 'Please run /login' }] } }, result({ is_error: true, result: 'Please run /login' }))
    const end = events.find(({ type }) => type === 'agent_end')
    expect(end).toMatchObject({ stopReason: 'error' })
    expect(end?.errorMessage).toContain('claude auth login')
    expect(events.some(({ type }) => type === 'message_update')).toBe(false)
    expect(driver.daemon()?.lastError).toContain('claude auth login')
  })

  it('ends the turn when the process dies and resumes on the next prompt', async () => {
    const { process, processes, events, send } = await open()
    await send({ type: 'prompt', message: 'One' })
    await process.play(init)
    process.exit()
    await settle()
    expect(events.find(({ type }) => type === 'agent_end')).toMatchObject({ stopReason: 'error' })
    expect(await send({ type: 'prompt', message: 'Two' })).toMatchObject({ accepted: true })
    expect(processes[1].options).toMatchObject({ resume: process.options.sessionId })
  })

  it('lets an idle process go, but not one with background work', async () => {
    vi.useFakeTimers()
    const { process, send } = await open()
    await send({ type: 'prompt', message: 'One' })
    await process.play(process.lifecycle(0, 'started'), init, { type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'dev' }] }, result())
    await vi.advanceTimersByTimeAsync(16 * 60_000)
    expect(process.closed).toBe(false)
    await process.play({ type: 'system', subtype: 'background_tasks_changed', tasks: [] })
    await vi.advanceTimersByTimeAsync(16 * 60_000)
    expect(process.closed).toBe(true)
  })

  it('keeps fast mode explicitly off when an idle process restarts', async () => {
    vi.useFakeTimers()
    const { process, processes, send } = await open()
    expect(process.options.settings).not.toHaveProperty('fastMode')
    await send({ type: 'set_service_tier', serviceTier: null })
    expect(process.applyFlagSettings).toHaveBeenCalledWith({ fastMode: false })
    await send({ type: 'prompt', message: 'One' })
    await process.play(process.lifecycle(0, 'started'), init, result())
    await vi.advanceTimersByTimeAsync(16 * 60_000)
    expect(process.closed).toBe(true)
    await send({ type: 'prompt', message: 'Two' })
    expect(processes[1].options.settings).toMatchObject({ fastMode: false })
  })

  it('reports compaction', async () => {
    const { process, events, send } = await open()
    await send({ type: 'compact' })
    expect(process.prompts[0].message.content).toBe('/compact')
    await process.play(init, { type: 'system', subtype: 'status', status: 'compacting' }, { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 900 } }, result())
    expect(events.slice(2, 4)).toEqual([{ type: 'compaction_start', reason: 'threshold' }, { type: 'compaction_end', reason: 'manual', result: { tokensBefore: 900 } }])
  })

  it('offers predictions only while idle', async () => {
    const { process, events, send } = await open()
    await send({ type: 'prompt', message: 'One' })
    await process.play(process.lifecycle(0, 'started'), init, { type: 'prompt_suggestion', suggestion: 'Too early' }, result(), { type: 'prompt_suggestion', suggestion: 'Run the tests' })
    expect(events.filter(({ type }) => type === 'prompt_prediction')).toEqual([{ type: 'prompt_prediction', text: 'Run the tests' }])
  })

  it('applies the predictions switch to an open conversation on its next prompt', async () => {
    let enabled = false
    const { process, processes, send } = await open({}, {}, undefined, () => enabled)
    expect(process.options.promptSuggestions).toBe(false)
    await send({ type: 'prompt', message: 'One' })
    await process.play(process.lifecycle(0, 'started'), init, { type: 'system', subtype: 'background_tasks_changed', tasks: [{}] }, result())
    enabled = true
    await send({ type: 'prompt', message: 'Two' })
    // A restart would kill the background task, so it waits.
    expect(process.closed).toBe(false)
    await process.play(process.lifecycle(1, 'started'), init, { type: 'system', subtype: 'background_tasks_changed', tasks: [] }, result())
    await send({ type: 'prompt', message: 'Three' })
    expect(process.closed).toBe(true)
    expect(processes).toHaveLength(2)
    expect(processes[1].options).toMatchObject({ promptSuggestions: true, resume: process.options.sessionId })
    expect(processes[1].prompts.map(({ message }) => message.content)).toEqual(['Three'])
  })
})

describe('Claude approvals', () => {
  const ask = (process: FakeProcess, name: string, input: Record<string, unknown>, signal = new AbortController().signal) =>
    process.options.canUseTool!(name, input, { signal, toolUseID: 't', requestId: 'r' } as Parameters<NonNullable<Options['canUseTool']>>[2])

  it('asks in the app, shows the whole command and honours the answer', async () => {
    const { process, events, send } = await open({ permissionMode: 'supervised' })
    expect(process.options.permissionMode).toBe('default')
    await send({ type: 'prompt', message: 'One' })
    for (const confirmed of [true, false]) {
      const decision = ask(process, 'Bash', { command: 'git push --force' })
      const request = events.at(-1)!
      expect(request).toMatchObject({ type: 'extension_ui_request', method: 'confirm', title: 'Allow Bash?' })
      expect(request.message).toContain('git push --force')
      expect(await send({ type: 'extension_ui_response', id: request.id, confirmed })).toMatchObject({ success: true })
      expect(await decision).toMatchObject({ behavior: confirmed ? 'allow' : 'deny' })
      expect(await send({ type: 'extension_ui_response', id: request.id, confirmed: true })).toMatchObject({ success: false })
    }
  })

  it('allows read-only Apex tools but not a lookalike server', async () => {
    const { process, events, send } = await open({ permissionMode: 'supervised' })
    await send({ type: 'prompt', message: 'One' })
    expect(await ask(process, 'mcp__apex__apex_git_status', {})).toMatchObject({ behavior: 'allow' })
    void ask(process, 'mcp__other__apex_git_status', {})
    expect(events.at(-1)?.type).toBe('extension_ui_request')
  })

  it('denies when the turn stops or nothing is running', async () => {
    const { process, send } = await open({ permissionMode: 'supervised' })
    expect(await ask(process, 'Bash', {})).toMatchObject({ behavior: 'deny' })
    await send({ type: 'prompt', message: 'One' })
    const pending = ask(process, 'Bash', { command: 'ls' })
    await send({ type: 'abort' })
    expect(await pending).toMatchObject({ behavior: 'deny' })
  })

  it('marks a truncated request', async () => {
    const { process, events, send } = await open({ permissionMode: 'supervised' })
    await send({ type: 'prompt', message: 'One' })
    void ask(process, 'Bash', { command: 'x'.repeat(5_000) })
    expect(events.at(-1)?.message).toContain('1000 more characters not shown')
  })

  it('replaces a full-access process before the next supervised prompt', async () => {
    const { process, processes, events, send } = await open()
    expect(process.options).not.toHaveProperty('canUseTool')
    await send({ type: 'prompt', message: 'One' })
    await process.play(process.lifecycle(0, 'started'), init, result())
    expect(await send({ type: 'set_permission_mode', mode: 'supervised' })).toMatchObject({ success: true, permissionMode: 'supervised' })
    expect(process.closed).toBe(true)
    await send({ type: 'prompt', message: 'Two' })
    expect(processes[1].options).toMatchObject({ permissionMode: 'default', resume: process.options.sessionId })
    const decision = ask(processes[1], 'Bash', { command: 'ls' })
    expect(events.at(-1)).toMatchObject({ type: 'extension_ui_request' })
    await send({ type: 'extension_ui_response', id: events.at(-1)!.id, confirmed: false })
    expect(await decision).toMatchObject({ behavior: 'deny' })
  })

  it('rejects supervision during a full-access turn without changing mode', async () => {
    const { process, processes, driver, send } = await open()
    await send({ type: 'prompt', message: 'One' })
    await expect(send({ type: 'set_permission_mode', mode: 'supervised' })).rejects.toThrow(
      'Wait for the Claude turn to finish before switching to supervised mode',
    )
    expect(driver.listRuntimes()[0]).toMatchObject({ isStreaming: true, permissionMode: 'full' })
    expect(process.setPermissionMode).not.toHaveBeenCalled()
    expect(process.closed).toBe(false)
    await process.play(process.lifecycle(0, 'started'), init, result())
    await send({ type: 'set_permission_mode', mode: 'supervised' })
    await send({ type: 'prompt', message: 'Two' })
    expect(processes[1].options.canUseTool).toBeTypeOf('function')
  })

  it.each([false, true])('applies supervision during startup (initialization fails: %s)', async fails => {
    const { sdk, processes } = fakeSdk({}, child => {
      if (fails && !processes.length) child.failure = new Error('startup failed')
    })
    const session = new ClaudeSession({
      sdk, executable: '/bin/claude', env: {}, settingSources: [], cwd, sessionId: 'opening',
      resume: false, model: 'opus', permissionMode: 'full', instructions: '', hubServers: [],
      mcp: { url: 'http://localhost', token: 'test' }, onEvent: () => undefined,
    })
    cleanup.push(() => session.close())
    const opening = session.open()
    const switching = session.setPermissionMode('supervised')
    if (fails) await expect(opening).rejects.toThrow('startup failed')
    await Promise.all([switching, session.prompt('Only with approval')])
    await settle()
    expect(session.info().permissionMode).toBe('supervised')
    expect(processes[0].closed).toBe(true)
    expect(processes[0].prompts).toHaveLength(0)
    expect(processes[1].options.canUseTool).toBeTypeOf('function')
    expect(processes[1].prompts).toHaveLength(1)
  })

  it('switches modes on the live process when it already has approval callbacks', async () => {
    const { process, send } = await open({ permissionMode: 'supervised' })
    await send({ type: 'set_permission_mode', mode: 'full' })
    expect(process.setPermissionMode).toHaveBeenCalledWith('bypassPermissions')
    expect(await send({ type: 'set_permission_mode', mode: 'supervised' })).toMatchObject({ success: true, permissionMode: 'supervised' })
    expect(process.setPermissionMode).toHaveBeenCalledWith('default')
  })
})

describe('Claude sessions', () => {
  it('resumes only a conversation from this workspace', async () => {
    const { process } = await open({ sessionId: 'old' })
    expect(process.options).toMatchObject({ resume: 'old' })
    await expect(open({ sessionId: 'gone' }, { getSessionInfo: async () => undefined })).rejects.toThrow('no longer exists')
    await expect(open({ sessionId: 'unknown' }, { getSessionInfo: async () => ({ sessionId: 'unknown' }) })).rejects.toThrow('another workspace')
    await expect(open({ sessionId: 'other' }, { getSessionInfo: async () => ({ cwd: join(tmpdir(), 'elsewhere') }) })).rejects.toThrow('another workspace')
  })

  it('fails to start without leaving a runtime behind', async () => {
    let failed: FakeProcess | undefined
    await expect(open({}, {}, (process) => { process.failure = new Error('bad flag'); failed = process })).rejects.toThrow('bad flag')
    expect(failed?.closed).toBe(true)
  })

  it('explains an outdated Claude Code', async () => {
    await expect(open({}, {}, (process) => {
      process.options.stderr?.("error: unknown option '--initialize-fields=settings'\n")
      process.failure = undefined
      process.initializationResult = () => new Promise(() => undefined)
      process.exit()
    })).rejects.toThrow('claude update')
  })

  it('stops quietly and lists only the user\'s own commands', async () => {
    const { driver, runtime, process, events } = await open()
    expect(driver.commands(runtime.runtimeId)).toEqual([{ name: 'deploy', description: 'Ship it' }])
    expect(await driver.stop(runtime.runtimeId)).toBe(true)
    expect(await driver.stop(runtime.runtimeId)).toBe(false)
    expect(process.closed).toBe(true)
    expect(events).toEqual([])
  })

  it('names the model behind the default', () => {
    const catalog = claudeCatalog(models, '1.0.0')
    expect(catalog.models.map(({ key, name }) => [key, name])).toEqual([['claude/default', 'Default (Opus 5.6)'], ['claude/opus', 'Opus 5.6'], ['claude/fable', 'Fable 5.2']])
    expect(catalog.models.map(({ fastModeSupported }) => fastModeSupported)).toEqual([false, false, true])
  })

  it('keeps the default label when models lack resolved IDs', () => {
    const unresolved = models.map((model) => ({ ...model, resolvedModel: undefined }))
    expect(claudeCatalog(unresolved, '1.0.0').models[0].name).toBe(models[0].displayName)
  })

  it('closes the probe when model discovery times out', async () => {
    vi.useFakeTimers()
    const { driver, processes } = await open({}, {}, (child) => {
      child.supportedModels.mockImplementation(() => new Promise(() => undefined))
    })
    const failure = expect(driver.listModels()).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(10_000)
    await failure
    expect(processes[1].closed).toBe(true)
  })

  it('replays saved history without internal messages', () => {
    const entry = (type: 'user' | 'assistant', uuid: string, content: unknown) => ({ type, uuid, session_id: 's', message: { role: type, content }, parent_tool_use_id: null, parent_agent_id: null })
    const thinking = { ...entry('assistant', '3', [{ type: 'thinking', thinking: 'Hm' }]), timestamp: 123 }
    expect(claudeHistory([
      entry('user', '1', 'Fix it'),
      entry('user', '2', '<command-name>/cost</command-name>'),
      entry('user', '2b', [{ type: 'text', text: '[Request interrupted by user]' }]),
      thinking,
      entry('assistant', '3b', [{ type: 'tool_use', id: 't', name: 'Edit', input: { file_path: '/a' } }]),
      entry('user', '4', [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }]),
      entry('assistant', '5', 'Done'),
      entry('user', '6', [{ type: 'text', text: 'Again' }, { type: 'tool_result', tool_use_id: 'u', content: 'late' }]),
      entry('assistant', '7', 'Sure'),
    ])).toEqual([
      { id: '1', role: 'user', parts: [{ type: 'text', text: 'Fix it' }] },
      { id: '3', role: 'assistant', timestamp: 123, parts: [
        { type: 'thinking', text: 'Hm' },
        { type: 'toolCall', id: 't', name: 'Edit', args: { file_path: '/a', path: '/a' } },
        { type: 'toolResult', toolCallId: 't', name: 'Edit', text: 'ok', isError: false },
        { type: 'text', text: 'Done' },
        { type: 'toolResult', toolCallId: 'u', text: 'late', isError: false },
      ] },
      { id: '6', role: 'user', parts: [{ type: 'text', text: 'Again' }] },
      { id: '7', role: 'assistant', parts: [{ type: 'text', text: 'Sure' }] },
    ])
  })

  it('keeps orphaned tool results separate from real user text', () => {
    expect(claudeHistory([{
      type: 'user', uuid: 'a', session_id: 's', parent_tool_use_id: null, parent_agent_id: null,
      message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'failed', is_error: true }, { type: 'text', text: 'Retry' }] },
    }])).toMatchObject([
      { id: 'a:result', role: 'tool', parts: [{ type: 'toolResult', text: 'failed', isError: true }] },
      { id: 'a', role: 'user', parts: [{ type: 'text', text: 'Retry' }] },
    ])
  })
})

describe('Claude environment', () => {
  const folder = () => {
    const path = realpathSync(mkdtempSync(join(tmpdir(), 'claude-env-')))
    cleanup.push(() => rmSync(path, { recursive: true, force: true }))
    return path
  }

  it('drops an enclosing session but keeps the user\'s configuration', () => {
    expect(claudeEnvironment({ PATH: '/bin', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SESSION_ID: 'x', ELECTRON_RUN_AS_NODE: '1', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_OAUTH_TOKEN: 't', CLAUDE_CONFIG_DIR: '/c', mcp_tool_timeout: '60000' }))
      .toEqual({
        PATH: '/bin', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_OAUTH_TOKEN: 't', CLAUDE_CONFIG_DIR: '/c',
        MCP_TOOL_TIMEOUT: '3600000', NO_PROXY: '127.0.0.1,localhost',
        ...(process.platform === 'win32' ? {} : { no_proxy: '127.0.0.1,localhost' }),
      })
  })

  it('loads a folder\'s own settings only once the user trusts it in Claude Code', () => {
    const home = folder()
    const options = { homeDir: home, env: {} }
    const project = join(home, 'work', 'app')
    expect(claudeSettingSources(project, options)).toEqual(['user'])
    writeFileSync(join(home, '.claude.json'), JSON.stringify({ projects: { [join(home, 'work').replaceAll('\\', '/')]: { hasTrustDialogAccepted: true }, [join(home, 'no')]: { hasTrustDialogAccepted: false } } }))
    expect(claudeSettingSources(project, options)).toEqual(['user', 'project', 'local'])
    expect(claudeSettingSources(join(home, 'workshop'), options)).toEqual(['user'])
    expect(claudeSettingSources(join(home, 'no'), options)).toEqual(['user'])
    writeFileSync(join(home, '.claude.json'), 'broken')
    expect(claudeSettingSources(project, options)).toEqual(['user'])
  })

  it('finds the user install even when launched or opened at home or the filesystem root', () => {
    const homeDir = folder()
    const bin = join(homeDir, '.local', 'bin')
    mkdirSync(bin, { recursive: true })
    const file = join(bin, process.platform === 'win32' ? 'claude.exe' : 'claude')
    writeFileSync(file, '', { mode: 0o755 })
    const launchDir = vi.spyOn(process, 'cwd').mockReturnValue(homeDir)
    try {
      expect(resolveClaudeExecutable({ homeDir, env: {} })).toBe(file)
      expect(resolveClaudeExecutable({ homeDir, env: { APEX_CLAUDE_BIN: file } })).toBe(file)
    } finally { launchDir.mockRestore() }
    expect(resolveClaudeExecutable({ homeDir, env: {}, cwd: homeDir })).toBe(file)
    expect(resolveClaudeExecutable({ homeDir, env: {}, cwd: parse(homeDir).root })).toBe(file)
  })

  it('accepts a quoted Windows PATH directory', () => {
    const homeDir = folder()
    const bin = join(homeDir, 'Program Files')
    mkdirSync(bin)
    const file = join(bin, 'claude.exe')
    writeFileSync(file, '', { mode: 0o755 })
    expect(resolveClaudeExecutable({ platform: 'win32', homeDir, env: { PATH: `"${bin}"` } })).toBe(file)
  })

  it('finds an installed binary but never one inside the workspace', () => {
    const root = folder()
    const windows = process.platform === 'win32'
    const install = (...segments: string[]) => {
      mkdirSync(join(root, ...segments), { recursive: true })
      const file = join(root, ...segments, windows ? 'claude.exe' : 'claude')
      writeFileSync(file, '', { mode: 0o755 })
      return file
    }
    const workspace = join(root, 'workspace')
    install('workspace')
    const lookup = (path: string) => () => resolveClaudeExecutable({ homeDir: join(root, 'home'), env: { PATH: path }, cwd: workspace })
    expect(lookup(workspace)).toThrow('was not found')
    const file = install('bin')
    expect(lookup(join(root, 'bin'))()).toBe(file)
    if (windows) {
      const packaged = install('npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin')
      expect(lookup(join(root, 'npm'))()).toBe(packaged)
    }
  })
})

describe('Collaboration snapshots', () => {
  it.each(['claude:id', 'native-claude:id', 'codex:id', 'antigravity:id'])('routes %s to the native manager', (id) => {
    const pi = { list: vi.fn(), getForSession: vi.fn(), subscribe: vi.fn(), sessionSnapshot: vi.fn() }
    const native = { sessionSnapshot: vi.fn() }
    const manager = createCompositeAgentManager(pi, native as unknown as Parameters<typeof createCompositeAgentManager>[1])
    manager.sessionSnapshot(id)
    expect(native.sessionSnapshot).toHaveBeenCalledWith(id)
    expect(pi.sessionSnapshot).not.toHaveBeenCalled()
  })
})

import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { ApexEventEnvelope } from 'apex-core/types/api'
import type { AntigravityAcpClient, AntigravityStartSessionOptions } from '../../apps/desktop/electron/main/native-harnesses/antigravity-acp'
import type { CodexAppServerClient, ThreadOptions } from '../../apps/desktop/electron/main/native-harnesses/codex-app-server'
import { NativeHarnessManager } from '../../apps/desktop/electron/main/native-harnesses/manager'
import { ApexNativeMcpBridge } from '../../apps/desktop/electron/main/native-harnesses/mcp-bridge'
import { buildNativeOrchestrationInstructions, NativeDelegationRegistry } from '../../apps/desktop/electron/main/native-harnesses/orchestration'

const cwd = process.cwd()
const gemini = 'antigravity/gemini-4-neon'
const astra = 'codex/gpt-6.3-astra'
const tools = ['apex_orchestrator_capabilities', 'apex_delegate_task', 'apex_task_wait', 'apex_task_status', 'apex_task_cancel']
const cleanup: Array<() => Promise<void>> = []
afterEach(async () => { for (const close of cleanup.splice(0)) await close() })

function rpc(url: string, authorization: string) {
  const post = async (method: string, params = {}) => {
    const response = await fetch(url, {
      method: 'POST', headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    return response.json()
  }
  return {
    list: async () => (await post('tools/list')).result.tools.map(({ name }: { name: string }) => name),
    call: (name: string, args = {}) => post('tools/call', { name, arguments: args }),
  }
}

async function setup() {
  const listeners = new Set<(event: ApexEventEnvelope) => void>()
  const startChild = vi.fn(async () => {
    const runtimeId = `antigravity:${startChild.mock.calls.length}`
    return { runtimeId, sessionFile: runtimeId, cwd, isStreaming: false, harness: 'native' as const }
  })
  const sendPrompt = vi.fn(async () => new Promise(() => {}))
  const stopChild = vi.fn(async () => {})
  const providers = [astra, gemini].map((key) => {
    const [id, name] = key.split('/')
    return { id, name: id, models: [{ key, name, thinkingLevels: ['high'], fastModeSupported: id === 'codex' }] }
  })
  const registry = new NativeDelegationRegistry({
    getCapabilities: async () => ({ providers }), startChild, sendPrompt, stopChild,
    subscribeEvents(listener) { listeners.add(listener); return () => listeners.delete(listener) },
  })
  const bridge = new ApexNativeMcpBridge({ orchestrator: registry, design: { listWorkspaces: () => [] } })
  await bridge.start()
  cleanup.push(() => registry.dispose(), () => bridge.close())
  let tenantId = 0
  const tenant = (engine: 'codex-app-server' | 'antigravity-acp' = 'codex-app-server') => {
    const { url, token } = bridge.registerTenant({ cwd, engine, runtimeId: 'codex:one', threadFile: `native://codex/${++tenantId}` })
    return rpc(url, `Bearer ${token}`)
  }
  function emit(event: ApexEventEnvelope['event'], runtimeId = 'antigravity:1') {
    for (const listener of listeners) listener({ runtimeId, event })
  }
  return { registry, startChild, sendPrompt, stopChild, emit, tenant, providers }
}

it('lists orchestration first, exposes live models and rejects scope overrides', async () => {
  const { tenant, providers, startChild } = await setup()
  const api = tenant()
  expect(await api.list()).toEqual([...tools, 'apex_design_list'])
  expect((await api.call('apex_orchestrator_capabilities')).result.content[0].text).toBe(JSON.stringify({ providers }))
  for (const args of [{ cwd }, { provider: 'invalid' }, { wait: 1 }, { timeoutSec: -1 }]) {
    expect(await api.call('apex_delegate_task', { task: 'review', ...args })).toMatchObject({ error: { code: -32602 } })
  }
  expect(startChild).not.toHaveBeenCalled()
  for (const engine of ['codex-app-server', 'antigravity-acp'] as const) {
    const instructions = buildNativeOrchestrationInstructions(engine)
    expect(Buffer.byteLength(instructions)).toBeLessThan(1800)
    for (const tool of ['apex_design_list', 'apex_design_open', 'apex_browser_', 'apex_terminal_read', 'apex_desktop_ui_set']) {
      expect(instructions).toContain(tool)
    }
    expect(buildNativeOrchestrationInstructions(engine, { isSubagent: true })).toContain('.apex/designs/<slug>/')
  }
})

it.each([true, false])('collects Gemini reports for Codex with wait=%s without awaiting the ACP prompt RPC', async (wait) => {
  const { tenant, startChild, sendPrompt, emit } = await setup()
  const api = tenant()
  const delegated = api.call('apex_delegate_task', { model: gemini, role: 'Reviewer', task: 'Inspect', wait })
  await vi.waitFor(() => expect(sendPrompt).toHaveBeenCalledWith('antigravity:1', 'Role: Reviewer\n\nInspect'))
  expect(startChild).toHaveBeenCalledWith(expect.objectContaining({ engine: 'antigravity-acp', model: gemini, parentRuntimeId: 'codex:one' }))
  let taskId: string | undefined
  if (!wait) {
    const text = (await delegated).result.content[0].text
    expect(text).toContain('"status":"running"')
    taskId = /"taskId":"(ntask_[a-f0-9-]{12})"/.exec(text)?.[1]
    expect(taskId).toBeDefined()
    for (const name of ['apex_task_status', 'apex_task_cancel', 'apex_task_wait']) {
      expect((await tenant().call(name, { taskId })).result).toMatchObject({ isError: true, content: [{ text: 'Unknown taskId for this session.' }] })
    }
  }
  const result = wait ? delegated : api.call('apex_task_wait', { taskId })
  emit({ type: 'agent_end' }, 'unrelated')
  for (const delta of ['No ', 'issues']) emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta } })
  emit({ type: 'agent_end' })
  const reply = (await result).result
  expect(reply.content[0].text).toContain('"report":"No issues"')
  expect(reply.content[0].text).toContain('"status":"completed"')
})

it('bounds blocking waits below each engine’s MCP tool timeout so the parent keeps the taskId', async () => {
  const { registry, tenant } = await setup()
  const delegate = vi.spyOn(registry, 'delegate').mockResolvedValue({ taskId: 'ntask_x', status: 'running', timedOut: true } as never)
  const wait = vi.spyOn(registry, 'wait').mockResolvedValue({ settled: [], stillRunning: ['ntask_x'] })
  const antigravity = tenant('antigravity-acp')
  const codex = tenant('codex-app-server')

  await antigravity.call('apex_delegate_task', { model: gemini, task: 'advise' })
  await antigravity.call('apex_delegate_task', { model: gemini, task: 'advise', timeoutSec: 900 })
  await antigravity.call('apex_delegate_task', { model: gemini, task: 'advise', wait: false })
  await codex.call('apex_delegate_task', { model: gemini, task: 'advise', timeoutSec: 900 })
  expect(delegate.mock.calls.map(([, input]) => input.timeoutSec)).toEqual([150, 150, undefined, 840])

  await antigravity.call('apex_task_wait', { taskId: 'ntask_x' })
  await antigravity.call('apex_task_wait', { taskId: 'ntask_x', timeoutSec: 60 })
  await codex.call('apex_task_wait', { taskId: 'ntask_x' })
  expect(wait.mock.calls.map(([, seconds]) => seconds)).toEqual([150, 60, 300])
})

it('times out without killing a child and returns the first finished parallel report', async () => {
  const { registry, emit, stopChild } = await setup()
  const parent = { cwd, engine: 'codex-app-server' as const }
  const first = await registry.delegate(parent, { model: gemini, task: 'a', timeoutSec: 0 })
  expect(first).toMatchObject({ timedOut: true, status: 'running' })
  expect(stopChild).not.toHaveBeenCalled()
  const second = await registry.delegate(parent, { model: gemini, task: 'b', wait: false })
  const result = registry.wait([first.taskId, second.taskId])
  emit({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Done' }] } })
  emit({ type: 'agent_end' })
  await expect(result).resolves.toMatchObject({ settled: [{ taskId: first.taskId, report: 'Done' }], stillRunning: [second.taskId] })
  emit({ type: 'runtime_exit' }, 'antigravity:2')
  expect(registry.status(second.taskId).status).toBe('failed')
})

it('rejects non-repositories and removes unused detached worktrees on disposal', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'apex-delegation-test-'))
  const { registry } = await setup()
  cleanup.push(async () => rmSync(repo, { recursive: true, force: true }))
  const parent = { cwd: repo, engine: 'codex-app-server' as const }
  const input = { task: 'Review', wait: false, isolation: 'worktree' as const }
  await expect(registry.delegate(parent, input)).rejects.toThrow('Git repository')
  execFileSync('git', ['init', '-q'], { cwd: repo })
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '--no-gpg-sign', '--allow-empty', '-qm', 'initial'], { cwd: repo })
  const { cwd: path } = await registry.delegate(parent, input)
  expect(path).not.toBe(repo)
  expect(existsSync(join(path, '.git'))).toBe(true)
  await registry.dispose()
  expect(existsSync(path)).toBe(false)
})

it.each(['abort', 'stop'])('starts a Codex child without nested tools and cascades parent %s', async (action) => {
  const parent = { runtimeId: 'antigravity:p', sessionId: 'p', cwd, isStreaming: false }
  const child = { runtimeId: 'codex:c', sessionId: 'c', cwd, isStreaming: true }
  const startSession = vi.fn(async (_opts: AntigravityStartSessionOptions) => parent)
  const startThread = vi.fn(async (_opts: ThreadOptions) => child)
  const stopThread = vi.fn(async () => true)
  const manager = new NativeHarnessManager({
    authorizeCwd: async (path) => path,
    mcpServices: { design: { listWorkspaces: () => [] } },
    codexClient: { startThread, stopThread, listRuntimes: () => [child], listThreads: async () => [{ id: 'c', cwd }],
      sendCommand: async () => ({ success: true }), dispose: vi.fn() } as unknown as CodexAppServerClient,
    antigravityClient: { startSession, listRuntimes: () => [parent], stopSession: vi.fn(), sendCommand: vi.fn(),
      dispose: async () => {} } as unknown as AntigravityAcpClient,
  })
  cleanup.push(() => manager.dispose())
  await manager.start({ cwd, engine: 'antigravity-acp' })
  const config = startSession.mock.calls[0][0].mcpServers?.[0]
  if (config?.type !== 'http' || !config.url || !config.headers?.length) throw new Error('Expected HTTP MCP')
  const api = rpc(config.url, config.headers[0].value)
  expect((await api.list()).slice(0, 5)).toEqual(tools)
  expect((await api.call('apex_delegate_task', { model: astra, task: 'Review', wait: false })).result.isError).toBe(false)
  const options = startThread.mock.calls[0][0]
  expect(options).toMatchObject({ threadSource: 'subagent', model: 'gpt-6.3-astra', developerInstructions: expect.stringContaining('delegated sub-agent') })
  const apex = options.mcpServers!.apex
  expect(await rpc(apex.url, apex.http_headers!.Authorization).list()).toEqual(['apex_design_list'])
  expect((await manager.listSessions()).map((row) => row.id)).toEqual(['native://antigravity/p'])
  if (action === 'abort') await manager.command(parent.runtimeId, { type: 'abort' })
  else await manager.stop(parent.runtimeId)
  expect(stopThread).toHaveBeenCalledWith(child.runtimeId)
})

  it('resolves shorthand model names to the exact catalog key, normalizes thinking, and rejects wrong-provider guesses', async () => {
  const startChild = vi.fn(async ({ engine, model, thinking }: { engine: 'codex-app-server' | 'antigravity-acp'; model?: string; thinking?: string }) => ({
    runtimeId: `${engine === 'codex-app-server' ? 'codex' : 'antigravity'}:child`,
    harness: 'native' as const,
    engine,
    sessionFile: `native://${engine === 'codex-app-server' ? 'codex' : 'antigravity'}/child`,
    cwd,
    isStreaming: true,
    thinkingLevel: thinking as 'low' | 'medium' | 'high' | 'xhigh' | undefined,
    model: model ? { provider: model.split('/')[0], id: model.split('/')[1], name: model } : null,
  }))
  const registry = new NativeDelegationRegistry({
    getCapabilities: async () => ({
      providers: [
        { id: 'codex', name: 'Codex', models: [{ key: 'codex/gpt-6.1-terra', name: 'GPT-6.1 Terra', thinkingLevels: ['low', 'medium', 'high', 'xhigh'], fastModeSupported: true }] },
        { id: 'antigravity', name: 'Antigravity', models: [{ key: gemini, name: 'Gemini 4 Neon', thinkingLevels: ['low', 'medium', 'high'], fastModeSupported: false }] },
      ],
    }),
    startChild,
    sendPrompt: async () => ({ success: true }),
    stopChild: async () => {},
    subscribeEvents: () => () => {},
  })
  cleanup.push(() => registry.dispose())
  const parent = { cwd, engine: 'codex-app-server' as const }

  const launched = await registry.delegate(parent, { model: 'terra', thinking: 'extra high', task: 'Audit', wait: false })
  expect(launched).toMatchObject({ engine: 'codex-app-server', model: 'codex/gpt-6.1-terra', thinking: 'xhigh', status: 'running' })
  expect(startChild).toHaveBeenCalledWith(expect.objectContaining({ engine: 'codex-app-server', model: 'codex/gpt-6.1-terra', thinking: 'xhigh' }))

  await expect(registry.delegate(parent, { model: 'antigravity/terra', task: 'Audit', wait: false }))
    .rejects.toThrow('codex/gpt-6.1-terra')
  await expect(registry.delegate(parent, { model: 'neon', thinking: 'xhigh', task: 'Audit', wait: false }))
    .rejects.toThrow('Supported levels')
})

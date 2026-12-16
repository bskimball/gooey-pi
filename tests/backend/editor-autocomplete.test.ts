import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApexEventEnvelope, EditorAutocompleteRequest, RuntimeInfo } from 'apex-core/types/api'
import {
  buildAutocompletePrompt,
  cleanCompletionText,
  EditorAutocompleteService,
  resolveAutocompleteModel,
  type EditorAutocompleteOptions,
} from '../../apps/desktop/electron/main/native-harnesses/editor-autocomplete'
import { NativeHarnessManager } from '../../apps/desktop/electron/main/native-harnesses/manager'

const request: EditorAutocompleteRequest = {
  engine: 'codex-app-server', cwd: '/repo', path: 'src/foo.ts', language: 'typescript',
  requestId: 'first', prefix: 'const x = ', suffix: ';',
}

function fixture() {
  const settings = { editorAutocomplete: true, editorAutocompleteModels: { codex: '', antigravity: '' } }
  let sink: (envelope: ApexEventEnvelope) => void
  let count = 0
  const runtime = (provider: string): RuntimeInfo => ({
    runtimeId: `${provider}:${++count}`, cwd: '/authorized', harness: 'native', isStreaming: false,
  })
  const client = {
    startThread: vi.fn(async () => runtime('codex')),
    startSession: vi.fn(async () => runtime('antigravity')),
    sendCommand: vi.fn(async (runtimeId: string, _command: unknown) => ({ runtimeId, success: true })),
    stopThread: vi.fn(async () => true),
    stopSession: vi.fn(async () => undefined),
    dispose: vi.fn(async () => undefined),
  }
  const options: EditorAutocompleteOptions = {
    authorizeCwd: vi.fn(async cwd => '/authorized' + cwd),
    getSettings: () => settings,
    getCodexClient: listener => { sink = listener; return client },
    getAntigravityClient: (_cwd, listener) => { sink = listener; return client },
  }
  const emit = (runtimeId: string, event: ApexEventEnvelope['event']) => sink({ runtimeId, event })
  const delta = (runtimeId: string, text: string) =>
    emit(runtimeId, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } })
  const finish = (runtimeId: string) => {
    delta(runtimeId, '4')
    delta(runtimeId, '2;')
    emit(runtimeId, { type: 'agent_end', stopReason: runtimeId.startsWith('codex') ? 'stop' : 'end_turn' })
  }
  const prompted = async (n = 1) => {
    await vi.waitFor(() => expect(client.sendCommand).toHaveBeenCalledTimes(n), { interval: 1 })
    return client.sendCommand.mock.calls[n - 1][0]
  }
  return { options, settings, client, emit, finish, prompted, service: new EditorAutocompleteService(options) }
}

afterEach(() => vi.useRealTimers())

describe('editor autocomplete', () => {
  it('removes the longest overlap across repeating prefixes and suffixes', () => {
    expect(cleanCompletionText('ababacXababa', 'ababab', 'ababac')).toBe('acX')
    expect(cleanCompletionText('a'.repeat(3999) + 'b', 'a'.repeat(4000), '')).toBe('b')
    expect(cleanCompletionText('😀ok😀', 'x😀', '😀y')).toBe('ok')
  })

  it('uses the configured model keys, provider defaults and opt-out', async () => {
    const { service, settings, options } = fixture()
    expect(resolveAutocompleteModel('codex-app-server', settings)).toBe('codex/gpt-6.1-terra')
    expect(resolveAutocompleteModel('antigravity-acp', settings)).toBe('antigravity/gemini-4-hydrogen')
    settings.editorAutocompleteModels = { codex: 'codex/foo', antigravity: 'antigravity/bar' }
    expect(resolveAutocompleteModel('codex-app-server', settings)).toBe('codex/foo')
    expect(resolveAutocompleteModel('antigravity-acp', settings)).toBe('antigravity/bar')
    settings.editorAutocomplete = false
    expect(resolveAutocompleteModel(request.engine, settings)).toBeNull()
    expect(await service.complete(request)).toBeNull()
    expect(options.authorizeCwd).not.toHaveBeenCalled()
  })

  it('bounds both sides of the cursor and preserves meaningful whitespace', () => {
    const prefix = 'p'.repeat(4000)
    const suffix = 's'.repeat(2000)
    expect(buildAutocompletePrompt({ ...request, prefix: 'old' + prefix, suffix: suffix + 'more' }))
      .toBe(`File: src/foo.ts\nLanguage: typescript\n<PREFIX>${prefix}</PREFIX><CURSOR><SUFFIX>${suffix}</SUFFIX>`)
    expect(cleanCompletionText('```ts\r\nfoo(bar);\r\n```', 'x = foo(', ');\n')).toBe('bar')
    expect(cleanCompletionText('  foo\n', '', '')).toBe('  foo\n')
    expect(cleanCompletionText('x'.repeat(1201), '', '')).toHaveLength(1200)
    expect(cleanCompletionText(' \n', '', '')).toBeNull()
    expect(cleanCompletionText('foo', 'foo', '')).toBeNull()
  })

  it('isolates both providers from renderer events, the runtime list and session writes', async () => {
    const { options, client, finish, prompted } = fixture()
    const manager = new NativeHarnessManager({ authorizeCwd: options.authorizeCwd, editorAutocomplete: options })
    const chat = vi.fn()
    manager.setEventSink(chat)
    manager.subscribe(chat)
    manager.onSessionsChanged(chat)
    try {
      const first = manager.completeEditor(request)
      finish(await prompted())
      expect(await first).toEqual({ engine: request.engine, model: 'codex/gpt-6.1-terra', text: '42' })
      expect(client.startThread).toHaveBeenCalledWith(expect.objectContaining({
        cwd: '/authorized/repo', model: 'gpt-6.1-terra', thinking: 'low', fast: true,
        mcpServers: undefined, threadSource: 'subagent', ephemeral: true,
        developerInstructions: expect.stringContaining('inline code autocomplete'),
      }))
      const second = manager.completeEditor({ ...request, engine: 'antigravity-acp' })
      finish(await prompted(2))
      expect(await second).toEqual({ engine: 'antigravity-acp', model: 'antigravity/gemini-4-hydrogen', text: '42' })
      expect(client.startSession).toHaveBeenCalledWith(expect.objectContaining({
        cwd: '/authorized/repo', model: 'gemini-4-hydrogen', thinkingLevel: 'low', mcpServers: [],
        systemPromptAppend: expect.stringContaining('inline code autocomplete'),
      }))
      expect(manager.list()).toEqual([])
    } finally {
      await manager.dispose()
    }
    expect(chat).not.toHaveBeenCalled()
    expect(client.stopThread).toHaveBeenCalledWith('codex:1')
    expect(client.stopSession).toHaveBeenCalledWith('antigravity:2')
  })

  it('reuses warm threads for 12 turns and replaces them on model and workspace changes', async () => {
    const { service, settings, client, prompted, finish } = fixture()
    for (let i = 1; i <= 15; i++) {
      if (i === 14) settings.editorAutocompleteModels.codex = 'codex/custom'
      const result = service.complete({ ...request, cwd: i === 15 ? '/other' : request.cwd })
      finish(await prompted(i))
      expect(await result).toMatchObject({ text: '42' })
      expect(client.startThread).toHaveBeenCalledTimes(Math.max(1, i - 11))
    }
    expect(client.startThread).toHaveBeenLastCalledWith(expect.objectContaining({ cwd: '/authorized/other', model: 'custom' }))
    await service.dispose()
    expect(client.stopThread).toHaveBeenCalledTimes(4)
    expect(client.dispose).toHaveBeenCalledOnce()
    expect(await service.complete(request)).toBeNull()
  })

  it('supersedes a streaming turn, ignores stale events and cancels only the matching request', async () => {
    const { service, client, prompted, finish } = fixture()
    const first = service.complete(request)
    const old = await prompted()
    const second = service.complete({ ...request, engine: 'antigravity-acp', requestId: 'second' })
    expect(await first).toBeNull()
    const current = await prompted(2)
    expect(client.stopThread).toHaveBeenCalledWith(old)
    finish(old)
    service.cancel('first')
    expect(client.stopSession).not.toHaveBeenCalled()
    service.cancel('second')
    expect(await second).toBeNull()
    expect(client.stopSession).toHaveBeenCalledWith(current)
    await service.dispose()
  })

  it('closes sessions that arrive after cancellation without prompting', async () => {
    const { service, client } = fixture()
    let release!: (runtime: RuntimeInfo) => void
    client.startThread.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
    const result = service.complete(request)
    await vi.waitFor(() => expect(client.startThread).toHaveBeenCalledOnce())
    service.cancel(request.requestId)
    expect(await result).toBeNull()
    release({ runtimeId: 'late', cwd: request.cwd, harness: 'native', isStreaming: false })
    await vi.waitFor(() => expect(client.stopThread).toHaveBeenCalledWith('late'))
    expect(client.sendCommand).not.toHaveBeenCalled()
    await service.dispose()
  })

  it('discards failed turns, including partial responses, then starts fresh', async () => {
    const { service, client, emit, prompted, finish } = fixture()
    client.sendCommand.mockRejectedValueOnce(new Error('disconnected'))
    expect(await service.complete(request)).toBeNull()
    const failed = service.complete(request)
    const id = await prompted(2)
    emit(id, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'partial' } })
    emit(id, { type: 'agent_end', stopReason: 'error' })
    expect(await failed).toBeNull()
    const next = service.complete(request)
    finish(await prompted(3))
    expect(await next).toMatchObject({ text: '42' })
    expect(client.startThread).toHaveBeenCalledTimes(3)
    await service.dispose()
    expect(client.stopThread).toHaveBeenCalledTimes(3)
  })

  it('times out after six seconds and stops the worker', async () => {
    vi.useFakeTimers()
    const { service, client } = fixture()
    const result = service.complete(request)
    await vi.advanceTimersByTimeAsync(5999)
    expect(client.sendCommand).toHaveBeenCalledOnce()
    expect(client.stopThread).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(await result).toBeNull()
    expect(client.stopThread).toHaveBeenCalledOnce()
    await service.dispose()
  })
})

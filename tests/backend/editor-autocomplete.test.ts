import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApexEventEnvelope, EditorAutocompleteRequest, RuntimeInfo } from 'apex-core/types/api'
import {
  buildAutocompletePrompt,
  buildComposerAutocompletePrompt,
  cleanComposerCompletionText,
  resolveComposerAutocompleteModel,
  OPEN_TIMEOUT_MS,
  TURN_TIMEOUT_MS,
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

const composer = { requestId: request.requestId, engine: request.engine, cwd: request.cwd, draft: 'Please review' }
const late = { runtimeId: 'late', cwd: request.cwd, harness: 'native', isStreaming: false } as const

function fixture() {
  const settings = { editorAutocomplete: true, composerAutocomplete: true, editorAutocompleteModels: { codex: '', antigravity: '', claude: '' } }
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
    const prompts = () => client.sendCommand.mock.calls.filter(([, command]) => (command as { type: string }).type === 'prompt')
    await vi.waitFor(() => expect(prompts()).toHaveLength(n), { interval: 1 })
    return prompts()[n - 1][0]
  }
  return { options, settings, client, emit, delta, finish, prompted, service: new EditorAutocompleteService(options) }
}

afterEach(() => vi.useRealTimers())

describe('editor autocomplete', () => {
  it('removes the longest overlap across repeating prefixes and suffixes', () => {
    expect(cleanCompletionText('(.(.(;X(.(.(', '(.(.(.', '(.(.(;')).toBe('(;X')
    expect(cleanCompletionText('-'.repeat(3999) + 'b', '-'.repeat(4000), '')).toBe('b')
    expect(cleanCompletionText('😀ok😀', 'x😀', '😀y')).toBe('ok')
  })

  it('ignores overlaps that start inside a word', () => {
    expect(cleanCompletionText('n % 2 === 0', '  return ', '')).toBe('n % 2 === 0')
    expect(cleanCompletionText('o()', 'const x = fo', '')).toBe('o()')
    expect(cleanCompletionText('return n', '  return ', '')).toBe('n')
    expect(cleanCompletionText('log(x)', 'console.lo', '')).toBe('g(x)')
    expect(cleanCompletionText('Name()', 'getUserNa', '')).toBe('me()')
    // Falls back to the shorter overlap when the longest one splits a word.
    expect(cleanCompletionText('a a b', 'xa a ', '')).toBe('a b')
    expect(cleanCompletionText('values', '', 's.length')).toBe('value')
    expect(cleanComposerCompletionText('a quick check', 'Test via ')).toBe('a quick check')
  })

  it('uses the configured model keys, provider defaults and opt-out', async () => {
    const { service, settings, options } = fixture()
    expect(resolveAutocompleteModel('codex-app-server', settings)).toBe('codex/gpt-6.1-terra')
    expect(resolveAutocompleteModel('antigravity-acp', settings)).toBe('antigravity/gemini-helium')
    expect(resolveAutocompleteModel('claude-agent-sdk', settings)).toBe('claude/haiku')
    settings.editorAutocompleteModels = { codex: 'codex/foo', antigravity: 'antigravity/bar', claude: 'claude/sonnet' }
    expect(resolveAutocompleteModel('codex-app-server', settings)).toBe('codex/foo')
    expect(resolveAutocompleteModel('antigravity-acp', settings)).toBe('antigravity/bar')
    expect(resolveAutocompleteModel('claude-agent-sdk', settings)).toBe('claude/sonnet')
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
    const nested = '```ts\ncode\n```js\ninner'
    expect(cleanCompletionText(nested, '', '')).toBe(nested)
    expect(cleanCompletionText('  foo\n', '', '')).toBe('  foo\n')
    expect(cleanCompletionText('x'.repeat(1201), '', '')).toHaveLength(1200)
    expect(cleanCompletionText(' \n', '', '')).toBeNull()
    expect(cleanCompletionText('foo', 'foo', '')).toBeNull()
  })

  it('isolates both providers from renderer events, the runtime list and session writes', async () => {
    const { options, client, finish, prompted, emit } = fixture()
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
      expect(await second).toEqual({ engine: 'antigravity-acp', model: 'antigravity/gemini-helium', text: '42' })
      expect(client.startSession).toHaveBeenCalledWith(expect.objectContaining({
        cwd: '/authorized/repo', model: 'gemini-helium', thinkingLevel: 'low', mcpServers: [],
        systemPromptAppend: expect.stringContaining('inline code autocomplete'),
      }))
      const draft = manager.completeComposer({ ...composer, engine: 'antigravity-acp' })
      const draftId = await prompted(3)
      expect(client.startSession).toHaveBeenLastCalledWith(expect.objectContaining({
        systemPromptAppend: expect.stringContaining('natural-language prompt type-ahead'),
      }))
      manager.cancelComposerCompletion(composer.requestId)
      expect(client.sendCommand).toHaveBeenCalledWith(draftId, { type: 'abort', waitForEnd: true })
      emit(draftId, { type: 'agent_end', stopReason: 'cancelled' })
      expect(await draft).toBeNull()
      const retry = manager.completeComposer({ ...composer, engine: 'antigravity-acp', requestId: 'retry' })
      expect(await prompted(4)).toBe(draftId)
      finish(draftId)
      expect(await retry).toMatchObject({ text: '42;' })
      expect(client.stopSession).not.toHaveBeenCalled()
      expect(manager.list()).toEqual([])
    } finally {
      await manager.dispose()
    }
    expect(chat).not.toHaveBeenCalled()
    expect(client.stopThread).toHaveBeenCalledWith('codex:1')
    expect(client.stopSession).toHaveBeenCalledWith('antigravity:2')
    expect(client.stopSession).toHaveBeenCalledWith('antigravity:3')
  })

  it('warms enabled slots independently and reuses their authorized workers without prompting', async () => {
    const { client, settings, options, prompted, finish } = fixture()
    const manager = new NativeHarnessManager({ authorizeCwd: options.authorizeCwd, editorAutocomplete: options })
    try {
      settings.editorAutocomplete = false
      manager.warmEditorCompletion(request)
      expect(options.authorizeCwd).not.toHaveBeenCalled()
      settings.editorAutocomplete = true
      manager.warmEditorCompletion(request)
      manager.warmComposerCompletion(composer)
      await vi.waitFor(() => expect(client.startThread).toHaveBeenCalledTimes(2))
      manager.warmEditorCompletion(request)
      expect(client.sendCommand).not.toHaveBeenCalled()
      const result = manager.completeEditor(request)
      finish(await prompted())
      expect(await result).toMatchObject({ text: '42' })
      expect(client.startThread).toHaveBeenCalledTimes(2)
    } finally {
      await manager.dispose()
    }
  })

  it('shares an opening warm worker with repeat hints and the first foreground request', async () => {
    vi.useFakeTimers()
    const { service, client, finish } = fixture()
    let release!: (worker: RuntimeInfo) => void
    client.startThread.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
    service.warmEditor(request)
    await vi.advanceTimersByTimeAsync(0)
    expect(client.startThread).toHaveBeenCalledOnce()
    service.warmEditor(request)
    await vi.advanceTimersByTimeAsync(0)
    const result = service.complete(request)
    await vi.advanceTimersByTimeAsync(0)
    expect(client.startThread).toHaveBeenCalledOnce()
    expect(client.sendCommand).not.toHaveBeenCalled()
    release(late)
    await vi.advanceTimersByTimeAsync(0)
    expect(client.sendCommand).toHaveBeenCalledWith(late.runtimeId, expect.anything())
    finish(late.runtimeId)
    expect(await result).toMatchObject({ text: '42' })
    await service.dispose()
    service.warmEditor(request)
    await vi.advanceTimersByTimeAsync(0)
    expect(client.startThread).toHaveBeenCalledOnce()
  })

  it('ignores death of the previous worker while a new request authorizes', async () => {
    const { service, client, finish, prompted, emit } = fixture()
    const first = service.complete(request)
    const old = await prompted()
    finish(old)
    await first
    const second = service.complete({ ...request, cwd: '/other' })
    emit(old, { type: 'runtime_exit' })
    finish(await prompted(2))
    expect(await second).toMatchObject({ text: '42' })
    expect(client.stopThread).toHaveBeenCalledExactlyOnceWith(old)
    await service.dispose()
  })

  it('bounds shutdown when a turn start never acknowledges', async () => {
    vi.useFakeTimers()
    const { service, client } = fixture()
    client.sendCommand.mockReturnValueOnce(new Promise(() => {}))
    const result = service.complete(request)
    await vi.advanceTimersByTimeAsync(0)
    expect(client.sendCommand).toHaveBeenCalledOnce()
    const disposed = service.dispose()
    await vi.advanceTimersByTimeAsync(749)
    expect(client.dispose).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await disposed
    expect(client.dispose).toHaveBeenCalledOnce()
    expect(await result).toBeNull()
  })

  it('reuses warm threads for 6 turns and replaces them on model and workspace changes', async () => {
    const { service, settings, client, prompted, finish } = fixture()
    for (let i = 1; i <= 9; i++) {
      if (i === 8) settings.editorAutocompleteModels.codex = 'codex/custom'
      const result = service.complete({ ...request, cwd: i === 9 ? '/other' : request.cwd })
      finish(await prompted(i))
      expect(await result).toMatchObject({ text: '42' })
      if (i === 6) await vi.waitFor(() => expect(client.startThread).toHaveBeenCalledTimes(2))
      expect(client.startThread).toHaveBeenCalledTimes(i < 6 ? 1 : Math.max(2, i - 5))
    }
    expect(client.startThread).toHaveBeenLastCalledWith(expect.objectContaining({ cwd: '/authorized/other', model: 'custom' }))
    await service.dispose()
    expect(client.stopThread).toHaveBeenCalledTimes(4)
    expect(client.dispose).toHaveBeenCalledOnce()
    expect(await service.complete(request)).toBeNull()
  })

  it('supersedes a streaming turn, ignores stale events and cancels only the matching request', async () => {
    const { service, client, prompted, finish, emit } = fixture()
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
    emit(current, { type: 'agent_end', stopReason: 'cancelled' })
    expect(await second).toBeNull()
    expect(client.stopSession).not.toHaveBeenCalled()
    await service.dispose()
    expect(client.stopSession).toHaveBeenCalledWith(current)
  })

  it.each(['codex-app-server', 'antigravity-acp'] as const)('drains a cancelled %s turn before reusing its worker', async engine => {
    const { service, client, prompted, delta, emit, finish } = fixture()
    const first = service.complete({ ...request, engine })
    const id = await prompted()
    delta(id, 'partial')
    service.cancel(request.requestId)
    const next = service.complete({ ...request, engine, requestId: 'next' })
    await vi.waitFor(() => expect(client.sendCommand).toHaveBeenCalledWith(id,
      engine === 'antigravity-acp' ? { type: 'abort', waitForEnd: true } : { type: 'abort' }))
    expect(client.sendCommand).toHaveBeenCalledTimes(2)
    delta(id, 'late')
    emit(id, { type: 'agent_end', stopReason: engine === 'antigravity-acp' ? 'cancelled' : 'aborted' })
    expect(await first).toBeNull()
    expect(await prompted(2)).toBe(id)
    finish(id)
    expect(await next).toMatchObject({ text: '42' })
    expect(client.stopThread).not.toHaveBeenCalled()
    expect(client.stopSession).not.toHaveBeenCalled()
    await service.dispose()
  })

  it.each(['editor', 'composer'])('retires an unresponsive interrupted %s worker and isolates its late events', async slot => {
    vi.useFakeTimers()
    const { service, client, finish } = fixture()
    const complete = (requestId: string) => slot === 'editor'
      ? service.complete({ ...request, requestId })
      : service.completeComposer({ ...composer, requestId })
    const first = complete('first')
    await vi.advanceTimersByTimeAsync(0)
    const next = complete('next')
    await vi.advanceTimersByTimeAsync(1000)
    expect(client.sendCommand).toHaveBeenCalledWith('codex:1', { type: 'abort' })
    expect(await first).toBeNull()
    expect(client.stopThread).toHaveBeenCalledWith('codex:1')
    expect(client.startThread).toHaveBeenCalledTimes(2)
    finish('codex:1')
    finish('codex:2')
    expect(await next).toMatchObject({ text: slot === 'editor' ? '42' : '42;' })
    await service.dispose()
  })

  it.each([true, false])('reuses a cancelled opening with the next request (already warm: %s)', async warm => {
    const { service, client, prompted, finish } = fixture()
    let release!: (runtime: RuntimeInfo) => void
    client.startThread.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
    const first = service.complete(request)
    await vi.waitFor(() => expect(client.startThread).toHaveBeenCalledOnce())
    service.cancel(request.requestId)
    expect(await first).toBeNull()
    if (warm) {
      release(late)
      await new Promise(resolve => setTimeout(resolve, 0))
    }
    expect(client.sendCommand).not.toHaveBeenCalled()
    const next = service.complete({ ...request, requestId: 'next', prefix: 'return ' })
    if (!warm) {
      await new Promise(resolve => setTimeout(resolve, 0))
      release(late)
    }
    const id = await prompted()
    expect(id).toBe('late')
    expect(client.startThread).toHaveBeenCalledOnce()
    expect(client.stopThread).not.toHaveBeenCalled()
    expect(client.sendCommand).toHaveBeenCalledWith(id, expect.objectContaining({ message: expect.stringContaining('return ') }))
    finish(id)
    expect(await next).toMatchObject({ text: '42' })
    await service.dispose()
  })

  it.each(['disposal', 'workspace change'])('closes a late opening after %s', async reason => {
    const { service, client, prompted, finish } = fixture()
    let release!: (runtime: RuntimeInfo) => void
    client.startThread.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
    const result = service.complete(request)
    await vi.waitFor(() => expect(client.startThread).toHaveBeenCalledOnce())
    if (reason === 'disposal') await service.dispose()
    else {
      const next = service.complete({ ...request, cwd: '/other' })
      finish(await prompted())
      expect(await next).toMatchObject({ text: '42' })
    }
    expect(await result).toBeNull()
    release(late)
    await vi.waitFor(() => expect(client.stopThread).toHaveBeenCalledWith('late'))
    expect(client.sendCommand).not.toHaveBeenCalledWith('late', expect.anything())
    if (reason !== 'disposal') await service.dispose()
  })

  it.each(['tool_execution_start', 'extension_ui_request', 'error', 'runtime_exit'])('retires only the affected worker on %s', async type => {
    const { service, client, prompted, emit, finish } = fixture()
    const draft = service.completeComposer(composer)
    const draftId = await prompted()
    const editor = service.complete(request)
    const codeId = await prompted(2)
    emit(draftId, { type })
    expect(await draft).toBeNull()
    expect(client.stopThread).toHaveBeenCalledOnce()
    expect(client.stopThread).toHaveBeenCalledWith(draftId)
    finish(codeId)
    expect(await editor).toMatchObject({ text: '42' })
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

  it('times out opening after 20 seconds without prompting a late session', async () => {
    vi.useFakeTimers()
    const { service, client } = fixture()
    let release!: (runtime: RuntimeInfo) => void
    client.startThread.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
    const settled = vi.fn()
    const result = service.complete(request).then(settled)
    await vi.advanceTimersByTimeAsync(OPEN_TIMEOUT_MS - 1)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await result
    expect(settled).toHaveBeenCalledWith(null)
    release(late)
    await vi.advanceTimersByTimeAsync(0)
    expect(client.sendCommand).not.toHaveBeenCalled()
    await service.dispose()
  })

  it('gives streaming a fresh 12 seconds after a slow opening and stops the worker', async () => {
    vi.useFakeTimers()
    const { service, client } = fixture()
    client.startThread.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve(late), 15_000)))
    const result = service.complete(request)
    await vi.advanceTimersByTimeAsync(15_000 + TURN_TIMEOUT_MS - 1)
    expect(client.sendCommand).toHaveBeenCalledOnce()
    expect(client.stopThread).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(await result).toBeNull()
    expect(client.stopThread).toHaveBeenCalledOnce()
    await service.dispose()
  })

  it('accepts Helium completions stopped by max_tokens', async () => {
    const { service, delta, emit, prompted } = fixture()
    const result = service.complete({ ...request, engine: 'antigravity-acp' })
    const id = await prompted()
    delta(id, '```ts\r\n42;')
    emit(id, { type: 'agent_end', stopReason: 'max_tokens' })
    expect(await result).toMatchObject({ text: '42' })
    await service.dispose()
  })
})

describe('Composer autocomplete', () => {
  it('shares model overrides and defaults but has its own opt-out', async () => {
    const { settings, service, options } = fixture()
    settings.editorAutocomplete = false
    expect(resolveComposerAutocompleteModel('antigravity-acp', settings)).toBe('antigravity/gemini-helium')
    settings.editorAutocompleteModels.codex = ' codex/custom '
    expect(resolveComposerAutocompleteModel(request.engine, settings)).toBe('codex/custom')
    settings.composerAutocomplete = false
    expect(resolveComposerAutocompleteModel(request.engine, settings)).toBeNull()
    expect(await service.completeComposer(composer)).toBeNull()
    expect(options.authorizeCwd).not.toHaveBeenCalled()
  })

  it('limits the conversation and keeps the end of the draft', () => {
    const prompt = buildComposerAutocompletePrompt({
      ...composer, draft: 'old' + 'd'.repeat(1500),
      recentTurns: ['old', 'one', 'two', 'three', 'x'.repeat(401)].map(text => ({ role: 'user', text })),
    })
    expect(prompt).toBe(`user: one\nuser: two\nuser: three\nuser: ${'x'.repeat(400)}\n<DRAFT>${'d'.repeat(1500)}</DRAFT><CURSOR>`)
  })

  it('strips fences and overlaps, keeps one useful space and rejects unsafe suggestions', () => {
    expect(cleanComposerCompletionText('```text\nreview  the changes  \n```', composer.draft)).toBe(' the changes')
    expect(cleanComposerCompletionText('  the\nchanges ', 'review ')).toBe('the changes')
    expect(cleanComposerCompletionText('review the changes', 'Please review ')).toBe('the changes')
    expect(cleanComposerCompletionText(' review\r\n\tthe\tchanges', 'Please review ')).toBe('the changes')
    expect(cleanComposerCompletionText('reviewer feedback', 'Please review ')).toBe('reviewer feedback')
    expect(cleanComposerCompletionText('x'.repeat(250), '')).toHaveLength(200)
    for (const text of [' ', 'review', ' /run', ' @file', 'run $tool', 'bad\0', 'bad\u202e', 'bad\u2028', 'bad\u2029']) {
      expect(cleanComposerCompletionText(text, composer.draft)).toBeNull()
    }
  })

  it('routes concurrent turns and matching request IDs independently on one client', async () => {
    const { service, client, prompted, finish, delta, emit } = fixture()
    const editor = service.complete(request)
    const codeId = await prompted()
    const draft = service.completeComposer(composer)
    const draftId = await prompted(2)
    expect(client.startThread).toHaveBeenLastCalledWith(expect.objectContaining({
      developerInstructions: expect.stringContaining('natural-language prompt type-ahead'),
    }))
    expect(client.sendCommand).toHaveBeenCalledWith(draftId, { type: 'prompt', message: buildComposerAutocompletePrompt(composer) })
    delta(draftId, ' the changes')
    finish(codeId)
    expect(await editor).toMatchObject({ text: '42' })
    service.cancel(request.requestId)
    service.cancelComposer('other')
    emit(draftId, { type: 'agent_end', stopReason: 'stop' })
    expect(await draft).toEqual({ text: ' the changes', engine: request.engine, model: 'codex/gpt-6.1-terra' })
    const next = service.completeComposer(composer)
    expect(await prompted(3)).toBe(draftId)
    const code = service.complete(request)
    expect(await prompted(4)).toBe(codeId)
    service.cancelComposer(composer.requestId)
    await vi.waitFor(() => expect(client.sendCommand).toHaveBeenCalledWith(draftId, { type: 'abort' }))
    const retry = service.completeComposer({ ...composer, requestId: 'retry' })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(client.sendCommand).toHaveBeenCalledTimes(5)
    delta(draftId, ' stale')
    emit(draftId, { type: 'agent_end', stopReason: 'aborted' })
    expect(await next).toBeNull()
    expect(await prompted(5)).toBe(draftId)
    finish(draftId)
    expect(await retry).toMatchObject({ text: '42;' })
    expect(client.stopThread).not.toHaveBeenCalled()
    finish(codeId)
    expect(await code).toMatchObject({ text: '42' })
    await service.dispose()
    expect(client.stopThread).toHaveBeenCalledWith(draftId)
    expect(client.dispose).toHaveBeenCalledOnce()
  })
})

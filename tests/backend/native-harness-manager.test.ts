import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { ApexEventEnvelope, ApexModelCatalog, GitDiff, GitStatus } from 'apex-core/types/api'
import { replayApexEvents } from '../../apps/desktop/src/lib/events/reduce'
import { AgentEventCoalescer } from '../../apps/desktop/electron/main/agent-event-coalescer'
import { resolveEngineModel } from '../../packages/core/src/native-engines'
import { NativeHarnessManager } from '../../apps/desktop/electron/main/native-harnesses/manager'
import { NativeSessionStore } from '../../apps/desktop/electron/main/native-harnesses/session-store'
import { createPiSessionFileFromTranscript, readPiTranscript } from '../../packages/core/src/sessions/pi'
import { buildThreadContinuityPrompt } from '../../apps/desktop/electron/main/native-harnesses/continuity'
import { buildRelayPacket } from '../../apps/desktop/electron/main/native-harnesses/relay'
import type { CodexAppServerClient } from '../../apps/desktop/electron/main/native-harnesses/codex-app-server'
import type { AntigravityAcpClient } from '../../apps/desktop/electron/main/native-harnesses/antigravity-acp'

function mockGit(files: GitStatus['files'], patches: Record<string, string>) {
  return {
    status: vi.fn(async (): Promise<GitStatus> => ({
      isRepo: true,
      branch: 'feat/perf-native-harnesses',
      ahead: 1,
      behind: 0,
      files,
    })),
    diff: vi.fn(async (_cwd: string, path: string, staged: boolean): Promise<GitDiff> => ({
      path,
      staged,
      text: patches[path] ?? '',
      truncated: false,
    })),
  }
}

describe('Cross-Harness Relay & NativeHarnessManager', () => {
  it('builds a bounded relay packet with branch, files, and diffs', async () => {
    const git = mockGit(
      [
        { path: 'apps/desktop/src/App.tsx', status: 'modified', staged: false, additions: 12, deletions: 4 },
        { path: 'apps/desktop/electron/main/git.ts', status: 'modified', staged: true, additions: 8, deletions: 1 },
      ],
      {
        'apps/desktop/src/App.tsx': '@@ -1,3 +1,4 @@\n+import { NativeEngineControl } from "./NativeEngineControl"\n',
        'apps/desktop/electron/main/git.ts': '@@ -10,2 +10,3 @@\n+// cached git status\n',
      },
    )

    const packet = await buildRelayPacket(
      {
        cwd: '/repo',
        sourceEngine: 'antigravity-acp',
        targetEngine: 'codex-app-server',
        goal: 'Review the streaming coalescer and verify edge cases.',
        summary: 'Implemented block-frozen markdown and 16ms IPC coalescing.',
        includeGitDiff: true,
      },
      git,
    )

    expect(packet.changedFiles).toBe(2)
    expect(packet.packetBytes).toBeGreaterThan(100)
    expect(packet.prompt).toContain('Antigravity ACP (gemini-4-neon) -> Codex App-Server (gpt-6.3-astra)')
    expect(packet.prompt).toContain('Branch: `feat/perf-native-harnesses`')
    expect(packet.prompt).toContain('apps/desktop/src/App.tsx')
    expect(packet.prompt).toContain('import { NativeEngineControl }')
    expect(packet.prompt).toContain('Review the streaming coalescer')
  })

  it('routes start, command, stop, status, list, and relay across Codex and Antigravity', async () => {
    const codexRuntime = {
      runtimeId: 'codex:thr_1',
      harness: 'codex' as const,
      sessionId: 'thr_1',
      cwd: '/repo',
      isStreaming: false,
      model: { provider: 'codex', id: 'gpt-6.3-astra', name: 'gpt-6.3-astra' },
    }
    const agyRuntime = {
      runtimeId: 'antigravity:sess_1',
      harness: 'pi' as const,
      sessionId: 'sess_1',
      cwd: '/repo',
      isStreaming: false,
      model: { provider: 'antigravity', id: 'gemini-4-neon', name: 'gemini-4-neon' },
    }

    const codexClient = {
      snapshot: { value: 'ready', context: { lastError: undefined } },
      startThread: vi.fn(async () => codexRuntime),
      sendCommand: vi.fn(async () => ({ type: 'response', command: 'prompt', success: true })),
      stopThread: vi.fn(async () => true),
      listRuntimes: vi.fn(() => [codexRuntime]),
      listModels: vi.fn(),
      dispose: vi.fn(),
    } as unknown as CodexAppServerClient

    const antigravityClient = {
      getDaemonSnapshot: () => ({ value: 'ready', context: { lastError: undefined } }),
      startSession: vi.fn(async () => agyRuntime),
      sendCommand: vi.fn(async () => ({ stopReason: 'end_turn' })),
      respondToPermission: vi.fn(() => true),
      stopSession: vi.fn(async () => undefined),
      listRuntimes: vi.fn(() => [agyRuntime]),
      discoverModels: vi.fn(),
      dispose: vi.fn(async () => undefined),
    } as unknown as AntigravityAcpClient

    const git = mockGit(
      [{ path: 'README.md', status: 'modified', staged: false, additions: 3, deletions: 0 }],
      { 'README.md': '@@ -1 +1,4 @@\n+fast native harnesses\n' },
    )

    const manager = new NativeHarnessManager({
      authorizeCwd: async (cwd) => cwd,
      git,
      codexClient,
      antigravityClient,
      resolveCodex: () => '/usr/bin/codex',
      resolveAntigravity: () => '/usr/bin/agy',
    })

    const status = manager.status()
    expect(status.engines['codex-app-server'].available).toBe(true)
    expect(status.engines['codex-app-server'].defaultModel).toBe('gpt-6.3-astra')
    expect(status.engines['antigravity-acp'].available).toBe(true)
    expect(status.engines['antigravity-acp'].defaultModel).toBe('gemini-4-neon')

    expect(manager.owns('codex:thr_1')).toBe(true)
    expect(manager.owns('antigravity:sess_1')).toBe(true)
    expect(manager.owns('pi-runtime-1')).toBe(false)

    const startedCodex = await manager.start({ cwd: '/repo', engine: 'codex-app-server' })
    expect(startedCodex.runtimeId).toBe('codex:thr_1')
    expect(startedCodex.engine).toBe('codex-app-server')
    expect(startedCodex.harness).toBe('native')

    const startedAgy = await manager.start({ cwd: '/repo', engine: 'antigravity-acp' })
    expect(startedAgy.runtimeId).toBe('antigravity:sess_1')
    expect(startedAgy.engine).toBe('antigravity-acp')
    expect(startedAgy.harness).toBe('native')

    expect(manager.list()).toHaveLength(2)

    await manager.command('codex:thr_1', { type: 'prompt', message: 'hello astra' })
    expect(codexClient.sendCommand).toHaveBeenCalledWith('codex:thr_1', { type: 'prompt', message: 'hello astra' })

    const perm = await manager.command('antigravity:sess_1', { type: 'extension_ui_response', id: 'perm-1', value: 'allow' })
    expect(perm.success).toBe(true)
    expect(antigravityClient.respondToPermission).toHaveBeenCalledWith('perm-1', { value: 'allow', cancelled: false })

    const relayResult = await manager.relay({
      cwd: '/repo',
      targetEngine: 'codex-app-server',
      sourceEngine: 'antigravity-acp',
      goal: 'Finish reviewing README changes',
    })
    expect(relayResult.runtime.runtimeId).toBe('codex:thr_1')
    expect(relayResult.changedFiles).toBe(1)

    expect(await manager.stop('codex:thr_1')).toBe(true)
    expect(await manager.stop('antigravity:sess_1')).toBe(true)

    const commandsResp = await manager.command('codex:thr_1', { type: 'get_commands' })
    expect(commandsResp.success).toBe(true)

    await manager.dispose()
    expect(codexClient.dispose).toHaveBeenCalledOnce()
    expect(antigravityClient.dispose).toHaveBeenCalledOnce()
  })

  it('coalesces native harness delta bursts cleanly when piped into AgentEventCoalescer', () => {
    vi.useFakeTimers()
    try {
      const received: ApexEventEnvelope[] = []
      const coalescer = new AgentEventCoalescer((envelope) => received.push(envelope), 16)
      coalescer.push({
        runtimeId: 'codex:thr_1',
        sequence: 1,
        event: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Hello ' } },
      })
      coalescer.push({
        runtimeId: 'codex:thr_1',
        sequence: 2,
        event: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Astra!' } },
      })
      expect(received).toHaveLength(0)
      vi.advanceTimersByTime(16)
      expect(received).toHaveLength(1)
      expect(received[0].event.assistantMessageEvent).toEqual({ type: 'text_delta', delta: 'Hello Astra!' })
      coalescer.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  it('returns only native catalogs, reapplies visibility on cache hits and isolates failed refreshes', async () => {
    function catalog(provider: string, id: string): ApexModelCatalog {
      return {
        apexVersion: '1', refreshedAt: 'now',
        providers: [{ id: provider, name: provider, configured: true, enabled: true, authMethod: 'external', modelCount: 1, availableModelCount: 1 }],
        models: [{ key: `${provider}/${id}`, provider, id, name: id, available: false, reasoning: true, input: ['text'],
          contextWindow: 1024, maxTokens: 200, availableThinkingLevels: [], fastModeSupported: false }],
      }
    }
    const listModels = vi.fn(async () => catalog('old', 'astra'))
    const discoverModels = vi.fn(async () => catalog('agy', 'neon'))
    const manager = new NativeHarnessManager({
      authorizeCwd: async (cwd) => cwd,
      codexClient: { listModels, dispose: vi.fn() } as unknown as CodexAppServerClient,
      antigravityClient: { discoverModels, dispose: async () => undefined } as unknown as AntigravityAcpClient,
    })
    const merged = await manager.nativeCatalog(new Set(['antigravity']), new Set(['codex/astra']))
    expect(merged.providers).toMatchObject([
      { name: 'Codex', enabled: true, configured: true },
      { name: 'Antigravity', enabled: false, configured: true },
    ])
    expect(merged.models).toMatchObject([
      { key: 'codex/astra', enabled: false, available: true, fastModeSupported: true },
      { key: 'antigravity/neon', enabled: false, available: true },
    ])
    const visible = await manager.nativeCatalog(new Set(), new Set())
    expect(visible.models.slice(0, 2).every((model) => model.enabled)).toBe(true)
    expect(listModels).toHaveBeenCalledOnce()
    expect(discoverModels).toHaveBeenCalledOnce()
    discoverModels.mockRejectedValueOnce(new Error('offline'))
    const partial = await manager.nativeCatalog(new Set(), new Set(), true)
    expect(partial.models.map((model) => model.key)).toEqual(['codex/astra'])
    expect(listModels).toHaveBeenCalledTimes(2)
    await manager.dispose()
  })

  it('shares thread discovery, reads external history and keeps local metadata over daemon rows', async () => {
    const listThreads = vi.fn(async () => [{ id: 'old', cwd: '/repo', preview: 'Question', updatedAt: 1700000000 }])
    const readThread = vi.fn(async () => [{ id: 'u', role: 'user', parts: [{ type: 'text', text: 'Question' }] }])
    const manager = new NativeHarnessManager({ authorizeCwd: async (cwd) => cwd,
      codexClient: { listThreads, readThread, listRuntimes: () => [], dispose: vi.fn() } as unknown as CodexAppServerClient })
    const file = 'native://codex/old'
    const [rows, elsewhere] = await Promise.all([manager.listSessions('/repo'), manager.listSessions('/elsewhere')])
    expect(rows).toMatchObject([{ filePath: file, title: 'Question', updatedAt: '2023-11-14T22:13:20.000Z' }])
    expect(elsewhere).toEqual([])
    expect(await manager.readSession(file)).toMatchObject([{ role: 'user' }])
    expect(readThread).toHaveBeenCalledWith('old', '/repo')
    expect(await manager.renameSession(file, 'Saved')).toBe(true)
    expect(await manager.archiveSession(file, true)).toBe(true)
    expect(await manager.listSessions()).toEqual([])
    expect(await manager.listSessions(undefined, true)).toMatchObject([{ title: 'Saved', archived: true }])
    expect(listThreads).toHaveBeenCalledOnce()
    await manager.dispose()
  })

  it.each(['codex', 'antigravity'])('checks unknown %s IDs before history or resume', async provider => {
    const client = { sessionCwd: async () => '/other', readThread: vi.fn(), startThread: vi.fn(), startSession: vi.fn(), dispose: async () => {} }
    const manager = new NativeHarnessManager({ authorizeCwd: async cwd => cwd,
      codexClient: client as unknown as CodexAppServerClient, antigravityClient: client as unknown as AntigravityAcpClient })
    await expect(manager.resumeSession('/repo', `native://${provider}/unknown`)).rejects.toThrow('another workspace')
    expect(client.readThread).not.toHaveBeenCalled()
    expect(client.startThread).not.toHaveBeenCalled()
    expect(client.startSession).not.toHaveBeenCalled()
    await manager.dispose()
  })

  it('timestamps live tool events without changing their source and preserves explicit times', async () => {
    const runtime = { runtimeId: 'codex:t', sessionId: 't', cwd: '/repo', isStreaming: false }
    const manager = new NativeHarnessManager({
      authorizeCwd: async cwd => cwd,
      codexClient: { startThread: async () => runtime, dispose: vi.fn() } as unknown as CodexAppServerClient,
    })
    const events: ApexEventEnvelope[] = []
    manager.subscribe(event => events.push(event))
    try {
      await manager.start({ cwd: runtime.cwd, engine: 'codex-app-server' })
      const start = Object.freeze({ type: 'tool_execution_start', toolName: 'read', toolCallId: 'a' })
      const end = Object.freeze({ ...start, type: 'tool_execution_end', result: 'ok' })
      for (const event of [start, end, { ...start, toolCallId: 'b', timestamp: 100 },
        { ...start, type: 'tool_execution_update', toolCallId: 'b', partialResult: 'part' },
        { ...end, toolCallId: 'b', timestamp: 125 }]) {
        manager['forwardEvent']({ runtimeId: runtime.runtimeId, event })
      }
      const [first, second] = events.filter(({ event }) => event.toolCallId === 'a').map(({ event }) => event.timestamp)
      expect(first).toEqual(expect.any(Number))
      expect(second).toEqual(expect.any(Number))
      const rows = await manager.readSession('native://codex/t')
      expect(rows.at(-1)?.parts).toMatchObject([
        { type: 'toolCall', startedAt: first },
        { type: 'toolResult', completedAt: second, durationMs: Math.max(0, Number(second) - Number(first)) },
        { type: 'toolCall', startedAt: 100 },
        { type: 'toolResult', completedAt: 125, durationMs: 25 },
      ])
    } finally {
      await manager.dispose()
    }
  })

  it('replays tool times deterministically, clamps clock skew and leaves unknown durations absent', () => {
    const events = [
      { type: 'tool_execution_start', toolCallId: 'a', timestamp: 5 },
      { type: 'tool_execution_end', toolCallId: 'a', timestamp: 3 },
      { type: 'tool_execution_end', toolCallId: 'b', timestamp: 10 },
      { type: 'tool_execution_start', toolCallId: 'c' },
      { type: 'tool_execution_end', toolCallId: 'c' },
    ]
    const rows = replayApexEvents([], events)
    expect(replayApexEvents([], events)).toEqual(rows)
    const parts = rows[0].parts
    expect(parts[1]).toMatchObject({ completedAt: 3, durationMs: 0 })
    expect(parts[3]).toMatchObject({ completedAt: 10 })
    expect(parts[3]).not.toHaveProperty('durationMs')
    expect(parts[4]).not.toHaveProperty('startedAt')
    expect(parts[5]).not.toHaveProperty('completedAt')
  })

  it('projects live deltas, persists user and assistant messages, and keeps sidebar edits across resume', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'apex-native-history-'))
    const runtime = { runtimeId: 'codex:t', sessionId: 't', cwd: '/repo', isStreaming: false }
    const options = {
      authorizeCwd: async (cwd: string) => cwd, sessionStorePath: join(dir, 'sessions.json'),
      codexClient: {
        startThread: async () => runtime, sendCommand: async () => ({ success: true }), listThreads: async () => [],
        listRuntimes: () => [runtime], stopThread: async () => true, dispose: vi.fn(),
      } as unknown as CodexAppServerClient,
    }
    const manager = new NativeHarnessManager(options)
    const changed = vi.fn()
    const unsubscribe = manager.onSessionsChanged(changed)
    const events: ApexEventEnvelope[] = []
    manager.subscribe((event) => events.push(event))
    const file = 'native://codex/t'
    try {
      const started = await manager.start({ cwd: '/repo', engine: 'codex-app-server', thinking: 'high' })
      expect(started.sessionFile).toBe(file)
      expect(manager.list()[0]?.sessionFile).toBe(file)
      await manager.command(runtime.runtimeId, { type: 'prompt', message: 'Hello' })
      expect(events[0]?.harness).toBe('native')
      expect(events[0]?.event).toEqual({ type: 'session_persisted', sessionFile: file, harness: 'native' })
      expect(changed).toHaveBeenCalledOnce()
      runtime.isStreaming = true
      expect(await manager.listSessions('/repo')).toMatchObject([{ harness: 'native', filePath: file, title: 'Hello', firstPrompt: 'Hello', status: 'running', thinkingLevel: 'high' }])
      expect(await manager.listSessions('/elsewhere')).toEqual([])
      expect(await manager.renameSession(file, 'New title')).toBe(true)
      for (const delta of ['Hi', '!']) manager['forwardEvent']({ runtimeId: runtime.runtimeId,
        event: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta } } })
      const transcript = [{ role: 'user', parts: [{ text: 'Hello' }] }, { role: 'assistant', parts: [{ text: 'Hi!' }] }]
      expect(await manager.readSession(file)).toMatchObject(transcript)
      runtime.isStreaming = false
      manager['forwardEvent']({ runtimeId: runtime.runtimeId, event: { type: 'agent_end' } })
      expect(changed).toHaveBeenCalledTimes(3)
      expect(await manager.archiveSession(file, true)).toBe(true)
      await manager.stop(runtime.runtimeId)
      unsubscribe()
      await manager.dispose()
      const reopened = new NativeHarnessManager(options)
      expect(await reopened.listSessions()).toEqual([])
      expect(await reopened.listSessions(undefined, true)).toMatchObject([{ archived: true, title: 'New title', messageCount: 2 }])
      const read = vi.spyOn(reopened['sessionStore'], 'readTranscriptAsync')
      expect(await reopened.readSession(file)).toMatchObject(transcript)
      expect(read).toHaveBeenCalledWith('codex-app-server', 't')
      expect(await reopened.archiveSession(file, false)).toBe(true)
      await reopened.start({ cwd: '/repo', engine: 'codex-app-server', sessionId: 't' })
      reopened.subscribe((event) => events.push(event))
      await reopened.command(runtime.runtimeId, { type: 'prompt', message: 'Next' })
      expect(await reopened.readSession(file)).toHaveLength(3)
      expect(events.filter(({ event }) => event.type === 'session_persisted')).toHaveLength(1)
      expect(await reopened.listSessions()).toMatchObject([{ title: 'New title', firstPrompt: 'Hello', messageCount: 3 }])
      await reopened.dispose()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('bounds escaped history by whole turns and leaves the current request untouched', () => {
    const request = '$now do it'
    expect(buildThreadContinuityPrompt([], request)).toBe(request)
    const messages = [
      { id: '1', role: 'user' as const, parts: [{ type: 'text' as const, text: 'old' }] },
      { id: '2', role: 'assistant' as const, parts: [{ type: 'toolCall' as const, name: 'read' }] },
    ]
    const latest = 'Assistant: [Used tools: read]'
    const prompt = buildThreadContinuityPrompt(messages, request, { maxChars: latest.length })
    expect(prompt).not.toContain('User: old')
    expect(prompt).toContain(`${latest}\n\n[Current Request]\n${request}`)
    expect(buildThreadContinuityPrompt(messages, request, { maxChars: 15, startIndex: 8 })).toContain('[...truncated]\n\n[Current Request]')
    expect(buildThreadContinuityPrompt(messages, request, { maxChars: 15, startIndex: 8 })).toContain('indices 8..8')
  })

  it('re-seats one thread, retries failed continuity and resumes Codex with only the unseen turns', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'apex-native-switch-'))
    const cwd = '/repo'
    const codex = { cwd, runtimeId: 'codex:t', sessionId: 't', isStreaming: false }
    const agy = { cwd, runtimeId: 'antigravity:a', sessionId: 'a', isStreaming: false }
    const startThread = vi.fn(async () => codex)
    const startSession = vi.fn(async () => agy)
    const stopThread = vi.fn(async () => true)
    const stopSession = vi.fn(async () => undefined)
    const sendCodex = vi.fn(async () => ({ success: true }))
    const sendAgy = vi.fn(async () => ({ stopReason: 'end_turn' }))
    const options = {
      authorizeCwd: async (path: string) => path, sessionStorePath: join(dir, 'sessions.json'),
      codexClient: {
        startThread, stopThread, sendCommand: sendCodex, listThreads: async () => [], dispose: vi.fn(),
        listRuntimes: () => startThread.mock.calls.length > stopThread.mock.calls.length ? [codex] : [],
      } as unknown as CodexAppServerClient,
      antigravityClient: {
        startSession, stopSession, sendCommand: sendAgy, dispose: async () => undefined,
        listRuntimes: () => startSession.mock.calls.length > stopSession.mock.calls.length ? [agy] : [],
      } as unknown as AntigravityAcpClient,
    }
    const manager = new NativeHarnessManager(options)
    const reply = (runtimeId: string, delta: string) => {
      manager['forwardEvent']({ runtimeId, event: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta } } })
      manager['forwardEvent']({ runtimeId, event: { type: 'agent_end' } })
    }
    const threadFile = 'native://codex/t'
    try {
      await manager.start({ cwd, engine: 'codex-app-server' })
      await manager.command(codex.runtimeId, { type: 'prompt', message: '$plan first' })
      reply(codex.runtimeId, 'Original answer')
      const switchOptions = { cwd, engine: 'antigravity-acp', threadFile, sessionId: 't' }
      codex.isStreaming = true
      await expect(manager.start(switchOptions)).rejects.toThrow('streaming')
      expect(stopThread).not.toHaveBeenCalled()
      codex.isStreaming = false
      expect(await manager.start(switchOptions)).toMatchObject({ sessionFile: threadFile, sessionId: 'a' })
      expect(startSession).toHaveBeenCalledWith(expect.objectContaining({ sessionId: undefined }))
      expect(stopThread).toHaveBeenCalledWith(codex.runtimeId)
      expect(await manager.listSessions()).toMatchObject([{ filePath: threadFile, provider: 'antigravity' }])
      sendAgy.mockRejectedValueOnce(new Error('offline'))
      await expect(manager.command(agy.runtimeId, { type: 'prompt', message: 'Failed' })).rejects.toThrow('offline')
      await manager.command(agy.runtimeId, { type: 'prompt', message: '$run next' })
      expect(sendAgy).toHaveBeenLastCalledWith(agy.runtimeId, {
        type: 'prompt', message: expect.stringMatching(/^\[Thread Continuity Context\][\s\S]*User: \\\$plan first\nAssistant: Original answer[\s\S]*\[Current Request\]\n\$run next$/),
      })
      reply(agy.runtimeId, 'New answer')
      await manager.command(agy.runtimeId, { type: 'prompt', message: 'Again' })
      expect(sendAgy).toHaveBeenLastCalledWith(agy.runtimeId, { type: 'prompt', message: 'Again' })
      reply(agy.runtimeId, 'Final answer')
      expect(await manager.start({ cwd, engine: 'codex-app-server', threadFile })).toMatchObject({ sessionFile: threadFile })
      expect(stopSession).toHaveBeenCalledWith(agy.runtimeId)
      expect(startThread).toHaveBeenLastCalledWith(expect.objectContaining({ threadId: 't' }))
      await manager.command(codex.runtimeId, { type: 'prompt', message: 'Back' })
      expect(sendCodex).toHaveBeenLastCalledWith(codex.runtimeId, {
        type: 'prompt', message: expect.stringContaining('User: \\$run next\nAssistant: New answer\nUser: Again\nAssistant: Final answer\n\n[Current Request]\nBack'),
      })
      expect(sendCodex).not.toHaveBeenLastCalledWith(codex.runtimeId, expect.objectContaining({ message: expect.stringContaining('Original answer') }))
      await manager.stop(codex.runtimeId)
      const reopened = new NativeHarnessManager(options)
      try {
        expect(await reopened.readSession(threadFile)).toMatchObject(
          ['$plan first', 'Original answer', '$run next', 'New answer', 'Again', 'Final answer', 'Back'].map((text) => ({ parts: [{ text }] })),
        )
        expect(await reopened.listSessions()).toMatchObject([{ filePath: threadFile, provider: 'codex' }])
      } finally {
        await reopened.dispose()
      }
    } finally {
      await manager.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('normalizes cross-vendor model keys per native engine', () => {
    expect(resolveEngineModel('codex-app-server', 'google-ai-ultra/gemini-4-neon')).toBe('gpt-6.3-astra')
    expect(resolveEngineModel('codex-app-server', 'openai/gpt-6.3-astra')).toBe('gpt-6.3-astra')
    expect(resolveEngineModel('antigravity-acp', 'openai/gpt-6.3-astra')).toBe('gemini-4-neon')
    expect(resolveEngineModel('antigravity-acp', 'google-ai-ultra/gemini-4-neon')).toBe('gemini-4-neon')
  })

  it('keeps active records and never deletes transcript content when metadata is stale', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'apex-native-store-'))
    const store = new NativeSessionStore(join(dir, 'native-sessions.json'))
    const engine = 'codex-app-server'
    const messages = [{ id: 'u', role: 'user' as const, parts: [{ type: 'text' as const, text: 'Keep' }] }]
    try {
      for (const nativeSessionId of ['active', 'saved', 'pending']) {
        store.upsert({ engine, cwd: '/repo', nativeSessionId, updatedAt: 1 })
      }
      store.saveTranscript(engine, 'saved', messages)
      await store.flush()
      store.saveTranscript(engine, 'pending', messages)
      expect(store.pruneEmpty(record => record.nativeSessionId === 'active')).toBe(2)
      await store.flush()
      expect(store.list().map(row => row.nativeSessionId)).toEqual(['active'])
      expect(store.readTranscript(engine, 'saved')).toEqual(messages)
      expect(store.readTranscript(engine, 'pending')).toEqual(messages)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('prunes empty sessions at startup and stop while protecting attached and meaningful sessions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'apex-native-prune-'))
    const sessionStorePath = join(dir, 'native-sessions.json')
    const engine = 'codex-app-server'
    const cwd = '/repo'
    const store = new NativeSessionStore(sessionStorePath)
    const base = { engine, cwd, updatedAt: 1, messageCount: 0 } as const
    store.upsert({ ...base, nativeSessionId: 'empty', title: ' ', firstPrompt: ' ' })
    store.upsert({ ...base, nativeSessionId: 'missing', messageCount: undefined })
    store.upsert({ ...base, nativeSessionId: 'named', title: 'Saved' })
    store.upsert({ ...base, nativeSessionId: 'prompt', firstPrompt: 'Hello' })
    store.upsert({ ...base, nativeSessionId: 'messages', messageCount: 1 })
    store.upsert({ ...base, nativeSessionId: 'chief', coordinator: { permissionMode: 'full' } })
    store.upsert({ ...base, nativeSessionId: 'child', isSubagent: true })
    store.saveTranscript(engine, 'empty', [])
    await store.flush()
    const runtime = { runtimeId: 'codex:idle', sessionId: 'idle', cwd, isStreaming: false }
    const manager = new NativeHarnessManager({
      authorizeCwd: async path => path, sessionStorePath,
      codexClient: {
        startThread: async () => runtime, listThreads: async () => [], listRuntimes: () => [runtime],
        readThread: async () => [], stopThread: async () => true, dispose: vi.fn(),
      } as unknown as CodexAppServerClient,
      antigravityClient: {
        startSession: async () => { throw new Error('agy unavailable') },
        listRuntimes: () => [],
        dispose: async () => undefined,
      } as unknown as AntigravityAcpClient,
    })
    try {
      manager.setCoordinatorContextProvider(() => new Map())
      await manager.start({ cwd, engine })
      await manager['sessionStore'].flush()
      const reloaded = new NativeSessionStore(sessionStorePath)
      expect(reloaded.list().map(row => row.nativeSessionId).sort())
        .toEqual(['chief', 'idle', 'messages', 'named', 'prompt'])
      expect(reloaded.get(engine, 'child')?.isSubagent).toBe(true)
      expect(readdirSync(join(dir, 'native-transcripts', engine))).toEqual([])
      // A failed engine switch on an empty thread must not prune its stored record.
      await expect(manager.start({ cwd, engine: 'antigravity-acp', threadFile: 'native://codex/idle' })).rejects.toThrow('agy unavailable')
      expect(new NativeSessionStore(sessionStorePath).get(engine, 'idle')).toBeDefined()
      await manager.start({ cwd, engine, threadFile: 'native://codex/idle' })
      expect(await manager.stop(runtime.runtimeId)).toBe(true)
      expect(new NativeSessionStore(sessionStorePath).get(engine, 'idle')).toBeUndefined()
      expect(readdirSync(join(dir, 'native-transcripts', engine))).toEqual([])
    } finally {
      await manager.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('injects loopback MCP bridge credentials and persists/resumes native session IDs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'apex-native-mgr-'))
    const storePath = join(dir, 'native-sessions.json')
    try {
      const startThread = vi.fn(async (opts: { threadId?: string; mcpServers?: Record<string, { url: string; http_headers?: Record<string, string> }> }) => ({
        runtimeId: `codex:${opts.threadId ?? 'thr_fresh'}`,
        harness: 'codex' as const,
        sessionId: opts.threadId ?? 'thr_fresh',
        cwd: '/repo',
        isStreaming: false,
        model: { provider: 'codex', id: 'gpt-6.3-astra', name: 'gpt-6.3-astra' },
      }))
      const codexClient = {
        snapshot: { value: 'ready', context: { lastError: undefined } },
        startThread,
        readThread: async () => [],
        sendCommand: vi.fn(),
        stopThread: vi.fn(async () => true),
        listRuntimes: vi.fn(() => []),
        listModels: vi.fn(),
        dispose: vi.fn(),
      } as unknown as CodexAppServerClient

      const git = mockGit([], {})
      const firstManager = new NativeHarnessManager({
        authorizeCwd: async (cwd) => cwd,
        git,
        mcpServices: { git },
        sessionStorePath: storePath,
        codexClient,
      })

      const started = await firstManager.start({ cwd: '/repo', engine: 'codex-app-server', model: 'google-ai-ultra/gemini-4-neon' })
      expect(started.sessionId).toBe('thr_fresh')
      const firstCall = startThread.mock.calls[0]?.[0]
      expect(firstCall?.mcpServers?.apex?.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp\//)
      expect(firstCall?.mcpServers?.apex?.http_headers?.Authorization).toMatch(/^Bearer /)
      expect(await firstManager.renameSession('native://codex/thr_fresh', 'Saved thread')).toBe(true)
      await firstManager.dispose()

      // Second manager instance resumes the persisted threadId automatically when resume=true.
      const secondManager = new NativeHarnessManager({
        authorizeCwd: async (cwd) => cwd,
        git,
        mcpServices: { git },
        sessionStorePath: storePath,
        codexClient,
      })
      const resumed = await secondManager.start({ cwd: '/repo', engine: 'codex-app-server', resume: true })
      expect(resumed.sessionId).toBe('thr_fresh')
      expect(startThread.mock.calls[1]?.[0]?.threadId).toBe('thr_fresh')
      await secondManager.dispose()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('imports a Pi session into Native mode and seeds continuity on the first turn without reusing a synthetic backend id', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'apex-native-import-'))
    const startThread = vi.fn(async () => ({ runtimeId: 'codex:thr_new', sessionId: 'thr_new', cwd: '/repo', isStreaming: false }))
    const sendCommand = vi.fn(async () => ({ success: true }))
    const codexClient = {
      startThread,
      sendCommand,
      listThreads: async () => [],
      listRuntimes: () => [{ runtimeId: 'codex:thr_new', sessionId: 'thr_new', cwd: '/repo', isStreaming: false }],
      stopThread: async () => true,
      dispose: vi.fn(),
    } as unknown as CodexAppServerClient
    const manager = new NativeHarnessManager({
      authorizeCwd: async (cwd) => cwd,
      sessionStorePath: join(dir, 'sessions.json'),
      codexClient,
    })
    try {
      const imported = await manager.importSession({
        cwd: '/repo',
        title: 'Migrate auth flow',
        sourceFile: '/home/user/.pi/agent/sessions/--repo--/2026-01-01_abc.jsonl',
        engine: 'codex-app-server',
        messages: [
          { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Inspect auth middleware' }] },
          { id: 'm2', role: 'assistant', parts: [{ type: 'text', text: 'Found token expiry bug in middleware.ts' }] },
        ],
      })
      expect(imported.harness).toBe('native')
      expect(imported.title).toBe('Migrate auth flow')
      expect(await manager.readSession(imported.filePath)).toHaveLength(2)

      const started = await manager.start({ cwd: '/repo', engine: 'codex-app-server', threadFile: imported.filePath })
      expect((startThread.mock.calls[0] as unknown as [{ threadId?: string }])?.[0]?.threadId).toBeUndefined()
      expect(started.sessionFile).toBe(imported.filePath)

      await manager.command(started.runtimeId, { type: 'prompt', message: 'Now fix it' })
      const firstPromptSent = (sendCommand.mock.calls[0] as unknown as [string, { message: string }])?.[1]?.message
      expect(firstPromptSent).toContain('[Thread Continuity Context]')
      expect(firstPromptSent).toContain('Found token expiry bug in middleware.ts')
      expect(firstPromptSent).toContain('Now fix it')

      manager['forwardEvent']({ runtimeId: started.runtimeId, event: { type: 'agent_end', stopReason: 'stop' } })
      // Turn 2 should send plain prompt without re-injecting continuity
      await manager.command(started.runtimeId, { type: 'prompt', message: 'Run tests' })
      const secondPromptSent = (sendCommand.mock.calls[1] as unknown as [string, { message: string }])?.[1]?.message
      expect(secondPromptSent).toBe('Run tests')
    } finally {
      await manager.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('exports a Native transcript into a valid Pi v3 JSONL session file that roundtrips through readPiTranscript', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'apex-pi-import-'))
    const repoDir = join(dir, 'repo')
    const sessionsRoot = join(dir, 'pi-sessions')
    try {
      const filePath = await createPiSessionFileFromTranscript(sessionsRoot, repoDir, {
        title: 'Native to Pi handoff',
        sourceFile: 'native://antigravity/abc-123',
        messages: [
          { id: '1', role: 'user', parts: [{ type: 'text', text: 'Check MCP hub latency\n[Delegation hint: use a model.]\n<!-- apex:model-routing -->hidden<!-- /apex:model-routing -->' }] },
          {
            id: '2',
            role: 'assistant',
            parts: [
              { type: 'toolCall', id: 'tc1', name: 'apex_mcp_search', args: { query: 'exa' } },
              { type: 'text', text: 'Exa MCP responded in 120ms.' },
            ],
          },
        ],
      })
      const roundtripped = await readPiTranscript(filePath, false)
      expect(roundtripped).toHaveLength(2)
      expect(roundtripped[0]).toMatchObject({ role: 'user' })
      expect(roundtripped[0]?.parts[0]).toMatchObject({ type: 'text', text: 'Check MCP hub latency' })
      expect(roundtripped[1]).toMatchObject({ role: 'assistant' })
      expect(roundtripped[1]?.parts[0]).toMatchObject({ type: 'text' })
      const assistantText = (roundtripped[1]?.parts[0] as { text?: string } | undefined)?.text
      expect(assistantText).toContain('Exa MCP responded in 120ms.')
      expect(assistantText).not.toContain('[Tools used:')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

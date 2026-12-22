// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWorkspaceRuntime } from '../../apps/desktop/src/hooks/useWorkspaceRuntime'
import { createWorkspaceActions, type WorkspaceActionsDeps } from '../../apps/desktop/src/hooks/useWorkspaceActions'
import { DEFAULT_SETTINGS } from '../../apps/desktop/src/lib/data'
import { createAgentTurnHandle } from '../../apps/desktop/src/app/agentTurnMachine'
import type { HarnessId, ApexApi, ProjectRecord, SessionRecord, TranscriptMessage } from '../../apps/desktop/src/types/api'

const project: ProjectRecord = {
  id: 'project', harness: 'pi', name: 'Project', path: '/project', folders: ['/project'], primaryFolder: '/project',
  pinned: false, createdAt: '2026-01-01T00:00:00.000Z', lastOpenedAt: '2026-01-01T00:00:00.000Z', sessionCount: 1,
}
const session: SessionRecord = {
  id: 'session', harness: 'pi', filePath: '/sessions/session.jsonl', projectPath: '/project', title: 'Session',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', status: 'idle', depth: 0,
}

type Workspace = ReturnType<typeof useWorkspaceRuntime>
let latest: Workspace
const noop = () => undefined

function Probe({
  bridge,
  harness = 'pi',
  initialProject = project,
  initialSession = session,
  sessions = [session],
}: {
  bridge: ApexApi | null
  harness?: HarnessId
  initialProject?: ProjectRecord
  initialSession?: SessionRecord
  sessions?: SessionRecord[]
}) {
  latest = useWorkspaceRuntime({
    bridge,
    harness,
    initialProject,
    initialSession,
    sessions,
    initialMessages: [],
    reportError: noop,
  })
  return null
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const flush = async () => { await act(async () => { await Promise.resolve() }) }

describe('prompt admission versus background transcript reads', () => {
  it('promotes the first persisted session without clearing the admitted transcript or generation', () => {
    act(() => { root.render(createElement(Probe, { bridge: null })) })
    act(() => { latest.activateWorkspace(project) })
    const generation = latest.workspaceRef.current.generation
    const prompt: TranscriptMessage = { id: 'first', role: 'user', timestamp: 1, parts: [{ type: 'text', text: 'Keep this prompt' }] }
    act(() => {
      latest.attachRuntime({ runtimeId: 'first-runtime', harness: 'pi', cwd: '/project', sessionFile: session.filePath, isStreaming: true }, generation)
      latest.setMessages([prompt])
      latest.promoteStartedSession(session, 'first-runtime')
    })
    expect(latest.activeSessionId).toBe(session.id)
    expect(latest.workspaceRef.current.sessionFile).toBe(session.filePath)
    expect(latest.workspaceRef.current.generation).toBe(generation)
    expect(latest.messages).toEqual([prompt])
    act(() => { latest.activateWorkspace(project) })
    act(() => { latest.promoteStartedSession(session, 'first-runtime') })
    expect(latest.activeSessionId).toBeUndefined()
    expect(latest.workspaceRef.current.sessionFile).toBeUndefined()
  })

  it('marks failed queued flushes across the active owner and clears them at a boundary', () => {
    act(() => { root.render(createElement(Probe, { bridge: null })) })
    act(() => { latest.queuePrompt('retry this prompt', 'queue') })
    const queuedId = latest.pendingQueuedPrompts[0].id
    act(() => { latest.markQueuedPromptFlushFailed(queuedId) })
    expect(latest.pendingQueuedPrompts).toMatchObject([{ id: queuedId, flushAttemptFailed: true }])
    act(() => { latest.clearQueuedPromptFlushFailures() })
    expect(latest.pendingQueuedPrompts).toMatchObject([{ id: queuedId }])
    expect(latest.pendingQueuedPrompts[0].flushAttemptFailed).toBeUndefined()
  })

  it('keeps queued Pi prompts with their thread when navigating away and back', () => {
    const otherSession: SessionRecord = {
      ...session,
      id: 'other-session',
      filePath: '/sessions/other-session.jsonl',
      title: 'Other session',
    }
    act(() => { root.render(createElement(Probe, { bridge: null, sessions: [session, otherSession] })) })

    act(() => { latest.queuePrompt('keep this Pi follow-up', 'queue') })
    expect(latest.pendingQueuedPrompts.map((prompt) => prompt.text)).toEqual(['keep this Pi follow-up'])

    act(() => { latest.activateWorkspace(project, otherSession) })
    expect(latest.pendingQueuedPrompts).toEqual([])
    act(() => { latest.queuePrompt('other thread follow-up', 'queue') })

    act(() => { latest.activateWorkspace(project, session) })
    expect(latest.pendingQueuedPrompts.map((prompt) => prompt.text)).toEqual(['keep this Pi follow-up'])

    act(() => { latest.activateWorkspace(project, otherSession) })
    expect(latest.pendingQueuedPrompts.map((prompt) => prompt.text)).toEqual(['other thread follow-up'])
  })

  it.each(['pi'] as const)('promotes an acknowledged %s steer into history while leaving true queued prompts pending', (harness) => {
    let flushFrame: FrameRequestCallback | undefined
    vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => { flushFrame = callback; return 1 }))
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    const harnessProject = { ...project, harness }
    const harnessSession = { ...session, harness }
    act(() => { root.render(createElement(Probe, { bridge: null, harness, initialProject: harnessProject, initialSession: harnessSession })) })
    act(() => {
      latest.setMessages([{
        id: 'assistant-live', role: 'assistant', timestamp: 1, streaming: true,
        parts: [{ type: 'text', text: 'Working before the steer.' }],
      }])
      latest.queuePrompt('change direction', 'steer', [{ type: 'text', text: 'change direction' }], 2)
      latest.queuePrompt('do this next turn', 'queue')
    })

    act(() => { latest.reconcileQueuedPrompts({ queuedCount: 1, steering: ['change direction'], followUps: [] }) })
    expect(latest.pendingQueuedPrompts.map((prompt) => prompt.intent)).toEqual(['steer', 'queue'])

    act(() => {
      latest.reconcileQueuedPrompts({
        queuedCount: 0,
        steering: [],
        followUps: [],
        active: { kind: 'turn', phase: 'preparing', label: 'change direction' },
      })
      flushFrame?.(3)
    })

    expect(latest.pendingQueuedPrompts.map((prompt) => prompt.text)).toEqual(['do this next turn'])
    expect(latest.messages).toMatchObject([
      { id: 'assistant-live', role: 'assistant', streaming: false },
      { role: 'user', steerState: 'read', timestamp: 2, parts: [{ type: 'text', text: 'change direction' }] },
      { role: 'system', kind: 'steer-read-marker', parts: [{ type: 'text', text: 'Steer read here' }] },
    ])
  })

  it('removes a cancelled steer without promoting it into transcript history', () => {
    act(() => { root.render(createElement(Probe, { bridge: null })) })
    act(() => { latest.queuePrompt('cancel this steer', 'steer') })
    act(() => { latest.reconcileQueuedPrompts({ queuedCount: 1, steering: ['cancel this steer'], followUps: [] }) })
    act(() => { latest.reconcileQueuedPrompts({ queuedCount: 0, steering: [], followUps: [] }) })

    expect(latest.pendingQueuedPrompts).toEqual([])
    expect(latest.messages).toEqual([])
  })

  it('settles a steer picked up before its scheduler update reaches the renderer', () => {
    let flushFrame: FrameRequestCallback | undefined
    vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => { flushFrame = callback; return 1 }))
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    act(() => { root.render(createElement(Probe, { bridge: null })) })
    act(() => {
      latest.setMessages([{ id: 'assistant-live', role: 'assistant', timestamp: 1, streaming: true, parts: [] }])
      const id = latest.queuePrompt('fast steer', 'steer', [{ type: 'text', text: 'fast steer' }], 2)
      latest.acknowledgeSteer(id, {
        queuedCount: 0,
        steering: [],
        followUps: [],
        active: { kind: 'turn', phase: 'running', label: 'fast steer' },
      })
      flushFrame?.(3)
    })

    expect(latest.pendingQueuedPrompts).toEqual([])
    expect(latest.messages).toMatchObject([
      { id: 'assistant-live', role: 'assistant', streaming: false },
      { role: 'user', steerState: 'read', timestamp: 2, parts: [{ type: 'text', text: 'fast steer' }] },
      { role: 'system', kind: 'steer-read-marker', parts: [{ type: 'text', text: 'Steer read here' }] },
    ])
  })

  it('keeps the optimistic user message when a pending background read resolves after the prompt', async () => {
    let resolveRead!: (value: TranscriptMessage[]) => void
    const read = vi.fn(() => new Promise<TranscriptMessage[]>((resolve) => { resolveRead = resolve }))
    const bridge = {
      sessions: { read },
      agent: { list: vi.fn(async () => []) },
    } as unknown as ApexApi

    await act(async () => { root.render(createElement(Probe, { bridge })) })
    await flush()
    expect(read).toHaveBeenCalledTimes(1)

    const generation = latest.workspaceRef.current.generation
    const userMessage: TranscriptMessage = {
      id: 'user-1754500000000', role: 'user', timestamp: 1, parts: [{ type: 'text', text: 'run the tests' }],
    }
    await act(async () => {
      expect(latest.prepareForPrompt(generation)).toBe(true)
      latest.setMessages((items) => [...items, userMessage])
    })

    await act(async () => {
      resolveRead([{ id: 'record-1', role: 'assistant', timestamp: 0, parts: [{ type: 'text', text: 'old answer' }] }])
    })
    await flush()

    expect(latest.messages.some((message) => message.id === 'user-1754500000000')).toBe(true)
  })

  it('keeps partial text when switching away and back before the first disk read resolves', async () => {
    const reads: Array<(rows: TranscriptMessage[]) => void> = []
    const bridge = { sessions: { read: () => new Promise<TranscriptMessage[]>((resolve) => reads.push(resolve)) } } as unknown as ApexApi
    const delta = (text: string) => ({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } })
    act(() => { root.render(createElement(Probe, { bridge })) })
    act(() => {
      latest.attachRuntime({ runtimeId: 'live', harness: 'pi', cwd: project.path, sessionFile: session.filePath, isStreaming: true }, 0)
      latest.queueAgentEvent(delta('before'))
      latest.activateWorkspace(project)
      latest.queueBackgroundEvent('live', delta(' away'))
      latest.activateWorkspace(project, session)
    })
    expect(latest.messages.at(-1)?.parts).toMatchObject([{ text: 'before away' }])
    act(() => { latest.queueAgentEvent(delta(' back')) })
    const disk: TranscriptMessage[] = [
      { id: 'old', role: 'assistant', timestamp: 0, parts: [{ type: 'text', text: 'old answer' }] },
      { id: 'prompt', role: 'user', timestamp: 1, parts: [{ type: 'text', text: 'current prompt' }] },
    ]
    expect(reads).toHaveLength(1)
    await act(async () => { reads[0](disk) })
    expect(latest.messages).toMatchObject([...disk, { role: 'assistant', parts: [{ text: 'before away back' }] }])
  })

  it('parks the full streaming transcript when a harness switch renders a catalog without the session', async () => {
    const disk: TranscriptMessage[] = [
      { id: 'prompt', role: 'user', timestamp: 1, parts: [{ type: 'text', text: 'Ask a sub-agent' }] },
      { id: 'work', role: 'assistant', timestamp: 2, streaming: true, parts: [{ type: 'text', text: 'earlier work' }] },
    ]
    const read = vi.fn(async () => disk)
    const bridge = { sessions: { read } } as unknown as ApexApi
    await act(async () => { root.render(createElement(Probe, { bridge })) })
    act(() => { latest.attachRuntime({ runtimeId: 'live', harness: 'pi', cwd: project.path, sessionFile: session.filePath, isStreaming: true }, 0) })
    expect(latest.messages).toMatchObject(disk)

    // The other harness's catalog renders before bootstrap blanks the workspace and parks the run.
    act(() => { root.render(createElement(Probe, { bridge, sessions: [] })) })
    act(() => { latest.activateWorkspace(project) })
    act(() => { root.render(createElement(Probe, { bridge })) })
    act(() => { latest.activateWorkspace(project, session) })

    expect(latest.messages).toMatchObject(disk)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('reads a selected session during activation and ignores the previous session’s late reply', async () => {
    const other = { ...session, id: 'other', filePath: '/sessions/other.jsonl' }
    let resolveRead!: (value: TranscriptMessage[]) => void
    const read = vi.fn((_filePath: string) => new Promise<TranscriptMessage[]>((resolve) => { resolveRead = resolve }))
    const bridge = {
      sessions: { read },
      agent: { list: vi.fn(async () => []) },
    } as unknown as ApexApi

    await act(async () => { root.render(createElement(Probe, { bridge, sessions: [session, other] })) })
    await flush()
    const resolvePrevious = resolveRead
    act(() => {
      latest.activateWorkspace(project, other)
      expect(read.mock.calls).toEqual([[session.filePath], [other.filePath]])
    })

    await act(async () => {
      resolveRead([{ id: 'record-1', role: 'assistant', timestamp: 0, parts: [{ type: 'text', text: 'persisted answer' }] }])
      resolvePrevious([])
    })
    await flush()

    expect(latest.messages.map((message) => message.id)).toEqual(['record-1'])
    expect(latest.loadingSession).toBe(false)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('does not insert an optimistic streaming assistant into a replacement workspace when followUp resolves after a switch', async () => {
    const runningSession: SessionRecord = { ...session, status: 'running' }
    const otherSession: SessionRecord = { ...session, id: 'other', filePath: '/sessions/other.jsonl', status: 'idle' }
    const followUp = vi.fn(async () => {
      latest.activateWorkspace(project, otherSession)
      return false
    })
    const start = vi.fn(async () => ({ runtimeId: 'started', harness: 'pi' as const, cwd: '/project', sessionFile: '/sessions/session.jsonl', isStreaming: false }))
    const bridge = {
      sessions: {
        read: vi.fn(async (filePath: string) => filePath === otherSession.filePath
          ? [{ id: 'other-existing', role: 'assistant' as const, timestamp: 1, parts: [{ type: 'text' as const, text: 'Replacement workspace transcript' }] }]
          : []),
        followUp,
        list: vi.fn(async () => [runningSession, otherSession]),
      },
      agent: {
        list: vi.fn(async () => []),
        start,
        stop: vi.fn(async () => true),
        command: vi.fn(async () => ({})),
      },
      projects: {
        grantInferred: vi.fn(async () => project),
      },
    } as unknown as ApexApi

    await act(async () => {
      root.render(createElement(Probe, { bridge, initialSession: runningSession, sessions: [runningSession, otherSession] }))
    })
    await flush()

    const actions = createWorkspaceActions(() => ({
      bridge,
      initialized: true,
      projects: [project],
      sessions: [runningSession, otherSession],
      activeProject: project,
      workspace: latest,
      settingsState: { settings: DEFAULT_SETTINGS } as WorkspaceActionsDeps['settingsState'],
      layout: {} as WorkspaceActionsDeps['layout'],
      provider: { model: 'fixture/test-model', effort: 'medium', fast: false, selectedModel: { input: ['text'] } } as unknown as WorkspaceActionsDeps['provider'],
      pluginSkills: {} as WorkspaceActionsDeps['pluginSkills'],
      agentTurn: createAgentTurnHandle(),
      gitRequestRef: { current: 0 },
      demoTimerRef: { current: [] },
      setProjects: () => undefined,
      setSessions: () => undefined,
      setGitSnapshot: () => undefined,
      setView: () => undefined,
      setPaletteOpen: () => undefined,
      setToast: () => undefined,
      setSubmitting: () => undefined,
      refreshSchedules: async () => undefined,
      resetBrowserView: () => undefined,
      clearSessionAttention: () => undefined,
      reportError: () => undefined,
    }))

    await act(async () => {
      await actions.sendPrompt('steer the running session', [], 'steer')
    })
    await flush()

    expect(followUp).toHaveBeenCalledTimes(1)
    expect(start).not.toHaveBeenCalled()
    expect(latest.messages.map((message) => message.id)).toEqual(['other-existing'])
    expect(latest.messages.some((message) => message.streaming)).toBe(false)
  })

  it('clears submission admission across a workspace switch so the next session can send immediately', async () => {
    const otherSession: SessionRecord = { ...session, id: 'other', filePath: '/sessions/other.jsonl', status: 'idle' }
    let resolveFirstStart!: (value: { runtimeId: string; harness: 'pi'; cwd: string; sessionFile?: string; isStreaming: boolean }) => void
    const firstStartPromise = new Promise<{ runtimeId: string; harness: 'pi'; cwd: string; sessionFile?: string; isStreaming: boolean }>((resolve) => {
      resolveFirstStart = resolve
    })
    const start = vi.fn((options: { sessionPath?: string }) => (
      options.sessionPath === session.filePath
        ? firstStartPromise
        : Promise.resolve({
            runtimeId: `started-${options.sessionPath ?? 'new'}`,
            harness: 'pi' as const,
            cwd: '/project',
            sessionFile: options.sessionPath,
            isStreaming: false,
          })
    ))
    const command = vi.fn(async () => ({}))
    const bridge = {
      sessions: {
        read: vi.fn(async () => []),
        followUp: vi.fn(async () => false),
        list: vi.fn(async () => [session, otherSession]),
      },
      agent: { list: vi.fn(async () => []), start, stop: vi.fn(async () => true), command },
      projects: { grantInferred: vi.fn(async () => project) },
    } as unknown as ApexApi

    await act(async () => {
      root.render(createElement(Probe, { bridge, initialSession: session, sessions: [session, otherSession] }))
    })
    await flush()

    const agentTurn = createAgentTurnHandle()
    let submitting = false
    const actions = createWorkspaceActions(() => ({
      bridge,
      initialized: true,
      projects: [project],
      sessions: [session, otherSession],
      activeProject: project,
      workspace: latest,
      settingsState: { settings: DEFAULT_SETTINGS } as WorkspaceActionsDeps['settingsState'],
      layout: {} as WorkspaceActionsDeps['layout'],
      provider: { model: 'fixture/test-model', effort: 'medium', fast: false, selectedModel: { input: ['text'] } } as unknown as WorkspaceActionsDeps['provider'],
      pluginSkills: {} as WorkspaceActionsDeps['pluginSkills'],
      agentTurn,
      gitRequestRef: { current: 0 },
      demoTimerRef: { current: [] },
      setProjects: () => undefined,
      setSessions: () => undefined,
      setGitSnapshot: () => undefined,
      setView: () => undefined,
      setPaletteOpen: () => undefined,
      setToast: () => undefined,
      setSubmitting: (next) => { submitting = typeof next === 'function' ? next(submitting) : next },
      refreshSchedules: async () => undefined,
      resetBrowserView: () => undefined,
      clearSessionAttention: () => undefined,
      reportError: () => undefined,
    }))

    let firstSend!: Promise<void>
    await act(async () => {
      firstSend = actions.sendPrompt('first session message')
    })
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ sessionPath: session.filePath }))
    await act(async () => {
      latest.activateWorkspace(project, otherSession)
      agentTurn.send({ type: 'WORKSPACE_CHANGED' })
    })

    await act(async () => {
      await actions.sendPrompt('second session message')
    })
    expect(command).toHaveBeenCalledWith(`started-${otherSession.filePath}`, expect.objectContaining({ type: 'prompt', message: 'second session message' }))

    await act(async () => {
      resolveFirstStart({
        runtimeId: `started-${session.filePath}`,
        harness: 'pi',
        cwd: '/project',
        sessionFile: session.filePath,
        isStreaming: false,
      })
      await firstSend
    })
    expect(submitting).toBe(false)
    expect(agentTurn.current().matches({ admission: 'idle' })).toBe(true)
  })

  it('does not cancel an initial history load when agent_start arrives before disk read resolves', async () => {
    let resolveRead!: (value: TranscriptMessage[]) => void
    const read = vi.fn(() => new Promise<TranscriptMessage[]>((resolve) => { resolveRead = resolve }))
    const bridge = {
      sessions: { read },
      agent: { list: vi.fn(async () => []) },
    } as unknown as ApexApi

    await act(async () => { root.render(createElement(Probe, { bridge })) })
    await flush()
    expect(latest.loadingSession).toBe(true)

    await act(async () => {
      latest.attachRuntime({ runtimeId: 'live', harness: 'pi', cwd: project.path, sessionFile: session.filePath, isStreaming: true }, 0)
      latest.queueAgentEvent({ type: 'agent_start' })
      latest.reconcileTranscriptForEvent('live', { type: 'agent_start' })
      latest.queueAgentEvent({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'new turn reply' } })
    })
    expect(latest.loadingSession).toBe(true)

    const disk: TranscriptMessage[] = [
      { id: 'u1', role: 'user', timestamp: 1, parts: [{ type: 'text', text: 'earlier prompt' }] },
      { id: 'a1', role: 'assistant', timestamp: 2, completedAt: 3, streaming: false, parts: [{ type: 'text', text: 'earlier answer' }] },
    ]
    await act(async () => { resolveRead(disk) })
    await flush()

    expect(latest.loadingSession).toBe(false)
    expect(latest.messages).toMatchObject([
      ...disk,
      { role: 'assistant', streaming: true, parts: [{ type: 'text', text: 'new turn reply' }] },
    ])
  })

  it('does not cancel an initial history load when sendPrompt queues behind a still-running session', async () => {
    let resolveRead!: (value: TranscriptMessage[]) => void
    const read = vi.fn(() => new Promise<TranscriptMessage[]>((resolve) => { resolveRead = resolve }))
    const runningSession: SessionRecord = { ...session, status: 'running' }
    const bridge = {
      sessions: { read, followUp: vi.fn(async () => true), list: vi.fn(async () => [runningSession]) },
      agent: { list: vi.fn(async () => []), start: vi.fn(), stop: vi.fn(), command: vi.fn() },
      projects: { grantInferred: vi.fn(async () => project) },
    } as unknown as ApexApi

    await act(async () => {
      root.render(createElement(Probe, { bridge, initialSession: runningSession, sessions: [runningSession] }))
    })
    await flush()
    expect(latest.loadingSession).toBe(true)

    const actions = createWorkspaceActions(() => ({
      bridge,
      initialized: true,
      projects: [project],
      sessions: [runningSession],
      activeProject: project,
      workspace: latest,
      settingsState: { settings: DEFAULT_SETTINGS } as WorkspaceActionsDeps['settingsState'],
      layout: {} as WorkspaceActionsDeps['layout'],
      provider: { model: 'fixture/test-model', effort: 'medium', fast: false, selectedModel: { input: ['text'] } } as unknown as WorkspaceActionsDeps['provider'],
      pluginSkills: {} as WorkspaceActionsDeps['pluginSkills'],
      agentTurn: createAgentTurnHandle(),
      gitRequestRef: { current: 0 },
      demoTimerRef: { current: [] },
      setProjects: () => undefined,
      setSessions: () => undefined,
      setGitSnapshot: () => undefined,
      setView: () => undefined,
      setPaletteOpen: () => undefined,
      setToast: () => undefined,
      setSubmitting: () => undefined,
      refreshSchedules: async () => undefined,
      resetBrowserView: () => undefined,
      clearSessionAttention: () => undefined,
      reportError: () => undefined,
    }))

    await act(async () => { await actions.sendPrompt('queued behind busy session', [], 'queue') })
    expect(latest.pendingQueuedPrompts.map((p) => p.text)).toEqual(['queued behind busy session'])
    expect(latest.loadingSession).toBe(true)

    const disk: TranscriptMessage[] = [
      { id: 'u1', role: 'user', timestamp: 1, parts: [{ type: 'text', text: 'kept history' }] },
    ]
    await act(async () => { resolveRead(disk) })
    await flush()

    expect(latest.loadingSession).toBe(false)
    expect(latest.messages).toEqual(disk)
  })

  it('clears a flushed Antigravity queued prompt on agent_start without waiting for the prompt RPC to settle', async () => {
    const nativeProject: ProjectRecord = { ...project, harness: 'native' }
    const nativeSession: SessionRecord = {
      ...session, harness: 'native', id: 'native://antigravity/s1', filePath: 'native://antigravity/s1',
      provider: 'antigravity', model: 'gemini-4-neon',
    }
    const agyRuntime = {
      runtimeId: 'antigravity:s1', harness: 'native' as const, engine: 'antigravity-acp' as const,
      cwd: nativeProject.path, sessionFile: nativeSession.filePath, isStreaming: false,
    }
    const listeners = new Set<(envelope: { runtimeId: string; event: Record<string, unknown> }) => void>()
    let resolvePrompt!: (value: Record<string, unknown>) => void
    const command = vi.fn(() => new Promise<Record<string, unknown>>((resolve) => { resolvePrompt = resolve }))
    const bridge = {
      sessions: { read: vi.fn(async () => []), followUp: vi.fn(async () => false), list: vi.fn(async () => [nativeSession]) },
      agent: {
        list: vi.fn(async () => [agyRuntime]),
        start: vi.fn(async () => agyRuntime),
        stop: vi.fn(async () => true),
        command,
        onEvent: vi.fn((listener: (envelope: { runtimeId: string; event: Record<string, unknown> }) => void) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        }),
      },
      projects: { grantInferred: vi.fn(async () => nativeProject) },
    } as unknown as ApexApi

    await act(async () => {
      root.render(createElement(Probe, { bridge, harness: 'native', initialProject: nativeProject, initialSession: nativeSession, sessions: [nativeSession] }))
    })
    await flush()
    act(() => { latest.attachRuntime(agyRuntime, 0) })
    let queuedId = ''
    act(() => { queuedId = latest.queuePrompt('run on antigravity', 'queue') })
    expect(latest.pendingQueuedPrompts).toHaveLength(1)

    const agentTurn = createAgentTurnHandle()
    const actions = createWorkspaceActions(() => ({
      bridge,
      initialized: true,
      projects: [nativeProject],
      sessions: [nativeSession],
      activeProject: nativeProject,
      workspace: latest,
      settingsState: { settings: { ...DEFAULT_SETTINGS, activeHarness: 'native' } } as WorkspaceActionsDeps['settingsState'],
      layout: {} as WorkspaceActionsDeps['layout'],
      provider: { model: 'antigravity/gemini-4-neon', effort: 'medium', fast: false, selectedModel: { input: ['text'] } } as unknown as WorkspaceActionsDeps['provider'],
      pluginSkills: {} as WorkspaceActionsDeps['pluginSkills'],
      agentTurn,
      gitRequestRef: { current: 0 },
      demoTimerRef: { current: [] },
      setProjects: () => undefined,
      setSessions: () => undefined,
      setGitSnapshot: () => undefined,
      setView: () => undefined,
      setPaletteOpen: () => undefined,
      setToast: () => undefined,
      setSubmitting: () => undefined,
      refreshSchedules: async () => undefined,
      resetBrowserView: () => undefined,
      clearSessionAttention: () => undefined,
      reportError: () => undefined,
    }))

    let flushPromise!: Promise<void>
    await act(async () => { flushPromise = actions.sendPrompt('run on antigravity', [], 'queue', queuedId) })
    await vi.waitFor(() => expect(command).toHaveBeenCalledOnce())

    // Simulate Antigravity emitting agent_start while the prompt RPC stays open for the entire turn.
    await act(async () => {
      for (const listener of listeners) listener({ runtimeId: agyRuntime.runtimeId, event: { type: 'agent_start' } })
      await flushPromise
    })

    expect(latest.pendingQueuedPrompts).toEqual([])
    expect(agentTurn.current().matches({ turn: 'optimistic' })).toBe(true)

    // Resolving the RPC later settles the optimistic turn cleanly.
    await act(async () => { resolvePrompt({ success: true }) })
    await flush()
    expect(agentTurn.current().matches({ turn: 'idle' })).toBe(true)
  })
})

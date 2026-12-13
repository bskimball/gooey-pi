import { describe, expect, it, vi } from 'vitest'
import { createAgentTurnHandle } from '../../apps/desktop/src/app/agentTurnMachine'
import { createWorkspaceActions, type WorkspaceActionsDeps } from '../../apps/desktop/src/hooks/useWorkspaceActions'
import type { ApexApi, RuntimeInfo, SessionRecord, TranscriptMessage } from '../../apps/desktop/src/types/api'

import { runBashCommand, runExtensionCommandNow } from '../../apps/desktop/src/lib/runtime-commands'
import { availableCommands, parseRuntimeCommands } from '../../apps/desktop/src/lib/composer-commands'

describe('runtime command response contracts', () => {
  it('prioritizes Pi task suggestions over runtime collisions without changing other runtime commands', () => {
    const commands = availableCommands('pi', [{ name: 'btw', source: 'extension' }, { name: 'finish', source: 'prompt' }, { name: 'deploy', source: 'extension' }], [])
    expect(commands.filter((command) => command.name === 'btw')).toEqual([{ name: 'btw', description: 'Open a side thread, optionally asking a question', argumentHint: '[question]', source: 'builtin' }])
    expect(commands.filter((command) => command.name === 'finish')).toEqual([{ name: 'finish', description: 'Review and finish the saved task', source: 'builtin' }])
    expect(commands).toContainEqual({ name: 'deploy', source: 'extension' })
    // Simulate a future non-Pi harness: runtime entries must remain unchanged.
    const other = availableCommands('other' as Parameters<typeof availableCommands>[0], [{ name: 'btw', source: 'extension' }], [])
    expect(other.filter((command) => command.name === 'btw')).toEqual([{ name: 'btw', source: 'extension' }])
    expect(other.some((command) => command.name === 'finish')).toBe(false)
  })

  it('validates runtime command listings at the bridge boundary', () => {
    for (const value of [null, undefined, 1, {}, { data: null }, { data: { commands: {} } }]) expect(parseRuntimeCommands(value)).toEqual([])
    expect(parseRuntimeCommands({ data: { commands: [null, 1, {}, { name: '' }, { name: 'two words', source: 'extension' }, { name: 'x', source: 1 }, { name: 'x', source: 'unknown' }, { name: 'deploy', source: 'extension', description: 'Deploy' }, { name: 'template', source: 'prompt', description: '' }, { name: 'skill:review', source: 'skill', description: 1 }] } })).toEqual([
      { name: 'deploy', source: 'extension', description: 'Deploy' }, { name: 'template', source: 'prompt' }, { name: 'skill:review', source: 'skill' },
    ])
  })

  it('dispatches only listed extension commands through immediate prompt RPC', async () => {
    const command = vi.fn(async () => ({ data: { commands: [{ name: 'deploy', source: 'extension' }, { name: 'template', source: 'prompt' }] } }))
    const bridge = { agent: { command } } as unknown as ApexApi
    let messages: TranscriptMessage[] = []
    const echo = { isCurrent: () => true, setMessages: (update: TranscriptMessage[] | ((items: TranscriptMessage[]) => TranscriptMessage[])) => { messages = typeof update === 'function' ? update(messages) : update } }
    expect(await runExtensionCommandNow(bridge, 'r', 'plain text', () => true, echo)).toBe(false)
    expect(command).not.toHaveBeenCalled()
    expect(await runExtensionCommandNow(bridge, 'r', '/template args', () => true, echo)).toBe(false)
    expect(messages).toEqual([])
    expect(await runExtensionCommandNow(bridge, 'r', '/deploy args', () => true, echo)).toBe(true)
    expect(command).toHaveBeenLastCalledWith('r', { type: 'prompt', message: '/deploy args', streamingBehavior: 'followUp' })
    expect(messages).toMatchObject([{ role: 'user', parts: [{ type: 'text', text: '/deploy args' }] }])
  })

  it.each([
    { data: { output: 'hello', exitCode: 0 }, exclude: false, text: 'hello', error: false },
    { data: { output: 'bad', exitCode: 1 }, exclude: false, text: 'bad', error: true },
    { data: { output: 'partial', cancelled: true, truncated: true, fullOutputPath: '/tmp/full' }, exclude: true, text: 'partial\n\n[Output truncated. Full output: /tmp/full]\n\n[Cancelled] [Not sent to the model]', error: true },
    { data: { truncated: true }, exclude: false, text: '', error: false },
    { data: null, exclude: true, text: '[Not sent to the model]', error: false },
  ])('renders bash results without losing response semantics: $text', async ({ data, exclude, text, error }) => {
    let messages: TranscriptMessage[] = [{ id: 'other', role: 'user', parts: [] }]
    const command = vi.fn(async () => ({ data }))
    const bridge = { agent: { command } } as unknown as ApexApi
    await runBashCommand({ bridge, runtimeId: 'r', bash: { command: 'echo hello', excludeFromContext: exclude }, isCurrent: () => true, setMessages: (update) => { messages = typeof update === 'function' ? update(messages) : update } })
    expect(command).toHaveBeenCalledWith('r', { type: 'bash', command: 'echo hello', ...(exclude ? { excludeFromContext: true } : {}) })
    expect(messages[0].id).toBe('other')
    expect(messages[1]).toMatchObject({ streaming: false, parts: [{ type: 'toolCall', name: 'bash', args: { command: 'echo hello' } }, { type: 'toolResult', name: 'bash', text, isError: error }] })
  })

  it('removes only the failed bash row and leaves replacement sessions untouched', async () => {
    let current = true
    let messages: TranscriptMessage[] = [{ id: 'other', role: 'user', parts: [] }]
    const setMessages: Parameters<typeof runBashCommand>[0]['setMessages'] = (update) => { messages = typeof update === 'function' ? update(messages) : update }
    const command = vi.fn(async () => { throw new Error('failed') })
    const bridge = { agent: { command } } as unknown as ApexApi
    const args = { bridge, runtimeId: 'r', bash: { command: 'false', excludeFromContext: false }, isCurrent: () => current, setMessages }
    await expect(runBashCommand(args)).rejects.toThrow('failed')
    expect(messages.map((item) => item.id)).toEqual(['other'])
    command.mockImplementationOnce(async () => { current = false; messages = [{ id: 'replacement', role: 'user', parts: [] }]; throw new Error('gone') })
    await expect(runBashCommand(args)).rejects.toThrow('gone')
    expect(messages.map((item) => item.id)).toEqual(['replacement'])
    const idleBridge = { agent: { command: vi.fn(async () => ({ data: {} })) } } as unknown as ApexApi
    await runBashCommand({ ...args, bridge: idleBridge })
    expect(messages.map((item) => item.id)).toEqual(['replacement'])
  })
})

const baseProject = {
  id: 'compact-project',
  harness: 'pi' as const,
  name: 'Compact project',
  path: '/compact-project',
  folders: ['/compact-project'],
  primaryFolder: '/compact-project',
  pinned: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  lastOpenedAt: '2026-01-01T00:00:00.000Z',
  sessionCount: 1,
}

const session = (status: SessionRecord['status'] = 'idle'): SessionRecord => ({
  id: 'compact-session',
  harness: 'pi',
  filePath: '/compact-project/session.jsonl',
  projectPath: '/compact-project',
  title: 'Compact session',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  status,
  depth: 0,
})

const runtime = (runtimeId = 'idle-runtime', isStreaming = false): RuntimeInfo => ({
  runtimeId,
  harness: 'pi',
  cwd: baseProject.primaryFolder,
  sessionFile: session().filePath,
  isStreaming,
})

interface FixtureOptions {
  runtime?: RuntimeInfo | null
  sessionStatus?: SessionRecord['status']
  ownsStreaming?: boolean
  withSession?: boolean
  harness?: 'pi'
  /** Pi `get_commands` listing; omitted means the runtime reports none. */
  commands?: Array<{ name: string; source: string }>
  startError?: Error
  imageInputSupported?: boolean
  flushPendingMutations?(runtime?: RuntimeInfo): Promise<void>
}

function fixture({ runtime: configuredRuntime = null, sessionStatus = 'idle', ownsStreaming = false, withSession = true, harness = 'pi', commands = [], startError, imageInputSupported = true, flushPendingMutations }: FixtureOptions = {}) {
  const project = { ...baseProject, harness }
  if (configuredRuntime) configuredRuntime = { ...configuredRuntime, harness }
  let currentRuntime = configuredRuntime
  let messages: TranscriptMessage[] = []
  const currentSession = withSession ? { ...session(sessionStatus), harness } : undefined
  const workspaceRef: { current: { generation: number; project: typeof project; session: SessionRecord | undefined; cwd: string; sessionFile: string | undefined } } = {
    current: {
      generation: 1,
      project,
      session: currentSession,
      cwd: project.primaryFolder,
      sessionFile: currentSession?.filePath,
    },
  }
  const runtimeIdRef = { current: ownsStreaming && configuredRuntime ? configuredRuntime.runtimeId : null as string | null }
  const runtimeOwnerRef = {
    current: ownsStreaming && configuredRuntime
      ? { runtimeId: configuredRuntime.runtimeId, generation: 1 }
      : null as { runtimeId: string; generation: number } | null,
  }
  const command = vi.fn(async (_runtimeId: string, request: Record<string, unknown>): Promise<Record<string, unknown>> => request.type === 'get_commands' ? { data: { commands } } : {})
  const start = vi.fn(async (): Promise<RuntimeInfo> => {
    if (startError) throw startError
    return { ...runtime('started-runtime'), harness }
  })
  const followUp = vi.fn(async () => true)
  const queuePrompt = vi.fn(() => 'pending-prompt')
  const setToast = vi.fn()
  const reportError = vi.fn()
  const workspace = {
    runtime: currentRuntime,
    workspaceRef,
    runtimeIdRef,
    runtimeOwnerRef,
    prepareForPrompt: () => true,
    activateWorkspace: (nextProject: typeof project) => {
      workspaceRef.current = { generation: workspaceRef.current.generation + 1, project: nextProject, cwd: nextProject.primaryFolder, session: undefined, sessionFile: undefined }
      messages = []
      return workspaceRef.current.generation
    },
    adoptCreatedSession: (created: SessionRecord, generation: number) => {
      if (workspaceRef.current.generation === generation) workspaceRef.current = { ...workspaceRef.current, session: created, sessionFile: created.filePath }
    },
    attachRuntime: (next: RuntimeInfo | undefined, generation = workspaceRef.current.generation) => {
      if (workspaceRef.current.generation !== generation) return
      currentRuntime = next ?? null
      runtimeIdRef.current = next?.runtimeId ?? null
      runtimeOwnerRef.current = next ? { runtimeId: next.runtimeId, generation } : null
    },
    setRuntime: (next: RuntimeInfo | ((current: RuntimeInfo | null) => RuntimeInfo | null)) => {
      currentRuntime = typeof next === 'function' ? next(currentRuntime) : next
    },
    setMessages: (next: TranscriptMessage[] | ((current: TranscriptMessage[]) => TranscriptMessage[])) => {
      messages = typeof next === 'function' ? next(messages) : next
    },
    queuePrompt,
    removeQueuedPrompt: vi.fn(),
    acceptSteer: vi.fn(),
    acknowledgeSteer: vi.fn(),
    markQueuedPromptFlushFailed: vi.fn(),
  }
  const agentList = vi.fn(async () => configuredRuntime ? [configuredRuntime] : [])
  const bridge = {
    projects: { touch: vi.fn(async () => true) },
    agent: { list: agentList, command, start, stop: vi.fn(async () => false) },
    sessions: { create: vi.fn(async () => session()), followUp, list: vi.fn(async () => []) },
  } as unknown as ApexApi
  let workspaceSessions: SessionRecord[] = currentSession ? [currentSession] : []
  const agentTurn = createAgentTurnHandle()
  // Seed the turn from main's streaming flag, as the App runtime mirror does.
  if (ownsStreaming && configuredRuntime?.isStreaming) agentTurn.send({ type: 'RUNTIME_STREAMING' })
  const actions = createWorkspaceActions(() => ({
    bridge,
    projects: [project],
    sessions: workspaceSessions,
    activeProject: project,
    workspace,
    settingsState: { settings: { activeHarness: harness } },
    provider: { model: 'auto', effort: 'medium', fast: false, selectedModel: { input: imageInputSupported ? ['text', 'image'] : ['text'] }, flushPendingMutations },
    agentTurn,
    initialized: true,
    layout: {},
    pluginSkills: {},
    gitRequestRef: { current: 0 },
    demoTimerRef: { current: [] },
    setProjects: vi.fn(),
    setSessions: (update: React.SetStateAction<SessionRecord[]>) => { workspaceSessions = typeof update === 'function' ? update(workspaceSessions) : update },
    setGitSnapshot: vi.fn(),
    setView: vi.fn(),
    setPaletteOpen: vi.fn(),
    setToast,
    setSubmitting: vi.fn(),
    refreshSchedules: vi.fn(),
    resetBrowserView: vi.fn(),
    clearSessionAttention: vi.fn(),
    reportError,
  } as unknown as WorkspaceActionsDeps))

  return { actions, bridge, command, agentList, workspace, sessions: () => workspaceSessions, currentRuntime: () => currentRuntime, start, followUp, queuePrompt, setToast, reportError, messages: () => messages }
}

describe('image prompt admission', () => {
  const images = [{ type: 'image' as const, mimeType: 'image/png', data: 'iVBORw0KGgo=' }]

  it.each([
    { streaming: false, owned: false, intent: 'queue' as const, commandType: 'prompt' },
    { streaming: true, owned: true, intent: 'steer' as const, commandType: 'steer' },
    { streaming: true, owned: false, intent: 'queue' as const, commandType: 'follow_up' },
    { streaming: true, owned: true, intent: 'queue' as const, commandType: 'follow_up' },
  ])('rejects $commandType when an extension handles the message without delivery (owned: $owned)', async ({ streaming, owned, intent, commandType }) => {
    const state = fixture({ runtime: runtime('image-runtime', streaming), ownsStreaming: owned })
    state.command.mockResolvedValue({ data: { disposition: 'handled' } })
    await expect(state.actions.sendPrompt('Explain this screenshot', images, intent)).rejects.toThrow('extension')
    expect(state.command).toHaveBeenCalledWith('image-runtime', expect.objectContaining({ type: commandType, message: 'Explain this screenshot', images }))
    expect(state.messages().some((message) => message.role === 'user')).toBe(false)
  })

  it.each([
    { streaming: false, owned: false, intent: 'queue' as const, disposition: 'started', commandType: 'prompt' },
    { streaming: true, owned: true, intent: 'steer' as const, disposition: 'queued', commandType: 'steer' },
    { streaming: true, owned: false, intent: 'queue' as const, disposition: 'queued', commandType: 'follow_up' },
    { streaming: true, owned: true, intent: 'queue' as const, disposition: 'queued', commandType: 'follow_up' },
  ])('delivers text and images together through $commandType (owned: $owned)', async ({ streaming, owned, intent, disposition, commandType }) => {
    const state = fixture({ runtime: runtime('image-runtime', streaming), ownsStreaming: owned })
    state.command.mockResolvedValue({ data: { disposition } })
    await expect(state.actions.sendPrompt('Explain this screenshot', images, intent)).resolves.toBeUndefined()
    expect(state.command).toHaveBeenCalledWith('image-runtime', expect.objectContaining({ type: commandType, message: 'Explain this screenshot', images }))
    if (commandType === 'follow_up') {
      expect(state.queuePrompt).not.toHaveBeenCalled()
      expect(state.messages()).toMatchObject([{ role: 'user', parts: [{ type: 'text', text: 'Explain this screenshot' }, ...images] }])
    }
  })

  it('completes a text-only queued input handled by an extension without scheduling retries', async () => {
    const state = fixture({ runtime: runtime() })
    state.command.mockResolvedValue({ data: { disposition: 'handled' } })
    await expect(state.actions.sendPrompt('ping', [], 'queue', 'queued-text')).resolves.toBeUndefined()
    expect(state.command).toHaveBeenCalledOnce()
    expect(state.workspace.removeQueuedPrompt).toHaveBeenCalledExactlyOnceWith('queued-text')
    expect(state.workspace.markQueuedPromptFlushFailed).not.toHaveBeenCalled()
    expect(state.messages().some((message) => message.streaming)).toBe(false)
  })

  it('rejects unsupported images rather than resolving a send that never happened', async () => {
    const state = fixture({ runtime: runtime(), imageInputSupported: false })
    await expect(state.actions.sendPrompt('Keep this screenshot', images)).rejects.toThrow('does not accept images')
    expect(state.command).not.toHaveBeenCalled()
  })
})

describe('optimistic session creation', () => {
  it('publishes a selectable session without starting Pi and sends the first prompt to its file', async () => {
    const state = fixture({ withSession: false })
    state.actions.newSession()
    await vi.waitFor(() => expect(state.sessions()).toHaveLength(1))
    expect(state.start).not.toHaveBeenCalled()
    expect(state.workspace.workspaceRef.current.sessionFile).toBe(session().filePath)
    await state.actions.sendPrompt('First prompt')
    expect(state.start).toHaveBeenCalledWith(expect.objectContaining({ sessionPath: session().filePath }))
    expect(state.command).toHaveBeenCalledWith('started-runtime', expect.objectContaining({ type: 'prompt', message: 'First prompt' }))
  })

  it('waits for file creation before sending and retains the session after startup failure', async () => {
    const state = fixture({ withSession: false, startError: new Error('Pi unavailable') })
    state.followUp.mockResolvedValue(false)
    let finish!: (created: SessionRecord) => void
    vi.mocked(state.bridge.sessions.create).mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    state.actions.newSession()
    const sending = state.actions.sendPrompt('Keep this prompt')
    await vi.waitFor(() => expect(state.bridge.sessions.create).toHaveBeenCalled())
    expect(state.start).not.toHaveBeenCalled()
    finish(session())
    await expect(sending).rejects.toThrow('Pi unavailable')
    expect(state.sessions()).toHaveLength(1)
    expect(state.workspace.workspaceRef.current.sessionFile).toBe(session().filePath)
  })

  it('delivers an already-submitted first prompt after navigation during file creation', async () => {
    const state = fixture({ withSession: false })
    let finish!: (created: SessionRecord) => void
    vi.mocked(state.bridge.sessions.create).mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    state.actions.newSession()
    const sending = state.actions.sendPrompt('Deliver to the original project')
    await vi.waitFor(() => expect(state.bridge.sessions.create).toHaveBeenCalled())
    state.workspace.activateWorkspace({ ...baseProject, id: 'other', path: '/other', primaryFolder: '/other', folders: ['/other'] })
    finish(session())
    await sending
    expect(state.start).toHaveBeenCalledWith(expect.objectContaining({ cwd: baseProject.path, sessionPath: session().filePath }))
    expect(state.command).toHaveBeenCalledOnce()
    expect(state.command).toHaveBeenCalledWith('started-runtime', expect.objectContaining({ type: 'prompt', message: 'Deliver to the original project' }))
    expect(state.workspace.workspaceRef.current.project.id).toBe('other')
    expect(state.workspace.workspaceRef.current.sessionFile).toBeUndefined()
    expect(state.currentRuntime()).toBeNull()
    expect(state.messages()).toEqual([])
  })

  it('does not steal navigation when creation finishes in the background', async () => {
    const state = fixture({ withSession: false })
    let finish!: (created: SessionRecord) => void
    vi.mocked(state.bridge.sessions.create).mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    state.actions.newSession()
    await vi.waitFor(() => expect(state.bridge.sessions.create).toHaveBeenCalled())
    state.workspace.activateWorkspace(baseProject)
    finish(session())
    await vi.waitFor(() => expect(state.sessions()).toHaveLength(1))
    expect(state.workspace.workspaceRef.current.sessionFile).toBeUndefined()
    expect(state.start).not.toHaveBeenCalled()
  })
})

describe('first prompt navigation', () => {
  it('delivers from an unsaved existing runtime after navigation during its model flush', async () => {
    let resolveFlush!: () => void
    const flushPendingMutations = vi.fn(async (active?: RuntimeInfo) => {
      if (active) await new Promise<void>((resolve) => { resolveFlush = resolve })
    })
    const state = fixture({ withSession: false, runtime: runtime(), ownsStreaming: true, flushPendingMutations })
    const sending = state.actions.sendPrompt('First ordinary prompt after a mode command')
    await vi.waitFor(() => expect(flushPendingMutations).toHaveBeenCalledTimes(2))
    state.workspace.workspaceRef.current.generation += 1
    state.workspace.setMessages([])
    resolveFlush()
    await sending
    expect(state.command).toHaveBeenCalledWith('idle-runtime', expect.objectContaining({
      type: 'prompt', message: 'First ordinary prompt after a mode command',
    }))
    expect(state.start).not.toHaveBeenCalled()
    expect(state.messages()).toEqual([])
  })

  it('delivers a submitted prompt once even when navigation wins the startup race', async () => {
    const flushPendingMutations = vi.fn(async () => undefined)
    const state = fixture({ withSession: false, flushPendingMutations })
    let resolveStart!: (value: RuntimeInfo) => void
    state.start.mockImplementationOnce(() => new Promise((resolve) => { resolveStart = resolve }))
    const sending = state.actions.sendPrompt('Keep this long first prompt before any assistant response')
    await vi.waitFor(() => expect(state.start).toHaveBeenCalledOnce())
    state.workspace.workspaceRef.current.generation += 1
    state.workspace.setMessages([])
    resolveStart(runtime('started-runtime'))
    await sending
    expect(flushPendingMutations).toHaveBeenCalledWith(expect.objectContaining({ runtimeId: 'started-runtime' }), false)
    expect(state.command).toHaveBeenCalledWith('started-runtime', expect.objectContaining({
      type: 'prompt', message: 'Keep this long first prompt before any assistant response',
    }))
    expect(state.bridge.agent.stop).not.toHaveBeenCalled()
    expect(state.currentRuntime()).toBeNull()
    expect(state.messages()).toEqual([])
  })
})

describe('/compact dispatch', () => {
  it('sends compact to an idle runtime without a prompt command or user message', async () => {
    const fixtureState = fixture({ runtime: runtime() })

    await fixtureState.actions.sendPrompt('/compact')

    expect(fixtureState.command).toHaveBeenCalledOnce()
    expect(fixtureState.command).toHaveBeenCalledWith('idle-runtime', { type: 'compact' })
    expect(fixtureState.command).not.toHaveBeenCalledWith('idle-runtime', expect.objectContaining({ type: 'prompt' }))
    expect(fixtureState.messages().filter((message) => message.role === 'user')).toHaveLength(0)
  })

  it('passes custom instructions to compact', async () => {
    const fixtureState = fixture({ runtime: runtime() })

    await fixtureState.actions.sendPrompt('/compact focus on auth')

    expect(fixtureState.command).toHaveBeenCalledWith('idle-runtime', { type: 'compact', customInstructions: 'focus on auth' })
  })

  it('queues compact for an owned streaming runtime', async () => {
    const fixtureState = fixture({ runtime: runtime('streaming-runtime', true), ownsStreaming: true })

    await fixtureState.actions.sendPrompt('/compact', [], 'steer')

    expect(fixtureState.command).not.toHaveBeenCalled()
    expect(fixtureState.queuePrompt).toHaveBeenCalledWith('/compact', 'queue')
    expect(fixtureState.setToast).toHaveBeenCalledWith('Compaction will run when the current turn finishes.')
  })

  it('does not start a runtime when there is nothing to compact', async () => {
    const fixtureState = fixture({ withSession: false })

    await fixtureState.actions.sendPrompt('/compact')

    expect(fixtureState.start).not.toHaveBeenCalled()
    expect(fixtureState.command).not.toHaveBeenCalled()
    expect(fixtureState.setToast).toHaveBeenCalledWith('Nothing to compact yet.')
  })

  it('does not follow up an externally running session', async () => {
    const fixtureState = fixture({ sessionStatus: 'running' })

    await fixtureState.actions.sendPrompt('/compact')

    expect(fixtureState.followUp).not.toHaveBeenCalled()
    expect(fixtureState.start).not.toHaveBeenCalled()
    expect(fixtureState.setToast).toHaveBeenCalledWith('Compaction is unavailable while this session is running outside Apex.')
  })

  it('rejects image attachments', async () => {
    const fixtureState = fixture({ runtime: runtime() })

    await fixtureState.actions.sendPrompt('/compact', [{ type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' }])

    expect(fixtureState.reportError).toHaveBeenCalledWith('/compact does not accept attachments. Remove the attachment and try again.')
    expect(fixtureState.command).not.toHaveBeenCalled()
    expect(fixtureState.start).not.toHaveBeenCalled()
  })

  it('queues compact for a non-owned streaming runtime instead of steering it', async () => {
    const fixtureState = fixture({ runtime: runtime('external-streaming-runtime', true) })

    await fixtureState.actions.sendPrompt('/compact', [], 'steer')

    expect(fixtureState.command).not.toHaveBeenCalled()
    expect(fixtureState.followUp).not.toHaveBeenCalled()
    expect(fixtureState.queuePrompt).toHaveBeenCalledWith('/compact', 'queue')
    expect(fixtureState.setToast).toHaveBeenCalledWith('Compaction will run when the current turn finishes.')
  })
})

describe('Pi /mode dispatch', () => {
  const modes = [{ name: 'mode', source: 'extension' }, { name: 'orchestrate', source: 'extension' }]

  it('sends /mode configure as a prompt only after Pi lists the extension command', async () => {
    const fixtureState = fixture({ harness: 'pi', runtime: runtime(), commands: modes })

    await fixtureState.actions.sendPrompt('/mode configure')

    expect(fixtureState.command.mock.calls.map(([, request]) => request)).toEqual([
      { type: 'get_commands' },
      { type: 'prompt', message: '/mode configure' },
      { type: 'get_state' },
    ])
  })

  it('refreshes Fusion A/high to restored Apex B/low after the mode command completes', async () => {
    const fusionRuntime: RuntimeInfo = { ...runtime(), harness: 'pi', model: { provider: 'provider', id: 'A' }, thinkingLevel: 'high' }
    const apexRuntime: RuntimeInfo = { ...fusionRuntime, model: { provider: 'provider', id: 'B' }, thinkingLevel: 'low' }
    const state = fixture({ harness: 'pi', runtime: fusionRuntime, commands: modes })
    let runtimeState = fusionRuntime
    let listedState = fusionRuntime
    state.agentList.mockImplementation(async () => [listedState])
    state.command.mockImplementation(async (_runtimeId, request) => {
      if (request.type === 'get_commands') return { data: { commands: modes } }
      if (request.type === 'prompt') {
        expect(request.message).toBe('/mode apex')
        // The extension restores Apex's selection, but the desktop's cached
        // RuntimeInfo still contains the pre-command Fusion lead selection.
        runtimeState = apexRuntime
      }
      if (request.type === 'get_state') listedState = runtimeState
      return {}
    })

    await state.actions.sendPrompt('/mode apex', [], 'queue')

    expect(state.currentRuntime()).toMatchObject({ model: { provider: 'provider', id: 'B' }, thinkingLevel: 'low' })
    expect(state.command.mock.calls.map(([, request]) => request)).toEqual([
      { type: 'get_commands' },
      { type: 'prompt', message: '/mode apex' },
      { type: 'get_state' },
    ])
    expect(state.agentList).toHaveBeenCalledTimes(2)
    expect(state.messages()).toEqual([])
  })

  it.each([
    ['prompt', 'workspace'], ['get_state', 'workspace'], ['list', 'workspace'],
    ['prompt', 'runtime'], ['get_state', 'runtime'], ['list', 'runtime'],
  ])('ignores a stale mode refresh suspended at %s after a %s switch', async (stage, switchKind) => {
    const original: RuntimeInfo = { ...runtime(), harness: 'pi', model: { provider: 'provider', id: 'A' }, thinkingLevel: 'high' }
    const restored: RuntimeInfo = { ...original, model: { provider: 'provider', id: 'B' }, thinkingLevel: 'low' }
    const replacement: RuntimeInfo = { ...original, runtimeId: 'replacement', model: { provider: 'provider', id: 'C' }, thinkingLevel: 'medium' }
    const state = fixture({ harness: 'pi', runtime: original, commands: modes })
    let release!: () => void
    let reached!: () => void
    const pending = new Promise<void>((resolve) => { release = resolve })
    const suspended = new Promise<void>((resolve) => { reached = resolve })
    state.command.mockImplementation(async (_runtimeId, request) => {
      if (request.type === 'get_commands') return { data: { commands: modes } }
      if (request.type === stage) { reached(); await pending }
      return {}
    })
    state.agentList.mockResolvedValueOnce([original]).mockImplementation(async () => {
      if (stage === 'list') { reached(); await pending }
      return [restored]
    })
    const sending = state.actions.sendPrompt('/mode apex')
    await suspended
    if (switchKind === 'workspace') state.workspace.workspaceRef.current.generation += 1
    state.workspace.attachRuntime(replacement)
    release()
    await sending

    expect(state.currentRuntime()).toEqual(replacement)
    expect(state.workspace.runtimeIdRef.current).toBe('replacement')
    if (stage === 'prompt') expect(state.command).not.toHaveBeenCalledWith(original.runtimeId, { type: 'get_state' })
    if (stage !== 'list') expect(state.agentList).toHaveBeenCalledTimes(1)
  })

  it('sends no prompt and explains how to recover when the modes extension is absent', async () => {
    // A prompt template or skill with the same name is not the modes extension.
    const fixtureState = fixture({ harness: 'pi', runtime: runtime(), commands: [{ name: 'mode', source: 'prompt' }] })

    await expect(fixtureState.actions.sendPrompt('/mode configure')).rejects.toThrow('Pi has no /mode command in this session')

    expect(fixtureState.command).toHaveBeenCalledOnce()
    expect(fixtureState.command).toHaveBeenCalledWith('idle-runtime', { type: 'get_commands' })
    expect(fixtureState.messages().filter((message) => message.role === 'user')).toHaveLength(0)
    expect(fixtureState.messages().at(-1)?.parts).toEqual([{ type: 'text', text: expect.stringContaining('restart the session') }])
  })

  it('gates a freshly started runtime the same way', async () => {
    const fixtureState = fixture({ harness: 'pi', withSession: false })

    await expect(fixtureState.actions.sendPrompt('/orchestrate on')).rejects.toThrow('Pi has no /orchestrate command')

    expect(fixtureState.start).toHaveBeenCalledOnce()
    expect(fixtureState.command).toHaveBeenCalledWith('started-runtime', { type: 'get_commands' })
    expect(fixtureState.command).not.toHaveBeenCalledWith('started-runtime', expect.objectContaining({ type: 'prompt' }))
  })

  it('never follows up a mode command as session text when the runtime fails to start', async () => {
    const fixtureState = fixture({ harness: 'pi', startError: new Error('Pi failed to start') })

    await expect(fixtureState.actions.sendPrompt('/mode configure')).rejects.toThrow('Pi failed to start')

    expect(fixtureState.followUp).not.toHaveBeenCalled()
    expect(fixtureState.command).not.toHaveBeenCalled()
  })

  it('still follows up an ordinary prompt when the runtime fails to start', async () => {
    const fixtureState = fixture({ harness: 'pi', startError: new Error('Pi failed to start') })

    await fixtureState.actions.sendPrompt('hello')

    expect(fixtureState.followUp).toHaveBeenCalledWith('/compact-project/session.jsonl', 'hello', 'queue')
  })

  it('prompts ordinary text without a command lookup', async () => {
    const fixtureState = fixture({ harness: 'pi', runtime: runtime() })

    await fixtureState.actions.sendPrompt('hello')

    expect(fixtureState.command).toHaveBeenCalledOnce()
    expect(fixtureState.command).toHaveBeenCalledWith('idle-runtime', expect.objectContaining({ type: 'prompt', message: 'hello' }))
  })

  it('rejects a streaming slash command instead of queuing it in another session when navigation occurs during get_commands', async () => {
    const state = fixture({ harness: 'pi', runtime: runtime('streaming-a', true), ownsStreaming: true })
    let finishCommands!: (response: Record<string, unknown>) => void
    const commands = new Promise<Record<string, unknown>>((resolve) => { finishCommands = resolve })
    state.command.mockImplementation(async (_runtimeId, request) => request.type === 'get_commands' ? commands : {})

    const sending = state.actions.sendPrompt('/ship release notes', [], 'queue')
    expect(state.command).toHaveBeenCalledWith('streaming-a', { type: 'get_commands' })

    state.workspace.workspaceRef.current.generation += 1
    state.workspace.attachRuntime(runtime('idle-b', false))
    finishCommands({ data: { commands: [{ name: 'ship', source: 'prompt' }] } })

    await expect(sending).rejects.toThrow('Workspace changed before the command could be sent.')
    expect(state.queuePrompt).not.toHaveBeenCalled()
  })
})

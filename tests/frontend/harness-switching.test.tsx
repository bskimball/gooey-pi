// @vitest-environment jsdom

import { act, useState, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PiModeControl } from '../../apps/desktop/src/components/PiModeControl'
import { AppRail } from '../../apps/desktop/src/components/AppRail'
import { areSidebarPropsEqual, Sidebar } from '../../apps/desktop/src/components/Sidebar'
import { useAgentEvents } from '../../apps/desktop/src/hooks/useAgentEvents'
import { useBootstrap } from '../../apps/desktop/src/hooks/useBootstrap'
import { useExtensionUi } from '../../apps/desktop/src/hooks/useExtensionUi'
import { groupModelsByProvider, useProviderCatalog } from '../../apps/desktop/src/hooks/useProviderCatalog'
import { createWorkspaceActions, type WorkspaceActionsDeps } from '../../apps/desktop/src/hooks/useWorkspaceActions'
import { DEFAULT_SETTINGS } from '../../apps/desktop/src/lib/data'
import { createAgentTurnHandle } from '../../apps/desktop/src/app/agentTurnMachine'
import { AgentSettings } from '../../apps/desktop/src/pages/settings/AgentSettings'
import { ProviderSettings } from '../../apps/desktop/src/pages/settings/ProviderSettings'
import { SettingsPage } from '../../apps/desktop/src/pages/SettingsPage'
import type { AppMeta, AppSettings, HarnessId, ApexModelCatalog, ApexApi, ProjectRecord, RuntimeInfo, SessionRecord } from '../../apps/desktop/src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

interface Deferred<T> {
  promise: Promise<T>
  resolve(value: T): void
  reject(error: unknown): void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

const apexProject: ProjectRecord = {
  id: 'project', harness: 'pi', name: 'Pi project', path: '/project', folders: ['/project'], primaryFolder: '/project', pinned: false,
  createdAt: '2026-01-01T00:00:00.000Z', lastOpenedAt: '2026-01-01T00:00:00.000Z', sessionCount: 1,
}
const apexSession: SessionRecord = {
  id: 'session', harness: 'pi', projectPath: '/project', filePath: '/sessions/current.jsonl', title: 'Pi session',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', status: 'idle', depth: 0,
}
const piProject: ProjectRecord = { ...apexProject, id: 'pi-project', harness: 'pi', name: 'Pi project', path: '/pi', folders: ['/pi'], primaryFolder: '/pi' }
const piSession: SessionRecord = { ...apexSession, id: 'pi-session', harness: 'pi', projectPath: '/pi', filePath: '/pi-sessions/current.jsonl', title: 'Pi session' }
const apexRuntime: RuntimeInfo = { runtimeId: 'background-runtime', harness: 'pi', cwd: '/project', sessionFile: apexSession.filePath, isStreaming: false }
const piRuntime: RuntimeInfo = { runtimeId: 'pi-runtime', harness: 'pi', cwd: '/pi', sessionFile: piSession.filePath, isStreaming: false }

const meta: AppMeta = {
  version: '1', platform: 'darwin', homeDir: '/Users/you',
  harnesses: { pi: { path: null, version: null }, native: { path: null, version: null } },
}
const allDetectedMeta: AppMeta = {
  ...meta,
  harnesses: {
    pi: { path: '/usr/local/bin/pi', version: '0.84.1' },
    native: { path: '/usr/local/bin/codex', version: '1.0.0' },
  },
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

function Probe({ children }: { children?: ReactNode }) { return <>{children}</> }

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

describe('Pi bootstrap ownership', () => {
  function makeBridge() {
    const projectsList = vi.fn(async (_harness?: HarnessId) => [piProject])
    const sessionsList = vi.fn(async (_projectPath?: string, _includeArchived?: boolean, _harness?: HarnessId) => [piSession])
    const agentList = vi.fn(async () => [piRuntime])
    const bridge = {
      projects: { list: projectsList },
      sessions: { list: sessionsList, onChanged: () => () => undefined },
      agent: { list: agentList },
      app: { getMeta: async () => meta },
      schedules: { list: async () => [] },
    } as unknown as ApexApi
    return { bridge, projectsList, sessionsList, agentList }
  }

  it('waits for persisted settings before querying the selected harness', async () => {
    const { bridge, projectsList, sessionsList, agentList } = makeBridge()
    const workspace = makeWorkspace()
    const props = {
      setProjects: vi.fn(),
      setSessions: vi.fn(),
      setSchedules: vi.fn(),
      setScheduleError: vi.fn(),
      runtimeSessionsRef: { current: new Map<string, string>() },
      workspaceRef: workspace.workspaceRef,
      activateWorkspace: workspace.activateWorkspace,
      attachRuntime: workspace.attachRuntime,
      reportError: vi.fn(),
    }
    function BootstrapProbe({ ready }: { ready: boolean }) {
      useBootstrap({ bridge, ready, harness: 'pi', ...props })
      return <Probe />
    }

    await act(async () => { root.render(<BootstrapProbe ready={false} />); await Promise.resolve() })
    expect(projectsList).not.toHaveBeenCalled()
    expect(sessionsList).not.toHaveBeenCalled()
    expect(agentList).not.toHaveBeenCalled()

    await act(async () => { root.render(<BootstrapProbe ready />); await Promise.resolve(); await Promise.resolve() })
    expect(projectsList).toHaveBeenCalledWith('pi')
    expect(sessionsList).toHaveBeenCalledWith(undefined, true, 'pi')
    expect(agentList).toHaveBeenCalledTimes(1)
  })

  function makeWorkspace() {
    const workspaceRef = { current: { generation: 0 } as { generation: number; project?: ProjectRecord; session?: SessionRecord; cwd?: string; sessionFile?: string } }
    const activated: Array<{ project?: ProjectRecord; session?: SessionRecord }> = []
    const attached: RuntimeInfo[] = []
    const activateWorkspace = (project?: ProjectRecord, session?: SessionRecord) => {
      const generation = workspaceRef.current.generation + 1
      workspaceRef.current = { generation, project, session, cwd: project?.primaryFolder, sessionFile: session?.filePath }
      activated.push({ project, session })
      return generation
    }
    const attachRuntime = (runtime?: RuntimeInfo) => { if (runtime) attached.push(runtime) }
    return { workspaceRef, activated, attached, activateWorkspace, attachRuntime }
  }

  it('skips the startup activation when the user changes the workspace mid-fetch', async () => {
    const projects = deferred<ProjectRecord[]>()
    const bridge = {
      projects: { list: vi.fn(() => projects.promise) },
      sessions: { list: async () => [piSession], onChanged: () => () => undefined },
      agent: { list: async () => [] },
      app: { getMeta: async () => meta },
      schedules: { list: async () => [] },
    } as unknown as ApexApi
    const workspace = makeWorkspace()
    const setProjects = vi.fn()
    const setSessions = vi.fn()
    const setSchedules = vi.fn()
    const setScheduleError = vi.fn()
    const reportError = vi.fn()
    const runtimeSessionsRef = { current: new Map<string, string>() }
    function BootstrapProbe({ harness }: { harness: HarnessId }) {
      useBootstrap({
        bridge, harness,
        setProjects, setSessions, setSchedules, setScheduleError,
        runtimeSessionsRef, workspaceRef: workspace.workspaceRef,
        activateWorkspace: workspace.activateWorkspace, attachRuntime: workspace.attachRuntime,
        reportError,
      })
      return <Probe />
    }
    await act(async () => { root.render(<BootstrapProbe harness="pi" />); await Promise.resolve() })
    const activationsBeforeResolve = workspace.activated.length
    // User navigation takes precedence over a pending Pi startup catalog.
    act(() => { workspace.activateWorkspace(apexProject) })
    await act(async () => { projects.resolve([piProject]); await projects.promise; await Promise.resolve(); await Promise.resolve() })
    expect(workspace.activated.length).toBe(activationsBeforeResolve + 1)
  })

  it('only refreshes the session catalog for matching sessions:changed events', async () => {
    let onChangedCallback: ((event: { filePath?: string; harness?: HarnessId }) => void) | undefined
    const sessionsList = vi.fn(async (_p?: string, _a?: boolean, _harness?: HarnessId) => [piSession])
    const bridge = {
      projects: { list: async () => [piProject] },
      sessions: {
        list: sessionsList,
        onChanged: (callback: typeof onChangedCallback) => { onChangedCallback = callback; return () => undefined },
      },
      agent: { list: async () => [] },
      app: { getMeta: async () => meta },
      schedules: { list: async () => [] },
    } as unknown as ApexApi
    const workspace = makeWorkspace()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const setProjects = vi.fn()
      const setSessions = vi.fn()
      const setSchedules = vi.fn()
      const setScheduleError = vi.fn()
      const reportError = vi.fn()
      const runtimeSessionsRef = { current: new Map<string, string>() }
      function BootstrapProbe() {
        useBootstrap({
          bridge, harness: 'pi',
          setProjects, setSessions, setSchedules, setScheduleError,
          runtimeSessionsRef, workspaceRef: workspace.workspaceRef,
          activateWorkspace: workspace.activateWorkspace, attachRuntime: workspace.attachRuntime,
          reportError,
        })
        return <Probe />
      }
      await act(async () => { root.render(<BootstrapProbe />); await Promise.resolve(); await Promise.resolve() })
      const listCalls = sessionsList.mock.calls.length
      // Legacy events without explicit Pi ownership are ignored.
      act(() => { onChangedCallback?.({ filePath: piSession.filePath }) })
      await act(async () => { vi.advanceTimersByTime(200); await Promise.resolve() })
      expect(sessionsList.mock.calls.length).toBe(listCalls)

      act(() => { onChangedCallback?.({ filePath: piSession.filePath, harness: 'pi' }) })
      await act(async () => { vi.advanceTimersByTime(200); await Promise.resolve() })
      expect(sessionsList.mock.calls.length).toBe(listCalls + 1)
      expect(sessionsList).toHaveBeenLastCalledWith(undefined, true, 'pi')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('background Pi runtime event isolation', () => {
  it('keeps events from another Pi session away from visible state', async () => {
    let handler!: (payload: { runtimeId: string; event: Record<string, unknown> }) => void
    const bridge = {
      agent: { onEvent: (callback: typeof handler) => { handler = callback; return () => undefined } },
    } as unknown as ApexApi
    const setSessions = vi.fn()
    const setRuntime = vi.fn()
    const queueAgentEvent = vi.fn()
    const reconcileTranscriptForEvent = vi.fn()
    // Another Pi runtime streams with its background session still registered.
    const runtimeSessionsRef = { current: new Map([[apexRuntime.runtimeId, apexSession.filePath]]) }
    function AgentEventsProbe() {
      useAgentEvents({
        bridge,
        runtimeIdRef: { current: piRuntime.runtimeId },
        runtimeSessionsRef,
        runtimeOwnerRef: { current: { runtimeId: piRuntime.runtimeId, generation: 1 } },
        workspaceRef: { current: { generation: 1, sessionFile: piSession.filePath, cwd: '/pi' } },
        setSessions,
        setRuntime,
        queueAgentEvent,
        reconcileTranscriptForEvent,
        showExtensionUi: vi.fn(),
        clearExtensionUi: vi.fn(),
        refreshGit: vi.fn(async () => undefined),
        refreshGitOnTerminalEvent: true,
        activeSessionVisible: true,
      })
      return <Probe />
    }
    await act(async () => { root.render(<AgentEventsProbe />) })
    act(() => {
      handler({ runtimeId: apexRuntime.runtimeId, event: { type: 'agent_start' } })
      handler({ runtimeId: apexRuntime.runtimeId, event: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'x' } } })
      handler({ runtimeId: apexRuntime.runtimeId, event: { type: 'agent_end' } })
    })
    // Lifecycle updates only touch records whose filePath matches; the visible
    // The visible Pi session does not match, so its list remains unchanged.
    for (const [updater] of setSessions.mock.calls) {
      expect((updater as (sessions: SessionRecord[]) => SessionRecord[])([piSession])).toEqual([piSession])
    }
    expect(setRuntime).not.toHaveBeenCalled()
    expect(queueAgentEvent).not.toHaveBeenCalled()
    expect(reconcileTranscriptForEvent).not.toHaveBeenCalled()

    // The visible harness's own runtime still updates state.
    act(() => { handler({ runtimeId: piRuntime.runtimeId, event: { type: 'agent_start' } }) })
    expect(setRuntime).toHaveBeenCalled()
    expect(queueAgentEvent).toHaveBeenCalledTimes(1)
  })
})

describe('Pi Fusion pair reporting', () => {
  beforeEach(() => window.localStorage.clear())
  const pairA = { lead: { provider: 'openai', modelId: 'gpt-6-astra', thinking: 'xhigh' }, sidekick: { provider: 'claude-bridge', modelId: 'claude-opus-5-5', thinking: 'medium' } }
  const pairB = { lead: { provider: 'anthropic', modelId: 'claude-fable-5-1', thinking: 'high' }, sidekick: { provider: 'openai', modelId: 'gpt-6-mini', thinking: 'low' } }
  const pairCatalog: ApexModelCatalog = {
    apexVersion: '0.84.1', refreshedAt: '2026-08-06T00:00:00.000Z',
    providers: ['openai', 'claude-bridge', 'anthropic'].map((id) => ({ id, name: id, authMethod: 'api_key', configured: true, modelCount: 2, availableModelCount: 2, enabled: true })),
    models: [pairA.lead, pairA.sidekick, pairB.lead, pairB.sidekick].map((choice) => ({ key: `${choice.provider}/${choice.modelId}`, provider: choice.provider, id: choice.modelId, name: choice.modelId, reasoning: true, input: ['text'], contextWindow: 100_000, maxTokens: 8_000, availableThinkingLevels: ['off', 'low', 'medium', 'high', 'xhigh'], fastModeSupported: false, available: true })),
  }
  const pairModels = groupModelsByProvider(pairCatalog.models)
  const status = (statusKey: string, statusText?: string) => ({ type: 'extension_ui_request', id: `status-${statusKey}`, method: 'setStatus', statusKey, statusText })

  function setup() {
    const command = vi.fn(async (_runtimeId: string, payload?: Record<string, unknown>) => {
      if (payload?.type === 'get_state') {
        return {
          type: 'response',
          success: true,
          data: {
            model: { provider: 'claude-bridge', id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
            thinkingLevel: 'xhigh',
          },
        }
      }
      return undefined
    })
    const onCommand = vi.fn<(_: string) => Promise<void>>(async () => undefined)
    const setRuntime = vi.fn()
    const bridge = { agent: { command, stop: vi.fn(async () => undefined) } } as unknown as ApexApi
    let show!: (runtimeId: string, event: Record<string, unknown>) => void
    function PairProbe({ activeRuntimeId, activeSessionMode }: { activeRuntimeId?: string; activeSessionMode?: string }) {
      const extension = useExtensionUi({ bridge, activeRuntimeId, activeSessionMode, runtimeSessionsRef: { current: new Map() }, setSessions: vi.fn(), setRuntime, reportError: vi.fn(), agentTurn: createAgentTurnHandle() })
      show = extension.showExtensionUi
      return <PiModeControl disabled={false} modelsByProvider={pairModels} providers={pairCatalog.providers} onCommand={onCommand} />
    }
    const render = (activeRuntimeId?: string, activeSessionMode?: string) => act(async () => { root.render(<PairProbe activeRuntimeId={activeRuntimeId} activeSessionMode={activeSessionMode} />) })
    const emit = (runtimeId: string, event: Record<string, unknown>) => act(() => { show(runtimeId, event) })
    const pairText = () => document.querySelector<HTMLButtonElement>('[aria-label^="Lead model:"]:not(:disabled)') ? document.querySelector('.pi-fusion-pair')?.textContent ?? null : null
    return { command, onCommand, setRuntime, render, emit, pairText }
  }

  it('shows only the active runtime pair, in Fusion mode, and clears it on leave or exit', async () => {
    const { render, emit, pairText } = setup()
    await render('runtime-a')
    emit('runtime-a', status('mode', 'Fusion'))
    expect(pairText()).toBeNull()

    emit('runtime-a', status('fusion-pair', JSON.stringify(pairA)))
    emit('runtime-b', status('mode', 'Fusion'))
    emit('runtime-b', status('fusion-pair', JSON.stringify(pairB)))
    expect(document.querySelector('[aria-label="Lead model: gpt-6-astra"]')).not.toBeNull()
    expect(document.querySelector('[aria-label="Sidekick model: claude-opus-5-5"]')).not.toBeNull()
    expect(document.querySelector('[aria-label="Lead thinking"][role="combobox"]')?.textContent).toBe('Lead: xhigh')
    expect(document.querySelector('[aria-label="Sidekick thinking"][role="combobox"]')?.textContent).toBe('Sidekick: Medium')

    await render('runtime-b')
    expect(pairText()).toContain('claude-fable-5-1')
    await render('runtime-a')
    expect(pairText()).toContain('gpt-6-astra')

    emit('runtime-a', status('fusion-pair', 'Lead openai/gpt-6-astra (xhigh)'))
    expect(pairText()).toBeNull()
    emit('runtime-a', status('fusion-pair', JSON.stringify(pairA)))
    emit('runtime-a', status('mode', 'Apex'))
    expect(pairText()).toBeNull()
    emit('runtime-a', status('mode', 'Fusion'))
    expect(pairText()).toBeNull()

    await render('runtime-b')
    expect(pairText()).toContain('claude-fable-5-1')
    emit('runtime-b', status('fusion-pair'))
    expect(pairText()).toBeNull()
    emit('runtime-b', status('fusion-pair', JSON.stringify(pairB)))
    emit('runtime-b', { type: 'runtime_exit' })
    expect(pairText()).toBeNull()
    await render(undefined)
    expect(pairText()).toBeNull()

    await render(undefined, 'work')
    expect(document.querySelector('[role="combobox"][aria-label="Behavior mode"]')?.textContent).toBe('Work')
    await render(undefined, 'apex-orchestrate')
    expect(document.querySelector('[role="combobox"][aria-label="Behavior mode"]')?.textContent).toBe('Apex Orchestrate')
    await render(undefined, 'hydra:max')
    expect(document.querySelector('[role="combobox"][aria-label="Behavior mode"]')?.textContent).toBe('Hydra')
    expect(document.querySelector('[role="combobox"][aria-label="Hydra tier"]')?.textContent).toBe('Hydra: Max')
  })

  it('keeps background mode and tier reports out of new session defaults', async () => {
    const { render, emit, onCommand } = setup()
    await render('foreground')
    emit('foreground', status('hydra', 'hydra:standard'))
    emit('foreground', status('hydra'))
    emit('foreground', status('mode', 'Work'))
    emit('background', status('mode', 'Utopia'))
    emit('background', status('hydra', 'hydra:max'))

    await render(undefined)
    expect(container.querySelector('[aria-label="Behavior mode"]')?.textContent).toBe('Work')
    await click(container.querySelector('[aria-label="Behavior mode"]')!)
    await click([...document.querySelectorAll('[role="option"]')].find((item) => item.textContent?.startsWith('Hydra'))!)
    expect(onCommand).toHaveBeenLastCalledWith('/mode hydra standard')
    await render('background')
    expect(container.querySelector('[aria-label="Behavior mode"]')?.textContent).toBe('Utopia')
    expect(container.querySelector('[aria-label="Hydra tier"]')?.textContent).toBe('Hydra: Max')
  })

  it('switches into Hydra mode, syncs routed runtime state, and switches cleanly to Apex or Work', async () => {
    const { render, emit, command, onCommand, setRuntime } = setup()
    await render('runtime-a')
    emit('runtime-a', status('mode', 'Work'))
    const modeTrigger = () => document.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Behavior mode"]')!
    expect(modeTrigger().textContent).toBe('Work')

    await click(modeTrigger())
    const hydraOption = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((item) => item.textContent?.startsWith('Hydra'))!
    await click(hydraOption)
    expect(onCommand).toHaveBeenLastCalledWith('/mode hydra high')

    await act(async () => {
      showHydra('runtime-a', 'hydra:high')
      await Promise.resolve()
    })
    function showHydra(runtimeId: string, text: string) {
      emit(runtimeId, status('hydra', text))
    }
    expect(modeTrigger().textContent).toBe('Hydra')
    expect(command).toHaveBeenCalledWith('runtime-a', { type: 'get_state' })
    const runtimeUpdater = setRuntime.mock.calls.at(-1)?.[0] as (current: RuntimeInfo) => RuntimeInfo
    expect(runtimeUpdater({ ...piRuntime, runtimeId: 'runtime-a' })).toMatchObject({
      runtimeId: 'runtime-a',
      model: { provider: 'claude-bridge', id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
      thinkingLevel: 'xhigh',
    })

    const tierTrigger = () => document.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Hydra tier"]')!
    expect(tierTrigger().textContent).toBe('Hydra: High')

    await click(tierTrigger())
    const maxOption = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((item) => item.textContent?.startsWith('Hydra: Max'))!
    await click(maxOption)
    expect(onCommand).toHaveBeenLastCalledWith('/mode hydra max')

    emit('runtime-a', status('hydra', 'hydra:max'))
    expect(tierTrigger().textContent).toBe('Hydra: Max')

    // Work -> Hydra -> Apex sends explicit `/mode apex` as a single atomic command.
    await click(modeTrigger())
    const apexOption = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((item) => item.textContent?.startsWith('Apex'))!
    await click(apexOption)
    expect(onCommand).toHaveBeenLastCalledWith('/mode apex')
  })

  it('keeps Utopia distinct from its Hydra overlay across status order, tier changes, and runtime switches', async () => {
    const { render, emit, onCommand } = setup()
    await render('runtime-a')
    emit('runtime-a', status('hydra', 'hydra:high'))
    emit('runtime-a', status('mode', 'Utopia · +Sidekick'))
    const modeTrigger = () => document.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Behavior mode"]')!
    const tierTrigger = () => document.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Hydra tier"]')!
    expect(modeTrigger().textContent).toBe('Utopia')
    expect(tierTrigger().textContent).toBe('Hydra: High')
    expect(document.querySelector('.pi-fusion-pair')).toBeNull()

    await click(tierTrigger())
    await click([...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((item) => item.textContent?.startsWith('Hydra: Max'))!)
    expect(onCommand).toHaveBeenLastCalledWith('/mode hydra max')
    emit('runtime-a', status('hydra', 'hydra:max·jippity'))
    expect(modeTrigger().textContent).toBe('Utopia')
    expect(tierTrigger().textContent).toBe('Hydra: Max')

    emit('runtime-b', status('mode', 'Work · Crew'))
    await render('runtime-b')
    expect(modeTrigger().textContent).toBe('Work')
    await render('runtime-a')
    expect(modeTrigger().textContent).toBe('Utopia')
    expect(tierTrigger().textContent).toBe('Hydra: Max')
    emit('runtime-a', status('hydra'))
    expect(modeTrigger().textContent).toBe('Utopia')
    expect(tierTrigger().textContent).toBe('Hydra: Off')

    await render(undefined, 'utopia:standard')
    expect(modeTrigger().textContent).toBe('Utopia')
    expect(tierTrigger().textContent).toBe('Hydra: Standard')
    await click(modeTrigger())
    await click([...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((item) => item.textContent?.startsWith('Utopia'))!)
    expect(onCommand).toHaveBeenLastCalledWith('/mode utopia')
  })

  it('resets pending role edits on runtime switches without letting old completions unlock new edits', async () => {
    const { render, emit, onCommand } = setup()
    await render('runtime-a')
    emit('runtime-a', status('mode', 'Fusion'))
    emit('runtime-a', status('fusion-pair', JSON.stringify(pairA)))
    emit('runtime-b', status('mode', 'Fusion'))
    emit('runtime-b', status('fusion-pair', JSON.stringify(pairB)))
    const first = deferred<void>()
    const second = deferred<void>()
    onCommand.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise)
    const trigger = () => document.querySelector<HTMLButtonElement>('[aria-label="Sidekick thinking"][role="combobox"]')!
    const chooseLow = async () => {
      await click(trigger())
      const option = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((item) => item.textContent === 'Sidekick: Low')!
      await click(option)
    }
    await chooseLow()
    expect(onCommand).toHaveBeenLastCalledWith('/mode fusion-set sidekick thinking low')
    expect(trigger().disabled).toBe(true)
    await render('runtime-b')
    expect(trigger().disabled).toBe(false)
    expect(trigger().textContent).toBe('Sidekick: Low')
    await chooseLow()
    expect(trigger().disabled).toBe(true)
    await act(async () => { first.resolve() })
    expect(trigger().disabled).toBe(true)
    await act(async () => { second.reject(new Error('runtime rejected change')) })
    expect(trigger().disabled).toBe(false)
    expect(trigger().textContent).toBe('Sidekick: Low')
  })

  it('announces a pending Fusion setup launch and blocks a duplicate until the command settles', async () => {
    const pending = deferred<void>()
    const onCommand = vi.fn(() => pending.promise)
    await act(async () => { root.render(<PiModeControl disabled={false} modelsByProvider={pairModels} providers={pairCatalog.providers} onCommand={onCommand} />) })
    const trigger = () => document.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Behavior mode"]')!
    const chooseConfigure = async () => {
      await act(async () => { trigger().click() })
      const option = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((item) => item.textContent?.includes('Configure Fusion'))
      await act(async () => { option?.click() })
    }
    const statusText = () => document.querySelector('.pi-mode-status[role="status"]')?.textContent
    expect(statusText()).toBe('')

    await chooseConfigure()
    expect(onCommand).toHaveBeenCalledTimes(1)
    expect(onCommand).toHaveBeenLastCalledWith('/mode configure')
    expect(statusText()).toBe('Opening Fusion setup…')
    expect(trigger().disabled).toBe(true)
    await chooseConfigure()
    expect(onCommand).toHaveBeenCalledTimes(1)

    await act(async () => { pending.resolve() })
    expect(statusText()).toBe('')
    expect(trigger().disabled).toBe(false)

    onCommand.mockImplementationOnce(() => Promise.reject(new Error('runtime unavailable')))
    await chooseConfigure()
    expect(onCommand).toHaveBeenCalledTimes(2)
    expect(statusText()).toBe('')
    expect(trigger().disabled).toBe(false)
  })

  it('cancels unusable blocking dialogs and never answers fire-and-forget events', async () => {
    const { command, render, emit } = setup()
    await render('runtime-a')
    emit('runtime-a', { type: 'extension_ui_request', id: 'too-many', method: 'select', title: 'Fusion lead model', options: Array.from({ length: 2_001 }, (_, index) => `p/m${index}`) })
    emit('runtime-a', { type: 'extension_ui_request', id: 'bad-confirm', method: 'confirm', title: 'Continue?' })
    emit('runtime-a', { type: 'extension_ui_request', id: 'note', method: 'notify', message: 'Mode: Fusion.', notifyType: 'info' })
    emit('runtime-a', { type: 'extension_ui_request', id: 'widget', method: 'setWidget', widgetKey: 'x' })
    expect(command.mock.calls).toEqual([
      ['runtime-a', { type: 'extension_ui_response', id: 'too-many', cancelled: true }],
      ['runtime-a', { type: 'extension_ui_response', id: 'bad-confirm', cancelled: true }],
    ])
  })
})

describe('provider fallback runtime state', () => {
  it('tracks the fallback separately from the selected runtime model', async () => {
    let handler!: (payload: { runtimeId: string; event: Record<string, unknown> }) => void
    const bridge = {
      agent: { onEvent: (callback: typeof handler) => { handler = callback; return () => undefined } },
    } as unknown as ApexApi
    const setRuntime = vi.fn()
    function AgentEventsProbe() {
      useAgentEvents({
        bridge,
        runtimeIdRef: { current: apexRuntime.runtimeId },
        runtimeSessionsRef: { current: new Map() },
        runtimeOwnerRef: { current: null },
        workspaceRef: { current: { generation: 0, sessionFile: apexSession.filePath, cwd: '/project' } },
        setSessions: vi.fn(),
        setRuntime,
        queueAgentEvent: vi.fn(),
        reconcileTranscriptForEvent: vi.fn(),
        showExtensionUi: vi.fn(),
        clearExtensionUi: vi.fn(),
        refreshGit: vi.fn(async () => undefined),
        refreshGitOnTerminalEvent: false,
        activeSessionVisible: true,
      })
      return <Probe />
    }

    await act(async () => { root.render(<AgentEventsProbe />) })
    act(() => {
      handler({ runtimeId: apexRuntime.runtimeId, event: { type: 'retry_fallback_applied', from: 'anthropic/claude-opus', to: 'anthropic/claude-sonnet', role: 'fallback' } })
    })

    const update = setRuntime.mock.calls.at(-1)?.[0] as (current: RuntimeInfo) => RuntimeInfo
    const next = update({ ...apexRuntime, model: { provider: 'provider', id: 'vision' } })
    expect(next.model).toEqual({ provider: 'provider', id: 'vision' })
    expect(next.executingModel).toEqual({
      provider: 'anthropic',
      id: 'claude-sonnet',
      label: 'anthropic/claude-sonnet',
      isFallback: true,
    })

    act(() => { handler({ runtimeId: apexRuntime.runtimeId, event: { type: 'retry_fallback_succeeded', model: 'anthropic/claude-sonnet', role: 'fallback' } }) })
    const succeededUpdate = setRuntime.mock.calls.at(-1)?.[0] as (current: RuntimeInfo) => RuntimeInfo
    expect(succeededUpdate(next).executingModel).toEqual(next.executingModel)

    const callsBeforeModelChanged = setRuntime.mock.calls.length
    act(() => { handler({ runtimeId: apexRuntime.runtimeId, event: { type: 'model_changed' } }) })
    expect(setRuntime.mock.calls).toHaveLength(callsBeforeModelChanged)

    act(() => { handler({ runtimeId: apexRuntime.runtimeId, event: { type: 'agent_start' } }) })
    const reset = setRuntime.mock.calls.at(-1)?.[0] as (current: RuntimeInfo) => RuntimeInfo
    expect(reset({ ...next }).executingModel).toBeNull()
  })
})

describe('sidebar brand header', () => {
  const noop = () => undefined
  function renderSidebar() {
    return act(async () => {
      root.render(
        <Sidebar
          projects={[apexProject]}
          sessions={[apexSession]}
          activeView="session"
          activeHarness="pi"
          onSelectProject={noop}
          onSelectSession={noop}
          onNewSession={noop}
          onAddProject={noop}
          onRemoveProject={noop}
          onClose={noop}
          onRenameSession={async () => undefined}
          onArchiveSession={async () => undefined}
        />,
      )
    })
  }

  it('renders no brand header or harness switcher dropdown in the sidebar', async () => {
    await renderSidebar()

    expect(container.querySelector('.sidebar__brand')).toBeNull()
    expect(container.querySelector('.brand-switcher__trigger')).toBeNull()
    expect(container.querySelector('[role="menu"]')).toBeNull()
    expect(container.querySelector('.sidebar__destinations')).toBeNull()
  })
})

describe('Pi provider catalog authority', () => {
  const apexCatalog: ApexModelCatalog = {
    apexVersion: '0.7.0', refreshedAt: '2026-08-06T00:00:00.000Z',
    models: [{ key: 'openai-codex/gpt-5.6', provider: 'openai-codex', id: 'gpt-5.6', name: 'GPT-5.6', reasoning: true, input: ['text'], contextWindow: 400_000, maxTokens: 128_000, availableThinkingLevels: ['low', 'medium', 'high'], fastModeSupported: true, available: true }],
    providers: [{ id: 'openai-codex', name: 'ChatGPT Plus/Pro', authMethod: 'external', configured: true, modelCount: 1, availableModelCount: 1, enabled: true }],
  }
  it('waits for persisted settings before loading a provider catalog', async () => {
    const catalog = vi.fn(async () => apexCatalog)
    const bridge = {
      providers: { catalog },
    } as unknown as ApexApi
    const reportError = vi.fn()
    function CatalogProbe({ ready }: { ready: boolean }) {
      useProviderCatalog({ bridge, ready, harness: 'pi', runtime: null, syncRuntime: async () => undefined, reportError })
      return <Probe />
    }

    await act(async () => { root.render(<CatalogProbe ready={false} />); await Promise.resolve() })
    expect(catalog).not.toHaveBeenCalled()
    await act(async () => { root.render(<CatalogProbe ready />); await Promise.resolve() })
    expect(catalog).toHaveBeenCalledWith(false, 'pi')

    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await Promise.resolve()
    })
    expect(catalog).toHaveBeenCalledTimes(2)
  })

  it('restores a usable remembered model and replaces a stale preference with the first usable model', async () => {
    const alternate = { ...apexCatalog.models[0], key: 'openai-codex/gpt-5.5', id: 'gpt-5.5', name: 'GPT-5.5' }
    const catalog = { ...apexCatalog, models: [apexCatalog.models[0], alternate] }
    const bridge = {
      providers: { catalog: vi.fn(async () => catalog) },
    } as unknown as ApexApi
    const rememberModel = vi.fn()
    const reportError = vi.fn()
    let state!: ReturnType<typeof useProviderCatalog>
    function CatalogProbe({ lastSelectedModel }: { lastSelectedModel: string }) {
      state = useProviderCatalog({ bridge, harness: 'pi', runtime: null, lastSelectedModel, rememberModel, syncRuntime: async () => undefined, reportError })
      return <Probe />
    }

    await act(async () => { root.render(<CatalogProbe lastSelectedModel={alternate.key} />); await Promise.resolve() })
    expect(state.model).toBe(alternate.key)
    expect(rememberModel).not.toHaveBeenCalled()

    await act(async () => { root.render(<CatalogProbe key="stale-preference" lastSelectedModel="missing/model" />); await Promise.resolve() })
    expect(state.model).toBe(apexCatalog.models[0].key)
    expect(rememberModel).toHaveBeenLastCalledWith(apexCatalog.models[0].key)
  })

  it('syncs model and thinking level from active session metadata when runtime has no live model', async () => {
    const alternate = { ...apexCatalog.models[0], key: 'openai-codex/gpt-5.5', id: 'gpt-5.5', name: 'GPT-5.5' }
    const catalog = { ...apexCatalog, models: [apexCatalog.models[0], alternate] }
    const bridge = {
      providers: { catalog: vi.fn(async () => catalog) },
    } as unknown as ApexApi
    const reportError = vi.fn()
    let state!: ReturnType<typeof useProviderCatalog>
    function CatalogProbe({ activeSession }: { activeSession?: SessionRecord }) {
      state = useProviderCatalog({ bridge, harness: 'pi', runtime: null, activeSession, syncRuntime: async () => undefined, reportError })
      return <Probe />
    }

    const sessionA: SessionRecord = {
      ...apexSession,
      id: 'session-a',
      provider: 'openai-codex',
      model: 'gpt-5.5',
      thinkingLevel: 'low',
    }

    const sessionB: SessionRecord = {
      ...apexSession,
      id: 'session-b',
      provider: 'openai-codex',
      model: apexCatalog.models[0].id,
      thinkingLevel: 'high',
    }

    await act(async () => { root.render(<CatalogProbe activeSession={sessionA} />); await Promise.resolve() })
    expect(state.model).toBe('openai-codex/gpt-5.5')
    expect(state.effort).toBe('low')

    await act(async () => { root.render(<CatalogProbe activeSession={sessionB} />); await Promise.resolve() })
    expect(state.model).toBe(apexCatalog.models[0].key)
    expect(state.effort).toBe('high')

    await act(async () => { root.render(<CatalogProbe activeSession={sessionA} />); await Promise.resolve() })
    expect(state.model).toBe('openai-codex/gpt-5.5')
    expect(state.effort).toBe('low')

    await act(async () => { root.render(<CatalogProbe activeSession={sessionB} />); await Promise.resolve() })
    expect(state.model).toBe(apexCatalog.models[0].key)
    expect(state.effort).toBe('high')
  })

  it('does not carry model, thinking or fast mode from a live session into a detached one', async () => {
    const preferred = apexCatalog.models[0]
    const other = { ...preferred, key: 'openai-codex/other', id: 'other' }
    const bridge = { providers: { catalog: async () => ({ ...apexCatalog, models: [preferred, other] }) } } as unknown as ApexApi
    const reportError = vi.fn()
    const syncRuntime = async () => undefined
    function Selection({ session, runtime }: { session?: SessionRecord; runtime: RuntimeInfo | null }) {
      const { model, effort, fast } = useProviderCatalog({ bridge, activeSession: session, runtime, lastSelectedModel: preferred.key, syncRuntime, reportError })
      return <output>{`${model} ${effort} ${fast}`}</output>
    }
    const live = { ...apexRuntime, model: { provider: other.provider, id: other.id }, thinkingLevel: 'high', serviceTier: 'priority' } as const
    await act(async () => root.render(<Selection session={apexSession} runtime={live} />))
    expect(container.textContent).toBe(`${other.key} high true`)
    await act(async () => root.render(<Selection runtime={null} />))
    expect(container.textContent).toBe(`${preferred.key} medium false`)
    await act(async () => root.render(<Selection session={apexSession} runtime={live} />))
    await act(async () => root.render(<Selection session={{ ...piSession, provider: preferred.provider, model: preferred.id }} runtime={null} />))
    expect(container.textContent).toBe(`${preferred.key} medium false`)
  })

  it('keeps a submitted draft’s model bound to its own startup even after switching to another draft', async () => {
    const first = apexCatalog.models[0]
    const chosen = { ...first, key: 'openai-codex/chosen', id: 'chosen' }
    const command = vi.fn(async () => ({}))
    const bridge = { providers: { catalog: async () => ({ ...apexCatalog, models: [first, chosen] }) }, agent: { command } } as unknown as ApexApi
    const syncRuntime = vi.fn(async () => undefined)
    const reportError = vi.fn()
    let provider!: ReturnType<typeof useProviderCatalog>
    function Probe({ generation }: { generation: number }) {
      provider = useProviderCatalog({ bridge, workspaceGeneration: generation, runtime: null, syncRuntime, reportError })
      return null
    }
    await act(async () => root.render(<Probe generation={1} />))
    act(() => provider.changeModel(chosen.key))
    const flushSubmission = provider.flushPendingMutations
    const startup = deferred<RuntimeInfo>()
    const sending = startup.promise.then((runtime) => flushSubmission(runtime))
    await act(async () => root.render(<Probe generation={2} />))
    act(() => provider.changeEffort('low'))
    await act(async () => {
      startup.resolve({ ...apexRuntime, model: { provider: first.provider, id: first.id }, thinkingLevel: 'medium' })
      await sending
    })
    expect(command.mock.calls).toEqual([
      [apexRuntime.runtimeId, { type: 'set_model', provider: chosen.provider, modelId: chosen.id }],
      [apexRuntime.runtimeId, { type: 'set_thinking_level', level: 'medium' }],
    ])
    expect(provider).toMatchObject({ model: first.key, effort: 'low' })
    expect(syncRuntime).not.toHaveBeenCalled()
  })

  it('restores the pending Fast toggle when returning to a session before its runtime reattaches', async () => {
    const toggle = deferred<Record<string, unknown>>()
    const bridge = { providers: { catalog: async () => apexCatalog }, agent: { command: () => toggle.promise } } as unknown as ApexApi
    const syncRuntime = vi.fn(async () => undefined)
    const reportError = vi.fn()
    let provider!: ReturnType<typeof useProviderCatalog>
    function Probe({ session, runtime }: { session: SessionRecord; runtime: RuntimeInfo | null }) {
      provider = useProviderCatalog({ bridge, activeSession: session, runtime, syncRuntime, reportError })
      return null
    }
    const live = { ...apexRuntime, model: apexCatalog.models[0], serviceTier: 'default' } as const
    await act(async () => root.render(<Probe session={apexSession} runtime={live} />))
    act(() => provider.changeFast(true))
    await act(async () => root.render(<Probe session={piSession} runtime={null} />))
    expect(provider.fast).toBe(false)
    await act(async () => root.render(<Probe session={apexSession} runtime={null} />))
    await act(async () => root.render(<Probe session={apexSession} runtime={live} />))
    expect(provider.fast).toBe(true)
    await act(async () => toggle.resolve({}))
  })

  it('keeps an unsent selection per tab and prefers it over session metadata', async () => {
    const alternate = { ...apexCatalog.models[0], key: 'openai-codex/gpt-5.5', id: 'gpt-5.5', name: 'GPT-5.5' }
    const catalog = { ...apexCatalog, models: [apexCatalog.models[0], alternate] }
    const bridge = {
      providers: { catalog: vi.fn(async () => catalog) },
    } as unknown as ApexApi
    const reportError = vi.fn()
    let state!: ReturnType<typeof useProviderCatalog>
    function CatalogProbe({ activeSession }: { activeSession?: SessionRecord }) {
      state = useProviderCatalog({ bridge, harness: 'pi', runtime: null, activeSession, syncRuntime: async () => undefined, reportError })
      return <Probe />
    }

    const sessionA: SessionRecord = {
      ...apexSession,
      id: 'session-a',
      provider: 'openai-codex',
      model: 'gpt-5.5',
      thinkingLevel: 'low',
    }
    const sessionB: SessionRecord = {
      ...apexSession,
      id: 'session-b',
      provider: 'openai-codex',
      model: apexCatalog.models[0].id,
      thinkingLevel: 'high',
    }

    await act(async () => { root.render(<CatalogProbe activeSession={sessionA} />); await Promise.resolve() })
    expect(state.model).toBe('openai-codex/gpt-5.5')
    expect(state.effort).toBe('low')

    act(() => state.changeModel(apexCatalog.models[0].key))
    act(() => state.changeEffort('high'))
    await act(async () => { root.render(<CatalogProbe activeSession={sessionB} />); await Promise.resolve() })
    expect(state.model).toBe(apexCatalog.models[0].key)
    expect(state.effort).toBe('high')

    await act(async () => { root.render(<CatalogProbe activeSession={sessionA} />); await Promise.resolve() })
    expect(state.model).toBe(apexCatalog.models[0].key)
    expect(state.effort).toBe('high')

    await act(async () => { root.render(<CatalogProbe activeSession={undefined} />); await Promise.resolve() })
    act(() => state.changeModel('openai-codex/gpt-5.5'))
    await act(async () => { root.render(<CatalogProbe activeSession={sessionB} />); await Promise.resolve() })
    await act(async () => { root.render(<CatalogProbe activeSession={undefined} />); await Promise.resolve() })
    expect(state.model).toBe('openai-codex/gpt-5.5')
  })

  it('prefers the live runtime model over session metadata', async () => {
    const alternate = { ...apexCatalog.models[0], key: 'openai-codex/gpt-5.5', id: 'gpt-5.5', name: 'GPT-5.5' }
    const catalog = { ...apexCatalog, models: [apexCatalog.models[0], alternate] }
    const bridge = {
      providers: { catalog: vi.fn(async () => catalog) },
    } as unknown as ApexApi
    const reportError = vi.fn()
    let state!: ReturnType<typeof useProviderCatalog>
    function CatalogProbe({ runtime, activeSession }: { runtime: RuntimeInfo | null; activeSession?: SessionRecord }) {
      state = useProviderCatalog({ bridge, harness: 'pi', runtime, activeSession, syncRuntime: async () => undefined, reportError })
      return <Probe />
    }

    const sessionB: SessionRecord = {
      ...apexSession,
      id: 'session-b',
      provider: 'openai-codex',
      model: apexCatalog.models[0].id,
      thinkingLevel: 'high',
    }

    await act(async () => {
      root.render(<CatalogProbe
        activeSession={sessionB}
        runtime={{ ...apexRuntime, model: { provider: 'openai-codex', id: 'gpt-5.5' }, thinkingLevel: 'low' }}
      />)
      await Promise.resolve()
    })
    expect(state.model).toBe('openai-codex/gpt-5.5')
    expect(state.effort).toBe('low')
  })

  const disabledBridgeCatalog: ApexModelCatalog = {
    ...apexCatalog,
    providers: [
      { id: 'claude-bridge', name: 'Claude Bridge', authMethod: 'external', configured: true, modelCount: 1, availableModelCount: 0, enabled: false },
      ...apexCatalog.providers,
    ],
  }

  it('reconciles a runtime whose model the catalog lists as disabled back to a usable fallback model', async () => {
    const command = vi.fn(async () => ({ type: 'response', success: true }))
    const bridge = {
      providers: { catalog: vi.fn(async () => disabledBridgeCatalog) },
      agent: { command },
    } as unknown as ApexApi
    const syncRuntime = vi.fn(async () => undefined)
    const reportError = vi.fn()
    let state!: ReturnType<typeof useProviderCatalog>
    function CatalogProbe({ runtime, activeSession }: { runtime: RuntimeInfo | null; activeSession?: SessionRecord }) {
      state = useProviderCatalog({ bridge, harness: 'pi', runtime, activeSession, syncRuntime, reportError })
      return <Probe />
    }

    const unavailableSession: SessionRecord = {
      ...apexSession,
      id: 'session-unavailable',
      provider: 'claude-bridge',
      model: 'claude-opus-5-5',
      thinkingLevel: 'high',
    }
    const unavailableRuntime: RuntimeInfo = {
      ...apexRuntime,
      runtimeId: 'runtime-unavailable',
      model: { provider: 'claude-bridge', id: 'claude-opus-5-5' },
      thinkingLevel: 'high',
    }

    await act(async () => {
      root.render(<CatalogProbe activeSession={unavailableSession} runtime={unavailableRuntime} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(state.model).toBe(apexCatalog.models[0].key)
    expect(command).toHaveBeenCalledWith('runtime-unavailable', {
      type: 'set_model',
      provider: apexCatalog.models[0].provider,
      modelId: apexCatalog.models[0].id,
    })
    expect(command).toHaveBeenCalledWith('runtime-unavailable', {
      type: 'set_thinking_level',
      level: 'medium',
    })
    expect(syncRuntime).toHaveBeenCalledWith('runtime-unavailable')
    expect(command).toHaveBeenCalledTimes(2)
  })

  it('keeps a live runtime model that the catalog merely omits, or while the runtime streams', async () => {
    const command = vi.fn(async () => ({ type: 'response', success: true }))
    const bridge = {
      providers: { catalog: vi.fn(async () => disabledBridgeCatalog) },
      agent: { command },
    } as unknown as ApexApi
    let state!: ReturnType<typeof useProviderCatalog>
    const syncRuntime = async () => undefined
    const reportError = vi.fn()
    function CatalogProbe({ runtime, catalogBridge }: { runtime: RuntimeInfo; catalogBridge: ApexApi }) {
      state = useProviderCatalog({ bridge: catalogBridge, harness: 'pi', runtime, activeSession: apexSession, syncRuntime, reportError })
      return <Probe />
    }
    // Provider absent from the catalog: e.g. supplied by a project extension the probe does not load.
    const omittedBridge = { providers: { catalog: vi.fn(async () => apexCatalog) }, agent: { command } } as unknown as ApexApi
    await act(async () => {
      root.render(<CatalogProbe catalogBridge={omittedBridge} runtime={{ ...apexRuntime, runtimeId: 'runtime-extension', model: { provider: 'project-ext', id: 'local-model' } }} />)
      await Promise.resolve(); await Promise.resolve()
    })
    expect(command).not.toHaveBeenCalled()
    expect(state.model).not.toBe('project-ext/local-model')

    await act(async () => { root.unmount() })
    root = createRoot(container)
    await act(async () => {
      root.render(<CatalogProbe catalogBridge={bridge} runtime={{ ...apexRuntime, runtimeId: 'runtime-streaming', isStreaming: true, model: { provider: 'claude-bridge', id: 'claude-opus-5-5' } }} />)
      await Promise.resolve(); await Promise.resolve()
    })
    expect(command).not.toHaveBeenCalled()
  })

  it('restores the runtime model and effort and leaves session metadata when reconciliation is rejected', async () => {
    const command = vi.fn(async () => { throw new Error('set_model rejected') })
    const bridge = {
      providers: { catalog: vi.fn(async () => disabledBridgeCatalog) },
      agent: { command },
    } as unknown as ApexApi
    const setSessions = vi.fn()
    const reportError = vi.fn()
    let state!: ReturnType<typeof useProviderCatalog>
    const session: SessionRecord = { ...apexSession, id: 'session-rejected', provider: 'claude-bridge', model: 'claude-opus-5-5', thinkingLevel: 'high' }
    const runtime: RuntimeInfo = { ...apexRuntime, runtimeId: 'runtime-rejected', model: { provider: 'claude-bridge', id: 'claude-opus-5-5' }, thinkingLevel: 'high' }
    const syncRuntime = async () => undefined
    function CatalogProbe() {
      state = useProviderCatalog({ bridge, harness: 'pi', runtime, activeSession: session, setSessions, syncRuntime, reportError })
      return <Probe />
    }
    await act(async () => {
      root.render(<CatalogProbe />)
      for (let index = 0; index < 6; index += 1) await Promise.resolve()
    })
    expect(command).toHaveBeenCalledTimes(1)
    expect(reportError).toHaveBeenCalled()
    expect(state.model).toBe('claude-bridge/claude-opus-5-5')
    expect(state.effort).toBe('high')
    const sessionWrites = setSessions.mock.calls.map(([update]) => (update as (items: SessionRecord[]) => SessionRecord[])([session])[0])
    expect(sessionWrites.every((item) => item.provider === 'claude-bridge' && item.model === 'claude-opus-5-5')).toBe(true)
  })

  it('does not write a reconciliation that finishes after a tab switch onto the new session', async () => {
    const setModel = deferred<void>()
    const command = vi.fn(async (_runtimeId: string, message: { type: string }) => {
      if (message.type === 'set_model') await setModel.promise
      return { type: 'response', success: true }
    })
    const bridge = {
      providers: { catalog: vi.fn(async () => disabledBridgeCatalog) },
      agent: { command },
    } as unknown as ApexApi
    const setSessions = vi.fn()
    const syncRuntime = async () => undefined
    const reportError = vi.fn()
    const sessionA: SessionRecord = { ...apexSession, id: 'session-a', provider: 'claude-bridge', model: 'claude-opus-5-5', thinkingLevel: 'high' }
    const sessionB: SessionRecord = { ...apexSession, id: 'session-b', provider: 'openai-codex', model: 'gpt-5.6', thinkingLevel: 'high' }
    const runtimeA: RuntimeInfo = { ...apexRuntime, runtimeId: 'runtime-a', model: { provider: 'claude-bridge', id: 'claude-opus-5-5' }, thinkingLevel: 'high' }
    function CatalogProbe({ runtime, activeSession }: { runtime: RuntimeInfo | null; activeSession: SessionRecord }) {
      useProviderCatalog({ bridge, harness: 'pi', runtime, activeSession, setSessions, syncRuntime, reportError })
      return <Probe />
    }
    await act(async () => {
      root.render(<CatalogProbe runtime={runtimeA} activeSession={sessionA} />)
      await Promise.resolve(); await Promise.resolve()
    })
    expect(command).toHaveBeenCalledWith('runtime-a', expect.objectContaining({ type: 'set_model' }))
    await act(async () => {
      root.render(<CatalogProbe runtime={null} activeSession={sessionB} />)
      await Promise.resolve()
    })
    await act(async () => {
      setModel.resolve()
      for (let index = 0; index < 6; index += 1) await Promise.resolve()
    })
    const writes = setSessions.mock.calls.map(([update]) => (update as (items: SessionRecord[]) => SessionRecord[])([sessionA, sessionB]))
    expect(writes.every(([, b]) => b.provider === 'openai-codex' && b.model === 'gpt-5.6' && b.thinkingLevel === 'high')).toBe(true)
  })

  it('reconciles the same live runtime when a catalog refresh disables its active model', async () => {
    const transientModel = { ...apexCatalog.models[0], key: 'claude-bridge/claude-opus-5-5', provider: 'claude-bridge', id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }
    const initialCatalog: ApexModelCatalog = {
      ...apexCatalog,
      models: [transientModel, ...apexCatalog.models],
      providers: [
        { id: 'claude-bridge', name: 'Claude Bridge', authMethod: 'external', configured: true, modelCount: 1, availableModelCount: 1, enabled: true },
        ...apexCatalog.providers,
      ],
    }
    let currentCatalog = initialCatalog
    const command = vi.fn(async () => ({ type: 'response', success: true }))
    const bridge = {
      providers: { catalog: vi.fn(async () => currentCatalog) },
      agent: { command },
    } as unknown as ApexApi
    const syncRuntime = vi.fn(async () => undefined)
    const reportError = vi.fn()
    let state!: ReturnType<typeof useProviderCatalog>
    const liveRuntime: RuntimeInfo = {
      ...apexRuntime,
      runtimeId: 'runtime-same-id',
      model: { provider: 'claude-bridge', id: 'claude-opus-5-5' },
      thinkingLevel: 'high',
    }
    function CatalogProbe() {
      state = useProviderCatalog({ bridge, harness: 'pi', runtime: liveRuntime, activeSession: apexSession, syncRuntime, reportError })
      return <Probe />
    }

    await act(async () => {
      root.render(<CatalogProbe />)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(state.model).toBe('claude-bridge/claude-opus-5-5')
    expect(command).not.toHaveBeenCalled()

    currentCatalog = {
      ...initialCatalog,
      models: initialCatalog.models.map((model) => model.provider === 'claude-bridge' ? { ...model, enabled: false } : model),
    }
    await act(async () => {
      await state.refresh(true)
      await Promise.resolve()
    })
    expect(state.model).toBe(apexCatalog.models[0].key)
    expect(command).toHaveBeenCalledWith('runtime-same-id', {
      type: 'set_model',
      provider: apexCatalog.models[0].provider,
      modelId: apexCatalog.models[0].id,
    })
    expect(syncRuntime).toHaveBeenCalledWith('runtime-same-id')
  })

  it('does not revert a selection when the catalog refreshes for the same session', async () => {
    const alternate = { ...apexCatalog.models[0], key: 'openai-codex/gpt-5.5', id: 'gpt-5.5', name: 'GPT-5.5' }
    const catalog = { ...apexCatalog, models: [apexCatalog.models[0], alternate] }
    const catalogMock = vi.fn()
      .mockResolvedValueOnce(catalog)
      .mockImplementation(async (force: boolean) => force ? { ...catalog } : catalog)
    const bridge = {
      providers: { catalog: catalogMock },
    } as unknown as ApexApi
    const reportError = vi.fn()
    let state!: ReturnType<typeof useProviderCatalog>
    function CatalogProbe({ activeSession }: { activeSession?: SessionRecord }) {
      state = useProviderCatalog({ bridge, harness: 'pi', runtime: null, activeSession, syncRuntime: async () => undefined, reportError })
      return <Probe />
    }

    const sessionA: SessionRecord = {
      ...apexSession,
      id: 'session-a',
      provider: 'openai-codex',
      model: 'gpt-5.5',
      thinkingLevel: 'low',
    }

    await act(async () => { root.render(<CatalogProbe activeSession={sessionA} />); await Promise.resolve() })
    act(() => state.changeModel(apexCatalog.models[0].key))
    await act(async () => { await state.refresh(true) })
    expect(state.model).toBe(apexCatalog.models[0].key)
  })

  it('applies a pending selection when a live runtime with a different model attaches, and does not revert while set_model is in flight', async () => {
    const alternate = { ...apexCatalog.models[0], key: 'openai-codex/gpt-5.5', id: 'gpt-5.5', name: 'GPT-5.5' }
    const catalog = { ...apexCatalog, models: [apexCatalog.models[0], alternate] }
    const setModelGate = deferred<Record<string, unknown>>()
    const command = vi.fn(async (_runtimeId: string, payload: Record<string, unknown>) => {
      if (payload.type === 'set_model') return setModelGate.promise
      return { type: 'response', success: true }
    })
    const bridge = {
      providers: { catalog: vi.fn(async () => catalog) },
      agent: { command },
    } as unknown as ApexApi
    const syncRuntime = vi.fn(async () => undefined)
    const reportError = vi.fn()
    let state!: ReturnType<typeof useProviderCatalog>
    function CatalogProbe({ runtime, activeSession }: { runtime: RuntimeInfo | null; activeSession?: SessionRecord }) {
      state = useProviderCatalog({ bridge, harness: 'pi', runtime, activeSession, syncRuntime, reportError })
      return <Probe />
    }

    const sessionA: SessionRecord = {
      ...apexSession,
      id: 'session-a',
      provider: 'openai-codex',
      model: 'gpt-5.5',
      thinkingLevel: 'low',
    }
    const staleRuntime: RuntimeInfo = {
      ...apexRuntime,
      model: { provider: 'openai-codex', id: 'gpt-5.5' },
      thinkingLevel: 'low',
    }

    await act(async () => { root.render(<CatalogProbe runtime={null} activeSession={sessionA} />); await Promise.resolve() })
    expect(state.model).toBe('openai-codex/gpt-5.5')

    // User selects a new model before the runtime attaches.
    act(() => state.changeModel(apexCatalog.models[0].key))
    expect(state.model).toBe(apexCatalog.models[0].key)

    // Attaching a runtime that still reports the old model pushes the user's pending selection to the runtime.
    await act(async () => { root.render(<CatalogProbe runtime={staleRuntime} activeSession={sessionA} />); await Promise.resolve() })
    expect(state.model).toBe(apexCatalog.models[0].key)
    expect(command).toHaveBeenCalledWith(staleRuntime.runtimeId, {
      type: 'set_model',
      provider: apexCatalog.models[0].provider,
      modelId: apexCatalog.models[0].id,
    })

    // Re-rendering activeSession while set_model is still in flight must not revert the optimistic selection.
    await act(async () => {
      root.render(<CatalogProbe runtime={staleRuntime} activeSession={{ ...sessionA, updatedAt: '2026-01-01T00:01:00.000Z' }} />)
      await Promise.resolve()
    })
    expect(state.model).toBe(apexCatalog.models[0].key)

    await act(async () => {
      setModelGate.resolve({ type: 'response', success: true })
      await state.flushPendingMutations()
    })
    expect(syncRuntime).toHaveBeenCalledWith(staleRuntime.runtimeId)
  })

  it('completes a detached model selection before sendPrompt dispatches prompt to a newly discovered runtime', async () => {
    const alternate = { ...apexCatalog.models[0], key: 'openai-codex/gpt-5.5', id: 'gpt-5.5', name: 'GPT-5.5' }
    const catalog = { ...apexCatalog, models: [apexCatalog.models[0], alternate] }
    const order: string[] = []
    const setModelGate = deferred<Record<string, unknown>>()
    const sessionA: SessionRecord = {
      ...apexSession,
      id: 'session-a',
      provider: 'openai-codex',
      model: 'gpt-5.5',
      thinkingLevel: 'low',
    }
    const discoveredRuntime: RuntimeInfo = {
      ...apexRuntime,
      model: { provider: 'openai-codex', id: 'gpt-5.5' },
      thinkingLevel: 'low',
    }
    const command = vi.fn(async (_runtimeId: string, payload: Record<string, unknown>) => {
      order.push(String(payload.type))
      if (payload.type === 'set_model') return setModelGate.promise
      return { type: 'response', success: true }
    })
    const bridge = {
      providers: { catalog: vi.fn(async () => catalog) },
      agent: { list: vi.fn(async () => [discoveredRuntime]), command, start: vi.fn(), stop: vi.fn() },
      projects: { grantInferred: vi.fn(async () => apexProject) },
      sessions: { followUp: vi.fn(async () => false), list: vi.fn(async () => [sessionA]) },
    } as unknown as ApexApi
    const syncRuntime = vi.fn(async () => { order.push('syncRuntime') })
    const reportError = vi.fn()
    let provider!: ReturnType<typeof useProviderCatalog>
    function CatalogProbe({ runtime }: { runtime: RuntimeInfo | null }) {
      provider = useProviderCatalog({ bridge, harness: 'pi', runtime, activeSession: sessionA, syncRuntime, reportError })
      return <Probe />
    }

    await act(async () => { root.render(<CatalogProbe runtime={null} />); await Promise.resolve() })
    act(() => {
      provider.changeModel(apexCatalog.models[0].key)
      provider.changeEffort('high')
    })

    const workspace = {
      runtime: null as RuntimeInfo | null,
      runtimeIdRef: { current: null as string | null },
      runtimeOwnerRef: { current: null as { runtimeId: string; generation: number } | null },
      workspaceRef: { current: { generation: 1, project: apexProject, session: sessionA, cwd: apexProject.primaryFolder, sessionFile: sessionA.filePath } },
      prepareForPrompt: () => true,
      setMessages: vi.fn(),
      setRuntime: vi.fn((updater: RuntimeInfo | null | ((current: RuntimeInfo | null) => RuntimeInfo | null)) => {
        workspace.runtime = typeof updater === 'function' ? updater(workspace.runtime) : updater
      }),
      attachRuntime: vi.fn((next: RuntimeInfo | undefined, generation: number) => {
        workspace.runtime = next ?? null
        workspace.runtimeIdRef.current = next?.runtimeId ?? null
        workspace.runtimeOwnerRef.current = next ? { runtimeId: next.runtimeId, generation } : null
      }),
      queuePrompt: vi.fn(),
      removeQueuedPrompt: vi.fn(),
      markQueuedPromptFlushFailed: vi.fn(),
      acceptSteer: vi.fn(),
      acknowledgeSteer: vi.fn(),
    } as unknown as WorkspaceActionsDeps['workspace']

    const actions = createWorkspaceActions(() => ({
      bridge,
      initialized: true,
      projects: [apexProject],
      sessions: [sessionA],
      activeProject: apexProject,
      workspace,
      settingsState: { settings: DEFAULT_SETTINGS } as WorkspaceActionsDeps['settingsState'],
      layout: {} as WorkspaceActionsDeps['layout'],
      provider,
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
      reportError,
    }))

    let sendPromise!: Promise<void>
    await act(async () => {
      sendPromise = actions.sendPrompt('run the task')
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(order).toEqual(['set_model'])

    await act(async () => {
      setModelGate.resolve({ type: 'response', success: true })
      await sendPromise
    })
    expect(order).toEqual(['set_model', 'set_thinking_level', 'syncRuntime', 'prompt'])
    expect(provider.model).toBe(apexCatalog.models[0].key)
    expect(provider.effort).toBe('high')
  })

  it('preserves each session model when a new session starts with a different model and the first session is reopened', async () => {
    const argon = { ...apexCatalog.models[0], key: 'openai-codex/gpt-5.4-argon', id: 'gpt-5.4-argon', name: 'Argon' }
    const opus = { ...apexCatalog.models[0], key: 'anthropic/claude-opus-4-6', provider: 'anthropic', id: 'claude-opus-4-6', name: 'Opus' }
    const catalog: ApexModelCatalog = {
      ...apexCatalog,
      providers: [
        apexCatalog.providers[0],
        { id: 'anthropic', name: 'Anthropic', authMethod: 'external', configured: true, modelCount: 1, availableModelCount: 1, enabled: true },
      ],
      models: [argon, opus],
    }
    const bridge = {
      providers: { catalog: vi.fn(async () => catalog) },
      agent: { command: vi.fn(async () => ({ type: 'response', success: true })) },
    } as unknown as ApexApi
    const syncRuntime = vi.fn(async () => undefined)
    const reportError = vi.fn()
    let state!: ReturnType<typeof useProviderCatalog>
    function CatalogProbe({ sessionId, runtime }: { sessionId: string; runtime: RuntimeInfo | null }) {
      const [sessionsState, setSessions] = useState<SessionRecord[]>(() => [
        { ...apexSession, id: 'session-1' },
        { ...apexSession, id: 'session-2' },
      ])
      const activeSession = sessionsState.find((item) => item.id === sessionId)
      state = useProviderCatalog({ bridge, harness: 'pi', runtime, activeSession, setSessions, syncRuntime, reportError })
      return <Probe />
    }

    // Session 1 starts with Argon before any message is sent (empty JSONL on disk).
    await act(async () => { root.render(<CatalogProbe sessionId="session-1" runtime={null} />); await Promise.resolve() })
    act(() => state.changeModel(argon.key))
    expect(state.model).toBe(argon.key)

    // Session 2 is created, warm runtime attaches with Argon, and user switches Session 2 to Opus.
    const runtime2: RuntimeInfo = { ...apexRuntime, runtimeId: 'runtime-2', model: { provider: 'openai-codex', id: 'gpt-5.4-argon' }, thinkingLevel: 'medium' }
    await act(async () => { root.render(<CatalogProbe sessionId="session-2" runtime={runtime2} />); await Promise.resolve() })
    await act(async () => { state.changeModel(opus.key); await Promise.resolve() })
    expect(state.model).toBe(opus.key)

    // Returning to Session 1 restores Argon even when Session 1 has no live runtime.
    await act(async () => { root.render(<CatalogProbe sessionId="session-1" runtime={null} />); await Promise.resolve() })
    expect(state.model).toBe(argon.key)
  })
})

describe('harness settings surfaces', () => {
  it('follows a changed initial section while the settings page stays mounted', async () => {
    const noop = () => undefined
    const noopAsync = async () => undefined
    const renderSettings = (initialSection: 'general' | 'agent', initialSectionRequestId = 0) => (
      <SettingsPage
        settings={DEFAULT_SETTINGS}
        meta={meta}
        providerCatalog={null}
        voice={null}
        pets={null}
        updateState={{ phase: 'idle' }}
        initialSection={initialSection}
        initialSectionRequestId={initialSectionRequestId}
        onUpdate={noop}
        onCheckForUpdates={noopAsync}
        onResetBrowser={noop}
        onOpenDocs={noop}
        onRefreshProviders={noopAsync}
        onRefreshHarnesses={noopAsync}
        onSetProviderEnabled={noopAsync}
        onSetAllProvidersEnabled={noopAsync}
        onSetAllProvidersDisabled={noopAsync}
        onSetModelEnabled={noopAsync}
      />
    )

    await act(async () => { root.render(renderSettings('general')) })
    expect(container.querySelector('h1')?.textContent).toBe('General')
    await act(async () => { root.render(renderSettings('agent')); await Promise.resolve() })
    expect(container.querySelector('h1')?.textContent).toBe('Harness')
    expect(container.querySelector('.settings-nav [aria-current="page"]')?.textContent).toContain('Harness')

    await click([...container.querySelectorAll<HTMLButtonElement>('.settings-nav button')].find((button) => button.textContent?.includes('General'))!)
    expect(container.querySelector('h1')?.textContent).toBe('General')
    await act(async () => { root.render(renderSettings('agent', 1)); await Promise.resolve() })
    expect(container.querySelector('h1')?.textContent).toBe('Harness')
  })

  it('refreshes Pi discovery without changing settings', async () => {
    const onUpdate = vi.fn()
    const onRefreshHarnesses = vi.fn(async () => undefined)
    const settings: AppSettings = { ...DEFAULT_SETTINGS, activeHarness: 'pi' }
    await act(async () => { root.render(<AgentSettings settings={settings} meta={allDetectedMeta} onUpdate={onUpdate} onRefreshHarnesses={onRefreshHarnesses} />) })
    expect(container.textContent).toContain('Pi is ready')
    const refresh = [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('Refresh'))!
    await click(refresh)
    expect(onRefreshHarnesses).toHaveBeenCalledTimes(1)
    expect(onUpdate).not.toHaveBeenCalled()
  })

  it('reloads MCP and runtime config from Harness settings', async () => {
    const onUpdate = vi.fn()
    const onRefreshHarnesses = vi.fn(async () => undefined)
    const onReloadRuntime = vi.fn(async () => undefined)
    const settings: AppSettings = { ...DEFAULT_SETTINGS, activeHarness: 'pi' }
    await act(async () => {
      root.render(
        <AgentSettings
          settings={settings}
          meta={allDetectedMeta}
          onUpdate={onUpdate}
          onRefreshHarnesses={onRefreshHarnesses}
          onReloadRuntime={onReloadRuntime}
        />,
      )
    })
    expect(container.textContent).toContain('Reload MCP & runtime config')
    const reloadButton = [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('Reload config'))!
    expect(reloadButton.disabled).toBe(false)
    await click(reloadButton)
    expect(onReloadRuntime).toHaveBeenCalledTimes(1)

    await act(async () => {
      root.render(
        <AgentSettings
          settings={settings}
          meta={allDetectedMeta}
          onUpdate={onUpdate}
          onRefreshHarnesses={onRefreshHarnesses}
          onReloadRuntime={onReloadRuntime}
          reloadRuntimeDisabled
        />,
      )
    })
    const disabledReloadButton = [...container.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.includes('Reload config'))!
    expect(disabledReloadButton.disabled).toBe(true)
  })

  it('renders a harness discovery problem in its runtime card', async () => {
    const onUpdate = vi.fn()
    const onRefreshHarnesses = vi.fn(async () => undefined)
    const problemMeta: AppMeta = {
      ...meta,
      harnesses: {
        ...meta.harnesses,
        pi: { path: null, version: null, problem: { path: '/Users/you/.local/bin/pi', reason: 'exited with code 1: Node.js is too old' } },
      },
    }

    await act(async () => {
      root.render(<AgentSettings settings={{ ...DEFAULT_SETTINGS, activeHarness: 'pi' }} meta={problemMeta} onUpdate={onUpdate} onRefreshHarnesses={onRefreshHarnesses} />)
    })

    const piCard = [...container.querySelectorAll('.runtime-card')].find((card) => card.textContent?.includes('Pi not detected'))
    expect(piCard?.querySelector('small')?.getAttribute('title')).toBe('/Users/you/.local/bin/pi: exited with code 1: Node.js is too old')
    expect(container.textContent).toContain('/Users/you/.local/bin/pi: exited with code 1: Node.js is too old')
  })

  it('renders Pi provider visibility toggles while keeping credentials CLI-owned', async () => {
    const catalog: ApexModelCatalog = {
      apexVersion: '0.84.1', refreshedAt: '2026-08-06T00:00:00.000Z',
      models: [{ key: 'openai-codex/gpt-5.6-luna', provider: 'openai-codex', id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna', reasoning: true, input: ['text'], contextWindow: 272_000, maxTokens: 128_000, availableThinkingLevels: ['low', 'high'], fastModeSupported: true, available: true }],
      providers: [
        { id: 'openai-codex', name: 'OpenAI Codex', authMethod: 'external', configured: true, modelCount: 1, availableModelCount: 1, enabled: true },
        { id: 'anthropic', name: 'Anthropic', authMethod: 'external', configured: true, modelCount: 0, availableModelCount: 0, enabled: true },
      ],
    }
    const noopAsync = async () => undefined
    const onSetEnabled = vi.fn(async () => undefined)
    await act(async () => {
      root.render(<ProviderSettings harness="pi" catalog={catalog} onRefresh={noopAsync} onSetEnabled={onSetEnabled} onSetAllEnabled={noopAsync} onSetAllDisabled={noopAsync} onSetModelEnabled={noopAsync} onOpenDocs={() => undefined} />)
    })

    expect(container.textContent).toContain('Pi catalogue')
    expect(container.textContent).toContain('Credentials managed by the pi CLI')
    const toggles = [...container.querySelectorAll<HTMLButtonElement>('[role="switch"]')]
    expect(toggles).toHaveLength(2)
    const buttonLabels = [...container.querySelectorAll('button')].map((button) => button.textContent ?? '')
    expect(buttonLabels.some((text) => text.includes('Hide all'))).toBe(true)
    expect(buttonLabels.some((text) => text.includes('Credential setup'))).toBe(true)
    for (const label of ['Connect', 'Reconnect', 'Add key', 'Replace key', 'Disable all', 'Enable all']) {
      expect(buttonLabels.some((text) => text.includes(label))).toBe(false)
    }

    // Toggling a provider only asks the desktop app to hide it; auth stays with the pi CLI.
    await click(toggles[0])
    expect(onSetEnabled).toHaveBeenCalledWith('openai-codex', false)
  })

  it('switches the workspace harness in Agent settings and falls back to updating settings', async () => {
    const onSwitchHarness = vi.fn()
    const onUpdate = vi.fn()
    const props = { meta: allDetectedMeta, onUpdate, onRefreshHarnesses: vi.fn(async () => undefined) }
    const harness = () => container.querySelector('[aria-label="Workspace harness"]')!
    const option = (label: string) => [...harness().querySelectorAll('[role="radio"]')].find((el) => el.textContent?.trim() === label)!

    await act(async () => {
      root.render(<AgentSettings {...props} settings={{ ...DEFAULT_SETTINGS, activeHarness: 'pi' }} onSwitchHarness={onSwitchHarness} />)
    })
    expect(harness().closest('.settings-group')?.querySelector('h2')?.textContent).toBe('Runtime')
    expect(option('Pi').getAttribute('aria-checked')).toBe('true')
    await click(option('Native'))
    expect(onSwitchHarness).toHaveBeenCalledWith('native')
    expect(onUpdate).not.toHaveBeenCalled()

    await act(async () => {
      root.render(<AgentSettings {...props} settings={{ ...DEFAULT_SETTINGS, activeHarness: 'native' }} />)
    })
    expect(option('Native').getAttribute('aria-checked')).toBe('true')
    await click(option('Pi'))
    expect(onUpdate).toHaveBeenCalledWith({ activeHarness: 'pi' })
  })

  it('omits the sidebar footer and hides Pi-only destinations in Native mode', async () => {
    const baseProps = {
      projects: [piProject],
      sessions: [piSession],
      activeProjectId: piProject.id,
      activeSessionId: piSession.id,
      activeView: 'session' as const,
      onSelectProject: vi.fn(),
      onSelectSession: vi.fn(),
      onNavigate: vi.fn(),
      onNewSession: vi.fn(),
      onAddProject: vi.fn(),
      onRemoveProject: vi.fn(),
      onClose: vi.fn(),
      onRenameSession: vi.fn(async () => undefined),
      onArchiveSession: vi.fn(async () => undefined),
    }

    await act(async () => {
      root.render(<><Sidebar {...baseProps} activeHarness="pi" /><AppRail view="session" activeHarness="pi" onNavigate={baseProps.onNavigate} /></>)
    })

    expect(container.querySelector('[title="Scheduled"]')).not.toBeNull()
    expect(container.querySelector('[title="Capabilities"]')).not.toBeNull()
    expect(container.querySelector('.sidebar__footer')).toBeNull()
    expect(container.querySelector('[aria-label="Workspace harness"]')).toBeNull()

    await act(async () => {
      root.render(<><Sidebar {...baseProps} activeHarness="native" /><AppRail view="session" activeHarness="native" onNavigate={baseProps.onNavigate} /></>)
    })

    expect(container.querySelector('.app-rail [title="Skills & MCP"]')).not.toBeNull()
    expect(container.querySelector('[title="Scheduled"]')).toBeNull()
    expect(container.querySelector('[title="Capabilities"]')).toBeNull()
    expect(container.querySelector('[title="Projects"]')).not.toBeNull()
    expect(container.querySelector('[title="Activity"]')).not.toBeNull()
    expect(container.querySelector('[title="Quota"]')).not.toBeNull()
  })

  it('promotes Native session_persisted events immediately in useAgentEvents', async () => {
    let handler!: (payload: { runtimeId: string; event: Record<string, unknown> }) => void
    const nativeSession: SessionRecord = {
      id: 'native://codex/thr-9',
      harness: 'native',
      projectPath: '/project',
      filePath: 'native://codex/thr-9',
      title: 'New Codex thread',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      status: 'running',
      depth: 0,
    }
    const bridge = {
      agent: { onEvent: (callback: typeof handler) => { handler = callback; return () => undefined } },
      sessions: { list: vi.fn(async () => [nativeSession]) },
    } as unknown as ApexApi
    const promoteStartedSession = vi.fn()
    const setSessions = vi.fn()
    const nativeProject: ProjectRecord = { ...apexProject, id: 'native-proj', harness: 'native' }

    function NativeEventsProbe() {
      useAgentEvents({
        bridge,
        runtimeIdRef: { current: 'codex:rt-9' },
        runtimeSessionsRef: { current: new Map() },
        runtimeOwnerRef: { current: { runtimeId: 'codex:rt-9', generation: 1 } },
        workspaceRef: { current: { generation: 1, project: nativeProject, cwd: '/project' } },
        setSessions,
        setRuntime: vi.fn(),
        promoteStartedSession,
        queueAgentEvent: vi.fn(),
        reconcileTranscriptForEvent: vi.fn(),
        showExtensionUi: vi.fn(),
        clearExtensionUi: vi.fn(),
        refreshGit: vi.fn(async () => undefined),
        refreshGitOnTerminalEvent: false,
        activeSessionVisible: true,
      })
      return <Probe />
    }

    await act(async () => { root.render(<NativeEventsProbe />) })
    await act(async () => {
      handler({
        runtimeId: 'codex:rt-9',
        event: { type: 'session_persisted', harness: 'native', sessionFile: nativeSession.filePath },
      })
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(promoteStartedSession).toHaveBeenCalledWith(nativeSession, 'codex:rt-9')
  })

  it('offers Open in Pi for native:// sessions and compares loading in areSidebarPropsEqual', async () => {
    const nativeProject: ProjectRecord = { ...apexProject, id: 'native-p', harness: 'native' }
    const nativeSession: SessionRecord = {
      ...apexSession,
      id: 'native://codex/s1',
      harness: 'native',
      filePath: 'native://codex/s1',
      title: 'Native chat',
    }
    const baseProps = {
      projects: [nativeProject],
      sessions: [nativeSession],
      loading: false,
      activeProjectId: nativeProject.id,
      activeSessionId: nativeSession.id,
      activeView: 'session' as const,
      activeHarness: 'native' as const,
      onOpenSessionInHarness: vi.fn(),
      onSelectProject: vi.fn(),
      onSelectSession: vi.fn(),
      onNavigate: vi.fn(),
      onNewSession: vi.fn(),
      onAddProject: vi.fn(),
      onRemoveProject: vi.fn(),
      onClose: vi.fn(),
      onRenameSession: vi.fn(async () => undefined),
      onArchiveSession: vi.fn(async () => undefined),
    }

    expect(areSidebarPropsEqual(baseProps, { ...baseProps, loading: true })).toBe(false)
    expect(areSidebarPropsEqual(baseProps, { ...baseProps, loading: false })).toBe(true)

    window.localStorage.setItem('prime-work.sidebar-collapsed-projects', JSON.stringify({ [nativeProject.id]: false }))
    await act(async () => {
      root.render(<Sidebar {...baseProps} />)
    })

    const moreBtn = container.querySelector<HTMLButtonElement>('.session-row__more')!
    expect(moreBtn).not.toBeNull()
    await click(moreBtn)

    expect(container.textContent).toContain('Open in Pi')
    expect(container.textContent).not.toContain('Continue in VS Code')
  })

  it('omits dead runtime-path-native input, formats non-semver versions cleanly, and uses agent copy in AgentSettings', async () => {
    const settings = { ...DEFAULT_SETTINGS } as AppSettings
    const nativeMeta: AppMeta = {
      ...allDetectedMeta,
      harnesses: {
        pi: { path: '/usr/local/bin/pi', version: '0.84.1' },
        native: { path: '/usr/local/bin/codex', version: 'codex + antigravity' },
      },
    }

    await act(async () => {
      root.render(
        <AgentSettings
          settings={settings}
          meta={nativeMeta}
          onUpdate={vi.fn(async () => undefined)}
          onRefreshHarnesses={vi.fn(async () => undefined)}
        />,
      )
    })

    expect(container.querySelector('#runtime-path-pi')).not.toBeNull()
    expect(container.querySelector('#runtime-path-native')).toBeNull()
    expect(container.textContent).toContain('v0.84.1')
    expect(container.textContent).toContain('codex + antigravity')
    expect(container.textContent).not.toContain('vcodex + antigravity')
    expect(container.textContent).toContain('Enter while agent is working')
    expect(container.textContent).not.toContain('Enter while Pi is working')
  })
})

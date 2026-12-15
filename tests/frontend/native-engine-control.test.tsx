// @vitest-environment jsdom
import { act, useCallback, useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ActiveConfigOverview } from '../../apps/desktop/src/components/ActiveConfigOverview'
import { Composer } from '../../apps/desktop/src/components/Composer'
import { ActivityPage } from '../../apps/desktop/src/pages/ActivityPage'
import { NativeEngineDockChip, NativePermissionToggle } from '../../apps/desktop/src/components/NativeEngineControl'
import { createAgentTurnHandle } from '../../apps/desktop/src/app/agentTurnMachine'
import { useProviderCatalog } from '../../apps/desktop/src/hooks/useProviderCatalog'
import { createWorkspaceActions, type WorkspaceActionsDeps } from '../../apps/desktop/src/hooks/useWorkspaceActions'
import {
  engineForModelKey,
  engineForSessionFile,
  isNativeModelKey,
  nativeEngineLabel,
} from '../../apps/desktop/src/lib/native-engine'
import { startWorkspaceRuntime } from '../../apps/desktop/src/lib/runtime-start'
import type {
  ApexApi,
  ApexModelCatalog,
  ApexModelDescriptor,
  ApexProviderDescriptor,
  CoordinatorOpenOptions,
  RuntimeInfo,
  SessionRecord,
} from '../../apps/desktop/src/types/api'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined
}

const PROVIDERS: ApexProviderDescriptor[] = [
  { id: 'anthropic', name: 'Anthropic', configured: true, authMethod: 'api_key', enabled: true, modelCount: 1, availableModelCount: 1 },
  { id: 'codex', name: 'Codex (Native)', configured: true, authMethod: 'oauth', enabled: true, modelCount: 1, availableModelCount: 1 },
  { id: 'antigravity', name: 'Antigravity (Native)', configured: true, authMethod: 'oauth', enabled: true, modelCount: 1, availableModelCount: 1 },
]

const MODELS: ApexModelDescriptor[] = [
  {
    key: 'anthropic/claude-opus-4-6',
    provider: 'anthropic',
    id: 'claude-opus-4-6',
    name: 'Claude Opus 4.6',
    reasoning: true,
    availableThinkingLevels: ['low', 'medium', 'high'],
    input: ['text', 'image'],
    contextWindow: 200_000,
    maxTokens: 16_384,
    available: true,
    enabled: true,
    fastModeSupported: false,
  },
  {
    key: 'codex/gpt-6.3-astra',
    provider: 'codex',
    id: 'gpt-6.3-astra',
    name: 'GPT-6.3 Astra',
    reasoning: true,
    availableThinkingLevels: ['low', 'medium', 'high', 'xhigh'],
    input: ['text', 'image'],
    contextWindow: 400_000,
    maxTokens: 32_768,
    available: true,
    enabled: true,
    fastModeSupported: true,
  },
  {
    key: 'antigravity/gemini-4-neon',
    provider: 'antigravity',
    id: 'gemini-4-neon',
    name: 'Gemini 4 Neon',
    reasoning: true,
    availableThinkingLevels: ['low', 'medium', 'high'],
    input: ['text', 'image'],
    contextWindow: 1_000_000,
    maxTokens: 65_536,
    available: true,
    enabled: true,
    fastModeSupported: false,
  },
]

const MODELS_BY_PROVIDER = new Map<string, ApexModelDescriptor[]>([
  ['anthropic', [MODELS[0]]],
  ['codex', [MODELS[1]]],
  ['antigravity', [MODELS[2]]],
])

describe('Option A unified model-to-harness routing & native UI', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    delete globalThis.IS_REACT_ACT_ENVIRONMENT
  })

  it('derives engine and labels purely from model keys and native session URIs', () => {
    expect(engineForModelKey('codex/gpt-6.3-astra')).toBe('codex-app-server')
    expect(engineForModelKey('antigravity/gemini-4-neon')).toBe('antigravity-acp')
    expect(engineForModelKey('anthropic/claude-opus-4-6')).toBe('pi')
    expect(engineForModelKey('')).toBe('pi')
    expect(engineForModelKey(null)).toBe('pi')

    expect(engineForSessionFile('native://codex/thread-1')).toBe('codex-app-server')
    expect(engineForSessionFile('native://antigravity/session-2')).toBe('antigravity-acp')
    expect(engineForSessionFile('/Users/test/.pi/sessions/abc.jsonl')).toBeUndefined()
    expect(engineForSessionFile(undefined)).toBeUndefined()

    expect(isNativeModelKey('codex/gpt-6.3-astra')).toBe(true)
    expect(isNativeModelKey('antigravity/gemini-4-neon')).toBe(true)
    expect(isNativeModelKey('anthropic/claude-opus-4-6')).toBe(false)

    expect(nativeEngineLabel('codex/gpt-6.3-astra')).toBe('Codex')
    expect(nativeEngineLabel('antigravity/gemini-4-neon')).toBe('Antigravity')
    expect(nativeEngineLabel('anthropic/claude-opus-4-6')).toBeNull()
  })

  it('routes startWorkspaceRuntime with model engine winning over sessionPath prefix without mutating Pi options', async () => {
    const start = vi.fn(async (opts: { cwd: string; harness: 'pi' | 'native' }): Promise<RuntimeInfo> => ({
      runtimeId: 'rt-1',
      cwd: opts.cwd,
      isStreaming: false,
      isCompacting: false,
      availableThinkingLevels: ['medium'],
      harness: opts.harness,
    }))
    const bridge = { agent: { start } } as unknown as ApexApi

    const piOptions = { cwd: '/repo', model: 'anthropic/claude-opus-4-6', thinking: 'medium', fast: false, harness: 'pi' as const }
    await startWorkspaceRuntime(bridge, piOptions, 1)
    expect(start).toHaveBeenLastCalledWith(piOptions)

    const codexOptions = { cwd: '/repo', model: 'codex/gpt-6.3-astra', thinking: 'high', fast: true, harness: 'native' as const }
    await startWorkspaceRuntime(bridge, codexOptions, 2)
    expect(start).toHaveBeenLastCalledWith({ ...codexOptions, engine: 'codex-app-server' })

    const crossEngineOptions = {
      cwd: '/repo',
      sessionPath: 'native://codex/thr-1',
      model: 'antigravity/gemini-4-neon',
      thinking: 'medium',
      fast: false,
      harness: 'native' as const,
    }
    await startWorkspaceRuntime(bridge, crossEngineOptions, 3)
    expect(start).toHaveBeenLastCalledWith({
      ...crossEngineOptions,
      sessionPath: 'native://codex/thr-1',
      engine: 'antigravity-acp',
    })

    const sessionFallbackOptions = {
      cwd: '/repo',
      sessionPath: 'native://antigravity/sess-9',
      model: '',
      thinking: 'medium',
      fast: false,
      harness: 'native' as const,
    }
    await startWorkspaceRuntime(bridge, sessionFallbackOptions, 4)
    expect(start).toHaveBeenLastCalledWith({ ...sessionFallbackOptions, engine: 'antigravity-acp' })
  })

  it('shows NativeEngineDockChip only for Codex and Antigravity models', async () => {
    const onClick = vi.fn()

    await act(async () => {
      root.render(<NativeEngineDockChip model="codex/gpt-6.3-astra" onClick={onClick} />)
    })
    expect(container.textContent).toContain('Codex')

    await act(async () => {
      root.render(<NativeEngineDockChip model="antigravity/gemini-4-neon" onClick={onClick} />)
    })
    expect(container.textContent).toContain('Antigravity')

    await act(async () => {
      root.render(<NativeEngineDockChip model="anthropic/claude-opus-4-6" onClick={onClick} />)
    })
    expect(container.textContent).toBe('')
  })

  it('does not send set_model to a mismatched engine runtime and fires onCrossEngineModelSwitch', async () => {
    const command = vi.fn(async () => ({}))
    const catalogData: ApexModelCatalog = {
      apexVersion: '1.0.0',
      refreshedAt: '2026-01-01T00:00:00.000Z',
      providers: PROVIDERS,
      models: MODELS,
    }
    const bridge = {
      providers: {
        catalog: vi.fn(async () => catalogData),
        setEnabled: vi.fn(),
        setDisabled: vi.fn(),
        setModelEnabled: vi.fn(),
      },
      agent: { command },
    } as unknown as ApexApi

    const codexRuntime: RuntimeInfo = {
      runtimeId: 'codex:rt-1',
      cwd: '/repo',
      harness: 'native',
      engine: 'codex-app-server',
      model: { provider: 'codex', id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra' },
      thinkingLevel: 'medium',
      isStreaming: false,
      isCompacting: false,
      availableThinkingLevels: ['low', 'medium', 'high', 'xhigh'],
    }

    const onCrossEngineModelSwitch = vi.fn()
    const rememberModel = vi.fn()
    const syncRuntime = vi.fn(async () => undefined)
    const reportError = vi.fn()
    const latest: { current: ReturnType<typeof useProviderCatalog> | null } = { current: null }

    function Harness() {
      const state = useProviderCatalog({
        bridge,
        ready: true,
        harness: 'native',
        runtime: codexRuntime,
        workspaceGeneration: 1,
        rememberModel,
        onCrossEngineModelSwitch,
        syncRuntime,
        reportError,
      })
      useEffect(() => {
        latest.current = state
      })
      return null
    }

    await act(async () => {
      root.render(<Harness />)
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(latest.current?.model).toBe('codex/gpt-6.3-astra')

    await act(async () => {
      latest.current?.changeModel('antigravity/gemini-4-neon')
    })

    expect(command).not.toHaveBeenCalled()
    expect(onCrossEngineModelSwitch).toHaveBeenCalledWith('antigravity-acp', 'antigravity/gemini-4-neon')
    expect(rememberModel).toHaveBeenCalledWith('antigravity/gemini-4-neon')
    expect(latest.current?.model).toBe('antigravity/gemini-4-neon')

    // Re-rendering while the old Codex runtime is still detaching must not snap back to Codex.
    rememberModel.mockClear()
    await act(async () => {
      root.render(<Harness />)
    })
    expect(latest.current?.model).toBe('antigravity/gemini-4-neon')
    expect(rememberModel).not.toHaveBeenCalledWith('codex/gpt-6.3-astra')
  })

  it('switches from Codex to Antigravity in place on the exact same session without opening a new workspace', async () => {
    const catalogData = {
      providers: PROVIDERS,
      models: MODELS,
      apexVersion: '1.0.0',
    }
    const command = vi.fn(async () => ({}))
    const bridge = {
      providers: {
        catalog: vi.fn(async () => catalogData),
      },
      agent: { command },
    } as unknown as ApexApi
    const initialSession: SessionRecord = {
      id: 'native://codex/thr-1',
      harness: 'native',
      projectPath: '/repo',
      filePath: 'native://codex/thr-1',
      title: 'Codex thread',
      provider: 'codex',
      model: 'gpt-6.3-astra',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      status: 'idle',
      depth: 0,
    }
    const codexRuntime: RuntimeInfo = {
      runtimeId: 'codex:thr-1',
      harness: 'native',
      engine: 'codex-app-server',
      cwd: '/repo',
      sessionFile: initialSession.filePath,
      isStreaming: false,
      isCompacting: false,
      model: { provider: 'codex', id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra' },
      thinkingLevel: 'high',
      availableThinkingLevels: ['low', 'medium', 'high', 'xhigh'],
    }
    const onCrossEngineModelSwitch = vi.fn()
    const rememberModel = vi.fn()
    const syncRuntime = vi.fn(async () => undefined)
    const reportError = vi.fn()
    const latest: {
      current: ReturnType<typeof useProviderCatalog> | null
      sessions: SessionRecord[]
      activeSessionId: string
      generation: number
    } = {
      current: null,
      sessions: [initialSession],
      activeSessionId: initialSession.id,
      generation: 1,
    }

    function Harness() {
      const [sessions, setSessions] = useState<SessionRecord[]>([initialSession])
      const [runtime, setRuntime] = useState<RuntimeInfo | null>(codexRuntime)
      const activeSession = sessions.find((item) => item.id === latest.activeSessionId)
      const handleSwitch = useCallback((targetEngine: 'codex-app-server' | 'antigravity-acp' | 'pi', modelKey: string) => {
        onCrossEngineModelSwitch(targetEngine, modelKey)
        // Mirror App.tsx: detach idle old-engine runtime in place without changing session or generation.
        setRuntime((current) => (!current || current.isStreaming ? current : null))
      }, [])
      const state = useProviderCatalog({
        bridge,
        ready: true,
        harness: 'native',
        runtime,
        activeSession,
        setSessions,
        workspaceGeneration: latest.generation,
        // Intentionally stale: mimics async settingsState.updateSettings not having resolved yet.
        lastSelectedModel: 'codex/gpt-6.3-astra',
        rememberModel,
        onCrossEngineModelSwitch: handleSwitch,
        syncRuntime,
        reportError,
      })
      useEffect(() => {
        latest.current = state
        latest.sessions = sessions
      })
      return null
    }

    await act(async () => {
      root.render(<Harness />)
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(latest.current?.model).toBe('codex/gpt-6.3-astra')

    await act(async () => {
      latest.current?.changeModel('antigravity/gemini-4-neon')
    })

    expect(command).not.toHaveBeenCalled()
    expect(onCrossEngineModelSwitch).toHaveBeenCalledWith('antigravity-acp', 'antigravity/gemini-4-neon')
    expect(latest.activeSessionId).toBe('native://codex/thr-1')
    expect(latest.generation).toBe(1)
    expect(latest.sessions).toHaveLength(1)
    expect(latest.sessions[0]).toMatchObject({
      id: 'native://codex/thr-1',
      filePath: 'native://codex/thr-1',
      provider: 'antigravity',
      model: 'gemini-4-neon',
    })
    expect(latest.current?.model).toBe('antigravity/gemini-4-neon')
  })

  it('parks an Antigravity selection while a Codex turn is streaming without reverting or sending set_model mid-stream', async () => {
    const catalogData: ApexModelCatalog = {
      apexVersion: '1.0.0',
      refreshedAt: '2026-01-01T00:00:00.000Z',
      providers: PROVIDERS,
      models: MODELS,
    }
    const command = vi.fn(async () => ({}))
    const bridge = {
      providers: {
        catalog: vi.fn(async () => catalogData),
      },
      agent: { command },
    } as unknown as ApexApi
    const codexSession: SessionRecord = {
      id: 'native://codex/thr-2',
      harness: 'native',
      projectPath: '/repo',
      filePath: 'native://codex/thr-2',
      title: 'Streaming Codex thread',
      provider: 'codex',
      model: 'gpt-6.3-astra',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      status: 'running',
      depth: 0,
    }
    const streamingCodexRuntime: RuntimeInfo = {
      runtimeId: 'codex:thr-2',
      harness: 'native',
      engine: 'codex-app-server',
      cwd: '/repo',
      sessionFile: codexSession.filePath,
      isStreaming: true,
      isCompacting: false,
      model: { provider: 'codex', id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra' },
      thinkingLevel: 'medium',
      availableThinkingLevels: ['low', 'medium', 'high', 'xhigh'],
    }
    const onCrossEngineModelSwitch = vi.fn()
    const rememberModel = vi.fn()
    const syncRuntime = vi.fn(async () => undefined)
    const reportError = vi.fn()
    const latest: {
      current: ReturnType<typeof useProviderCatalog> | null
      sessions: SessionRecord[]
    } = { current: null, sessions: [codexSession] }

    function Harness({ turnActive, runtime }: { turnActive: boolean; runtime: RuntimeInfo }) {
      const [sessions, setSessions] = useState<SessionRecord[]>([codexSession])
      const activeSession = sessions[0]
      const state = useProviderCatalog({
        bridge,
        ready: true,
        harness: 'native',
        runtime,
        turnActive,
        activeSession,
        setSessions,
        workspaceGeneration: 1,
        lastSelectedModel: 'codex/gpt-6.3-astra',
        rememberModel,
        onCrossEngineModelSwitch,
        syncRuntime,
        reportError,
      })
      useEffect(() => {
        latest.current = state
        latest.sessions = sessions
      })
      return null
    }

    await act(async () => {
      root.render(<Harness turnActive={true} runtime={streamingCodexRuntime} />)
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(latest.current?.model).toBe('codex/gpt-6.3-astra')

    await act(async () => {
      latest.current?.changeModel('antigravity/gemini-4-neon')
    })

    expect(command).not.toHaveBeenCalled()
    expect(onCrossEngineModelSwitch).toHaveBeenCalledWith('antigravity-acp', 'antigravity/gemini-4-neon')
    expect(latest.current?.model).toBe('antigravity/gemini-4-neon')
    expect(latest.sessions[0]).toMatchObject({
      provider: 'antigravity',
      model: 'gemini-4-neon',
    })

    // Re-rendering while streaming and even after the Codex turn finishes must keep the parked Antigravity choice.
    rememberModel.mockClear()
    await act(async () => {
      root.render(<Harness turnActive={true} runtime={streamingCodexRuntime} />)
    })
    expect(latest.current?.model).toBe('antigravity/gemini-4-neon')
    expect(command).not.toHaveBeenCalled()

    const settledCodexRuntime: RuntimeInfo = { ...streamingCodexRuntime, isStreaming: false }
    onCrossEngineModelSwitch.mockClear()
    await act(async () => {
      root.render(<Harness turnActive={false} runtime={settledCodexRuntime} />)
    })
    expect(latest.current?.model).toBe('antigravity/gemini-4-neon')
    expect(command).not.toHaveBeenCalled()
    expect(rememberModel).not.toHaveBeenCalledWith('codex/gpt-6.3-astra')
    expect(onCrossEngineModelSwitch).toHaveBeenCalledWith('antigravity-acp', 'antigravity/gemini-4-neon')
  })

  it('always renders direct ModelPicker in ActiveConfigOverview dock in Native mode even in Fusion or Hydra mode', async () => {
    const onModelChange = vi.fn()
    const onEffortChange = vi.fn()
    const onOpenSettings = vi.fn()

    await act(async () => {
      root.render(
        <ActiveConfigOverview
          dock
          harness="native"
          conversationOnly={false}
          mode="fusion"
          hydraTier="max"
          fusionPair={null}
          model="codex/gpt-6.3-astra"
          effort="high"
          modelsByProvider={MODELS_BY_PROVIDER}
          providers={PROVIDERS}
          reasoningLevels={['low', 'medium', 'high', 'xhigh']}
          onModelChange={onModelChange}
          onEffortChange={onEffortChange}
          onOpenSettings={onOpenSettings}
        />,
      )
    })

    expect(container.querySelector('[aria-label="Active mode and models"]')).toBeNull()
    expect(container.textContent).toContain('GPT-6.3 Astra')
    expect(container.querySelector('[aria-label="Reasoning effort: High"]')).not.toBeNull()
    expect(container.textContent).not.toContain('Fusion')
    expect(container.textContent).not.toContain('Hydra')
  })

  it('keeps native engine and permissions together outside the model and send row, without Pi-only settings', async () => {
    await act(async () => {
      root.render(
        <Composer
          busy={false}
          harness="native"
          model="codex/gpt-6.3-astra"
          effort="high"
          modelsByProvider={MODELS_BY_PROVIDER}
          providers={PROVIDERS}
          reasoningLevels={['low', 'medium', 'high', 'xhigh']}
          fast={false}
          fastSupported={true}
          fastAvailable={true}
          imageInputSupported={true}
          skills={[]}
          onModelChange={vi.fn()}
          onEffortChange={vi.fn()}
          onFastChange={vi.fn()}
          onSend={vi.fn()}
          onStop={vi.fn()}
        />,
      )
    })

    const primary = container.querySelector('.composer__footer')!
    expect(primary.querySelector('[aria-label="Add context"][data-composer-menu-trigger]')).not.toBeNull()
    expect(primary.querySelector('[aria-label="Chat settings"]')).not.toBeNull()
    expect(primary.querySelector('[aria-label="Choose model: GPT-6.3 Astra"]')).not.toBeNull()
    expect(primary.querySelector('[aria-label="Send message"]')).not.toBeNull()
    const native = container.querySelector('[role="group"][aria-label="Native engine and permissions"]')!
    expect(primary.contains(native)).toBe(false)
    expect(native.querySelector('[aria-label="Permission mode: Full access"]')?.getAttribute('aria-pressed')).toBe('false')
    const engine = native.querySelector<HTMLButtonElement>('[aria-label="Active native engine: Codex"]')!
    expect(engine.textContent).toContain('Codex')

    await act(async () => {
      engine.click()
    })

    const dialog = document.body.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.textContent).toContain('Model')
    expect(dialog?.textContent).toContain('Thinking')
    expect(dialog?.textContent).toContain('Service tier')
    expect(dialog?.textContent).not.toContain('Fusion')
    expect(dialog?.textContent).not.toContain('Hydra')
    expect(dialog?.textContent).not.toContain('Execution engine')
    expect(dialog?.textContent).not.toContain('Engine')
  })

  it('keeps the Pi Chief independent of the chat model preference and service tier', async () => {
    const model = { ...MODELS[0], fastModeSupported: true }
    const rememberModel = vi.fn()
    const bridge = {
      spaces: { list: async () => [] },
      providers: { catalog: async () => ({ providers: [PROVIDERS[0]], models: [model] }) },
      agent: { onEvent: () => () => {} },
      coordinator: {
        open: vi.fn(async () => ({
          attachmentId: 'pi', eventSequence: 0, messages: [], pendingDialogs: [],
          session: { id: 'pi-chief', harness: 'pi', projectPath: '/repo' },
          runtime: { runtimeId: 'pi-chief', cwd: '/repo', harness: 'pi', model },
        })),
        close: vi.fn().mockResolvedValue(true),
      },
    } as unknown as ApexApi
    await act(async () => root.render(
      <ActivityPage bridge={bridge} projects={[]} sessions={[]} lastSelectedModel="other/chat" rememberModel={rememberModel} />,
    ))
    expect(bridge.coordinator.open).toHaveBeenCalledWith(undefined, expect.any(Function), expect.objectContaining({ harness: 'pi', model: undefined }))
    expect(rememberModel).not.toHaveBeenCalled()
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Chat settings"]')!.click())
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.textContent).toContain('Model')
    expect(dialog.textContent).not.toContain('Service tier')
  })

  it('uses the Native catalog, permissions and engine switch in the Chief of Staff composer', async () => {
    const catalog = vi.fn(async () => ({ providers: PROVIDERS.slice(1), models: MODELS.slice(1) }))
    const command = vi.fn().mockResolvedValue({ success: true })
    // The Chief keeps the original thread URI when its live engine changes.
    const id = 'native://codex/chief'
    let attachments = 0
    const open = vi.fn(async (_space: unknown, _history: unknown, options: CoordinatorOpenOptions) => {
      if (++attachments > 3) throw new Error('Unexpected coordinator reopen')
      const model = MODELS.find((candidate) => candidate.key === options.model)!
      return {
        attachmentId: `chief-${attachments}`, eventSequence: 0, messages: [], pendingDialogs: [],
        session: { id, filePath: id, harness: 'native', provider: model.provider, projectPath: '/repo' },
        runtime: {
          runtimeId: `chief-${model.provider}`, cwd: '/repo', harness: 'native', engine: engineForModelKey(model.key),
          model, thinkingLevel: 'medium', permissionMode: options.permissionMode, isStreaming: false, isCompacting: false,
        },
      }
    })
    const list = vi.fn(async () => [{
      runtimeId: 'chief-codex', engine: 'codex-app-server', model: MODELS[1], permissionMode: 'full',
    }])
    const bridge = {
      spaces: { list: async () => [] },
      providers: { catalog },
      agent: { onEvent: () => () => {}, command, list },
      coordinator: { open, close: vi.fn().mockResolvedValue(true) },
    } as unknown as ApexApi
    const rememberModel = vi.fn()
    const onChangePermissionMode = vi.fn()
    function Chief() {
      const [model, setModel] = useState(MODELS[1].key)
      return (
        <ActivityPage
          bridge={bridge}
          projects={[]}
          sessions={[]}
          harness="native"
          lastSelectedModel={model}
          rememberModel={(key) => { rememberModel(key); setModel(key) }}
          permissionMode="supervised"
          onChangePermissionMode={onChangePermissionMode}
        />
      )
    }
    await act(async () => root.render(<Chief />))
    expect(catalog).toHaveBeenCalledWith(false, 'native')
    expect(open).toHaveBeenCalledWith(undefined, expect.any(Function), expect.objectContaining({
      harness: 'native', model: MODELS[1].key, permissionMode: 'supervised',
    }))
    const input = container.querySelector('textarea')!
    expect(input.placeholder).toContain('@ files & models  / commands  $ skills')
    expect(container.querySelector('[aria-label="Active native engine: Codex"]')).not.toBeNull()
    expect(container.querySelector('[aria-label="Permission mode: Supervised"]')?.getAttribute('aria-pressed')).toBe('true')
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'A', ctrlKey: true, shiftKey: true, bubbles: true }))
    })
    expect(onChangePermissionMode).toHaveBeenCalledWith('full')
    expect(command).toHaveBeenCalledWith('chief-codex', { type: 'set_permission_mode', mode: 'full' })
    expect(list).toHaveBeenCalled()
    expect(container.querySelector('[aria-label="Permission mode: Full access"]')).not.toBeNull()
    expect(open).toHaveBeenCalledTimes(1)

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Choose model: GPT-6.3 Astra"]')!.click())
    await act(async () => document.querySelector<HTMLButtonElement>('[role="option"][id$="antigravity/gemini-4-neon"]')!.click())
    expect(rememberModel).toHaveBeenCalledWith(MODELS[2].key)
    expect(open).toHaveBeenCalledTimes(2)
    expect(open).toHaveBeenLastCalledWith(undefined, expect.any(Function), expect.objectContaining({ harness: 'native', model: MODELS[2].key }))
    expect(command).not.toHaveBeenCalledWith('chief-codex', expect.objectContaining({ type: 'set_model' }))
    expect(container.querySelector('[aria-label="Active native engine: Antigravity"]')).not.toBeNull()

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Choose model: Gemini 4 Neon"]')!.click())
    await act(async () => document.querySelector<HTMLButtonElement>('[role="option"][id$="codex/gpt-6.3-astra"]')!.click())
    expect(open).toHaveBeenCalledTimes(3)
    expect(open).toHaveBeenLastCalledWith(undefined, expect.any(Function), expect.objectContaining({ harness: 'native', model: MODELS[1].key }))
    expect(container.querySelector('[aria-label="Active native engine: Codex"]')).not.toBeNull()
  })

  it('auto-switches back to Pi mode when selecting a Pi session while in Native mode', async () => {
    const updateSettings = vi.fn(async () => undefined)
    const setView = vi.fn()
    const onSwitchHarnessForSession = vi.fn()
    const activateWorkspace = vi.fn(() => 1)
    const piSession: SessionRecord = {
      id: 'pi-session-1',
      harness: 'pi',
      projectPath: '/repo',
      filePath: '/sessions/pi-session-1.jsonl',
      title: 'Existing Pi thread',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      status: 'idle',
      depth: 0,
    }
    const deps = {
      bridge: null,
      initialized: true,
      projects: [],
      sessions: [piSession],
      activeProject: undefined,
      workspace: { activateWorkspace, reconcileRuntime: vi.fn(async () => undefined), workspaceRef: { current: { generation: 1 } } },
      settingsState: { settings: { activeHarness: 'native' }, updateSettings, setSidebarOpen: vi.fn() },
      layout: { compactLayout: false, setSmallestSidebarAllowed: vi.fn() },
      setSessions: vi.fn(),
      setView,
      onSwitchHarnessForSession,
      clearSessionAttention: vi.fn(),
      reportError: vi.fn(),
    } as unknown as WorkspaceActionsDeps

    const actions = createWorkspaceActions(() => deps)
    await actions.selectSession(piSession)

    expect(onSwitchHarnessForSession).toHaveBeenCalledWith('pi', piSession)
    expect(updateSettings).toHaveBeenCalledWith({ activeHarness: 'pi' })
    expect(setView).toHaveBeenCalledWith('session')
    expect(activateWorkspace).not.toHaveBeenCalled()
  })

  it('skips bridge.sessions.create on newSession for Native projects', () => {
    const createSession = vi.fn()
    const activateWorkspace = vi.fn(() => 2)
    const nativeProject = {
      id: 'native-proj',
      harness: 'native' as const,
      name: 'Repo',
      path: '/repo',
      folders: ['/repo'],
      primaryFolder: '/repo',
      pinned: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      lastOpenedAt: '2026-01-01T00:00:00.000Z',
      sessionCount: 0,
    }
    const deps = {
      bridge: {
        sessions: { create: createSession },
        projects: { touch: vi.fn(async () => undefined) },
      },
      initialized: true,
      projects: [nativeProject],
      sessions: [],
      activeProject: nativeProject,
      workspace: {
        activateWorkspace,
        workspaceRef: { current: { generation: 1, project: nativeProject, cwd: '/repo' } },
      },
      settingsState: { settings: { activeHarness: 'native' }, setSidebarOpen: vi.fn() },
      layout: { compactLayout: false, setSmallestSidebarAllowed: vi.fn() },
      setProjects: vi.fn(),
      setSessions: vi.fn(),
      setView: vi.fn(),
      setPaletteOpen: vi.fn(),
      reportError: vi.fn(),
    } as unknown as WorkspaceActionsDeps

    const actions = createWorkspaceActions(() => deps)
    actions.newSession(nativeProject)

    expect(activateWorkspace).toHaveBeenCalledWith(nativeProject)
    expect(createSession).not.toHaveBeenCalled()
  })

  it('forwards permissionMode and does not reuse a stale runtime from the other Native engine on sendPrompt', async () => {
    const staleCodexRuntime: RuntimeInfo = {
      runtimeId: 'codex:stale-1',
      harness: 'native',
      engine: 'codex-app-server',
      cwd: '/repo',
      isStreaming: false,
    }
    const freshAgyRuntime: RuntimeInfo = {
      runtimeId: 'antigravity:fresh-1',
      harness: 'native',
      engine: 'antigravity-acp',
      cwd: '/repo',
      isStreaming: false,
    }
    const start = vi.fn(async () => freshAgyRuntime)
    const command = vi.fn(async () => ({ type: 'response', success: true, data: {} }))
    const bridge = {
      agent: {
        list: vi.fn(async () => [staleCodexRuntime]),
        start,
        command,
        stop: vi.fn(async () => true),
      },
    } as unknown as ApexApi
    const nativeProject = {
      id: 'native-proj',
      harness: 'native' as const,
      name: 'Repo',
      path: '/repo',
      folders: ['/repo'],
      primaryFolder: '/repo',
      pinned: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      lastOpenedAt: '2026-01-01T00:00:00.000Z',
      sessionCount: 0,
    }
    const workspaceRef = { current: { generation: 3, project: nativeProject, cwd: '/repo', session: undefined, sessionFile: undefined } }
    const deps = {
      bridge,
      initialized: true,
      projects: [nativeProject],
      sessions: [],
      permissionMode: 'supervised' as const,
      activeProject: nativeProject,
      workspace: {
        runtime: staleCodexRuntime,
        runtimeIdRef: { current: staleCodexRuntime.runtimeId },
        runtimeOwnerRef: { current: { runtimeId: staleCodexRuntime.runtimeId, generation: 3 } },
        workspaceRef,
        prepareForPrompt: () => true,
        attachRuntime: vi.fn(),
        setRuntime: vi.fn(),
        setMessages: vi.fn(),
        removeQueuedPrompt: vi.fn(),
        markQueuedPromptFlushFailed: vi.fn(),
      },
      settingsState: { settings: { activeHarness: 'native' } },
      provider: {
        model: 'antigravity/gemini-4-neon',
        effort: 'medium' as const,
        fast: false,
        selectedModel: MODELS[2],
        flushPendingMutations: vi.fn(async () => undefined),
      },
      agentTurn: createAgentTurnHandle(),
      demoTimerRef: { current: [] },
      setSessions: vi.fn(),
      setSubmitting: vi.fn(),
      setToast: vi.fn(),
      reportError: vi.fn(),
    } as unknown as WorkspaceActionsDeps

    const actions = createWorkspaceActions(() => deps)
    await actions.sendPrompt('Hello Antigravity', [], 'queue')

    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: '/repo',
        harness: 'native',
        engine: 'antigravity-acp',
        model: 'antigravity/gemini-4-neon',
        permissionMode: 'supervised',
      }),
    )
    expect(command).toHaveBeenCalledWith(
      'antigravity:fresh-1',
      expect.objectContaining({ type: 'prompt', message: 'Hello Antigravity' }),
    )
  })

  it('uses platform-aware shortcut labels in NativePermissionToggle', async () => {
    await act(async () => {
      root.render(<NativePermissionToggle mode="full" platform="darwin" onToggle={vi.fn()} />)
    })
    expect(container.querySelector('button')?.title).toContain('⌘⇧A')

    await act(async () => {
      root.render(<NativePermissionToggle mode="supervised" platform="win32" onToggle={vi.fn()} />)
    })
    expect(container.querySelector('button')?.title).toContain('Ctrl+Shift+A')
  })

  it('renders the convert thread button below the composer for active non-coordinator sessions', async () => {
    const onOpenSessionInHarness = vi.fn()
    const piSession: SessionRecord = {
      id: 'pi-session-1',
      harness: 'pi',
      projectPath: '/repo',
      filePath: '/sessions/pi-session-1.jsonl',
      title: 'Pi thread',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      status: 'idle',
      depth: 0,
    }
    const nativeSession: SessionRecord = {
      ...piSession,
      id: 'native://codex/thr-1',
      harness: 'native',
      filePath: 'native://codex/thr-1',
      title: 'Native thread',
    }
    const baseProps = {
      busy: false,
      effort: 'high' as const,
      modelsByProvider: MODELS_BY_PROVIDER,
      providers: PROVIDERS,
      reasoningLevels: ['low', 'medium', 'high'] as ('low' | 'medium' | 'high')[],
      fast: false,
      fastSupported: false,
      fastAvailable: true,
      imageInputSupported: true,
      skills: [],
      onModelChange: vi.fn(),
      onEffortChange: vi.fn(),
      onFastChange: vi.fn(),
      onSend: vi.fn(),
      onStop: vi.fn(),
      onOpenSessionInHarness,
    }

    await act(async () => {
      root.render(
        <Composer
          {...baseProps}
          harness="pi"
          model="anthropic/claude-opus-4-6"
          activeSession={piSession}
        />,
      )
    })

    const utilitiesPi = container.querySelector('.composer__utilities')!
    expect(utilitiesPi).not.toBeNull()
    const toNativeBtn = utilitiesPi.querySelector<HTMLButtonElement>('[aria-label="Open this session in Native mode"]')!
    expect(toNativeBtn).not.toBeNull()
    expect(toNativeBtn.textContent).toContain('Open in Native')
    await act(async () => {
      toNativeBtn.click()
    })
    expect(onOpenSessionInHarness).toHaveBeenCalledWith(piSession, 'native')

    onOpenSessionInHarness.mockClear()
    await act(async () => {
      root.render(
        <Composer
          {...baseProps}
          harness="native"
          model="codex/gpt-6.3-astra"
          activeSession={nativeSession}
        />,
      )
    })

    const utilitiesNative = container.querySelector('.composer__utilities')!
    const toPiBtn = utilitiesNative.querySelector<HTMLButtonElement>('[aria-label="Open this session in Pi mode"]')!
    expect(toPiBtn).not.toBeNull()
    expect(toPiBtn.textContent).toContain('Open in Pi')
    await act(async () => {
      toPiBtn.click()
    })
    expect(onOpenSessionInHarness).toHaveBeenCalledWith(nativeSession, 'pi')

    await act(async () => {
      root.render(
        <Composer
          {...baseProps}
          harness="pi"
          model="anthropic/claude-opus-4-6"
          activeSession={{ ...piSession, role: 'coordinator' }}
        />,
      )
    })
    expect(container.querySelector('.composer__utilities')).toBeNull()
  })
})

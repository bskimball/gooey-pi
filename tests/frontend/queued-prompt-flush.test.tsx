// @vitest-environment jsdom

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../apps/desktop/src/App'
import { useWorkspaceRuntime } from '../../apps/desktop/src/hooks/useWorkspaceRuntime'
import { DEFAULT_SETTINGS } from '../../apps/desktop/src/lib/data'
import type { ApexApi, ApexEventEnvelope, AppMeta, ProjectRecord, RuntimeInfo, SessionRecord, TranscriptMessage } from '../../apps/desktop/src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  window.sessionStorage.clear()
  window.localStorage.clear()
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
  })
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: class { observe() {} unobserve() {} disconnect() {} },
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  Object.defineProperty(window, 'apex', { configurable: true, writable: true, value: undefined })
  vi.restoreAllMocks()
})

describe('queued prompt flush admission', () => {
  it('keeps a failed head marked until a boundary clears it', () => {
    let latest!: ReturnType<typeof useWorkspaceRuntime>

    function Probe() {
      latest = useWorkspaceRuntime({
        bridge: null,
        initialProject: undefined,
        initialSession: undefined,
        sessions: [],
        initialMessages: [],
        reportError: () => undefined,
      })
      return null
    }

    act(() => { root.render(createElement(Probe)) })
    act(() => { latest.queuePrompt('retry after boundary', 'queue') })
    const queuedId = latest.pendingQueuedPrompts[0].id
    act(() => { latest.markQueuedPromptFlushFailed(queuedId) })
    expect(latest.pendingQueuedPrompts[0].flushAttemptFailed).toBe(true)
    act(() => { latest.markQueuedPromptFlushFailed(queuedId) })
    expect(latest.pendingQueuedPrompts[0].flushAttemptFailed).toBe(true)
    act(() => { latest.clearQueuedPromptFlushFailures() })
    expect(latest.pendingQueuedPrompts[0].flushAttemptFailed).toBeUndefined()
  })

  it('waits for session history to load before flushing a queued prompt after switching back', async () => {
    const project: ProjectRecord = {
      id: 'proj', harness: 'native', name: 'Project', path: '/proj', folders: ['/proj'], primaryFolder: '/proj',
      pinned: false, createdAt: '2026-01-01T00:00:00.000Z', lastOpenedAt: '2026-01-02T00:00:00.000Z', sessionCount: 2,
    }
    const sessionA: SessionRecord = {
      id: 'native://codex/a', harness: 'native', filePath: 'native://codex/a', projectPath: '/proj', title: 'Session A',
      provider: 'codex', model: 'gpt-6.3-astra', thinkingLevel: 'medium',
      createdAt: '2026-01-02T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z', status: 'running', depth: 0,
    }
    const sessionB: SessionRecord = {
      id: 'native://codex/b', harness: 'native', filePath: 'native://codex/b', projectPath: '/proj', title: 'Session B',
      provider: 'codex', model: 'gpt-6.3-astra', thinkingLevel: 'medium',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', status: 'idle', depth: 0,
    }
    const historyA: TranscriptMessage[] = [
      { id: 'hist-user-1', role: 'user', timestamp: 1, parts: [{ type: 'text', text: 'Earlier prompt in Session A' }] },
      { id: 'hist-asst-1', role: 'assistant', timestamp: 2, completedAt: 3, streaming: false, parts: [{ type: 'text', text: 'Earlier reply in Session A' }] },
    ]
    let runtimeA: RuntimeInfo = {
      runtimeId: 'codex:a', harness: 'native', engine: 'codex-app-server', cwd: '/proj',
      sessionFile: sessionA.filePath, isStreaming: true,
      model: { provider: 'codex', id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra' }, thinkingLevel: 'medium',
    }
    const listeners = new Set<(envelope: ApexEventEnvelope) => void>()
    let returnReadResolve: ((messages: TranscriptMessage[]) => void) | undefined
    let sessionAReads = 0
    const read = vi.fn((filePath: string) => {
      if (filePath === sessionA.filePath) {
        sessionAReads += 1
        if (sessionAReads === 1) return Promise.resolve(historyA)
        return new Promise<TranscriptMessage[]>((resolve) => { returnReadResolve = resolve })
      }
      return Promise.resolve([])
    })
    const command = vi.fn(async () => ({ success: true }))
    const meta: AppMeta = {
      version: 'test', platform: 'linux', homeDir: '/home/test',
      harnesses: { pi: { path: '/usr/bin/pi', version: 'test' }, native: { path: '/usr/bin/codex', version: 'test' } },
    }
    let settings = { ...DEFAULT_SETTINGS, activeHarness: 'native' as const, sidebarOpen: true, messageEnterAction: 'steer' as const }
    const bridge = {
      app: {
        getMeta: vi.fn(async () => meta),
        refreshHarnesses: vi.fn(async () => ({ meta, settings })),
        openExternal: vi.fn(async () => true),
        revealPath: vi.fn(async () => true),
        popupMenu: vi.fn(async () => true),
        setTitleBarTheme: vi.fn(async () => true),
        onOpenSettings: vi.fn(() => () => undefined),
      },
      updates: { getState: vi.fn(async () => ({ phase: 'idle' as const })), check: vi.fn(async () => ({ phase: 'idle' as const })), downloadAndInstall: vi.fn(async () => true), onChanged: vi.fn(() => () => undefined) },
      projects: {
        list: vi.fn(async () => [project]), listFiles: vi.fn(async () => ({ entries: [], skipped: 0 })),
        listCheckouts: vi.fn(async () => undefined), executeCheckout: vi.fn(async () => ({ kind: 'unchanged' as const })),
        add: vi.fn(async () => null), grantInferred: vi.fn(async () => project), remove: vi.fn(async () => true),
        touch: vi.fn(async () => true), setPinned: vi.fn(async () => true),
      },
      sessions: {
        list: vi.fn(async (_cwd?: string, _arch?: boolean, harness?: string) => harness === 'pi' ? [] : [sessionA, sessionB]),
        read, followUp: vi.fn(async () => true), rename: vi.fn(async () => true), archive: vi.fn(async () => true),
        onChanged: vi.fn(() => () => undefined),
      },
      agent: {
        start: vi.fn(async () => runtimeA),
        command,
        stop: vi.fn(async () => true),
        list: vi.fn(async () => [runtimeA]),
        onEvent: vi.fn((listener: (envelope: ApexEventEnvelope) => void) => {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        }),
      },
      pets: { list: vi.fn(async () => []), sprite: vi.fn(async () => null) },
      providers: {
        catalog: vi.fn(async () => ({
          apexVersion: 'test', refreshedAt: '2026-01-01T00:00:00.000Z',
          providers: [{ id: 'codex', name: 'Codex', authMethod: 'oauth' as const, configured: true, modelCount: 1, availableModelCount: 1, enabled: true }],
          models: [{ key: 'codex/gpt-6.3-astra', provider: 'codex', id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', reasoning: true, input: ['text' as const], contextWindow: 200_000, maxTokens: 16_000, availableThinkingLevels: ['low', 'medium', 'high'] as const, fastModeSupported: false, available: true, enabled: true }],
        })),
        setEnabled: vi.fn(async () => true), setDisabled: vi.fn(async () => true), setModelEnabled: vi.fn(async () => true),
      },
      plugins: { list: vi.fn(async () => ({ skills: [], warnings: [] })), install: vi.fn(), installExtension: vi.fn(), setMcpSupport: vi.fn(), connectMcp: vi.fn(), setMcpEnabled: vi.fn(), mutateCapability: vi.fn() },
      browser: { state: vi.fn(async () => ({ tabs: [] })), attachTab: vi.fn(), selectTab: vi.fn(), closeTab: vi.fn(), navigateTab: vi.fn(), setPreviewContext: vi.fn(), onChanged: vi.fn(() => () => undefined), onPointer: vi.fn(() => () => undefined), onActivity: vi.fn(() => () => undefined) },
      schedules: { list: vi.fn(async () => []), create: vi.fn(), update: vi.fn(), pause: vi.fn(), resume: vi.fn(), delete: vi.fn(), runNow: vi.fn(), preview: vi.fn(), onChanged: vi.fn(() => () => undefined) },
      backgroundJobs: { list: vi.fn(async () => []), stop: vi.fn(), dismiss: vi.fn(), onEvent: vi.fn(() => () => undefined) },
      settings: { get: vi.fn(async () => settings), update: vi.fn(async (patch) => { settings = { ...settings, ...patch }; return settings }), resetBrowserData: vi.fn(async () => true) },
      git: { status: vi.fn(async () => ({ isRepo: false, files: [] })) },
      specialists: { list: vi.fn(async () => []), track: vi.fn(async () => ({})), watchWorkers: vi.fn(async () => ({})) },
    } as unknown as ApexApi
    Object.defineProperty(window, 'apex', { configurable: true, writable: true, value: bridge })

    await import('../../apps/desktop/src/components/Transcript')
    await act(async () => { root.render(createElement(App)) })
    await vi.waitFor(() => {
      expect(container.textContent).toContain('Earlier reply in Session A')
    })

    // Queue a prompt in Session A while runtimeA is streaming (Ctrl+Enter when Enter=steer).
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea')!
    expect(textarea).not.toBeNull()
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    await act(async () => {
      setValue.call(textarea, 'Queued follow-up after return')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }))
    })
    expect(container.querySelector('.composer-queue')?.textContent).toContain('Queued follow-up after return')

    // Expand Project in the sidebar and switch to Session B while Session A is still running.
    const expandButton = container.querySelector<HTMLButtonElement>('button[aria-label="Expand Project"]')
    if (expandButton) await act(async () => { expandButton.click() })
    const sessionButton = (title: string) => container.querySelector<HTMLButtonElement>(`button[data-sidebar-item="session"][title="${title}"]`)
    expect(sessionButton('Session B')).not.toBeNull()
    await act(async () => { sessionButton('Session B')?.click() })
    await vi.waitFor(() => expect(container.querySelector('.composer-queue')).toBeNull())

    // Session A completes while we are in Session B (evicting its parked transcript).
    runtimeA = { ...runtimeA, isStreaming: false }
    await act(async () => {
      for (const listener of listeners) listener({ runtimeId: runtimeA.runtimeId, event: { type: 'agent_end', stopReason: 'stop' } })
    })

    // Switch back to Session A; its disk read is still pending.
    expect(sessionButton('Session A')).not.toBeNull()
    await act(async () => { sessionButton('Session A')?.click() })
    await vi.waitFor(() => expect(returnReadResolve).toBeDefined())
    await act(async () => { await Promise.resolve() })

    // Queued prompt must NOT flush while Session A's history is still loading.
    expect(command).not.toHaveBeenCalledWith(runtimeA.runtimeId, expect.objectContaining({ type: 'prompt', message: 'Queued follow-up after return' }))

    // Resolve the history read; Session A should keep all prior messages AND flush the queued prompt.
    await act(async () => { returnReadResolve?.(historyA) })
    await vi.waitFor(() => {
      expect(command).toHaveBeenCalledWith(runtimeA.runtimeId, expect.objectContaining({ type: 'prompt', message: 'Queued follow-up after return' }))
    })
    expect(container.textContent).toContain('Earlier prompt in Session A')
    expect(container.textContent).toContain('Earlier reply in Session A')
    expect(container.textContent).toContain('Queued follow-up after return')
  })
})

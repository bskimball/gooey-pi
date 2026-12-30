// @vitest-environment jsdom
import { act, useReducer } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { classifyFailure, initialTurnRecovery, nextQuotaResetMs, turnRecoveryTransition as step } from '../../apps/desktop/src/app/turnRecoveryMachine'
import { createAgentTurnHandle } from '../../apps/desktop/src/app/agentTurnMachine'
import { useAgentEvents } from '../../apps/desktop/src/hooks/useAgentEvents'
import { TurnRecoveryBar, useRetryTimer } from '../../apps/desktop/src/components/TurnRecoveryBar'
import { createWorkspaceActions, type WorkspaceActionsDeps } from '../../apps/desktop/src/hooks/useWorkspaceActions'
import type { QuotaOverview } from '../../apps/desktop/src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const delivery = {
  type: 'RECORD_DELIVERY_FAILURE' as const, message: 'ECONNRESET', prompt: '  inspect this\n',
  images: [{ type: 'image' as const, mimeType: 'image/png', data: 'YWJj' }],
}
const turn = { type: 'RECORD_TURN_FAILURE' as const, message: 'Quota exceeded' }
const failed = step(initialTurnRecovery(), delivery)

describe('turn recovery', () => {
  it('retains the original payload only for an undelivered message', () => {
    expect(failed.context.failure).toMatchObject({ kind: 'not-delivered', prompt: delivery.prompt, images: delivery.images })
    const next = step(failed, turn)
    expect(next.context.failure).toMatchObject({ kind: 'turn-failed', quotaLimited: true })
    expect(next.context.failure?.prompt).toBeUndefined()
    expect(next.context.failure?.images).toBeUndefined()
  })

  it('classifies transient and quota errors independently', () => {
    for (const message of ['429', 'HTTP 503', 'timeout', 'overloaded', 'Network reset', 'ECONNRESET']) {
      expect(classifyFailure(message)).toEqual({ transient: true, quotaLimited: false })
    }
    for (const message of ['quota exceeded', 'Usage limit', 'Resets at noon']) expect(classifyFailure(message).quotaLimited).toBe(true)
    expect(classifyFailure('rate_limit_exceeded')).toEqual({ transient: true, quotaLimited: true })
    expect(classifyFailure('invalid credentials')).toEqual({ transient: false, quotaLimited: false })
  })

  it('selects the earliest future window of the actual provider', () => {
    const now = Date.now()
    const snapshot = { providers: [
      { id: 'anthropic', shortWindow: { resetAtMs: now + 1000 }, extraWindows: [] },
      { id: 'openai', weeklyWindow: { resetAtMs: now + 8000 }, shortWindow: { resetAtMs: now - 10 }, extraWindows: [{ resetAtMs: now + 5000 }] },
    ] } as QuotaOverview
    expect(nextQuotaResetMs(snapshot, 'codex/gpt')).toBe(now + 5000)
    expect(nextQuotaResetMs(snapshot, 'google/gemini')).toBeNull()
    expect(nextQuotaResetMs(null)).toBeNull()
  })

  it('cancels back to manual recovery and discards stale quota lookups', () => {
    const armed = step(failed, { type: 'ARM_RETRY', retryAtMs: 123 })
    expect(armed.value).toBe('countdown')
    expect(armed.context.failure?.retryAtMs).toBe(123)
    expect(step(armed, { type: 'CANCEL_RETRY' }).context).toEqual(failed.context)
    for (const type of ['WORKSPACE_CHANGED', 'TURN_STARTED', 'TURN_SUCCEEDED', 'DISMISS', 'RETRY_EXECUTED'] as const) {
      const reset = step(armed, { type })
      expect(reset.value).toBe('idle')
      expect(reset.context.failure).toBeNull()
    }
    const old = step(failed, turn)
    const current = step(old, turn)
    expect(step(current, { type: 'QUOTA_RESOLVED', failure: old.context.failure!, quotaResetAtMs: 100 }).context.quotaResetAtMs).toBeUndefined()
  })
})

describe('TurnRecoveryBar', () => {
  let root: Root
  let host: HTMLElement
  const retry = vi.fn()
  function Harness({ quota = false }) {
    const [state, dispatch] = useReducer(step, quota ? step(initialTurnRecovery(), { ...turn, quotaResetAtMs: Date.now() + 5000 }) : failed)
    const { failure, quotaResetAtMs } = state.context
    useRetryTimer(failure?.retryAtMs ?? null, retry)
    return <TurnRecoveryBar failure={failure} quotaResetAtMs={quotaResetAtMs} dispatch={dispatch} onRetry={retry} />
  }
  function click(label: string) {
    const button = Array.from(host.querySelectorAll('button')).find(item => item.textContent?.trim() === label || item.getAttribute('aria-label') === label)
    expect(button, host.textContent ?? '').toBeDefined()
    act(() => button!.click())
  }
  beforeEach(() => {
    vi.useFakeTimers()
    retry.mockClear()
    host = document.createElement('div')
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    vi.useRealTimers()
  })
  it('restores Resend after cancellation and cancels a dismissed deadline', () => {
    act(() => root.render(<Harness />))
    expect(host.textContent).toContain('Message not delivered')
    click('Auto-retry (10s)')
    act(() => vi.advanceTimersByTime(2000))
    expect(host.textContent).toContain('Retrying in 8s')
    click('Cancel')
    act(() => vi.advanceTimersByTime(10000))
    expect(retry).not.toHaveBeenCalled()
    click('Resend')
    click('Auto-retry (10s)')
    click('Dismiss failure')
    act(() => vi.advanceTimersByTime(12000))
    expect(retry).toHaveBeenCalledTimes(1)
  })
  it('offers Continue and fires just once at the quota deadline', () => {
    act(() => root.render(<Harness quota />))
    expect(host.textContent).toContain('Turn failed')
    click('Continue')
    retry.mockClear()
    click('Auto-retry at reset')
    expect(host.textContent).toContain('Retry now')
    act(() => vi.advanceTimersByTime(4999))
    expect(retry).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(10001))
    expect(retry).toHaveBeenCalledTimes(1)
  })
})

it('reports an admission failure with the unchanged prompt and images', async () => {
  const onDeliveryFailure = vi.fn()
  const onTurnFailure = vi.fn()
  const { sendPrompt } = createWorkspaceActions(() => ({
    workspace: { workspaceRef: { current: { generation: 1 } }, runtimeOwnerRef: { current: null }, setMessages: vi.fn() },
    settingsState: { settings: { activeHarness: 'pi' } }, setSubmitting: vi.fn(),
    agentTurn: createAgentTurnHandle(), onDeliveryFailure, onTurnFailure,
  } as unknown as WorkspaceActionsDeps))
  await expect(sendPrompt(delivery.prompt, delivery.images)).rejects.toThrow('Add a project')
  expect(onDeliveryFailure).toHaveBeenCalledWith({ prompt: delivery.prompt, images: delivery.images, message: expect.stringContaining('Add a project') })
  expect(onTurnFailure).not.toHaveBeenCalled()
})

it('routes visible runtime failures and keeps an errored agent_end from clearing them', () => {
  const root = createRoot(document.createElement('div'))
  const onTurnFailure = vi.fn()
  const onTurnStarted = vi.fn()
  const onEvent = vi.fn(() => vi.fn())
  const options = {
    bridge: { agent: { onEvent } }, runtimeIdRef: { current: 'live' }, runtimeOwnerRef: { current: null },
    runtimeSessionsRef: { current: new Map() }, workspaceRef: { current: { generation: 1 } },
    setRuntime: vi.fn(), queueAgentEvent: vi.fn(), reconcileTranscriptForEvent: vi.fn(),
    showExtensionUi: vi.fn(), clearExtensionUi: vi.fn(), onTurnFailure, onTurnStarted, activeSessionVisible: true,
  } as unknown as Parameters<typeof useAgentEvents>[0]
  function Probe() {
    useAgentEvents(options)
    return null
  }
  act(() => root.render(<Probe />))
  const emit = vi.mocked(options.bridge!.agent.onEvent).mock.calls[0][0]
  act(() => {
    emit({ runtimeId: 'other', event: { type: 'error', error: 'background' } })
    emit({ runtimeId: 'live', event: { type: 'agent_start' } })
    emit({ runtimeId: 'live', event: { type: 'error', error: 'overloaded' } })
    emit({ runtimeId: 'live', event: { type: 'agent_end', stopReason: 'error' } })
    emit({ runtimeId: 'live', event: { type: 'auto_retry_end', success: false, finalError: 'quota' } })
    emit({ runtimeId: 'live', event: { type: 'transport_error', message: 'timeout' } })
    emit({ runtimeId: 'live', event: { type: 'agent_end', stopReason: 'stop' } })
    emit({ runtimeId: 'live', event: { type: 'runtime_exit', expected: false } })
  })
  expect(onTurnStarted).toHaveBeenCalledTimes(2)
  expect(onTurnFailure.mock.calls.flat()).toEqual(['overloaded', 'quota', 'timeout', 'The agent runtime exited unexpectedly.'])
  act(() => root.unmount())
})

it('reloads only the runtime, refuses busy turns, and refreshes even without a runtime', async () => {
  const stop = vi.fn().mockResolvedValue(true)
  const refresh = vi.fn()
  const setToast = vi.fn()
  const agentTurn = createAgentTurnHandle()
  const session = { messages: ['history'], activeSession: { id: 'session' }, draft: 'unsent' }
  const workspace = {
    ...session, runtime: { runtimeId: 'live' } as { runtimeId: string } | undefined,
    runtimeIdRef: { current: 'live' }, workspaceRef: { current: { generation: 1 } },
    attachRuntime(runtime: undefined) { workspace.runtime = runtime },
  }
  const { reloadRuntime } = createWorkspaceActions(() => ({
    bridge: { agent: { stop } }, workspace, agentTurn, pluginSkills: { refresh }, setToast,
  } as unknown as WorkspaceActionsDeps))
  agentTurn.send({ type: 'RUNTIME_STREAMING' })
  await reloadRuntime()
  expect(stop).not.toHaveBeenCalled()
  expect(refresh).not.toHaveBeenCalled()
  expect(setToast).toHaveBeenCalledWith('Stop the active turn before reloading MCP & config.')
  agentTurn.send({ type: 'RUNTIME_IDLE' })
  await reloadRuntime()
  expect(stop).toHaveBeenCalledWith('live')
  expect(workspace.runtime).toBeUndefined()
  expect(workspace).toMatchObject(session)
  await reloadRuntime()
  expect(stop).toHaveBeenCalledTimes(1)
  expect(refresh).toHaveBeenCalledTimes(2)
})

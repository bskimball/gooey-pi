import { afterEach, expect, it, vi } from 'vitest'
import type { ApexEventEnvelope, SpecialistRosterEntry } from 'apex-core/types/api'
import { NativeDelegationRegistry } from '../../apps/desktop/electron/main/native-harnesses/orchestration'

const parent = { threadFile: 'native://codex/parent', cwd: '/repo', engine: 'codex-app-server' as const, runtimeId: 'parent', permissionMode: 'supervised' as const }
const assignment = { task: 'Review every\nchanged file', role: 'Reviewer', wait: false, model: 'codex/original', thinking: 'high' }
let registry: NativeDelegationRegistry
afterEach(async () => registry.dispose())

async function launch(isolation: 'worktree' | 'shared' = 'shared') {
  let count = 0
  const subscribers = new Set<(event: ApexEventEnvelope) => void>()
  const startChild = vi.fn(async ({ cwd }: { cwd: string }) => {
    const runtimeId = 'child-' + ++count
    return { runtimeId, sessionFile: 'native://codex/' + runtimeId, cwd, isStreaming: false, harness: 'native' as const }
  })
  const sendPrompt = vi.fn(async () => ({ success: true }))
  const stopChild = vi.fn(async () => {})
  const onTaskChange = vi.fn()
  const isChildLive = vi.fn(() => true)
  const createWorktree = vi.fn(async (cwd: string, taskId: string) => cwd + '/' + taskId)
  registry = new NativeDelegationRegistry({
    startChild, sendPrompt, stopChild, onTaskChange, isChildLive, createWorktree,
    removeWorktree: async () => {},
    getCapabilities: async () => ({
      providers: ['codex/original', 'antigravity/alternate'].map((key) => ({
        id: key.split('/')[0], name: key, models: [{ key, name: key, thinkingLevels: ['low', 'high'], fastModeSupported: false }],
      })),
    }),
    subscribeEvents(listener) { subscribers.add(listener); return () => subscribers.delete(listener) },
  })
  const { taskId } = await registry.delegate(parent, { ...assignment, isolation })
  const receipt: SpecialistRosterEntry = { id: 'call', agent: 'Reviewer', mission: 'Review', taskId, status: 'running' }
  const emit = (event: ApexEventEnvelope['event'], runtimeId = 'child-1') => {
    for (const listener of subscribers) listener({ runtimeId, event })
  }
  const request = { taskId, parentSessionFile: parent.threadFile }
  return { taskId, receipt, request, startChild, sendPrompt, stopChild, onTaskChange, emit, createWorktree, isChildLive }
}

it('checks the actual child runtime, never treating a missing runtime as proof of failure', async () => {
  const { taskId, receipt, request, isChildLive, stopChild } = await launch()
  expect(registry.check(taskId, parent.threadFile)).toEqual({ confirmed: true })
  isChildLive.mockReturnValue(false)
  expect(registry.check(taskId, parent.threadFile)).toEqual({ confirmed: false })
  expect(registry.reconcile(parent.threadFile, [receipt])).toMatchObject([{ nativeConfirmed: false, status: 'running' }])
  expect(registry.reconcile(parent.threadFile, [{ ...receipt, taskId: 'ntask_unknown' }])).toMatchObject([{ nativeConfirmed: false, status: 'running' }])
  await expect(registry.retry(request)).rejects.toThrow('failed or stopped')
  expect(stopChild).not.toHaveBeenCalled()
})

it('enforces parent scope and cancels exactly the selected child', async () => {
  const { taskId, request, stopChild, startChild, receipt } = await launch()
  const other = 'native://codex/other'
  expect(registry.check(taskId, other)).toEqual({ confirmed: false })
  await expect(registry.stop(taskId, other)).rejects.toThrow()
  expect(stopChild).not.toHaveBeenCalled()
  await registry.stop(taskId, parent.threadFile)
  expect(stopChild).toHaveBeenCalledExactlyOnceWith('child-1')
  expect(registry.reconcile(parent.threadFile, [receipt])).toMatchObject([{ status: 'stopped', nativeConfirmed: true }])
  await expect(registry.retry({ ...request, parentSessionFile: other })).rejects.toThrow()
  expect(startChild).toHaveBeenCalledTimes(1)
  const retry = await registry.retry(request)
  expect(retry.taskId).not.toEqual(taskId)
  expect(startChild).toHaveBeenLastCalledWith(expect.objectContaining({ cwd: '/repo', model: assignment.model, thinking: assignment.thinking }))
})

it('retries an isolated failure once, preserving role, prompt, thinking and parent while starting a fresh checkout', async () => {
  const { emit, request, taskId, receipt, sendPrompt, createWorktree, startChild, onTaskChange } = await launch('worktree')
  emit({ type: 'error', error: 'Quota exceeded' })
  expect(registry.reconcile(parent.threadFile, [receipt])).toMatchObject([{
    id: 'call', taskId, activity: 'Quota exceeded', status: 'error', lastActivityAt: expect.any(Number),
  }])
  const retry = registry.retry(request)
  await expect(registry.retry(request)).rejects.toThrow('failed or stopped')
  const next = await retry
  expect(createWorktree).toHaveBeenCalledTimes(2)
  expect(createWorktree).toHaveBeenLastCalledWith(parent.cwd, next.taskId)
  expect(startChild).toHaveBeenLastCalledWith(expect.objectContaining({
    cwd: '/repo/' + next.taskId, parentRuntimeId: 'parent', permissionMode: 'supervised',
    engine: parent.engine, model: assignment.model, thinking: assignment.thinking, threadFile: undefined,
  }))
  expect(sendPrompt).toHaveBeenLastCalledWith('child-2', 'Role: Reviewer\n\n' + assignment.task)
  expect(registry.reconcile(parent.threadFile, [receipt])).toMatchObject([
    { taskId, retriedBy: next.taskId, status: 'error' },
    { taskId: next.taskId, retryOf: taskId, status: 'running', sessionFile: 'native://codex/child-2' },
  ])
  expect(registry.reconcile('native://codex/other', [])).toEqual([])
  onTaskChange.mockClear()
  emit({ type: 'agent_end' }, 'child-2')
  await Promise.resolve()
  expect(onTaskChange).toHaveBeenCalledWith(parent.threadFile)
  expect(registry.status(next.taskId, parent)).toMatchObject({ status: 'completed' })
  await expect(registry.retry({ ...request, taskId: next.taskId })).rejects.toThrow('failed or stopped')
})

it('unlocks the original after a rejected override and supports a cross-engine retry', async () => {
  const { request, emit, receipt, startChild } = await launch()
  emit({ type: 'runtime_exit' })
  await expect(registry.retry({ ...request, modelOverride: 'codex/unknown' })).rejects.toThrow('Unknown model')
  expect(registry.reconcile(parent.threadFile, [receipt])).toHaveLength(1)
  await registry.retry({ ...request, modelOverride: 'antigravity/alternate', thinkingOverride: 'low' })
  expect(startChild).toHaveBeenLastCalledWith(expect.objectContaining({
    engine: 'antigravity-acp', model: 'antigravity/alternate', thinking: 'low', cwd: parent.cwd,
  }))
})

it('falls back to a supported thinking level when retrying with an alternate model that lacks the original effort', async () => {
  let count = 0
  const subscribers = new Set<(event: ApexEventEnvelope) => void>()
  const startChild = vi.fn(async ({ cwd }: { cwd: string }) => {
    const runtimeId = 'child-' + ++count
    return { runtimeId, sessionFile: 'native://codex/' + runtimeId, cwd, isStreaming: false, harness: 'native' as const }
  })
  registry = new NativeDelegationRegistry({
    startChild,
    sendPrompt: async () => ({ success: true }),
    stopChild: async () => {},
    getCapabilities: async () => ({
      providers: [
        { id: 'codex', name: 'Codex', models: [{ key: 'codex/original', name: 'Original', thinkingLevels: ['low', 'medium', 'high', 'xhigh'], fastModeSupported: false }] },
        { id: 'antigravity', name: 'Antigravity', models: [{ key: 'antigravity/alternate', name: 'Alternate', thinkingLevels: ['low', 'medium', 'high'], fastModeSupported: false }] },
      ],
    }),
    subscribeEvents(listener) { subscribers.add(listener); return () => subscribers.delete(listener) },
  })
  const { taskId } = await registry.delegate(parent, { task: 'Audit diff', role: 'Auditor', wait: false, model: 'codex/original', thinking: 'xhigh' })
  for (const listener of subscribers) listener({ runtimeId: 'child-1', event: { type: 'runtime_exit' } })
  await registry.retry({ taskId, parentSessionFile: parent.threadFile, modelOverride: 'antigravity/alternate' })
  expect(startChild).toHaveBeenLastCalledWith(expect.objectContaining({
    engine: 'antigravity-acp', model: 'antigravity/alternate', thinking: 'medium',
  }))
})

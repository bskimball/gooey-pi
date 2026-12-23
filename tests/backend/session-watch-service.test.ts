import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApexEventEnvelope, CoordinatorAlertEvent, RuntimeInfo, SessionRecord, TranscriptMessage } from 'apex-core/types/api'
import { SessionWatchService } from '../../apps/desktop/electron/main/collaboration/session-watch'
import { defaultSettings, JsonStateStore, type DesktopState } from '../../apps/desktop/electron/main/store'

const worker: SessionRecord = {
  id: '019f0000-0000-7000-8000-000000000001',
  filePath: resolve('worker.jsonl'),
  projectPath: 'work',
  title: 'Design',
  harness: 'pi',
  depth: 0,
  status: 'idle',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}
const other = { ...worker, id: '019f0000-0000-7000-8000-000000000002', filePath: resolve('other.jsonl'), projectPath: 'other', title: 'Review' }
const chief = { ...worker, id: 'chief', role: 'coordinator' as const, filePath: resolve('chief.jsonl') }
const targetSessionIds = [worker.id]
const services: SessionWatchService[] = []
afterEach(() => {
  for (const service of services.splice(0)) service.dispose()
  vi.useRealTimers()
})
function fixture(cooldownMs?: number) {
  vi.useFakeTimers()
  const state: DesktopState = {
    version: 4,
    projects: [],
    archivedSessions: [],
    dismissedProjectPaths: [],
    schedules: [],
    settings: defaultSettings(),
    globalCoordinatorSession: chief.filePath,
    spaces: [{ id: 'space', name: 'Space', objective: '', projectId: 'work', sessionIds: [], createdAt: worker.createdAt, updatedAt: worker.updatedAt, coordinatorSession: resolve('space.jsonl') }],
  }
  const catalog = [worker, other, chief, { ...worker, id: 'child', depth: 1 }]
  const runtimes: RuntimeInfo[] = catalog.map((s) => ({ runtimeId: s.id, sessionFile: s.filePath, isStreaming: false, cwd: s.projectPath, harness: 'pi' }))
  const dialogs: Record<string, unknown>[] = []
  const messages: TranscriptMessage[] = []
  const workerMessages: TranscriptMessage[] = []
  const listeners = new Set<(event: ApexEventEnvelope) => void>()
  const followUp = vi.fn(async (_path: unknown, _envelope: unknown, _intent: unknown) => true)
  const alerts: CoordinatorAlertEvent[] = []
  const service = new SessionWatchService({
    cooldownMs,
    store: { snapshot: () => structuredClone(state), update: async (mutator) => mutator(state), getProjects: () => [] },
    agents: {
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      list: () => runtimes,
      getForSession: (path) => runtimes.find((r) => r.sessionFile === path),
      sessionSnapshot: (id) => ({
        runtime: runtimes.find((r) => r.runtimeId === id)!,
        messages: id === chief.id ? messages : id === worker.id ? workerMessages : [],
        dialogs: id === worker.id ? dialogs : [],
        statuses: {},
        eventSequence: 0,
      }),
    },
    sessions: { list: async () => catalog, read: async () => [] },
    projects: { collaborationScope: async (projectId) => ({ projectId, folders: [] }) },
    coordinator: {
      followUp,
      open: async () => {
        throw new Error('Not available')
      },
      close: () => true,
    },
  })
  services.push(service)
  service.onAlert((alert) => alerts.push(alert))
  service.start()
  function emit(type: string, properties: Record<string, unknown> = {}, id = worker.id) {
    const runtime = runtimes.find((r) => r.runtimeId === id)!
    if (type === 'agent_start' || type === 'agent_end') runtime.isStreaming = type === 'agent_start'
    for (const listener of listeners) listener({ runtimeId: id, event: { type, ...properties } })
  }
  function answer() {
    messages.push(
      { id: 'u', role: 'user', parts: [{ type: 'text', text: String(followUp.mock.calls.at(-1)?.[1]) }] },
      { id: 'a', role: 'assistant', parts: [{ type: 'text', text: '**Design** finished. [Review](link) it. Third sentence.' }] },
    )
    emit('agent_end', {}, chief.id)
  }
  return { service, state, emit, answer, dialogs, alerts, followUp, runtimes, catalog, workerMessages }
}
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms)

describe('session watches', () => {
  it('claims a batch before asynchronous dispatch and ignores concurrent and late attempts', async () => {
    const { service, emit, followUp, answer, alerts } = fixture()
    await service.watch({ targetSessionIds })
    emit('agent_start')
    emit('agent_end')
    await tick(0)
    const [[id, batch]] = service['pending']
    const entries = batch.actor.getSnapshot().context.entries
    const retry = () => service['wake'](id, batch.scope, entries)
    await Promise.all([retry(), retry()])
    await tick(2000)
    expect(followUp).toHaveBeenCalledWith(chief.filePath, expect.stringContaining(id), 'queue')
    answer()
    await retry()
    expect(followUp).toHaveBeenCalledTimes(1)
    expect(alerts.map((alert) => alert.batchId)).toEqual([id])
  })
  it('keeps the freshest entry per watch and preserves an earlier urgent deadline', async () => {
    const { service, emit, followUp, answer, alerts } = fixture()
    await service.watch({ targetSessionIds, persistent: true })
    emit('agent_start')
    emit('extension_ui_request', { method: 'confirm', id: 'a', title: 'First', deadline: Date.now() + 5000 })
    await tick(200)
    emit('extension_ui_request', { method: 'confirm', id: 'b', title: 'Second' })
    await tick(0)
    expect(service['collecting'].get('global')?.getSnapshot().context.entries).toMatchObject([{ urgent: true, dialogTitle: 'Second' }])
    await tick(300)
    expect(followUp).toHaveBeenCalledTimes(1)
    expect(followUp.mock.calls[0][1]).not.toContain('First')
    answer()
    expect(alerts[0].items).toMatchObject([{ summary: 'Design needs your input: Second' }])
  })
  it('suppresses persistent turn storms per watch, but passes fresh evidence and dialogs', async () => {
    const { service, emit, followUp, workerMessages } = fixture()
    await service.watch({ targetSessionIds: [worker.id, other.id], persistent: true })
    const complete = (text: string) => {
      emit('agent_start')
      workerMessages.push({ id: String(workerMessages.length), role: 'assistant', parts: [{ type: 'text', text }] })
      emit('agent_end')
    }
    complete('initial')
    complete('latest')
    await tick(2000)
    expect(followUp.mock.calls[0][1]).toContain('latest')
    expect(followUp.mock.calls[0][1]).not.toContain('initial')
    for (let i = 0; i < 42; i++) complete('chatter ' + i)
    emit('agent_start', {}, other.id)
    emit('agent_end', {}, other.id)
    await tick(2000)
    expect(followUp).toHaveBeenCalledTimes(2)
    expect(followUp.mock.calls[1][1]).not.toContain(worker.id)
    // Cooldown expires and flushes the latest coalesced trailing-edge completion ('chatter 41') once.
    await tick(11_000)
    await tick(2000)
    expect(followUp).toHaveBeenCalledTimes(3)
    expect(followUp.mock.calls[2][1]).toContain('chatter 41')
    expect(followUp.mock.calls[2][1]).not.toContain('chatter 0')
    // Duplicate fingerprint inside the new cooldown window is suppressed.
    complete('chatter 41')
    await tick(2000)
    expect(followUp).toHaveBeenCalledTimes(3)
    // A new failure during cooldown is flushed at cooldown expiry, and urgent dialogs still bypass immediately.
    emit('agent_start')
    emit('error', { error: 'Offline' })
    await tick(13_000)
    await tick(2000)
    expect(followUp).toHaveBeenCalledTimes(4)
    expect(followUp.mock.calls[3][1]).toContain('Offline')
    emit('extension_ui_request', { method: 'confirm', id: 'urgent', title: 'Approve?', deadline: Date.now() + 5000 })
    await tick(500)
    expect(followUp).toHaveBeenCalledTimes(5)
    expect(followUp.mock.calls[4][1]).toContain('Approve?')
  })
  it('flushes trailing-edge failures after cooldown, delivers repeated errors after cooldown, and preserves dialogs alongside errors', async () => {
    const { service, emit, followUp } = fixture(3000)
    const fail = (error: string) => { emit('agent_start'); emit('error', { error }) }
    await service.watch({ targetSessionIds, persistent: true })
    fail('One')
    await tick(2000)
    expect(followUp).toHaveBeenCalledTimes(1)
    // Failure arriving inside cooldown is deferred and flushed once cooldown expires (without needing another event).
    fail('Two')
    await tick(999)
    expect(followUp).toHaveBeenCalledTimes(1)
    await tick(2001)
    expect(followUp).toHaveBeenCalledTimes(2)
    expect(followUp.mock.calls[1][1]).toContain('Two')
    // Same error message arriving AFTER cooldown on a later turn must still be delivered.
    await tick(3000)
    fail('Two')
    await tick(2000)
    expect(followUp).toHaveBeenCalledTimes(3)
    // An extension_error arriving in the same collecting batch must not overwrite a pending waiting_for_user dialog.
    await tick(3000)
    emit('extension_ui_request', { method: 'confirm', id: 'keep-dialog', title: 'Approve deploy?', deadline: Date.now() + 5000 })
    emit('extension_error', { error: 'Non-fatal warning' })
    await tick(500)
    expect(followUp).toHaveBeenCalledTimes(4)
    expect(followUp.mock.calls[3][1]).toContain('Approve deploy?')
    expect(followUp.mock.calls[3][1]).toContain('Non-fatal warning')
    // A completed -> failed -> completed recovery with matching completion fingerprint clears the stale deferred failure.
    await tick(3000)
    const finish = () => { emit('agent_start'); emit('agent_end') }
    finish()
    await tick(2000)
    expect(followUp).toHaveBeenCalledTimes(5)
    fail('Transient')
    finish()
    await tick(5000)
    expect(followUp).toHaveBeenCalledTimes(5)
  })
  it('captures idle and dialog baselines, deduplicates, and does not alert on a matching cursor', async () => {
    const { service, emit, dialogs, followUp } = fixture()
    const [first] = await service.watch({ targetSessionIds })
    await service.watch({ targetSessionIds, afterCursor: first.baselineCursor })
    expect(service.list()).toHaveLength(1)
    emit('agent_end')
    dialogs.push({ id: 'already-open', method: 'confirm' })
    await service.watch({ targetSessionIds })
    emit('extension_ui_request', dialogs[0])
    await tick(8000)
    expect(followUp).not.toHaveBeenCalled()
    expect(service.list()[0].lastDialogId).toBe('already-open')
  })
  it('keeps urgent dialog watches active, falls back once, and resolves only after work settles', async () => {
    const { service, emit, answer, dialogs, followUp, alerts, runtimes } = fixture()
    await service.watch({ targetSessionIds, note: 'Report progress' })
    emit('agent_start')
    const dialog = { method: 'confirm', id: 'permission', title: 'Approve migration', deadline: Date.now() + 30_000 }
    dialogs.push(dialog)
    emit('extension_ui_request', dialog)
    emit('extension_ui_request', dialog)
    await tick(499)
    expect(followUp).not.toHaveBeenCalled()
    await tick(1)
    expect(followUp).toHaveBeenCalledWith(chief.filePath, expect.stringContaining('Report progress'), 'queue')
    expect(service.list()[0]).toMatchObject({ state: 'watching', lastStatus: 'waiting' })
    await tick(5000)
    expect(alerts[0].digest).toBe('Design needs your input: Approve migration')
    answer()
    expect(alerts).toHaveLength(1)
    dialogs.length = 0
    emit('extension_ui_resolved')
    runtimes[0].isCompacting = true
    emit('agent_end')
    await tick(2500)
    expect(service.list()[0].lastStatus).toBe('running')
    runtimes[0].isCompacting = false
    emit('compaction_end')
    await tick(2000)
    expect(service.list()[0].state).toBe('resolved')
    answer()
    expect(alerts[1].digest).toBe('Design finished. Review it.')
    await tick(13_000)
    expect(service.list()).toEqual([])
    expect(alerts).toHaveLength(2)
  })
  it('batches a failure and completion, ignores unrelated Chief turns and re-arms on start', async () => {
    const { service, emit, answer, alerts, followUp } = fixture()
    await service.watch({ targetSessionIds: [worker.id, other.id] })
    emit('agent_start')
    emit('transport_error', { message: 'Offline' })
    emit('agent_end')
    emit('agent_start', {}, other.id)
    emit('agent_end', {}, other.id)
    await tick(2000)
    expect(followUp).toHaveBeenCalledTimes(1)
    expect(followUp.mock.calls[0][1]).toContain('Offline')
    expect(service.list()[0].state).toBe('triggered')
    emit('agent_end', {}, chief.id)
    expect(alerts).toHaveLength(0)
    answer()
    expect(alerts[0].items.map((item) => item.event)).toEqual(['failed', 'completed'])
    emit('agent_start')
    await tick(0)
    expect(service.list()[0].state).toBe('watching')
  })
  it('checks scope, revalidates before sending, and cancels pending alerts on reset', async () => {
    const { service, catalog, emit, alerts, followUp } = fixture()
    for (const id of [other.id, 'child', chief.id]) await expect(service.watch({ spaceId: 'space', targetSessionIds: [id] })).rejects.toThrow()
    await expect(service.watch({ targetSessionIds, events: ['bad'] })).rejects.toThrow()
    await service.watch({ spaceId: 'space', targetSessionIds })
    await service.watch({ targetSessionIds })
    emit('agent_start')
    emit('agent_end')
    await service.unwatch({ all: true })
    catalog[0] = { ...worker, projectPath: 'other' }
    await tick(8000)
    expect(alerts).toEqual([])
    expect(followUp).not.toHaveBeenCalled()
  })
  it('uses a changed cursor and keeps persistent watches active across turns', async () => {
    const { service, emit, alerts, followUp } = fixture()
    followUp.mockRejectedValue(new Error('Chief unavailable'))
    await service.watch({ targetSessionIds, persistent: true, afterCursor: 'a'.repeat(32) })
    await tick(2000)
    expect(alerts[0].digest).toBe('Design finished')
    emit('agent_start')
    emit('agent_end')
    await tick(2000)
    expect(alerts).toHaveLength(2)
    expect(service.list()[0].state).toBe('watching')
  })
  it('caps active watches per scope and admits replacements at the limit', async () => {
    const { service, catalog } = fixture()
    const peers = Array.from({ length: 32 }, (_, index) => ({ ...worker, id: `peer-${index}`, filePath: resolve(`peer-${index}.jsonl`) }))
    catalog.push(...peers)
    const ids = peers.map((peer) => peer.id)
    for (const group of [ids.slice(0, 16), ids.slice(16)]) await service.watch({ targetSessionIds: group })
    await service.watch({ targetSessionIds: [ids[0]], persistent: true })
    await expect(service.watch({ targetSessionIds })).rejects.toThrow('32')
    await service.watch({ targetSessionIds, spaceId: 'space' })
    expect(service.list()).toHaveLength(32)
    expect(service.list('space')).toHaveLength(1)
  })
  it('loads valid active watches but drops malformed and resolved entries on restart', async () => {
    const { service, state } = fixture()
    const [row] = await service.watch({ targetSessionIds })
    const directory = mkdtempSync(join(tmpdir(), 'watch-'))
    try {
      const path = join(directory, 'state.json')
      writeFileSync(path, JSON.stringify({ ...state, sessionWatches: [null, { ...row, events: ['oops'] }, row, { ...row, targetSessionId: other.id, state: 'resolved' }] }))
      const store = new JsonStateStore(path)
      await store.ready()
      expect(store.snapshot().sessionWatches).toEqual([row])
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_TRACKED_SESSIONS, MAX_WATCHED_WORKERS, SpecialistRegistry, rosterFromMessages, type SpecialistPush, type SpecialistWatchFactory } from '../../apps/desktop/electron/main/specialists'
import type { MessagePart, SessionChangeEvent, TranscriptMessage } from '../../apps/desktop/src/types/api'

const started = (id: string, agent: string, prompt: string, model?: string): MessagePart[] => [
  { type: 'toolCall', id: `start-${id}`, name: 'task_start', args: { agent, prompt, ...(model ? { model } : {}) } },
  { type: 'toolResult', name: 'task_start', text: `started ${id}`, details: { worker: { id, ...(model ? { model } : {}) } } },
]
const settled = (id: string): MessagePart[] => [
  { type: 'toolCall', name: 'task_wait', args: { id } },
  { type: 'toolResult', name: 'task_wait', text: 'lifecycle: settled\n--- result ---\nDone' },
]
const transcript = (parts: MessagePart[]): TranscriptMessage[] => [{ id: 'm', role: 'assistant', parts }]

function harness(initial: Record<string, MessagePart[]>) {
  const files = new Map(Object.entries(initial))
  const watchers: Array<{ path: string; fire(): void; closed: boolean }> = []
  const watchDirectory: SpecialistWatchFactory = (path, onChange) => {
    const entry = { path, fire: onChange, closed: false }
    watchers.push(entry)
    const watcher = { close: () => { entry.closed = true }, on: () => watcher }
    return watcher
  }
  const registry = new SpecialistRegistry({
    read: vi.fn(async (path: string) => transcript(files.get(path) ?? [])),
    requireSessionPath: async (path: string) => {
      if (!path.startsWith('/sessions/')) throw new TypeError('outside')
      return path
    },
    watchDirectory,
  })
  const pushes: SpecialistPush[] = []
  const send = (push: SpecialistPush) => { pushes.push(push) }
  return { registry, files, pushes, send, watchers, change: (filePath?: string) => registry.notifySessionChange({ filePath, harness: 'pi' } satisfies SessionChangeEvent) }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('specialist rosters', () => {
  it('summarizes the parent receipts without the worker transcripts', () => {
    const roster = rosterFromMessages(transcript([...started('task_1', 'scout', 'Map the repo'), ...started('task_2', 'oracle', 'Review the plan'), ...settled('task_2')]))
    expect(roster).toEqual([
      expect.objectContaining({ id: 'start-task_1', taskId: 'task_1', agent: 'scout', mission: 'Map the repo', status: 'running' }),
      expect.objectContaining({ id: 'start-task_2', taskId: 'task_2', agent: 'oracle', mission: 'Review the plan', status: 'done' }),
    ])
    expect(roster[0]).not.toHaveProperty('messages')
  })

  it('keeps opaque native session IDs case-sensitive on refresh and bypasses filesystem watchers', async () => {
    const watchDirectory = vi.fn()
    const registry = new SpecialistRegistry({
      read: async () => [],
      requireSessionPath: async (path) => path,
      reconcileNative: (parent) => [{ id: 'retry', agent: 'Reviewer', mission: parent, status: 'running', nativeConfirmed: true }],
      watchDirectory,
    })
    const upper = 'native://codex/Parent'
    const lower = 'native://codex/parent'
    const first = vi.fn()
    const second = vi.fn()
    await registry.track(1, first, [upper])
    await registry.track(2, second, [lower])
    await registry.refreshRoster(upper, true)
    expect(first).toHaveBeenCalledExactlyOnceWith({ channel: 'specialists:changed', payload: {
      filePath: upper, specialists: [expect.objectContaining({ mission: upper, nativeConfirmed: true })],
    } })
    expect(second).not.toHaveBeenCalled()
    expect(watchDirectory).not.toHaveBeenCalled()
    registry.dispose()
  })

  it('returns tracked rosters keyed by the requested path and skips unauthorized paths', async () => {
    const { registry, send } = harness({ '/sessions/a.jsonl': started('task_1', 'scout', 'Map') })
    const rosters = await registry.track(1, send, ['/sessions/a.jsonl', '/elsewhere/b.jsonl'])
    expect(Object.keys(rosters)).toEqual(['/sessions/a.jsonl'])
    expect(rosters['/sessions/a.jsonl']).toEqual([expect.objectContaining({ id: 'start-task_1', taskId: 'task_1', status: 'running' })])
  })

  it('pushes a tracked session only when its roster actually changes', async () => {
    const { registry, files, pushes, send, change } = harness({ '/sessions/a.jsonl': started('task_1', 'scout', 'Map') })
    await registry.track(1, send, ['/sessions/a.jsonl'])

    change('/sessions/a.jsonl')
    await vi.runAllTimersAsync()
    expect(pushes).toEqual([])

    files.set('/sessions/a.jsonl', [...started('task_1', 'scout', 'Map'), ...settled('task_1')])
    change('/sessions/a.jsonl')
    change('/sessions/a.jsonl')
    await vi.runAllTimersAsync()
    expect(pushes).toEqual([{ channel: 'specialists:changed', payload: { filePath: '/sessions/a.jsonl', specialists: [expect.objectContaining({ id: 'start-task_1', taskId: 'task_1', status: 'done' })] } }])
  })

  it('ignores untracked sessions and rechecks every tracked session on catalog-wide changes', async () => {
    const { registry, files, pushes, send, change } = harness({ '/sessions/a.jsonl': [], '/sessions/b.jsonl': [] })
    await registry.track(1, send, ['/sessions/a.jsonl'])
    files.set('/sessions/b.jsonl', started('task_9', 'scout', 'Elsewhere'))
    change('/sessions/b.jsonl')
    await vi.runAllTimersAsync()
    expect(pushes).toEqual([])

    files.set('/sessions/a.jsonl', started('task_1', 'scout', 'Map'))
    change(undefined)
    await vi.runAllTimersAsync()
    expect(pushes.map((push) => push.payload)).toEqual([{ filePath: '/sessions/a.jsonl', specialists: [expect.objectContaining({ id: 'start-task_1', taskId: 'task_1' })] }])
  })

  it('bounds tracked sessions and watched workers', async () => {
    const { registry, send } = harness({})
    await expect(registry.track(1, send, Array.from({ length: MAX_TRACKED_SESSIONS + 1 }, (_, index) => `/sessions/${index}.jsonl`))).rejects.toThrow(RangeError)
    await expect(registry.watchWorkers(1, send, Array.from({ length: MAX_WATCHED_WORKERS + 1 }, (_, index) => `/sessions/rpc-workers/${index}/worker.jsonl`))).rejects.toThrow(RangeError)
    await expect(registry.track(1, send, 'not-a-list')).rejects.toThrow(TypeError)
  })
})

describe('worker transcript watching', () => {
  it('watches the worker directory, debounces bursts, and stops when the window lets go', async () => {
    const { registry, pushes, send, watchers } = harness({})
    const worker = '/sessions/rpc-workers/abc/worker.jsonl'
    await registry.watchWorkers(1, send, [worker])
    expect(watchers.map((watcher) => watcher.path)).toEqual(['/sessions/rpc-workers/abc'])

    watchers[0]!.fire()
    watchers[0]!.fire()
    await vi.runAllTimersAsync()
    expect(pushes).toEqual([{ channel: 'specialists:worker-changed', payload: { workerFile: worker } }])

    await registry.watchWorkers(1, send, [])
    expect(watchers[0]!.closed).toBe(true)
    watchers[0]!.fire()
    await vi.runAllTimersAsync()
    expect(pushes).toHaveLength(1)
  })

  it('lets the newest replace call win when an older one resolves later', async () => {
    const { registry, send, watchers } = harness({})
    const first = registry.watchWorkers(1, send, ['/sessions/rpc-workers/one/worker.jsonl'])
    const second = registry.watchWorkers(1, send, [])
    await Promise.all([first, second])
    expect(watchers.filter((watcher) => !watcher.closed)).toEqual([])
  })

  it('reconciles live specialists with worker.json sidecars and pushes updates when a sidecar settles', async () => {
    const files = new Map<string, MessagePart[]>([
      ['/sessions/project/a.jsonl', [
        { type: 'toolCall', id: 'start-task_1', name: 'task_start', args: { agent: 'scout', prompt: 'Map' } },
        { type: 'toolResult', name: 'task_start', text: 'started task_1', details: { worker: { id: 'task_1', instanceId: 'inst-1', generation: 1 } } },
      ]],
    ])
    const sidecars = new Map<string, { instanceId: string; lifecycle: string; generation: number }>([
      ['/sessions/rpc-workers/inst-1', { instanceId: 'inst-1', lifecycle: 'running', generation: 1 }],
    ])
    const watchers: Array<{ path: string; fire(): void; closed: boolean }> = []
    const registry = new SpecialistRegistry({
      read: vi.fn(async (path: string) => transcript(files.get(path) ?? [])),
      requireSessionPath: async (path: string) => path,
      watchDirectory: (path, onChange) => {
        const entry = { path, fire: onChange, closed: false }
        watchers.push(entry)
        const watcher = { close: () => { entry.closed = true }, on: () => watcher }
        return watcher
      },
      readWorkerSidecar: async (workerDir) => {
        const normalized = workerDir.replace(/^[a-zA-Z]:/, '').replace(/\\/g, '/')
        return sidecars.get(normalized)
      },
    })
    const pushes: SpecialistPush[] = []
    const send = (push: SpecialistPush) => { pushes.push(push) }

    const initial = await registry.track(1, send, ['/sessions/project/a.jsonl'])
    expect(initial['/sessions/project/a.jsonl']).toEqual([
      expect.objectContaining({ id: 'worker:inst-1', taskId: 'task_1', status: 'running', generation: 1 }),
    ])
    expect(watchers).toHaveLength(1)
    expect(watchers[0]!.closed).toBe(false)

    // Worker finishes in background while parent transcript has not received async-task-settled yet.
    sidecars.set('/sessions/rpc-workers/inst-1', { instanceId: 'inst-1', lifecycle: 'settled', generation: 1 })
    watchers[0]!.fire()
    await vi.runAllTimersAsync()

    expect(pushes).toEqual([
      {
        channel: 'specialists:changed',
        payload: {
          filePath: '/sessions/project/a.jsonl',
          specialists: [expect.objectContaining({ id: 'worker:inst-1', taskId: 'task_1', status: 'done', generation: 1 })],
        },
      },
    ])
    // Once settled, the sidecar watcher is closed automatically.
    expect(watchers[0]!.closed).toBe(true)
  })

  it('marks stale running sidecars as stopped when the worker or parent process is dead', async () => {
    const files = new Map<string, MessagePart[]>([
      ['/sessions/project/a.jsonl', [
        { type: 'toolCall', id: 'start-task_1', name: 'task_start', args: { agent: 'artisan', prompt: 'Build UI' } },
        { type: 'toolResult', name: 'task_start', text: 'started task_1', details: { worker: { id: 'task_1', instanceId: 'dead-worker', generation: 1, activities: [{ tool: 'bash', summary: 'npm test', status: 'running' }] } } },
        { type: 'toolCall', id: 'start-task_2', name: 'task_start', args: { agent: 'scout', prompt: 'Inspect' } },
        { type: 'toolResult', name: 'task_start', text: 'started task_2', details: { worker: { id: 'task_2', instanceId: 'dead-parent', generation: 1 } } },
        { type: 'toolCall', id: 'start-task_3', name: 'task_start', args: { agent: 'oracle', prompt: 'Review' } },
        { type: 'toolResult', name: 'task_start', text: 'started task_3', details: { worker: { id: 'task_3', instanceId: 'live-worker', generation: 1 } } },
        { type: 'toolCall', id: 'start-task_4', name: 'task_start', args: { agent: 'machinist', prompt: 'Fix' } },
        { type: 'toolResult', name: 'task_start', text: 'started task_4', details: { worker: { id: 'task_4', instanceId: 'settled-worker', generation: 1 } } },
      ]],
    ])
    const sidecars = new Map([
      ['/sessions/rpc-workers/dead-worker', { instanceId: 'dead-worker', lifecycle: 'running', generation: 1, closed: false, pid: 1001, parentPid: 2000 }],
      ['/sessions/rpc-workers/dead-parent', { instanceId: 'dead-parent', lifecycle: 'running', generation: 1, closed: false, pid: 1002, parentPid: 2001 }],
      ['/sessions/rpc-workers/live-worker', { instanceId: 'live-worker', lifecycle: 'running', generation: 1, closed: false, pid: 1003, parentPid: 2000 }],
      ['/sessions/rpc-workers/settled-worker', { instanceId: 'settled-worker', lifecycle: 'settled', generation: 1, closed: false, pid: 1004, parentPid: 2001 }],
    ])
    const alivePids = new Set([1002, 1003, 2000])
    const watchers: Array<{ path: string; fire(): void; closed: boolean }> = []
    const registry = new SpecialistRegistry({
      read: vi.fn(async (path: string) => transcript(files.get(path) ?? [])),
      requireSessionPath: async (path: string) => path,
      watchDirectory: (path, onChange) => {
        const entry = { path, fire: onChange, closed: false }
        watchers.push(entry)
        const watcher = { close: () => { entry.closed = true }, on: () => watcher }
        return watcher
      },
      readWorkerSidecar: async (workerDir) => {
        const normalized = workerDir.replace(/^[a-zA-Z]:/, '').replace(/\\/g, '/')
        return sidecars.get(normalized)
      },
      isProcessAlive: (pid) => alivePids.has(pid),
    })

    const initial = await registry.track(1, () => undefined, ['/sessions/project/a.jsonl'])
    expect(initial['/sessions/project/a.jsonl']).toEqual([
      expect.objectContaining({ id: 'worker:dead-worker', taskId: 'task_1', status: 'stopped', generation: 1 }),
      expect.objectContaining({ id: 'worker:dead-parent', taskId: 'task_2', status: 'stopped', generation: 1 }),
      expect.objectContaining({ id: 'worker:live-worker', taskId: 'task_3', status: 'running', generation: 1 }),
      expect.objectContaining({ id: 'worker:settled-worker', taskId: 'task_4', status: 'done', generation: 1 }),
    ])
    expect(initial['/sessions/project/a.jsonl']![0]).not.toHaveProperty('activity')
    // Only the genuinely live worker gets a sidecar directory watcher.
    expect(watchers).toHaveLength(1)
    expect(watchers[0]!.path.replace(/^[a-zA-Z]:/, '').replace(/\\/g, '/')).toBe('/sessions/rpc-workers/live-worker')
  })

  it('releases a closed window and closes every watcher on dispose', async () => {
    const { registry, send, watchers } = harness({})
    await registry.watchWorkers(7, send, ['/sessions/rpc-workers/abc/worker.jsonl'])
    registry.release(7)
    expect(watchers[0]!.closed).toBe(true)
    await registry.watchWorkers(8, send, ['/sessions/rpc-workers/def/worker.jsonl'])
    registry.dispose()
    expect(watchers[1]!.closed).toBe(true)
  })
})

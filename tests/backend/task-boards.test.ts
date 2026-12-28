import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TaskBoards } from '../../apps/desktop/electron/main/task-boards'
import { ApexNativeMcpBridge } from '../../apps/desktop/electron/main/native-harnesses/mcp-bridge'
import { NativeHarnessManager } from '../../apps/desktop/electron/main/native-harnesses/manager'
import type { CodexAppServerClient, ThreadOptions } from '../../apps/desktop/electron/main/native-harnesses/codex-app-server'

let dir: string
let file: string
let db: TaskBoards
let boardId: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'task-boards-'))
  file = join(dir, 'boards.db')
  db = new TaskBoards(file)
  boardId = db.ensureBoard('session', 'one').id
})
afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})
const task = () => db.postItem({ boardId, kind: 'task', title: 'Review' })

it('serializes competing claims across independent SQLite connections', async () => {
  const itemId = task().id
  const gate = new SharedArrayBuffer(4)
  const workers = ['a', 'b'].map(
    (runtimeId) =>
      new Worker(
        `
    const {workerData:{modulePath,file,itemId,runtimeId,gate},parentPort}=require('node:worker_threads')
    const {TaskBoards}=require(modulePath)
    const db=new TaskBoards(file)
    const ready=new Int32Array(gate)
    if(Atomics.add(ready,0,1)===0) Atomics.wait(ready,0,1,3000)
    else Atomics.notify(ready,0)
    const result=db.claimTask({itemId,runtimeId})
    db.close()
    parentPort.postMessage(result)
  `,
        { eval: true, workerData: { modulePath: resolve('apps/desktop/electron/main/task-boards.ts'), file, itemId, runtimeId, gate } },
      ),
  )
  try {
    const results = await Promise.all(
      workers.map(
        (worker) =>
          new Promise<{ claimed: boolean; item: { claimedByRuntime: string } }>((ok, fail) => {
            worker.once('message', ok)
            worker.once('error', fail)
          }),
      ),
    )
    expect(results.filter((r) => r.claimed)).toHaveLength(1)
    expect(results[0].item.claimedByRuntime).toBe(results[1].item.claimedByRuntime)
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()))
  }
})

it.each(['stop', 'exit'])('releases only the exiting runtime on %s', async (mode) => {
  const runtime = { runtimeId: 'codex:p', sessionId: 'p', cwd: dir, isStreaming: false }
  const manager = new NativeHarnessManager({
    authorizeCwd: async (path) => path,
    sessionStorePath: join(dir, 'sessions.json'),
    mcpServices: { boards: db },
    codexClient: { startThread: async () => runtime, stopThread: async () => true, listRuntimes: () => [runtime], listThreads: async () => [], dispose: vi.fn() } as unknown as CodexAppServerClient,
  })
  try {
    const { runtimeId } = await manager.start({ cwd: dir, engine: 'codex-app-server' })
    db.claimTask({ itemId: task().id, runtimeId })
    db.claimTask({ itemId: task().id, runtimeId: 'other' })
    if (mode === 'stop') await manager.stop(runtimeId)
    else manager['forwardEvent']({ runtimeId, event: { type: 'runtime_exit', expected: false } })
    expect(db.getBoard(boardId).items).toMatchObject([
      { status: 'open', claimedByRuntime: null },
      { status: 'claimed', claimedByRuntime: 'other' },
    ])
  } finally {
    await manager.dispose()
  }
})

it('binds a delegated worker to its parent board and assigns its actual role', async () => {
  const runtimes = [
    { runtimeId: 'codex:p', sessionId: 'p', cwd: dir, isStreaming: false },
    { runtimeId: 'codex:c', sessionId: 'c', cwd: dir, isStreaming: true },
  ]
  const launches: ThreadOptions[] = []
  const manager = new NativeHarnessManager({
    authorizeCwd: async (path) => path,
    sessionStorePath: join(dir, 'sessions.json'),
    mcpServices: { boards: db },
    codexClient: {
      getActiveTurnId: () => 'turn',
      startThread: async (options: ThreadOptions) => runtimes[launches.push(options) - 1],
      stopThread: async () => true,
      listRuntimes: () => runtimes.slice(0, launches.length),
      listThreads: async () => [],
      sendCommand: async () => ({ success: true }),
      dispose: vi.fn(),
    } as unknown as CodexAppServerClient,
  })
  vi.spyOn(manager, 'nativeCatalog').mockResolvedValue({
    apexVersion: 'test',
    refreshedAt: '',
    providers: [{ id: 'codex', name: 'Codex', authMethod: 'external', configured: true, modelCount: 1, availableModelCount: 1, enabled: true }],
    models: [
      {
        provider: 'codex',
        id: 'test',
        name: 'Test',
        key: 'codex/test',
        reasoning: false,
        input: ['text'],
        contextWindow: 10000,
        maxTokens: 1000,
        availableThinkingLevels: [],
        fastModeSupported: false,
        available: true,
      },
    ],
  })
  const call = async (index: number, name: string, args: object) => {
    const apex = launches[index].mcpServers!.apex
    const response = await fetch(apex.url, {
      method: 'POST',
      headers: { authorization: apex.http_headers!.Authorization, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'tools/call', params: { name, arguments: args } }),
    })
    const { result } = await response.json()
    expect(result.isError, result.content[0].text).toBe(false)
    return JSON.parse(result.content[0].text)
  }
  try {
    await manager.start({ cwd: dir, engine: 'codex-app-server' })
    const { id: itemId } = await call(0, 'apex_board_post', { kind: 'task', title: 'Review' })
    await call(0, 'apex_delegate_task', { model: 'codex/test', task: 'Review', role: 'Code Reviewer', wait: false })
    expect(await call(1, 'apex_board_claim', { itemId })).toMatchObject({ claimed: true, item: { claimedByRuntime: 'codex:c', claimedByRole: 'Code Reviewer' } })
  } finally {
    await manager.dispose()
  }
})

it('recovers persisted claims after a restart without reopening completed work', () => {
  db.claimTask({ itemId: task().id, runtimeId: 'old', role: 'Builder' })
  db.updateItemStatus({ itemId: task().id, status: 'done' })
  db.close()
  db = new TaskBoards(file)
  const changed = vi.fn()
  db.onChanged(changed)
  expect(db.releaseAllStaleClaims()).toBe(1)
  expect(db.releaseAllStaleClaims()).toBe(0)
  expect(changed).toHaveBeenCalledOnce()
  expect(db.getBoard(boardId).items).toMatchObject([{ status: 'open', claimedByRole: null, claimedByRuntime: null }, { status: 'done' }])
})

it('normalizes names, limits content and capacity, and never claims a note', () => {
  const changed = vi.fn()
  const unsubscribe = db.onChanged(changed)
  expect(db.ensureBoard('session', 'one', ' DEFAULT ').id).toBe(boardId)
  expect(changed).not.toHaveBeenCalled()
  expect(() => db.ensureBoard('global', 'global', '../bad')).toThrow()
  const note = { boardId, kind: 'note' as const, title: 'a'.repeat(240), body: 'b'.repeat(8000) }
  expect(() => db.postItem({ ...note, title: note.title + 'c' })).toThrow()
  expect(() => db.postItem({ ...note, body: note.body + 'c' })).toThrow()
  const item = db.postItem(note)
  expect(db.claimTask({ itemId: item.id, runtimeId: 'other' }).claimed).toBe(false)
  expect(changed).toHaveBeenCalledOnce()
  unsubscribe()
  for (let i = 1; i < 500; i++) task()
  expect(task).toThrow(/500/)
  db.removeItem(item.id)
  const id = task().id
  expect(() => db.updateItemStatus({ itemId: id, status: 'blocked', body: note.body + 'c' })).toThrow()
  expect(db.updateItemStatus({ itemId: id, status: 'blocked' }).status).toBe('blocked')
  expect(db.getBoard(boardId).items).toHaveLength(500)
})

it('shares MCP boards with children while enforcing tenant scope, claim ownership and schemas', async () => {
  const bridge = new ApexNativeMcpBridge({ boards: db })
  await bridge.start()
  const tenant = (runtimeId: string, child = false) => {
    const { url, token } = bridge.registerTenant({
      engine: 'codex-app-server',
      runtimeId,
      cwd: child ? '/checkout' : '/project',
      sessionKey: runtimeId,
      isChild: child,
      boardParent: child ? { cwd: '/project', sessionKey: 'one', role: 'Reviewer' } : undefined,
    })
    return async (name: string, args = {}) => {
      const response = await fetch(url, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ id: 1, jsonrpc: '2.0', method: 'tools/call', params: { name: 'apex_board_' + name, arguments: args } }),
      })
      const { result, error } = await response.json()
      if (error || result.isError) throw new Error(error?.message ?? result.content[0].text)
      return JSON.parse(result.content[0].text)
    }
  }
  try {
    const parent = tenant('one'),
      child = tenant('worker', true),
      outside = tenant('two')
    const { id: itemId } = await parent('post', { kind: 'task', title: 'Review' })
    await parent('post', { kind: 'note', title: 'Context', scope: 'project' })
    await child('post', { kind: 'note', title: 'Global', scope: 'global' })
    expect((await child('list')).boards).toHaveLength(3)
    expect((await outside('list')).boards).toHaveLength(2)
    await expect(outside('claim', { itemId })).rejects.toThrow(/Unknown/)
    await expect(child('claim', { itemId, runtimeId: 'spoof' })).rejects.toThrow(/Invalid/)
    expect(await child('claim', { itemId })).toMatchObject({ claimed: true, item: { claimedByRuntime: 'worker', claimedByRole: 'Reviewer' } })
    expect(await parent('claim', { itemId })).toMatchObject({ claimed: false })
    await expect(parent('release', { itemId })).rejects.toThrow(/another runtime/)
    await expect(parent('update', { itemId, status: 'done' })).rejects.toThrow(/another runtime/)
    expect(await child('release', { itemId })).toMatchObject({ status: 'open' })
    await parent('claim', { itemId })
    expect(await parent('update', { itemId, status: 'done', body: 'Reviewed' })).toMatchObject({ status: 'done', body: 'Reviewed', claimedByRuntime: null })
    for (let i = 0; i < 10; i++) db.postItem({ boardId, kind: 'note', title: 'Long note', body: 'x'.repeat(8000) })
    const first = await child('list', { scope: 'session' })
    expect(first.nextOffset).toBeGreaterThan(0)
    const rest = await child('list', { scope: 'session', offset: first.nextOffset })
    expect([...first.boards[0].items, ...rest.boards[0].items]).toEqual(db.getBoard(boardId).items)
  } finally {
    await bridge.close()
  }
})

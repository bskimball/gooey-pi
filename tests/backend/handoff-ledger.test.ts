import { mkdtemp, readFile, readdir, rm, stat, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HandoffEndpoint, HandoffRecord } from 'apex-core/types/api'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoffLedger } from '../../apps/desktop/electron/main/collaboration/handoff-ledger'

const source: HandoffEndpoint = { sessionId: '019f0000-0000-7000-8000-000000000001', projectId: 'app', projectName: 'App', title: 'Planner', kind: 'session' }
const chief: HandoffEndpoint = { sessionId: '019f0000-0000-7000-8000-000000000002', projectId: 'api', projectName: 'API', title: 'Chief', kind: 'chief' }
const worker: HandoffEndpoint = { ...chief, sessionId: '019f0000-0000-7000-8000-000000000003', title: 'Implementer', kind: 'session' }
const brief = { assignment: 'Review the change', context: 'Only the schema', due: 'Friday' }
const delivered = async () => 'delivered' as const
let root: string
let path: string
let ledger: HandoffLedger
const changed = vi.fn()

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'apex-handoffs-'))
  path = join(root, 'private', 'ledger.json')
  changed.mockClear()
  ledger = new HandoffLedger(path, changed)
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('HandoffLedger', () => {
  it('persists only approved fields, replaces the brief on revision and keeps newest proposals first', async () => {
    const injected = { ...brief, id: 'fake', source: worker, status: 'ready', reply: 'secret', transcript: 'secret' }
    const proposal = await ledger.propose(source, chief, injected, 'queue')
    expect(proposal).toMatchObject({ source, status: 'proposed', ...brief })
    expect(await readFile(path, 'utf8')).not.toContain('secret')
    const edited = await ledger.revise(proposal.id, worker, { assignment: 'Review the API' }, 'steer')
    expect(edited).toMatchObject({ id: proposal.id, source, target: worker, intent: 'steer', assignment: 'Review the API' })
    const second = await ledger.propose(source, worker, brief, 'queue')
    const reopened = new HandoffLedger(path, changed)
    expect(await reopened.list()).toEqual([second, edited])
    expect(await reopened.get(edited.id)).not.toHaveProperty('context')
    expect(await reopened.get(edited.id)).not.toHaveProperty('due')
    expect(changed).toHaveBeenCalledTimes(3)
    expect(await readdir(join(root, 'private'))).toEqual(['ledger.json'])
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600)
    await reopened.close(proposal.id)
    await expect(ledger.send(proposal.id, delivered)).rejects.toThrow()
    await expect(ledger.revise(proposal.id, worker, brief, 'queue')).rejects.toThrow()
  })

  it('requires a real source and resolves virtual Chief proposals before dispatch', async () => {
    const virtual: HandoffEndpoint = { sessionId: 'chief', projectId: 'global', projectName: 'Activity', title: 'Chief of Staff', kind: 'chief' }
    await expect(ledger.propose(virtual, worker, brief, 'queue')).rejects.toThrow()
    await expect(ledger.propose(source, { ...worker, sessionId: '../invalid' }, brief, 'queue')).rejects.toThrow()
    const proposal = await ledger.propose(source, virtual, brief, 'queue')
    const deliver = vi.fn(delivered)
    await expect(ledger.send(proposal.id, deliver)).rejects.toThrow('Resolve the Chief')
    expect(deliver).not.toHaveBeenCalled()
    await ledger.revise(proposal.id, chief, brief, 'queue')
    expect(await ledger.send(proposal.id, deliver)).toMatchObject({ status: 'delivered', target: chief })
  })

  it('serializes same-file writers, persists the claim first and locks only the busy card', async () => {
    const other = new HandoffLedger(path, changed)
    const [first, second] = await Promise.all([ledger.propose(source, chief, brief, 'queue'), other.propose(source, worker, brief, 'queue')])
    const again = vi.fn(delivered)
    const deliver = vi.fn(async (record: HandoffRecord) => {
      expect(await readFile(path, 'utf8')).toContain('"status":"sending"')
      expect((await other.get(first.id)).status).toBe('sending')
      await expect(other.send(first.id, again)).rejects.toThrow()
      await expect(other.close(first.id)).rejects.toThrow()
      await expect(other.update(first.id, chief.sessionId, 'working')).rejects.toThrow()
      await expect(other.revise(first.id, worker, brief, 'steer')).rejects.toThrow()
      await other.send(second.id, delivered)
      record.target.sessionId = 'different'
      return 'queued' as const
    })
    expect(await ledger.send(first.id, deliver)).toMatchObject({ status: 'queued', target: chief })
    expect(deliver).toHaveBeenCalledTimes(1)
    expect(again).not.toHaveBeenCalled()
    expect((await ledger.list()).map((row) => row.status)).toEqual(['delivered', 'queued'])
  })

  it('allows only the actual receiving Chief to route work and rechecks the parent at approval', async () => {
    const parent = await ledger.propose(source, chief, brief, 'queue')
    const route = (actor: HandoffEndpoint) => ledger.propose(actor, worker, brief, 'queue', parent.id)
    await expect(route(chief)).rejects.toThrow()
    await ledger.send(parent.id, delivered)
    await expect(route({ ...chief, sessionId: source.sessionId })).rejects.toThrow()
    await expect(route({ ...chief, projectId: 'app' })).rejects.toThrow()
    await expect(route({ ...chief, kind: 'session' })).rejects.toThrow()
    const child = await route(chief)
    expect(child).toMatchObject({ parentId: parent.id, source: chief, target: worker, status: 'proposed' })
    await ledger.close(parent.id)
    await expect(route(chief)).rejects.toThrow()
    await expect(ledger.send(child.id, delivered)).rejects.toThrow()
    const direct = await ledger.propose(source, worker, brief, 'queue')
    await ledger.send(direct.id, delivered)
    await expect(ledger.propose({ ...worker, kind: 'chief' }, chief, brief, 'queue', direct.id)).rejects.toThrow()
  })

  it('scopes progress to the recipient, requires a reply and forwards only once on explicit approval', async () => {
    const { id } = await ledger.propose(source, worker, brief, 'queue')
    const forward = vi.fn(async (record: HandoffRecord) => {
      expect(record).toMatchObject({ source, target: worker, reply: 'Reviewed', status: 'sending' })
      await expect(ledger.close(id)).rejects.toThrow()
      await expect(ledger.update(id, worker.sessionId, 'ready', 'substitution')).rejects.toThrow()
    })
    await expect(ledger.update(id, worker.sessionId, 'working')).rejects.toThrow()
    await ledger.send(id, async () => 'queued')
    await expect(ledger.update(id, source.sessionId, 'ready', 'forged')).rejects.toThrow('Handoff not found')
    await expect(ledger.update(id, worker.sessionId, 'ready', '   ')).rejects.toThrow()
    await expect(ledger.update(id, worker.sessionId, 'needs_user')).rejects.toThrow()
    await ledger.update(id, worker.sessionId, 'working')
    await ledger.update(id, worker.sessionId, 'needs_user', 'Which branch?')
    await expect(ledger.returnReply(id, forward)).rejects.toThrow()
    await ledger.update(id, worker.sessionId, 'ready', 'Reviewed')
    expect(forward).not.toHaveBeenCalled()
    const results = await Promise.allSettled([ledger.returnReply(id, forward), ledger.returnReply(id, forward)])
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected'])
    expect(await new HandoffLedger(path, changed).get(id)).toMatchObject({ status: 'ready', returnedAt: expect.any(String), reply: 'Reviewed' })
    await expect(ledger.returnReply(id, forward)).rejects.toThrow()
    await expect(ledger.update(id, worker.sessionId, 'working')).rejects.toThrow()
    expect(forward).toHaveBeenCalledTimes(1)
    expect((await ledger.close(id)).status).toBe('closed')
  })

  it('claims only linked Chief replies for automatic delivery and leaves a deferred reply available for manual return', async () => {
    const parent = await ledger.propose(source, chief, brief, 'queue')
    await ledger.send(parent.id, delivered)
    const child = await ledger.propose(chief, worker, brief, 'queue', parent.id)
    await ledger.send(child.id, delivered)
    await ledger.update(child.id, worker.sessionId, 'ready', 'Draft')
    const deliver = vi.fn(async (_row: HandoffRecord) => {
      throw new Error('Waiting for a decision')
    })
    await ledger.tryAutoReturnReply(child.id, deliver)
    expect(deliver).toHaveBeenCalledWith(expect.objectContaining({ status: 'sending', reply: 'Draft' }))
    const persisted = await new HandoffLedger(path, changed).get(child.id)
    expect(persisted).toMatchObject({ status: 'ready', reply: 'Draft' })
    expect(persisted).not.toHaveProperty('returnedAt')
    expect(persisted).not.toHaveProperty('error')
    await expect(ledger.update(parent.id, chief.sessionId, 'ready', 'Done')).rejects.toThrow(/child results/)
    expect(await ledger.returnReply(child.id, async () => {})).toMatchObject({ returnedAt: expect.any(String) })
    await ledger.update(parent.id, chief.sessionId, 'ready', 'Done')
    await expect(ledger.tryAutoReturnReply(parent.id, deliver)).rejects.toThrow(/linked Chief/)
    expect(deliver).toHaveBeenCalledTimes(1)
  })

  it('records a safe failure in either direction without enabling a retry', async () => {
    const first = await ledger.propose(source, worker, brief, 'queue')
    const second = await ledger.propose(source, worker, brief, 'queue')
    const fail = vi.fn(async () => {
      throw new Error('sensitive runtime detail')
    })
    expect(await ledger.send(first.id, fail)).toMatchObject({ status: 'failed', error: expect.any(String) })
    await expect(ledger.send(first.id, fail)).rejects.toThrow()
    await ledger.send(second.id, delivered)
    await ledger.update(second.id, worker.sessionId, 'ready', 'Done')
    expect(await ledger.returnReply(second.id, fail)).toMatchObject({ status: 'failed', reply: 'Done' })
    await expect(ledger.returnReply(second.id, fail)).rejects.toThrow()
    expect(fail).toHaveBeenCalledTimes(2)
    expect(await readFile(path, 'utf8')).not.toContain('sensitive runtime detail')
    expect(await ledger.get(second.id)).not.toHaveProperty('returnedAt')
  })

  it('recovers a persisted in-flight attempt as failed without redelivery after restart', async () => {
    const { id } = await ledger.propose(source, chief, brief, 'queue')
    const snapshot = join(root, 'crash.json')
    await ledger.send(id, async () => {
      await writeFile(snapshot, await readFile(path))
      return 'delivered'
    })
    const reopened = new HandoffLedger(snapshot, changed)
    const deliver = vi.fn(delivered)
    await expect(reopened.send(id, deliver)).rejects.toThrow()
    expect(await reopened.get(id)).toMatchObject({ status: 'failed', error: expect.stringContaining('interrupted') })
    expect(await readFile(snapshot, 'utf8')).not.toContain('"sending"')
    expect(deliver).not.toHaveBeenCalled()
  })

  it('rejects damaged, incompatible and oversized files even after a successful read', async () => {
    const row = await ledger.propose(source, chief, brief, 'queue')
    const deliver = vi.fn(delivered)
    for (const data of [
      '{',
      JSON.stringify({ version: 2, records: [] }),
      JSON.stringify({ version: 1, records: [row, row] }),
      JSON.stringify({ version: 1, records: [{ ...row, status: 'ready' }] }),
      JSON.stringify({ version: 1, records: [{ ...row, source: { ...source, sessionId: 1 } }] }),
      JSON.stringify({ version: 1, records: [{ ...row, unexpected: true }] }),
    ]) {
      await writeFile(path, data)
      await expect(ledger.list()).rejects.toThrow()
      await expect(ledger.send(row.id, deliver)).rejects.toThrow()
      await expect(ledger.propose(source, worker, brief, 'queue')).rejects.toThrow()
      expect(await readFile(path, 'utf8')).toBe(data)
    }
    await truncate(path, 9 * 1024 * 1024)
    await expect(ledger.propose(source, worker, brief, 'queue')).rejects.toThrow('size limit')
    expect((await stat(path)).size).toBe(9 * 1024 * 1024)
    expect(deliver).not.toHaveBeenCalled()
    expect(changed).toHaveBeenCalledTimes(1)
  })
})

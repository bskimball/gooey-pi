import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { configureGooeyPiAgentMessageSigning, parseGooeyPiAgentMessage } from 'apex-core/collaboration/message-envelope'
import type { RuntimeInfo, SessionRecord } from 'apex-core/types/api'
import { HandoffService } from '../../apps/desktop/electron/main/collaboration/handoffs'

const roots: string[] = []
configureGooeyPiAgentMessageSigning(Buffer.alloc(32, 11))
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'apex-handoff-service-'))
  roots.push(root)
  function record(id: string, projectPath: string): SessionRecord {
    return { id, harness: 'pi', projectPath, filePath: join(root, id + '.jsonl'), title: id, depth: 0, status: 'idle', createdAt: '', updatedAt: '' }
  }
  const work = record('work-source', 'work')
  const target = record('forecast', 'finance')
  const chief: SessionRecord = { ...record('chief-session', 'work'), role: 'coordinator' }
  const sessions = [
    work,
    target,
    record('other', 'finance'),
    { ...record('archived', 'finance'), archived: true },
    { ...record('depth', 'finance'), depth: 1 },
    record('excluded', 'disabled'),
    { ...record('space', 'finance'), role: 'coordinator' as const },
  ]
  let globalPath: string | undefined
  const projects = ['work', 'finance']
  const runtimes = new Map<string, RuntimeInfo>()
  const waiting = new Set<string>()
  function attach(session: SessionRecord, busy = false) {
    const runtime: RuntimeInfo = { runtimeId: session.id, sessionFile: session.filePath, sessionId: session.id, cwd: session.projectPath, harness: 'pi', isStreaming: busy }
    runtimes.set(session.filePath, runtime)
    return runtime
  }
  const command = vi.fn(async (_id: unknown, _input: unknown) => ({ success: true }))
  const release = vi.fn()
  const start = vi.fn(async (args: unknown) => {
    if (!args || typeof args !== 'object' || !('sessionPath' in args)) throw new Error('Missing path')
    return attach(sessions.find((s) => s.filePath === args.sessionPath)!)
  })
  const open = vi.fn(async () => {
    globalPath = chief.filePath
    sessions.push(chief)
    return { session: chief, attachmentId: 'lease', eventSequence: 0, messages: [], pendingDialogs: [], runtime: attach(chief) }
  })
  const service = new HandoffService({
    filePath: join(root, 'handoffs.json'),
    grants: () => projects.map((id) => ({ id, name: id })),
    globalPath: () => globalPath,
    projects: { collaborationScope: async (cwd) => ({ projectId: cwd, folders: [cwd] }) },
    sessions: { list: async () => sessions },
    agents: {
      getForSession: (path) => runtimes.get(path),
      start,
      command,
      pinAttachment: () => release,
      sessionSnapshot: (id) => ({
        runtime: [...runtimes.values()].find((r) => r.runtimeId === id)!,
        eventSequence: 1,
        messages: [],
        statuses: {},
        dialogs: waiting.has(id) ? [{ method: 'confirm' }] : [],
      }),
    },
    coordinator: { open, close: () => true },
  })
  const review = async (source: SessionRecord, targetSessionId: string) => {
    const candidate = (await service.destinations(source.id)).find((item) => item.sessionId === targetSessionId)
    if (!candidate) throw new Error('Unlisted fixture destination')
    return { targetSessionId, assignment: 'Check totals', intent: 'queue', reviewToken: candidate.reviewToken }
  }
  const update = (actor: SessionRecord, id: string, reply: string) => service.agentAction(actor, 'handoff_update', { handoff_id: id, status: 'ready', reply }, async () => {})
  return { service, sessions, chief, target, work, command, open, start, attach, release, waiting, projects, review, update }
}

it('requires a current review, ignores injected fields and routes a signed brief once', async () => {
  const f = await fixture()
  const list = await f.service.destinations(f.work.id)
  expect(list.map((d) => d.sessionId)).toEqual(['chief', 'forecast', 'other'])
  expect(f.start).not.toHaveBeenCalled()
  expect(f.open).not.toHaveBeenCalled()
  const draft = { ...(await f.review(f.work, f.target.id)), context: 'Only this context', transcript: 'Private email', source: f.chief }
  const result = await f.service.send(f.work.id, draft, undefined, vi.fn())
  expect(result.status).toBe('delivered')
  expect(f.command).toHaveBeenCalledTimes(1)
  expect(f.start).toHaveBeenCalledWith({ cwd: 'finance', sessionPath: f.target.filePath })
  expect(f.release).toHaveBeenCalledTimes(1)
  const sent = f.command.mock.calls[0]![1]
  if (!sent || typeof sent !== 'object' || !('message' in sent) || typeof sent.message !== 'string') throw new Error('Expected a signed brief')
  expect(sent.message).not.toContain('Private email')
  expect(sent.message).toContain('Only this context')
  expect(sent.message).toContain('"reply_with":"gooeypi_handoff_update"')
  expect(parseGooeyPiAgentMessage(sent.message)?.fromSessionId).toBe(f.work.id)
  expect(parseGooeyPiAgentMessage(sent.message.replace(result.id, 'fake-id'))).toBeUndefined()
  await expect(f.service.send(f.work.id, draft, undefined, vi.fn())).rejects.toThrow(/expired/)
  await expect(f.update(f.sessions[2]!, result.id, 'spoof')).rejects.toThrow()
  await f.update(f.target, result.id, 'Verified')
  expect(f.command).toHaveBeenCalledTimes(1)
  await f.service.returnReply(result.id, vi.fn())
  expect(f.command).toHaveBeenLastCalledWith(f.work.id, expect.objectContaining({ type: 'attached_prompt', intent: 'queue', message: expect.stringContaining('Verified') }))
  await expect(f.service.returnReply(result.id, vi.fn())).rejects.toThrow()
})

it('refuses ambiguous IDs, waiting sessions, switched projects and revoked grants after wake', async () => {
  const f = await fixture()
  const draft = await f.review(f.work, f.target.id)
  f.target.projectPath = 'work'
  await expect(f.service.send(f.work.id, draft, undefined, vi.fn())).rejects.toThrow(/no longer available/)
  f.target.projectPath = 'finance'
  f.sessions.push({ ...f.target, filePath: 'duplicate.jsonl' })
  expect((await f.service.destinations(f.work.id)).some((s) => s.sessionId === f.target.id)).toBe(false)
  f.sessions.pop()
  f.attach(f.target, true)
  f.waiting.add(f.target.id)
  await expect(f.service.send(f.work.id, await f.review(f.work, f.target.id), undefined, vi.fn())).rejects.toThrow(/pending decision/)
  f.start.mockImplementationOnce(async () => {
    f.projects.pop()
    return f.attach(f.sessions[2]!)
  })
  const failed = await f.service.send(f.work.id, await f.review(f.work, 'other'), undefined, vi.fn())
  expect(failed.status).toBe('failed')
  expect(f.command).not.toHaveBeenCalled()
  expect(await f.service.list()).toEqual([])
})

it('queues by default, permits explicit steering, and keeps the ordinary agent out of the cross-project picker', async () => {
  const f = await fixture()
  f.attach(f.target, true)
  expect((await f.service.send(f.work.id, await f.review(f.work, f.target.id), undefined, vi.fn())).status).toBe('queued')
  expect(f.command).toHaveBeenLastCalledWith('forecast', expect.objectContaining({ intent: 'queue' }))
  await f.service.send(f.work.id, { ...(await f.review(f.work, f.target.id)), intent: 'steer' }, undefined, vi.fn())
  expect(f.command).toHaveBeenLastCalledWith('forecast', expect.objectContaining({ intent: 'steer' }))
  await expect(f.service.agentAction(f.work, 'handoff_propose', { assignment: 'no', target_session_id: f.target.id }, async () => {})).rejects.toThrow(/desktop review/)
  const history = await f.service.agentAction(f.sessions[2]!, 'handoff_list', {}, async () => {})
  expect(history).toMatchObject({ total: 0, items: [] })
})

it('supports Chief triage without waking or dispatching on a proposal, and requires separate route and reply approvals', async () => {
  const f = await fixture()
  const verify = async () => {}
  await f.service.agentAction(f.work, 'handoff_propose', { assignment: 'Draft only' }, verify)
  const proposal = (await f.service.list())[0]!
  expect(proposal.target.sessionId).toBe('chief')
  expect(f.open).not.toHaveBeenCalled()
  const parent = await f.service.send(f.work.id, await f.review(f.work, 'chief'), proposal.id, verify)
  expect(f.open).toHaveBeenCalledTimes(1)
  expect(await f.service.coordinating(f.chief.id)).toBe(true)
  await f.service.agentAction(f.chief, 'handoff_propose', { parent_id: parent.id, target_session_id: f.target.id, assignment: 'Verify forecast' }, verify)
  const child = (await f.service.list())[0]!
  expect(child).toMatchObject({ parentId: parent.id, status: 'proposed' })
  expect(f.command).toHaveBeenCalledTimes(1)
  expect(await f.service.agentAction(f.target, 'handoff_list', {}, verify)).toMatchObject({ total: 0 })
  await expect(f.update(f.chief, parent.id, 'Premature')).rejects.toThrow(/reviewed results/)
  await f.service.send(f.chief.id, await f.review(f.chief, f.target.id), child.id, verify)
  await f.update(f.target, child.id, 'Approved numbers')
  const summary = await f.service.agentAction(f.chief, 'handoff_list', {}, verify)
  expect(JSON.stringify(summary)).not.toContain('Approved numbers')
  await f.service.returnReply(child.id, verify)
  expect(f.command).toHaveBeenLastCalledWith(f.chief.id, expect.objectContaining({ message: expect.stringContaining(parent.id) }))
  await f.update(f.chief, parent.id, 'Consolidated report')
  expect(await f.service.coordinating(f.chief.id)).toBe(false)
  await f.service.returnReply(parent.id, verify)
  expect(f.command).toHaveBeenLastCalledWith(f.work.id, expect.objectContaining({ message: expect.stringContaining('Consolidated report') }))
})

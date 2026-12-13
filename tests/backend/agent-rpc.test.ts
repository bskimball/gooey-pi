import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentRpcManager, PI_RPC_ADAPTER } from '../../apps/desktop/electron/main/agent-rpc'
import { validateRpcCommand } from '../../apps/desktop/electron/main/agent-rpc/command-schema'
import { MAX_RPC_WRITE_FRAME_BYTES, rpcRequestFrameBytes } from '../../apps/desktop/electron/main/agent-rpc/limits'
import { RpcRuntime } from '../../apps/desktop/electron/main/agent-rpc/runtime'
import { createRuntimeActivityActor, streamingActivity } from '../../apps/desktop/electron/main/agent-rpc/runtimeActivityMachine'
import { createDesktopLinkPeerLifecycle } from '../../apps/desktop/electron/main/desktopLinkPeerMachine'
import { FramedRpcTransport } from '../../apps/desktop/electron/main/agent-rpc/transport'
import type { RpcObject } from '../../apps/desktop/electron/main/agent-rpc/types'
import type { ProviderCatalog } from '../../apps/desktop/electron/main/agent-rpc'
import { RepositoryUseGate } from '../../apps/desktop/electron/main/repository-use-gate'
import type { RuntimeInfo } from '../../apps/desktop/src/types/api'
import { waitUntil } from '../helpers/wait'
import { acquireRuntimeSession } from 'apex-core/sessions/runtime-owners'
import { connectDesktopSessionInDirectory, DesktopLinkPeer } from 'apex-core/sessions/desktop-link'
import { DesktopLinkServer } from '../../apps/desktop/electron/main/desktop-link'
import { SessionHandoff } from '../../apps/desktop/electron/main/session-handoff'
import { connect } from 'node:net'

const dirs: string[] = []
const managers: AgentRpcManager[] = []

afterEach(async () => {
  await Promise.all(managers.splice(0).map((manager) => manager.stopAll()))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('agent RPC exit details', () => {
  const writeExitingAgent = (body: string): { cwd: string; executable: string } => {
    const cwd = mkdtempSync(join(tmpdir(), 'apex-rpc-exit-'))
    dirs.push(cwd)
    const executable = join(cwd, 'exit-agent.cjs')
    writeFileSync(executable, `#!/usr/bin/env node
${body}
`)
    chmodSync(executable, 0o755)
    return { cwd, executable }
  }

  it('includes a sanitized stderr tail when the agent exits before any frame', async () => {
    const fake = writeExitingAgent(`process.stderr.write('Error: Tool "session_list" from extension "pi-session-search" conflicts with extension "apex-collaboration"')
process.exit(1)`)
    const runtime = new RpcRuntime(process.execPath, [fake.executable], fake.cwd, () => undefined, () => undefined)
    try {
      await expect(runtime.handshake()).rejects.toThrow(/RPC exited \(1\): Error: Tool "session_list"/)
    } finally {
      await runtime.stop()
    }
  })

  it('redacts secrets and bounds the early exit message', async () => {
    const fake = writeExitingAgent(`process.stderr.write('\\u001b[31mtoken ghp_' + 'a'.repeat(40) + ' leaked\\u001b[0m\\n' + 'x'.repeat(5000) + '\\n' + 'final line ' + 'B'.repeat(300))
process.exit(1)`)
    const runtime = new RpcRuntime(process.execPath, [fake.executable], fake.cwd, () => undefined, () => undefined)
    try {
      await expect(runtime.handshake()).rejects.toSatisfy((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        return !message.includes('ghp_a') && !message.includes('\u001b') && message.length < 400
      })
    } finally {
      await runtime.stop()
    }
  })

  it('does not append stderr after the agent has emitted a frame', async () => {
    const fake = writeExitingAgent(`const readline = require('node:readline')
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const command = JSON.parse(line)
  if (command.type === 'get_state') {
    process.stdout.write(JSON.stringify({ id: command.id, type: 'response', command: 'get_state', success: true, data: { sessionId: 'framed', isStreaming: false } }) + '\\n')
  } else if (command.type === 'trigger_exit') {
    process.stderr.write('secret')
    process.exit(1)
  }
})`)
    const runtime = new RpcRuntime(process.execPath, [fake.executable], fake.cwd, () => undefined, () => undefined)
    try {
      await runtime.handshake()
      const request = (runtime as unknown as { request(command: RpcObject, timeoutMs: number): Promise<RpcObject> }).request.bind(runtime)
      const error = await request({ type: 'trigger_exit' }, 10_000).catch((reason: unknown) => reason)
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toBe('Pi RPC exited (1)')
    } finally {
      await runtime.stop()
    }
  })
})

function fakeAgent(promptResponse: string, stateResponse?: string, exitDelayMs = 0, confirmSwitch = false): { cwd: string; executable: string } {
  const cwd = mkdtempSync(join(tmpdir(), 'apex-rpc-'))
  dirs.push(cwd)
  const executable = join(cwd, 'fake-agent.cjs')
  writeFileSync(executable, `#!/usr/bin/env node
const readline = require('node:readline')
const input = readline.createInterface({ input: process.stdin })
let stateCalls = 0
let pendingSwitch
const sessionArg = process.argv.indexOf('--session')
let sessionFile = sessionArg < 0 ? require('node:path').join(process.cwd(), 'generated.jsonl') : process.argv[sessionArg + 1]
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n')
input.on('line', (line) => {
  const command = JSON.parse(line)
  if (command.type === 'get_state') {
    send(${stateResponse ?? "{ id: command.id, type: 'response', command: 'get_state', success: true, data: { sessionId: 'session-1', thinkingLevel: 'medium', isStreaming: false } }"})
  } else if (command.type === 'get_session_stats') {
    send({ id: command.id, type: 'response', command: 'get_session_stats', success: true, data: { contextUsage: { tokens: 25000, contextWindow: 100000, percent: 25 } } })
  } else if (command.type === 'prompt' || command.type === 'steer' || command.type === 'follow_up') {
    send(${promptResponse})
  } else if (command.type === 'abort') {
    send({ id: command.id, type: 'response', command: 'abort', success: true })
  } else if (command.type === 'set_service_tier') {
    send({ id: command.id, type: 'response', command: 'set_service_tier', success: true })
  } else if (command.type === 'switch_session' || command.type === 'new_session') {
    if (${confirmSwitch}) {
      pendingSwitch = command
      send({ type: 'extension_ui_request', method: 'set_editor_text', id: 'switch-draft', text: 'Draft during an ambiguous session transition' })
      send({ type: 'extension_ui_request', method: 'confirm', id: 'switch-confirm', title: 'Switch session?' })
      return
    }
    const cancelled = command.sessionPath?.includes('cancelled')
    const rejected = command.sessionPath?.includes('rejected')
    if (!cancelled && !rejected) sessionFile = command.sessionPath || require('node:path').join(process.cwd(), 'new-session.jsonl')
    send({ id: command.id, type: 'response', command: command.type, success: !rejected, error: rejected ? 'switch rejected' : undefined, data: { cancelled } })
  } else if (command.type === 'extension_ui_response' && pendingSwitch) {
    const request = pendingSwitch
    pendingSwitch = undefined
    send({ id: request.id, type: 'response', command: request.type, success: true, data: { cancelled: true } })
  }
})
input.on('close', () => {
  if (${exitDelayMs} > 0) {
    process.on('SIGTERM', () => {})
    setTimeout(() => process.exit(0), ${exitDelayMs})
  } else {
    process.exit(0)
  }
})
`)
  chmodSync(executable, 0o755)
  return { cwd, executable }
}

function fixtureExecutable(script: string): string {
  if (process.platform !== 'win32') return script
  const root = `${script}.npm`
  const dist = join(root, 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist')
  mkdirSync(dist, { recursive: true })
  writeFileSync(join(dist, 'cli.js'), readFileSync(script))
  const shim = join(root, 'pi.cmd')
  writeFileSync(shim, '@echo off\r\n"%_prog%" "%dp0%\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\cli.js" %*\r\n')
  return shim
}

function managerFor(executable: string, idlePool?: { maxIdleRuntimes: number; ttlMs: number }): AgentRpcManager {
  const manager = new AgentRpcManager(fixtureExecutable(executable), async (cwd) => cwd, async (path) => path, undefined, undefined, undefined, idlePool)
  managers.push(manager)
  return manager
}

describe('Desktop session attachment over real local sockets', () => {
  async function linkedFixture(promptResponse = "{ id: command.id, type: 'response', command: command.type, success: true }", busy = false) {
    const fake = fakeAgent(promptResponse, `{ id: command.id, type: 'response', command: command.type, success: true, data: { sessionFile, isStreaming: ${busy} } }`)
    const sessionPath = join(fake.cwd, 'saved.jsonl')
    writeFileSync(sessionPath, [
      { type: 'session', version: 3, id: 'saved', cwd: fake.cwd },
      { type: 'message', id: 'user', parentId: null, message: { role: 'user', content: 'Saved prompt', timestamp: 1 } },
      { type: 'message', id: 'answer', parentId: 'user', message: { role: 'assistant', content: [{ type: 'text', text: 'Saved answer' }], timestamp: 2 } },
    ].map((row) => JSON.stringify(row)).join('\n') + '\n')
    const manager = managerFor(fake.executable)
    const runtime = await manager.start({ cwd: fake.cwd, sessionPath })
    const directory = join(fake.cwd, 'links')
    const server = new DesktopLinkServer(manager, async (cwd) => cwd, directory)
    await server.start()
    const events: Record<string, unknown>[] = []
    const disconnected: string[] = []
    const editorRequest = vi.fn(async (_method: string, params: Record<string, unknown>) => ({ cwd: params.cwd, line: 12 }))
    const options = { sessionPath, cwd: fake.cwd, onEvent: (event: Record<string, unknown>) => events.push(event), onDisconnect: (reason: string) => disconnected.push(reason), editorRequest }
    return { fake, sessionPath, manager, runtime, directory, server, events, disconnected, editorRequest, options }
  }

  it('selects ownership, rejects workspace/auth and second editor, forwards full replies and reverse editor calls, and detaches without stopping', async () => {
    const f = await linkedFixture()
    try {
      await expect(connectDesktopSessionInDirectory({ ...f.options, sessionPath: join(f.fake.cwd, 'other.jsonl') }, f.directory)).resolves.toBeNull()
      await expect(connectDesktopSessionInDirectory({ ...f.options, cwd: tmpdir() }, f.directory)).rejects.toThrow('workspace does not match')
      const endpoint = JSON.parse(readFileSync(join(f.directory, `desktop-${process.pid}.json`), 'utf8'))
      const socket = connect(endpoint.port, '127.0.0.1')
      await new Promise<void>((resolve) => socket.once('connect', resolve))
      const bad = new DesktopLinkPeer(socket)
      await expect(bad.request('attach', { version: 1, token: '0'.repeat(64), sessionPath: f.sessionPath, cwd: f.fake.cwd })).rejects.toThrow('authentication failed')
      bad.close()
      const client = await connectDesktopSessionInDirectory(f.options, f.directory)
      expect(client).not.toBeNull()
      expect(client!.snapshot.messages.map((row) => row.role)).toEqual(['user', 'assistant'])
      await expect(connectDesktopSessionInDirectory(f.options, f.directory)).rejects.toThrow('already has a controlling editor')
      await expect(client!.command({ type: 'attached_prompt', message: 'hello', intent: 'queue' })).resolves.toMatchObject({ success: true, command: 'prompt' })
      await expect(client!.command({ type: 'switch_session', sessionPath: f.sessionPath })).rejects.toThrow('not allowed')
      await expect(f.server.editorRequest(f.sessionPath, f.fake.cwd, 'editor.context', {})).resolves.toMatchObject({ line: 12 })
      expect(f.editorRequest).toHaveBeenCalledWith('editor.context', expect.objectContaining({ cwd: expect.any(String) }))
      // Admission prunes idle residents, but an attached runtime remains pinned.
      for (let index = 0; index < 4; index += 1) await f.manager.start({ cwd: f.fake.cwd })
      expect(f.manager.has(f.runtime.runtimeId)).toBe(true)
      await client!.close()
      let reconnected = false
      for (let attempt = 0; attempt < 50 && !reconnected; attempt += 1) {
        try {
          const again = await connectDesktopSessionInDirectory(f.options, f.directory)
          expect(again).not.toBeNull()
          await again!.close()
          reconnected = true
        } catch { await new Promise((resolve) => setTimeout(resolve, 10)) }
      }
      expect(reconnected).toBe(true)
      expect(f.manager.has(f.runtime.runtimeId)).toBe(true)
    } finally { await f.server.stop() }
  })

  it('opens alongside a busy Desktop runtime without stopping it and starts an owner for an idle saved session', async () => {
    const f = await linkedFixture(undefined, true)
    const openExternal = vi.fn(async () => undefined)
    const handoff = new SessionHandoff({
      isReadOnlySession: () => false,
      agents: f.manager,
      sessions: { requireSessionPath: async () => f.sessionPath, list: async () => [{ filePath: f.sessionPath, projectPath: f.fake.cwd }] as Awaited<ReturnType<import('../../apps/desktop/electron/main/sessions').SessionService['list']>> },
      projects: { authorizePath: async (cwd) => cwd },
      openExternal,
      ownersDir: join(f.fake.cwd, 'owners'),
      focusDelayMs: 0,
    })
    try {
      await expect(handoff.continueInVsCode(f.sessionPath)).rejects.toThrow('Stop the current run')
      expect(openExternal).not.toHaveBeenCalled()
      await handoff.continueInVsCode(f.sessionPath, 'attach')
      expect(f.manager.getForSession(f.sessionPath)?.runtimeId).toBe(f.runtime.runtimeId)
      expect(openExternal.mock.calls).toHaveLength(2)
      expect(openExternal.mock.calls[1]).toEqual([expect.stringContaining(`?session=${encodeURIComponent(f.sessionPath)}`)])
      await f.manager.stop(f.runtime.runtimeId)
      await handoff.continueInVsCode(f.sessionPath, 'attach')
      expect(f.manager.getForSession(f.sessionPath)?.runtimeId).not.toBe(f.runtime.runtimeId)
      expect(f.manager.getForSession(f.sessionPath)).toBeDefined()
    } finally { await handoff.dispose(); await f.server.stop() }
  })

  it('releases an idle Desktop runtime before handing its saved session to standalone VS Code', async () => {
    const f = await linkedFixture()
    const saved = readFileSync(f.sessionPath, 'utf8')
    const openExternal = vi.fn(async () => {
      expect(f.manager.getForSession(f.sessionPath)).toBeUndefined()
      const release = acquireRuntimeSession(f.sessionPath, { app: 'vscode', pid: process.pid, label: 'VS Code fixture' }, join(f.fake.cwd, 'owners'))
      release()
    })
    const handoff = new SessionHandoff({
      isReadOnlySession: () => false,
      agents: f.manager,
      sessions: { requireSessionPath: async () => f.sessionPath, list: async () => [{ filePath: f.sessionPath, projectPath: f.fake.cwd }] as Awaited<ReturnType<import('../../apps/desktop/electron/main/sessions').SessionService['list']>> },
      projects: { authorizePath: async (cwd) => cwd },
      openExternal,
      ownersDir: join(f.fake.cwd, 'owners'),
      focusDelayMs: 0,
    })
    try {
      await handoff.continueInVsCode(f.sessionPath)
      expect(openExternal.mock.calls).toHaveLength(2)
      expect(openExternal).toHaveBeenLastCalledWith(`vscode://bdkinc.apex-vscode/open?session=${encodeURIComponent(f.sessionPath)}`)
      await handoff.continueInVsCode(f.sessionPath)
      expect(f.manager.getForSession(f.sessionPath)).toBeUndefined()
      await handoff.dispose()
      await f.server.stop()
      await f.manager.stopAll()
      expect(readFileSync(f.sessionPath, 'utf8')).toBe(saved)
    } finally { await handoff.dispose(); await f.server.stop() }
  })

  it('admits attached input against owner busy state and publishes actual user records', async () => {
    const f = await linkedFixture(`(() => {
      send({ type: 'message_end', message: { role: 'user', content: command.message } });
      return { id: command.id, type: 'response', command: command.type, success: true };
    })()`, true)
    try {
      const client = await connectDesktopSessionInDirectory(f.options, f.directory)
      await expect(client!.command({ type: 'attached_prompt', message: 'queued', intent: 'queue' })).resolves.toMatchObject({ success: true, command: 'follow_up' })
      await expect(client!.command({ type: 'attached_prompt', message: 'steered', intent: 'steer' })).resolves.toMatchObject({ success: true, command: 'steer' })
      await waitUntil(() => f.events.filter((event) => event.type === 'desktop_user_message').length === 2)
      expect(f.events.filter((event) => event.type === 'desktop_user_message').at(-1)?.messages).toEqual(f.manager.sessionSnapshot(f.runtime.runtimeId).messages)
      expect(f.manager.sessionSnapshot(f.runtime.runtimeId).messages.filter((row) => row.role === 'user')).toHaveLength(3)
      await client!.close()
    } finally { await f.server.stop() }
  })

  it('binds editor credentials to the originating runtime after it changes sessions', async () => {
    const f = await linkedFixture()
    try {
      const environment = f.server.editor.environmentFor({ cwd: f.fake.cwd, sessionPath: f.sessionPath })
      f.server.editor.bindRuntime(environment.APEX_EDITOR_TOKEN, f.runtime.runtimeId)
      const nextPath = join(f.fake.cwd, 'next.jsonl')
      writeFileSync(nextPath, readFileSync(f.sessionPath))
      await f.manager.command(f.runtime.runtimeId, { type: 'switch_session', sessionPath: nextPath })
      const replacement = await f.manager.start({ cwd: f.fake.cwd, sessionPath: f.sessionPath })
      expect(replacement.runtimeId).not.toBe(f.runtime.runtimeId)
      const otherEditor = vi.fn(async () => ({ editor: 'old session' }))
      const client = await connectDesktopSessionInDirectory({ ...f.options, editorRequest: otherEditor }, f.directory)
      const call = () => fetch(environment.APEX_EDITOR_URL!, { method: 'POST', headers: { Authorization: `Bearer ${environment.APEX_EDITOR_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ method: 'editor.context', params: {} }) }).then((response) => response.json())
      expect(await call()).toMatchObject({ ok: false })
      expect(otherEditor).not.toHaveBeenCalled()
      const next = await connectDesktopSessionInDirectory({ ...f.options, sessionPath: nextPath }, f.directory)
      expect(await call()).toMatchObject({ ok: true, result: { line: 12 } })
      await client!.close()
      await next!.close()
    } finally { await f.server.stop() }
  })

  it('accepts a session-switch confirmation without admitting unrelated commands during the transition', async () => {
    const fake = fakeAgent("{ id: command.id, type: 'response', command: command.type, success: true }", undefined, 0, true)
    const manager = managerFor(fake.executable)
    const runtime = await manager.start({ cwd: fake.cwd })
    const events: Record<string, unknown>[] = []
    manager.subscribe(({ event }) => events.push(event))
    const switching = manager.command(runtime.runtimeId, { type: 'new_session' })
    await waitUntil(() => events.some((event) => event.id === 'switch-confirm'))
    expect(events.some((event) => event.id === 'switch-draft')).toBe(false)
    await expect(manager.command(runtime.runtimeId, { type: 'prompt', message: 'do not admit' })).rejects.toThrow('session change')
    await expect(manager.command(runtime.runtimeId, { type: 'extension_ui_response', id: 'switch-confirm', confirmed: false })).resolves.toMatchObject({ success: true })
    await expect(switching).resolves.toMatchObject({ data: { cancelled: true } })
  })

  it('keeps a valid blocking prompt attached beyond the ordinary transport deadline', async () => {
    const f = await linkedFixture("{ type: 'extension_ui_request', id: 'long-dialog', method: 'confirm', title: 'Waiting for user' }")
    try {
      let seen!: () => void
      const dialogSeen = new Promise<void>((resolve) => { seen = resolve })
      const client = await connectDesktopSessionInDirectory({ ...f.options, onEvent: (event) => { f.events.push(event); if (event.id === 'long-dialog') seen() } }, f.directory)
      await new Promise((resolve) => setTimeout(resolve, 20))
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      const pending = client!.command({ type: 'attached_prompt', message: 'wait', intent: 'queue' }).catch(() => undefined)
      await dialogSeen
      await vi.advanceTimersByTimeAsync(61_000)
      expect(f.disconnected).toEqual([])
      expect(f.manager.sessionSnapshot(f.runtime.runtimeId).dialogs).toHaveLength(1)
      vi.useRealTimers()
      await client!.close()
      await pending
    } finally { vi.useRealTimers(); await f.server.stop() }
  })

  it('queues attached input while an earlier prompt awaits its first agent_start event', async () => {
    const f = await linkedFixture("command.type === 'prompt' ? { type: 'extension_ui_request', id: 'admission', method: 'confirm', title: 'Awaiting start' } : { id: command.id, type: 'response', command: command.type, success: true }")
    try {
      const client = await connectDesktopSessionInDirectory(f.options, f.directory)
      const first = client!.command({ type: 'attached_prompt', message: 'first', intent: 'queue' }).catch(() => undefined)
      await waitUntil(() => f.manager.sessionSnapshot(f.runtime.runtimeId).dialogs.length === 1)
      expect(f.manager.sessionSnapshot(f.runtime.runtimeId).runtime.isStreaming).toBe(false)
      await expect(client!.command({ type: 'attached_prompt', message: 'second', intent: 'queue' })).resolves.toMatchObject({ success: true, command: 'follow_up' })
      await client!.close()
      await first
      await f.manager.stop(f.runtime.runtimeId)
    } finally { await f.server.stop() }
  })

  it('seeds before spawn, snapshots live deltas and dialogs, never redelivers baseline tokens, and rejects duplicate UI answers', async () => {
    const f = await linkedFixture(`(() => {
      send({ type: 'message_end', message: { role: 'user', content: command.message, timestamp: 3 } });
      send({ type: 'message_start', message: { role: 'assistant' } });
      send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Live token' } });
      send({ type: 'extension_ui_request', method: 'setStatus', statusKey: 'work', statusText: 'Running' });
      send({ type: 'extension_ui_request', method: 'confirm', id: 'dialog-1', title: 'Continue?' });
      return { id: command.id, type: 'response', command: command.type, success: true };
    })()`)
    try {
      await f.manager.command(f.runtime.runtimeId, { type: 'prompt', message: 'Desktop input' })
      let resolved = false
      const received: Record<string, unknown>[] = []
      const client = await connectDesktopSessionInDirectory({ ...f.options, onEvent: (event) => { expect(resolved).toBe(true); received.push(event) } }, f.directory)
      resolved = true
      expect(client!.snapshot.messages.filter((row) => row.role === 'user')).toHaveLength(2)
      expect(client!.snapshot.messages.at(-1)?.parts).toContainEqual(expect.objectContaining({ type: 'text', text: 'Live token' }))
      expect(client!.snapshot.dialogs).toHaveLength(1)
      expect(client!.snapshot.statuses).toEqual({ work: 'Running' })
      expect(received).toEqual([])
      const answers = await Promise.allSettled([
        client!.command({ type: 'extension_ui_response', id: 'dialog-1', confirmed: true }),
        f.manager.command(f.runtime.runtimeId, { type: 'extension_ui_response', id: 'dialog-1', confirmed: true }),
      ])
      expect(answers.filter((answer) => answer.status === 'fulfilled')).toHaveLength(1)
      await waitUntil(() => received.some((event) => event.type === 'extension_ui_resolved'))
      expect(f.manager.sessionSnapshot(f.runtime.runtimeId).dialogs).toEqual([])
      await client!.close()
      await waitUntil(() => f.manager.has(f.runtime.runtimeId))
      // Client close is a detach, not an abort; a fresh manager snapshot retains live text.
      expect(f.manager.sessionSnapshot(f.runtime.runtimeId).messages.at(-1)?.parts).toContainEqual(expect.objectContaining({ text: 'Live token' }))
    } finally { await f.server.stop() }
  })

  it('rejects pending commands on drop with unknown outcome, does not retry, and reconnects with a fresh snapshot', async () => {
    const f = await linkedFixture("(() => { require('node:fs').appendFileSync('prompts.log', '1'); return { type: 'extension_ui_request', method: 'confirm', id: 'waiting', title: 'Waiting' }; })()")
    try {
      const client = await connectDesktopSessionInDirectory(f.options, f.directory)
      const pending = client!.command({ type: 'attached_prompt', message: 'wait', intent: 'queue' })
      const rejection = expect(pending).rejects.toThrow(/outcome unknown.*retry/i)
      await waitUntil(() => f.manager.sessionSnapshot(f.runtime.runtimeId).dialogs.length === 1)
      await f.server.stop()
      await rejection
      await waitUntil(() => f.disconnected.length === 1)
      expect(f.manager.has(f.runtime.runtimeId)).toBe(true)
      const resumed = new DesktopLinkServer(f.manager, async (cwd) => cwd, f.directory)
      await resumed.start()
      try {
        const again = await connectDesktopSessionInDirectory(f.options, f.directory)
        expect(again!.snapshot.dialogs.map((dialog) => dialog.id)).toEqual(['waiting'])
        expect(readFileSync(join(f.fake.cwd, 'prompts.log'), 'utf8')).toBe('1')
        await f.manager.stop(f.runtime.runtimeId)
        await waitUntil(() => f.disconnected.length === 2)
        await again!.close()
      } finally { await resumed.stop() }
      await f.manager.stop(f.runtime.runtimeId)
    } finally { await f.server.stop() }
  })
})

const processExists = (pid: number): boolean => {
  try { process.kill(pid, 0); return true } catch { return false }
}

describe('agent RPC command frame bounds', () => {
  it('holds repository use for the lifetime of a runtime', async () => {
    const fake = fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: true }")
    const manager = managerFor(fake.executable)
    const release = vi.fn()
    const begin = vi.fn(async () => ({ release }))
    manager.setWorkspaceUseProvider(begin)

    const runtime = await manager.start({ cwd: fake.cwd })
    expect(begin).toHaveBeenCalledWith(fake.cwd, expect.objectContaining({ kind: 'agent', harness: 'pi' }), expect.any(Function))
    expect(release).not.toHaveBeenCalled()

    await manager.stop(runtime.runtimeId)
    await waitUntil(() => release.mock.calls.length === 1)
  })

  it('retires a completed idle resident runtime for branch checkout', async () => {
    const fake = fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: true }")
    const manager = managerFor(fake.executable)
    const gate = new RepositoryUseGate()
    manager.setWorkspaceUseProvider((cwd, owner, retireIfIdle) => gate.beginWorkspaceUse(cwd, owner, retireIfIdle))
    const runtime = await manager.start({ cwd: fake.cwd })
    await manager.command(runtime.runtimeId, { type: 'prompt', message: 'completed work' })

    await expect(gate.runBranchCheckout(fake.cwd, async () => 'changed')).resolves.toBe('changed')
    expect(manager.list()).toEqual([])
  })

  it('keeps commanding other runtimes while a checkout retires an idle one', async () => {
    const slowState = "{ id: command.id, type: 'response', command: 'get_state', success: true, data: { sessionId: 'session-1', isStreaming: stateCalls++ === 0, isCompacting: false } }"
    const fake = fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: true }", slowState, 1_500)
    const other = fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: true }")
    const manager = managerFor(fake.executable)
    const gate = new RepositoryUseGate()
    manager.setWorkspaceUseProvider((cwd, owner, retireIfIdle) => gate.beginWorkspaceUse(cwd, owner, retireIfIdle))
    const runtime = await manager.start({ cwd: fake.cwd })
    const otherRuntime = await manager.start({ cwd: other.cwd })
    await manager.command(runtime.runtimeId, { type: 'prompt', message: 'complete work' })
    await waitUntil(() => manager.list().find((candidate) => candidate.runtimeId === runtime.runtimeId)?.isStreaming === false)

    const retirement = gate.runBranchCheckout(fake.cwd, async () => 'changed')
    await expect(Promise.race([
      retirement.then(() => 'retired'),
      new Promise<string>((resolve) => setTimeout(() => resolve('pending'), 500)),
    ])).resolves.toBe('pending')
    await expect(Promise.race([
      manager.command(otherRuntime.runtimeId, { type: 'prompt', message: 'keep working' }).then(() => 'commanded'),
      new Promise<string>((resolve) => setTimeout(() => resolve('timed out'), 1_000)),
    ])).resolves.toBe('commanded')
    await retirement
  }, 10_000)

  it('rejects commands to a runtime that is being retired', async () => {
    const slowState = "{ id: command.id, type: 'response', command: 'get_state', success: true, data: { sessionId: 'session-1', isStreaming: stateCalls++ === 0, isCompacting: false } }"
    const fake = fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: true }", slowState, 1_500)
    const other = fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: true }")
    const manager = managerFor(fake.executable)
    const gate = new RepositoryUseGate()
    manager.setWorkspaceUseProvider((cwd, owner, retireIfIdle) => gate.beginWorkspaceUse(cwd, owner, retireIfIdle))
    const runtime = await manager.start({ cwd: fake.cwd })
    await manager.start({ cwd: other.cwd })
    await manager.command(runtime.runtimeId, { type: 'prompt', message: 'complete work' })
    await waitUntil(() => manager.list().find((candidate) => candidate.runtimeId === runtime.runtimeId)?.isStreaming === false)

    const retirement = gate.runBranchCheckout(fake.cwd, async () => 'changed')
    await new Promise((resolve) => setTimeout(resolve, 0))
    await expect(manager.command(runtime.runtimeId, { type: 'prompt', message: 'too late' })).rejects.toThrow(/being retired/)
    await retirement
  }, 10_000)

  it('keeps a busy resident runtime and refuses branch checkout', async () => {
    const state = "{ id: command.id, type: 'response', command: 'get_state', success: true, data: { sessionId: 'busy', isStreaming: true, isCompacting: false } }"
    const fake = fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: true }", state)
    const manager = managerFor(fake.executable)
    const gate = new RepositoryUseGate()
    manager.setWorkspaceUseProvider((cwd, owner, retireIfIdle) => gate.beginWorkspaceUse(cwd, owner, retireIfIdle))
    await manager.start({ cwd: fake.cwd })

    await expect(gate.runBranchCheckout(fake.cwd, async () => 'changed')).rejects.toMatchObject({ code: 'active-work' })
    expect(manager.list()).toHaveLength(1)
  })

  it('accepts the largest canonical image that fits transport and rejects the next base64 block', async () => {
    const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
    const imageData = (bytes: number) => Buffer.concat([signature, Buffer.alloc(Math.max(0, bytes - signature.length))]).toString('base64')
    const command = (bytes: number) => ({
      type: 'prompt',
      message: 'describe this image',
      images: [{ type: 'image', data: imageData(bytes), mimeType: 'image/png' }],
    })
    const sample = command(signature.length)
    const overhead = rpcRequestFrameBytes(sample) - sample.images[0].data.length
    let decodedBytes = Math.floor((MAX_RPC_WRITE_FRAME_BYTES - overhead) / 4) * 3
    while (rpcRequestFrameBytes(command(decodedBytes + 1)) <= MAX_RPC_WRITE_FRAME_BYTES) decodedBytes += 1
    while (rpcRequestFrameBytes(command(decodedBytes)) > MAX_RPC_WRITE_FRAME_BYTES) decodedBytes -= 1

    const accepted = await validateRpcCommand(command(decodedBytes), async (path) => path)
    expect(rpcRequestFrameBytes(accepted)).toBeLessThanOrEqual(MAX_RPC_WRITE_FRAME_BYTES)
    await expect(validateRpcCommand(command(decodedBytes + 1), async (path) => path)).rejects.toThrow('too large for the RPC transport')
  })

  it('rejects malformed base64 and image data that does not match its MIME type', async () => {
    const command = (data: string, mimeType = 'image/png') => ({ type: 'prompt', message: 'inspect', images: [{ type: 'image', data, mimeType }] })
    await expect(validateRpcCommand(command('not base64'), async (path) => path)).rejects.toThrow('canonical base64')
    await expect(validateRpcCommand(command(Buffer.from('GIF89a').toString('base64')), async (path) => path)).rejects.toThrow('does not match')
  })

  it.each([
    ['pi', PI_RPC_ADAPTER, '/mcp-auth files'],
  ] as const)('rejects forged %s auth commands for every main-process delivery mode', async (harness, adapter, message) => {
    const wireCommand = vi.fn(async () => ({ type: 'response', command: 'prompt', success: true, data: {} }))
    const runtime = {
      snapshot: () => ({ runtimeId: 'runtime-auth-policy', harness, cwd: '/tmp', isStreaming: false, imageInputSupported: true }),
      isReadOnlySide: () => false,
      command: wireCommand,
    }
    const manager = new AgentRpcManager(null, async (cwd) => cwd, async (path) => path, undefined, () => new Set(), adapter)
    ;(manager as unknown as { runtimes: Map<string, unknown> }).runtimes.set('runtime-auth-policy', runtime)
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64')
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      for (const command of [
        { type: 'prompt', message, images: [{ type: 'image', data: png, mimeType: 'image/png' }] },
        { type: 'steer', message },
        { type: 'follow_up', message },
      ]) {
        await expect(manager.command('runtime-auth-policy', command)).rejects.toThrow('Network MCP authentication is managed outside Apex')
      }
      expect(wireCommand).not.toHaveBeenCalled()
    } finally {
      errorLog.mockRestore()
    }
  })
})

describe('agent RPC prompt admission capabilities', () => {
  it.each([
    ['pi', PI_RPC_ADAPTER, false],
  ] as const)('keeps or strips streamingBehavior for %s at the wire seam', async (harness, adapter, accepts) => {
    const cwd = mkdtempSync(join(tmpdir(), `prompt-capability-${harness}-`))
    dirs.push(cwd)
    const executable = join(cwd, 'fake-agent.cjs')
    const wirePath = join(cwd, 'wire-command.json')
    writeFileSync(executable, `#!/usr/bin/env node
const fs = require('node:fs')
const readline = require('node:readline')
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n')
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const command = JSON.parse(line)
  if (command.type === 'negotiate_protocol') {
    send({ id: command.id, type: 'response', command: command.type, success: true })
  } else if (command.type === 'get_state') {
    send({ id: command.id, type: 'response', command: command.type, success: true,
      data: { sessionId: 'capability-session', isStreaming: false } })
  } else if (command.type === 'prompt') {
    fs.writeFileSync(${JSON.stringify(wirePath)}, JSON.stringify(command))
    send({ id: command.id, type: 'response', command: command.type, success: true })
  } else if (command.type === 'abort') {
    send({ id: command.id, type: 'response', command: command.type, success: true })
  }
})
`)
    chmodSync(executable, 0o755)
    const manager = new AgentRpcManager(fixtureExecutable(executable), async (path) => path, async (path) => path, undefined, () => new Set(), adapter)
    managers.push(manager)
    const runtime = await manager.start({ cwd })
    await manager.command(runtime.runtimeId, {
      type: 'prompt',
      message: 'admit this prompt',
      streamingBehavior: 'steer',
      images: [{ type: 'image', mimeType: 'image/png', data: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64') }],
    })

    const wire = JSON.parse(readFileSync(wirePath, 'utf8'))
    expect(wire).toMatchObject({
      type: 'prompt',
      message: 'admit this prompt',
      ...(accepts ? { streamingBehavior: 'steer' } : {}),
      images: [{ type: 'image', mimeType: 'image/png', data: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64') }],
    })
    expect(wire.id).toEqual(expect.any(String))
    if (!accepts) expect(wire).not.toHaveProperty('streamingBehavior')
  })
})

describe('agent RPC responses', () => {
  it('uses a newly discovered executable for future runtime starts', async () => {
    const fake = fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: true }")
    let executable: string | null = null
    const manager = new AgentRpcManager(() => executable && fixtureExecutable(executable), async (cwd) => cwd, async (path) => path)
    managers.push(manager)

    await expect(manager.start({ cwd: fake.cwd })).rejects.toThrow('Pi executable was not found')
    executable = fake.executable
    await expect(manager.start({ cwd: fake.cwd })).resolves.toMatchObject({ harness: 'pi', cwd: fake.cwd })
  })

  it('hydrates and refreshes authoritative context-window usage', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'apex-rpc-context-'))
    dirs.push(cwd)
    const executable = join(cwd, 'context-agent.cjs')
    writeFileSync(executable, `#!/usr/bin/env node
const readline = require('node:readline')
let stats = 0
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n')
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const command = JSON.parse(line)
  if (command.type === 'get_state') send({ id: command.id, type: 'response', command: 'get_state', success: true, data: { sessionId: 'context', isStreaming: false } })
  else if (command.type === 'get_session_stats') {
    stats += 1
    send({ id: command.id, type: 'response', command: 'get_session_stats', success: true, data: { contextUsage: { tokens: stats * 25000, contextWindow: 100000, percent: stats * 25 }, cost: stats * 0.21, tokens: { input: stats * 20000, output: stats * 5000, cacheRead: 0, cacheWrite: 0, total: stats * 25000 } } })
  } else if (command.type === 'prompt') {
    send({ id: command.id, type: 'response', command: 'prompt', success: true })
    send({ type: 'agent_end' })
  } else if (command.type === 'abort') send({ id: command.id, type: 'response', command: 'abort', success: true })
})
`)
    chmodSync(executable, 0o755)
    const manager = managerFor(executable)
    const events: Array<{ event: Record<string, unknown> }> = []
    manager.setEventSink((event) => events.push(event))

    const runtime = await manager.start({ cwd })
    await waitUntil(() => manager.list()[0]?.contextUsage !== undefined)
    expect(manager.list()[0]?.contextUsage).toEqual({ tokens: 25_000, contextWindow: 100_000, percent: 25 })
    expect(manager.list()[0]?.sessionUsage).toEqual({ cost: 0.21, tokens: { input: 20_000, output: 5_000, cacheRead: 0, cacheWrite: 0, total: 25_000 } })
    await manager.command(runtime.runtimeId, { type: 'prompt', message: 'continue' })
    await waitUntil(() => events.some(({ event }) => event.type === 'context_usage'
      && typeof (event.contextUsage as { percent?: unknown } | undefined)?.percent === 'number'
      && Number((event.contextUsage as { percent: number }).percent) >= 50))
    expect(manager.list()[0]?.contextUsage?.percent).toBeGreaterThanOrEqual(50)
    await waitUntil(() => events.some(({ event }) => event.type === 'session_usage'
      && Number((event.sessionUsage as { cost?: unknown } | undefined)?.cost) >= 0.42))
    expect(manager.list()[0]?.sessionUsage?.cost).toBeGreaterThanOrEqual(0.42)
  })

  it('reports a null session cost when get_session_stats omits it', async () => {
    const fake = fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: true }")
    const manager = managerFor(fake.executable)
    await manager.start({ cwd: fake.cwd })
    await waitUntil(() => manager.list()[0]?.contextUsage !== undefined)
    expect(manager.list()[0]?.contextUsage).toEqual({ tokens: 25_000, contextWindow: 100_000, percent: 25 })
    expect(manager.list()[0]?.sessionUsage).toBeUndefined()
  })

  it('projects context usage while a response streams and corrects it at message boundaries', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'apex-rpc-live-context-'))
    dirs.push(cwd)
    const executable = join(cwd, 'live-context-agent.cjs')
    writeFileSync(executable, `#!/usr/bin/env node
const readline = require('node:readline')
let contextTokens = 40000
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n')
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const command = JSON.parse(line)
  if (command.type === 'get_state') {
    send({ id: command.id, type: 'response', command: 'get_state', success: true, data: { sessionId: 'live-context', isStreaming: false } })
  } else if (command.type === 'get_session_stats') {
    send({ id: command.id, type: 'response', command: 'get_session_stats', success: true, data: { contextUsage: { tokens: contextTokens, contextWindow: 100000, percent: contextTokens / 1000 } } })
  } else if (command.type === 'prompt') {
    send({ id: command.id, type: 'response', command: 'prompt', success: true })
    send({ type: 'agent_start' })
    send({ type: 'message_start', message: { role: 'user', content: 'continue' } })
    contextTokens = 40100
    send({ type: 'message_end', message: { role: 'user', content: 'continue' } })
    setTimeout(() => send({
      type: 'message_update',
      message: { role: 'assistant', usage: { output: 80 } },
      assistantMessageEvent: { type: 'text_delta', delta: 'x'.repeat(400) },
    }), 40)
    setTimeout(() => send({
      type: 'message_update',
      message: { role: 'assistant', usage: { output: 200 } },
      assistantMessageEvent: { type: 'text_delta', delta: 'finished' },
    }), 100)
    setTimeout(() => {
      contextTokens = 40500
      send({ type: 'message_end', message: { role: 'assistant', usage: { output: 200 } } })
    }, 180)
    setTimeout(() => send({ type: 'tool_execution_start', toolCallId: 'read-1', toolName: 'Read', args: { path: 'large.txt' } }), 210)
    setTimeout(() => {
      contextTokens = 40700
      send({ type: 'tool_execution_end', toolCallId: 'read-1', toolName: 'Read', result: 'tool output' })
      send({ type: 'message_end', message: { role: 'toolResult', content: 'tool output' } })
    }, 240)
    setTimeout(() => send({ type: 'agent_end' }), 360)
  } else if (command.type === 'abort') {
    send({ id: command.id, type: 'response', command: 'abort', success: true })
  }
})
`)
    chmodSync(executable, 0o755)
    const events: Array<Record<string, unknown>> = []
    const runtime = new RpcRuntime(process.execPath, [executable], cwd, ({ event }) => events.push(event), () => undefined)
    try {
      await runtime.handshake()
      await runtime.command({ type: 'prompt', message: 'continue' })
      await waitUntil(() => events.some((event) => event.type === 'context_usage'
        && Number((event.contextUsage as { tokens?: number } | undefined)?.tokens) > 40_100
        && Number((event.contextUsage as { tokens?: number } | undefined)?.tokens) < 40_500))
      const liveUsageIndex = events.findIndex((event) => event.type === 'context_usage'
        && Number((event.contextUsage as { tokens?: number } | undefined)?.tokens) > 40_100)
      expect(liveUsageIndex).toBeGreaterThanOrEqual(0)
      expect(events.findIndex((event) => event.type === 'agent_end')).toBe(-1)

      await waitUntil(() => runtime.snapshot().contextUsage?.tokens === 40_700)
      expect(events.findIndex((event) => event.type === 'agent_end')).toBe(-1)
      await waitUntil(() => events.some((event) => event.type === 'agent_end'))
      expect(runtime.snapshot().contextUsage).toEqual({ tokens: 40_700, contextWindow: 100_000, percent: 40.7 })
    } finally {
      await runtime.stop()
    }
  })

  it('runs a trailing authoritative refresh when agent_end lands during an in-flight refresh', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'apex-rpc-trailing-context-'))
    dirs.push(cwd)
    const executable = join(cwd, 'trailing-context-agent.cjs')
    writeFileSync(executable, `#!/usr/bin/env node
const readline = require('node:readline')
let statsRequests = 0
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n')
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const command = JSON.parse(line)
  if (command.type === 'get_state') {
    send({ id: command.id, type: 'response', command: 'get_state', success: true, data: { sessionId: 'trailing-context', isStreaming: false } })
  } else if (command.type === 'get_session_stats') {
    statsRequests += 1
    const tokens = statsRequests === 1 ? 10000 : statsRequests === 2 ? 20000 : 30000
    const respond = () => send({ id: command.id, type: 'response', command: 'get_session_stats', success: true, data: { contextUsage: { tokens, contextWindow: 100000, percent: tokens / 1000 } } })
    if (statsRequests === 2) setTimeout(respond, 180)
    else respond()
  } else if (command.type === 'prompt') {
    send({ id: command.id, type: 'response', command: 'prompt', success: true })
    send({ type: 'agent_start' })
    send({ type: 'message_start', message: { role: 'user', content: 'continue' } })
    send({ type: 'message_end', message: { role: 'user', content: 'continue' } })
    setTimeout(() => send({ type: 'agent_end' }), 20)
  } else if (command.type === 'abort') {
    send({ id: command.id, type: 'response', command: 'abort', success: true })
  }
})
`)
    chmodSync(executable, 0o755)
    const events: Array<Record<string, unknown>> = []
    const runtime = new RpcRuntime(process.execPath, [executable], cwd, ({ event }) => events.push(event), () => undefined)
    try {
      await runtime.handshake()
      await runtime.command({ type: 'prompt', message: 'continue' })
      await waitUntil(() => events.some((event) => event.type === 'agent_end'))
      await waitUntil(() => runtime.snapshot().contextUsage?.tokens === 30_000)
      expect(events.filter((event) => event.type === 'context_usage').at(-1)?.contextUsage).toEqual({
        tokens: 30_000,
        contextWindow: 100_000,
        percent: 30,
      })
    } finally {
      await runtime.stop()
    }
  })

  it('stays busy while an overflow compaction is waiting to restart', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'apex-rpc-compaction-'))
    dirs.push(cwd)
    const executable = join(cwd, 'compaction-agent.cjs')
    writeFileSync(executable, `#!/usr/bin/env node
const readline = require('node:readline')
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n')
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const command = JSON.parse(line)
  if (command.type === 'get_state') {
    send({ id: command.id, type: 'response', command: 'get_state', success: true, data: { sessionId: 'compaction', isStreaming: false, isCompacting: false } })
  } else if (command.type === 'get_session_stats') {
    send({ id: command.id, type: 'response', command: 'get_session_stats', success: true, data: { contextUsage: { tokens: 50000, contextWindow: 100000, percent: 50 } } })
  } else if (command.type === 'prompt') {
    send({ id: command.id, type: 'response', command: 'prompt', success: true })
    send({ type: 'agent_end' })
    send({ type: 'compaction_start', reason: 'overflow' })
    send({ type: 'compaction_end', reason: 'overflow', aborted: false, willRetry: true, result: { summary: 'Compacted', tokensBefore: 95000 } })
    setTimeout(() => send({ type: 'agent_start' }), 450)
    setTimeout(() => send({ type: 'agent_end' }), 550)
  } else if (command.type === 'abort') {
    send({ id: command.id, type: 'response', command: 'abort', success: true })
  }
})
`)
    chmodSync(executable, 0o755)
    const manager = managerFor(executable)
    const events: Array<Record<string, unknown>> = []
    manager.setEventSink(({ event }) => events.push(event))
    const runtime = await manager.start({ cwd })

    const completion = manager.runPromptToCompletion(runtime.runtimeId, 'continue')
    await waitUntil(() => events.some((event) => event.type === 'compaction_end'))
    expect(manager.list()[0]).toMatchObject({ isStreaming: true, isCompacting: false })
    let settled = false
    void completion.finally(() => { settled = true })
    await new Promise((resolveWait) => setTimeout(resolveWait, 250))
    expect(settled).toBe(false)
    await completion
    expect(events.some((event) => event.type === 'agent_start')).toBe(true)
    expect(manager.list()[0]).toMatchObject({ isStreaming: false, isCompacting: false })
  })

  it('stays busy while a provider auto-retry is waiting to restart', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'apex-rpc-retry-'))
    dirs.push(cwd)
    const executable = join(cwd, 'retry-agent.cjs')
    writeFileSync(executable, `#!/usr/bin/env node
const readline = require('node:readline')
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n')
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const command = JSON.parse(line)
  if (command.type === 'get_state') {
    send({ id: command.id, type: 'response', command: 'get_state', success: true, data: { sessionId: 'retry', isStreaming: false, isCompacting: false } })
  } else if (command.type === 'get_session_stats') {
    send({ id: command.id, type: 'response', command: 'get_session_stats', success: true, data: { contextUsage: { tokens: 50000, contextWindow: 100000, percent: 50 } } })
  } else if (command.type === 'prompt') {
    send({ id: command.id, type: 'response', command: 'prompt', success: true })
    send({ type: 'agent_end' })
    send({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 450, errorMessage: 'overloaded' })
    setTimeout(() => send({ type: 'agent_start' }), 450)
    setTimeout(() => send({ type: 'agent_end' }), 550)
  } else if (command.type === 'abort') {
    send({ id: command.id, type: 'response', command: 'abort', success: true })
  }
})
`)
    chmodSync(executable, 0o755)
    const manager = managerFor(executable)
    const events: Array<Record<string, unknown>> = []
    manager.setEventSink(({ event }) => events.push(event))
    const runtime = await manager.start({ cwd })

    const completion = manager.runPromptToCompletion(runtime.runtimeId, 'continue')
    await waitUntil(() => events.some((event) => event.type === 'auto_retry_start'))
    // get_state reports isStreaming false during the backoff; the retry flag
    // learned from events must keep the snapshot busy anyway.
    expect(manager.list()[0]).toMatchObject({ isStreaming: true, isCompacting: false })
    let settled = false
    void completion.finally(() => { settled = true })
    await new Promise((resolveWait) => setTimeout(resolveWait, 250))
    expect(settled).toBe(false)
    await completion
    expect(events.some((event) => event.type === 'agent_start')).toBe(true)
    expect(manager.list()[0]).toMatchObject({ isStreaming: false, isCompacting: false })
  })

  it('rejects a negative command response with the agent error', async () => {
    const fake = fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: false, error: 'No model credentials are configured' }")
    const manager = managerFor(fake.executable)
    const runtime = await manager.start({ cwd: fake.cwd })

    await expect(manager.command(runtime.runtimeId, { type: 'prompt', message: 'hello' })).rejects.toThrow('No model credentials are configured')
  })

  it('rejects a response whose command does not match its request', async () => {
    const fake = fakeAgent("{ id: command.id, type: 'response', command: 'follow_up', success: true }")
    const manager = managerFor(fake.executable)
    const runtime = await manager.start({ cwd: fake.cwd })

    await expect(manager.command(runtime.runtimeId, { type: 'prompt', message: 'hello' })).rejects.toThrow(/mismatched response/)
  })

  it('does not admit a runtime when the handshake fails', async () => {
    const fake = fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: true }", "{ id: command.id, type: 'response', command: 'get_state', success: false, error: 'Unable to initialize session' }")
    const manager = managerFor(fake.executable)
    const environment = { GOOEYPI_COLLABORATION_TOKEN: 'failed-start-token' }
    const ended = vi.fn()
    manager.setRuntimeEnvironmentProvider(() => environment)
    manager.setRuntimeEndListener(ended)

    await expect(manager.start({ cwd: fake.cwd })).rejects.toThrow('Unable to initialize session')
    expect(manager.list()).toEqual([])
    expect(ended).toHaveBeenCalledOnce()
    expect(ended.mock.calls[0][0]).toBe(environment)
  })

  it('releases a minted environment when admission fails before a runtime exists', async () => {
    const fake = fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: true }")
    const manager = managerFor(fake.executable)
    const environment = { APEX_BROWSER_TOKEN: 'never-spawned-token' }
    const ended = vi.fn()
    manager.setRuntimeEnvironmentProvider(() => {
      manager.beginShutdown()
      return environment
    })
    manager.setRuntimeEndListener(ended)

    await expect(manager.start({ cwd: fake.cwd })).rejects.toThrow('manager is shutting down')
    expect(ended).toHaveBeenCalledOnce()
    expect(ended).toHaveBeenCalledWith(environment, undefined)
  })

  it('notifies runtime termination once after explicit stop while active claims remain owned', async () => {
    const fake = fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: true }")
    const manager = managerFor(fake.executable)
    const environment = { APEX_SCHEDULE_TOKEN: 'active-token' }
    const ended = vi.fn()
    manager.setRuntimeEnvironmentProvider(() => environment)
    manager.setRuntimeEndListener(ended)
    const runtime = await manager.start({ cwd: fake.cwd })

    expect(ended).not.toHaveBeenCalled()
    await expect(manager.stop(runtime.runtimeId)).resolves.toBe(true)
    await waitUntil(() => ended.mock.calls.length === 1)
    expect(ended.mock.calls[0][0]).toBe(environment)
    expect(ended.mock.calls[0][1]).toMatchObject({ runtimeId: runtime.runtimeId })

    await expect(manager.stop(runtime.runtimeId)).resolves.toBe(false)
    await manager.stopAll()
    expect(ended).toHaveBeenCalledOnce()
  })

  it('notifies runtime termination after natural child exit', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'apex-rpc-natural-exit-'))
    dirs.push(cwd)
    const executable = join(cwd, 'natural-exit-agent.cjs')
    writeFileSync(executable, `#!/usr/bin/env node
const readline = require('node:readline')
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n')
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const command = JSON.parse(line)
  if (command.type === 'get_state') send({ id: command.id, type: 'response', command: 'get_state', success: true, data: { sessionId: 'natural-exit', isStreaming: false } })
  else if (command.type === 'get_session_stats') {
    send({ id: command.id, type: 'response', command: 'get_session_stats', success: true, data: { contextUsage: { tokens: 1, contextWindow: 100, percent: 1 } } })
    setTimeout(() => process.exit(0), 500)
  }
})
`)
    chmodSync(executable, 0o755)
    const manager = managerFor(executable)
    const environment = { APEX_BROWSER_TOKEN: 'natural-exit-token' }
    const ended = vi.fn()
    manager.setRuntimeEnvironmentProvider(() => environment)
    manager.setRuntimeEndListener(ended)
    const runtime = await manager.start({ cwd })

    expect(ended).not.toHaveBeenCalled()
    await waitUntil(() => ended.mock.calls.length === 1)
    expect(ended.mock.calls[0][0]).toBe(environment)
    expect(ended.mock.calls[0][1]).toMatchObject({ runtimeId: runtime.runtimeId })
    expect(manager.list()).toEqual([])
  })

  it('releases the runtime slot on a failed start even when the child cannot be stopped', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'apex-rpc-stuck-'))
    dirs.push(cwd)
    const manager = managerFor(fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: true }").executable)
    const environment = { APEX_SCHEDULE_TOKEN: 'unreapable-start-token' }
    const ended = vi.fn()
    manager.setRuntimeEnvironmentProvider(() => environment)
    manager.setRuntimeEndListener(ended)
    let failedRuntime: RpcRuntime | undefined
    const handshake = vi.spyOn(RpcRuntime.prototype, 'handshake').mockImplementation(async function (this: RpcRuntime) {
      failedRuntime = this
      throw new Error('handshake unavailable')
    })
    // Simulate a child that survives the stop escalation: stop resolves false
    // and the close-event cleanup never runs.
    const stop = vi.spyOn(RpcRuntime.prototype, 'stop').mockResolvedValue(false)
    try {
      await expect(manager.start({ cwd })).rejects.toThrow('handshake unavailable')
      expect(manager.list()).toEqual([])
      expect(ended).toHaveBeenCalledOnce()
      expect(ended.mock.calls[0][0]).toBe(environment)
    } finally {
      handshake.mockRestore()
      stop.mockRestore()
      await failedRuntime?.stop()
    }
  })

  it('retains three idle runtimes and evicts the least recently used one', async () => {
    const fake = fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: true }")
    const manager = managerFor(fake.executable, { maxIdleRuntimes: 3, ttlMs: 5 * 60_000 })
    let claim = 0
    const ended: NodeJS.ProcessEnv[] = []
    manager.setRuntimeEnvironmentProvider(() => ({ RUNTIME_CLAIM: String(++claim) }))
    manager.setRuntimeEndListener((environment) => ended.push(environment))
    const first = await manager.start({ cwd: fake.cwd })

    const second = await manager.start({ cwd: fake.cwd })

    expect(manager.list()).toHaveLength(2)
    expect(ended).toEqual([])
    await manager.start({ cwd: fake.cwd })
    await manager.command(first.runtimeId, { type: 'get_state' })
    await manager.start({ cwd: fake.cwd })
    expect(manager.list()).toHaveLength(3)
    expect(manager.list().some((runtime) => runtime.runtimeId === first.runtimeId)).toBe(true)
    expect(manager.list().some((runtime) => runtime.runtimeId === second.runtimeId)).toBe(false)
    expect(ended).toEqual([{ RUNTIME_CLAIM: '2' }])
  })

  it('expires idle runtimes without waiting for another start', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const fake = fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: true }")
    const manager = managerFor(fake.executable, { maxIdleRuntimes: 3, ttlMs: 5 * 60_000 })
    try {
      await manager.start({ cwd: fake.cwd })
      await waitUntil(() => manager.list()[0]?.contextUsage !== undefined)
      const now = Date.now()
      vi.spyOn(Date, 'now').mockReturnValue(now + 6 * 60_000)
      vi.advanceTimersByTime(30_000)
      await waitUntil(() => manager.list().length === 0)
    } finally {
      await manager.stopAll()
      vi.restoreAllMocks()
      vi.useRealTimers()
    }
  })

  it('keeps non-streaming runtimes alive while async background tasks are active, then expires them once cleared', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const cwd = mkdtempSync(join(tmpdir(), 'apex-rpc-bg-work-'))
    dirs.push(cwd)
    const executable = join(cwd, 'agent.cjs')
    writeFileSync(executable, `#!/usr/bin/env node
const input = require('node:readline').createInterface({ input: process.stdin })
const send = (frame) => process.stdout.write(JSON.stringify(frame) + '\\n')
input.on('line', (line) => {
  const command = JSON.parse(line)
  if (command.type === 'prompt' && command.message === 'start-bg') {
    send({ id: command.id, type: 'response', command: 'prompt', success: true })
    send({ type: 'extension_ui_request', id: 'bg-on', method: 'setStatus', statusKey: 'async-tasks', statusText: '1 task' })
    return
  }
  if (command.type === 'prompt' && command.message === 'clear-bg') {
    send({ id: command.id, type: 'response', command: 'prompt', success: true })
    send({ type: 'extension_ui_request', id: 'bg-off', method: 'setStatus', statusKey: 'async-tasks', statusText: undefined })
    return
  }
  send({ id: command.id, type: 'response', command: command.type, success: true, data: command.type === 'get_state' ? { isStreaming: false } : {} })
})
`)
    chmodSync(executable, 0o755)
    const manager = managerFor(executable, { maxIdleRuntimes: 3, ttlMs: 5 * 60_000 })
    const events: string[] = []
    manager.subscribe((envelope) => {
      if (envelope.event.type === 'extension_ui_request' && typeof envelope.event.id === 'string') events.push(envelope.event.id)
    })
    try {
      const started = await manager.start({ cwd })
      await manager.command(started.runtimeId, { type: 'prompt', message: 'start-bg' })
      await waitUntil(() => events.includes('bg-on'))

      const now = Date.now()
      const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(now + 6 * 60_000)
      vi.advanceTimersByTime(30_000)
      await new Promise((resolve) => setTimeout(resolve, 40))
      expect(manager.list()).toHaveLength(1)

      await manager.command(started.runtimeId, { type: 'prompt', message: 'clear-bg' })
      await waitUntil(() => events.includes('bg-off'))

      nowSpy.mockReturnValue(now + 12 * 60_000)
      vi.advanceTimersByTime(30_000)
      await waitUntil(() => manager.list().length === 0)
    } finally {
      await manager.stopAll()
      vi.restoreAllMocks()
      vi.useRealTimers()
    }
  })

  it('admits prompts while the initial context-usage request is unanswered', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'apex-rpc-ready-'))
    dirs.push(cwd)
    const executable = join(cwd, 'agent.cjs')
    writeFileSync(executable, `#!/usr/bin/env node
const input = require('node:readline').createInterface({ input: process.stdin })
input.on('line', (line) => {
  const command = JSON.parse(line)
  if (command.type === 'get_session_stats') return
  process.stdout.write(JSON.stringify({ id: command.id, type: 'response', command: command.type, success: true,
    data: command.type === 'get_state' ? { isStreaming: false } : {} }) + '\\n')
})
`)
    chmodSync(executable, 0o755)
    const manager = managerFor(executable)
    const runtime = await manager.start({ cwd })
    expect(runtime.contextUsage).toBeUndefined()
    await expect(manager.command(runtime.runtimeId, { type: 'prompt', message: 'ready' })).resolves.toMatchObject({ success: true })
  })

  it('distinguishes interactive and unattended runtime environments', async () => {
    const fake = fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: true }")
    const manager = managerFor(fake.executable)
    const modes: boolean[] = []
    manager.setRuntimeEnvironmentProvider((scope) => { modes.push(scope.interactive); return {} })

    await manager.start({ cwd: fake.cwd })
    await manager.startUnattended({ cwd: fake.cwd })

    expect(modes).toEqual([true, false])
  })

  it('retires idle runtimes after a capability environment change', async () => {
    const fake = fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: true }")
    const manager = managerFor(fake.executable)
    const environment = { RUNTIME_CLAIM: 'retired' }
    const ended = vi.fn()
    manager.setRuntimeEnvironmentProvider(() => environment)
    manager.setRuntimeEndListener(ended)
    await manager.start({ cwd: fake.cwd })

    await manager.requestRuntimeEnvironmentRefresh()

    await waitUntil(() => manager.list().length === 0)
    expect(ended).toHaveBeenCalledOnce()
    expect(ended.mock.calls[0][0]).toBe(environment)
  })

  it('retires a runtime whose launch overlapped a capability environment change', async () => {
    const fake = fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: true }")
    const manager = managerFor(fake.executable)
    manager.setRuntimeEnvironmentProvider(() => {
      void manager.requestRuntimeEnvironmentRefresh()
      return {}
    })

    await manager.start({ cwd: fake.cwd })

    await waitUntil(() => manager.list().length === 0)
  })

  it('admits more than four runtimes when every existing session is active', async () => {
    const state = "{ id: command.id, type: 'response', command: 'get_state', success: true, data: { sessionId: 'busy', isStreaming: true, isCompacting: false } }"
    const fake = fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: true }", state)
    const manager = managerFor(fake.executable)
    const runtimes: RuntimeInfo[] = []
    for (let index = 0; index < 5; index += 1) runtimes.push(await manager.start({ cwd: fake.cwd }))

    expect(new Set(runtimes.map((runtime) => runtime.runtimeId)).size).toBe(5)
    expect(manager.list()).toHaveLength(5)
  })

  it('decorates runtime reasoning and fast-mode capabilities from the Prime catalog', async () => {
    const state = "{ id: command.id, type: 'response', command: 'get_state', success: true, data: { sessionId: 'session-1', thinkingLevel: 'high', isStreaming: false, model: { provider: 'openai-codex', id: 'gpt-5.4', name: 'GPT-5.4' } } }"
    const fake = fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: true }", state)
    const providers = {
      capabilities: async () => ({
        key: 'openai-codex/gpt-5.4', provider: 'openai-codex', id: 'gpt-5.4', name: 'GPT-5.4', reasoning: true,
        input: ['text', 'image'], contextWindow: 200_000, maxTokens: 16_000,
        availableThinkingLevels: ['off', 'low', 'medium', 'high', 'xhigh'], fastModeSupported: true, available: true,
      }),
      requireAvailableModel: async () => undefined,
    } as unknown as ProviderCatalog
    const manager = new AgentRpcManager(fixtureExecutable(fake.executable), async (cwd) => cwd, async (path) => path, providers)
    managers.push(manager)

    const runtime = await manager.start({ cwd: fake.cwd, fast: true })

    expect(runtime.fastModeSupported).toBe(true)
    expect(runtime.fastModeAvailable).toBe(true)
    expect(runtime.serviceTier).toBe('priority')
    expect(runtime.availableThinkingLevels).toContain('xhigh')
    expect(runtime.availableThinkingLevels).not.toContain('max')
  })
  it('rejects images authoritatively when the active runtime model is text-only', async () => {
    const state = "{ id: command.id, type: 'response', command: 'get_state', success: true, data: { sessionId: 'session-1', isStreaming: false, model: { provider: 'fixture', id: 'text-model', name: 'Text model' } } }"
    const fake = fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: true }", state)
    const providers = {
      capabilities: async () => ({
        key: 'fixture/text-model', provider: 'fixture', id: 'text-model', name: 'Text model', reasoning: false,
        input: ['text'], contextWindow: 1_000, maxTokens: 100, availableThinkingLevels: ['off'], fastModeSupported: false, available: true,
      }),
      requireAvailableModel: async () => { throw new Error('not used') },
    } as unknown as ProviderCatalog
    const manager = new AgentRpcManager(fixtureExecutable(fake.executable), async (cwd) => cwd, async (path) => path, providers)
    managers.push(manager)
    const runtime = await manager.start({ cwd: fake.cwd })

    expect(runtime.imageInputSupported).toBe(false)
    await expect(manager.command(runtime.runtimeId, {
      type: 'prompt', message: 'inspect', images: [{ type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' }],
    })).rejects.toThrow('active model does not accept images')
  })

  it('terminates a process group that keeps writing after an oversized frame', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'apex-rpc-overflow-'))
    dirs.push(cwd)
    const executable = join(cwd, 'overflow-agent.cjs')
    const pidFile = join(cwd, 'pid')
    writeFileSync(executable, `#!/usr/bin/env node
const fs = require('node:fs')
const readline = require('node:readline')
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))
process.on('SIGTERM', () => {})
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const command = JSON.parse(line)
  if (command.type === 'get_state') {
    process.stdout.write(JSON.stringify({ id: command.id, type: 'response', command: 'get_state', success: true, data: { sessionId: 'overflow', isStreaming: false } }) + '\\n')
    setTimeout(() => process.stdout.write('x'.repeat(17 * 1024 * 1024)), 25)
  } else if (command.type === 'get_session_stats') {
    process.stdout.write(JSON.stringify({ id: command.id, type: 'response', command: 'get_session_stats', success: true, data: { contextUsage: { tokens: 10, contextWindow: 100, percent: 10 } } }) + '\\n')
  }
})
setInterval(() => {}, 1000)
`)
    chmodSync(executable, 0o755)
    const manager = managerFor(executable)
    const events: Array<{ event: { type?: unknown; error?: unknown } }> = []
    manager.setEventSink((event) => events.push(event))
    await manager.start({ cwd })
    const pid = Number(readFileSync(pidFile, 'utf8'))

    await waitUntil(() => manager.list().length === 0)
    expect(events.filter((envelope) => envelope.event.type === 'transport_error')).toHaveLength(1)
    expect(String(events.find((envelope) => envelope.event.type === 'transport_error')?.event.error)).toMatch(/maximum frame size/i)
    expect(processExists(pid)).toBe(false)
  }, 12_000)


  it('cancels a queued write on timeout so the line never reaches the child and its budget is released', async () => {
    const heldWrites: Array<{ line: string; finish: (error?: Error | null) => void }> = []
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const child = {
      stdout, stderr,
      stdin: {
        writable: true,
        write: (line: string, finish: (error?: Error | null) => void) => { heldWrites.push({ line, finish }); return true },
        end: () => undefined,
        destroy: () => undefined,
      },
    } as unknown as ChildProcessWithoutNullStreams
    const transport = new FramedRpcTransport(child, () => undefined, () => undefined, () => true, 60_000)
    const budget = () => (transport as unknown as { queuedWriteBytes: number }).queuedWriteBytes

    const first = transport.enqueue('{"type":"first"}\n')
    const second = transport.enqueue('{"type":"second"}\n')
    await new Promise((resolveTick) => setImmediate(resolveTick))
    expect(heldWrites.map((held) => held.line)).toEqual(['{"type":"first"}\n'])
    expect(budget()).toBeGreaterThan(Buffer.byteLength('{"type":"first"}\n'))

    expect(second.cancel()).toBe('cancelled')
    expect(budget()).toBe(Buffer.byteLength('{"type":"first"}\n'))
    expect(first.cancel()).toBe('flushed')

    heldWrites[0].finish(null)
    await expect(first.done).resolves.toBeUndefined()
    await expect(second.done).rejects.toThrow('cancelled before it was sent')
    expect(heldWrites.map((held) => held.line)).toEqual(['{"type":"first"}\n'])
    expect(budget()).toBe(0)
  })

  it('fails the transport within the write deadline when the child stops reading stdin', async () => {
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    const child = {
      stdout, stderr,
      stdin: { writable: true, write: () => true, end: () => undefined, destroy: () => undefined },
    } as unknown as ChildProcessWithoutNullStreams
    const onFailure = vi.fn()
    const transport = new FramedRpcTransport(child, () => undefined, onFailure, () => true, 50)

    await expect(transport.enqueue('{"type":"stuck"}\n').done).rejects.toThrow('stopped reading RPC input')
    expect(onFailure).toHaveBeenCalledTimes(1)
    expect((transport as unknown as { queuedWriteBytes: number }).queuedWriteBytes).toBe(0)
  })

  it('reports delivery-uncertain timeouts and consumes the late response instead of orphaning it', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'apex-rpc-uncertain-'))
    dirs.push(cwd)
    const executable = join(cwd, 'sleepy-agent.cjs')
    writeFileSync(executable, `#!/usr/bin/env node
const readline = require('node:readline')
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n')
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const command = JSON.parse(line)
  if (command.type === 'sleepy') {
    setTimeout(() => send({ id: command.id, type: 'response', command: 'sleepy', success: true }), 300)
  }
})
setInterval(() => {}, 1000)
`)
    chmodSync(executable, 0o755)
    const events: Array<{ event: { type?: unknown } }> = []
    const runtime = new RpcRuntime(process.execPath, [executable], cwd, (envelope) => events.push(envelope as unknown as { event: { type?: unknown } }), () => undefined)
    try {
      const request = (runtime as unknown as { request(command: RpcObject, timeoutMs: number): Promise<RpcObject> }).request.bind(runtime)
      await expect(request({ type: 'sleepy' }, 100)).rejects.toThrow(/timed out after delivery.*do not retry automatically/)
      await new Promise((resolveWait) => setTimeout(resolveWait, 400))
      expect(events.some((envelope) => envelope.event.type === 'orphan_response')).toBe(false)
    } finally {
      await runtime.stop()
    }
  }, 10_000)

  it('stops only runtimes whose cwd is inside a removed project root', async () => {
    const busyState = "{ id: command.id, type: 'response', command: 'get_state', success: true, data: { sessionId: 'busy', isStreaming: true } }"
    const project = fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: true }", busyState)
    const outside = fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: true }", busyState)
    const manager = managerFor(project.executable)
    const ended: NodeJS.ProcessEnv[] = []
    manager.setRuntimeEnvironmentProvider(({ cwd }) => ({ RUNTIME_CLAIM: cwd }))
    manager.setRuntimeEndListener((environment) => ended.push(environment))
    const projectRuntime = await manager.start({ cwd: project.cwd })
    const outsideRuntime = await manager.start({ cwd: outside.cwd })

    await manager.stopForProjectRoots([project.cwd])

    expect(manager.list().map((runtime) => runtime.runtimeId)).toEqual([outsideRuntime.runtimeId])
    expect(manager.list().some((runtime) => runtime.runtimeId === projectRuntime.runtimeId)).toBe(false)
    expect(ended).toEqual([{ RUNTIME_CLAIM: project.cwd }])
  })

  it('notifies termination for session stop and manager shutdown', async () => {
    const root = mkdtempSync(join(tmpdir(), 'apex-claim-test-'))
    dirs.push(root)
    const sessionFile = join(root, 'runtime-claim.jsonl')
    writeFileSync(sessionFile, '')
    const state = `{ id: command.id, type: 'response', command: 'get_state', success: true, data: { sessionId: 'claimed', sessionFile: ${JSON.stringify(sessionFile)}, isStreaming: true } }`
    const fake = fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: true }", state)
    const sessionManager = managerFor(fake.executable)
    const sessionEnded = vi.fn()
    sessionManager.setRuntimeEnvironmentProvider(() => ({ RUNTIME_CLAIM: 'session-stop' }))
    sessionManager.setRuntimeEndListener(sessionEnded)
    await sessionManager.start({ cwd: fake.cwd, sessionPath: sessionFile })

    await sessionManager.stopForSession(sessionFile)
    expect(sessionEnded).toHaveBeenCalledOnce()

    const shutdownManager = managerFor(fake.executable)
    const shutdownEnded = vi.fn()
    shutdownManager.setRuntimeEnvironmentProvider(() => ({ RUNTIME_CLAIM: 'shutdown' }))
    shutdownManager.setRuntimeEndListener(shutdownEnded)
    await shutdownManager.start({ cwd: fake.cwd })

    await shutdownManager.stopAll()
    expect(shutdownEnded).toHaveBeenCalledOnce()
  })

  it('releases an idle session runtime on request but keeps one with an unanswered prompt', async () => {
    const root = mkdtempSync(join(tmpdir(), 'apex-release-test-'))
    dirs.push(root)
    const sessionFile = join(root, 'release.jsonl')
    writeFileSync(sessionFile, '')
    const state = `{ id: command.id, type: 'response', command: 'get_state', success: true, data: { sessionId: 'release', sessionFile: ${JSON.stringify(sessionFile)}, isStreaming: false } }`
    // The prompt never gets a response, as when an extension dialog awaits the user.
    const fake = fakeAgent("{ type: 'extension_ui_request', id: 'dialog', method: 'confirm', title: 'Continue?' }", state)
    const manager = managerFor(fake.executable)
    const runtime = await manager.start({ cwd: fake.cwd, sessionPath: sessionFile })
    const prompt = manager.command(runtime.runtimeId, { type: 'prompt', message: 'needs a dialog' }).catch(() => undefined)

    await expect(manager.releaseIdleSession(sessionFile)).resolves.toBe(false)
    expect(manager.getForSession(sessionFile)).toBeDefined()

    await manager.stopForSession(sessionFile)
    await prompt
    const idle = await manager.start({ cwd: fake.cwd, sessionPath: sessionFile })
    await expect(manager.releaseIdleSession(sessionFile)).resolves.toBe(true)
    expect(manager.has(idle.runtimeId)).toBe(false)
    await expect(manager.releaseIdleSession(sessionFile)).resolves.toBe(true)
  })

  it('atomically admits one of two competing starts and retains its claim until child close', async () => {
    const fake = fakeAgent("{ id: command.id, type: 'response', command: command.type, success: true }", "{ id: command.id, type: 'response', command: command.type, success: true, data: { sessionFile, isStreaming: false } }", 150)
    const path = join(fake.cwd, 'held.jsonl')
    writeFileSync(path, '')
    const acquire = (file: string) => acquireRuntimeSession(file, { app: 'desktop', pid: process.pid, label: 'Apex desktop' }, fake.cwd)
    const contenders = [managerFor(fake.executable), managerFor(fake.executable)]
    for (const manager of contenders) manager.setSessionClaimProvider(acquire)
    const results = await Promise.allSettled(contenders.map((manager) => manager.start({ cwd: fake.cwd, sessionPath: path })))
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
    const index = results.findIndex((result) => result.status === 'fulfilled')
    const stopping = contenders[index].stopAll()
    expect(() => acquire(path)).toThrow('This session is open')
    await stopping
    acquire(path)()
  })

  it('claims discovered sessions immediately, releases detached paths, and rolls back cancelled switches', async () => {
    const fake = fakeAgent("{ id: command.id, type: 'response', command: command.type, success: true }", "{ id: command.id, type: 'response', command: command.type, success: true, data: { sessionFile, isStreaming: false } }")
    const acquire = (file: string) => acquireRuntimeSession(file, { app: 'desktop', pid: process.pid, label: 'Apex desktop' }, fake.cwd)
    const manager = managerFor(fake.executable)
    manager.setSessionClaimProvider(acquire)
    const runtime = await manager.start({ cwd: fake.cwd })
    const generated = join(fake.cwd, 'generated.jsonl')
    expect(() => acquire(generated)).toThrow('This session is open')
    const cancelled = join(fake.cwd, 'cancelled.jsonl')
    await manager.command(runtime.runtimeId, { type: 'switch_session', sessionPath: cancelled })
    acquire(cancelled)()
    expect(() => acquire(generated)).toThrow('This session is open')
    const switched = join(fake.cwd, 'switched.jsonl')
    await manager.command(runtime.runtimeId, { type: 'switch_session', sessionPath: switched })
    acquire(generated)()
    expect(() => acquire(switched)).toThrow('This session is open')
    await manager.command(runtime.runtimeId, { type: 'new_session' })
    acquire(switched)()
    const fresh = join(fake.cwd, 'new-session.jsonl')
    expect(() => acquire(fresh)).toThrow('This session is open')
    const rejected = join(fake.cwd, 'rejected.jsonl')
    await expect(manager.command(runtime.runtimeId, { type: 'switch_session', sessionPath: rejected })).rejects.toThrow('switch rejected')
    acquire(rejected)()
    acquire(fresh)()
  })

  it('releases pre-attach claims after a failed handshake has stopped its child', async () => {
    const fake = fakeAgent("{ id: command.id, type: 'response', command: command.type, success: true }", "{ id: command.id, type: 'response', command: command.type, success: false, error: 'handshake rejected' }")
    const acquire = (file: string) => acquireRuntimeSession(file, { app: 'desktop', pid: process.pid, label: 'Apex desktop' }, fake.cwd)
    const manager = managerFor(fake.executable)
    manager.setSessionClaimProvider(acquire)
    const path = join(fake.cwd, 'failed.jsonl')
    writeFileSync(path, '')
    await expect(manager.start({ cwd: fake.cwd, sessionPath: path })).rejects.toThrow('handshake rejected')
    acquire(path)()
  })

  it('refuses to attach a runtime to a session the attach guard rejects, before spawning', async () => {
    const sessionFile = '/sessions/held-elsewhere.jsonl'
    const fake = fakeAgent("{ id: command.id, type: 'response', command: 'prompt', success: true }")
    const manager = managerFor(fake.executable)
    const guard = vi.fn(async (path: string) => { if (path === sessionFile) throw new Error('This session is open in VS Code · repo.') })
    const ended = vi.fn()
    manager.setSessionAttachGuard(guard)
    manager.setRuntimeEndListener(ended)

    await expect(manager.start({ cwd: fake.cwd, sessionPath: sessionFile })).rejects.toThrow('open in VS Code')
    expect(manager.list()).toEqual([])
    expect(ended).not.toHaveBeenCalled()

    const fresh = await manager.start({ cwd: fake.cwd })
    expect(guard).toHaveBeenCalledTimes(1)
    await expect(manager.command(fresh.runtimeId, { type: 'switch_session', sessionPath: sessionFile })).rejects.toThrow('open in VS Code')
    await manager.stopAll()
  })

})

describe('compaction watchdog', () => {
  const watchdogAgent = (name: string, promptScript: string): { cwd: string; executable: string } => {
    const cwd = mkdtempSync(join(tmpdir(), `apex-rpc-${name}-`))
    dirs.push(cwd)
    const executable = join(cwd, `${name}.cjs`)
    writeFileSync(executable, `#!/usr/bin/env node
const readline = require('node:readline')
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n')
let compacting = false
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const command = JSON.parse(line)
  if (command.type === 'get_state') {
    send({ id: command.id, type: 'response', command: 'get_state', success: true, data: { sessionId: 'watchdog', isStreaming: false, isCompacting: compacting } })
  } else if (command.type === 'get_session_stats') {
    send({ id: command.id, type: 'response', command: 'get_session_stats', success: true, data: { contextUsage: { tokens: 50000, contextWindow: 100000, percent: 50 } } })
  } else if (command.type === 'prompt') {
    send({ id: command.id, type: 'response', command: 'prompt', success: true })
    ${promptScript}
  } else if (command.type === 'abort') {
    send({ id: command.id, type: 'response', command: 'abort', success: true })
  }
})
`)
    chmodSync(executable, 0o755)
    return { cwd, executable }
  }

  const startWatchdogRuntime = async (fake: { cwd: string; executable: string }, events: Record<string, unknown>[]): Promise<RpcRuntime> => {
    const runtime = new RpcRuntime(process.execPath, [fake.executable], fake.cwd, ({ event }) => events.push(event), () => undefined, {}, { pollIntervalMs: 80, endGraceMs: 150 })
    await runtime.handshake()
    return runtime
  }

  it('synthesizes compaction lifecycle events when the agent reports compacting without streaming them', async () => {
    const fake = watchdogAgent('silent-compaction', `
    compacting = true
    setTimeout(() => { compacting = false }, 600)`)
    const events: Record<string, unknown>[] = []
    const runtime = await startWatchdogRuntime(fake, events)
    try {
      await runtime.command({ type: 'prompt', message: 'continue' })
      await waitUntil(() => events.some((event) => event.type === 'compaction_start' && event.synthetic === true))
      expect(runtime.snapshot().isCompacting).toBe(true)
      await waitUntil(() => events.some((event) => event.type === 'compaction_end' && event.synthetic === true))
      expect(runtime.snapshot().isCompacting).toBe(false)
    } finally {
      await runtime.stop()
    }
  })

  it('swallows the buffered real compaction_start after synthesizing and forwards the real end', async () => {
    const fake = watchdogAgent('buffered-compaction', `
    compacting = true
    setTimeout(() => {
      compacting = false
      send({ type: 'compaction_start', reason: 'threshold' })
      send({ type: 'compaction_end', reason: 'threshold', aborted: false, willRetry: false, result: { summary: 'Compacted', tokensBefore: 90000 } })
    }, 500)`)
    const events: Record<string, unknown>[] = []
    const runtime = await startWatchdogRuntime(fake, events)
    try {
      await runtime.command({ type: 'prompt', message: 'continue' })
      await waitUntil(() => events.some((event) => event.type === 'compaction_start' && event.synthetic === true))
      await waitUntil(() => events.some((event) => event.type === 'compaction_end'))
      // Wait past the grace window to prove no synthetic end fires after the real one.
      await new Promise((resolveWait) => setTimeout(resolveWait, 300))
      const starts = events.filter((event) => event.type === 'compaction_start')
      expect(starts).toHaveLength(1)
      expect(starts[0].synthetic).toBe(true)
      const ends = events.filter((event) => event.type === 'compaction_end')
      expect(ends).toHaveLength(1)
      expect(ends[0].synthetic).toBeUndefined()
      expect(ends[0].result).toMatchObject({ summary: 'Compacted' })
      expect(runtime.snapshot().isCompacting).toBe(false)
    } finally {
      await runtime.stop()
    }
  })

  it('stays out of the way when compaction events stream live', async () => {
    const fake = watchdogAgent('live-compaction', `
    compacting = true
    send({ type: 'compaction_start', reason: 'threshold' })
    setTimeout(() => {
      compacting = false
      send({ type: 'compaction_end', reason: 'threshold', aborted: false, willRetry: false, result: { summary: 'Compacted live', tokensBefore: 80000 } })
    }, 400)`)
    const events: Record<string, unknown>[] = []
    const runtime = await startWatchdogRuntime(fake, events)
    try {
      await runtime.command({ type: 'prompt', message: 'continue' })
      await waitUntil(() => events.some((event) => event.type === 'compaction_start'))
      expect(runtime.snapshot().isCompacting).toBe(true)
      await waitUntil(() => events.some((event) => event.type === 'compaction_end'))
      await new Promise((resolveWait) => setTimeout(resolveWait, 300))
      const starts = events.filter((event) => event.type === 'compaction_start')
      expect(starts).toHaveLength(1)
      expect(starts[0].synthetic).toBeUndefined()
      const ends = events.filter((event) => event.type === 'compaction_end')
      expect(ends).toHaveLength(1)
      expect(ends[0].synthetic).toBeUndefined()
      expect(runtime.snapshot().isCompacting).toBe(false)
    } finally {
      await runtime.stop()
    }
  })
})

describe('runtime activity continuation bound', () => {
  const continuationActor = () => {
    const actor = createRuntimeActivityActor({ endGraceMs: 10, continuationBoundMs: 40, emit: () => undefined, refreshContextUsage: () => undefined })
    actor.send({ type: 'COMPACTION_ENDED', willRetry: true })
    return actor
  }
  const pastBound = () => new Promise((resolveWait) => setTimeout(resolveWait, 120))

  it('stays busy past the bound until the harness reports idle', async () => {
    const actor = continuationActor()
    await pastBound()
    expect(streamingActivity(actor.getSnapshot())).toBe(true)
    actor.send({ type: 'REPORTED_IDLE' })
    expect(streamingActivity(actor.getSnapshot())).toBe(false)
    actor.stop()
  })

  it('stays busy past the bound while the latest report says streaming', async () => {
    const actor = continuationActor()
    actor.send({ type: 'REPORTED_IDLE' })
    actor.send({ type: 'REPORTED_STREAMING' })
    await pastBound()
    expect(streamingActivity(actor.getSnapshot())).toBe(true)
    actor.send({ type: 'AUTO_RETRY_START' })
    actor.send({ type: 'CANCEL' })
    expect(streamingActivity(actor.getSnapshot())).toBe(false)
    expect(actor.getSnapshot().matches({ retry: 'clear' })).toBe(true)
    expect(actor.getSnapshot().matches({ continuation: 'clear' })).toBe(true)
    actor.stop()
  })

  it('closes at the bound when the harness reported idle before it', async () => {
    const actor = continuationActor()
    actor.send({ type: 'REPORTED_IDLE' })
    await pastBound()
    expect(streamingActivity(actor.getSnapshot())).toBe(false)
    actor.stop()
  })
})

describe('framed RPC transport stdio failure', () => {
  interface FakeRpcChild extends EventEmitter {
    stdout: PassThrough
    stderr: PassThrough
    stdin: PassThrough
  }

  function fakeChild(): FakeRpcChild {
    const child = new EventEmitter() as FakeRpcChild
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.stdin = new PassThrough()
    return child
  }

  const asChild = (child: FakeRpcChild): ChildProcessWithoutNullStreams => child as unknown as ChildProcessWithoutNullStreams

  it('routes stdout and stderr pipe errors into the fatal frame path instead of crashing', () => {
    const uncaught: unknown[] = []
    const spy: NodeJS.UncaughtExceptionListener = (error) => { uncaught.push(error) }
    process.on('uncaughtException', spy)
    try {
      const failures: unknown[] = []
      const child = fakeChild()
      new FramedRpcTransport(asChild(child), () => {}, (error) => failures.push(error), () => true)
      const pipeError = new Error('read EPIPE')
      child.stdout.emit('error', pipeError)
      expect(failures).toEqual([pipeError])
      // A second pipe failure and the trailing stdout end must not re-fire the fatal path.
      child.stderr.emit('error', new Error('read ECONNRESET'))
      child.stdout.emit('end')
      expect(failures).toEqual([pipeError])
      expect(uncaught).toEqual([])
    } finally {
      process.off('uncaughtException', spy)
    }
  })

  it('fails the transport when only stderr errors', () => {
    const failures: unknown[] = []
    const child = fakeChild()
    new FramedRpcTransport(asChild(child), () => {}, (error) => failures.push(error), () => true)
    const pipeError = new Error('read ECONNRESET')
    child.stderr.emit('error', pipeError)
    expect(failures).toEqual([pipeError])
  })
})

describe('prompt deadlines and blocking extension dialogs', () => {
  // The prompt's message selects how the fake agent's extension command behaves.
  const DIALOG_AGENT = `#!/usr/bin/env node
const readline = require('node:readline')
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n')
const select = (id, extra = {}) => send({ type: 'extension_ui_request', id, method: 'select', title: 'Fusion lead model', options: ['a', 'b'], ...extra })
let prompt = null
const awaiting = new Set()
const answers = []
const finish = () => send({ id: prompt.id, type: 'response', command: 'prompt', success: true, data: { answers } })
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const command = JSON.parse(line)
  if (command.type === 'ping') send({ id: command.id, type: 'response', command: 'ping', success: true })
  else if (command.type === 'prompt') {
    prompt = command
    if (command.message === 'two-steps') { awaiting.add('step-1'); select('step-1') }
    else if (command.message === 'parallel') { awaiting.add('q-1'); awaiting.add('q-2'); select('q-1'); select('q-2') }
    else if (command.message === 'stall-after-dialog') { awaiting.add('stall'); select('stall') }
    else if (command.message === 'expiring-dialog') select('expiring', { timeout: 100 })
    else if (command.message === 'notify-only') {
      send({ type: 'extension_ui_request', id: 'note', method: 'notify', message: 'working' })
      send({ type: 'extension_ui_request', id: 'status', method: 'setStatus', statusKey: 'mode', statusText: 'fusion' })
    }
  } else if (command.type === 'extension_ui_response' && awaiting.delete(command.id)) {
    answers.push(command.cancelled ? 'cancelled:' + command.id : command.value)
    if (command.id === 'step-1') { awaiting.add('step-2'); select('step-2') }
    else if (command.id === 'stall') { /* the command never completes */ }
    else if (awaiting.size === 0) finish()
  } else if (command.type === 'exit') process.exit(3)
})
setInterval(() => {}, 1000)
`
  // Long enough to cover one stdin/stdout round trip to the fake agent on a loaded machine,
  // which is the gap between answering one dialog step and the next step arriving.
  const DEADLINE_MS = 400
  const runtimes: RpcRuntime[] = []

  afterEach(async () => {
    await Promise.all(runtimes.splice(0).map((runtime) => runtime.stop()))
  })

  // Waits until the fake agent answers, so process startup never eats into a prompt's deadline.
  const dialogRuntime = async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'apex-rpc-dialog-'))
    dirs.push(cwd)
    const executable = join(cwd, 'dialog-agent.cjs')
    writeFileSync(executable, DIALOG_AGENT)
    chmodSync(executable, 0o755)
    const events: string[] = []
    const runtime = new RpcRuntime(process.execPath, [executable], cwd, (envelope) => {
      const event = (envelope as unknown as { event: { type?: unknown; id?: unknown } }).event
      if (event.type === 'extension_ui_request') events.push(String(event.id))
    }, () => undefined, {}, { pollIntervalMs: 60_000 })
    runtimes.push(runtime)
    const request = (runtime as unknown as { request(command: RpcObject, timeoutMs: number): Promise<RpcObject> }).request.bind(runtime)
    const answer = (id: string, value: string) => runtime.command({ type: 'extension_ui_response', id, value })
    const cancel = (id: string) => runtime.command({ type: 'extension_ui_response', id, cancelled: true })
    await request({ type: 'ping' }, 30_000)
    return { runtime, request, events, answer, cancel }
  }
  const sleep = (ms: number) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms))

  it('holds the prompt deadline through each step of a multi-step dialog and returns the real response', async () => {
    const { request, events, answer } = await dialogRuntime()
    const prompt = request({ type: 'prompt', message: 'two-steps' }, DEADLINE_MS)
    await waitUntil(() => events.includes('step-1'))
    await sleep(DEADLINE_MS * 2)
    await answer('step-1', 'openai/gpt-6.1-sol')
    await waitUntil(() => events.includes('step-2'))
    await sleep(DEADLINE_MS * 2)
    await answer('step-2', 'medium')

    await expect(prompt).resolves.toMatchObject({ command: 'prompt', success: true, data: { answers: ['openai/gpt-6.1-sol', 'medium'] } })
  })

  it('holds the prompt deadline until every concurrent dialog closes, including cancellation', async () => {
    const { request, events, answer, cancel } = await dialogRuntime()
    let settled = false
    const prompt = request({ type: 'prompt', message: 'parallel' }, DEADLINE_MS).finally(() => { settled = true })
    await waitUntil(() => events.includes('q-1') && events.includes('q-2'))
    await answer('q-1', 'first')
    await sleep(DEADLINE_MS * 2)
    expect(settled).toBe(false)
    await cancel('q-2')

    await expect(prompt).resolves.toMatchObject({ success: true, data: { answers: ['first', 'cancelled:q-2'] } })
  })

  it('restarts the normal deadline after the last dialog closes when the prompt then stalls', async () => {
    const { request, events, answer } = await dialogRuntime()
    const prompt = request({ type: 'prompt', message: 'stall-after-dialog' }, DEADLINE_MS)
    const failure = prompt.then(() => ({ error: undefined, at: Date.now() }), (error: unknown) => ({ error, at: Date.now() }))
    await waitUntil(() => events.includes('stall'))
    await sleep(DEADLINE_MS * 2)
    const answeredAt = Date.now()
    await answer('stall', 'chosen')

    const { error, at } = await failure
    expect(String(error)).toMatch(/RPC command prompt timed out after delivery/)
    expect(at - answeredAt).toBeGreaterThanOrEqual(DEADLINE_MS - 20)
  })

  it('still times out a prompt that only emits fire-and-forget extension UI', async () => {
    const { request } = await dialogRuntime()
    await expect(request({ type: 'prompt', message: 'notify-only' }, DEADLINE_MS)).rejects.toThrow(/RPC command prompt timed out after delivery/)
  })

  it('stops holding the prompt once a dialog passes its own timeout', async () => {
    const { request, events } = await dialogRuntime()
    const prompt = request({ type: 'prompt', message: 'expiring-dialog' }, DEADLINE_MS)
    await waitUntil(() => events.includes('expiring'))
    await expect(prompt).rejects.toThrow(/RPC command prompt timed out after delivery/)
  })

  it('keeps non-prompt deadlines while a dialog is open', async () => {
    const { request, events, answer } = await dialogRuntime()
    const prompt = request({ type: 'prompt', message: 'two-steps' }, DEADLINE_MS)
    await waitUntil(() => events.includes('step-1'))
    await expect(request({ type: 'sleepy' }, DEADLINE_MS)).rejects.toThrow(/RPC command sleepy timed out after delivery/)
    await answer('step-1', 'x')
    await waitUntil(() => events.includes('step-2'))
    await answer('step-2', 'y')
    await expect(prompt).resolves.toMatchObject({ success: true })
  })

  it('keeps a public prompt command alive while the user spends over a minute in the dialog', async () => {
    const { runtime, events, answer } = await dialogRuntime()
    const settle = () => new Promise((resolveTick) => setImmediate(resolveTick))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const prompt = runtime.command({ type: 'prompt', message: 'two-steps' })
      while (!events.includes('step-1')) await settle()
      await vi.advanceTimersByTimeAsync(65_000)
      await answer('step-1', 'openai/gpt-6.1-sol')
      while (!events.includes('step-2')) await settle()
      await vi.advanceTimersByTimeAsync(65_000)
      await answer('step-2', 'medium')

      await expect(prompt).resolves.toMatchObject({ command: 'prompt', success: true, data: { answers: ['openai/gpt-6.1-sol', 'medium'] } })
    } finally {
      vi.useRealTimers()
    }
  })

  it('fails a dialog-held prompt promptly when the agent exits', async () => {
    const { request, events } = await dialogRuntime()
    const prompt = request({ type: 'prompt', message: 'two-steps' }, 60_000)
    await waitUntil(() => events.includes('step-1'))
    void request({ type: 'exit' }, 60_000).catch(() => undefined)
    await expect(prompt).rejects.toThrow(/RPC exited \(3\)/)
  })
})

describe('desktop link peer cleanup', () => {
  it('releases late attachments when a peer disconnects while attaching and handles auth timeout', async () => {
    vi.useFakeTimers()
    try {
      const onTimeout = vi.fn()
      const onRelease = vi.fn()
      const peer = createDesktopLinkPeerLifecycle({ authTimeoutMs: 50, onTimeout, onRelease })
      expect(peer.getSnapshot().matches('awaitingAuth')).toBe(true)

      peer.send({ type: 'ATTACH_START' })
      expect(peer.getSnapshot().matches('attaching')).toBe(true)
      peer.send({ type: 'ATTACH_FAILED' })
      expect(peer.getSnapshot().matches('awaitingAuth')).toBe(true)

      peer.send({ type: 'ATTACH_START' })
      const attachment = { runtimeId: 'rt-1', release: vi.fn() }
      peer.send({ type: 'ATTACH_SUCCEEDED', attachment })
      expect(peer.getSnapshot().matches('attached')).toBe(true)

      peer.send({ type: 'DETACH' })
      expect(peer.getSnapshot().matches('awaitingAuth')).toBe(true)
      expect(onRelease).toHaveBeenCalledWith(attachment)

      // Late attach completion after DISCONNECT must release immediately
      peer.send({ type: 'ATTACH_START' })
      peer.send({ type: 'DISCONNECT' })
      expect(peer.getSnapshot().matches('detached')).toBe(true)
      const late = { runtimeId: 'rt-2', release: vi.fn() }
      peer.send({ type: 'ATTACH_SUCCEEDED', attachment: late })
      expect(peer.getSnapshot().matches('detached')).toBe(true)
      expect(onRelease).toHaveBeenCalledWith(late)

      // Auth timeout transitions to detached and invokes onTimeout
      const timedOutPeer = createDesktopLinkPeerLifecycle({ authTimeoutMs: 50, onTimeout, onRelease })
      await vi.advanceTimersByTimeAsync(60)
      expect(timedOutPeer.getSnapshot().matches('detached')).toBe(true)
      expect(onTimeout).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

})

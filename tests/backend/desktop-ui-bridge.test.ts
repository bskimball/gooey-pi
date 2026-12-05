import { afterEach, describe, expect, it } from 'vitest'
import { DesktopUiBridge } from '../../apps/desktop/electron/main/desktop-ui-bridge'
import type { DesktopUiCommand } from '../../packages/core/src/types/api'

async function callBridge(url: string, token: string, method: string, params: Record<string, unknown> = {}) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ method, params }),
  })
  return { status: response.status, body: (await response.json()) as { ok: boolean; result?: unknown; error?: string } }
}

describe('DesktopUiBridge', () => {
  let bridge: DesktopUiBridge | null = null

  afterEach(async () => {
    await bridge?.stop()
    bridge = null
  })

  it('forwards validated set/get commands with bound sessionFile and returns renderer result', async () => {
    const received: DesktopUiCommand[] = []
    bridge = new DesktopUiBridge({
      sendCommand: (command) => {
        received.push(command)
        queueMicrotask(() => {
          bridge?.handleResult({
            requestId: command.requestId,
            applied: true,
            layout: {
              view: command.view ?? 'session',
              inspectorOpen: true,
              inspectorTab: command.inspectorTab ?? 'changes',
              inspectorExpanded: false,
              sidebarOpen: true,
              terminalOpen: false,
              activeSessionFile: command.sessionFile,
            },
          })
        })
        return true
      },
    })
    await bridge.start()

    const env = bridge.environmentFor({ cwd: '/repo' })
    bridge.bindSession(env.APEX_DESKTOP_UI_TOKEN, '/sessions/active.jsonl')

    const setRes = await callBridge(env.APEX_DESKTOP_UI_URL!, env.APEX_DESKTOP_UI_TOKEN!, 'set', {
      inspectorTab: 'changes',
      inspectorOpen: true,
      reason: 'Showing git diff for review',
    })
    expect(setRes.status).toBe(200)
    expect(setRes.body.ok).toBe(true)
    expect(received).toHaveLength(1)
    expect(received[0]).toMatchObject({
      action: 'set',
      sessionFile: '/sessions/active.jsonl',
      inspectorTab: 'changes',
      inspectorOpen: true,
      reason: 'Showing git diff for review',
    })
    expect(setRes.body.result).toMatchObject({
      applied: true,
      layout: { view: 'session', inspectorTab: 'changes', inspectorOpen: true },
    })

    const getRes = await callBridge(env.APEX_DESKTOP_UI_URL!, env.APEX_DESKTOP_UI_TOKEN!, 'get')
    expect(getRes.status).toBe(200)
    expect(getRes.body.ok).toBe(true)
    expect(received[1]).toMatchObject({ action: 'get', sessionFile: '/sessions/active.jsonl' })
  })

  it('rejects empty set payloads and invalid enum values', async () => {
    bridge = new DesktopUiBridge({ sendCommand: () => true })
    await bridge.start()
    const env = bridge.environmentFor({ cwd: '/repo' })

    const emptyRes = await callBridge(env.APEX_DESKTOP_UI_URL!, env.APEX_DESKTOP_UI_TOKEN!, 'set', {})
    expect(emptyRes.body.ok).toBe(false)
    expect(emptyRes.body.error).toMatch(/At least one layout field/)

    const badTab = await callBridge(env.APEX_DESKTOP_UI_URL!, env.APEX_DESKTOP_UI_TOKEN!, 'set', { inspectorTab: 'invalid' })
    expect(badTab.body.ok).toBe(false)
    expect(badTab.body.error).toMatch(/inspectorTab/)

    const badView = await callBridge(env.APEX_DESKTOP_UI_URL!, env.APEX_DESKTOP_UI_TOKEN!, 'set', { view: 'nowhere' })
    expect(badView.body.ok).toBe(false)
    expect(badView.body.error).toMatch(/view/)
  })

  it('returns window_unavailable when no renderer window is active', async () => {
    bridge = new DesktopUiBridge({ sendCommand: () => false })
    await bridge.start()
    const env = bridge.environmentFor({ cwd: '/repo' })

    const res = await callBridge(env.APEX_DESKTOP_UI_URL!, env.APEX_DESKTOP_UI_TOKEN!, 'set', { inspectorTab: 'files' })
    expect(res.body).toEqual({ ok: true, result: { applied: false, reason: 'window_unavailable' } })
  })

  it('returns renderer_timeout when renderer does not respond in time', async () => {
    bridge = new DesktopUiBridge({ sendCommand: () => true, timeoutMs: 25 })
    await bridge.start()
    const env = bridge.environmentFor({ cwd: '/repo' })

    const res = await callBridge(env.APEX_DESKTOP_UI_URL!, env.APEX_DESKTOP_UI_TOKEN!, 'get')
    expect(res.body).toEqual({ ok: true, result: { applied: false, reason: 'renderer_timeout' } })
  })
})

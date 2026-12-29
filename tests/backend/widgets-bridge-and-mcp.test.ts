import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { WidgetBridgeEvent } from 'apex-core/widgets'
import { ApexNativeMcpBridge } from '../../apps/desktop/electron/main/native-harnesses/mcp-bridge'
import { WidgetsBridge } from '../../apps/desktop/electron/main/widgets/agent-bridge'
import { WidgetsStoreService } from '../../apps/desktop/electron/main/widgets/store'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('WidgetsBridge actions and session isolation', () => {
  it('supports list, save, open, status, set_state, delete, and close via HTTP broker', async () => {
    const projectDir = makeTempDir('widgets-bridge-proj-')
    const store = new WidgetsStoreService({ globalRoot: makeTempDir('widgets-bridge-global-') })
    const events: WidgetBridgeEvent[] = []
    const bridge = new WidgetsBridge({
      store,
      emitEvent: (event) => events.push(event),
    })

    await bridge.start()
    try {
      const env = bridge.environmentFor({ cwd: projectDir, sessionPath: '/sessions/a.jsonl' })
      expect(env.APEX_WIDGETS_URL).toMatch(/^http:\/\/127\.0\.0\.1:/)
      expect(env.APEX_WIDGETS_TOKEN).toBeTruthy()

      const call = async (params: Record<string, unknown>) => {
        const res = await fetch(env.APEX_WIDGETS_URL!, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${env.APEX_WIDGETS_TOKEN}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ method: 'call', params }),
        })
        return (await res.json()) as { ok: boolean; result?: Record<string, unknown>; error?: string }
      }

      const emptyList = await call({ action: 'list' })
      expect(emptyList.ok).toBe(true)
      expect(emptyList.result?.widgets).toEqual([])

      const saved = await call({
        action: 'save',
        slug: 'pomodoro',
        title: 'Pomodoro Timer',
        description: '25/5 focus timer',
        html: '<h1>Pomodoro</h1>',
        state: { minutes: 25 },
      })
      expect(saved.ok).toBe(true)

      const opened = await call({ action: 'open', slug: 'pomodoro' })
      expect(opened.ok).toBe(true)
      expect(events.some((e) => e.type === 'open' && e.slug === 'pomodoro')).toBe(true)

      const status = await call({ action: 'status' })
      expect(status.ok).toBe(true)
      expect((status.result?.state as { open: boolean; activeSlug?: string })).toMatchObject({
        open: true,
        activeSlug: 'pomodoro',
      })
      expect(status.result?.activeState).toEqual({ minutes: 25 })

      // Another session must fail closed and not see session A's open widget
      expect(bridge.stateFor('/sessions/other.jsonl')).toEqual({ open: false, updatedAt: 0 })

      const updatedState = await call({ action: 'set_state', state: { minutes: 10, running: true } })
      expect(updatedState.ok).toBe(true)
      expect(store.readState(projectDir, 'pomodoro')).toEqual({ minutes: 10, running: true })
      expect(events.some((e) => e.type === 'state-changed' && e.slug === 'pomodoro')).toBe(true)

      const closed = await call({ action: 'close' })
      expect(closed.ok).toBe(true)
      expect(events.some((e) => e.type === 'close')).toBe(true)
      expect(bridge.stateFor('/sessions/a.jsonl').open).toBe(false)

      const deleted = await call({ action: 'delete', slug: 'pomodoro' })
      expect(deleted.ok).toBe(true)
      expect(store.listWidgets(projectDir).widgets).toEqual([])
    } finally {
      await bridge.stop()
      store.dispose()
    }
  })

  it('fails closed on unbound open/close and rejects invalid initial state before mutating disk', async () => {
    const projectDir = makeTempDir('widgets-bridge-failclosed-')
    const store = new WidgetsStoreService({ globalRoot: makeTempDir('widgets-bridge-global-') })
    const events: WidgetBridgeEvent[] = []
    const bridge = new WidgetsBridge({
      store,
      emitEvent: (event) => events.push(event),
    })

    try {
      // Save an existing widget first
      store.saveWidget(projectDir, { slug: 'existing', title: 'Original', html: '<p>original</p>' })

      // Unbound open/close must reject without emitting any UI event
      await expect(bridge.execute({ cwd: projectDir }, { action: 'open', slug: 'existing' }))
        .rejects.toThrow(/session is not bound/i)
      await expect(bridge.execute({ cwd: projectDir }, { action: 'close' }))
        .rejects.toThrow(/session is not bound/i)
      expect(events).toEqual([])

      // Oversized initial state on save must NOT overwrite existing widget HTML/manifest
      await expect(bridge.execute(
        { cwd: projectDir, sessionFile: '/sessions/a.jsonl' },
        {
          action: 'save',
          slug: 'existing',
          title: 'Corrupted',
          html: '<p>mutated</p>',
          state: { huge: 'x'.repeat(300 * 1024) },
        },
      )).rejects.toThrow(/exceeds/)

      const unchanged = store.readWidget(projectDir, 'existing')
      expect(unchanged?.html).toBe('<p>original</p>')
      expect(unchanged?.widget.title).toBe('Original')

      // Non-JSON initial state on a new widget must NOT create index.html on disk
      await expect(bridge.execute(
        { cwd: projectDir, sessionFile: '/sessions/a.jsonl' },
        {
          action: 'save',
          slug: 'never-created',
          title: 'Bad',
          html: '<p>should not write</p>',
          state: new Map([['bad', 1]]),
        },
      )).rejects.toThrow(/plain JSON/)
      expect(store.readWidget(projectDir, 'never-created')).toBeNull()
    } finally {
      store.dispose()
    }
  })
})

describe('Native MCP bridge widget tools', () => {
  it('exposes and executes apex_widget_* tools', async () => {
    const projectDir = makeTempDir('widgets-mcp-proj-')
    const store = new WidgetsStoreService({ globalRoot: makeTempDir('widgets-mcp-global-') })
    const events: WidgetBridgeEvent[] = []
    const widgetsBridge = new WidgetsBridge({
      store,
      emitEvent: (event) => events.push(event),
    })

    const mcp = new ApexNativeMcpBridge({
      widgets: {
        list: (cwd) => store.listWidgets(cwd),
        call: (scope, params) => widgetsBridge.execute(scope, params),
      },
    })
    await mcp.start()
    try {
      const tenant = mcp.registerTenant({
        cwd: projectDir,
        engine: 'codex-app-server',
        threadFile: 'native://codex/thread-1',
      })
      const post = async (body: unknown) => {
        const res = await fetch(tenant.url, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${tenant.token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify(body),
        })
        return (await res.json()) as { result?: { tools?: Array<{ name: string }>; isError?: boolean; content?: Array<{ text?: string }> } }
      }

      const listed = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
      const names = (listed.result?.tools ?? []).map((t) => t.name)
      expect(names).toEqual([
        'apex_widget_list',
        'apex_widget_status',
        'apex_widget_save',
        'apex_widget_set_state',
        'apex_widget_open',
        'apex_widget_close',
      ])

      const saveRes = await post({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'apex_widget_save',
          arguments: { slug: 'checklist', title: 'Release Checklist', html: '<ul><li>Ship</li></ul>', state: { done: 1 } },
        },
      })
      expect(saveRes.result?.isError).toBe(false)

      const openRes = await post({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'apex_widget_open', arguments: { slug: 'checklist' } },
      })
      expect(openRes.result?.isError).toBe(false)
      expect(events.some((e) => e.type === 'open' && e.slug === 'checklist')).toBe(true)

      const setStateRes = await post({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'apex_widget_set_state', arguments: { slug: 'checklist', state: { done: 2 } } },
      })
      expect(setStateRes.result?.isError).toBe(false)
      expect(store.readState(projectDir, 'checklist')).toEqual({ done: 2 })

      const listRes = await post({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'apex_widget_list', arguments: {} },
      })
      expect(listRes.result?.isError).toBe(false)
      expect(listRes.result?.content?.[0]?.text).toContain('checklist')

      const closeRes = await post({
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { name: 'apex_widget_close', arguments: {} },
      })
      expect(closeRes.result?.isError).toBe(false)
      expect(events.some((e) => e.type === 'close')).toBe(true)

      // Unbound tenant (no threadFile) must fail closed on apex_widget_open / apex_widget_close
      const unboundTenant = mcp.registerTenant({
        cwd: projectDir,
        engine: 'codex-app-server',
      })
      const postUnbound = async (body: unknown) => {
        const res = await fetch(unboundTenant.url, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${unboundTenant.token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify(body),
        })
        return (await res.json()) as { result?: { isError?: boolean; content?: Array<{ text?: string }> } }
      }
      const eventsBefore = events.length
      const unboundOpen = await postUnbound({
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'apex_widget_open', arguments: { slug: 'checklist' } },
      })
      const unboundClose = await postUnbound({
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: { name: 'apex_widget_close', arguments: {} },
      })
      expect(unboundOpen.result?.isError).toBe(true)
      expect(unboundClose.result?.isError).toBe(true)
      expect(events.length).toBe(eventsBefore)
    } finally {
      await mcp.close()
      store.dispose()
    }
  })
})

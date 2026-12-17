import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentBrowserService } from '../../apps/desktop/electron/main/browser/agent-service'
import { ExtensionBrowserBridge } from 'apex-core/browser/extension-bridge'
import { callMethod, probeBroker } from 'apex-core/browser/extension-bridge-client'

const bridges: ExtensionBrowserBridge[] = []
afterEach(async () => { await Promise.all(bridges.splice(0).map(bridge => bridge.stop())) })
async function fixture(kind: 'desktop' | 'vscode' = 'desktop') {
  const bridge = new ExtensionBrowserBridge({ port: 0, bridgeKind: kind })
  bridges.push(bridge)
  await bridge.start()
  const base = `http://127.0.0.1:${bridge.port}`
  const hello = await fetch(`${base}/v1/extension/hello`)
  const { token } = await hello.json() as { token: string }
  return { bridge, base, token }
}

async function stubExtension(
  base: string,
  token: string,
  respond?: (command: { id: string; method: string; params: Record<string, unknown> }) => Promise<unknown> | unknown,
) {
  const controller = new AbortController()
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
  const stream = await fetch(`${base}/v1/extension/events`, { headers, signal: controller.signal })
  const reader = stream.body!.getReader()
  const commands: Array<{ id: string; method: string; params: Record<string, unknown> }> = []
  let nextId = 100
  const pump = (async () => {
    let buffer = ''
    const decoder = new TextDecoder()
    try {
      while (true) {
        const part = await reader.read()
        if (part.done) break
        buffer += decoder.decode(part.value, { stream: true })
        while (true) {
          const boundary = buffer.indexOf('\n\n')
          if (boundary < 0) break
          const message = buffer.slice(0, boundary)
          buffer = buffer.slice(boundary + 2)
          if (!message.startsWith('data: ')) continue
          const command = JSON.parse(message.slice(6)) as typeof commands[number]
          commands.push(command)
          try {
            const result = respond ? await respond(command) : command.method === 'create_tab' ? nextId++ : true
            await fetch(`${base}/v1/extension/result`, { method: 'POST', headers, body: JSON.stringify({ id: command.id, result }) })
          } catch (error) {
            await fetch(`${base}/v1/extension/result`, { method: 'POST', headers, body: JSON.stringify({ id: command.id, error: error instanceof Error ? error.message : String(error) }) })
          }
        }
      }
    } catch { /* Explicitly aborted by the test. */ }
  })()
  return { commands, stop: async () => { controller.abort(); await pump } }
}

describe('extension broker HTTP contract', () => {
  it('reuses the broker token, refreshes once on a rejected read and never replays execute', async () => {
    const { base } = await fixture()
    const client = new ExtensionBrowserBridge()
    bridges.push(client)
    const originalFetch = globalThis.fetch
    const requests = vi.spyOn(globalThis, 'fetch')
      .mockImplementationOnce(originalFetch) // Broker discovery.
      .mockResolvedValueOnce(Response.json({ token: 'expired' }))
    const paths = () => requests.mock.calls.map(([url]) => String(url).split('/').at(-1))
    try {
      await client.startOrConnect(undefined, base)
      expect(paths()).toEqual(['status', 'hello', 'tab-state', 'hello', 'tab-state'])
      requests.mockClear()
      await client.refreshState()
      expect(paths()).toEqual(['tab-state'])
      requests.mockClear()
      requests.mockResolvedValueOnce(Response.json({}, { status: 401 }))
        .mockImplementationOnce(originalFetch)
        .mockResolvedValueOnce(Response.json({}, { status: 401 }))
      await client.refreshState()
      expect(paths()).toEqual(['tab-state', 'hello', 'tab-state'])
      requests.mockClear()
      requests.mockResolvedValueOnce(Response.json({ error: 'unauthorized' }, { status: 401 }))
      await expect(client.call('create_tab', { url: 'https://example.com/' })).rejects.toThrow('unauthorized')
      expect(paths()).toEqual(['execute'])
    } finally { requests.mockRestore() }
  })

  it('only announces remote tab updates when metadata changes', async () => {
    const { bridge, base } = await fixture()
    const tab = { chromeTabId: 5, sessionFile: 'session', url: 'https://a.test/', title: 'A' }
    const remote = { ...tab, loading: true }
    bridge.setContext(() => ({ tabs: [remote] }))
    const client = new ExtensionBrowserBridge()
    bridges.push(client)
    client.setContext(() => ({ tabs: [tab] }))
    const event = vi.fn()
    const changed = vi.fn()
    client.onEvent(event)
    client.onChanged(changed)
    await client.startOrConnect(undefined, base)
    event.mockClear()
    changed.mockClear()
    await client.refreshState()
    expect(event).not.toHaveBeenCalled()
    expect(changed).not.toHaveBeenCalled()
    remote.loading = false
    await client.refreshState()
    expect(event).toHaveBeenCalledWith(expect.objectContaining({ type: 'tab_updated', loading: false }))
    await client.refreshState()
    expect(event).toHaveBeenCalledOnce()
    expect(changed).toHaveBeenCalledOnce()
  })

  it('connects a second transport without starting its server and attributes and merges both apps tabs', async () => {
    const { bridge, base, token } = await fixture('vscode')
    bridge.setContext(() => ({ activeSessionKey: 'broker-session', tabs: [] }))
    const extension = await stubExtension(base, token)
    const client = new ExtensionBrowserBridge()
    bridges.push(client)
    client.setContext(() => ({ activeSessionKey: 'client-session', tabs: [] }))
    try {
      await client.startOrConnect(undefined, base)
      expect(client.port).toBe(bridge.port)
      expect(client.isConnected()).toBe(true)
      const localId = await bridge.call('create_tab', { url: 'https://local.example' }, 'broker-session')
      const clientId = await client.call('create_tab', { url: 'https://client.example' }, 'client-session')
      await client.call('sync_tab_state', { activeSessionKey: 'client-session', tabs: [{ chromeTabId: clientId, sessionFile: 'client-session' }] })
      await bridge.call('sync_tab_state', { activeSessionKey: 'broker-session', tabs: [{ chromeTabId: localId, sessionFile: 'broker-session' }] })
      const sync = extension.commands.at(-1)!
      expect(sync.params.tabs).toEqual(expect.arrayContaining([
        expect.objectContaining({ chromeTabId: clientId, sessionKey: 'client-session' }),
        expect.objectContaining({ chromeTabId: localId, sessionKey: 'broker-session' }),
      ]))
      const state = await fetch(`${base}/v1/extension/tab-state`, { headers: { Authorization: `Bearer ${token}` } })
      expect(await state.json()).toMatchObject({ tabs: expect.arrayContaining([expect.objectContaining({ chromeTabId: clientId, sessionKey: 'client-session' })]) })
      expect((await fetch(`${base}/v1/extension/tab-state`)).status).toBe(401)
      const events: Record<string, unknown>[] = []
      bridge.onEvent(event => events.push(event))
      await fetch(`${base}/v1/extension/event`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'tab_updated', chromeTabId: clientId, title: 'Client' }) })
      expect(events[0].sessionKey).toBe('client-session')

      // The popup's destination follows the latest session either app synced, with that app's label.
      await client.call('sync_tab_state', { activeSessionKey: 'client-session', activeSessionLabel: 'Apex desktop · repo · Fix the build', tabs: [] })
      expect(extension.commands.at(-1)!.params).toMatchObject({ activeSessionKey: 'client-session', activeSessionLabel: 'Apex desktop · repo · Fix the build' })
      expect(await (await fetch(`${base}/v1/extension/hello`)).json()).toMatchObject({ activeSessionKey: 'client-session', activeSessionLabel: 'Apex desktop · repo · Fix the build' })
    } finally { await extension.stop() }
  })

  it('polls only while a client session is active and stops on session end and disposal', async () => {
    const { base } = await fixture()
    const client = new ExtensionBrowserBridge()
    bridges.push(client)
    await client.startOrConnect(undefined, base)
    const refresh = vi.spyOn(client, 'refreshState').mockResolvedValue(undefined)
    vi.useFakeTimers()
    try {
      await vi.advanceTimersByTimeAsync(4000)
      expect(refresh).not.toHaveBeenCalled()
      await client.setActiveSession('session')
      expect(refresh).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(2000)
      expect(refresh).toHaveBeenCalledTimes(2)
      await client.setActiveSession(null)
      await vi.advanceTimersByTimeAsync(4000)
      expect(refresh).toHaveBeenCalledTimes(2)
      await client.setActiveSession('session')
      await client.stop()
      await vi.advanceTimersByTimeAsync(4000)
      expect(refresh).toHaveBeenCalledTimes(3)
      const local = new ExtensionBrowserBridge({ port: 0 })
      const localRefresh = vi.spyOn(local, 'refreshState')
      await local.setActiveSession('session')
      await vi.advanceTimersByTimeAsync(4000)
      expect(localRefresh).not.toHaveBeenCalled()
    } finally { vi.useRealTimers(); refresh.mockRestore() }
  })
  it('exposes only unauthenticated identity and permits native loopback calls', async () => {
    const { base } = await fixture()
    const response = await fetch(`${base}/v1/extension/status`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, bridge: 'apex', version: 1, kind: 'desktop' })
    const loopback = await fetch(`${base}/v1/extension/status`, { headers: { Origin: 'http://127.0.0.1:1234' } })
    expect(loopback.status).toBe(403)
  })
  it('rejects loopback web Origins on every extension route', async () => {
    const { base, token } = await fixture()
    for (const route of ['status', 'hello', 'connect', 'events', 'event', 'result', 'tab-state', 'execute']) {
      expect((await fetch(`${base}/v1/extension/${route}`, { headers: { Origin: 'http://localhost:3000', Authorization: `Bearer ${token}` } })).status).toBe(403)
    }
  })

  it('keeps Chrome pause and unpair authoritative over stale snapshots', async () => {
    const { bridge, base, token } = await fixture()
    const extension = await stubExtension(base, token)
    const event = async (body: Record<string, unknown>) => fetch(`${base}/v1/extension/event`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    try {
      await event({ type: 'tab_paired', chromeTabId: 1, paused: true })
      await bridge.call('sync_tab_state', { tabs: [{ chromeTabId: 1, paused: false }] }, undefined, true)
      expect(extension.commands.at(-1)?.params.tabs).toMatchObject([{ chromeTabId: 1, paused: true }])
      await event({ type: 'tab_unpaired', chromeTabId: 1 })
      await bridge.call('sync_tab_state', { tabs: [{ chromeTabId: 1, paused: false }] }, undefined, true)
      expect(extension.commands.at(-1)?.params.tabs).toEqual([])
      await event({ type: 'tab_paired', chromeTabId: 1, paused: false })
      await bridge.call('sync_tab_state', { tabs: [] })
      expect(extension.commands.at(-1)?.params.tabs).toMatchObject([{ chromeTabId: 1 }])
    } finally { await extension.stop() }
  })

  it('releases shared tabs without forwarding close and prevents refresh resurrection', async () => {
    const { bridge, base, token } = await fixture()
    const extension = await stubExtension(base, token)
    bridge.setContext(() => ({ activeSessionKey: 'session', tabs: [{ chromeTabId: 1, sessionFile: 'session' }] }))
    try {
      await callMethod('release_tab', { chromeTabId: 1 }, token, base)
      for (const remote of [false, true]) await bridge.call('sync_tab_state', { tabs: [{ chromeTabId: 1, sessionFile: 'session' }] }, undefined, remote)
      const state = await fetch(`${base}/v1/extension/tab-state`, { headers: { Authorization: `Bearer ${token}` } })
      expect(await state.json()).toMatchObject({ tabs: [] })
      expect(extension.commands.every(command => command.method === 'sync_tab_state')).toBe(true)
      expect(extension.commands.at(-1)?.params.tabs).toEqual([])
    } finally { await extension.stop() }
  })

  it('re-probes after losing the fixed-port startup race', async () => {
    const { bridge: winner, base } = await fixture('vscode')
    const loser = new ExtensionBrowserBridge({ port: winner.port! })
    bridges.push(loser)
    const originalFetch = globalThis.fetch
    // First probe misses the broker, as when both apps probe before either binds.
    const probe = vi.spyOn(globalThis, 'fetch').mockImplementation(originalFetch)
      .mockImplementationOnce(async () => new Response('{}', { status: 404 }))
    const start = vi.spyOn(loser, 'start')
    await loser.startOrConnect('vscode', base)
    probe.mockRestore()
    expect(start).toHaveBeenCalledOnce()
    expect(loser.port).toBe(winner.port)
  })

  it('replicates a broker selection to a desktop client and clears it when the owner navigates', async () => {
    const session = resolve('/sessions/a.jsonl')
    const selected = { selector: '#save', tagName: 'button', id: 'save', classes: [], text: 'Save', rect: { x: 0, y: 0, width: 1, height: 1 } }
    let tabs: Array<Record<string, unknown>> = [{ chromeTabId: 7, sessionKey: session, sessionFile: session, url: 'https://a.test/', title: 'A', selection: selected, picking: true }]
    const { bridge, base, token } = await fixture('vscode')
    const headers = { Authorization: `Bearer ${token}` }
    const extension = await stubExtension(base, token)
    bridge.setContext(() => ({ activeSessionKey: session, tabs }))
    const desktopBridge = new ExtensionBrowserBridge()
    bridges.push(desktopBridge)
    const desktop = new AgentBrowserService({ getGuest: () => undefined, extensionBridge: desktopBridge })
    try {
      await desktop.setActiveSession(session)
      await desktopBridge.startOrConnect(undefined, base)
      await desktop.setActiveSession(session)
      expect(desktop.state().tabs[0]).toMatchObject({ selection: selected, picking: true, url: 'https://a.test/' })
      const replaced = { ...selected, selector: '#new', id: 'new' }
      tabs = [{ chromeTabId: 7, sessionKey: session, sessionFile: session, url: 'https://a.test/', title: 'A', selection: replaced, picking: true }]
      await fetch(`${base}/v1/extension/tab-state`, { headers })
      await desktopBridge.refreshState()
      expect(desktop.state().tabs[0]?.selection).toMatchObject({ selector: '#new' })
      tabs = [{ chromeTabId: 7, sessionKey: session, sessionFile: session, url: 'https://b.test/', title: 'B' }]
      await fetch(`${base}/v1/extension/tab-state`, { headers })
      await desktopBridge.refreshState()
      await desktopBridge.refreshState()
      expect(desktop.state().tabs[0]?.url).toBe('https://b.test/')
      expect(desktop.state().tabs[0]?.selection).toBeUndefined()
      expect(desktop.state().tabs[0]?.picking).toBeUndefined()
      expect(await desktop.listTabs(session)).toMatchObject({ tabs: [{ url: 'https://b.test/' }] })
      expect((await desktop.listTabs(session)).tabs).not.toEqual([expect.objectContaining({ selection: expect.anything() })])
    } finally {
      desktop.beginShutdown()
      await extension.stop()
    }
  })

  it('shares tabs with a desktop client while Chrome reconnects and replicates sanitized captures', async () => {
    const session = resolve('/sessions/remote.jsonl')
    const { bridge, base, token } = await fixture('vscode')
    bridge.setContext(() => ({ activeSessionKey: 'other-session', tabs: [] }))
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    const post = (body: Record<string, unknown>) => fetch(`${base}/v1/extension/event`, { method: 'POST', headers, body: JSON.stringify(body) })
    await post({ type: 'tab_paired', chromeTabId: 8, sessionKey: session, url: 'https://remote.test/' })
    await post({ type: 'element_selected', chromeTabId: 8, pageUrl: 'https://remote.test/', element: { selector: '#card', tagName: 'ARTICLE', text: 'Weekly\u0000 limit', rect: { x: 0, y: 0, width: 100, height: 100 } } })
    const remoteBridge = new ExtensionBrowserBridge()
    bridges.push(remoteBridge)
    const desktop = new AgentBrowserService({ getGuest: () => undefined, extensionBridge: remoteBridge })
    try {
      await desktop.setActiveSession(session)
      await remoteBridge.startOrConnect(undefined, base)
      expect(remoteBridge.isConnected()).toBe(false)
      expect((await desktop.listTabs(session)).tabs).toEqual([expect.objectContaining({ selection: expect.objectContaining({ selector: '#card', tagName: 'article', text: 'Weekly limit' }) })])
      await post({ type: 'tab_updated', chromeTabId: 8, url: 'https://remote.test/next' })
      await remoteBridge.refreshState()
      expect(desktop.state().tabs[0]?.selection).toBeUndefined()

      const nextSession = resolve('/sessions/next.jsonl')
      await desktop.setActiveSession(nextSession)
      expect(await (await fetch(`${base}/v1/extension/hello`)).json()).toMatchObject({ activeSessionKey: nextSession })
      const extension = await stubExtension(base, token)
      try {
        expect((await post({ type: 'tab_paired', chromeTabId: 9, url: 'https://next.test/' })).status).toBe(200)
        await remoteBridge.refreshState()
        expect(desktop.state().tabs.find((tab) => tab.chromeTabId === 9)).toMatchObject({ sessionFile: nextSession })
      } finally { await extension.stop() }
    } finally { desktop.beginShutdown() }
  })

  it('enforces user takeover during remote-broker create_tab immediately and deduplicates concurrent refresh', async () => {
    const session = resolve('/sessions/remote-takeover.jsonl')
    const { bridge, base, token } = await fixture('vscode')
    bridge.setContext(() => ({ activeSessionKey: session, tabs: [] }))
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    const post = (body: Record<string, unknown>) => fetch(`${base}/v1/extension/event`, { method: 'POST', headers, body: JSON.stringify(body) })
    const remoteBridge = new ExtensionBrowserBridge()
    bridges.push(remoteBridge)
    const desktop = new AgentBrowserService({ getGuest: () => undefined, extensionBridge: remoteBridge })
    let paused = false
    const extension = await stubExtension(base, token, async (command) => {
      if (command.method === 'create_tab') {
        paused = true
        await post({ type: 'tab_updated', chromeTabId: 77, url: 'https://initial.remote/', title: 'Initial', loading: true })
        // Simulate the 2-second poll discovering Chrome tab 77 with earlier metadata before redirect + takeover.
        await remoteBridge.refreshState()
        await post({ type: 'tab_updated', chromeTabId: 77, url: 'https://redirected.remote/', title: 'Remote Redirect', loading: false })
        await post({ type: 'tab_pause_changed', chromeTabId: 77, paused: true, reason: 'user_input' })
        return 77
      }
      if (command.method === 'sync_tab_state' && command.params.chromeTabId === 77 && typeof command.params.paused === 'boolean') {
        paused = command.params.paused
        return true
      }
      if (paused) throw new Error('Tab is paused by the user.')
      if (command.method === 'evaluate') return JSON.stringify({ url: 'https://resumed.remote/', title: 'Resumed', innerWidth: 1280, innerHeight: 720 })
      return true
    })
    const snapshots: Array<ReturnType<AgentBrowserService['state']>> = []
    const unsubscribe = desktop.onDidChange((state) => snapshots.push(state))
    try {
      await desktop.setActiveSession(session)
      await remoteBridge.startOrConnect(undefined, base)
      const pending = await desktop.openTab(session, {})
      await expect(desktop.navigate(session, { tabId: pending.tabId, url: 'https://initial.remote/' })).rejects.toThrow('Tab is paused by the user.')
      expect(desktop.state().tabs.filter((tab) => tab.chromeTabId === 77)).toHaveLength(1)
      expect(snapshots.at(-1)?.tabs.find((tab) => tab.chromeTabId === 77)).toMatchObject({
        url: 'https://redirected.remote/',
        title: 'Remote Redirect',
        paused: true,
      })
      await desktop.setTabPaused(session, String(pending.tabId), false)
      const resumed = await desktop.navigate(session, { tabId: pending.tabId, url: 'https://resumed.remote/' })
      expect(resumed.url).toBe('https://resumed.remote/')
      expect(desktop.state().tabs.filter((tab) => tab.chromeTabId === 77)).toHaveLength(1)
    } finally {
      unsubscribe()
      desktop.beginShutdown()
      await extension.stop()
    }
  })

  it('still enforces takeover if remote snapshot hydration fails after create_tab', async () => {
    const session = resolve('/sessions/remote-hydration-fail.jsonl')
    const { bridge, base, token } = await fixture('vscode')
    bridge.setContext(() => ({ activeSessionKey: session, tabs: [] }))
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    const post = (body: Record<string, unknown>) => fetch(`${base}/v1/extension/event`, { method: 'POST', headers, body: JSON.stringify(body) })
    const remoteBridge = new ExtensionBrowserBridge()
    bridges.push(remoteBridge)
    const desktop = new AgentBrowserService({ getGuest: () => undefined, extensionBridge: remoteBridge })
    const realFetch = globalThis.fetch
    let failNextTabState = false
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      if (failNextTabState && String(input).endsWith('/v1/extension/tab-state')) {
        failNextTabState = false
        return Promise.reject(new Error('transient timeout'))
      }
      return realFetch(input, init)
    })
    const extension = await stubExtension(base, token, async (command) => {
      if (command.method === 'create_tab') {
        await post({ type: 'tab_pause_changed', chromeTabId: 78, paused: true, reason: 'user_input' })
        failNextTabState = true
        return 78
      }
      if (command.method === 'evaluate') throw new Error('Tab is paused by the user. Ask the user to resume agent control or wait until they finish.')
      return true
    })
    try {
      await desktop.setActiveSession(session)
      await remoteBridge.startOrConnect(undefined, base)
      const pending = await desktop.openTab(session, {})
      await expect(desktop.navigate(session, { tabId: pending.tabId, url: 'https://hydration-fail.remote/' })).rejects.toThrow('Tab is paused by the user.')
      expect(extension.commands.filter((command) => command.method === 'navigate')).toHaveLength(0)
    } finally {
      fetchSpy.mockRestore()
      desktop.beginShutdown()
      await extension.stop()
    }
  })

  it('transfers remote tab ownership when a tab is unpaired and re-paired to another session between polls', async () => {
    const sessionA = resolve('/sessions/remote-owner-a.jsonl')
    const sessionB = resolve('/sessions/remote-owner-b.jsonl')
    const { bridge, base, token } = await fixture('vscode')
    bridge.setContext(() => ({ activeSessionKey: sessionA, tabs: [] }))
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    const post = (body: Record<string, unknown>) => fetch(`${base}/v1/extension/event`, { method: 'POST', headers, body: JSON.stringify(body) })
    const remoteBridge = new ExtensionBrowserBridge()
    bridges.push(remoteBridge)
    const desktop = new AgentBrowserService({ getGuest: () => undefined, extensionBridge: remoteBridge })
    try {
      await desktop.setActiveSession(sessionA)
      await post({ type: 'tab_paired', chromeTabId: 79, sessionKey: sessionA, url: 'https://owner-a.remote/' })
      await remoteBridge.startOrConnect(undefined, base)
      expect(desktop.state().tabs.find((tab) => tab.chromeTabId === 79)).toMatchObject({ sessionFile: sessionA })

      await desktop.setActiveSession(sessionB)
      await post({ type: 'tab_unpaired', chromeTabId: 79 })
      await post({ type: 'tab_paired', chromeTabId: 79, sessionKey: sessionB, url: 'https://owner-b.remote/' })
      await remoteBridge.refreshState()
      expect(desktop.state().tabs.filter((tab) => tab.chromeTabId === 79)).toEqual([
        expect.objectContaining({ chromeTabId: 79, sessionFile: sessionB, url: 'https://owner-b.remote/' }),
      ])
    } finally {
      desktop.beginShutdown()
    }
  })

  it('rejects remote create_tab when authoritative tab-state omits the unpaired tab', async () => {
    const session = resolve('/sessions/remote-omitted.jsonl')
    const { bridge, base, token } = await fixture('vscode')
    bridge.setContext(() => ({ activeSessionKey: session, tabs: [] }))
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    const post = (body: Record<string, unknown>) => fetch(`${base}/v1/extension/event`, { method: 'POST', headers, body: JSON.stringify(body) })
    const remoteBridge = new ExtensionBrowserBridge()
    bridges.push(remoteBridge)
    const desktop = new AgentBrowserService({ getGuest: () => undefined, extensionBridge: remoteBridge })
    const realFetch = globalThis.fetch
    let unpairOnNextTabState = false
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (unpairOnNextTabState && String(input).endsWith('/v1/extension/tab-state')) {
        unpairOnNextTabState = false
        await post({ type: 'tab_unpaired', chromeTabId: 80 })
      }
      return realFetch(input, init)
    })
    const extension = await stubExtension(base, token, async (command) => {
      if (command.method === 'create_tab') {
        unpairOnNextTabState = true
        return 80
      }
      return true
    })
    try {
      await desktop.setActiveSession(session)
      await remoteBridge.startOrConnect(undefined, base)
      const pending = await desktop.openTab(session, {})
      await expect(desktop.navigate(session, { tabId: pending.tabId, url: 'https://omitted.remote/' })).rejects.toThrow('not shared with Apex')
      expect(desktop.state().tabs.some((tab) => tab.chromeTabId === 80)).toBe(false)
    } finally {
      fetchSpy.mockRestore()
      desktop.beginShutdown()
      await extension.stop()
    }
  })

  it('rejects and removes stale binding when remote snapshot fails and evaluate reports unshared tab', async () => {
    const session = resolve('/sessions/remote-unshared-eval.jsonl')
    const { bridge, base, token } = await fixture('vscode')
    bridge.setContext(() => ({ activeSessionKey: session, tabs: [] }))
    const remoteBridge = new ExtensionBrowserBridge()
    bridges.push(remoteBridge)
    const desktop = new AgentBrowserService({ getGuest: () => undefined, extensionBridge: remoteBridge })
    const realFetch = globalThis.fetch
    let failNextTabState = false
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      if (failNextTabState && String(input).endsWith('/v1/extension/tab-state')) {
        failNextTabState = false
        return Promise.reject(new Error('transient timeout'))
      }
      return realFetch(input, init)
    })
    const extension = await stubExtension(base, token, async (command) => {
      if (command.method === 'create_tab') {
        failNextTabState = true
        return 81
      }
      if (command.method === 'evaluate') throw new Error('This browser tab is not shared with Apex')
      return true
    })
    try {
      await desktop.setActiveSession(session)
      await remoteBridge.startOrConnect(undefined, base)
      const pending = await desktop.openTab(session, {})
      await expect(desktop.navigate(session, { tabId: pending.tabId, url: 'https://unshared-eval.remote/' })).rejects.toThrow('not shared with Apex')
      expect(desktop.state().tabs.some((tab) => tab.chromeTabId === 81)).toBe(false)
      // A stale sync_tab_state containing tab 81 must not restore the revoked binding.
      await bridge.call('sync_tab_state', { tabs: [{ chromeTabId: 81, sessionKey: session, url: 'https://unshared-eval.remote/', paused: false }] }, session, true)
      await remoteBridge.refreshState()
      expect(desktop.state().tabs.some((tab) => tab.chromeTabId === 81)).toBe(false)
      // An explicit new pairing still succeeds.
      await fetch(`${base}/v1/extension/event`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'tab_paired', chromeTabId: 81, sessionKey: session, url: 'https://repaired.remote/' }),
      })
      await remoteBridge.refreshState()
      expect(desktop.state().tabs.find((tab) => tab.chromeTabId === 81)).toMatchObject({ url: 'https://repaired.remote/' })
    } finally {
      fetchSpy.mockRestore()
      desktop.beginShutdown()
      await extension.stop()
    }
  })

  it('deduplicates direct openTab binding when a refresh occurs during post-create snapshot hydration', async () => {
    const session = resolve('/sessions/remote-opentab-dedup.jsonl')
    const { bridge, base, token } = await fixture('vscode')
    bridge.setContext(() => ({ activeSessionKey: session, tabs: [] }))
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    const post = (body: Record<string, unknown>) => fetch(`${base}/v1/extension/event`, { method: 'POST', headers, body: JSON.stringify(body) })
    const remoteBridge = new ExtensionBrowserBridge()
    bridges.push(remoteBridge)
    const desktop = new AgentBrowserService({ getGuest: () => undefined, extensionBridge: remoteBridge })
    const realFetch = globalThis.fetch
    let triggerRefreshOnce = false
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (triggerRefreshOnce && String(input).endsWith('/v1/extension/tab-state')) {
        triggerRefreshOnce = false
        await remoteBridge.refreshState()
      }
      return realFetch(input, init)
    })
    const extension = await stubExtension(base, token, async (command) => {
      if (command.method === 'create_tab') {
        triggerRefreshOnce = true
        return 82
      }
      return true
    })
    try {
      await desktop.setActiveSession(session)
      await remoteBridge.startOrConnect(undefined, base)
      await desktop.openTab(session, { url: 'https://opentab-dedup.remote/' })
      expect(desktop.state().tabs.filter((tab) => tab.chromeTabId === 82)).toHaveLength(1)
      await post({ type: 'tab_unpaired', chromeTabId: 82 })
      await remoteBridge.refreshState()
      expect(desktop.state().tabs.filter((tab) => tab.chromeTabId === 82)).toHaveLength(0)
    } finally {
      fetchSpy.mockRestore()
      desktop.beginShutdown()
      await extension.stop()
    }
  })

  it('rejects a malicious status Origin', async () => {
    const { base } = await fixture()
    expect((await fetch(`${base}/v1/extension/status`, { headers: { Origin: 'https://evil.example' } })).status).toBe(403)
  })
  it('probes the broker kind and handles unavailable brokers without throwing', async () => {
    const { base } = await fixture('vscode')
    expect(await probeBroker(base)).toEqual({ running: true, version: 1, kind: 'vscode' })
    expect(await probeBroker('http://127.0.0.1:0')).toEqual({ running: false })
  })
  it('requires an execute token and rejects browser Origins', async () => {
    const { base, token } = await fixture()
    const request = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method: 'create_tab', params: {} }) }
    expect((await fetch(`${base}/v1/extension/execute`, request)).status).toBe(401)
    for (const Origin of ['https://evil.example', 'http://127.0.0.1:1234', `chrome-extension://${'a'.repeat(32)}`]) {
      expect((await fetch(`${base}/v1/extension/execute`, { ...request, headers: { ...request.headers, Authorization: `Bearer ${token}`, Origin } })).status).toBe(403)
    }
  })
  it('returns a typed error for tab commands without a connected extension', async () => {
    const { base, token } = await fixture()
    for (const command of [
      { method: 'create_tab', params: {} },
      { method: 'sync_tab_state', params: { activeSessionKey: 'session', chromeTabId: 1, paused: true } },
    ]) {
      const response = await fetch(`${base}/v1/extension/execute`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(command) })
      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({ error: 'extension_not_connected' })
    }
  })
  it('dispatches client commands through the real SSE result correlation', async () => {
    const { base, token } = await fixture()
    const controller = new AbortController()
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    const stream = await fetch(`${base}/v1/extension/events`, { headers, signal: controller.signal })
    const reader = stream.body!.getReader()
    try {
      await reader.read()
      const result = callMethod('create_tab', { url: 'https://example.com' }, token, base)
      const message = await reader.read()
      const command = JSON.parse(new TextDecoder().decode(message.value).trim().slice(6)) as { id: string; method: string; params: unknown }
      expect(command.method).toBe('create_tab')
      expect(command.params).toEqual({ url: 'https://example.com' })
      await fetch(`${base}/v1/extension/result`, { method: 'POST', headers, body: JSON.stringify({ id: command.id, result: 42 }) })
      expect(await result).toBe(42)
    } finally { controller.abort(); await reader.cancel().catch(() => undefined) }
  })
})

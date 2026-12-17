import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import * as Schema from 'effect/Schema'
import { initialTransition, transition } from 'xstate'
import { callMethod, probeBroker } from './extension-bridge-client'
import { applySharedTabEvent, sanitizeBrowserElement } from './element-selection'
import {
  extensionBridgeMachine,
  isBridgeConnected,
  isBridgeListening,
  isBridgeRemote,
  isBridgeStopped,
  type ExtensionBridgeEvent,
  type ExtensionBridgeSnapshot,
} from './extensionBridgeMachine'

/** Matches desktop-link.ts: a lost command may already have run in Chrome, so callers must not blindly retry. */
const UNKNOWN_OUTCOME = 'command outcome unknown. Do not retry automatically.'
const decodeIdentity = Schema.decodeUnknownSync(Schema.Struct({ token: Schema.NonEmptyString }))

function isDestinationSync(method: string, params: Record<string, unknown>): boolean {
  return method === 'sync_tab_state'
    && (typeof params.activeSessionKey === 'string' || params.activeSessionKey === null)
    && !('chromeTabId' in params) && !('paused' in params)
}

export interface ExtensionCommand {
  id: string
  method: string
  params: Record<string, unknown>
}
export interface ExtensionBridgeOptions {
  port?: number
  commandTimeoutMs?: number
  bridgeKind?: 'desktop' | 'vscode'
}

/** Separate from CapabilityBridge because Chrome extensions send an Origin header. */
export class ExtensionBrowserBridge {
  private server: Server | null = null
  private stream: ServerResponse | null = null
  private token = ''
  private heartbeat: NodeJS.Timeout | null = null
  private readonly pending = new Map<
    string,
    {
      resolve(value: unknown): void
      reject(error: Error): void
      timer: NodeJS.Timeout
    }
  >()
  private readonly events = new Set<(event: Record<string, unknown>) => void>()
  private readonly changes = new Set<() => void>()
  private context: () => Record<string, unknown> = () => ({})
  private readonly tabState = new Map<number, Record<string, unknown>>()
  private readonly remoteTabs = new Set<number>()
  // Desktop tab records omit loading. Retain it only for the last remote snapshot.
  private remoteLoading = new Map<number, boolean>()
  private readonly releasedTabs = new Set<number>()
  private readonly pairingGeneration = new Map<number, number>()
  private polling: NodeJS.Timeout | null = null
  private refresh: Promise<void> | null = null
  private lifecycle: ExtensionBridgeSnapshot = initialTransition(extensionBridgeMachine)[0]
  private latestSession: string | null | undefined
  private latestSessionLabel: string | null = null

  get port(): number | null {
    return this.lifecycle.context.port
  }

  private send(event: ExtensionBridgeEvent): void {
    const previousBase = this.lifecycle.context.remoteBase
    this.lifecycle = transition(extensionBridgeMachine, this.lifecycle, event)[0]
    if (this.lifecycle.context.remoteBase !== previousBase) {
      this.token = ''
      this.remoteLoading.clear()
    }
  }

  async startOrConnect(onlyKind?: 'vscode', base = 'http://127.0.0.1:29301'): Promise<void> {
    const broker = await probeBroker(base)
    if (broker.running && (!onlyKind || broker.kind === onlyKind)) {
      this.send({ type: 'CONNECT_REMOTE', base, port: Number(new URL(base).port) })
      await this.refreshState()
    } else {
      await this.start()
      if (this.port !== Number(new URL(base).port) && this.options.port !== 0) {
        let winner = await probeBroker(base)
        if (!winner.running) {
          await new Promise((resolve) => setTimeout(resolve, 100))
          winner = await probeBroker(base)
        }
        if (winner.running && (!onlyKind || winner.kind === onlyKind)) {
          await this.stop()
          this.send({ type: 'CONNECT_REMOTE', base, port: Number(new URL(base).port) })
          await this.refreshState()
        }
      }
    }
  }

  async refreshState(): Promise<void> {
    if (!isBridgeRemote(this.lifecycle)) return
    if (this.refresh) return this.refresh
    this.refresh = this.readRemoteState().finally(() => {
      this.refresh = null
    })
    return this.refresh
  }

  private async fetchRemoteState(base: string): Promise<Response> {
    const acquireToken = async () => {
      const hello = await fetch(`${base}/v1/extension/hello`, { signal: AbortSignal.timeout(500) })
      if (!hello.ok) throw new Error('Broker identity unavailable')
      this.token = decodeIdentity(await hello.json()).token
    }
    const read = () => fetch(`${base}/v1/extension/tab-state`, { headers: { Authorization: `Bearer ${this.token}` }, signal: AbortSignal.timeout(500) })
    if (!this.token) await acquireToken()
    const response = await read()
    if (response.status !== 401) return response
    await response.body?.cancel()
    this.token = ''
    await acquireToken()
    return read()
  }

  private async readRemoteState(): Promise<void> {
    const wasConnected = this.isConnected()
    let tabsChanged = false
    const emit = (event: Record<string, unknown>) => {
      tabsChanged = true
      this.emitEvent(event)
    }
    try {
      const base = this.lifecycle.context.remoteBase
      if (!base) return
      const response = await this.fetchRemoteState(base)
      if (!response.ok) throw new Error('Broker state unavailable')
      const state = (await response.json()) as { connected: boolean; tabs: Record<string, unknown>[] }
      if (!isBridgeRemote(this.lifecycle)) return
      this.send({ type: state.connected ? 'REMOTE_CONNECTED' : 'REMOTE_DISCONNECTED' })
      const context = this.context()
      const ownTabs = Array.isArray(context.tabs) ? (context.tabs as Record<string, unknown>[]) : []
      const sessions = new Set([context.activeSessionKey])
      const remaining = new Map<number, Record<string, unknown>>()
      for (const tab of ownTabs) {
        sessions.add(tab.sessionFile)
        if (typeof tab.chromeTabId === 'number') remaining.set(tab.chromeTabId, tab)
      }
      const loading = new Map<number, boolean>()
      for (const tab of state.tabs) {
        if (typeof tab.chromeTabId !== 'number' || !sessions.has(tab.sessionKey)) continue
        const existing = remaining.get(tab.chromeTabId)
        remaining.delete(tab.chromeTabId)
        if (typeof tab.loading === 'boolean') loading.set(tab.chromeTabId, tab.loading)
        if (!existing || (typeof tab.sessionKey === 'string' && existing.sessionFile !== tab.sessionKey)) emit({ ...tab, type: 'tab_paired' })
        else if (
          (typeof tab.url === 'string' && tab.url !== existing.url) ||
          (typeof tab.title === 'string' && tab.title !== existing.title) ||
          (typeof tab.loading === 'boolean' && tab.loading !== (existing.loading ?? this.remoteLoading.get(tab.chromeTabId)))
        ) {
          emit({ ...tab, type: 'tab_updated' })
        }
        if (typeof tab.paused === 'boolean' && existing?.paused !== tab.paused) emit({ ...tab, type: 'tab_pause_changed' })
        this.emitSelectionSnapshot(tab, existing, emit)
      }
      this.remoteLoading = loading
      for (const tab of remaining.values()) emit({ ...tab, type: 'tab_closed' })
    } catch {
      this.send({ type: 'REMOTE_DISCONNECTED' })
    }
    if (!isBridgeStopped(this.lifecycle) && (tabsChanged || wasConnected !== this.isConnected())) this.changed()
  }

  async setActiveSession(sessionKey: string | null): Promise<void> {
    if (!isBridgeRemote(this.lifecycle)) return
    if (this.polling) clearInterval(this.polling)
    this.polling = null
    if (sessionKey !== null) {
      this.polling = setInterval(() => {
        void this.refreshState()
      }, 2000)
      this.polling.unref?.()
      await this.refreshState()
    }
  }

  private emitEvent(event: Record<string, unknown>): void {
    for (const listener of this.events) listener(event)
  }

  private destination(context = this.context()): { activeSessionKey: string | null; activeSessionLabel: string | null } {
    if (typeof this.latestSession === 'string') {
      return { activeSessionKey: this.latestSession, activeSessionLabel: this.latestSessionLabel }
    }
    return {
      activeSessionKey: typeof context.activeSessionKey === 'string' ? context.activeSessionKey : null,
      activeSessionLabel: typeof context.activeSessionLabel === 'string' ? context.activeSessionLabel : null,
    }
  }

  private snapshot(): Record<string, unknown>[] {
    const context = this.context()
    if (Array.isArray(context.tabs)) this.rememberTabs(context.tabs)
    return [...this.tabState.values()]
  }

  private rememberTabs(tabs: unknown[], remote = false): void {
    for (const tab of tabs) {
      if (!tab || typeof tab !== 'object' || !('chromeTabId' in tab) || typeof tab.chromeTabId !== 'number') continue
      if (this.releasedTabs.has(tab.chromeTabId)) continue
      if (!remote && this.remoteTabs.has(tab.chromeTabId)) {
        // A remote sync marks the tab, but the owner still owns selection.
        this.applyOwnedSelection(tab.chromeTabId, tab as Record<string, unknown>)
        continue
      }
      if (remote) this.remoteTabs.add(tab.chromeTabId)
      const record = tab as Record<string, unknown>
      const previous = this.tabState.get(tab.chromeTabId)
      const next: Record<string, unknown> = { ...previous, ...record, paused: previous?.paused ?? record.paused, sessionKey: previous?.sessionKey ?? record.sessionKey ?? record.sessionFile }
      // Only the owning app's snapshot may set or clear a selection. A remote
      // client has not seen it yet, so its omitted field must not wipe it.
      if (remote) {
        if (previous?.selection) next.selection = previous.selection
        else delete next.selection
        if (previous?.picking === true) next.picking = true
        else delete next.picking
      } else {
        if (!record.selection) delete next.selection
        if (record.picking !== true) delete next.picking
      }
      this.tabState.set(tab.chromeTabId, next)
    }
  }

  private applyOwnedSelection(chromeTabId: number, record: Record<string, unknown>): void {
    const previous = this.tabState.get(chromeTabId)
    if (!previous) return
    if (typeof record.url === 'string') previous.url = record.url
    if (typeof record.title === 'string') previous.title = record.title
    if (record.selection) previous.selection = record.selection
    else delete previous.selection
    if (record.picking === true) previous.picking = true
    else delete previous.picking
  }

  private emitSelectionSnapshot(tab: Record<string, unknown>, existing: Record<string, unknown> | undefined, emit: (event: Record<string, unknown>) => void): void {
    const picking = tab.picking === true
    if (picking !== (existing?.picking === true)) {
      emit({ type: 'tab_picking_changed', chromeTabId: tab.chromeTabId, sessionKey: tab.sessionKey, picking })
    }
    const sameSelection = JSON.stringify(tab.selection ?? null) === JSON.stringify(existing?.selection ?? null)
    if (sameSelection) return
    emit({
      type: 'element_selected',
      chromeTabId: tab.chromeTabId,
      sessionKey: tab.sessionKey,
      pageUrl: tab.url,
      ...(tab.selection ? { element: tab.selection } : { cleared: true }),
    })
  }

  constructor(private readonly options: ExtensionBridgeOptions = {}) {}

  getTabSnapshot(chromeTabId: number): Record<string, unknown> | undefined {
    const record = this.tabState.get(chromeTabId)
    return record ? { ...record } : undefined
  }

  setContext(context: () => Record<string, unknown>): void {
    this.context = context
  }
  onEvent(listener: (event: Record<string, unknown>) => void): () => void {
    this.events.add(listener)
    return () => {
      this.events.delete(listener)
    }
  }
  onChanged(listener: () => void): () => void {
    this.changes.add(listener)
    return () => {
      this.changes.delete(listener)
    }
  }
  isConnected(): boolean {
    if (isBridgeRemote(this.lifecycle)) return isBridgeConnected(this.lifecycle)
    return isBridgeConnected(this.lifecycle) && this.stream !== null && !this.stream.destroyed
  }
  private changed(): void {
    for (const listener of this.changes) listener()
  }

  async start(): Promise<void> {
    if (isBridgeListening(this.lifecycle)) return
    this.send({ type: 'START' })
    const listen = (port: number) =>
      new Promise<void>((resolve, reject) => {
        const server = createServer((request, response) => {
          void this.handle(request, response)
        })
        server.once('error', reject)
        server.listen(port, '127.0.0.1', () => {
          server.removeListener('error', reject)
          this.server = server
          const address = server.address()
          this.send({ type: 'LISTENED', port: typeof address === 'object' && address ? address.port : null })
          resolve()
        })
      })
    try {
      await listen(this.options.port ?? 29301)
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EADDRINUSE' || this.options.port === 0) {
        this.send({ type: 'START_FAILED' })
        throw error
      }
      try {
        await listen(0)
      } catch (fallbackError) {
        this.send({ type: 'START_FAILED' })
        throw fallbackError
      }
    }
    this.changed()
  }

  private disconnect(): void {
    this.stream?.end()
    this.stream = null
    if (this.heartbeat) clearInterval(this.heartbeat)
    this.heartbeat = null
    for (const request of this.pending.values()) {
      clearTimeout(request.timer)
      request.reject(new Error(`Browser extension disconnected. Reconnect it and try again. ${UNKNOWN_OUTCOME}`))
    }
    this.pending.clear()
    this.send({ type: 'STREAM_DISCONNECTED' })
    this.changed()
  }

  async stop(): Promise<void> {
    this.send({ type: 'STOP' })
    if (this.polling) clearInterval(this.polling)
    this.polling = null
    await this.refresh
    this.disconnect()
    this.token = ''
    this.tabState.clear()
    this.remoteTabs.clear()
    this.releasedTabs.clear()
    this.pairingGeneration.clear()
    const server = this.server
    this.server = null
    if (server)
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
        server.closeAllConnections()
      })
  }

  async call(method: string, params: Record<string, unknown> = {}, sessionKey?: string, remote = false): Promise<unknown> {
    const remoteBase = this.lifecycle.context.remoteBase
    if (remoteBase) {
      const context = this.context()
      const ownerSession = sessionKey ?? (typeof context.activeSessionKey === 'string' ? context.activeSessionKey : undefined)
      const result = await callMethod(method, params, this.token, remoteBase, ownerSession)
      if (method === 'create_tab' && typeof result === 'number') {
        this.tabState.delete(result)
        let snapshot: Record<string, unknown> | undefined
        let snapshotRead = false
        try {
          const response = await this.fetchRemoteState(remoteBase)
          if (response.ok) {
            const state = (await response.json()) as { tabs?: Record<string, unknown>[] }
            snapshotRead = true
            snapshot = state.tabs?.find((tab) => tab.chromeTabId === result)
          }
        } catch {
          /* Transient snapshot failure; caller relies on describe() pause propagation. */
        }
        if (snapshotRead && !snapshot) {
          throw new Error('This browser tab is not shared with Apex')
        }
        if (snapshot) {
          if (typeof snapshot.sessionKey === 'string' && ownerSession && snapshot.sessionKey !== ownerSession) {
            throw new Error('This browser tab is not shared with Apex')
          }
          this.tabState.set(result, { ...snapshot })
        }
      }
      return result
    }
    if (method === 'release_tab' && typeof params.chromeTabId === 'number') {
      this.releasedTabs.add(params.chromeTabId)
      this.tabState.delete(params.chromeTabId)
      this.remoteTabs.delete(params.chromeTabId)
      if (this.isConnected()) await this.sendCommand('sync_tab_state', { tabs: this.snapshot() })
      return true
    }
    let pausedRollback: (() => void) | null = null
    if (method === 'sync_tab_state') {
      if ('activeSessionKey' in params) {
        this.latestSession = typeof params.activeSessionKey === 'string' ? params.activeSessionKey : null
        this.latestSessionLabel = typeof params.activeSessionLabel === 'string' ? params.activeSessionLabel.slice(0, 400) : null
      }
      // Chrome reads the destination on its next handshake. No tab commands can run offline.
      if (!this.isConnected() && isDestinationSync(method, params)) return true
      if (Array.isArray(params.tabs)) {
        this.rememberTabs(params.tabs, remote)
        params = { ...params, tabs: this.snapshot() }
      }
      // setTabPaused sends a targeted command, not a tabs snapshot.
      // Explicit user intent may change pause state; stale snapshots may not.
      if (!Array.isArray(params.tabs) && typeof params.chromeTabId === 'number' && typeof params.paused === 'boolean') {
        const tab = this.tabState.get(params.chromeTabId)
        if (tab) {
          const previous = tab.paused
          tab.paused = params.paused
          // A failed or unknown sync leaves Chrome's pause state unchanged, so the mirror must match.
          pausedRollback = () => {
            if (this.tabState.get(params.chromeTabId as number) === tab) tab.paused = previous
          }
        }
      }
    }
    let result: unknown
    const targetTabId = typeof params.chromeTabId === 'number' ? params.chromeTabId : undefined
    const beforePairing = targetTabId !== undefined ? (this.pairingGeneration.get(targetTabId) ?? 0) : 0
    try {
      result = await this.sendCommand(method, params)
    } catch (error) {
      pausedRollback?.()
      if (
        targetTabId !== undefined &&
        error instanceof Error &&
        error.message.includes('not shared with Apex') &&
        (this.pairingGeneration.get(targetTabId) ?? 0) === beforePairing
      ) {
        this.releasedTabs.add(targetTabId)
        this.tabState.delete(targetTabId)
        this.remoteTabs.delete(targetTabId)
      }
      throw error
    }
    if (method === 'create_tab' && typeof result === 'number') {
      const ownerSession = sessionKey ?? this.context().activeSessionKey
      const existing = this.tabState.get(result)
      if (this.releasedTabs.has(result) || (existing?.sessionKey && ownerSession && existing.sessionKey !== ownerSession)) {
        throw new Error('This browser tab is not shared with Apex')
      }
      if (remote) this.remoteTabs.add(result)
      this.tabState.set(result, {
        ...existing,
        chromeTabId: result,
        sessionKey: ownerSession,
        url: existing?.url ?? params.url,
        paused: existing?.paused ?? false,
      })
    }
    if (method === 'close_tab' && typeof params.chromeTabId === 'number') {
      this.tabState.delete(params.chromeTabId)
      this.remoteTabs.delete(params.chromeTabId)
    }
    return result
  }

  private sendCommand(method: string, params: Record<string, unknown>): Promise<unknown> {
    if (!this.isConnected()) return Promise.reject(new Error('Browser extension is not connected'))
    const id = randomBytes(12).toString('hex')
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Browser extension command timed out: ${method}. ${UNKNOWN_OUTCOME}`))
      }, this.options.commandTimeoutMs ?? 20_000)
      timer.unref?.()
      this.pending.set(id, { resolve, reject, timer })
      this.stream!.write(`data: ${JSON.stringify({ id, method, params } satisfies ExtensionCommand)}\n\n`)
    })
  }

  private async body(request: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of request) {
      size += chunk.length
      if (size > 8 * 1024 * 1024) throw new Error('Extension payload is too large')
      chunks.push(chunk)
    }
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an object')
    return value as Record<string, unknown>
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const origin = request.headers.origin
    if (origin && !/^chrome-extension:\/\/[a-z]{32}$/.test(origin)) {
      response.writeHead(403).end('Origin is not allowed')
      return
    }
    if (origin) response.setHeader('Access-Control-Allow-Origin', origin)
    response.setHeader('Vary', 'Origin')
    response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    response.setHeader('Cache-Control', 'no-store')
    if (request.method === 'OPTIONS') {
      response.writeHead(204).end()
      return
    }
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const json = (status: number, value: unknown) => {
      response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
    }
    try {
      if (url.pathname === '/v1/extension/status' && request.method === 'GET') {
        json(200, { ok: true, bridge: 'apex', version: 1, kind: this.options.bridgeKind ?? 'desktop' })
        return
      }
      if (url.pathname === '/v1/extension/execute' && origin) {
        json(403, { error: 'Origin is not allowed' })
        return
      }
      if ((url.pathname === '/v1/extension/hello' && request.method === 'GET') || (url.pathname === '/v1/extension/connect' && ['GET', 'POST'].includes(request.method ?? ''))) {
        if (!this.token) this.token = randomBytes(32).toString('hex')
        // Report the destination popup pairing actually uses: the latest session either app synced, else this host's.
        const context = this.context()
        json(200, { ...context, ...this.destination(context), token: this.token, tabs: this.snapshot() })
        return
      }
      if (!this.token || request.headers.authorization !== `Bearer ${this.token}`) {
        json(401, { error: 'Invalid extension token' })
        return
      }
      if (url.pathname === '/v1/extension/tab-state' && request.method === 'GET') {
        // Chrome's sync_tab_state is write-only; clients need attributed state.
        json(200, { connected: this.isConnected(), tabs: this.snapshot() })
        return
      }
      if (url.pathname === '/v1/extension/events' && request.method === 'GET') {
        this.disconnect()
        this.stream = response
        this.send({ type: 'STREAM_CONNECTED' })
        response.writeHead(200, {
          'Content-Type': 'text/event-stream',
          Connection: 'keep-alive',
        })
        // A thread switch can land after /hello but before the stream opens.
        response.write(`: connected ${JSON.stringify(this.destination())}\n\n`)
        this.heartbeat = setInterval(() => {
          response.write(': heartbeat\n\n')
        }, 15_000)
        this.heartbeat.unref?.()
        response.on('close', () => {
          if (this.stream === response) this.disconnect()
        })
        this.changed()
        return
      }
      if (request.method !== 'POST') {
        json(404, { error: 'Unknown endpoint' })
        return
      }
      const body = await this.body(request)
      if (url.pathname === '/v1/extension/execute') {
        // This server binds only to 127.0.0.1. Native clients reuse the
        // existing unauthenticated hello token, not agent capability claims.
        if (typeof body.method !== 'string' || !body.method || !body.params || typeof body.params !== 'object' || Array.isArray(body.params)) throw new TypeError('Expected method and params')
        const params = body.params as Record<string, unknown>
        if (!this.isConnected() && body.method !== 'release_tab' && !isDestinationSync(body.method, params)) {
          json(503, { error: 'extension_not_connected' })
          return
        }
        if (body.sessionKey !== undefined && typeof body.sessionKey !== 'string') throw new TypeError('Invalid sessionKey')
        json(200, { result: await this.call(body.method, params, body.sessionKey as string | undefined, true) })
        return
      }
      if (url.pathname === '/v1/extension/result') {
        if (typeof body.id !== 'string') throw new Error('Command id is required')
        const pending = this.pending.get(body.id)
        if (pending) {
          this.pending.delete(body.id)
          clearTimeout(pending.timer)
          if (typeof body.error === 'string') pending.reject(new Error(body.error))
          else pending.resolve(body.result)
        }
      } else if (url.pathname === '/v1/extension/event') {
        if (typeof body.chromeTabId === 'number') {
          if (this.releasedTabs.has(body.chromeTabId) && body.type !== 'tab_paired') {
            json(200, { ok: true })
            return
          }
          const previous = this.tabState.get(body.chromeTabId)
          // Popup pairing has no caller identity. Unregistered shared tabs
          // belong to the most recently active session across both apps; early
          // create_tab events wait for create_tab to bind the initiating session.
          const resolvedSession =
            previous?.sessionKey ??
            body.sessionKey ??
            (body.type === 'tab_paired' ? this.destination().activeSessionKey : undefined)
          if (resolvedSession !== undefined) body.sessionKey = resolvedSession
          if (body.type === 'tab_paired') {
            this.releasedTabs.delete(body.chromeTabId)
            this.pairingGeneration.set(body.chromeTabId, (this.pairingGeneration.get(body.chromeTabId) ?? 0) + 1)
          }
          if (body.type === 'tab_closed' || body.type === 'tab_unpaired') {
            this.releasedTabs.add(body.chromeTabId)
            this.tabState.delete(body.chromeTabId)
            this.remoteTabs.delete(body.chromeTabId)
          } else if (!this.releasedTabs.has(body.chromeTabId)) {
            // Retain only sanitized selection state so polling clients see captures
            // even when the broker's local service does not own this tab.
            const stored = { ...body }
            delete stored.element
            delete stored.type
            const next = { ...previous, ...stored }
            delete next.element
            delete next.type
            const selectionState = {
              url: typeof previous?.url === 'string' ? previous.url : '',
              selection: sanitizeBrowserElement(previous?.selection) ?? undefined,
              picking: previous?.picking === true,
            }
            applySharedTabEvent(selectionState, body)
            if (selectionState.selection) next.selection = selectionState.selection
            else delete next.selection
            next.picking = selectionState.picking
            this.tabState.set(body.chromeTabId, next)
          }
        }
        this.emitEvent(body)
      } else {
        json(404, { error: 'Unknown endpoint' })
        return
      }
      json(200, { ok: true })
    } catch (error) {
      json(400, {
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
}

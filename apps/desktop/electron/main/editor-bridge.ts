import { randomBytes, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { basename, isAbsolute, join } from 'node:path'
import { CapabilityBridge, type CapabilityClaim } from 'apex-core/lib/capability-bridge'
import { DesktopLinkPeer, desktopCanonicalPath, desktopLinksDir } from 'apex-core/sessions/desktop-link'
import {
  EDITOR_BRIDGE_PROTOCOL_VERSION,
  decodeEditorAskPayload,
  decodeEditorBridgeContext,
  decodeEditorBridgeHello,
  editorBridgeRecordName,
  type EditorBridgeContext,
  type EditorBridgeEndpointRecord,
  type EditorBridgeOpenParams,
  type EditorWorkspaceFolder,
} from 'apex-core/sessions/editor-bridge'
import type { EditorBridgeAskEvent, EditorBridgeOpenFile, EditorBridgeState, EditorBridgeWindowState } from 'apex-core/types/api'
import { isPathWithin } from 'apex-core/validation'
import * as Schema from 'effect/Schema'
import { createActor } from 'xstate'
import { editorBridgePeerMachine } from './editorBridgePeerMachine'

const methods = Schema.Literals(['editor.context', 'editor.read', 'editor.diagnostics', 'editor.open'])
const decodeMethod = Schema.decodeUnknownSync(methods)
const decodeFolders = Schema.decodeUnknownSync(Schema.mutable(Schema.Array(
  Schema.Struct({ name: Schema.String, path: Schema.String, uri: Schema.String }),
)))

class EditorCapability extends CapabilityBridge {
  protected readonly rateLimit = 240
  protected readonly rateLimitError = 'Editor request rate limit exceeded'

  constructor(private readonly bridge: EditorBridgeServer) { super() }

  protected environmentEntries(url: string, token: string): NodeJS.ProcessEnv {
    return { APEX_EDITOR_URL: url, APEX_EDITOR_TOKEN: token }
  }

  protected dispatch(method: string, params: Record<string, unknown>, claim: CapabilityClaim): Promise<unknown> {
    return this.bridge.editorRequest(claim.cwd, decodeMethod(method), params)
  }
}

interface EditorWindow {
  peer: DesktopLinkPeer
  windowId: string
  appName: string
  workspaceFolders: EditorWorkspaceFolder[]
  canonicalRoots: string[]
  context: EditorBridgeContext | null
  updatedAt: string
  pendingRoots?: Promise<void>
}

async function canonicalRoots(folders: EditorWorkspaceFolder[]): Promise<string[]> {
  return Promise.all(folders.map(({ path }) => {
    if (!isAbsolute(path)) throw new Error('Expected an absolute VS Code workspace path')
    return desktopCanonicalPath(path)
  }))
}

function projectOpenFiles(context: EditorBridgeContext | null): EditorBridgeOpenFile[] {
  if (!context) return []
  const files = new Map<string, EditorBridgeOpenFile>()
  for (const tab of context.tabs) {
    const path = tab.path || tab.relativePath
    if (!path || (files.has(path) && !tab.active)) continue
    files.set(path, {
      path,
      relativePath: tab.relativePath || basename(path),
      active: tab.active,
      dirty: tab.dirty,
      preview: tab.preview,
    })
  }
  const openFiles = [...files.values()].sort((a, b) => Number(b.active) - Number(a.active))
  const { active } = context
  if (active && !files.has(active.path)) {
    openFiles.unshift({
      path: active.path, relativePath: active.relativePath || basename(active.path),
      active: true, dirty: active.dirty, preview: false,
    })
  }
  return openFiles.slice(0, 24)
}

function projectWindow({ windowId, appName, workspaceFolders, context, updatedAt }: EditorWindow): EditorBridgeWindowState {
  const active = context?.active
  const selection = active?.selections.find(({ text }) => text.length > 0)
  return {
    windowId,
    appName,
    workspaceFolders: workspaceFolders.map(({ name, path }) => ({ name, path })),
    activeFile: active ? {
      path: active.path,
      relativePath: active.relativePath || basename(active.path),
      languageId: active.languageId,
      dirty: active.dirty,
      line: active.cursor.line,
      column: active.cursor.column,
      selection: selection ? {
        startLine: selection.start.line, endLine: selection.end.line, text: selection.text, truncated: selection.truncated,
      } : undefined,
    } : null,
    openFiles: projectOpenFiles(context),
    tabCount: context?.tabs.length ?? 0,
    updatedAt,
  }
}

export class EditorBridgeServer {
  readonly editor: CapabilityBridge = new EditorCapability(this)
  private readonly token = randomBytes(32).toString('hex')
  private readonly peers = new Set<DesktopLinkPeer>()
  private readonly windows = new Map<DesktopLinkPeer, EditorWindow>()
  private readonly stateListeners = new Set<(state: EditorBridgeState) => void>()
  private readonly askListeners = new Set<(event: EditorBridgeAskEvent) => void>()
  private readonly recordPath: string
  private server?: Server
  private lifecycle = Promise.resolve()

  constructor(private readonly authorizeCwd: (cwd: string) => Promise<string>, private readonly directory = desktopLinksDir()) {
    this.recordPath = join(directory, editorBridgeRecordName(process.pid))
  }

  start(): Promise<void> {
    const start = this.lifecycle.then(() => this.listen())
    this.lifecycle = start.catch(() => undefined)
    return start
  }

  private async listen(): Promise<void> {
    if (this.server) return
    const server = createServer(socket => this.accept(socket))
    this.server = server
    server.maxConnections = 64
    const temporary = `${this.recordPath}.${randomBytes(8).toString('hex')}.tmp`
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 })
      await this.editor.start()
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Cannot determine editor bridge port')
      const record: EditorBridgeEndpointRecord = {
        version: EDITOR_BRIDGE_PROTOCOL_VERSION, pid: process.pid, port: address.port, token: this.token,
      }
      await writeFile(temporary, JSON.stringify(record), { mode: 0o600, flag: 'wx' })
      await rename(temporary, this.recordPath)
    } catch (error) {
      await this.close()
      throw error
    } finally {
      await rm(temporary, { force: true })
    }
  }

  stop(): Promise<void> {
    const stop = this.lifecycle.then(() => this.close())
    this.lifecycle = stop.catch(() => undefined)
    return stop
  }

  private async close(): Promise<void> {
    const server = this.server
    if (!server) return
    this.server = undefined
    const closed = new Promise<void>(resolve => server.close(() => resolve()))
    for (const peer of this.peers) peer.close()
    await Promise.all([closed, this.editor.stop(), rm(this.recordPath, { force: true })])
  }

  private accept(socket: Socket): void {
    const peer = new DesktopLinkPeer(socket)
    this.peers.add(peer)
    const actor = createActor(editorBridgePeerMachine)
    actor.subscribe({ complete: () => peer.close() })
    peer.onClose = () => {
      actor.send({ type: 'CLOSE' })
      this.peers.delete(peer)
      if (this.windows.delete(peer)) this.notifyState()
    }
    actor.start()
    peer.onRequest = async (method, params) => {
      if (method === 'hello' && actor.getSnapshot().matches('awaitingHello')) {
        actor.send({ type: 'HELLO' })
        try {
          const hello = decodeEditorBridgeHello(params)
          if (!timingSafeEqual(Buffer.from(hello.token), Buffer.from(this.token))) throw new Error('Invalid editor token')
          const roots = await canonicalRoots(hello.workspaceFolders)
          actor.send({ type: 'AUTHENTICATED' })
          if (!actor.getSnapshot().matches('connected')) throw new Error('Editor disconnected during hello')
          this.update({
            peer, windowId: hello.windowId, appName: hello.appName ?? 'VS Code',
            workspaceFolders: hello.workspaceFolders, canonicalRoots: roots, context: null, updatedAt: new Date().toISOString(),
          })
          return { ok: true }
        } catch (error) {
          peer.close()
          throw error
        }
      }
      const window = this.windows.get(peer)
      if (!window || method !== 'ask') throw new Error('Unsupported editor bridge request')
      const event = decodeEditorAskPayload(params)
      const [path, root] = await Promise.all([desktopCanonicalPath(event.path), desktopCanonicalPath(event.root)])
      await window.pendingRoots
      if (!this.windows.has(peer) || !window.canonicalRoots.includes(root) || !isPathWithin(root, path)) {
        throw new Error('File is outside this VS Code workspace')
      }
      for (const listener of this.askListeners) listener(event)
      return { ok: true }
    }
    peer.onEvent = event => {
      const window = this.windows.get(peer)
      if (!window) return peer.close()
      if (event.type === 'context_changed') {
        window.context = decodeEditorBridgeContext(event.context)
        this.update(window)
      } else if (event.type === 'workspaces_changed') {
        const folders = decodeFolders(event.workspaceFolders)
        // Revoke old roots immediately. Only the latest change may publish new ones.
        window.canonicalRoots = []
        const pending = canonicalRoots(folders).then(roots => {
          if (!this.windows.has(peer) || window.pendingRoots !== pending) return
          window.workspaceFolders = folders
          window.canonicalRoots = roots
          this.update(window)
        }).catch(() => { if (window.pendingRoots === pending) peer.close() })
        window.pendingRoots = pending
      }
    }
  }

  private update(window: EditorWindow): void {
    window.updatedAt = new Date().toISOString()
    // Map iteration breaks ties even when two windows update within one millisecond.
    this.windows.delete(window.peer)
    this.windows.set(window.peer, window)
    this.notifyState()
  }

  private async findWindowForPath(targetPath: string) {
    const path = await desktopCanonicalPath(targetPath).catch(() => null)
    if (!path) return null
    let match: { window: EditorWindow; root: string } | null = null
    for (const window of this.windows.values()) {
      for (const root of window.canonicalRoots) {
        if (isPathWithin(root, path) && (!match || root.length >= match.root.length)) match = { window, root }
      }
    }
    return match
  }

  private snapshot(match?: EditorWindow): EditorBridgeState {
    return {
      connected: this.windows.size > 0,
      matchingWindow: match ? projectWindow(match) : null,
      windows: Array.from(this.windows.values(), projectWindow),
    }
  }

  async getState(cwd?: string): Promise<EditorBridgeState> {
    return this.snapshot(cwd ? (await this.findWindowForPath(cwd))?.window : undefined)
  }

  private notifyState(): void {
    const state = this.snapshot()
    for (const listener of this.stateListeners) listener(state)
  }

  onStateChanged(listener: (state: EditorBridgeState) => void): () => void {
    this.stateListeners.add(listener)
    return () => this.stateListeners.delete(listener)
  }

  onAsk(listener: (event: EditorBridgeAskEvent) => void): () => void {
    this.askListeners.add(listener)
    return () => this.askListeners.delete(listener)
  }

  async editorRequest(cwd: string, method: typeof methods.Type, params: Record<string, unknown> = {}): Promise<unknown> {
    const authorized = await this.authorizeCwd(cwd)
    const match = await this.findWindowForPath(authorized)
    if (!match) throw new Error('No connected VS Code window matches this project. Open the project in VS Code with the Apex extension enabled.')
    return match.window.peer.request(method, { ...params, cwd: authorized }, method === 'editor.diagnostics' ? 5000 : undefined)
  }

  async openFile(filePath: string, options?: Omit<EditorBridgeOpenParams, 'cwd' | 'path' | 'uri'>): Promise<boolean> {
    const match = await this.findWindowForPath(filePath)
    if (!match) return false
    const { peer } = match.window
    try {
      await peer.request('editor.open', { ...options, cwd: match.root, path: filePath, preserveFocus: options?.preserveFocus ?? false })
      return true
    } catch (error) {
      if (peer.socket.destroyed) return false
      throw error
    }
  }
}

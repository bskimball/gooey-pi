import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { canonicalSessionPath } from 'apex-core/session-paths'
import { DEFAULT_MESSAGE_ENTER_ACTION } from 'apex-core/types/api'
import { isPathWithin, requireExistingPath } from 'apex-core/validation'
import * as vscode from 'vscode'
import { createActor, type ActorRefFrom } from 'xstate'
import { apexSessionTurnMachine, isRunActive } from './apexSessionMachine'
import { apexSessionConnectionMachine, canAct, desktopPathOf, hostConnection } from './apexSessionConnectionMachine'
import { BrowserHost } from './browser/host'
import { describeModel, describeProviders } from './model-descriptors'
import { AttachedSession } from './attached-session'
import type { ScreenshotResizer } from './browser/service'
import { editorPromptContext, scopedEditorRequest } from './editor'
import { DEFAULT_INK_BLOOM, readInkBloomConfig } from './ink-bloom-config'
import { PiRpc, resolvePi } from './pi-rpc'
import type { HostMessage, HostState, PromptImage, QueuedPrompt, RuntimeCommand, ThinkingLevel, TranscriptOp, WebviewMessage } from './protocol'
import { assertSessionFree, sessionOwnerLabels, VsCodeRuntimeOwner } from './runtime-owner'
import { isWorkspaceProject, listSessions, readSessionMetadata, readSessionTranscript, sessionBucket, sessionTranscriptOps, workspacePath } from './session-catalog'

type Json = Record<string, unknown>

// Event types pi-desktop's transcript reducer (src/lib/events/reduce.ts) consumes; everything else stays host-side.
const TRANSCRIPT_EVENTS = new Set([
  'agent_start',
  'agent_end',
  'turn_start',
  'message_update',
  'message_end',
  'tool_execution_start',
  'tool_execution_update',
  'tool_execution_end',
  'compaction_start',
  'compaction_end',
  'auto_retry_start',
  'auto_retry_end',
  'retry_fallback_applied',
  'model_change',
  'custom_message',
  'extension_error',
  'error',
])
const DIALOG_METHODS = new Set(['select', 'confirm', 'input', 'editor'])
// Events that keep streaming into the same assistant row; anything else may finalize it.
const SAME_SEGMENT_EVENTS = new Set(['message_update', 'tool_execution_start', 'tool_execution_update', 'tool_execution_end', 'turn_start', 'apex_noop'])

const asRecord = (value: unknown): Json | undefined => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : undefined)
const asString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)

function parseCompactCommand(text: string): { customInstructions?: string } | undefined {
  const trimmed = text.trim()
  if (trimmed === '/compact') return {}
  if (trimmed.startsWith('/compact ')) {
    const customInstructions = trimmed.slice(9).trim()
    return customInstructions ? { customInstructions } : {}
  }
  return undefined
}

/** One pi RPC process plus the transcript log the webview replays. */
export class ApexSession implements vscode.Disposable {
  private rpc: PiRpc | undefined
  private stopping: Promise<void> = Promise.resolve()
  private shutdown: Promise<void> | undefined
  private ops: TranscriptOp[] = []
  private pendingOps: TranscriptOp[] = []
  private flushTimer: NodeJS.Timeout | undefined
  private latestToolUpdate = new Map<string, number>()
  private uiQueue: Json[] = []
  private statuses = new Map<string, string>()
  private statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50)
  private turnActorRef: ActorRefFrom<typeof apexSessionTurnMachine> | undefined
  private readonly connectionActor = createActor(apexSessionConnectionMachine).start()
  private startup: Promise<void> = Promise.resolve()
  private seq = 0
  private currentPath: string | null = null
  private readonly owner = new VsCodeRuntimeOwner(() => this.cwd, () => this.rpc?.pid)
  private readonly sessionRoot?: string
  private state: HostState = {
    status: 'starting',
    homeDir: homedir(),
    isStreaming: false,
    thinkingLevel: 'off',
    thinkingLevels: ['off'],
    models: [],
    providers: [],
    commands: [],
    statuses: {},
    queued: [],
    messageEnterAction: DEFAULT_MESSAGE_ENTER_ACTION,
    inkBloom: DEFAULT_INK_BLOOM,
  }

  private get turnActor(): ActorRefFrom<typeof apexSessionTurnMachine> {
    return (this.turnActorRef ??= createActor(apexSessionTurnMachine).start())
  }

  private get turnContext() {
    return this.turnActor.getSnapshot().context
  }

  private get queuePaused(): boolean { return this.turnContext.queuePaused }
  private set queuePaused(value: boolean) { this.turnActor.send({ type: 'PAUSE_QUEUE', paused: value }) }
  private get compacting(): boolean { return this.turnContext.compacting }
  private get promptToken(): number { return this.turnContext.promptToken }
  private get switching(): boolean { return this.turnContext.switching }
  private get localReady(): boolean { return canAct(this.connectionActor.getSnapshot()) }
  private get attached(): AttachedSession | undefined {
    const snapshot = this.connectionActor.getSnapshot()
    return snapshot.matches('attachedDesktop') ? snapshot.context.view : undefined
  }

  readonly browser: BrowserHost
  private readonly browserSessionKey = canonicalSessionPath(this.cwd)
  private browserToken: string | undefined
  private launchGeneration = 0
  private browserPortNotice = false

  constructor(
    private readonly post: (message: HostMessage) => void,
    private readonly distDirectory: string,
    private readonly storageDirectory: string,
    resizeScreenshot?: ScreenshotResizer,
  ) {
    this.statusItem.name = 'Apex'
    // The browser key is this window's folder, so every session here shares its tabs.
    this.browser = new BrowserHost(distDirectory, resizeScreenshot, async () => `VS Code · ${basename(this.cwd)}`)
    this.browser.service.onExtensionStatusChanged(() => this.postBrowser())
  }

  private postBrowser() {
    this.post({ type: 'browserState', state: this.browser.service.state(), status: this.browser.service.getExtensionStatus() })
  }

  get cwd(): string {
    return workspacePath(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? homedir())
  }

  async start() {
    const path = desktopPathOf(this.connectionActor.getSnapshot())
    if (path) {
      await this.attached?.dispose()
      try {
        if (!(await this.attachDesktop(path))) throw new Error('Desktop no longer owns this session. Select it again after Desktop starts.')
      } catch (error) { this.connectionActor.send({ type: 'DESKTOP_UNAVAILABLE', path, error: error instanceof Error ? error.message : String(error) }); this.update({ isStreaming: false }) }
      return
    }
    const generation = ++this.launchGeneration
    this.browser.capability.revoke(this.browserToken)
    this.browserToken = undefined
    const previous = this.rpc
    this.rpc = undefined
    this.stopping = this.stopping.then(() => previous?.dispose())
    await this.stopping
    if (generation !== this.launchGeneration) return
    const config = vscode.workspace.getConfiguration('apex')
    this.resetTranscript()
    this.setCurrentPath(null)
    this.uiQueue = []
    this.statuses.clear()
    this.statusItem.hide()
    this.post({ type: 'extensionUi', request: null })
    this.connectionActor.send({ type: 'START_LOCAL' })
    this.update({
      statuses: {},
      isStreaming: false,
      queued: [],
      contextUsage: undefined,
      sessionUsage: undefined,
      cwd: this.cwd,
      messageEnterAction: config.get('messageEnterAction', DEFAULT_MESSAGE_ENTER_ACTION),
      inkBloom: readInkBloomConfig(config),
    })
    let rpc: PiRpc
    let launchToken: string | undefined
    try {
      await this.browser.start()
      if (generation !== this.launchGeneration) return
      await this.browser.service.setActiveSession(this.browserSessionKey).catch((error: unknown) => {
        if (generation === this.launchGeneration) this.notice(`Could not set the browser sharing destination: ${error instanceof Error ? error.message : String(error)}`)
      })
      if (generation !== this.launchGeneration) return
      if (this.browser.bridge.port !== 29301 && !this.browserPortNotice) {
        this.browserPortNotice = true
        const notice = `Browser extension is paired with another app (port 29301 is in use); Apex bridge is on ${this.browser.bridge.port}.`
        vscode.window.setStatusBarMessage(`Apex: ${notice}`, 15000)
        this.notice(notice)
      }
      const environment: NodeJS.ProcessEnv = {
        ...this.browser.capability.environmentFor({ cwd: this.cwd, sessionPath: this.browserSessionKey }),
        APEX_BROWSER_AGENT_RUNTIME_PATH: join(this.distDirectory, 'browser-agent', 'runtime.mjs'),
        // Durable JSONL has one writer; separate launches must never open the same store.
        APEX_BROWSER_AGENT_STATE_DIR: join(this.storageDirectory, 'browser-agent', randomUUID()),
      }
      launchToken = environment.APEX_BROWSER_TOKEN
      this.browserToken = launchToken
      rpc = new PiRpc(
        resolvePi(config.get('piPath', ''), this.cwd),
        ['--mode', 'rpc', '--extension', this.browser.extensionPath, '--extension', join(this.distDirectory, 'extensions', 'apex-browser-agent.ts'), '--extension', join(this.distDirectory, 'extensions', 'editor-extension.ts')],
        this.cwd,
        (record) => {
          if (this.rpc === rpc) this.onRecord(record)
        },
        (code, stderr) => {
          this.browser.capability.revoke(launchToken)
          if (this.browserToken === launchToken) this.browserToken = undefined
          if (this.rpc !== rpc) return
          this.rpc = undefined
          this.owner.set(null)
          this.addOp({ kind: 'event', event: { type: 'runtime_exit', code } })
          this.uiQueue = []
          this.post({ type: 'extensionUi', request: null })
          this.connectionActor.send({ type: 'LOCAL_EXITED', error: `Pi stopped${code === null ? '' : ` (exit code ${code})`}.${stderr ? `\n${stderr.split('\n').slice(-6).join('\n')}` : ''}` })
          this.update({ isStreaming: false })
        },
        environment,
      )
    } catch (error) {
      this.browser.capability.revoke(launchToken)
      if (this.browserToken === launchToken) this.browserToken = undefined
      this.connectionActor.send({ type: 'LOCAL_EXITED', error: error instanceof Error ? error.message : String(error) })
      this.update({})
      return
    }
    this.rpc = rpc
    // Pi RPC has no per-command timeout, so startup is not awaited; either outcome leaves 'starting'.
    const ready = () => {
      if (this.rpc !== rpc) return
      this.connectionActor.send({ type: 'LOCAL_STARTED' })
      this.update({})
    }
    this.startup = this.refreshAll().then(ready, (error) => {
      this.notice(`Could not read Pi's state: ${error instanceof Error ? error.message : String(error)}`)
      ready()
    })
  }

  /** Resolves once Pi has exited and the session claims are released; `deactivate` returns it so VS Code waits. */
  dispose(): Promise<void> {
    if (this.shutdown) return this.shutdown
    ++this.launchGeneration
    this.turnActorRef?.stop()
    this.connectionActor.stop()
    void this.attached?.dispose()
    void this.browser.stop().catch(() => undefined)
    const previous = this.rpc
    this.rpc = undefined
    this.stopping = this.stopping.then(() => previous?.dispose())
    this.shutdown = this.stopping.then(() => this.owner.dispose())
    this.statusItem.dispose()
    clearTimeout(this.flushTimer)
    return this.shutdown
  }

  /** Applies live VS Code settings changes (Ink bloom, Enter behavior) without restarting Pi. */
  syncConfiguration() {
    const config = vscode.workspace.getConfiguration('apex')
    const patch = {
      messageEnterAction: config.get('messageEnterAction', DEFAULT_MESSAGE_ENTER_ACTION),
      inkBloom: readInkBloomConfig(config),
    }
    if (this.attached) {
      this.attached.syncConfiguration(patch)
      return
    }
    this.update(patch)
  }

  /** Sent when a webview (re)loads so it can rebuild the transcript from scratch. */
  replay() {
    this.flushOps()
    this.post({ type: 'reset', ops: this.ops })
    this.post({ type: 'state', state: this.state })
    this.post({ type: 'extensionUi', request: this.uiQueue[0] ?? null })
    this.postBrowser()
    this.post({ type: 'sessions:current', path: this.currentPath })
  }

  async handle(message: WebviewMessage) {
    if (this.attached && await this.attached.handle(message)) return
    switch (message.type) {
      case 'editor:open': {
        try {
          if (typeof message.path !== 'string' || !message.path) throw new TypeError('Source path must be a nonempty string')
          await scopedEditorRequest(this.cwd, 'editor.open', { cwd: this.cwd, uri: vscode.Uri.file(message.path).toString(), line: message.line })
          this.post({ type: 'editor:opened', requestId: message.requestId })
        } catch (error) { this.post({ type: 'editor:opened', requestId: message.requestId, error: error instanceof Error ? error.message : String(error) }) }
        return
      }
      case 'sessions:list': {
        try {
          const [sessions, owners] = await Promise.all([listSessions(this.cwd), sessionOwnerLabels().catch(() => new Map<string, string>())])
          const labeled = sessions.map((session) => (owners.has(session.path) ? { ...session, owner: owners.get(session.path) } : session))
          this.post({ type: 'sessions:list', requestId: message.requestId, sessions: labeled, currentPath: this.currentPath })
        } catch (error) {
          this.post({ type: 'sessions:list', requestId: message.requestId, sessions: [], currentPath: this.currentPath, error: error instanceof Error ? error.message : String(error) })
        }
        return
      }
      case 'sessions:read': {
        try {
          const messages = await readSessionTranscript(message.path)
          this.post({ type: 'sessions:read', requestId: message.requestId, messages })
        } catch (error) {
          this.post({ type: 'sessions:read', requestId: message.requestId, messages: [], error: error instanceof Error ? error.message : String(error) })
        }
        return
      }
      case 'sessions:switch': {
        try {
          await this.switchSession(message.path)
          this.post({ type: 'sessions:switch', requestId: message.requestId })
        } catch (error) {
          this.post({ type: 'sessions:switch', requestId: message.requestId, error: error instanceof Error ? error.message : String(error) })
        }
        return
      }
      case 'browserRequest': {
        try {
          const service = this.browser.service
          let result: unknown
          switch (message.method) {
            case 'state':
              result = service.state()
              break
            case 'getExtensionStatus':
              result = service.getExtensionStatus()
              break
            case 'setActiveSession':
              result = await service.setActiveSession(this.browserSessionKey)
              break
            case 'setTabPaused':
              result = await service.setTabPaused(this.browserSessionKey, message.tabId ?? '', message.paused)
              break
            case 'focusExtensionTab':
            case 'popOutTab':
              result = await service.focusExtensionTab(this.browserSessionKey, message.tabId ?? '')
              break
          }
          this.post({ type: 'browserResponse', requestId: message.requestId, result })
        } catch (error) {
          this.post({ type: 'browserResponse', requestId: message.requestId, error: error instanceof Error ? error.message : String(error) })
        }
        return
      }
      case 'ready':
        return this.replay()
      case 'send':
        return this.send(message.text, message.images, message.intent, message.attachEditor === false ? '' : undefined)
      case 'openChanges':
        void vscode.commands.executeCommand('workbench.view.scm')
        return
      case 'stop':
        return this.stop()
      case 'sendQueued': {
        if (this.switching || !this.rpc) return this.notice('Cannot send a queued message while switching sessions or Pi is not running.')
        const queued = this.state.queued.find((item) => item.id === message.id)
        if (!queued) return
        if (this.compacting) {
          vscode.window.setStatusBarMessage('Apex: Waiting for compaction to finish…', 6000)
          return
        }
        if (this.state.isStreaming && parseCompactCommand(queued.text)) {
          vscode.window.setStatusBarMessage('Apex: Compaction will run when the current turn finishes.', 6000)
          return
        }
        this.update({ queued: this.state.queued.filter((item) => item.id !== message.id) })
        return this.send(queued.text, queued.images ?? [], 'steer', queued.editorContext)
      }
      case 'removeQueued':
        return this.update({ queued: this.state.queued.filter((item) => item.id !== message.id) })
      case 'setModel':
        return this.setModel(message.key)
      case 'setThinking':
        return this.guard(async () => {
          await this.rpc?.command('set_thinking_level', { level: message.level })
          this.update({ thinkingLevel: message.level })
        })
      case 'extensionUiResponse':
        return this.respondToUi(message.id, message.response)
      case 'command':
        return this.runCommand(message.action)
      case 'listFiles':
        return this.listFiles(message.requestId)
      case 'openExternal':
        return this.guard(async () => {
          if (!/^(https?:|mailto:|file:)/i.test(message.url)) return
          let uri = vscode.Uri.parse(message.url)
          if (uri.scheme.toLowerCase() === 'file') {
            if (uri.authority) throw new Error('File links must refer to this computer')
            const path = await requireExistingPath(uri.fsPath)
            const root = await requireExistingPath(this.cwd)
            if (!isPathWithin(root, path)) throw new Error('File is outside the current workspace')
            uri = vscode.Uri.file(path)
          }
          if (!await vscode.env.openExternal(uri)) throw new Error(`Apex could not open ${message.url}.`)
        })
    }
  }

  async switchSession(path: string, attachToDesktop = true) {
    if (!desktopPathOf(this.connectionActor.getSnapshot()) && (!this.rpc || !this.localReady || this.state.isStreaming || this.switching)) throw new Error('Cannot switch sessions while Pi is starting, busy, or not running.')
    if (attachToDesktop && await this.attachDesktop(path)) return
    if (!attachToDesktop) await assertSessionFree(path)
    if (desktopPathOf(this.connectionActor.getSnapshot())) {
      await this.releaseDesktop()
      await this.start()
      await this.startup
      await this.refreshAll()
    }
    if (!this.rpc || !this.localReady || this.state.isStreaming || this.switching) throw new Error('Cannot switch sessions while Pi is starting, busy, or not running.')
    const rpc = this.rpc
    this.turnActor.send({ type: 'BEGIN_SWITCH' })
    this.connectionActor.send({ type: 'BEGIN_SWITCH' })
    let finishReservation: (() => void) | undefined
    let switchSent = false
    // Pi's session hooks can hold switch_session for several seconds; show that the request is in flight.
    let finishProgress!: () => void
    vscode.window.setStatusBarMessage('$(sync~spin) Apex: opening session…', new Promise<void>((resolve) => { finishProgress = resolve }))
    try {
      const target = canonicalSessionPath(path)
      if (!target.endsWith('.jsonl') || dirname(target) !== canonicalSessionPath(sessionBucket(this.cwd, this.sessionRoot))) throw new Error('Session is not in the current workspace catalog.')
      await assertSessionFree(target)
      const metadata = await readSessionMetadata(target)
      if (!metadata.projectPath || !isWorkspaceProject(metadata.projectPath, this.cwd)) throw new Error('Session belongs to a different workspace.')
      const ops = await sessionTranscriptOps(target)
      if (this.rpc !== rpc || this.state.isStreaming || !this.connectionActor.getSnapshot().matches('switching')) throw new Error('Cannot switch sessions while Pi is starting, busy, or not running.')
      const runtimeState = await rpc.command<Json>('get_state')
      if (runtimeState.isStreaming === true || runtimeState.isCompacting === true) throw new Error('Cannot switch sessions while Pi is busy.')
      finishReservation = this.owner.reserve(target)
      switchSent = true
      const result = await rpc.command<Json>('switch_session', { sessionPath: target })
      // A cancelled response confirms that the outgoing session is still held.
      if (result.cancelled === true) switchSent = false
      if (this.rpc !== rpc) throw new Error('Pi restarted while switching sessions.')
      if (result.cancelled === true) throw new Error('An extension kept the current session open.')
      this.resetTranscript()
      for (const op of ops) {
        if (op.kind === 'event') this.appendEvent(op.event)
        else this.addOp(op)
      }
      this.flushOps()
      this.setCurrentPath(target)
      this.uiQueue = []
      this.post({ type: 'extensionUi', request: null })
      this.update({ queued: [], isStreaming: false, sessionName: undefined, contextUsage: undefined, sessionUsage: undefined })
      await this.refreshAll()
    } catch (error) {
      // A failed/lost switch response cannot prove which session is attached.
      if (switchSent) await rpc.dispose()
      throw error
    } finally {
      finishProgress()
      finishReservation?.()
      this.turnActor.send({ type: 'END_SWITCH' })
      this.connectionActor.send({ type: 'END_SWITCH' })
    }
  }

  private async attachDesktop(path: string): Promise<boolean> {
    const generation = this.launchGeneration
    const metadata = await readSessionMetadata(path)
    if (this.shutdown || generation !== this.launchGeneration) throw new Error('Editor session changed during Desktop attachment.')
    if (!metadata.projectPath || !isWorkspaceProject(metadata.projectPath, this.cwd)) throw new Error('Session belongs to a different workspace. Open its VS Code folder first.')
    if (this.attached?.path === path && this.attached.isConnected) { this.attached.replay(); return true }
    const phase = this.connectionActor.getSnapshot()
    if (phase.matches('attachingDesktop')) throw new Error('A Desktop attachment is already in progress.')
    if (phase.matches('switching')) throw new Error('Cannot attach to Desktop while Pi is switching sessions.')
    const resumeLocal = this.rpc !== undefined // only a switch from ready still holds a live local Pi to fall back to
    const current = this.attached
    this.connectionActor.send({ type: 'ATTACH_DESKTOP', path, resumeLocal })
    this.update({})
    await current?.dispose()
    const fail = (error: string) => {
      const phase = this.connectionActor.getSnapshot()
      if (this.shutdown || generation !== this.launchGeneration || !phase.matches('attachingDesktop') || phase.context.path !== path) return
      this.connectionActor.send({ type: 'ATTACH_FAILED', error }); this.update({})
    }
    const view: AttachedSession = new AttachedSession(path, this.cwd, (message) => this.post(message), (error) => { this.connectionActor.send({ type: 'DESKTOP_DISCONNECTED', view, error }); this.update({}) })
    let connected = false
    try { connected = await view.connect() } catch (error) { await view.dispose(); fail(error instanceof Error ? error.message : String(error)); throw error }
    if (!connected) { await view.dispose(); fail('Desktop attachment is unavailable.'); return false }
    const changed = 'Editor session changed during Desktop attachment.'
    const latest = this.connectionActor.getSnapshot()
    if (this.shutdown || generation !== this.launchGeneration || !latest.matches('attachingDesktop') || latest.context.path !== path || !view.isConnected) { await view.dispose(); fail(changed); throw new Error(latest.context.error ?? changed) }
    this.connectionActor.send({ type: 'ATTACHED', path, view })
    this.update({})
    const attachmentGeneration = ++this.launchGeneration
    const previous = this.rpc
    this.rpc = undefined
    this.stopping = this.stopping.then(() => previous?.dispose())
    await this.stopping
    const attached = this.connectionActor.getSnapshot()
    if (this.shutdown || attachmentGeneration !== this.launchGeneration || !attached.matches('attachedDesktop') || attached.context.view !== view || !view.isConnected) { await view.dispose(); return false }
    this.owner.set(null)
    this.currentPath = path
    this.resetTranscript()
    view.replay()
    return true
  }

  /** Drops the Desktop binding; the caller decides what runs next. */
  private async releaseDesktop() { const view = this.attached; this.connectionActor.send({ type: 'RELEASE' }); await view?.dispose() }

  /** /attach keeps Desktop ownership; /open resumes a released session in this editor. */
  async openFromDesktop(path: string, attachmentOnly = false) {
    if (!this.attached && this.state.isStreaming) {
      void vscode.window.showWarningMessage('Apex: this editor has an active standalone run. Stop it before opening another session.')
      return
    }
    try {
      if (attachmentOnly) {
        ++this.launchGeneration
        const previous = this.rpc
        this.rpc = undefined
        this.stopping = this.stopping.then(() => previous?.dispose())
        await this.stopping
        this.owner.set(null)
        if (await this.attachDesktop(path)) return
        throw new Error('Desktop attachment is unavailable. Reconnect after Desktop opens the session; ownership will not be transferred.')
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (attachmentOnly) { this.connectionActor.send({ type: 'DESKTOP_UNAVAILABLE', path, error: message }); this.update({ isStreaming: false }) }
      void vscode.window.showWarningMessage(`Apex: ${message}`)
      return
    }
    if (this.state.status === 'exited' && !desktopPathOf(this.connectionActor.getSnapshot())) await this.start()
    // A cold VS Code window resolves the view, starts the browser bridge, and boots Pi first, which can take well over 15s.
    const deadline = Date.now() + 120_000
    const waiting = (async () => {
      while (!this.attached && (this.state.status === 'starting' || this.state.isStreaming || this.switching) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200))
    })()
    vscode.window.setStatusBarMessage('$(sync~spin) Apex: opening the session from Apex desktop…', waiting)
    await waiting
    try {
      await this.switchSession(path, false)
      vscode.window.setStatusBarMessage('Apex: continued the session from Apex desktop', 5000)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.notice(message)
      void vscode.window.showWarningMessage(`Apex: ${message}`)
    }
  }

  /** Releases the current session to Apex desktop by moving this window's Pi to a new, empty session. */
  async continueInDesktop() {
    if (this.attached) return void vscode.window.showInformationMessage('This session is already running in Apex Desktop. Both views remain connected.')
    const path = this.currentPath
    if (!path) return void vscode.window.showInformationMessage('Apex: this window has no saved session to hand over yet.')
    if (this.state.isStreaming) return void vscode.window.showWarningMessage('Apex: stop the current run or wait for it to finish before continuing in Apex desktop.')
    const title = (await listSessions(this.cwd).catch(() => [])).find((session) => session.path === path)?.title ?? this.state.sessionName ?? 'The session'
    await this.newSession()
    if (this.currentPath === path) return void vscode.window.showWarningMessage('Apex: the session is still open here, so it was not handed over.')
    void vscode.window.showInformationMessage(`Apex: “${title}” is free to continue in Apex desktop.`)
  }

  private setCurrentPath(path: string | null) {
    this.owner.set(path)
    if (path === this.currentPath) return
    this.currentPath = path
    this.post({ type: 'sessions:current', path })
  }

  async newSession() {
    if (desktopPathOf(this.connectionActor.getSnapshot())) { await this.releaseDesktop(); return this.start() }
    if (this.switching) {
      this.notice('Cannot create a session while switching sessions.')
      return
    }
    if (!this.rpc) return this.start()
    // Hold the local queue first: pi settles before abort responds, which would otherwise send the next queued prompt into the outgoing session.
    this.turnActor.send({ type: 'BEGIN_NEW_SESSION' })
    const rpc = this.rpc
    await this.guard(async () => {
      try {
        if (this.state.isStreaming) await this.abortRun()
        const result = await rpc.command<Json>('new_session')
        if (this.rpc !== rpc) return
        if (result?.cancelled === true) {
          this.notice('An extension kept the current session open.')
          return
        }
        this.resetTranscript()
        this.turnActor.send({ type: 'NEW_SESSION_READY' })
        this.update({ queued: [], isStreaming: false, sessionName: undefined, contextUsage: undefined, sessionUsage: undefined })
        await this.refreshAll()
      } catch (error) {
        await rpc.dispose()
        throw error
      } finally {
        this.turnActor.send({ type: 'END_SWITCH' })
      }
    })
  }

  async stop() {
    if (this.attached) { await this.attached.handle({ type: 'stop' }); return }
    if (!this.rpc || !this.state.isStreaming) return
    // Queued messages stay visible but wait for the user's next run instead of firing right after an abort.
    this.queuePaused = this.state.queued.length > 0
    await this.guard(() => this.abortRun())
  }

  /** abort alone would go on to deliver steers/follow-ups pi already holds, so clear them first and say what was dropped. */
  private async abortRun() {
    const rpc = this.rpc
    if (!rpc) return
    const cleared = await rpc.command<Json>('clear_queue').catch(() => undefined)
    await rpc.command('abort')
    const dropped = [...(Array.isArray(cleared?.steering) ? cleared.steering : []), ...(Array.isArray(cleared?.followUp) ? cleared.followUp : [])].filter(
      (text): text is string => typeof text === 'string',
    )
    if (dropped.length) this.notice(`Stopped before delivering:\n${dropped.map((text) => `• ${text}`).join('\n')}`)
  }

  private async send(text: string, images: PromptImage[], intent: 'queue' | 'steer', editorContext = editorPromptContext()) {
    if (this.switching) {
      this.notice('Cannot send a prompt while switching sessions.')
      return
    }
    const rpc = this.rpc
    if (!rpc) {
      this.notice('Pi is not running. Use Restart Pi to start it again.')
      return
    }
    const compactCommand = parseCompactCommand(text)
    if (compactCommand && images.length) {
      this.notice('/compact does not accept attachments. Remove the attachment and try again.')
      return
    }
    const imagePayload = images.length ? { images } : {}
    if (this.state.isStreaming) {
      if (compactCommand) {
        // Compacting mid-turn would abort the running turn, so it waits for the turn to settle.
        const queued: QueuedPrompt = { id: `queued-${++this.seq}`, text, intent: 'queue', timestamp: Date.now() }
        this.update({ queued: [...this.state.queued, queued] })
        if (intent === 'steer') vscode.window.setStatusBarMessage('Apex: Compaction will run when the current turn finishes.', 6000)
        return
      }
      if (this.isExtensionCommand(text)) {
        await this.guard(() => rpc.command('prompt', { message: text }))
        return
      }
      if (this.compacting) {
        // Pi rejects non-extension prompts while manual compaction is running, so hold them for the post-compaction flush.
        const queued: QueuedPrompt = { id: `queued-${++this.seq}`, text, intent: 'queue', timestamp: Date.now(), ...imagePayload, editorContext }
        this.update({ queued: [...this.state.queued, queued] })
        if (intent === 'steer') vscode.window.setStatusBarMessage('Apex: Waiting for compaction to finish…', 6000)
        return
      }
      // The Composer's queue actions resend text only, so prompts with images go to pi's own follow-up queue.
      if (intent === 'queue' && !images.length) {
        const queued: QueuedPrompt = { id: `queued-${++this.seq}`, text, intent, timestamp: Date.now(), editorContext }
        this.update({ queued: [...this.state.queued, queued] })
        return
      }
      this.addOp({ kind: 'user', id: `user-${++this.seq}`, text, ...imagePayload, timestamp: Date.now(), startAssistant: false })
      await this.guard(() => rpc.command('prompt', { message: text + editorContext, streamingBehavior: intent === 'steer' ? 'steer' : 'followUp', ...imagePayload }))
      return
    }
    let token = 0
    if (compactCommand) {
      this.turnActor.send({ type: 'BEGIN_COMPACT', assignToken: (next) => { token = next } })
      this.update({ isStreaming: true })
      let compactError: unknown
      try {
        await rpc.command('compact', compactCommand.customInstructions ? { customInstructions: compactCommand.customInstructions } : {})
      } catch (error) {
        compactError = error
      } finally {
        this.turnActor.send({
          type: 'FINISH_COMPACT',
          token,
          onSettled: (compactionEnded) => {
            if (this.rpc !== rpc) return
            if (compactError !== undefined && !compactionEnded) {
              this.notice(compactError instanceof Error ? compactError.message : String(compactError))
            }
            this.update({ isStreaming: false })
            void this.refreshStats()
            void this.guard(() => this.refreshState())
            this.flushQueue()
          },
        })
      }
      return
    }
    this.turnActor.send({ type: 'BEGIN_PROMPT', assignToken: (next) => { token = next } })
    this.addOp({ kind: 'user', id: `user-${++this.seq}`, text, ...imagePayload, timestamp: Date.now(), startAssistant: true })
    this.update({ isStreaming: true })
    try {
      const response = await rpc.command<Json>('prompt', { message: this.isExtensionCommand(text) ? text : text + editorContext, ...imagePayload })
      if (response?.disposition === 'handled') this.endOptimisticRun(token)
    } catch (error) {
      if (token !== this.promptToken) return
      this.endOptimisticRun(token)
      this.notice(error instanceof Error ? error.message : String(error))
    }
  }

  /** A prompt that started no run (handled command or rejection) leaves an empty placeholder to drop. */
  private endOptimisticRun(token = this.promptToken) {
    this.turnActor.send({
      type: 'OPTIMISTIC_SETTLED',
      token,
      onDropPlaceholder: () => this.addOp({ kind: 'event', event: { type: 'apex_drop_empty_assistant' } }),
      onFullySettled: () => {
        this.update({ isStreaming: false })
        this.flushQueue()
      },
    })
  }

  private isExtensionCommand(text: string) {
    if (!text.startsWith('/')) return false
    const name = text.slice(1).split(/\s/, 1)[0]
    return this.state.commands.some((command) => command.source === 'extension' && command.name === name)
  }

  private async setModel(key: string) {
    const model = this.state.models.find((candidate) => candidate.key === key)
    if (!model) return
    await this.guard(async () => {
      await this.rpc?.command('set_model', { provider: model.provider, modelId: model.id })
      this.update({ model: key })
      await this.refreshThinking()
    })
  }

  private async runCommand(action: { type: string; [key: string]: unknown }) {
    switch (action.type) {
      case 'new':
        return this.newSession()
      case 'restart':
        return this.start()
      case 'name': {
        const title = asString(action.title)?.trim()
        if (title)
          await this.guard(async () => {
            await this.rpc?.command('set_session_name', { name: title })
            this.update({ sessionName: title })
          })
        return
      }
      case 'copy':
        return this.guard(async () => {
          const data = await this.rpc?.command<Json>('get_last_assistant_text')
          const text = asString(data?.text)
          if (text) {
            await vscode.env.clipboard.writeText(text)
            void vscode.window.setStatusBarMessage('Apex: copied the last response', 2500)
          }
        })
      case 'session':
        return this.guard(async () => {
          const stats = await this.rpc?.command<Json>('get_session_stats')
          void vscode.window.showInformationMessage(`Apex session ${asString(stats?.sessionId) ?? ''}`, { modal: false, detail: asString(stats?.sessionFile) })
        })
      case 'settings':
        return void vscode.commands.executeCommand('workbench.action.openSettings', 'apex')
      case 'resume':
        return this.guard(async () => {
          const session = (await listSessions(this.cwd)).find((candidate) => candidate.id === action.sessionId)
          if (!session) throw new Error('That session is no longer in this workspace.')
          await this.switchSession(session.path)
        })
    }
  }

  private async listFiles(requestId: number) {
    const uris = await vscode.workspace.findFiles('**/*', undefined, 5000)
    const root = this.cwd
    const files = new Set<string>()
    const dirs = new Set<string>()
    for (const uri of uris) {
      const relative = vscode.workspace.asRelativePath(uri, false).replaceAll('\\', '/')
      if (relative.startsWith('/') || /^[a-z]:/i.test(relative) || !workspacePath(uri.fsPath).startsWith(root)) continue
      files.add(relative)
      const segments = relative.split('/')
      for (let depth = 1; depth < segments.length; depth += 1) dirs.add(segments.slice(0, depth).join('/'))
    }
    this.post({
      type: 'files',
      requestId,
      entries: [...[...dirs].sort().map((path) => ({ path, type: 'directory' as const })), ...[...files].sort().map((path) => ({ path, type: 'file' as const }))],
    })
  }

  private respondToUi(id: string, response: Json) {
    this.rpc?.respondToUi(id, response)
    this.uiQueue = this.uiQueue.filter((request) => request.id !== id)
    this.post({ type: 'extensionUi', request: this.uiQueue[0] ?? null })
  }

  private onRecord(record: Json) {
    const type = asString(record.type)
    if (type === 'extension_ui_request') return this.onExtensionUi(record)
    if (type === 'agent_start') {
      this.turnActor.send({ type: 'AGENT_START' })
      this.syncStreaming()
    }
    if (type === 'compaction_start') {
      this.turnActor.send({ type: 'COMPACTION_START', manualOrIdle: record.reason === 'manual' || !this.state.isStreaming })
      this.syncStreaming()
    }
    if (type === 'compaction_end') {
      void this.refreshStats()
      this.turnActor.send({
        type: 'COMPACTION_END',
        onExtensionCompactionSettled: () => {
          this.update({ isStreaming: false })
          void this.guard(() => this.refreshState())
          this.flushQueue()
        },
      })
    }
    if (type === 'agent_settled') {
      this.turnActor.send({
        type: 'AGENT_SETTLED',
        onSettled: () => {
          this.update({ isStreaming: false })
          void this.refreshStats()
          void this.guard(() => this.refreshState())
          this.flushQueue()
        },
      })
    }
    if (type === 'model_change') void this.guard(() => this.refreshState())
    if (type && TRANSCRIPT_EVENTS.has(type)) this.appendEvent(record)
  }

  private onExtensionUi(record: Json) {
    const method = asString(record.method)
    if (method && DIALOG_METHODS.has(method)) {
      this.uiQueue.push(record)
      if (this.uiQueue.length === 1) this.post({ type: 'extensionUi', request: record })
      return
    }
    if (method === 'notify') {
      const text = asString(record.message) ?? ''
      const kind = asString(record.notifyType)
      if (kind === 'error') void vscode.window.showErrorMessage(text)
      else if (kind === 'warning') void vscode.window.showWarningMessage(text)
      else vscode.window.setStatusBarMessage(`Apex: ${text}`, 6000)
    } else if (method === 'setStatus') {
      const key = asString(record.statusKey) ?? 'default'
      const text = asString(record.statusText)
      if (text) this.statuses.set(key, text)
      else this.statuses.delete(key)
      this.statusItem.text = [...this.statuses.values()].join('  ')
      if (this.statuses.size) this.statusItem.show()
      else this.statusItem.hide()
      this.update({ statuses: Object.fromEntries(this.statuses) })
      if (key === 'hydra' || key === 'mode') void this.guard(() => this.refreshState())
    }
  }

  /** Strip each delta to the fields the reducer reads and coalesce runs so the replay log stays small. */
  private appendEvent(record: Json) {
    if (record.type === 'message_update') {
      const delta = asRecord(record.assistantMessageEvent)
      const deltaType = asString(delta?.type)
      if (deltaType === 'text_delta' || deltaType === 'thinking_delta') {
        const text = asString(delta?.delta) ?? ''
        const last = this.pendingOps.at(-1)
        const lastDelta = last?.kind === 'event' && last.event.type === 'message_update' ? asRecord(last.event.assistantMessageEvent) : undefined
        if (lastDelta?.type === deltaType) {
          lastDelta.delta = String(lastDelta.delta) + text
          this.scheduleFlush()
          return
        }
        return this.addOp({ kind: 'event', event: { type: 'message_update', assistantMessageEvent: { type: deltaType, delta: text } } })
      }
      if (deltaType === 'toolcall_end') return this.addOp({ kind: 'event', event: { type: 'message_update', assistantMessageEvent: { type: deltaType, toolCall: delta?.toolCall } } })
      return
    }
    if (record.type === 'tool_execution_update') {
      // Each update carries the whole partial result, so only the latest per call matters.
      const id = asString(record.toolCallId)
      const index = id ? this.latestToolUpdate.get(id) : undefined
      const superseded: TranscriptOp = { kind: 'event', event: { type: 'apex_noop' } }
      if (index !== undefined && index < this.ops.length) this.ops[index] = superseded
      else if (index !== undefined) this.pendingOps[index - this.ops.length] = superseded
      if (id) this.latestToolUpdate.set(id, this.ops.length + this.pendingOps.length)
      return this.addOp({ kind: 'event', event: record })
    }
    this.addOp({ kind: 'event', event: record })
  }

  private addOp(op: TranscriptOp) {
    // Superseding is only safe while the tool's assistant row is still the live one.
    if (op.kind !== 'event' || !SAME_SEGMENT_EVENTS.has(String(op.event.type))) this.latestToolUpdate.clear()
    this.pendingOps.push(op)
    this.scheduleFlush()
  }

  private scheduleFlush() {
    this.flushTimer ??= setTimeout(() => this.flushOps(), 16)
  }

  private flushOps() {
    clearTimeout(this.flushTimer)
    this.flushTimer = undefined
    if (!this.pendingOps.length) return
    const ops = this.pendingOps
    this.pendingOps = []
    this.ops.push(...ops)
    this.post({ type: 'ops', ops })
  }

  private resetTranscript() {
    this.turnActor.send({ type: 'RESET_TRANSCRIPT' })
    clearTimeout(this.flushTimer)
    this.flushTimer = undefined
    this.ops = []
    this.pendingOps = []
    this.latestToolUpdate.clear()
    this.post({ type: 'reset', ops: [] })
  }

  private notice(text: string) {
    this.addOp({ kind: 'notice', id: `notice-${++this.seq}`, text, timestamp: Date.now() })
  }

  private flushQueue() {
    if (this.queuePaused || !this.state.queued.length) return
    const [next, ...rest] = this.state.queued
    this.update({ queued: rest })
    void this.send(next.text, next.images ?? [], 'queue', next.editorContext)
  }

  private async guard(action: () => Promise<unknown>) {
    try {
      await action()
    } catch (error) {
      this.notice(error instanceof Error ? error.message : String(error))
    }
  }

  private async refreshAll() {
    const rpc = this.rpc
    if (!rpc) return
    await this.refreshState()
    if (this.rpc !== rpc) return
    const [models, commands] = await Promise.all([rpc.command<Json>('get_available_models'), rpc.command<Json>('get_commands').catch(() => ({ commands: [] }))])
    const descriptors = (Array.isArray(models?.models) ? models.models : []).map((model) => describeModel(model as Json))
    const runtimeCommands: RuntimeCommand[] = (Array.isArray(commands?.commands) ? commands.commands : []).flatMap((value) => {
      const command = value as Json
      const name = asString(command.name)
      const source = command.source
      return name && (source === 'extension' || source === 'prompt' || source === 'skill') ? [{ name, description: asString(command.description), source }] : []
    })
    this.update({ models: descriptors, providers: describeProviders(descriptors), commands: runtimeCommands })
    await Promise.all([this.refreshThinking(), this.refreshStats()])
  }

  private async refreshState() {
    const rpc = this.rpc
    if (!rpc) return
    const state = await rpc.command<Json>('get_state')
    if (this.rpc !== rpc) return
    const model = asRecord(state?.model)
    try {
      this.setCurrentPath(asString(state?.sessionFile) ? canonicalSessionPath(String(state?.sessionFile)) : null)
    } catch (error) {
      await rpc.dispose()
      throw error
    }
    this.update({
      model: model ? `${String(model.provider)}/${String(model.id)}` : undefined,
      thinkingLevel: (asString(state?.thinkingLevel) as ThinkingLevel | undefined) ?? 'off',
      sessionName: asString(state?.sessionName),
    })
  }

  private async refreshThinking() {
    const data = await this.rpc?.command<Json>('get_available_thinking_levels')
    const levels = Array.isArray(data?.levels) ? (data.levels as ThinkingLevel[]) : ['off' as const]
    const models = this.state.models.map((model) => (model.key === this.state.model ? { ...model, availableThinkingLevels: levels } : model))
    this.update({ thinkingLevels: levels, models })
  }

  private async refreshStats() {
    const stats = await this.rpc?.command<Json>('get_session_stats').catch(() => undefined)
    if (!stats) return
    const usage = asRecord(stats.contextUsage)
    const tokens = asRecord(stats.tokens)
    this.update({
      contextUsage: usage
        ? { tokens: typeof usage.tokens === 'number' ? usage.tokens : null, contextWindow: Number(usage.contextWindow) || 0, percent: typeof usage.percent === 'number' ? usage.percent : null }
        : undefined,
      sessionUsage: {
        cost: typeof stats.cost === 'number' ? stats.cost : null,
        ...(tokens
          ? {
              tokens: {
                input: Number(tokens.input) || 0,
                output: Number(tokens.output) || 0,
                cacheRead: Number(tokens.cacheRead) || 0,
                cacheWrite: Number(tokens.cacheWrite) || 0,
                total: Number(tokens.total) || 0,
              },
            }
          : {}),
      },
    })
  }

  /** Status and connection always come from the connection machine, so no caller writes them directly. */
  private update(patch: Partial<HostState>) {
    this.state = { ...this.state, ...patch, ...hostConnection(this.connectionActor.getSnapshot()) }
    this.post({ type: 'state', state: this.state })
  }
  private syncStreaming() { this.update({ isStreaming: isRunActive(this.turnActor.getSnapshot()) }) }
}

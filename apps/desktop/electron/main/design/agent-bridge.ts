import { BrowserWindow, dialog, type WebContents } from 'electron'
import { captureApp } from './app-capture'
import * as S from 'effect/Schema'
import { CapabilityBridge, type CapabilityClaim, type CapabilityScope } from 'apex-core/lib/capability-bridge'
import {
  DesignBoardDraw,
  isDesignBoardFile,
  formatBoardSummary,
  cleanDesignFile,
  cleanWorkspaceSlug,
  formatDesignStatus,
  formatFrameDiagnosticsLines,
  hasDiagnosticIssues,
  isDesignPreset,
  type DesignBridgeEvent,
  type DesignExportFormat,
  type DesignPreset,
  type DesignState,
} from 'apex-core/design'
import { requireString } from 'apex-core/validation'
import { renderDesignExport } from './export'
import type { DesignStoreService } from './store'

export interface DesignBridgeOptions {
  store: DesignStoreService
  emitEvent(event: DesignBridgeEvent): void
}

interface ClaimBinding {
  cwd?: string
  sessionFile?: string
}

const VALID_ACTIONS = new Set(['list', 'open', 'status', 'export', 'capture', 'draw', 'clear_pins', 'close'])

export class DesignBridge extends CapabilityBridge {
  protected readonly rateLimit = 120
  protected readonly rateLimitError = 'Design API rate limit exceeded'
  private readonly bindings = new Map<string, ClaimBinding>()
  private readonly stateBySession = new Map<string, DesignState>()

  constructor(private readonly options: DesignBridgeOptions) {
    super()
  }

  protected environmentEntries(url: string, token: string): NodeJS.ProcessEnv {
    return {
      APEX_DESIGN_URL: url,
      APEX_DESIGN_TOKEN: token,
    }
  }

  override environmentFor(scope: CapabilityScope): NodeJS.ProcessEnv {
    const env = super.environmentFor(scope)
    if (env.APEX_DESIGN_TOKEN) {
      this.bindings.set(env.APEX_DESIGN_TOKEN, {
        ...(scope.cwd ? { cwd: scope.cwd } : {}),
        ...(scope.sessionPath ? { sessionFile: scope.sessionPath } : {}),
      })
    }
    return env
  }

  bindSession(token: string | undefined, sessionFile: string | undefined, cwd?: string): void {
    if (!token || !this.claimForToken(token)) return
    const existing = this.bindings.get(token) ?? {}
    this.bindings.set(token, {
      ...(cwd ? { cwd } : existing.cwd ? { cwd: existing.cwd } : {}),
      ...(sessionFile ? { sessionFile } : existing.sessionFile ? { sessionFile: existing.sessionFile } : {}),
    })
  }

  protected override onClaimRevoked(claim: CapabilityClaim): void {
    this.bindings.delete(claim.token)
  }

  private active?: { sessionFile: string; contents: WebContents; url: string }

  reportState(sessionFile: string | undefined, state: DesignState, contents?: WebContents): void {
    if (contents) this.active = sessionFile ? { sessionFile, contents, url: contents.getURL() } : undefined
    if (!sessionFile) return
    const cleanState: DesignState = {
      open: Boolean(state.open),
      ...(state.workspace ? { workspace: state.workspace } : {}),
      ...(state.workspacePath ? { workspacePath: state.workspacePath } : {}),
      ...(state.activeFile ? { activeFile: state.activeFile } : {}),
      ...(state.selection ? { selection: state.selection } : {}),
      pins: Array.isArray(state.pins) ? state.pins : [],
      ...(state.frameDiagnostics && Object.keys(state.frameDiagnostics).length ? { frameDiagnostics: state.frameDiagnostics } : {}),
      updatedAt: typeof state.updatedAt === 'number' ? state.updatedAt : Date.now(),
    }
    this.stateBySession.set(sessionFile, cleanState)
  }

  stateFor(sessionFile?: string): DesignState {
    if (sessionFile && this.stateBySession.has(sessionFile)) {
      return this.stateBySession.get(sessionFile)!
    }
    // Fail closed: never disclose another session's workspace, selection, or pins.
    return { open: false, pins: [], updatedAt: 0 }
  }

  protected async dispatch(
    method: string,
    params: Record<string, unknown>,
    claim: CapabilityClaim,
  ): Promise<unknown> {
    if (method !== 'call') throw new TypeError(`Unsupported design method ${method}`)
    const binding = this.bindings.get(claim.token)
    return this.execute({ cwd: binding?.cwd ?? claim.cwd, sessionFile: binding?.sessionFile ?? claim.sessionPath }, params)
  }

  async execute({ cwd, sessionFile }: ClaimBinding, params: Record<string, unknown>): Promise<unknown> {
    const action = requireString(params.action, 'action', { min: 1, max: 32, trim: true })
    if (!VALID_ACTIONS.has(action)) {
      throw new TypeError(`action must be one of: ${[...VALID_ACTIONS].join(', ')}`)
    }

    const { store, emitEvent } = this.options

    if (action === 'list') {
      const listing = store.listWorkspaces(cwd)
      const lines: string[] = [
        `Designs directory (${listing.scope}): ${listing.root}`,
      ]
      if (!listing.workspaces.length) {
        lines.push('No design workspaces yet. Create HTML files in <designs-dir>/<slug>/ to get started.')
      } else {
        lines.push(`Workspaces (${listing.workspaces.length}):`)
        for (const ws of listing.workspaces) {
          const frameDesc = ws.frames.length
            ? ws.frames.map((f) => `${f.file} (${f.width}×${f.height})`).join(', ')
            : 'empty'
          lines.push(`- ${ws.slug} ("${ws.name}") -> ${ws.path}`)
          lines.push(`  Frames: ${frameDesc}`)
        }
      }
      return { text: lines.join('\n'), ...listing }
    }

    if (action === 'status') {
      const state = this.stateFor(sessionFile)
      const wsInfo = state.workspace ? (store.readWorkspace(cwd, state.workspace) ?? undefined) : undefined
      const staticDiagnostics = wsInfo ? store.preflightWorkspace(cwd, wsInfo.slug) : undefined
      return {
        text: formatDesignStatus(state, wsInfo, staticDiagnostics),
        state,
        ...(wsInfo ? { workspace: wsInfo } : {}),
        ...(staticDiagnostics && Object.keys(staticDiagnostics).length ? { diagnostics: staticDiagnostics } : {}),
      }
    }

    if (action === 'capture') {
      const { workspace } = S.decodeUnknownSync(S.Struct({ workspace: S.optional(S.NonEmptyString) }))(params)
      const slug = cleanWorkspaceSlug(workspace ?? this.stateFor(sessionFile).workspace ?? 'apex-snapshots')
      if (!slug) throw new TypeError('Invalid workspace slug')
      const active = this.active
      if (!active || !sessionFile || sessionFile !== active.sessionFile) throw new Error('Open the requesting task in Apex first.')
      const { contents, url } = active
      const current = () => this.active?.sessionFile === sessionFile && this.active.contents === contents &&
        !contents.isDestroyed() && contents.getURL() === url && contents.mainFrame.url === url
      const win = current() && BrowserWindow.fromWebContents(contents)
      if (!win || !win.isVisible() || win.isMinimized()) throw new Error('Show the Apex window first.')
      const { response } = await dialog.showMessageBox(win, {
        type: 'question', buttons: ['Cancel', 'Capture window'], defaultId: 0, cancelId: 0,
        message: 'Allow this agent to capture the whole Apex window?',
        detail: `All visible panels and control labels will be saved in the Design workspace "${slug}" for ${cwd ?? 'your global workspace'} and available to the agent.`,
      })
      if (response !== 1 || !current()) throw new Error('Apex capture cancelled.')
      const result = await captureApp(store, contents, cwd, slug, current)
      emitEvent({ type: 'open', sessionFile, cwd, workspace: slug, file: result.frame.file })
      return { text: `Captured the entire Apex window including visible panels in ${slug}/${result.frame.file}`, ...result }
    }

    if (action === 'draw') {
      const { workspace, file, operation, elements = [] } = S.decodeUnknownSync(DesignBoardDraw)(params)
      const state = this.stateFor(sessionFile)
      const slug = cleanWorkspaceSlug(workspace ?? state.workspace ?? 'default')
      if (!slug) throw new TypeError('Invalid workspace')
      const active = state.workspace === slug ? state.activeFile : undefined
      const target = cleanDesignFile(file ?? (active && isDesignBoardFile(active) ? active : 'whiteboard.board.json'))
      if (!target || !isDesignBoardFile(target)) throw new TypeError('Expected a .board.json file')
      let ws = store.readWorkspace(cwd, slug) ?? store.createWorkspace(cwd, { slug, name: slug, blank: false })
      if (!ws.frames.some((f) => f.file === target)) ws = store.registerExistingFrames(cwd, slug, [target])
      if (!ws.frames.some((f) => f.file === target)) store.addFrame(cwd, slug, { file: target, kind: 'whiteboard' })
      const { document, revision } = store.readBoard(cwd, slug, target)
      const next = { ...document, elements: operation === 'clear' ? [] : operation === 'replace' ? elements : [...document.elements, ...elements] }
      const result = store.writeBoard(cwd, slug, target, next, revision)
      return { workspace: slug, file: target, ...result, summary: formatBoardSummary(next) }
    }

    if (action === 'open') {
      const state = this.stateFor(sessionFile)
      const rawSlug = typeof params.workspace === 'string' && params.workspace.trim()
        ? params.workspace.trim()
        : (state.workspace || 'default')
      const slug = cleanWorkspaceSlug(rawSlug)
      if (!slug) throw new TypeError(`Invalid workspace slug: "${rawSlug}"`)
      const preset: DesignPreset | undefined = isDesignPreset(params.preset) ? params.preset : undefined

      // Strip accidental `.apex/designs/<slug>/` prefix when agents pass project-relative paths.
      const normalizeFileForSlug = (raw: string): string | undefined => {
        const clean = cleanDesignFile(raw)
        if (!clean) return undefined
        const prefix = `.apex/designs/${slug}/`
        if (clean.toLowerCase().startsWith(prefix)) {
          return cleanDesignFile(clean.slice(prefix.length))
        }
        return clean
      }

      let ws = store.readWorkspace(cwd, slug)
      const wantedSet = new Set<string>()
      if (typeof params.file === 'string' && params.file.trim()) {
        const clean = normalizeFileForSlug(params.file)
        if (!clean) throw new TypeError(`Invalid file path: "${params.file}"`)
        wantedSet.add(clean)
      }
      if (Array.isArray(params.files)) {
        if (params.files.length > 100) throw new TypeError('files must contain at most 100 entries')
        for (const item of params.files) {
          if (typeof item !== 'string') continue
          const clean = normalizeFileForSlug(item)
          if (clean) wantedSet.add(clean)
        }
      }
      const wantedFiles = [...wantedSet]
      const requestedName = typeof params.name === 'string' && params.name.trim() ? params.name.trim() : undefined

      if (!ws) {
        ws = store.createWorkspace(cwd, {
          slug,
          name: requestedName || slug,
          preset,
          blank: wantedFiles.length === 0,
        })
      } else if (requestedName && requestedName !== ws.name) {
        ws = store.renameWorkspace(cwd, ws.slug, requestedName)
      }
      if (wantedFiles.length) {
        ws = store.registerExistingFrames(cwd, ws.slug, wantedFiles, preset)
      }

      const registered = new Set(ws.frames.map((f) => f.file))
      const missingRequested = wantedFiles.filter((f) => !registered.has(f))
      const activeFile = wantedFiles.find((f) => registered.has(f)) ?? ws.frames[0]?.file
      emitEvent({
        type: 'open',
        ...(cwd ? { cwd } : {}),
        ...(sessionFile ? { sessionFile } : {}),
        workspace: ws.slug,
        ...(activeFile ? { file: activeFile } : {}),
      })
      const nextState: DesignState = {
        ...state,
        open: true,
        workspace: ws.slug,
        workspacePath: ws.path,
        ...(activeFile ? { activeFile } : {}),
        ...(state.workspace !== ws.slug ? { selection: undefined, frameDiagnostics: undefined } : {}),
        updatedAt: Date.now(),
      }
      this.reportState(sessionFile, nextState)
      const staticDiagnostics = store.preflightWorkspace(cwd, ws.slug)
      const parts = [
        `Opened design workspace "${ws.slug}" at ${ws.path}`,
        formatDesignStatus(nextState, ws, staticDiagnostics),
      ]
      if (missingRequested.length) {
        parts.push(
          `Warning: requested file(s) were not found in ${ws.path}: ${missingRequested.join(', ')}. Pass paths relative to the workspace folder (e.g. "index.html").`,
        )
      }
      return {
        text: parts.join('\n'),
        workspace: ws,
        ...(Object.keys(staticDiagnostics).length ? { diagnostics: staticDiagnostics } : {}),
        ...(missingRequested.length ? { missingFiles: missingRequested } : {}),
      }
    }

    if (action === 'export') {
      const state = this.stateFor(sessionFile)
      const formatRaw = requireString(params.format, 'format', { min: 1, max: 16, trim: true }).toLowerCase()
      if (formatRaw !== 'html' && formatRaw !== 'png' && formatRaw !== 'pdf') {
        throw new TypeError('format must be one of: html, png, pdf')
      }
      const format = formatRaw as DesignExportFormat
      const rawSlug = typeof params.workspace === 'string' && params.workspace.trim()
        ? params.workspace.trim()
        : state.workspace
      if (!rawSlug) throw new TypeError('No active design workspace. Pass workspace: "<slug>".')
      const slug = cleanWorkspaceSlug(rawSlug)
      if (!slug) throw new TypeError(`Invalid workspace slug: "${rawSlug}"`)
      const ws = store.readWorkspace(cwd, slug)
      if (!ws) throw new Error(`Design workspace "${slug}" not found`)
      const rawFile = typeof params.file === 'string' && params.file.trim()
        ? params.file.trim()
        : (state.activeFile ?? ws.frames.find((f) => f.kind === 'html')?.file)
      if (!rawFile) throw new Error(`No HTML frame found in workspace "${slug}"`)
      const cleanedRaw = cleanDesignFile(rawFile)
      const prefix = `.apex/designs/${slug}/`
      const file = cleanedRaw && cleanedRaw.toLowerCase().startsWith(prefix)
        ? cleanDesignFile(cleanedRaw.slice(prefix.length))
        : cleanedRaw
      if (!file) throw new TypeError(`Invalid file path: "${rawFile}"`)
      const scale = params.scale === 1 ? 1 : 2
      const result = await renderDesignExport(store, { cwd, workspace: slug, file, format, scale })
      const lines = [
        `Exported ${result.file} as ${result.format.toUpperCase()} (${result.bytes} bytes) -> ${result.outputPath}`,
      ]
      if (result.diagnostics && hasDiagnosticIssues(result.diagnostics)) {
        lines.push('Render diagnostics:')
        lines.push(...formatFrameDiagnosticsLines(result.file, result.diagnostics))
      }
      return {
        text: lines.join('\n'),
        export: result,
      }
    }

    if (action === 'clear_pins') {
      let ids: string[] | undefined
      if (params.ids !== undefined) {
        if (!Array.isArray(params.ids)) throw new TypeError('ids must be a non-empty array of pin ids')
        ids = params.ids.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
        if (!ids.length) throw new TypeError('ids must be a non-empty array of pin ids')
      }
      emitEvent({
        type: 'clear-pins',
        ...(sessionFile ? { sessionFile } : {}),
        ...(ids?.length ? { ids } : {}),
      })
      const cur = this.stateFor(sessionFile)
      const remaining = ids?.length ? cur.pins.filter((p) => !ids.includes(p.id)) : []
      this.reportState(sessionFile, { ...cur, pins: remaining, updatedAt: Date.now() })
      return {
        text: ids?.length ? `Cleared ${ids.length} pin(s).` : 'Cleared all design pins.',
        remainingCount: remaining.length,
      }
    }

    // action === 'close'
    emitEvent({
      type: 'close',
      ...(sessionFile ? { sessionFile } : {}),
    })
    const cur = this.stateFor(sessionFile)
    this.reportState(sessionFile, { ...cur, open: false, updatedAt: Date.now() })
    return { text: 'Closed Design view.' }
  }
}

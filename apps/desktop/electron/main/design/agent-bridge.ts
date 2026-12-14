import { CapabilityBridge, type CapabilityClaim, type CapabilityScope } from 'apex-core/lib/capability-bridge'
import {
  cleanDesignFile,
  cleanWorkspaceSlug,
  formatDesignStatus,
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

const VALID_ACTIONS = new Set(['list', 'open', 'status', 'export', 'clear_pins', 'close'])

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

  reportState(sessionFile: string | undefined, state: DesignState): void {
    if (!sessionFile) return
    const cleanState: DesignState = {
      open: Boolean(state.open),
      ...(state.workspace ? { workspace: state.workspace } : {}),
      ...(state.workspacePath ? { workspacePath: state.workspacePath } : {}),
      ...(state.activeFile ? { activeFile: state.activeFile } : {}),
      ...(state.selection ? { selection: state.selection } : {}),
      pins: Array.isArray(state.pins) ? state.pins : [],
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
      return {
        text: formatDesignStatus(state, wsInfo),
        state,
        ...(wsInfo ? { workspace: wsInfo } : {}),
      }
    }

    if (action === 'open') {
      const state = this.stateFor(sessionFile)
      const rawSlug = typeof params.workspace === 'string' && params.workspace.trim()
        ? params.workspace.trim()
        : (state.workspace || 'default')
      const slug = cleanWorkspaceSlug(rawSlug)
      if (!slug) throw new TypeError(`Invalid workspace slug: "${rawSlug}"`)
      const preset: DesignPreset | undefined = isDesignPreset(params.preset) ? params.preset : undefined

      let ws = store.readWorkspace(cwd, slug)
      const wantedSet = new Set<string>()
      if (typeof params.file === 'string' && params.file.trim()) {
        const clean = cleanDesignFile(params.file)
        if (!clean) throw new TypeError(`Invalid file path: "${params.file}"`)
        wantedSet.add(clean)
      }
      if (Array.isArray(params.files)) {
        if (params.files.length > 100) throw new TypeError('files must contain at most 100 entries')
        for (const item of params.files) {
          if (typeof item !== 'string') continue
          const clean = cleanDesignFile(item)
          if (clean) wantedSet.add(clean)
        }
      }
      const wantedFiles = [...wantedSet]

      if (!ws) {
        ws = store.createWorkspace(cwd, {
          slug,
          name: typeof params.name === 'string' && params.name.trim() ? params.name.trim() : slug,
          preset,
          blank: wantedFiles.length === 0,
        })
      }
      if (wantedFiles.length) {
        ws = store.registerExistingFrames(cwd, ws.slug, wantedFiles, preset)
      }

      const activeFile = wantedFiles[0] ?? ws.frames[0]?.file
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
        updatedAt: Date.now(),
      }
      this.reportState(sessionFile, nextState)
      return {
        text: `Opened design workspace "${ws.slug}" at ${ws.path}\n${formatDesignStatus(nextState, ws)}`,
        workspace: ws,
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
      const file = cleanDesignFile(rawFile)
      if (!file) throw new TypeError(`Invalid file path: "${rawFile}"`)
      const scale = params.scale === 1 ? 1 : 2
      const result = await renderDesignExport(store, { cwd, workspace: slug, file, format, scale })
      return {
        text: `Exported ${result.file} as ${result.format.toUpperCase()} (${result.bytes} bytes) -> ${result.outputPath}`,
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

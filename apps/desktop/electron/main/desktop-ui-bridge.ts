import { randomUUID } from 'node:crypto'
import { CapabilityBridge, type CapabilityClaim } from 'apex-core/lib/capability-bridge'
import {
  INSPECTOR_TABS,
  WORKSPACE_VIEWS,
  type DesktopUiCommand,
  type DesktopUiCommandResult,
  type DesktopUiLayoutSnapshot,
  type InspectorTab,
  type WorkspaceView,
} from 'apex-core/types/api'
import { requireRecord, requireString } from 'apex-core/validation'

export const DESKTOP_SETTINGS_SECTIONS = [
  'general',
  'appearance',
  'agent',
  'providers',
  'voice',
  'pets',
  'browser',
  'terminal',
  'privacy',
  'about',
] as const
const SETTINGS_SECTIONS = new Set<string>(DESKTOP_SETTINGS_SECTIONS)
const VALID_VIEWS = new Set<string>(WORKSPACE_VIEWS)
const VALID_INSPECTOR_TABS = new Set<string>(INSPECTOR_TABS)
const DEFAULT_TIMEOUT_MS = 3_000
const MAX_PENDING_REQUESTS = 32

interface PendingRequest {
  resolve: (result: Omit<DesktopUiCommandResult, 'requestId'>) => void
  timer: NodeJS.Timeout
}

function optionalBoolean(value: unknown, label: string): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') throw new TypeError(`${label} must be a boolean`)
  return value
}

function optionalEnum<T extends string>(value: unknown, allowed: ReadonlySet<string>, label: string): T | undefined {
  if (value === undefined) return undefined
  const text = requireString(value, label, { min: 1, max: 64, trim: true })
  if (!allowed.has(text)) throw new TypeError(`${label} must be one of: ${[...allowed].join(', ')}`)
  return text as T
}

function optionalReason(value: unknown): string | undefined {
  if (value === undefined) return undefined
  const text = requireString(value, 'reason', { min: 0, max: 240, trim: true })
  return text || undefined
}

function sanitizeLayout(raw: unknown): DesktopUiLayoutSnapshot | undefined {
  if (raw === undefined || raw === null) return undefined
  const record = requireRecord(raw, 'layout')
  const view = optionalEnum<WorkspaceView>(record.view, VALID_VIEWS, 'layout.view')
  const inspectorTab = optionalEnum<InspectorTab>(record.inspectorTab, VALID_INSPECTOR_TABS, 'layout.inspectorTab')
  if (!view || !inspectorTab) throw new TypeError('layout must include valid view and inspectorTab')
  return {
    view,
    inspectorOpen: optionalBoolean(record.inspectorOpen, 'layout.inspectorOpen') ?? false,
    inspectorTab,
    inspectorExpanded: optionalBoolean(record.inspectorExpanded, 'layout.inspectorExpanded') ?? false,
    sidebarOpen: optionalBoolean(record.sidebarOpen, 'layout.sidebarOpen') ?? false,
    terminalOpen: optionalBoolean(record.terminalOpen, 'layout.terminalOpen') ?? false,
    ...(typeof record.settingsSection === 'string' && SETTINGS_SECTIONS.has(record.settingsSection)
      ? { settingsSection: record.settingsSection }
      : {}),
    ...(typeof record.activeSessionFile === 'string' && record.activeSessionFile.length <= 4096
      ? { activeSessionFile: record.activeSessionFile }
      : {}),
  }
}

export interface DesktopUiBridgeOptions {
  /** Forward a validated command to the active trusted renderer window. Returns false if unavailable. */
  sendCommand: (command: DesktopUiCommand) => boolean
  /** Timeout waiting for renderer acknowledgement. Defaults to 3000ms. */
  timeoutMs?: number
}

/**
 * Loopback capability broker that lets the foreground Pi runtime inspect or
 * ephemerally adjust the Apex desktop layout (Inspector tabs, panels, terminal,
 * or top-level view). Every request is scoped to its runtime's session file so
 * the renderer can ignore background sessions and preserve user overrides.
 */
export class DesktopUiBridge extends CapabilityBridge {
  protected readonly rateLimit = 120
  protected readonly rateLimitError = 'Desktop UI API rate limit exceeded'
  private readonly sessions = new Map<string, string>()
  private readonly pending = new Map<string, PendingRequest>()
  private readonly timeoutMs: number

  constructor(private readonly options: DesktopUiBridgeOptions) {
    super()
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  protected environmentEntries(url: string, token: string): NodeJS.ProcessEnv {
    return {
      APEX_DESKTOP_UI_URL: url,
      APEX_DESKTOP_UI_TOKEN: token,
    }
  }

  bindSession(token: string | undefined, sessionFile: string | undefined): void {
    if (token && sessionFile && this.claimForToken(token)) this.sessions.set(token, sessionFile)
  }

  handleResult(raw: unknown): void {
    const record = requireRecord(raw, 'desktopUi result')
    const requestId = requireString(record.requestId, 'requestId', { min: 1, max: 128, trim: true })
    const entry = this.pending.get(requestId)
    if (!entry) return
    this.pending.delete(requestId)
    clearTimeout(entry.timer)
    const applied = record.applied === true
    const reason = typeof record.reason === 'string' ? record.reason.trim().slice(0, 240) || undefined : undefined
    let layout: DesktopUiLayoutSnapshot | undefined
    try {
      layout = sanitizeLayout(record.layout)
    } catch {
      layout = undefined
    }
    entry.resolve({ applied, ...(reason ? { reason } : {}), ...(layout ? { layout } : {}) })
  }

  protected override onClaimRevoked(claim: CapabilityClaim): void {
    this.sessions.delete(claim.token)
  }

  override async stop(): Promise<void> {
    for (const [id, entry] of this.pending) {
      this.pending.delete(id)
      clearTimeout(entry.timer)
      entry.resolve({ applied: false, reason: 'bridge_stopped' })
    }
    await super.stop()
  }

  protected async dispatch(
    method: string,
    params: Record<string, unknown>,
    claim: CapabilityClaim,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (method !== 'get' && method !== 'set') {
      throw new TypeError(`Unsupported desktop UI method ${method}`)
    }
    return this.execute({ sessionFile: this.sessions.get(claim.token) ?? claim.sessionPath }, method, params, signal)
  }

  async execute(
    { sessionFile }: { sessionFile?: string },
    method: 'get' | 'set',
    params: Record<string, unknown> = {},
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (this.pending.size >= MAX_PENDING_REQUESTS) {
      throw new Error('Too many pending desktop UI requests')
    }

    const requestId = randomUUID()
    let command: DesktopUiCommand

    if (method === 'get') {
      command = { requestId, sessionFile, action: 'get' }
    } else {
      const view = optionalEnum<WorkspaceView>(params.view, VALID_VIEWS, 'view')
      const inspectorTab = optionalEnum<InspectorTab>(params.inspectorTab, VALID_INSPECTOR_TABS, 'inspectorTab')
      const inspectorOpen = optionalBoolean(params.inspectorOpen, 'inspectorOpen')
      const inspectorExpanded = optionalBoolean(params.inspectorExpanded, 'inspectorExpanded')
      const sidebarOpen = optionalBoolean(params.sidebarOpen, 'sidebarOpen')
      const terminalOpen = optionalBoolean(params.terminalOpen, 'terminalOpen')
      const settingsSection = optionalEnum<string>(params.settingsSection, SETTINGS_SECTIONS, 'settingsSection')
      const reason = optionalReason(params.reason)

      if (
        view === undefined
        && inspectorTab === undefined
        && inspectorOpen === undefined
        && inspectorExpanded === undefined
        && sidebarOpen === undefined
        && terminalOpen === undefined
        && settingsSection === undefined
      ) {
        throw new TypeError('At least one layout field must be provided')
      }

      command = {
        requestId,
        sessionFile,
        action: 'set',
        ...(view !== undefined ? { view } : {}),
        ...(inspectorTab !== undefined ? { inspectorTab } : {}),
        ...(inspectorOpen !== undefined ? { inspectorOpen } : {}),
        ...(inspectorExpanded !== undefined ? { inspectorExpanded } : {}),
        ...(sidebarOpen !== undefined ? { sidebarOpen } : {}),
        ...(terminalOpen !== undefined ? { terminalOpen } : {}),
        ...(settingsSection !== undefined ? { settingsSection } : {}),
        ...(reason !== undefined ? { reason } : {}),
      }
    }

    return new Promise<Omit<DesktopUiCommandResult, 'requestId'>>((resolve) => {
      const finish = (result: Omit<DesktopUiCommandResult, 'requestId'>) => {
        const entry = this.pending.get(requestId)
        if (!entry) return
        this.pending.delete(requestId)
        clearTimeout(entry.timer)
        resolve(result)
      }

      const timer = setTimeout(() => {
        finish({ applied: false, reason: 'renderer_timeout' })
      }, this.timeoutMs)
      timer.unref?.()

      this.pending.set(requestId, { resolve, timer })

      if (signal) {
        if (signal.aborted) {
          finish({ applied: false, reason: 'aborted' })
          return
        }
        signal.addEventListener('abort', () => finish({ applied: false, reason: 'aborted' }), { once: true })
      }

      const delivered = this.options.sendCommand(command)
      if (!delivered) {
        finish({ applied: false, reason: 'window_unavailable' })
      }
    })
  }
}

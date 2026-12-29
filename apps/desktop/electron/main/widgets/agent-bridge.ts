import * as Schema from 'effect/Schema'
import { CapabilityBridge, type CapabilityClaim, type CapabilityScope } from 'apex-core/lib/capability-bridge'
import {
  cleanWidgetSlug,
  formatWidgetsStatus,
  MAX_WIDGET_DESCRIPTION_CHARS,
  MAX_WIDGET_HTML_BYTES,
  MAX_WIDGET_TITLE_CHARS,
  serializeWidgetStateJson,
  utf8ByteLength,
  type WidgetBridgeEvent,
  type WidgetState,
} from 'apex-core/widgets'
import type { WidgetsStoreService } from './store'

export interface WidgetsBridgeOptions {
  store: WidgetsStoreService
  emitEvent(event: WidgetBridgeEvent): void
}

interface ClaimBinding {
  cwd?: string
  sessionFile?: string
}

const WIDGET_ACTIONS = ['list', 'open', 'close', 'status', 'save', 'set_state', 'delete'] as const

const WidgetCallParamsSchema = Schema.Struct({
  action: Schema.Literals(WIDGET_ACTIONS),
  slug: Schema.optional(Schema.String.check(Schema.isMaxLength(80))),
  title: Schema.optional(Schema.String.check(Schema.isMaxLength(MAX_WIDGET_TITLE_CHARS))),
  description: Schema.optional(Schema.String.check(Schema.isMaxLength(MAX_WIDGET_DESCRIPTION_CHARS))),
  html: Schema.optional(Schema.String),
  state: Schema.optional(Schema.Unknown),
})

const decodeWidgetCallParams = Schema.decodeUnknownOption(WidgetCallParamsSchema)

export class WidgetsBridge extends CapabilityBridge {
  protected readonly rateLimit = 120
  protected readonly rateLimitError = 'Widgets API rate limit exceeded'
  private readonly bindings = new Map<string, ClaimBinding>()
  private readonly stateBySession = new Map<string, WidgetState>()

  constructor(private readonly options: WidgetsBridgeOptions) {
    super()
  }

  protected environmentEntries(url: string, token: string): NodeJS.ProcessEnv {
    return {
      APEX_WIDGETS_URL: url,
      APEX_WIDGETS_TOKEN: token,
    }
  }

  override environmentFor(scope: CapabilityScope): NodeJS.ProcessEnv {
    const env = super.environmentFor(scope)
    if (env.APEX_WIDGETS_TOKEN) {
      this.bindings.set(env.APEX_WIDGETS_TOKEN, {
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

  reportState(sessionFile: string | undefined, state: WidgetState): void {
    if (!sessionFile) return
    const activeSlug = state.activeSlug ? cleanWidgetSlug(state.activeSlug) : undefined
    const cleanState: WidgetState = {
      open: Boolean(state.open),
      ...(activeSlug ? { activeSlug } : {}),
      ...(state.scope ? { scope: state.scope } : {}),
      updatedAt: typeof state.updatedAt === 'number' && Number.isFinite(state.updatedAt) ? state.updatedAt : Date.now(),
    }
    this.stateBySession.set(sessionFile, cleanState)
  }

  stateFor(sessionFile?: string): WidgetState {
    if (sessionFile && this.stateBySession.has(sessionFile)) {
      return this.stateBySession.get(sessionFile)!
    }
    // Fail closed: never disclose another session's active widget state.
    return { open: false, updatedAt: 0 }
  }

  protected async dispatch(
    method: string,
    params: Record<string, unknown>,
    claim: CapabilityClaim,
  ): Promise<unknown> {
    if (method !== 'call') throw new TypeError(`Unsupported widgets method ${method}`)
    const binding = this.bindings.get(claim.token)
    return this.execute(
      { cwd: binding?.cwd ?? claim.cwd, sessionFile: binding?.sessionFile ?? claim.sessionPath },
      params,
    )
  }

  async execute({ cwd, sessionFile }: ClaimBinding, rawParams: Record<string, unknown>): Promise<unknown> {
    const decoded = decodeWidgetCallParams(rawParams)
    if (decoded._tag === 'None') {
      throw new TypeError(`action must be one of: ${WIDGET_ACTIONS.join(', ')}`)
    }
    const params = decoded.value
    const { store, emitEvent } = this.options
    const boundSession = typeof sessionFile === 'string' && sessionFile.trim() ? sessionFile.trim() : undefined

    if (params.action === 'list') {
      const listing = store.listWidgets(cwd)
      const state = this.stateFor(boundSession)
      return {
        text: formatWidgetsStatus(state, listing),
        ...listing,
      }
    }

    if (params.action === 'status') {
      const state = this.stateFor(boundSession)
      const listing = store.listWidgets(cwd)
      const activeState = state.activeSlug ? store.readState(cwd, state.activeSlug) : null
      return {
        text: formatWidgetsStatus(state, listing),
        state,
        ...listing,
        ...(state.activeSlug ? { activeState } : {}),
      }
    }

    if (params.action === 'save') {
      if (typeof params.html !== 'string' || !params.html.trim()) {
        throw new TypeError('html must be a non-empty string')
      }
      if (utf8ByteLength(params.html) > MAX_WIDGET_HTML_BYTES) {
        throw new TypeError(`Widget HTML exceeds ${MAX_WIDGET_HTML_BYTES} byte limit`)
      }
      // Validate optional initial state BEFORE mutating disk so invalid/oversized
      // state never partially commits HTML or manifest files.
      let validatedState: unknown
      let hasInitialState = false
      if (params.state !== undefined) {
        if (params.state === null) {
          validatedState = null
          hasInitialState = true
        } else {
          validatedState = serializeWidgetStateJson(params.state).value
          hasInitialState = true
        }
      }
      const bundle = store.saveWidget(cwd, {
        slug: params.slug,
        title: params.title,
        description: params.description,
        html: params.html,
      })
      let savedWidget = bundle.widget
      if (hasInitialState) {
        store.writeState(cwd, bundle.widget.slug, validatedState, { source: 'external', silent: true })
        savedWidget = { ...savedWidget, hasState: validatedState !== null }
      }
      return {
        text: `Saved widget "${savedWidget.slug}" ("${savedWidget.title}") at ${savedWidget.path}`,
        widget: savedWidget,
      }
    }

    if (params.action === 'open') {
      if (!boundSession) {
        throw new Error('Widget session is not bound yet.')
      }
      const listing = store.listWidgets(cwd)
      const state = this.stateFor(boundSession)
      const requestedSlug = params.slug?.trim()
      let slug: string | undefined
      if (requestedSlug) {
        slug = cleanWidgetSlug(requestedSlug)
        if (!slug) throw new TypeError(`Invalid widget slug: "${requestedSlug}"`)
        if (!store.readWidget(cwd, slug)) {
          throw new Error(`Widget "${slug}" not found`)
        }
      } else {
        slug = state.activeSlug ?? listing.widgets[0]?.slug
      }
      emitEvent({
        type: 'open',
        ...(cwd ? { cwd } : {}),
        sessionFile: boundSession,
        ...(slug ? { slug } : {}),
      })
      const nextState: WidgetState = {
        open: true,
        ...(slug ? { activeSlug: slug } : {}),
        scope: listing.scope,
        updatedAt: Date.now(),
      }
      this.reportState(boundSession, nextState)
      return {
        text: slug ? `Opened widget "${slug}" in Widgets panel.` : 'Opened Widgets panel.',
        state: nextState,
      }
    }

    if (params.action === 'set_state') {
      const state = this.stateFor(boundSession)
      const rawSlug = params.slug?.trim() || state.activeSlug
      if (!rawSlug) throw new TypeError('slug is required when no widget is active')
      const slug = cleanWidgetSlug(rawSlug)
      if (!slug) throw new TypeError(`Invalid widget slug: "${rawSlug}"`)
      const result = store.writeState(cwd, slug, params.state ?? null, { source: 'external', silent: true })
      emitEvent({
        type: 'state-changed',
        ...(cwd ? { cwd } : {}),
        slug,
        source: 'external',
        stateRevision: result.stateRevision,
      })
      return {
        text: result.bytes === 0
          ? `Cleared persisted state for widget "${slug}".`
          : `Saved ${result.bytes} bytes of state for widget "${slug}".`,
        slug,
        ...result,
      }
    }

    if (params.action === 'delete') {
      const rawSlug = params.slug?.trim()
      if (!rawSlug) throw new TypeError('slug is required to delete a widget')
      const slug = cleanWidgetSlug(rawSlug)
      if (!slug) throw new TypeError(`Invalid widget slug: "${rawSlug}"`)
      const deleted = store.deleteWidget(cwd, slug)
      if (!deleted) throw new Error(`Widget "${slug}" not found`)
      const cur = this.stateFor(boundSession)
      if (cur.activeSlug === slug) {
        this.reportState(boundSession, { open: cur.open, scope: cur.scope, updatedAt: Date.now() })
      }
      return {
        text: `Deleted widget "${slug}".`,
        deleted: true,
        slug,
      }
    }

    // action === 'close'
    if (!boundSession) {
      throw new Error('Widget session is not bound yet.')
    }
    emitEvent({
      type: 'close',
      sessionFile: boundSession,
    })
    const cur = this.stateFor(boundSession)
    this.reportState(boundSession, { ...cur, open: false, updatedAt: Date.now() })
    return { text: 'Closed Widgets panel.' }
  }
}

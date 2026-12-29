// Shared sandboxed Widgets schemas, constants, sanitizers, and formatters.
// No Node imports so both Electron main and renderer can import directly.

import * as Schema from 'effect/Schema'

export const WIDGET_SCHEME = 'apex-widget'
export const WIDGET_POLICY =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts"

export const MAX_WIDGET_HTML_BYTES = 200_000
export const MAX_WIDGET_STATE_BYTES = 256 * 1024
export const MAX_WIDGETS_PER_SCOPE = 50
export const MAX_WIDGET_TITLE_CHARS = 120
export const MAX_WIDGET_DESCRIPTION_CHARS = 500
export const MAX_WIDGET_FEEDBACK_CHARS = 4_000

const textEncoder = new TextEncoder()

export function utf8ByteLength(value: string): number {
  return textEncoder.encode(value).length
}

export function cleanWidgetSlug(raw: string): string | undefined {
  if (typeof raw !== 'string') return undefined
  const slug = raw.trim().toLowerCase()
  if (!slug || slug.length > 80 || !/^[a-z0-9][a-z0-9._-]*$/.test(slug) || slug.includes('..')) {
    return undefined
  }
  return slug
}

export function slugifyWidgetTitle(title: string): string {
  const base = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
  return base || 'untitled-widget'
}

export const WidgetSlugSchema = Schema.NonEmptyString.check(
  Schema.isMaxLength(80),
  Schema.makeFilter((value) => cleanWidgetSlug(value) === value),
)

export const WidgetScopeSchema = Schema.Literals(['project', 'global'])
export type WidgetScope = typeof WidgetScopeSchema.Type

export const WidgetManifestSchema = Schema.Struct({
  title: Schema.NonEmptyString.check(Schema.isMaxLength(MAX_WIDGET_TITLE_CHARS)),
  description: Schema.optional(Schema.String.check(Schema.isMaxLength(MAX_WIDGET_DESCRIPTION_CHARS))),
  createdAt: Schema.Finite,
  updatedAt: Schema.Finite,
})
export type WidgetManifest = typeof WidgetManifestSchema.Type

export const WidgetRecordSchema = Schema.Struct({
  slug: WidgetSlugSchema,
  title: Schema.NonEmptyString.check(Schema.isMaxLength(MAX_WIDGET_TITLE_CHARS)),
  description: Schema.optional(Schema.String.check(Schema.isMaxLength(MAX_WIDGET_DESCRIPTION_CHARS))),
  path: Schema.NonEmptyString.check(Schema.isMaxLength(4_096)),
  scope: WidgetScopeSchema,
  createdAt: Schema.Finite,
  updatedAt: Schema.Finite,
  hasState: Schema.Boolean,
})
export type WidgetRecord = typeof WidgetRecordSchema.Type

export const WidgetBundleSchema = Schema.Struct({
  widget: WidgetRecordSchema,
  html: Schema.String,
  state: Schema.Unknown,
  mtimeMs: Schema.Finite,
  revision: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  frameUrl: Schema.optional(Schema.NonEmptyString.check(Schema.isMaxLength(512))),
})
export type WidgetBundle = typeof WidgetBundleSchema.Type

export const WidgetStateSchema = Schema.Struct({
  open: Schema.Boolean,
  activeSlug: Schema.optional(WidgetSlugSchema),
  scope: Schema.optional(WidgetScopeSchema),
  updatedAt: Schema.Finite,
})
export type WidgetState = typeof WidgetStateSchema.Type

export const WidgetBridgeEventSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal('open'),
    cwd: Schema.optional(Schema.String),
    sessionFile: Schema.optional(Schema.String),
    slug: Schema.optional(WidgetSlugSchema),
  }),
  Schema.Struct({
    type: Schema.Literal('close'),
    sessionFile: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal('widgets-changed'),
    cwd: Schema.optional(Schema.String),
    slug: Schema.optional(WidgetSlugSchema),
    reason: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal('state-changed'),
    cwd: Schema.optional(Schema.String),
    slug: WidgetSlugSchema,
  }),
])
export type WidgetBridgeEvent = typeof WidgetBridgeEventSchema.Type

export const WidgetPostMessageSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal('apex:widget:feedback'),
    text: Schema.NonEmptyString.check(
      Schema.isMaxLength(MAX_WIDGET_FEEDBACK_CHARS),
      Schema.makeFilter((value) => value.trim().length > 0),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal('apex:widget:save-state'),
    state: Schema.Unknown,
  }),
])
export type WidgetPostMessage = typeof WidgetPostMessageSchema.Type

export interface WidgetListing {
  root: string
  scope: WidgetScope
  widgets: WidgetRecord[]
}

export interface SaveWidgetInput {
  slug?: string
  title?: string
  description?: string
  html: string
}

const decodeManifestOption = Schema.decodeUnknownOption(WidgetManifestSchema)
const decodeWidgetStateOption = Schema.decodeUnknownOption(WidgetStateSchema)
const decodePostMessageOption = Schema.decodeUnknownOption(WidgetPostMessageSchema)

export function decodeWidgetManifest(raw: unknown): WidgetManifest | undefined {
  const result = decodeManifestOption(raw)
  return result._tag === 'Some' ? result.value : undefined
}

export function sanitizeWidgetManifest(raw: unknown, fallbackTitle: string): WidgetManifest {
  const now = Date.now()
  const decoded = decodeWidgetManifest(raw)
  if (decoded) {
    const title = decoded.title.trim().slice(0, MAX_WIDGET_TITLE_CHARS) || fallbackTitle
    const description = decoded.description?.trim().slice(0, MAX_WIDGET_DESCRIPTION_CHARS)
    return {
      title,
      ...(description ? { description } : {}),
      createdAt: decoded.createdAt,
      updatedAt: decoded.updatedAt,
    }
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>
    const title = typeof rec.title === 'string' && rec.title.trim()
      ? rec.title.trim().slice(0, MAX_WIDGET_TITLE_CHARS)
      : fallbackTitle
    const description = typeof rec.description === 'string' && rec.description.trim()
      ? rec.description.trim().slice(0, MAX_WIDGET_DESCRIPTION_CHARS)
      : undefined
    const createdAt = typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? rec.createdAt : now
    const updatedAt = typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : now
    return {
      title,
      ...(description ? { description } : {}),
      createdAt,
      updatedAt,
    }
  }
  return { title: fallbackTitle, createdAt: now, updatedAt: now }
}

export function decodeWidgetState(raw: unknown): WidgetState | undefined {
  const result = decodeWidgetStateOption(raw)
  return result._tag === 'Some' ? result.value : undefined
}

export function serializeWidgetStateJson(state: unknown): { json: string; bytes: number } {
  let json: string
  try {
    const encoded = JSON.stringify(state)
    if (encoded === undefined) throw new TypeError('Widget state must be JSON-serializable')
    json = encoded
  } catch (error) {
    if (error instanceof TypeError && error.message === 'Widget state must be JSON-serializable') throw error
    throw new TypeError('Widget state must be JSON-serializable')
  }
  const bytes = utf8ByteLength(json)
  if (bytes > MAX_WIDGET_STATE_BYTES) {
    throw new TypeError(`Widget state exceeds ${MAX_WIDGET_STATE_BYTES} byte limit`)
  }
  return { json, bytes }
}

export function decodeWidgetPostMessage(raw: unknown): WidgetPostMessage | undefined {
  const result = decodePostMessageOption(raw)
  if (result._tag === 'None') return undefined
  if (result.value.type === 'apex:widget:save-state') {
    try {
      serializeWidgetStateJson(result.value.state)
    } catch {
      return undefined
    }
  }
  return result.value
}

export function widgetFrameUrl(token: string): string {
  return `${WIDGET_SCHEME}://widget/render?token=${encodeURIComponent(token)}`
}

export function parseWidgetFrameToken(raw: string): string | null {
  if (raw.length > 512) return null
  try {
    const url = new URL(raw)
    if (
      url.protocol !== `${WIDGET_SCHEME}:`
      || url.hostname !== 'widget'
      || url.pathname !== '/render'
      || url.port
      || url.username
      || url.password
      || url.hash
    ) {
      return null
    }
    const keys = [...url.searchParams.keys()]
    if (keys.length !== 1 || keys[0] !== 'token') return null
    const token = url.searchParams.get('token')
    return token && /^[A-Za-z0-9_-]{16,128}$/.test(token) ? token : null
  } catch {
    return null
  }
}

export function isWidgetFrameUrl(raw: string): boolean {
  return parseWidgetFrameToken(raw) !== null
}

export function formatWidgetsStatus(state: WidgetState, listing?: WidgetListing): string {
  const lines: string[] = [`Widgets panel: ${state.open ? 'open' : 'closed'}`]
  if (state.activeSlug) {
    lines.push(`Active widget: ${state.activeSlug}`)
  }
  if (listing) {
    lines.push(`Widgets directory (${listing.scope}): ${listing.root}`)
    if (!listing.widgets.length) {
      lines.push('Widgets: (none yet)')
    } else {
      lines.push(`Widgets (${listing.widgets.length}):`)
      for (const w of listing.widgets) {
        const active = state.activeSlug === w.slug ? ' [active]' : ''
        const desc = w.description ? ` — ${w.description}` : ''
        const persisted = w.hasState ? ' (saved state)' : ''
        lines.push(`  - ${w.slug}: "${w.title}"${desc}${persisted}${active}`)
      }
    }
  }
  return lines.join('\n')
}

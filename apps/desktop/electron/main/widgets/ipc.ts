import type { IpcMainInvokeEvent } from 'electron'
import * as Schema from 'effect/Schema'
import {
  cleanWidgetSlug,
  decodeWidgetState,
  MAX_WIDGET_DESCRIPTION_CHARS,
  MAX_WIDGET_HTML_BYTES,
  MAX_WIDGET_TITLE_CHARS,
  utf8ByteLength,
  type WidgetBundle,
} from 'apex-core/widgets'
import { requireString } from 'apex-core/validation'
import type { WidgetsBridge } from './agent-bridge'
import type { WidgetProtocolRegistry } from './protocol'
import type { WidgetsStoreService } from './store'

export interface WidgetsIpcDeps {
  store: WidgetsStoreService
  registry: WidgetProtocolRegistry
  bridge?: Pick<WidgetsBridge, 'reportState'>
  authorizeProjectPath(path: string): Promise<string>
  handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void
}

const SaveWidgetInputSchema = Schema.Struct({
  slug: Schema.optional(Schema.String.check(Schema.isMaxLength(80))),
  title: Schema.optional(Schema.String.check(Schema.isMaxLength(MAX_WIDGET_TITLE_CHARS))),
  description: Schema.optional(Schema.String.check(Schema.isMaxLength(MAX_WIDGET_DESCRIPTION_CHARS))),
  html: Schema.String,
})

const decodeSaveWidgetInput = Schema.decodeUnknownOption(SaveWidgetInputSchema)
const decodeBoolean = Schema.decodeUnknownOption(Schema.Boolean)

function requireSlug(raw: unknown): string {
  const s = requireString(raw, 'slug', { min: 1, max: 80, trim: true })
  const clean = cleanWidgetSlug(s)
  if (!clean) throw new TypeError(`Invalid widget slug: "${s}"`)
  return clean
}

function attachFrameUrl(bundle: WidgetBundle, registry: WidgetProtocolRegistry): WidgetBundle {
  return {
    ...bundle,
    frameUrl: registry.register(bundle.html, bundle.state),
  }
}

export function registerWidgetsIpc(deps: WidgetsIpcDeps): void {
  const { store, registry, bridge, authorizeProjectPath, handle } = deps

  const resolveAuthorizedCwd = async (raw: unknown): Promise<string | undefined> => {
    if (raw === undefined || raw === null || raw === '') return undefined
    const cwd = requireString(raw, 'cwd', { min: 1, max: 4096, trim: true })
    return authorizeProjectPath(cwd)
  }

  handle('widgets:list', async (_event, rawCwd) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    return store.listWidgets(cwd)
  })

  handle('widgets:read', async (_event, rawCwd, rawSlug) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    const bundle = store.readWidget(cwd, requireSlug(rawSlug))
    return bundle ? attachFrameUrl(bundle, registry) : null
  })

  handle('widgets:save', async (_event, rawCwd, rawInput) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    const decoded = decodeSaveWidgetInput(rawInput)
    if (decoded._tag === 'None') throw new TypeError('Invalid widget save payload')
    if (utf8ByteLength(decoded.value.html) > MAX_WIDGET_HTML_BYTES) {
      throw new TypeError(`Widget HTML exceeds ${MAX_WIDGET_HTML_BYTES} byte limit`)
    }
    const bundle = store.saveWidget(cwd, decoded.value)
    return attachFrameUrl(bundle, registry)
  })

  handle('widgets:delete', async (_event, rawCwd, rawSlug) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    return store.deleteWidget(cwd, requireSlug(rawSlug))
  })

  handle('widgets:read-state', async (_event, rawCwd, rawSlug) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    return store.readState(cwd, requireSlug(rawSlug))
  })

  handle('widgets:write-state', async (_event, rawCwd, rawSlug, rawState) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    return store.writeState(cwd, requireSlug(rawSlug), rawState, { source: 'self' })
  })

  handle('widgets:watch', async (_event, rawCwd, rawActive) => {
    const cwd = await resolveAuthorizedCwd(rawCwd)
    const active = decodeBoolean(rawActive)
    if (active._tag === 'None') throw new TypeError('active must be a boolean')
    store.watchScope(cwd, active.value)
  })

  handle('widgets:report-state', (_event, rawSessionFile, rawState) => {
    const sessionFile = typeof rawSessionFile === 'string' && rawSessionFile.trim()
      ? rawSessionFile.trim().slice(0, 4096)
      : undefined
    const state = decodeWidgetState(rawState)
    if (!state) throw new TypeError('Invalid widget state payload')
    bridge?.reportState(sessionFile, state)
  })
}

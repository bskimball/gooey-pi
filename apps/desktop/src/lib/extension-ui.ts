import * as Schema from 'effect/Schema'

export interface ExtensionUiQuestionnaireMeta {
  groupId: string
  index: number
  total: number
}

export interface ExtensionUiQuestion {
  id: string
  title: string
  options: string[]
  index: number
}

export interface ExtensionUiQuestionnaireRequest {
  method: 'questionnaire'
  id: string
  title: string
  questions: ExtensionUiQuestion[]
  total: number
  complete: boolean
  timeout?: number
}

export type ExtensionUiRequest =
  | { method: 'select'; id: string; title: string; options: string[]; timeout?: number; questionnaire?: ExtensionUiQuestionnaireMeta }
  | { method: 'confirm'; id: string; title: string; message: string; timeout?: number }
  | { method: 'input'; id: string; title: string; placeholder?: string; timeout?: number }
  | { method: 'editor'; id: string; title: string; prefill?: string }
  | ExtensionUiQuestionnaireRequest

export type ExtensionWidgetPlacement = 'aboveEditor' | 'belowEditor'

export interface ExtensionStatusEntry {
  key: string
  text: string
}

export interface ExtensionStatusUpdate {
  key: string
  text: string | null
}

export interface ExtensionWidgetEntry {
  key: string
  lines: readonly string[]
  placement: ExtensionWidgetPlacement
}

export interface ExtensionWidgetUpdate {
  key: string
  lines: readonly string[] | null
  placement: ExtensionWidgetPlacement
}

export const MAX_EXTENSION_STATUSES_PER_RUNTIME = 8
export const MAX_EXTENSION_STATUS_KEY_LENGTH = 64
export const MAX_EXTENSION_STATUS_TEXT_LENGTH = 240
export const MAX_EXTENSION_WIDGETS_PER_RUNTIME = 4
export const MAX_EXTENSION_WIDGET_KEY_LENGTH = 64
export const MAX_EXTENSION_WIDGET_LINES = 12
export const MAX_EXTENSION_WIDGET_BYTES = 4_096

const MAX_RAW_STATUS_LENGTH = 16_384
const MAX_RAW_WIDGET_LINES = 128
const MAX_RAW_WIDGET_LINE_LENGTH = 16_384
const MAX_RAW_WIDGET_TEXT_LENGTH = 65_536

const MAX_TITLE_LENGTH = 4_000
const MAX_OPTION_LENGTH = 500
const MAX_QUESTIONNAIRE_OPTIONS = 32
const MAX_SELECT_OPTIONS = 2_000
const BLOCKING_METHODS: ReadonlySet<string> = new Set(['select', 'confirm', 'input', 'editor'])
const ASK_USER_RPC_MARKER = '__apex_ask_user__'
export const ASK_USER_TIMEOUT_MS = 120_000

// biome-ignore lint/suspicious/noControlCharactersInRegex: strips ANSI escape sequences and unsafe control bytes
const ANSI_ESCAPE_RE = /\u001B(?:\][^\u0007\u001B]*(?:\u0007|\u001B\\)|\[[0-?]*[ -/]*[@-~]|[@-_])/g
// biome-ignore lint/suspicious/noControlCharactersInRegex: strips C0/C1 control characters while preserving tabs and newlines
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g

const textEncoder = new TextEncoder()

export function stripExtensionAnsi(input: string): string {
  return input.replace(ANSI_ESCAPE_RE, '').replace(CONTROL_CHAR_RE, '')
}

function truncateUtf8Bytes(input: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  if (textEncoder.encode(input).length <= maxBytes) return input
  let out = ''
  let used = 0
  for (const ch of input) {
    const chBytes = textEncoder.encode(ch).length
    if (used + chBytes > maxBytes) break
    out += ch
    used += chBytes
  }
  return out
}

const WidgetPlacementSchema = Schema.Literals(['aboveEditor', 'belowEditor'])

const SetStatusSchema = Schema.Struct({
  type: Schema.Literal('extension_ui_request'),
  method: Schema.Literal('setStatus'),
  statusKey: Schema.String.check(Schema.isMaxLength(256)),
  statusText: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(MAX_RAW_STATUS_LENGTH)))),
})

const SetWidgetSchema = Schema.Struct({
  type: Schema.Literal('extension_ui_request'),
  method: Schema.Literal('setWidget'),
  widgetKey: Schema.String.check(Schema.isMaxLength(256)),
  widgetLines: Schema.optional(
    Schema.NullOr(
      Schema.Array(Schema.String.check(Schema.isMaxLength(MAX_RAW_WIDGET_LINE_LENGTH))).check(
        Schema.isMaxLength(MAX_RAW_WIDGET_LINES),
      ),
    ),
  ),
  text: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(MAX_RAW_WIDGET_TEXT_LENGTH)))),
  placement: Schema.optional(WidgetPlacementSchema),
  options: Schema.optional(Schema.Struct({
    placement: Schema.optional(WidgetPlacementSchema),
  })),
})

const decodeSetStatus = Schema.decodeUnknownOption(SetStatusSchema)
const decodeSetWidget = Schema.decodeUnknownOption(SetWidgetSchema)

export function parseExtensionStatusRequest(raw: Record<string, unknown>): ExtensionStatusUpdate | undefined {
  const decoded = decodeSetStatus(raw)
  if (decoded._tag === 'None') return undefined
  const key = stripExtensionAnsi(decoded.value.statusKey).replace(/\s+/g, ' ').trim()
  if (!key || key.length > MAX_EXTENSION_STATUS_KEY_LENGTH) return undefined
  const rawText = decoded.value.statusText
  if (rawText === undefined || rawText === null) {
    return { key, text: null }
  }
  const cleaned = stripExtensionAnsi(rawText).replace(/[\r\n\t]+/g, ' ').trim()
  if (!cleaned) return { key, text: null }
  return {
    key,
    text: cleaned.length > MAX_EXTENSION_STATUS_TEXT_LENGTH
      ? cleaned.slice(0, MAX_EXTENSION_STATUS_TEXT_LENGTH)
      : cleaned,
  }
}

export function parseExtensionWidgetRequest(raw: Record<string, unknown>): ExtensionWidgetUpdate | undefined {
  const decoded = decodeSetWidget(raw)
  if (decoded._tag === 'None') return undefined
  const key = stripExtensionAnsi(decoded.value.widgetKey).replace(/\s+/g, ' ').trim()
  if (!key || key.length > MAX_EXTENSION_WIDGET_KEY_LENGTH) return undefined
  const placement: ExtensionWidgetPlacement = decoded.value.placement ?? decoded.value.options?.placement ?? 'aboveEditor'
  const { widgetLines, text } = decoded.value
  if (widgetLines === null || (widgetLines === undefined && (text === undefined || text === null))) {
    return { key, lines: null, placement }
  }
  const rawLines: string[] = []
  if (Array.isArray(widgetLines)) {
    for (const entry of widgetLines) {
      const remaining = MAX_EXTENSION_WIDGET_LINES - rawLines.length
      if (remaining <= 0) break
      rawLines.push(...entry.split(/\r?\n/, remaining))
    }
  } else if (typeof text === 'string') {
    rawLines.push(...text.split(/\r?\n/, MAX_EXTENSION_WIDGET_LINES))
  }
  if (!rawLines.length) return { key, lines: null, placement }

  const lines: string[] = []
  let usedBytes = 0
  for (const rawLine of rawLines) {
    const cleaned = stripExtensionAnsi(rawLine).replace(/\r/g, '')
    const sepBytes = lines.length > 0 ? 1 : 0
    const remaining = MAX_EXTENSION_WIDGET_BYTES - usedBytes - sepBytes
    if (remaining <= 0) break
    const bounded = truncateUtf8Bytes(cleaned, remaining)
    const lineBytes = textEncoder.encode(bounded).length
    lines.push(bounded)
    usedBytes += sepBytes + lineBytes
  }
  if (!lines.some((line) => line.trim().length > 0)) {
    return { key, lines: null, placement }
  }
  return { key, lines, placement }
}

export function applyExtensionStatusUpdate(
  current: ReadonlyMap<string, ReadonlyMap<string, ExtensionStatusEntry>>,
  runtimeId: string,
  update: ExtensionStatusUpdate,
): ReadonlyMap<string, ReadonlyMap<string, ExtensionStatusEntry>> {
  const existing = current.get(runtimeId)
  if (update.text === null) {
    if (!existing || !existing.has(update.key)) return current
    const nextRuntime = new Map(existing)
    nextRuntime.delete(update.key)
    const next = new Map(current)
    if (nextRuntime.size === 0) next.delete(runtimeId)
    else next.set(runtimeId, nextRuntime)
    return next
  }
  if (existing?.get(update.key)?.text === update.text) return current
  const nextRuntime = new Map(existing ?? [])
  if (!nextRuntime.has(update.key) && nextRuntime.size >= MAX_EXTENSION_STATUSES_PER_RUNTIME) {
    const oldestKey = nextRuntime.keys().next().value
    if (oldestKey !== undefined) nextRuntime.delete(oldestKey)
  }
  nextRuntime.set(update.key, { key: update.key, text: update.text })
  const next = new Map(current)
  next.set(runtimeId, nextRuntime)
  return next
}

export function applyExtensionWidgetUpdate(
  current: ReadonlyMap<string, ReadonlyMap<string, ExtensionWidgetEntry>>,
  runtimeId: string,
  update: ExtensionWidgetUpdate,
): ReadonlyMap<string, ReadonlyMap<string, ExtensionWidgetEntry>> {
  const existing = current.get(runtimeId)
  if (update.lines === null) {
    if (!existing || !existing.has(update.key)) return current
    const nextRuntime = new Map(existing)
    nextRuntime.delete(update.key)
    const next = new Map(current)
    if (nextRuntime.size === 0) next.delete(runtimeId)
    else next.set(runtimeId, nextRuntime)
    return next
  }
  const prev = existing?.get(update.key)
  if (
    prev
    && prev.placement === update.placement
    && prev.lines.length === update.lines.length
    && prev.lines.every((line, idx) => line === update.lines![idx])
  ) {
    return current
  }
  const nextRuntime = new Map(existing ?? [])
  if (!nextRuntime.has(update.key) && nextRuntime.size >= MAX_EXTENSION_WIDGETS_PER_RUNTIME) {
    const oldestKey = nextRuntime.keys().next().value
    if (oldestKey !== undefined) nextRuntime.delete(oldestKey)
  }
  nextRuntime.set(update.key, { key: update.key, lines: update.lines, placement: update.placement })
  const next = new Map(current)
  next.set(runtimeId, nextRuntime)
  return next
}

export function pruneExtensionRuntimeMap<T>(
  current: ReadonlyMap<string, T>,
  runtimeId: string,
): ReadonlyMap<string, T> {
  if (!current.has(runtimeId)) return current
  const next = new Map(current)
  next.delete(runtimeId)
  return next
}

function stringValue(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max ? value : undefined
}

function timeoutValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 24 * 60 * 60 * 1_000 ? value : undefined
}

function questionnaireMeta(value: string): ExtensionUiQuestionnaireMeta | undefined {
  if (!value.startsWith(ASK_USER_RPC_MARKER)) return undefined
  const parts = value.slice(ASK_USER_RPC_MARKER.length).split(':')
  if (parts.length !== 3) return undefined
  const [groupId, indexText, totalText] = parts
  const index = Number(indexText)
  const total = Number(totalText)
  if (!groupId || !/^[A-Za-z0-9_-]{1,80}$/.test(groupId)) return undefined
  if (!Number.isInteger(index) || !Number.isInteger(total) || index < 0 || total < 1 || total > 5 || index >= total) return undefined
  return { groupId, index, total }
}

function requestId(value: unknown): string | undefined {
  return stringValue(value, 200)
}

/**
 * Id of a dialog request the runtime is blocked on, regardless of whether its
 * payload is usable. A rejected dialog must still be answered (cancelled) or
 * the extension awaits forever; fire-and-forget methods never expect a reply.
 */
export function blockingExtensionUiRequestId(raw: Record<string, unknown>): string | undefined {
  if (raw.type !== 'extension_ui_request' || typeof raw.method !== 'string' || !BLOCKING_METHODS.has(raw.method)) return undefined
  return requestId(raw.id)
}

export function parseExtensionUiRequest(raw: Record<string, unknown>): ExtensionUiRequest | undefined {
  if (raw.type !== 'extension_ui_request') return undefined
  const id = requestId(raw.id)
  const title = stringValue(raw.title, MAX_TITLE_LENGTH)
  const method = raw.method
  if (!id || !title || typeof method !== 'string') return undefined

  if (method === 'select') {
    if (!Array.isArray(raw.options) || raw.options.length < 1 || raw.options.length > MAX_SELECT_OPTIONS) return undefined
    const parsedOptions: string[] = []
    for (const option of raw.options) {
      const parsed = stringValue(option, MAX_OPTION_LENGTH)
      if (parsed === undefined) return undefined
      parsedOptions.push(parsed)
    }
    const questionnaire = questionnaireMeta(parsedOptions[0])
    if (questionnaire && parsedOptions.length > MAX_QUESTIONNAIRE_OPTIONS) return undefined
    const visibleOptions = questionnaire ? parsedOptions.slice(1) : parsedOptions
    if (visibleOptions.length < 1) return undefined
    return { method, id, title, options: visibleOptions, timeout: timeoutValue(raw.timeout), ...(questionnaire ? { questionnaire } : {}) }
  }
  if (method === 'confirm') {
    const message = stringValue(raw.message, MAX_TITLE_LENGTH)
    if (!message) return undefined
    return { method, id, title, message, timeout: timeoutValue(raw.timeout) }
  }
  if (method === 'input') {
    const placeholder = raw.placeholder === undefined ? undefined : stringValue(raw.placeholder, MAX_TITLE_LENGTH)
    if (raw.placeholder !== undefined && placeholder === undefined) return undefined
    return { method, id, title, placeholder, timeout: timeoutValue(raw.timeout) }
  }
  if (method === 'editor') {
    const prefill = raw.prefill === undefined ? undefined : typeof raw.prefill === 'string' && raw.prefill.length <= 32_000 ? raw.prefill : undefined
    if (raw.prefill !== undefined && prefill === undefined) return undefined
    return { method, id, title, prefill }
  }
  return undefined
}

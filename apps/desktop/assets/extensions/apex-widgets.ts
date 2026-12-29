/**
 * Apex Persistent Widgets capability extension for Pi.
 *
 * Loaded as an explicit extension by Pi runtimes started from the desktop app.
 * Talks exclusively to the runtime-scoped loopback Widgets broker
 * (`APEX_WIDGETS_URL` + `APEX_WIDGETS_TOKEN`), allowing agents to create,
 * update, inspect, open, persist state for, and delete sandboxed HTML widgets.
 */

interface ApexSchemaOptions { description?: string }

interface ApexTypebox {
  Object(properties: Record<string, unknown>): unknown
  String(options?: ApexSchemaOptions): unknown
  Unknown?(options?: ApexSchemaOptions): unknown
  Enum(values: readonly string[], options?: ApexSchemaOptions): unknown
  Optional(schema: unknown): unknown
}

interface ApexToolResult {
  content: Array<{ type: 'text'; text: string }>
  details: Record<string, unknown>
}

export interface WidgetsPromptEvent {
  systemPromptOptions?: {
    customPrompt?: string
    appendSystemPrompt?: string
  }
}

export interface ApexWidgetsExtensionApi {
  typebox?: { Type: ApexTypebox }
  on?(event: 'before_agent_start', handler: (event: WidgetsPromptEvent) => void): void
  registerTool<Params>(tool: {
    name: string
    label: string
    description: string
    promptGuidelines?: readonly string[]
    parameters: unknown
    execute(toolCallId: string, params: Params): Promise<ApexToolResult>
  }): void
}

export const WIDGETS_PROMPT_GUIDELINES = [
  'Use the `widgets` tool to create, update, inspect, or persist state for reusable interactive mini-apps (dashboards, calculators, checklists, visualizations) stored in `.apex/widgets/<slug>/` (or `~/.apex/widgets/<slug>/` globally).',
  'Widget HTML runs inside an offline sandbox (`connect-src \'none\'`, no external URLs/CDNs/storage). Read persisted state from `window.apexWidget.initialState`, persist JSON state (<= 256 KB) with `window.apexWidget.saveState(state)`, and populate the user composer draft with `window.apexWidget.sendFeedback(text)`.',
  'Use `action: "open"` or `action: "close"` to toggle the Widgets panel only when requested by the user or after saving a widget they asked to view.',
] as const

export const WIDGETS_GUIDELINE_SECTION = [
  '# Apex Widgets',
  ...WIDGETS_PROMPT_GUIDELINES.map((line) => `- ${line}`),
].join('\n')

export function applyWidgetsGuideline(event: WidgetsPromptEvent): void {
  const options = event.systemPromptOptions
  if (!options?.customPrompt) return
  const existing = options.appendSystemPrompt ?? ''
  if (existing.includes(WIDGETS_GUIDELINE_SECTION)) return
  options.appendSystemPrompt = existing.trim()
    ? `${existing}\n\n${WIDGETS_GUIDELINE_SECTION}`
    : WIDGETS_GUIDELINE_SECTION
}

async function importHostModule(specifier: string): Promise<Record<string, unknown> | undefined> {
  try {
    return (await import(specifier)) as Record<string, unknown>
  } catch {
    return undefined
  }
}

async function resolveHostTypebox(): Promise<ApexTypebox> {
  const hostType = (await importHostModule('typebox'))?.Type as
    | (ApexTypebox & { Unsafe?(schema: unknown): unknown })
    | undefined
  const stringEnum = (await importHostModule('@earendil-works/pi-ai'))?.StringEnum as
    | ((values: readonly string[], options?: ApexSchemaOptions) => unknown)
    | undefined
  const Enum = (values: readonly string[], options?: ApexSchemaOptions): unknown => {
    if (stringEnum) return stringEnum(values, options)
    const schema = { type: 'string', enum: [...values], ...(options ?? {}) }
    return hostType?.Unsafe ? hostType.Unsafe(schema) : schema
  }
  if (hostType) {
    return {
      Object: (properties) => hostType.Object(properties),
      String: (options) => hostType.String(options),
      Unknown: (options) => (hostType.Unknown ? hostType.Unknown(options) : (hostType.Unsafe ? hostType.Unsafe(options ?? {}) : (options ?? {}))),
      Enum,
      Optional: (schema) => hostType.Optional(schema),
    }
  }
  const optionalSchemas = new WeakSet<object>()
  return {
    Object: (properties) => {
      const required = Object.keys(properties).filter((key) => {
        const property = properties[key]
        return !(typeof property === 'object' && property !== null && optionalSchemas.has(property))
      })
      return { type: 'object', properties, ...(required.length ? { required } : {}) }
    },
    String: (options) => ({ type: 'string', ...(options ?? {}) }),
    Unknown: (options) => ({ ...(options ?? {}) }),
    Enum,
    Optional: (schema) => {
      if (typeof schema === 'object' && schema !== null) optionalSchemas.add(schema)
      return schema
    },
  }
}

interface BridgeResult { ok: boolean; result?: unknown; error?: string }

const WIDGET_ACTIONS = ['list', 'open', 'close', 'status', 'save', 'set_state', 'delete'] as const

const BRIDGE_URL = process.env.APEX_WIDGETS_URL
const BRIDGE_TOKEN = process.env.APEX_WIDGETS_TOKEN

async function call(params: Record<string, unknown>): Promise<unknown> {
  if (!BRIDGE_URL || !BRIDGE_TOKEN) throw new Error('Apex Widgets are not available in this Pi runtime')
  let response: Response
  try {
    response = await fetch(BRIDGE_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${BRIDGE_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'call', params }),
    })
  } catch (error) {
    throw new Error(`Apex Widgets broker is not reachable: ${String(error)}`)
  }
  const body = (await response.json()) as BridgeResult
  if (!body.ok) throw new Error(body.error || `Widgets tool call failed with status ${response.status}`)
  return body.result
}

function text(value: unknown): ApexToolResult {
  if (typeof value === 'object' && value !== null && 'text' in value && typeof (value as { text?: unknown }).text === 'string') {
    return {
      content: [{ type: 'text', text: (value as { text: string }).text }],
      details: value as Record<string, unknown>,
    }
  }
  return {
    content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
    details: {},
  }
}

export default function (pi: ApexWidgetsExtensionApi): void | Promise<void> {
  if (!BRIDGE_URL || !BRIDGE_TOKEN) return
  const injected = pi.typebox?.Type
  if (injected) {
    registerTools(pi, injected)
    return
  }
  return resolveHostTypebox().then((hostType) => { registerTools(pi, hostType) })
}

function registerTools(pi: ApexWidgetsExtensionApi, Type: ApexTypebox): void {
  const unknownSchema = (options?: ApexSchemaOptions) =>
    Type.Unknown ? Type.Unknown(options) : ({ ...(options ?? {}) })

  pi.registerTool<{
    action: string
    slug?: string
    title?: string
    description?: string
    html?: string
    state?: unknown
  }>({
    name: 'widgets',
    label: 'Persistent widgets',
    description:
      'Manage sandboxed persistent HTML widgets in the Apex Widgets Inspector tab. ' +
      'Actions: list (list saved widgets), status (show active widget and persisted state), ' +
      'save (create or update a widget with self-contained offline HTML), ' +
      'open (open the Widgets tab and optionally select a slug), ' +
      'set_state (update or clear a widget\'s persisted JSON state <= 256 KB), ' +
      'delete (remove a saved widget), close (close the Widgets tab).',
    promptGuidelines: [...WIDGETS_PROMPT_GUIDELINES],
    parameters: Type.Object({
      action: Type.Enum(WIDGET_ACTIONS, {
        description: 'Widget operation: list, open, close, status, save, set_state, or delete.',
      }),
      slug: Type.Optional(Type.String({
        description: 'Widget slug (lowercase letters, digits, hyphens). Optional for save (derived from title).',
      })),
      title: Type.Optional(Type.String({
        description: 'Human-readable widget title for action="save".',
      })),
      description: Type.Optional(Type.String({
        description: 'Short description for action="save".',
      })),
      html: Type.Optional(Type.String({
        description: 'Self-contained offline HTML document (<= 200 KB) for action="save".',
      })),
      state: Type.Optional(unknownSchema({
        description: 'JSON-serializable state payload (<= 256 KB) for action="set_state" or action="save", or null to clear.',
      })),
    }),
    async execute(_id, params) {
      return text(await call(params as Record<string, unknown>))
    },
  })

  pi.on?.('before_agent_start', (event) => {
    if (process.env.PI_SUBAGENT === '1') return
    applyWidgetsGuideline(event)
  })
}

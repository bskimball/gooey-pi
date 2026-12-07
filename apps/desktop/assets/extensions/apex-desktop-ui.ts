/**
 * Apex desktop workspace UI control for Pi.
 *
 * Loaded as an explicit extension by Pi runtimes started from the desktop app.
 * It is deliberately self-contained and talks only to the runtime-scoped
 * loopback desktop UI broker. The bearer claim binds every call to this
 * runtime's session so the renderer only applies layout changes when this
 * session is the active foreground thread.
 *
 * Schema builders come from the injected `pi.typebox` shim when the host
 * provides one; base pi injects no shim, so builders resolve from the
 * `typebox` package via the host's extension loader, with `StringEnum` from
 * `@earendil-works/pi-ai` for enum parameters per pi guidance. Both imports
 * use runtime specifiers inside try/catch so neither host hard-fails at load.
 */

interface ApexSchemaOptions { description?: string }

interface ApexTypebox {
  Object(properties: Record<string, unknown>): unknown
  String(options?: ApexSchemaOptions): unknown
  Boolean(options?: ApexSchemaOptions): unknown
  Enum(values: readonly string[], options?: ApexSchemaOptions): unknown
  Optional(schema: unknown): unknown
}

interface ApexToolResult {
  content: Array<{ type: 'text'; text: string }>
  details: Record<string, unknown>
}

export interface DesktopUiPromptEvent {
  systemPromptOptions?: {
    customPrompt?: string
    appendSystemPrompt?: string
  }
}

export interface ApexExtensionApi {
  typebox?: { Type: ApexTypebox }
  on?(event: 'before_agent_start', handler: (event: DesktopUiPromptEvent) => void): void
  registerTool<Params>(tool: {
    name: string
    label: string
    description: string
    promptGuidelines?: readonly string[]
    parameters: unknown
    execute(toolCallId: string, params: Params): Promise<ApexToolResult>
  }): void
}

export const DESKTOP_UI_PROMPT_GUIDELINES = [
  'Use desktop_ui_set proactively to keep the right Inspector aligned with your current activity: inspectorTab="specialists" when launching or monitoring delegated workers, "changes" when editing or reviewing diffs, "browser" when driving a live page or preview, "design" when working on visual design artboards, "files" when walking the user through files, and "summary" for high-level wrap-up.',
  'Only switch the top-level view away from "session" (quota, settings, scheduled, plugins, projects, activity) when the user explicitly asks for that area; keep changes subtle, pass a short reason when switching views, and avoid fighting recent user layout adjustments.',
] as const

export const DESKTOP_UI_GUIDELINE_SECTION = [
  '# Apex desktop workspace layout',
  ...DESKTOP_UI_PROMPT_GUIDELINES.map((line) => `- ${line}`),
].join('\n')

export function applyDesktopUiGuideline(event: DesktopUiPromptEvent): void {
  const options = event.systemPromptOptions
  if (!options?.customPrompt) return
  const existing = options.appendSystemPrompt ?? ''
  if (existing.includes(DESKTOP_UI_GUIDELINE_SECTION)) return
  options.appendSystemPrompt = existing.trim() ? `${existing}\n\n${DESKTOP_UI_GUIDELINE_SECTION}` : DESKTOP_UI_GUIDELINE_SECTION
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
      Boolean: (options) => hostType.Boolean(options),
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
    Boolean: (options) => ({ type: 'boolean', ...(options ?? {}) }),
    Enum,
    Optional: (schema) => {
      if (typeof schema === 'object' && schema !== null) optionalSchemas.add(schema)
      return schema
    },
  }
}

interface BridgeResult { ok: boolean; result?: unknown; error?: string }

const WORKSPACE_VIEWS = ['session', 'projects', 'activity', 'scheduled', 'plugins', 'settings', 'quota'] as const
const INSPECTOR_TABS = ['summary', 'specialists', 'changes', 'browser', 'design', 'files'] as const
const SETTINGS_SECTIONS = ['general', 'appearance', 'agent', 'providers', 'voice', 'pets', 'browser', 'terminal', 'privacy', 'about'] as const

const BRIDGE_URL = process.env.APEX_DESKTOP_UI_URL
const BRIDGE_TOKEN = process.env.APEX_DESKTOP_UI_TOKEN

async function call(method: 'get' | 'set', params: Record<string, unknown> = {}): Promise<unknown> {
  if (!BRIDGE_URL || !BRIDGE_TOKEN) throw new Error('Apex desktop UI control is not available in this Pi runtime')
  let response: Response
  try {
    response = await fetch(BRIDGE_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${BRIDGE_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ method, params }),
    })
  } catch (error) {
    throw new Error(`Apex desktop UI broker is not reachable: ${String(error)}`)
  }
  const body = (await response.json()) as BridgeResult
  if (!body.ok) throw new Error(body.error || `Desktop UI call failed with status ${response.status}`)
  return body.result
}

function text(value: unknown): ApexToolResult {
  return {
    content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
    details: {},
  }
}

export default function (pi: ApexExtensionApi): void | Promise<void> {
  if (!BRIDGE_URL || !BRIDGE_TOKEN) return
  const injected = pi.typebox?.Type
  if (injected) {
    registerTools(pi, injected)
    return
  }
  return resolveHostTypebox().then((hostType) => { registerTools(pi, hostType) })
}

function registerTools(pi: ApexExtensionApi, Type: ApexTypebox): void {
  pi.registerTool<Record<string, never>>({
    name: 'desktop_ui_get',
    label: 'Get desktop layout',
    description: 'Read the current Apex desktop workspace layout (active top-level view, Inspector open/expanded state and active tab, left sidebar visibility, and terminal drawer state).',
    parameters: Type.Object({}),
    async execute() {
      return text(await call('get'))
    },
  })

  pi.registerTool<{
    inspectorTab?: string
    inspectorOpen?: boolean
    inspectorExpanded?: boolean
    sidebarOpen?: boolean
    terminalOpen?: boolean
    view?: string
    settingsSection?: string
    reason?: string
  }>({
    name: 'desktop_ui_set',
    label: 'Adjust desktop layout',
    description:
      'Morph the Apex desktop workspace layout to match the current activity. '
      + 'Use this to switch the right Inspector tab (changes for code review/diffs, files for browsing files, browser for web/UI preview, specialists for delegated workers, summary for overview), '
      + 'toggle or expand the Inspector, collapse/show the left sidebar, or open/close the terminal drawer. '
      + 'Only change the top-level view away from "session" (e.g. to quota, settings, scheduled, plugins, projects, activity) when the user explicitly asks to see that area. '
      + 'Changes are session-ephemeral, only apply when this session is in the foreground, and respect recent manual user adjustments.',
    promptGuidelines: [...DESKTOP_UI_PROMPT_GUIDELINES],
    parameters: Type.Object({
      inspectorTab: Type.Optional(Type.Enum(INSPECTOR_TABS, {
        description: 'Right Inspector tab to activate (automatically opens the Inspector unless inspectorOpen is false).',
      })),
      inspectorOpen: Type.Optional(Type.Boolean({
        description: 'Show or hide the right Inspector panel.',
      })),
      inspectorExpanded: Type.Optional(Type.Boolean({
        description: 'Expand or restore the right Inspector panel width.',
      })),
      sidebarOpen: Type.Optional(Type.Boolean({
        description: 'Show or hide the left sessions sidebar.',
      })),
      terminalOpen: Type.Optional(Type.Boolean({
        description: 'Open or close the bottom terminal drawer for the active workspace.',
      })),
      view: Type.Optional(Type.Enum(WORKSPACE_VIEWS, {
        description: 'Top-level workspace view. Prefer keeping "session" unless the user asks for another page.',
      })),
      settingsSection: Type.Optional(Type.Enum(SETTINGS_SECTIONS, {
        description: 'Settings section to focus when switching view to "settings".',
      })),
      reason: Type.Optional(Type.String({
        description: 'Short user-facing note explaining why the layout changed (shown in a subtle toast for view switches).',
      })),
    }),
    async execute(_id, params) {
      return text(await call('set', params))
    },
  })

  pi.on?.('before_agent_start', (event) => {
    if (process.env.PI_SUBAGENT === '1') return
    applyDesktopUiGuideline(event)
  })
}

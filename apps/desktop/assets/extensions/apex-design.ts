/**
 * Apex Design view capability extension for Pi.
 *
 * Loaded as an explicit extension by Pi runtimes started from the desktop app.
 * Talks exclusively to the runtime-scoped loopback Design broker (`APEX_DESIGN_URL`
 * + `APEX_DESIGN_TOKEN`), allowing agents to list, open, inspect, export, and
 * manage multi-frame HTML + image design workspaces alongside the user.
 */

interface ApexSchemaOptions { description?: string }

interface ApexTypebox {
  Object(properties: Record<string, unknown>): unknown
  String(options?: ApexSchemaOptions): unknown
  Number(options?: ApexSchemaOptions): unknown
  Array(item: unknown, options?: ApexSchemaOptions): unknown
  Enum(values: readonly string[], options?: ApexSchemaOptions): unknown
  Optional(schema: unknown): unknown
}

interface ApexToolResult {
  content: Array<{ type: 'text'; text: string }>
  details: Record<string, unknown>
}

export interface DesignPromptEvent {
  systemPromptOptions?: {
    customPrompt?: string
    appendSystemPrompt?: string
  }
}

export interface ApexDesignExtensionApi {
  typebox?: { Type: ApexTypebox }
  on?(event: 'before_agent_start', handler: (event: DesignPromptEvent) => void): void
  registerTool<Params>(tool: {
    name: string
    label: string
    description: string
    promptGuidelines?: readonly string[]
    parameters: unknown
    execute(toolCallId: string, params: Params): Promise<ApexToolResult>
  }): void
}

export const DESIGN_PROMPT_GUIDELINES = [
  'Use the `design` tool when creating, iterating on, or inspecting visual designs, prototypes, marketing assets, decks, or multi-artboard explorations.',
  'Call `design({ action: "list" })` to find the exact designs directory (`.apex/designs/<slug>/` inside the active project, or `~/.apex/designs/<slug>/` globally). Write self-contained offline HTML artboards and workspace-relative assets (`./styles.css`, `./hero.png`) into a single workspace folder (never external CDN URLs, Google Fonts, `fetch`/`XHR`, `localStorage`, or `document.cookie`), define theme variables in `:root { --bg: ...; }` for the Tokens inspector, declare dimensions with `<meta name="apex-artboard" content="WxH" data-label="Label">`, and include complete static first-paint HTML so artboards never appear blank.',
  'Use `design` to open or close the Design tab only when the user explicitly asks. Pass workspace-relative file names (not `.apex/designs/<slug>/...`), verify rendered output by checking diagnostics in `open`/`status` and visually inspecting `design({ action: "export", format: "png", scale: 1 })` before presenting, and tell users to switch to Preview mode (`R`) when testing interactive controls. Call `design({ action: "status" })` to inspect the user\'s active element selection, pinned annotations, and live render diagnostics, apply edits directly to the workspace files, and call `design({ action: "clear_pins" })` once resolved.',
] as const

export const DESIGN_GUIDELINE_SECTION = [
  '# Apex Design view',
  ...DESIGN_PROMPT_GUIDELINES.map((line) => `- ${line}`),
].join('\n')

export function applyDesignGuideline(event: DesignPromptEvent): void {
  const options = event.systemPromptOptions
  if (!options?.customPrompt) return
  const existing = options.appendSystemPrompt ?? ''
  if (existing.includes(DESIGN_GUIDELINE_SECTION)) return
  options.appendSystemPrompt = existing.trim() ? `${existing}\n\n${DESIGN_GUIDELINE_SECTION}` : DESIGN_GUIDELINE_SECTION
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
      Number: (options) => hostType.Number(options),
      Array: (item, options) => hostType.Array(item, options),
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
    Number: (options) => ({ type: 'number', ...(options ?? {}) }),
    Array: (items, options) => ({ type: 'array', items, ...(options ?? {}) }),
    Enum,
    Optional: (schema) => {
      if (typeof schema === 'object' && schema !== null) optionalSchemas.add(schema)
      return schema
    },
  }
}

interface BridgeResult { ok: boolean; result?: unknown; error?: string }

const DESIGN_ACTIONS = ['list', 'open', 'status', 'export', 'capture', 'draw', 'clear_pins', 'close'] as const
const DESIGN_PRESETS = ['auto', 'desktop', 'tablet', 'mobile', 'flyer-a4', 'flyer-letter', 'square', 'story', 'slide'] as const
const EXPORT_FORMATS = ['html', 'png', 'pdf'] as const

const BRIDGE_URL = process.env.APEX_DESIGN_URL
const BRIDGE_TOKEN = process.env.APEX_DESIGN_TOKEN

async function call(params: Record<string, unknown>): Promise<unknown> {
  if (!BRIDGE_URL || !BRIDGE_TOKEN) throw new Error('Apex Design view is not available in this Pi runtime')
  let response: Response
  try {
    response = await fetch(BRIDGE_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${BRIDGE_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'call', params }),
    })
  } catch (error) {
    throw new Error(`Apex Design broker is not reachable: ${String(error)}`)
  }
  const body = (await response.json()) as BridgeResult
  if (!body.ok) throw new Error(body.error || `Design tool call failed with status ${response.status}`)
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

export default function (pi: ApexDesignExtensionApi): void | Promise<void> {
  if (!BRIDGE_URL || !BRIDGE_TOKEN) return
  const injected = pi.typebox?.Type
  if (injected) {
    registerTools(pi, injected)
    return
  }
  return resolveHostTypebox().then((hostType) => { registerTools(pi, hostType) })
}

function registerTools(pi: ApexDesignExtensionApi, Type: ApexTypebox): void {
  pi.registerTool<{
    action: string
    workspace?: string
    name?: string
    file?: string
    files?: string[]
    preset?: string
    format?: string
    scale?: number
    operation?: string
    elements?: unknown[]
    ids?: string[]
  }>({
    name: 'design',
    label: 'Design workspace',
    description:
      'Control and inspect the Apex Design view: a multi-frame infinite canvas for HTML artboards and reference images. Use open and close only when the user explicitly asks. ' +
      'Actions: list (show designs directory and workspaces), open (open/create a workspace and display frames side by side), ' +
      'status (read open workspace, frames, currently selected element, and pinned annotations), ' +
      'capture (ask permission to save the full visible Apex window as a selectable HTML and PNG snapshot), draw (edit the active whiteboard or create whiteboard.board.json), export (render an HTML artboard offline to standalone html, png, or pdf), clear_pins (clear resolved annotations), close (close Design tab).',
    promptGuidelines: [...DESIGN_PROMPT_GUIDELINES],
    parameters: Type.Object({
      action: Type.Enum(DESIGN_ACTIONS, {
        description: 'Design operation to perform: list, open, status, export, capture, draw, clear_pins, or close.',
      }),
      workspace: Type.Optional(Type.String({
        description: 'Workspace slug (lowercase letters, digits, hyphens). Defaults to the active workspace or "default".',
      })),
      name: Type.Optional(Type.String({
        description: 'Display name when creating a new workspace via open.',
      })),
      file: Type.Optional(Type.String({
        description: 'Single relative HTML, image or whiteboard file path inside the workspace folder.',
      })),
      files: Type.Optional(Type.Array(Type.String(), {
        description: 'Multiple relative HTML, image or whiteboard file paths inside the workspace folder to display side by side.',
      })),
      preset: Type.Optional(Type.Enum(DESIGN_PRESETS, {
        description: 'Artboard dimension preset (desktop, tablet, mobile, flyer-a4, flyer-letter, square, story, slide, auto).',
      })),
      format: Type.Optional(Type.Enum(EXPORT_FORMATS, {
        description: 'Export format for action="export": html, png, or pdf.',
      })),
      scale: Type.Optional(Type.Number({
        description: 'PNG export scale factor (1 or 2; defaults to 2).',
      })),
      operation: Type.Optional(Type.Enum(['append', 'replace', 'clear'])),
      elements: Type.Optional(
        Type.Array(
          Type.Object({
            kind: Type.Enum(['stroke', 'rect', 'ellipse', 'line', 'arrow', 'text']),
            id: Type.String(),
            color: Type.String(),
            ...Object.fromEntries(['x', 'y', 'width', 'height', 'x1', 'x2', 'y1', 'y2', 'strokeWidth', 'fontSize'].map((key) => [key, Type.Optional(Type.Number())])),
            label: Type.Optional(Type.String()),
            fill: Type.Optional(Type.String()),
            text: Type.Optional(Type.String()),
            points: Type.Optional(Type.Array(Type.Number())),
          }),
          {
            description:
              'Use unique ids and hex colors. Strokes take flat x,y pairs. Boxes and ellipses take x,y,width,height. Lines and arrows take x1,y1,x2,y2. Include strokeWidth except for text which takes x,y,text,fontSize.',
          },
        ),
      ),
      ids: Type.Optional(Type.Array(Type.String(), {
        description: 'Specific pin IDs to clear for action="clear_pins" (omit to clear all pins).',
      })),
    }),
    async execute(_id, params) {
      return text(await call(params as Record<string, unknown>))
    },
  })

  pi.on?.('before_agent_start', (event) => {
    if (process.env.PI_SUBAGENT === '1') return
    applyDesignGuideline(event)
  })
}

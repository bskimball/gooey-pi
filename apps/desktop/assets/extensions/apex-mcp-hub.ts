interface BrokerOkResponse {
  ok: true
  result: Record<string, unknown> | Record<string, unknown>[]
}
interface BrokerErrorResponse {
  ok: false
  error: string
}
type BrokerResponse = BrokerOkResponse | BrokerErrorResponse

interface HubCallResultItem {
  server: string
  tool: string
  ok: boolean
  text: string
  isError?: boolean
  images?: Array<{ data: string; mimeType: string }>
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseBrokerResponse(rawText: string): BrokerResponse | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return null
  }
  if (!isPlainRecord(parsed) || typeof parsed.ok !== 'boolean') return null
  if (parsed.ok === false) {
    return typeof parsed.error === 'string' ? { ok: false, error: parsed.error } : null
  }
  const result = parsed.result
  if (Array.isArray(result) && result.every(isPlainRecord)) return { ok: true, result }
  if (isPlainRecord(result)) return { ok: true, result }
  return null
}

function parseCallResults(value: unknown): HubCallResultItem[] | null {
  if (!Array.isArray(value)) return null
  const out: HubCallResultItem[] = []
  for (const item of value) {
    if (!isPlainRecord(item)) return null
    if (
      typeof item.server !== 'string' || !item.server
      || typeof item.tool !== 'string' || !item.tool
      || typeof item.ok !== 'boolean'
      || typeof item.text !== 'string'
    ) return null
    if (item.isError !== undefined && typeof item.isError !== 'boolean') return null
    let images: Array<{ data: string; mimeType: string }> | undefined
    if (item.images !== undefined) {
      if (!Array.isArray(item.images)) return null
      images = []
      for (const img of item.images) {
        if (!isPlainRecord(img) || typeof img.data !== 'string' || !img.data || typeof img.mimeType !== 'string' || !img.mimeType) {
          return null
        }
        images.push({ data: img.data, mimeType: img.mimeType })
      }
    }
    out.push({
      server: item.server,
      tool: item.tool,
      ok: item.ok,
      text: item.text,
      ...(item.isError !== undefined ? { isError: item.isError } : {}),
      ...(images ? { images } : {}),
    })
  }
  return out
}

interface PromptEvent {
  systemPromptOptions?: { customPrompt?: string; appendSystemPrompt?: string }
}
interface HostType {
  Object(properties: Record<string, unknown>): unknown
  String(): unknown
  Boolean(): unknown
  Number(options?: Record<string, unknown>): unknown
  Array(items: unknown, options?: Record<string, unknown>): unknown
  Optional(schema: unknown): unknown
  Unsafe?(schema: unknown): unknown
}
type ToolContentBlock = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
interface PiApi {
  typebox?: { Type: HostType }
  on?(event: 'before_agent_start', handler: (event: PromptEvent) => void): void
  registerTool(tool: {
    name: string
    label: string
    description: string
    promptGuidelines?: readonly string[]
    parameters: unknown
    execute(id: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<{ content: ToolContentBlock[]; details: Record<string, unknown> }>
  }): void
}

const guidelines = [
  'For "add mcp server ...", connect, update, test, enable, disable or remove requests, call apex_mcp_manage with the server id, optional scope ("global" for all projects or "project" for this project only), and any required stdio command or Streamable HTTP URL (such as Exa or executor.sh). Ask only for missing required details.',
  'Discover and use configured global and project MCP Hub tools via apex_mcp_search → apex_mcp_describe → apex_mcp_call.',
]
const section = ['# Apex MCP Hub', ...guidelines.map((line) => `- ${line}`)].join('\n')
async function resolveHostTypebox(): Promise<HostType> {
  const moduleName = 'typebox'
  try {
    const host = await import(moduleName)
    if (host.Type) return host.Type
  } catch {
    /* Standalone hosts can accept JSON Schema directly. */
  }
  const optional = new Set<unknown>()
  return {
    String: () => ({ type: 'string' }),
    Boolean: () => ({ type: 'boolean' }),
    Number: (options) => ({ type: 'number', ...options }),
    Array: (items, options) => ({ type: 'array', items, ...options }),
    Object: (properties) => ({ type: 'object', properties, required: Object.keys(properties).filter((key) => !optional.has(properties[key])) }),
    Optional: (schema) => {
      optional.add(schema)
      return schema
    },
  }
}

export default function (pi: PiApi) {
  const url = process.env.APEX_MCP_HUB_URL
  const token = process.env.APEX_MCP_HUB_TOKEN
  if (!url || !token) return
  const injected = pi.typebox?.Type
  if (injected) return registerTools(pi, injected, url, token)
  return resolveHostTypebox().then((Type) => registerTools(pi, Type, url, token))
}

function registerTools(pi: PiApi, Type: HostType, url: string, token: string) {
  const raw = (schema: object) => Type.Unsafe?.(schema) ?? schema
  const strings = () => raw({ type: 'object', additionalProperties: { type: 'string' } })
  const target = { server: Type.String(), tool: Type.String() }
  function register(method: string, description: string, parameters: unknown, promptGuidelines?: string[]) {
    pi.registerTool({
      name: `apex_mcp_${method}`,
      label: `MCP Hub: ${method}`,
      description,
      parameters,
      promptGuidelines,
      async execute(_id, params, signal) {
        const response = await fetch(url, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ method, params }),
          signal,
        })
        const body = parseBrokerResponse(await response.text())
        if (!body) throw new Error('Invalid MCP Hub response')
        if (!body.ok) throw new Error(body.error || `MCP Hub request failed (${response.status})`)
        if (method === 'call') {
          const results = parseCallResults(body.result)
          if (!results) throw new Error('Invalid MCP Hub call response')
          const images: ToolContentBlock[] = []
          const summary = results.map(({ images: itemImages, ...rest }) => {
            if (!itemImages) return rest
            for (const img of itemImages) images.push({ type: 'image', ...img })
            return { ...rest, imageCount: itemImages.length }
          })
          return { content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }, ...images], details: {} }
        }
        return { content: [{ type: 'text', text: JSON.stringify(body.result ?? null, null, 2) }], details: {} }
      },
    })
  }
  register(
    'search',
    'Find tools on enabled MCP Hub servers.',
    Type.Object({
      query: Type.Optional(Type.String()),
      server: Type.Optional(Type.String()),
      limit: Type.Optional(Type.Number({ minimum: 1, maximum: 40 })),
    }),
    guidelines,
  )
  register(
    'describe',
    'Read input schemas for MCP Hub tools.',
    Type.Object({
      items: Type.Array(Type.Object(target), { minItems: 1, maxItems: 20 }),
    }),
  )
  register(
    'call',
    'Run MCP Hub tools concurrently.',
    Type.Object({
      calls: Type.Array(Type.Object({ ...target, arguments: Type.Optional(raw({ type: 'object', additionalProperties: true })) }), { minItems: 1, maxItems: 16 }),
    }),
  )
  register('list_servers', 'List MCP Hub servers and connection status without credentials.', Type.Object({}))
  register(
    'manage',
    'Manage global or project-only MCP Hub servers at user request. Provide id except for list. Set scope to "project" for project-only or "global" for all projects.',
    Type.Object({
      action: raw({ type: 'string', enum: ['add', 'update', 'remove', 'enable', 'disable', 'test', 'list'] }),
      id: Type.Optional(Type.String()),
      scope: Type.Optional(raw({ type: 'string', enum: ['global', 'project'] })),
      projectPath: Type.Optional(Type.String()),
      transport: Type.Optional(raw({ type: 'string', enum: ['stdio', 'http'] })),
      enabled: Type.Optional(Type.Boolean()),
      description: Type.Optional(Type.String()),
      command: Type.Optional(Type.String()),
      args: Type.Optional(Type.Array(Type.String())),
      cwd: Type.Optional(Type.String()),
      env: Type.Optional(strings()),
      url: Type.Optional(Type.String()),
      headers: Type.Optional(strings()),
    }),
  )
  pi.on?.('before_agent_start', (event) => {
    const options = event.systemPromptOptions
    if (process.env.PI_SUBAGENT === '1' || !options?.customPrompt) return
    const existing = options.appendSystemPrompt ?? ''
    if (!existing.includes(section)) options.appendSystemPrompt = existing.trim() ? `${existing}\n\n${section}` : section
  })
}

import * as S from 'effect/Schema'
import type { NativeComputerUse } from '../mcp-hub/service'

const featurePage = S.decodeUnknownOption(
  S.Struct({
    data: S.Array(S.Struct({ name: S.NonEmptyString, enabled: S.Boolean })),
    nextCursor: S.optional(S.NullOr(S.String)),
  }),
)
const installedPlugins = S.decodeUnknownOption(
  S.Struct({
    marketplaces: S.Array(S.Struct({ plugins: S.Array(S.Struct({ id: S.NonEmptyString, installed: S.Boolean, enabled: S.Boolean })) })),
    marketplaceLoadErrors: S.optional(S.Array(S.Unknown)),
  }),
)

const runtimePage = S.decodeUnknownOption(
  S.Struct({
    data: S.Array(
      S.Struct({
        name: S.NonEmptyString,
        runtimeStatus: S.NullOr(S.String),
        tools: S.Record(S.String, S.Struct({ name: S.NonEmptyString })),
        toolsError: S.optional(S.NullOr(S.String)),
      }),
    ),
    nextCursor: S.NullOr(S.String),
  }),
)

const providers = [
  { id: 'computer-use@openai-bundled', serverName: 'node_repl' },
  { id: 'unified-computer-use@openai-bundled', serverName: 'cua_repl' },
]

function runtimeCapability(serverName: string, response: unknown): NativeComputerUse {
  const page = runtimePage(response)
  if (page._tag === 'None' || page.value.nextCursor !== null) return 'unknown'
  if (!page.value.data.length) return 'unavailable'
  const [server] = page.value.data
  if (page.value.data.length !== 1 || server.name !== serverName) return 'unknown'
  switch (server.runtimeStatus) {
    case 'disabled':
    case 'authenticationRequired':
      return 'denied'
    case 'failed':
      // A stale executable path can leave a plugin installed without a runnable server.
      return /os error [23]\b|ENOENT|no such file or directory/i.test(server.toolsError ?? '') ? 'unavailable' : 'unknown'
    case 'connected':
      if (server.toolsError) return 'unknown'
      return server.tools.js?.name === 'js' ? 'available' : 'unavailable'
    default:
      return 'unknown'
  }
}

type Request = (method: string, params: Record<string, unknown>) => Promise<unknown>

export async function probeComputerUse(threadId: string, cwd: string, request: Request): Promise<NativeComputerUse> {
  try {
    const page = featurePage(await request('experimentalFeature/list', { threadId, limit: 500 }))
    if (page._tag === 'None') return 'unknown'
    const feature = page.value.data.find(({ name }) => name === 'computer_use')
    if (!feature) return 'unknown'
    if (!feature.enabled) return 'denied'

    const inventory = installedPlugins(await request('plugin/installed', { cwds: [cwd] }))
    if (inventory._tag === 'None' || inventory.value.marketplaceLoadErrors?.length) return 'unknown'
    const plugins = inventory.value.marketplaces.flatMap(({ plugins }) => plugins)
    const states = await Promise.all(
      providers.map(async ({ id, serverName }): Promise<NativeComputerUse> => {
        const plugin = plugins.find((plugin) => plugin.id === id)
        if (!plugin?.installed) return 'unavailable'
        if (!plugin.enabled) return 'denied'
        return runtimeCapability(serverName, await request('mcpServerStatus/list', { threadId, serverName, detail: 'toolsAndAuthOnly' }))
      }),
    )
    if (states.includes('available')) return 'available'
    if (states.includes('denied')) return 'denied'
    return states.includes('unknown') ? 'unknown' : 'unavailable'
  } catch {
    return 'unknown'
  }
}

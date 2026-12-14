import { CapabilityBridge, type CapabilityClaim } from 'apex-core/lib/capability-bridge'
import * as S from 'effect/Schema'
import type { McpHubService } from './service'

const request = S.decodeUnknownOption(
  S.Struct({
    method: S.Literals(['search', 'describe', 'call', 'list_servers', 'list', 'manage']),
    params: S.Record(S.String, S.Unknown),
  }),
)

export class McpHubAgentBridge extends CapabilityBridge {
  protected readonly rateLimit = 120
  protected readonly rateLimitError = 'MCP Hub rate limit exceeded'

  constructor(private readonly service: McpHubService) {
    super()
  }

  protected environmentEntries(url: string, token: string) {
    return { APEX_MCP_HUB_URL: url, APEX_MCP_HUB_TOKEN: token }
  }

  protected async dispatch(method: string, params: Record<string, unknown>, claim: CapabilityClaim, signal?: AbortSignal) {
    const decoded = request({ method, params })
    if (decoded._tag === 'None') throw new TypeError('Invalid MCP Hub request')
    const { __cwd: _ignored, ...payload } = decoded.value.params
    return this.service.executeHubTool(`apex_mcp_${decoded.value.method}`, payload, { callerCwd: claim.cwd, signal })
  }
}

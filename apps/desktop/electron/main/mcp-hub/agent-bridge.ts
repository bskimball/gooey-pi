import { CapabilityBridge } from 'apex-core/lib/capability-bridge'
import * as S from 'effect/Schema'
import { callArgs, describeArgs, searchArgs, type McpHubService } from './service'

function decode<T extends S.ConstraintDecoder<unknown>>(schema: T, params: unknown): T['Type'] {
  const decoded = S.decodeUnknownOption(schema, { onExcessProperty: 'error' })(params)
  if (decoded._tag === 'None') throw new TypeError('Invalid MCP Hub parameters')
  return decoded.value
}

export class McpHubAgentBridge extends CapabilityBridge {
  protected readonly rateLimit = 120
  protected readonly rateLimitError = 'MCP Hub rate limit exceeded'

  constructor(private readonly service: McpHubService) { super() }

  protected environmentEntries(url: string, token: string) {
    return { APEX_MCP_HUB_URL: url, APEX_MCP_HUB_TOKEN: token }
  }

  protected async dispatch(method: string, params: Record<string, unknown>) {
    const cwd = typeof params.__cwd === 'string' && params.__cwd.trim() ? params.__cwd.trim() : undefined
    const payload = '__cwd' in params ? Object.fromEntries(Object.entries(params).filter(([k]) => k !== '__cwd')) : params
    switch (method) {
      case 'search': return this.service.searchTools({ ...decode(searchArgs, payload), ...(cwd ? { projectPath: cwd } : {}) })
      case 'describe': return this.service.describeTools(decode(describeArgs, payload).items, cwd)
      case 'call': return this.service.callTools(decode(callArgs, payload).calls, cwd)
      case 'list_servers': return this.service.listServers(cwd)
      case 'manage': return this.service.manage(payload, cwd)
      default: throw new TypeError('Unsupported MCP Hub method')
    }
  }
}

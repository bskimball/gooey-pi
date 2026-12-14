import { mcpIntegrations, type McpIntegrationId } from 'apex-core/mcp-integrations'
import type { McpIntegrationInput } from 'apex-core/types/api'
import * as S from 'effect/Schema'
import type { McpHubServerRecord } from './store'

const secret = S.String.check(S.isMaxLength(4096), S.isPattern(/^[a-zA-Z0-9._~+/=-]+$/))
const input = S.Union([
  S.Struct({ id: S.Literal('exa'), apiKey: secret }),
  S.Struct({ id: S.Literal('context7'), apiKey: S.optional(secret) }),
  S.Struct({ id: S.Literal('github'), token: S.optional(secret), allowWrites: S.optional(S.Boolean) }),
])
const decodeInput = S.decodeUnknownOption(input, { onExcessProperty: 'error' })
export function integrationInput(raw: unknown): McpIntegrationInput {
  const parsed = decodeInput(raw)
  if (parsed._tag === 'None') throw new Error('Invalid integration or credential. Check your key and try again.')
  return parsed.value
}

export interface IntegrationAuth {
  encrypt(value: string): Buffer
  decrypt(value: Buffer): string
  githubSignIn(allowWrites: boolean): Promise<string>
  confirmGithubWrite(tool: string, args: Record<string, unknown>): Promise<boolean>
}

export const integrationConfig = S.Struct({ id: S.Literals(['exa', 'context7', 'github']), encrypted: S.optional(S.NonEmptyString), readOnly: S.optional(S.Boolean) })
type Config = typeof integrationConfig.Type
const credential = S.decodeUnknownOption(S.fromJsonString(S.Struct({ id: integrationConfig.fields.id, readOnly: S.optional(S.Boolean), value: secret })))
function endpoint(id: McpIntegrationId, readOnly?: boolean) {
  return mcpIntegrations[id].url + (id === 'github' && readOnly ? 'readonly' : '')
}

export async function prepareIntegration(input: McpIntegrationInput, auth: IntegrationAuth): Promise<Extract<McpHubServerRecord, { transport: 'http' }>> {
  const { id } = input
  const readOnly = input.id === 'github' ? !input.allowWrites : undefined
  const value = input.id === 'github' ? (input.token ?? (await auth.githubSignIn(Boolean(input.allowWrites)))) : input.apiKey
  const encrypted = value ? auth.encrypt(JSON.stringify({ id, readOnly, value })).toString('base64') : undefined
  return {
    id,
    scope: 'global',
    transport: 'http',
    url: endpoint(id, readOnly),
    description: mcpIntegrations[id].description,
    integration: { id, encrypted, readOnly },
    enabled: true,
    updatedAt: new Date().toISOString(),
  }
}

// Bind credentials to the preset and access mode, never to editable server fields.
export function integrationHeaders(config: Config, auth?: IntegrationAuth): Record<string, string> {
  if (!config.encrypted && config.id === 'context7') return {}
  if (!config.encrypted || !auth) throw new Error('Reconnect this integration in MCP Hub.')
  const decoded = credential(auth.decrypt(Buffer.from(config.encrypted, 'base64')))
  if (decoded._tag === 'None' || decoded.value.id !== config.id || decoded.value.readOnly !== config.readOnly) throw new Error('Reconnect this integration in MCP Hub.')
  const { value } = decoded.value
  return config.id === 'exa' ? { 'x-api-key': value } : { Authorization: `Bearer ${value}` }
}

export function validateIntegration(record: Extract<McpHubServerRecord, { transport: 'http' }>) {
  const config = record.integration
  if (!config) return
  if (record.id !== config.id || record.scope !== 'global' || record.headers || record.url !== endpoint(config.id, config.readOnly) || (config.id === 'github' && config.readOnly === undefined)) {
    throw new Error('Invalid MCP integration configuration')
  }
}

import * as S from 'effect/Schema'
import { toolResultContent, withoutToolImages } from './tool-result-content'
import { APEX_THINKING_LEVELS, type ApexEventEnvelope, type ApexModelCatalog, type ApexModelDescriptor, type ApexThinkingLevel } from 'apex-core/types/api'

const id = S.NonEmptyString
const rpcId = S.Union([id, S.Int])
const object = S.Record(S.String, S.Unknown)
const version = S.optional(S.Literal('2.0')) // Codex stdio omits the JSON-RPC version.
const failure = S.Struct({ message: S.String, codexErrorInfo: S.optional(S.Unknown), contextWindowExceeded: S.optional(S.Boolean) })
export function codexFailure(error?: typeof failure.Type | null) {
  const contextWindowExceeded = error?.codexErrorInfo === 'contextWindowExceeded' || error?.contextWindowExceeded === true
  return { stopReason: 'error', errorMessage: error?.message ?? 'Codex turn failed', ...(contextWindowExceeded ? { contextWindowExceeded } : {}) }
}
export const decodeFrame = S.decodeUnknownSync(
  S.fromJsonString(
    S.Union([
      S.Struct({ jsonrpc: version, method: id, id: S.optional(rpcId), params: object }),
      S.Struct({ jsonrpc: version, id: rpcId, error: S.Struct({ code: S.Int, message: S.String }) }),
      S.Struct({ jsonrpc: version, id: rpcId, result: object }),
    ]),
  ),
)

const turn = S.Struct({ id, status: S.Literals(['inProgress', 'completed', 'failed', 'interrupted']), error: S.optional(S.NullOr(failure)) })
const thread = S.Struct({ id, cwd: S.String, path: S.optional(S.NullOr(S.String)), preview: S.optional(S.String), updatedAt: S.optional(S.Number), turns: S.optional(S.Array(turn)) })
const optionalText = S.optional(S.NullOr(S.String))
export const decodeThread = S.decodeUnknownSync(S.Struct({ thread, model: id, reasoningEffort: optionalText, serviceTier: optionalText }))
export const decodeThreadList = S.decodeUnknownSync(S.Struct({ data: S.Array(thread), nextCursor: S.NullOr(S.String) }))
export const decodeInitialize = S.decodeUnknownSync(S.Struct({ userAgent: id }))
export const decodeTurn = S.decodeUnknownSync(S.Struct({ turn }))
export const decodeSteer = S.decodeUnknownSync(S.Struct({ turnId: id }))
export const decodeUnsubscribe = S.decodeUnknownSync(S.Struct({ status: S.Literals(['notLoaded', 'notSubscribed', 'unsubscribed']) }))
const itemRef = { threadId: id, turnId: id, itemId: id }
export const isApproval = S.is(
  S.Struct({
    ...itemRef,
    reason: optionalText,
    command: optionalText,
    cwd: optionalText,
    grantRoot: optionalText,
    networkApprovalContext: S.optional(S.NullOr(S.Struct({ host: id, protocol: id }))),
    kind: S.optional(S.String),
  }),
)
const environmentPath = S.Union([
  S.Struct({ type: S.Literal('path'), path: id }),
  S.Struct({ type: S.Literal('glob_pattern'), pattern: id }),
  S.Struct({
    type: S.Literal('special'),
    value: S.Union([S.Struct({ kind: S.Literals(['root', 'minimal', 'tmpdir', 'slash_tmp']) }), S.Struct({ kind: S.Literal('project_roots'), subpath: S.NullOr(S.String) })]),
  }),
])
// Decode a projection rather than echoing unrecognized permission fields into a grant.
export const decodePermissions = S.decodeUnknownOption(
  S.Struct({
    network: S.NullOr(S.Struct({ enabled: S.NullOr(S.Boolean) })),
    fileSystem: S.NullOr(
      S.Struct({
        read: S.NullOr(S.Array(id)),
        write: S.NullOr(S.Array(id)),
        globScanMaxDepth: S.optional(S.Int),
        entries: S.optional(S.Array(S.Struct({ path: environmentPath, access: S.Literals(['read', 'write', 'deny']) }))),
      }),
    ),
  }),
)
export const isResolved = S.is(S.Struct({ threadId: id, requestId: rpcId }))
const model = S.Struct({
  id,
  model: id,
  displayName: S.String,
  hidden: S.Boolean,
  supportedReasoningEfforts: S.Array(S.Struct({ reasoningEffort: id })),
  inputModalities: S.Array(S.String),
  additionalSpeedTiers: S.optional(S.Array(S.String)),
  serviceTiers: S.optional(S.Array(S.Struct({ id }))),
})
export const decodeModelList = S.decodeUnknownSync(S.Struct({ data: S.Array(model), nextCursor: S.NullOr(S.String) }))

export function thinkingLevel(effort: string | null | undefined): ApexThinkingLevel | undefined {
  return effort === 'none' ? 'off' : APEX_THINKING_LEVELS.find((level) => level === effort)
}

export function mapCodexModelsToCatalog(models: readonly (typeof model.Type)[], apexVersion = 'unknown', refreshedAt = new Date(0).toISOString()): ApexModelCatalog {
  const visible = models
    .filter((m) => !m.hidden)
    .map((m): ApexModelDescriptor => {
      const levels = new Set(m.supportedReasoningEfforts.map((option) => thinkingLevel(option.reasoningEffort)))
      const availableThinkingLevels = APEX_THINKING_LEVELS.filter((level) => levels.has(level))
      const tiers = [...(m.additionalSpeedTiers ?? []), ...(m.serviceTiers ?? []).map((tier) => tier.id)]
      return {
        provider: 'codex',
        key: `codex/${m.model}`,
        id: m.model,
        name: m.displayName || m.model,
        reasoning: availableThinkingLevels.some((level) => level !== 'off'),
        availableThinkingLevels,
        input: m.inputModalities.filter((input) => input === 'text' || input === 'image'),
        // model/list doesn't advertise limits; thread/tokenUsage/updated supplies the actual context window.
        contextWindow: 0,
        maxTokens: 0,
        fastModeSupported: tiers.includes('fast') || tiers.includes('priority'),
        available: true,
      }
    })
  return {
    apexVersion,
    refreshedAt,
    models: visible,
    providers: [{ id: 'codex', name: 'OpenAI Codex', authMethod: 'external', configured: true, enabled: true, modelCount: visible.length, availableModelCount: visible.length }],
  }
}

const changes = S.Array(S.Struct({ path: S.String, diff: S.String }))
const tool = S.Union([
  S.Struct({ type: S.Literal('commandExecution'), id, command: S.String, cwd: S.optional(S.String), status: id, aggregatedOutput: optionalText, exitCode: S.optional(S.NullOr(S.Int)) }),
  S.Struct({ type: S.Literal('fileChange'), id, changes, status: id }),
  S.Struct({
    type: S.Literals(['mcpToolCall', 'dynamicToolCall', 'collabAgentToolCall']),
    id,
    tool: id,
    status: id,
    arguments: S.optional(S.Unknown),
    server: S.optional(S.String),
    prompt: optionalText,
    result: S.optional(S.Unknown),
    error: S.optional(S.NullOr(failure)),
    contentItems: S.optional(S.Unknown),
    success: S.optional(S.NullOr(S.Boolean)),
    agentsStates: S.optional(S.Unknown),
    receiverThreadIds: S.optional(S.Array(id)), model: optionalText, reasoningEffort: optionalText,
  }),
  S.Struct({
    type: S.Literals(['webSearch', 'imageView', 'imageGeneration', 'sleep']),
    id,
    query: S.optional(S.String),
    path: S.optional(S.String),
    status: S.optional(S.String),
    revisedPrompt: optionalText,
  }),
])
const isTool = S.is(S.Struct({ threadId: id, turnId: id, item: tool }))
const isDelta = S.is(S.Struct({ ...itemRef, delta: S.String }))
const isPatch = S.is(S.Struct({ ...itemRef, changes }))
const isUsage = S.is(S.Struct({ threadId: id, turnId: id, tokenUsage: S.Struct({ last: S.Struct({ totalTokens: S.Int }), modelContextWindow: S.NullOr(S.Int) }) }))
export const isTurn = S.is(S.Struct({ threadId: id, turn }))
export const isTurnError = S.is(S.Struct({ threadId: id, turnId: id, error: failure, willRetry: S.Boolean }))

function patchText(files: typeof changes.Type) {
  return files.map((file) => `${file.path}\n${file.diff}`).join('\n')
}

function result(text: string) {
  return { content: [{ type: 'text', text }] }
}

const contentEnvelope = S.decodeUnknownOption(S.Struct({
  content: S.optional(S.Array(S.Unknown)),
  contentItems: S.optional(S.Array(S.Unknown)),
  isError: S.optional(S.Unknown),
}))
const isDynamicText = S.is(S.Struct({ type: S.Literal('inputText'), text: S.String }))
const isDynamicImage = S.is(S.Struct({ type: S.Literal('inputImage'), imageUrl: S.String }))

function codexBlock(block: unknown) {
  if (isDynamicText(block)) return { type: 'text', text: block.text }
  if (!isDynamicImage(block)) return block
  const match = /^data:([^;,]+);base64,/i.exec(block.imageUrl)
  return match ? { type: 'image', mimeType: match[1], data: block.imageUrl.slice(match[0].length) } : undefined
}

function toolEvent(item: typeof tool.Type, started: boolean, previous: string) {
  let toolName: string = item.type
  let args: unknown
  let text = item.status ?? ''
  let isError = item.status === 'failed' || item.status === 'declined' || item.status === 'cancelled'
  switch (item.type) {
    case 'commandExecution':
      args = { command: item.command, cwd: item.cwd }
      text = item.aggregatedOutput ?? (previous || text)
      isError ||= item.exitCode != null && item.exitCode !== 0
      break
    case 'fileChange':
      args = { changes: item.changes }
      text = patchText(item.changes) || previous || text
      break
    case 'mcpToolCall':
    case 'dynamicToolCall':
    case 'collabAgentToolCall':
      toolName = item.server ? `${item.server}/${item.tool}` : item.tool
      args = item.arguments ?? { prompt: item.prompt }
      isError ||= !!item.error || item.success === false
      if (item.type === 'collabAgentToolCall') {
        const metadata = { receiverThreadIds: item.receiverThreadIds, model: item.model, reasoningEffort: item.reasoningEffort }
        args = { prompt: item.prompt, ...metadata }
        text = JSON.stringify({ ...metadata, agentsStates: withoutToolImages(item.agentsStates), error: item.error?.message })
      } else if (!started) {
        const output = item.result ?? item.contentItems ?? item.agentsStates
        const decoded = contentEnvelope(output)
        const envelope = decoded._tag === 'Some' ? decoded.value : undefined
        const blocks = Array.isArray(output) ? output : envelope?.content ?? envelope?.contentItems
        if (blocks && !item.error) {
          isError ||= envelope?.isError === true
          const content = toolResultContent(blocks.map(codexBlock))
          return { type: 'tool_execution_end', toolCallId: item.id, toolName, isError, result: { content } }
        }
        text = item.error?.message ?? JSON.stringify(withoutToolImages(output)) ?? text
      }
      break
    default:
      args = { query: item.query, path: item.path, prompt: item.revisedPrompt }
      text ||= item.query ?? item.path ?? 'Completed'
  }
  return started ? { type: 'tool_execution_start', toolCallId: item.id, toolName, args } : { type: 'tool_execution_end', toolCallId: item.id, toolName, isError, result: result(text) }
}

export function translateCodexNotification({ method, params }: { method: string; params: unknown }, context: { previousOutput?: string; errorReported?: boolean; failure?: ReturnType<typeof codexFailure> } = {}): ApexEventEnvelope['event'][] {
  switch (method) {
    case 'turn/started':
      return isTurn(params) ? [{ type: 'agent_start' }, { type: 'turn_start' }] : []
    case 'item/agentMessage/delta':
    case 'item/reasoning/textDelta':
    case 'item/reasoning/summaryTextDelta':
      return isDelta(params) ? [{ type: 'message_update', assistantMessageEvent: { type: method === 'item/agentMessage/delta' ? 'text_delta' : 'thinking_delta', delta: params.delta } }] : []
    case 'item/started':
    case 'item/completed':
      return isTool(params) ? [toolEvent(params.item, method === 'item/started', context.previousOutput ?? '')] : []
    case 'item/commandExecution/outputDelta':
    case 'item/fileChange/outputDelta':
    case 'item/fileChange/patchUpdated': {
      const toolName = method === 'item/commandExecution/outputDelta' ? 'commandExecution' : 'fileChange'
      if (method === 'item/fileChange/patchUpdated') {
        return isPatch(params) ? [{ type: 'tool_execution_update', toolName, toolCallId: params.itemId, partialResult: result(patchText(params.changes)) }] : []
      }
      // The reducer replaces partialResult rather than appending it.
      return isDelta(params) ? [{ type: 'tool_execution_update', toolName, toolCallId: params.itemId, partialResult: result(((context.previousOutput ?? '') + params.delta).slice(-64_000)) }] : []
    }
    case 'thread/tokenUsage/updated': {
      if (!isUsage(params)) return []
      const {
        last: { totalTokens: tokens },
        modelContextWindow: contextWindow,
      } = params.tokenUsage
      return contextWindow && contextWindow > 0 && tokens >= 0 ? [{ type: 'context_usage', contextUsage: { tokens, contextWindow, percent: (tokens * 100) / contextWindow } }] : []
    }
    case 'error':
      if (!isTurnError(params) || params.willRetry || context.errorReported) return []
      return [{ type: 'message_end', message: { role: 'assistant', ...codexFailure(params.error) } }]
    case 'turn/completed': {
      if (!isTurn(params)) return []
      const outcome = context.errorReported || params.turn.status === 'failed'
        ? context.failure ?? codexFailure(params.turn.error)
        : { stopReason: params.turn.status === 'interrupted' ? 'aborted' : 'stop' }
      return [
        ...(context.errorReported ? [] : [{ type: 'message_end', message: { role: 'assistant', ...outcome } }]),
        { type: 'agent_end', ...outcome },
      ]
    }
    default:
      return []
  }
}

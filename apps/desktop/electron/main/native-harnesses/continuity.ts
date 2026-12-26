import { createMachine, initialTransition, transition } from 'xstate'
import type { ApexEventEnvelope, TranscriptMessage } from 'apex-core/types/api'
import * as S from 'effect/Schema'
import { stripNativeRouting } from '../../../../../packages/core/src/sessions/pi'

export { stripNativeRouting }

export function escapeThreadContinuitySkillTokens(text: string): string {
  return text.replace(/(^|\s)(\$[a-zA-Z0-9_-]+)/g, '$1\\$2')
}

function formatTurn({ role, parts }: TranscriptMessage): string {
  if (role !== 'user' && role !== 'assistant') return ''
  let text = parts.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n')
  text = stripNativeRouting(text)
  if (!text.trim() && role === 'assistant') {
    const tools = new Set(parts.flatMap((part) => part.type === 'toolCall' ? [part.name] : []))
    if (tools.size) text = `[Used tools: ${[...tools].join(', ')}]`
  }
  return text.trim() ? `${role === 'user' ? 'User' : 'Assistant'}: ${escapeThreadContinuitySkillTokens(text)}` : ''
}

export function buildThreadContinuityPrompt(
  messages: readonly TranscriptMessage[],
  userMessage: string,
  options?: { maxChars?: number; startIndex?: number },
): string {
  return buildThreadContinuityPromptWithMeta(messages, userMessage, options).prompt
}

export function buildThreadContinuityPromptWithMeta(messages: readonly TranscriptMessage[], userMessage: string, options?: { maxChars?: number; startIndex?: number }) {
  const start = options?.startIndex ?? 0
  let remaining = options?.maxChars ?? 24_000
  let omittedCount = messages.length
  const turns: string[] = []
  for (let i = messages.length - 1; i >= 0 && remaining > 0; i--) {
    const turn = formatTurn(messages[i])
    if (turn.length > remaining && turns.length) break
    omittedCount = i
    if (!turn) continue
    const marker = '[...truncated]'
    turns.push(turn.length > remaining ? turn.slice(0, Math.max(0, remaining - marker.length)) + marker : turn)
    remaining -= turn.length + 1
  }
  const hint = omittedCount ? `Earlier turns (indices ${start}..${start + omittedCount - 1}) were omitted for brevity. Call apex_read_thread(fromTurn: ${start}, toTurn: ${start + Math.min(50, omittedCount) - 1}) for earlier history.\n` : ''
  const prompt = !turns.length && !hint ? userMessage : `[Thread Continuity Context]
${hint}The following conversation already took place in this thread before switching models. Continue naturally without mentioning an agent or model handoff.

${turns.reverse().join('\n')}

[Current Request]
${userMessage}`
  return { prompt, omittedCount, totalCount: messages.length }
}

// A message can fail before a bare agent_end. Only an uninterrupted turn commits its replay cursor.
const turnMachine = createMachine({
  initial: 'running',
  states: {
    running: { on: { FAIL: 'failed', OVERFLOW: 'overflow', END: 'complete' } },
    failed: { on: { OVERFLOW: 'overflow' } },
    overflow: {},
    complete: {},
  },
})
export const [initialTurn] = initialTransition(turnMachine)
const terminalMessage = S.decodeUnknownOption(S.Struct({
  stopReason: S.optional(S.NullOr(S.String)), errorMessage: S.optional(S.NullOr(S.String)), contextWindowExceeded: S.optional(S.Boolean),
}))
const failedReasons = new Set(['error', 'failed', 'abort', 'aborted', 'interrupted', 'cancelled', 'canceled', 'max_tokens'])

export const PROMPT_TIMEOUT_ERROR_CODE = 'PROMPT_TIMEOUT'
const PROMPT_TIMEOUT_MESSAGE_PREFIX = 'session/prompt: no response within '

export class PromptTimeoutError extends Error {
  readonly code = PROMPT_TIMEOUT_ERROR_CODE

  constructor(message: string) {
    super(message)
    this.name = 'PromptTimeoutError'
  }
}

export function isPromptTimeoutError(error: unknown): boolean {
  if (error instanceof PromptTimeoutError) return true
  if (typeof error === 'string') return error.startsWith(PROMPT_TIMEOUT_MESSAGE_PREFIX)
  const details = errorDetails(error)
  if (details._tag !== 'Some') return false
  return details.value.code === PROMPT_TIMEOUT_ERROR_CODE
    || (typeof details.value.message === 'string' && details.value.message.startsWith(PROMPT_TIMEOUT_MESSAGE_PREFIX))
}

export function trackTurn(turn: typeof initialTurn, event: ApexEventEnvelope['event']) {
  if (event.type === 'agent_start') return initialTurn
  if (event.type !== 'message_end' && event.type !== 'agent_end' && event.type !== 'error' && event.type !== 'transport_error') return turn
  const decoded = event.message ? terminalMessage(event.message) : undefined
  const message = decoded?._tag === 'Some' ? decoded.value : undefined
  const error = event.errorMessage ?? message?.errorMessage ?? event.error
  const isTimeout = event.errorCode === PROMPT_TIMEOUT_ERROR_CODE || (error !== undefined && isPromptTimeoutError(error))
  if (!isTimeout && (event.contextWindowExceeded || message?.contextWindowExceeded || (error && isContextOverflowError(error)))) {
    return transition(turnMachine, turn, { type: 'OVERFLOW' })[0]
  }
  if (event.type === 'error' || event.type === 'transport_error' || error || [event.stopReason, message?.stopReason].some(reason => typeof reason === 'string' && failedReasons.has(reason))) {
    return transition(turnMachine, turn, { type: 'FAIL' })[0]
  }
  return event.type === 'agent_end' ? transition(turnMachine, turn, { type: 'END' })[0] : turn
}

const errorDetails = S.decodeUnknownOption(S.Struct({ code: S.optional(S.Unknown), message: S.optional(S.String) }))

export function isContextOverflowError(error: unknown): boolean {
  if (isPromptTimeoutError(error)) return false
  const details = errorDetails(error)
  const message = typeof error === 'string' ? error : details._tag === 'Some' ? [details.value.code, details.value.message].filter(value => typeof value === 'string').join(' ') : ''
  return /contextWindowExceeded|context_length_exceeded|maximum context length|context window|(?:prompt|input) is too long|token limit|exceeds the maximum number of tokens/i.test(message) ||
    (/RESOURCE_EXHAUSTED/i.test(message) && /context|token/i.test(message))
}

export function threadHistoryPage(history: readonly TranscriptMessage[], { offset = 0, limit = 20, query }: { offset?: number; limit?: number; query?: string }) {
  const needle = query?.toLowerCase()
  const messages = []
  let budget = 60_000
  const start = Math.min(history.length, Math.floor(offset))
  for (let index = start; index < history.length && messages.length < Math.floor(limit); index++) {
    const { role, parts } = history[index]
    const text = stripNativeRouting(parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n'))
    const tools = parts.flatMap(part => part.type === 'toolCall' ? [part.name.slice(0, 100)] : []).slice(0, 10)
    if (needle && ![text, ...tools].some(value => value.toLowerCase().includes(needle))) continue
    const row = { index, role, text: text.slice(0, 8000), tools }
    budget -= JSON.stringify(row).length + 1
    if (budget < 0) break
    messages.push(row)
  }
  return { totalMessages: history.length, returnedStart: messages[0]?.index ?? start, returnedCount: messages.length, messages }
}

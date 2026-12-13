import type { TranscriptMessage } from 'apex-core/types/api'
import * as S from 'effect/Schema'

export function escapeThreadContinuitySkillTokens(text: string): string {
  return text.replace(/(^|\s)(\$[a-zA-Z0-9_-]+)/g, '$1\\$2')
}

function formatTurn({ role, parts }: TranscriptMessage): string {
  if (role !== 'user' && role !== 'assistant') return ''
  let text = parts.flatMap((part) => part.type === 'text' ? [part.text] : []).join('\n')
  if (!text.trim() && role === 'assistant') {
    const tools = new Set(parts.flatMap((part) => part.type === 'toolCall' ? [part.name] : []))
    if (tools.size) text = `[Used tools: ${[...tools].join(', ')}]`
  }
  return text.trim() ? `${role === 'user' ? 'User' : 'Assistant'}: ${escapeThreadContinuitySkillTokens(text)}` : ''
}

export function buildThreadContinuityPrompt(
  messages: readonly TranscriptMessage[],
  userMessage: string,
  options?: { maxChars?: number },
): string {
  return buildThreadContinuityPromptWithMeta(messages, userMessage, options).prompt
}

export function buildThreadContinuityPromptWithMeta(messages: readonly TranscriptMessage[], userMessage: string, options?: { maxChars?: number }) {
  let remaining = options?.maxChars ?? 24_000
  let omittedCount = messages.length
  const turns: string[] = []
  for (let i = messages.length - 1; i >= 0 && remaining > 0; i--) {
    const turn = formatTurn(messages[i])
    if (turn.length > remaining && turns.length) break
    omittedCount = i
    if (!turn) continue
    turns.push(turn.slice(0, remaining))
    remaining -= turn.length + 1
  }
  const hint = omittedCount ? `Earlier turns (indices 0..${omittedCount - 1}) were omitted for brevity. Call apex_read_thread(offset, limit) if you need verbatim earlier history.\n` : ''
  const prompt = !turns.length && !hint ? userMessage : `[Thread Continuity Context]
${hint}The following conversation already took place in this thread before switching models. Continue naturally without mentioning an agent or model handoff.

${turns.reverse().join('\n')}

[Current Request]
${userMessage}`
  return { prompt, omittedCount, totalCount: messages.length }
}

const errorDetails = S.decodeUnknownOption(S.Struct({ code: S.optional(S.Unknown), message: S.optional(S.String) }))

export function isContextOverflowError(error: unknown): boolean {
  const details = errorDetails(error)
  const message = typeof error === 'string' ? error : details._tag === 'Some' ? [details.value.code, details.value.message].filter(value => typeof value === 'string').join(' ') : ''
  return /context_length_exceeded|maximum context length|context window|(?:prompt|input) is too long|token limit|exceeds the maximum number of tokens/i.test(message) ||
    (/RESOURCE_EXHAUSTED/i.test(message) && /context|token/i.test(message))
}

export function threadHistoryPage(history: readonly TranscriptMessage[], { offset = 0, limit = 20, query }: { offset?: number; limit?: number; query?: string }) {
  const needle = query?.toLowerCase()
  const messages = []
  let budget = 60_000
  const start = Math.min(history.length, Math.floor(offset))
  for (let index = start; index < history.length && messages.length < Math.floor(limit); index++) {
    const { role, parts } = history[index]
    const text = parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
    const tools = parts.flatMap(part => part.type === 'toolCall' ? [part.name.slice(0, 100)] : []).slice(0, 10)
    if (needle && ![text, ...tools].some(value => value.toLowerCase().includes(needle))) continue
    const row = { index, role, text: text.slice(0, 8000), tools }
    budget -= JSON.stringify(row).length + 1
    if (budget < 0) break
    messages.push(row)
  }
  return { totalMessages: history.length, returnedStart: messages[0]?.index ?? start, returnedCount: messages.length, messages }
}

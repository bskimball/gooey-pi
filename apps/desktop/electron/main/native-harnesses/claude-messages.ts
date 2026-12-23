import type { SDKMessage, SessionMessage } from '@anthropic-ai/claude-agent-sdk'
import * as S from 'effect/Schema'
import type { ApexEventEnvelope, MessagePart, TranscriptMessage } from 'apex-core/types/api'
import { isRecord } from 'apex-core/validation'

type ApexEvent = ApexEventEnvelope['event']

/** What one turn has already shown, so complete messages do not repeat streamed text. */
export interface ClaudeTranslation {
  readonly tools: Map<string, { name: string; args: unknown }>
  streamedMessage?: string
  lastBlock?: string
  compacting?: 'manual' | 'threshold'
}

export const createClaudeTranslation = (): ClaudeTranslation => ({ tools: new Map() })

const decodeBlocks = S.decodeUnknownOption(S.Array(S.Record(S.String, S.Unknown)))
const blocksOf = (content: unknown) => {
  const decoded = decodeBlocks(content)
  return decoded._tag === 'Some' ? decoded.value : []
}
const text = (value: unknown) => typeof value === 'string' ? value : ''

/** The transcript names file arguments `path`. */
function toolArgs(input: unknown): unknown {
  if (!isRecord(input)) return input
  const path = input.file_path ?? input.notebook_path
  return typeof path === 'string' && input.path === undefined ? { ...input, path } : input
}

function toolContent(content: unknown): Array<Record<string, unknown>> {
  if (typeof content === 'string') return [{ type: 'text', text: content }]
  return blocksOf(content).flatMap((block): Array<Record<string, unknown>> => {
    if (block.type === 'text') return [{ type: 'text', text: text(block.text) }]
    if (block.type === 'image' && isRecord(block.source) && block.source.type === 'base64') {
      return [{ type: 'image', data: block.source.data, mimeType: block.source.media_type }]
    }
    if (block.type === 'tool_reference') return [{ type: 'text', text: text(block.tool_name) }]
    return []
  })
}

const delta = (type: 'text_delta' | 'thinking_delta', value: string): ApexEvent => ({ type: 'message_update', assistantMessageEvent: { type, delta: value } })

function blockStart(type: string, state: ClaudeTranslation): ApexEvent[] {
  const repeated = state.lastBlock === type && (type === 'text' || type === 'thinking')
  state.lastBlock = type
  return repeated ? [delta(type === 'text' ? 'text_delta' : 'thinking_delta', '\n\n')] : []
}

/** Turn boundaries belong to the session; this covers everything inside one. */
export function translateClaudeMessage(message: SDKMessage, state: ClaudeTranslation): ApexEvent[] {
  if ('parent_tool_use_id' in message && message.parent_tool_use_id) return []
  switch (message.type) {
    case 'stream_event': {
      const { event } = message
      if (event.type === 'message_start') state.streamedMessage = event.message.id
      else if (event.type === 'content_block_start') return blockStart(event.content_block.type, state)
      else if (event.type === 'content_block_delta') {
        if (event.delta.type === 'text_delta' && event.delta.text) return [delta('text_delta', event.delta.text)]
        if (event.delta.type === 'thinking_delta' && event.delta.thinking) return [delta('thinking_delta', event.delta.thinking)]
      }
      return []
    }
    case 'assistant': {
      const streamed = state.streamedMessage === message.message.id
      return blocksOf(message.message.content).flatMap((block): ApexEvent[] => {
        if (block.type === 'tool_use') {
          const id = text(block.id)
          const tool = { name: text(block.name), args: toolArgs(block.input) }
          state.tools.set(id, tool)
          state.lastBlock = 'tool_use'
          return [{ type: 'tool_execution_start', toolCallId: id, toolName: tool.name, args: tool.args }]
        }
        // The turn's result reports API errors, so their placeholder text would only repeat them.
        if (streamed || message.error) return []
        if (block.type === 'text' && block.text) return [...blockStart('text', state), delta('text_delta', text(block.text))]
        if (block.type === 'thinking' && block.thinking) return [...blockStart('thinking', state), delta('thinking_delta', text(block.thinking))]
        return []
      })
    }
    case 'user':
      return blocksOf(message.message.content).flatMap((block): ApexEvent[] => {
        const id = text(block.tool_use_id)
        const tool = state.tools.get(id)
        if (block.type !== 'tool_result' || !tool) return []
        state.tools.delete(id)
        return [{ type: 'tool_execution_end', toolCallId: id, toolName: tool.name, result: { content: toolContent(block.content) }, isError: block.is_error === true }]
      })
    case 'system':
      if (message.subtype === 'local_command_output') return [...blockStart('text', state), delta('text_delta', message.content)]
      if (message.subtype === 'status') {
        if (message.status === 'compacting' && !state.compacting) {
          state.compacting = 'threshold'
          return [{ type: 'compaction_start', reason: 'threshold' }]
        }
        if (message.compact_result === 'failed' && state.compacting) {
          state.compacting = undefined
          return [{ type: 'compaction_end', reason: 'threshold', errorMessage: message.compact_error ?? 'Claude could not compact this conversation.' }]
        }
      }
      if (message.subtype === 'compact_boundary') {
        state.compacting = undefined
        const { trigger, pre_tokens: tokensBefore } = message.compact_metadata
        return [{ type: 'compaction_end', reason: trigger === 'manual' ? 'manual' : 'threshold', result: { tokensBefore } }]
      }
      return []
    default:
      return []
  }
}

/** Closes tools the turn left open, after an interrupt or a crash. */
export function finishClaudeTools(state: ClaudeTranslation): ApexEvent[] {
  const events = [...state.tools].map(([toolCallId, { name }]): ApexEvent => ({
    type: 'tool_execution_end', toolCallId, toolName: name, result: { content: [{ type: 'text', text: 'Interrupted' }] }, isError: true,
  }))
  state.tools.clear()
  if (state.compacting) events.push({ type: 'compaction_end', reason: state.compacting, aborted: true })
  state.compacting = undefined
  return events
}

/** Claude Code stores slash commands, reminders and interrupts as user text. */
const INTERNAL_TEXT = /^\s*(?:<(?:command-|local-command-|system-reminder|task-notification|bash-)|\[Request interrupted by user)/

export function claudeHistory(messages: readonly SessionMessage[]): TranscriptMessage[] {
  const names = new Map<string, string>()
  const history: TranscriptMessage[] = []
  for (const entry of messages) {
    if (entry.parent_tool_use_id || entry.type === 'system' || !isRecord(entry.message)) continue
    const { content } = entry.message
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : blocksOf(content)
    const parts: MessagePart[] = []
    const results: MessagePart[] = []
    for (const block of blocks) {
      if (block.type === 'text' && text(block.text).trim() && !(entry.type === 'user' && INTERNAL_TEXT.test(text(block.text)))) parts.push({ type: 'text', text: text(block.text) })
      else if (block.type === 'thinking' && text(block.thinking)) parts.push({ type: 'thinking', text: text(block.thinking) })
      else if (block.type === 'tool_use') {
        names.set(text(block.id), text(block.name))
        parts.push({ type: 'toolCall', id: text(block.id), name: text(block.name), args: toolArgs(block.input) })
      } else if (block.type === 'tool_result') {
        const toolCallId = text(block.tool_use_id)
        results.push({
          type: 'toolResult', toolCallId, name: names.get(toolCallId), isError: block.is_error === true,
          text: toolContent(block.content).map((part) => text(part.text)).filter(Boolean).join('\n'),
        })
      }
    }
    const previous = history.at(-1)
    const timestamp = 'timestamp' in entry ? entry.timestamp : entry.message.timestamp
    const time = typeof timestamp === 'string' || typeof timestamp === 'number' ? { timestamp } : {}
    if (results.length) {
      if (previous?.role === 'assistant') previous.parts.push(...results)
      else history.push({ id: `${entry.uuid}:result`, role: 'tool', parts: results, ...time })
    }
    if (!parts.length) continue
    if (entry.type === 'assistant' && previous?.role === 'assistant') previous.parts.push(...parts)
    else history.push({ id: entry.uuid, role: entry.type, parts, ...time })
  }
  return history
}

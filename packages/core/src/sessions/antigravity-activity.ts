import type { MessagePart } from '../types/api'

export const ANTIGRAVITY_TURN_TOOL = 'antigravity_acp_turn'

const MAX_ACTIVITY_RECORDS = 200
const MAX_NOTICE_CHARS = 128 * 1024

type ToolCall = Extract<MessagePart, { type: 'toolCall' }>
type ToolResult = Extract<MessagePart, { type: 'toolResult' }>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function antigravityNativeTools(toolCallId: unknown, details: unknown): Array<[ToolCall & { id: string }, ToolResult]> {
  if (typeof toolCallId !== 'string' || !toolCallId || toolCallId.length > 1_024) return []
  if (!isRecord(details) || !Array.isArray(details.acpActivity)) return []
  const tools = new Map<string, [ToolCall & { id: string }, ToolResult]>()
  for (const entry of details.acpActivity.slice(0, MAX_ACTIVITY_RECORDS)) {
    if (!isRecord(entry) || entry.source !== 'native') continue
    const { id, name, title, status } = entry
    if (typeof id !== 'string' || !id || id.length > 256 || typeof name !== 'string' || typeof title !== 'string') continue
    if (status !== 'running' && status !== 'completed' && status !== 'failed' && status !== 'interrupted') continue
    const toolName = name.slice(0, 512).trim()
    const toolTitle = title.slice(0, 512).trim()
    if (!toolName || !toolTitle) continue
    const key = `${toolCallId}:${id}`
    tools.set(key, [
      { type: 'toolCall', id: key, name: toolName, title: toolTitle },
      {
        type: 'toolResult', name: toolName, text: '', streaming: status === 'running', isError: status === 'failed',
        ...(status === 'interrupted' ? { interrupted: true } : {}),
      },
    ])
  }
  return [...tools.values()]
}

/** Transport text is bookkeeping except on errors and steering checkpoints. */
export function antigravityTurnNotice(result: unknown, isError: boolean): string | undefined {
  const details = isRecord(result) && isRecord(result.details) ? result.details : undefined
  if (!isError && details?.checkpoint !== true) return undefined
  const content = isRecord(result) ? result.content : result
  let text = ''
  if (typeof content === 'string') text = content.slice(0, MAX_NOTICE_CHARS)
  else if (Array.isArray(content)) {
    for (const block of content.slice(0, 200)) {
      if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string' || !block.text) continue
      if (text) text += '\n'
      text += block.text.slice(0, MAX_NOTICE_CHARS - text.length)
      if (text.length >= MAX_NOTICE_CHARS) break
    }
  }
  return text.trim() || (isError ? 'Antigravity turn failed.' : 'Antigravity saved a turn checkpoint.')
}

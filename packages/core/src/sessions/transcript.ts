import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { MessagePart, TranscriptMessage } from '../types/api'
import { parseApexAgentMessage } from '../collaboration/message-envelope'
import { strictJsonLines } from '../jsonl'
import { SESSION_FILE_RECORD_LIMIT_BYTES } from '../jsonl-limits'
import { isRecord } from '../validation'
import { ANTIGRAVITY_TURN_TOOL, antigravityNativeTools, antigravityTurnNotice } from './antigravity-activity'
import type { JsonRecord } from './metadata'

const MAX_TRANSCRIPT_GRAPH_BYTES = 16 * 1024 * 1024
const MAX_TRANSCRIPT_GRAPH_RECORDS = 10_000
const MAX_TRANSCRIPT_MESSAGES = 400
const MAX_TRANSCRIPT_PARTS = 2_000
const MAX_TRANSCRIPT_TEXT_CHARS = 1024 * 1024
const MAX_TRANSCRIPT_TOOL_CHARS = 512 * 1024
const MAX_TRANSCRIPT_ARGS_CHARS = 256 * 1024
const MAX_TRANSCRIPT_IMAGE_CHARS = 2 * 1024 * 1024
export const MAX_PART_TEXT_CHARS = 256 * 1024
const MAX_PART_TOOL_CHARS = 128 * 1024
const MAX_PART_ARGS_CHARS = 128 * 1024
const MAX_PART_IMAGE_CHARS = 2 * 1024 * 1024
const MAX_PARTS_PER_RECORD = 200
const TRUNCATION_MARKER = '\n… [truncated] …\n'

export function boundedString(value: string, max: number): string {
  if (max <= 0) return ''
  if (value.length <= max) return value
  if (max <= TRUNCATION_MARKER.length) return value.slice(-max)
  const available = max - TRUNCATION_MARKER.length
  const head = Math.floor(available / 3)
  return `${value.slice(0, head)}${TRUNCATION_MARKER}${value.slice(-(available - head))}`
}

export function textFromContent(content: unknown, max = MAX_PART_TEXT_CHARS): string {
  if (typeof content === 'string') return boundedString(content, max)
  if (!Array.isArray(content)) return ''
  let text = ''
  for (const part of content) {
    if (!isRecord(part)) continue
    const addition = part.type === 'text' && typeof part.text === 'string' ? part.text : part.type === 'thinking' && typeof part.thinking === 'string' ? part.thinking : ''
    if (!addition) continue
    text += `${text ? '\n' : ''}${addition}`
    if (text.length > max) return boundedString(text, max)
  }
  return text
}

export function compactText(value: string, max = 160): string {
  const oneLine = value.replace(/\s+/g, ' ').trim()
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine
}

// The VS Code extension appends captured editor context to the prompt text.
const EDITOR_CONTEXT_MARKER = '\n\nEditor context captured when this message was sent.'
const TITLE_LEAD_INS = [
  /^(?:(?:ok(?:ay)?|so|now|hey|hi|hello|alright|please|thanks|thank you)\b[,.!:]?\s+)+/i,
  /^(?:(?:can|could|would|will) you(?: please)?|i(?: would|'d)? (?:like|want|need)(?: you)? to|we(?: will|'ll)? (?:need|have|want) to|we should|let'?s|help me(?: to)?|you need to)\s+/i,
]

/** A session title from its first prompt: one line, without conversational lead-ins or appended editor context. */
export function promptTitle(prompt: string, max = 100): string {
  const marker = prompt.indexOf(EDITOR_CONTEXT_MARKER)
  const original = compactText(marker >= 0 ? prompt.slice(0, marker) : prompt, Number.MAX_SAFE_INTEGER)
  let title = original
  for (let pass = 0; pass < 3; pass += 1) {
    const stripped = TITLE_LEAD_INS.reduce((text, pattern) => text.replace(pattern, ''), title)
    if (stripped === title) break
    title = stripped
  }
  if (title.length < 3) title = original
  else if (title !== original) title = `${title.charAt(0).toUpperCase()}${title.slice(1)}`
  return compactText(title, max)
}

function customActivityName(value: string): string {
  return (
    value
      .split(/[_-]+/)
      .filter(Boolean)
      .map((word) => (word.toLowerCase() === 'ipython' ? 'IPython' : `${word.slice(0, 1).toUpperCase()}${word.slice(1)}`))
      .join(' ') || 'Activity'
  )
}

export function validTimestamp(value: unknown, fallback: string): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const timestamp = new Date(value)
    if (Number.isFinite(timestamp.getTime())) return timestamp.toISOString()
  }
  if (typeof value === 'string' && Number.isFinite(Date.parse(value))) return new Date(value).toISOString()
  return fallback
}

function roleOf(message: JsonRecord): TranscriptMessage['role'] {
  switch (message.role) {
    case 'user':
      return 'user'
    case 'assistant':
      return 'assistant'
    case 'system':
      return 'system'
    default:
      return 'tool'
  }
}

function compactWorker(value: unknown): unknown {
  if (!isRecord(value)) return undefined
  const { id, instanceId, agent, mission, lifecycle, generation, sessionFile, model, thinking, killReason, waiting_ui_requests } = value
  return {
    id,
    instanceId,
    ...(typeof agent === 'string' ? { agent } : {}),
    ...(typeof mission === 'string' && mission ? { mission: boundedString(mission, 160) } : {}),
    lifecycle,
    generation,
    sessionFile,
    model,
    thinking,
    killReason,
    ...(Array.isArray(waiting_ui_requests) ? { waiting_ui_requests: waiting_ui_requests.slice(0, 1) } : {}),
  }
}

function compactSettlementWorker(value: unknown): unknown {
  if (!isRecord(value)) return undefined
  const { id, instanceId, lifecycle, agent, generation, turns, killReason, error } = value
  return {
    ...(typeof id === 'string' ? { id } : {}),
    ...(typeof instanceId === 'string' ? { instanceId } : {}),
    ...(typeof lifecycle === 'string' ? { lifecycle } : {}),
    ...(typeof agent === 'string' ? { agent } : {}),
    ...(typeof generation === 'number' ? { generation } : {}),
    ...(typeof turns === 'number' ? { turns } : {}),
    ...(typeof killReason === 'string' && killReason ? { killReason: boundedString(killReason, 256) } : {}),
    ...(typeof error === 'string' && error ? { error: boundedString(error, 300) } : {}),
  }
}

function compactTaskData(name: unknown, value: unknown, result: boolean): unknown {
  if (typeof name !== 'string' || !isRecord(value)) return undefined
  if (result && (name === 'Async Task Settled' || name === 'async-task-settled') && Array.isArray(value.workers)) {
    return { workers: value.workers.map(compactSettlementWorker).filter((item) => item !== undefined) }
  }
  if (!name.startsWith('task_')) return undefined
  if (!result) return { ...value, ...(typeof value.prompt === 'string' ? { prompt: boundedString(value.prompt, 1024) } : {}) }
  if (isRecord(value.worker)) return { worker: compactWorker(value.worker) }
  if (name === 'task_list' && isRecord(value.list) && Array.isArray(value.list.workers)) {
    const { includeSettled, total, workers } = value.list
    return { list: { includeSettled, total, workers: workers.map(compactWorker) } }
  }
  return undefined
}

function boundedArgs(value: unknown, tool?: string, result = false): unknown {
  if (value === undefined) return undefined
  try {
    const serialized = typeof value === 'string' ? value : JSON.stringify(value)
    if (serialized.length <= MAX_PART_ARGS_CHARS) return value
    const compact = compactTaskData(tool, value, result)
    return compact !== undefined && JSON.stringify(compact).length <= MAX_PART_ARGS_CHARS ? compact : boundedString(serialized, MAX_PART_ARGS_CHARS)
  } catch {
    return '[unserializable arguments]'
  }
}

const MAX_NESTED_CALL_PARTS = 64

interface NestedCallReceipt {
  id: string | undefined
  name: string
  parts: [Extract<MessagePart, { type: 'toolCall' }>, Extract<MessagePart, { type: 'toolResult' }>]
}

function nestedCallReceipts(message: JsonRecord): NestedCallReceipt[] {
  const detailsNested = isRecord(message.details) && Array.isArray(message.details.nestedCalls)
    ? message.details.nestedCalls.filter(isRecord)
    : []
  const piNested = isRecord(message.nestedCalls) && Array.isArray(message.nestedCalls.calls)
    ? message.nestedCalls.calls.filter(isRecord)
    : []
  if (detailsNested.length === 0 && piNested.length === 0) return []

  const detailsById = new Map<string, JsonRecord>()
  for (const item of detailsNested) {
    if (typeof item.id === 'string' && item.id) detailsById.set(item.id, item)
  }
  const source = piNested.length > 0 ? piNested : detailsNested
  const usedDetails = new Set<JsonRecord>()
  const usedIds = new Set<string>()
  const out: NestedCallReceipt[] = []
  const emit = (call: JsonRecord, rich?: JsonRecord) => {
    const rawName = typeof call.name === 'string' ? call.name : typeof rich?.name === 'string' ? rich.name : undefined
    if (!rawName) return
    const name = boundedString(rawName, 512)
    const rawId = typeof call.id === 'string' ? call.id : typeof rich?.id === 'string' ? rich.id : undefined
    if (rawId && usedIds.has(rawId)) return
    if (rawId) usedIds.add(rawId)
    const id = rawId ? boundedString(rawId, 1_024) : undefined
    const rawArgs = rich?.args !== undefined ? rich.args : call.arguments !== undefined ? call.arguments : call.args
    const args = boundedArgs(rawArgs, name)
    const interrupted = call.status === 'unfinished'
    const isError = interrupted || (rich ? rich.isError === true : call.status === 'error' || call.isError === true)
    const rawText = typeof rich?.text === 'string'
      ? rich.text
      : typeof call.text === 'string'
        ? call.text
        : typeof call.error === 'string'
          ? call.error
          : call.status === 'unfinished'
            ? 'unfinished'
            : ''
    const rawDetails = isRecord(rich?.details) ? rich.details : isRecord(call.details) ? call.details : undefined
    const details = rawDetails ? boundedArgs(rawDetails, name, true) : undefined
    out.push({
      id: rawId,
      name: rawName,
      parts: [
        { type: 'toolCall', ...(id ? { id } : {}), name, ...(args !== undefined ? { args } : {}) },
        {
          type: 'toolResult', name, text: boundedString(rawText, MAX_PART_TOOL_CHARS), isError,
          ...(interrupted ? { interrupted: true } : {}),
          ...(details !== undefined ? { details } : {}),
        },
      ],
    })
  }

  let count = 0
  let extraTaskCount = 0
  const isTaskCallName = (name: unknown): boolean => typeof name === 'string' && (name === 'task' || name.startsWith('task_'))
  for (let i = 0; i < source.length; i += 1) {
    const call = source[i]!
    const withinGeneral = count < MAX_NESTED_CALL_PARTS
    if (!withinGeneral && (!isTaskCallName(call.name) || extraTaskCount >= MAX_NESTED_CALL_PARTS)) continue
    const id = typeof call.id === 'string' ? call.id : undefined
    const byId = id ? detailsById.get(id) : undefined
    const byPosition = detailsNested[i]
    const rich = piNested.length === 0 ? call
      : byId && byId.name === call.name ? byId
      : byPosition && byPosition.name === call.name && (!id || typeof byPosition.id !== 'string') ? byPosition
      : undefined
    if (rich) usedDetails.add(rich)
    emit(call, rich)
    if (withinGeneral) count += 1
    else extraTaskCount += 1
  }
  if (piNested.length > 0 && detailsNested.length > 0) {
    for (const rich of detailsNested) {
      const withinGeneral = count < MAX_NESTED_CALL_PARTS
      if (!withinGeneral && (!isTaskCallName(rich.name) || extraTaskCount >= MAX_NESTED_CALL_PARTS)) continue
      if (usedDetails.has(rich) || (typeof rich.id === 'string' && usedIds.has(rich.id))) continue
      emit(rich, rich)
      if (withinGeneral) count += 1
      else extraTaskCount += 1
    }
  }
  return out
}

function antigravityActivityParts(message: JsonRecord): MessagePart[] {
  const { toolCallId, details } = message
  const receipts = nestedCallReceipts(message)
  if (typeof toolCallId !== 'string' || !toolCallId || toolCallId.length > 1_024 || !isRecord(details) || !Array.isArray(details.acpActivity)) {
    return receipts.flatMap((receipt) => receipt.parts)
  }
  const native = new Map(antigravityNativeTools(toolCallId, details).map((parts) => [parts[0].id, parts]))
  const pi = new Map(receipts.map((receipt) => [receipt.id, receipt]))
  const emitted = new Set<NestedCallReceipt>()
  const out: MessagePart[] = []
  const appendReceipt = (receipt: NestedCallReceipt) => {
    if (emitted.has(receipt)) return
    out.push(...receipt.parts)
    emitted.add(receipt)
    if (!receipt.id) return
    const prefix = `${receipt.id}/`
    // The snapshot only names direct children. Keep deeper recorded calls beside their origin.
    for (const child of receipts) {
      if (!emitted.has(child) && child.id?.startsWith(prefix)) {
        out.push(...child.parts)
        emitted.add(child)
      }
    }
  }
  // Use only the bounded snapshot prefix consumed by antigravityNativeTools.
  for (const entry of details.acpActivity.slice(0, MAX_PARTS_PER_RECORD)) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || entry.id.length > 256) continue
    if (entry.source === 'native') {
      const key = `${toolCallId}:${entry.id}`
      const parts = native.get(key)
      if (parts) {
        out.push(...parts)
        native.delete(key)
      }
    } else if (entry.source === 'pi' && /^pi-\d+$/.test(entry.id)) {
      const receipt = pi.get(`${toolCallId}/${entry.id.slice(3)}`)
      if (receipt && receipt.name === entry.name) appendReceipt(receipt)
    }
  }
  for (const receipt of receipts) appendReceipt(receipt)
  return out
}

function partsFromMessage(message: JsonRecord): MessagePart[] {
  if ((message.role === 'toolResult' || message.role === 'tool') && message.toolName === ANTIGRAVITY_TURN_TOOL) {
    const notice = antigravityTurnNotice(message, message.isError === true)
    const parts = antigravityActivityParts(message)
    if (notice) parts.push({ type: 'text', text: notice })
    return parts
  }
  const content = message.content
  const parts: MessagePart[] = []
  if (typeof content === 'string') parts.push({ type: 'text', text: boundedString(content, MAX_PART_TEXT_CHARS) })
  else if (Array.isArray(content)) {
    const selected = content.length <= MAX_PARTS_PER_RECORD ? content : [...content.slice(0, 20), ...content.slice(-(MAX_PARTS_PER_RECORD - 20))]
    for (const raw of selected) {
      if (!isRecord(raw) || typeof raw.type !== 'string') continue
      if (raw.type === 'text' && typeof raw.text === 'string') parts.push({ type: 'text', text: boundedString(raw.text, MAX_PART_TEXT_CHARS) })
      else if (raw.type === 'thinking' && typeof raw.thinking === 'string') parts.push({ type: 'thinking', text: boundedString(raw.thinking, MAX_PART_TEXT_CHARS) })
      else if ((raw.type === 'toolCall' || raw.type === 'tool_call') && typeof raw.name === 'string') {
        parts.push({
          type: 'toolCall',
          id: typeof raw.id === 'string' ? boundedString(raw.id, 1_024) : undefined,
          name: boundedString(raw.name, 512),
          args: raw.name === ANTIGRAVITY_TURN_TOOL ? undefined : boundedArgs(raw.arguments ?? raw.args, raw.name),
        })
      } else if (raw.type === 'image') {
        parts.push({
          type: 'image',
          mimeType: typeof raw.mimeType === 'string' ? boundedString(raw.mimeType, 128) : undefined,
          data: typeof raw.data === 'string' ? boundedString(raw.data, MAX_PART_IMAGE_CHARS) : undefined,
          dataTruncated: (typeof raw.data === 'string' && raw.data.length > MAX_PART_IMAGE_CHARS) || undefined,
        })
      }
    }
  }
  if (message.role === 'toolResult' || message.role === 'tool') {
    const text = parts
      .filter((part): part is Extract<MessagePart, { type: 'text' }> => part.type === 'text')
      .map((part) => part.text)
      .join('\n')
    const images = parts.filter((part): part is Extract<MessagePart, { type: 'image' }> => part.type === 'image')
    const rawDetails = isRecord(message.details)
      ? (Array.isArray(message.details.nestedCalls) ? (({ nestedCalls: _nested, ...rest }) => rest)(message.details) : message.details)
      : undefined
    const details = rawDetails ? boundedArgs(rawDetails, typeof message.toolName === 'string' ? message.toolName : undefined, true) : undefined
    const toolCallId = typeof message.toolCallId === 'string' && message.toolCallId ? boundedString(message.toolCallId, 1_024) : undefined
    return [
      {
        type: 'toolResult',
        ...(toolCallId ? { toolCallId } : {}),
        name: typeof message.toolName === 'string' ? boundedString(message.toolName, 512) : undefined,
        text: boundedString(text, MAX_PART_TOOL_CHARS),
        ...(images.length ? { images } : {}),
        isError: message.isError === true,
        ...(details !== undefined ? { details } : {}),
      },
      ...nestedCallReceipts(message).flatMap((receipt) => receipt.parts),
    ]
  }
  if (message.role === 'bashExecution') {
    const command = typeof message.command === 'string' ? boundedString(message.command, MAX_PART_TOOL_CHARS) : undefined
    return [
      ...(command === undefined ? [] : [{ type: 'toolCall' as const, name: 'bash', args: { command } }]),
      {
        type: 'toolResult',
        name: 'bash',
        text: typeof message.output === 'string' ? boundedString(message.output, MAX_PART_TOOL_CHARS) : '',
        isError: typeof message.exitCode === 'number' && message.exitCode !== 0,
      },
    ]
  }
  return parts.length ? parts : [{ type: 'text', text: '' }]
}

// Protect task handles and lifecycle receipts from unrelated command output. Charge the
// reservation to the existing budgets, and give unused space back to the full receipt.
function reserveTaskReceipts(messages: TranscriptMessage[]) {
  const receipts = new Map<MessagePart, { args: number; text: number; compact: unknown; notice?: string }>()
  let args = 0
  let text = 0
  let remainingParts = MAX_TRANSCRIPT_PARTS
  for (let i = messages.length - 1; i >= 0 && remainingParts > 0; i--) {
    const parts = messages[i]!.parts
    for (let j = parts.length - 1; j >= 0 && remainingParts-- > 0; j--) {
      const part = parts[j]!
      if (part.type !== 'toolCall' && part.type !== 'toolResult') continue
      const settlement = part.type === 'toolResult' && (part.name === 'Async Task Settled' || part.name === 'async-task-settled')
      if (!settlement && !part.name?.startsWith('task_')) continue
      const notice = settlement ? part.text.match(/^task_\d+:\s*(?:settled|failed|aborted)\b[^\n]*?(?=\s+result=|$)/gm)?.join('\n') : undefined
      const compact = part.type === 'toolCall' ? compactTaskData(part.name, part.args, false) : compactTaskData(part.name, part.details, true)
      const size = compact === undefined ? 0 : JSON.stringify(compact).length
      const argSize = size <= MAX_TRANSCRIPT_ARGS_CHARS / 4 - args ? size : 0
      const textSize = part.type === 'toolResult' ? Math.min(notice?.length ?? part.text.length, 2048, MAX_TRANSCRIPT_TOOL_CHARS / 4 - text) : 0
      receipts.set(part, { args: argSize, text: textSize, compact: argSize ? compact : undefined, notice })
      args += argSize
      text += textSize
    }
  }
  return { receipts, args, text }
}

function boundedTranscript(transcript: TranscriptMessage[]): TranscriptMessage[] {
  let textBudget = MAX_TRANSCRIPT_TEXT_CHARS
  const messages = transcript.slice(-MAX_TRANSCRIPT_MESSAGES)
  const reserved = reserveTaskReceipts(messages)
  let toolBudget = MAX_TRANSCRIPT_TOOL_CHARS - reserved.text
  let argsBudget = MAX_TRANSCRIPT_ARGS_CHARS - reserved.args
  let imageBudget = MAX_TRANSCRIPT_IMAGE_CHARS
  let partBudget = MAX_TRANSCRIPT_PARTS
  const bounded: TranscriptMessage[] = []
  const boundImagePart = (part: Extract<MessagePart, { type: 'image' }>): Extract<MessagePart, { type: 'image' }> => {
    let data: string | undefined
    if (part.data && imageBudget > 0) {
      data = boundedString(part.data, imageBudget)
      imageBudget -= Math.min(part.data.length, imageBudget)
    }
    return { ...part, data, dataTruncated: part.dataTruncated || Boolean(part.data && data !== part.data) || undefined }
  }

  for (const message of messages.reverse()) {
    const errorMessage = message.errorMessage === undefined ? undefined : boundedString(message.errorMessage, Math.min(MAX_PART_TEXT_CHARS, textBudget))
    textBudget -= errorMessage?.length ?? 0
    const parts: MessagePart[] = []
    for (let index = message.parts.length - 1; index >= 0 && partBudget > 0; index -= 1) {
      const part = message.parts[index]!
      const receipt = reserved.receipts.get(part)
      toolBudget += receipt?.text ?? 0
      argsBudget += receipt?.args ?? 0
      let next: MessagePart | undefined
      if (part.type === 'text' || part.type === 'thinking' || part.type === 'agentMessage') {
        if (textBudget > 0) {
          const text = boundedString(part.text, textBudget)
          textBudget -= text.length
          next = part.type === 'agentMessage' ? { ...part, text, agentName: part.agentName ? boundedString(part.agentName, 200) : undefined } : { ...part, text }
        }
      } else if (part.type === 'toolResult') {
        const images = part.images?.length
          ? [...part.images].reverse().map(boundImagePart).reverse()
          : undefined
        const call = message.parts[index - 1]
        // Native rows have no tool output; keep their status even with no text budget left.
        if (toolBudget > 0 || images?.length || receipt?.compact !== undefined || part.interrupted || (call?.type === 'toolCall' && call.title)) {
          const text = boundedString(part.text.length <= toolBudget ? part.text : receipt?.notice ?? part.text, toolBudget)
          toolBudget -= text.length
          let details: unknown
          if (part.details !== undefined && argsBudget > 0) {
            const serialized = typeof part.details === 'string' ? part.details : JSON.stringify(part.details)
            details = serialized.length <= argsBudget ? part.details : receipt?.compact ?? boundedString(serialized, argsBudget)
            argsBudget -= details === receipt?.compact ? receipt!.args : Math.min(serialized.length, argsBudget)
          }
          next = {
            ...part,
            text,
            ...(images ? { images } : part.images !== undefined ? { images: undefined } : {}),
            ...(details !== undefined ? { details } : { details: undefined }),
          }
        }
      } else if (part.type === 'toolCall') {
        // A transport whose result is not in the retained graph is still not a visible tool.
        if (part.name === ANTIGRAVITY_TURN_TOOL && !part.title) continue
        let args: unknown
        if (part.args !== undefined && argsBudget > 0) {
          const serialized = typeof part.args === 'string' ? part.args : JSON.stringify(part.args)
          args = serialized.length <= argsBudget ? part.args : receipt?.compact ?? boundedString(serialized, argsBudget)
          argsBudget -= args === receipt?.compact ? receipt!.args : Math.min(serialized.length, argsBudget)
        }
        next = { ...part, args }
      } else if (part.type === 'compaction') {
        const boundedText = (value: string | undefined): string | undefined => {
          if (!value || textBudget <= 0) return undefined
          const text = boundedString(value, textBudget)
          textBudget -= text.length
          return text
        }
        next = {
          ...part,
          summary: boundedText(part.summary),
          error: boundedText(part.error),
          customInstructions: boundedText(part.customInstructions),
        }
      } else if (part.type === 'image') {
        next = boundImagePart(part)
      }
      if (next) {
        parts.push(next)
        partBudget -= 1
      }
    }
    if (parts.length || errorMessage) bounded.push({ ...message, errorMessage, parts: parts.reverse() })
  }
  return bounded.reverse()
}

/**
 * Harness-specific transcript rendering over the shared branch machinery.
 * `isRenderable` selects which records enter the retained graph (and can be
 * selected as the active leaf); `renderEntry` renders retained record types the
 * shared walk does not handle itself (anything other than `message`,
 * `compaction`, and `custom_message`).
 */
export interface TranscriptDialect {
  isRenderable(entry: JsonRecord): boolean
  renderEntry?(entry: JsonRecord, safeId: string): TranscriptMessage | undefined
}

const apexTranscriptDialect: TranscriptDialect = {
  isRenderable: (entry) => entry.type === 'message' || entry.type === 'compaction' || (entry.type === 'custom_message' && entry.display === true),
}

export type TranscriptFileReader = (filePath: string, isStreaming: boolean) => Promise<TranscriptMessage[]>

export function createTranscriptReader(dialect: TranscriptDialect = apexTranscriptDialect): TranscriptFileReader {
  return (filePath, isStreaming) => readTranscriptWithDialect(dialect, filePath, isStreaming)
}

async function readTranscriptWithDialect(dialect: TranscriptDialect, filePath: string, isStreaming: boolean): Promise<TranscriptMessage[]> {
  if ((await stat(filePath)).size > 256 * 1024 * 1024) throw new Error('Session transcript is too large to display')
  const entries = new Map<string, { id: string; parentId: string | null; entry: JsonRecord; bytes: number }>()
  // A light id→parentId edge map covers every record, so the parent-chain walk
  // still traverses nodes that never render (and never charge the budgets).
  const parentEdges = new Map<string, string | null>()
  let graphBytes = 0
  let leafId: string | null = null
  let recordCount = 0
  // The metadata reader of the same file MUST share this per-record tolerance:
  // a record the catalog accepts must never make the transcript unopenable.
  for await (const line of strictJsonLines(createReadStream(filePath), SESSION_FILE_RECORD_LIMIT_BYTES)) {
    if (!line) continue
    if (++recordCount > 200_000) throw new Error('Session transcript has too many records')
    let entry: unknown
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    if (!isRecord(entry) || entry.type === 'session' || typeof entry.id !== 'string' || entry.id.length > 1_024) continue
    const parentId = typeof entry.parentId === 'string' && entry.parentId.length <= 1_024 ? entry.parentId : null
    parentEdges.delete(entry.id)
    parentEdges.set(entry.id, parentId)
    while (parentEdges.size > MAX_TRANSCRIPT_GRAPH_RECORDS * 4) {
      const oldestEdge = parentEdges.keys().next().value as string | undefined
      if (oldestEdge === undefined) break
      parentEdges.delete(oldestEdge)
    }
    if (!dialect.isRenderable(entry)) continue
    const existing = entries.get(entry.id)
    if (existing) {
      graphBytes -= existing.bytes
      entries.delete(entry.id)
    }
    const bytes = Buffer.byteLength(line, 'utf8')
    entries.set(entry.id, { id: entry.id, parentId, entry, bytes })
    graphBytes += bytes
    // The leaf is the last *renderable* record: a trailing non-renderable
    // record (for example one with parentId: null) must not select the branch.
    leafId = entry.id
    while (entries.size > MAX_TRANSCRIPT_GRAPH_RECORDS || graphBytes > MAX_TRANSCRIPT_GRAPH_BYTES) {
      const oldestId = entries.keys().next().value as string | undefined
      if (oldestId === undefined) break
      graphBytes -= entries.get(oldestId)?.bytes ?? 0
      entries.delete(oldestId)
    }
  }
  const walkBranch = (startId: string | null): Array<{ id: string; entry: JsonRecord }> => {
    const collected: Array<{ id: string; entry: JsonRecord }> = []
    const visited = new Set<string>()
    let currentId = startId
    while (currentId && !visited.has(currentId)) {
      visited.add(currentId)
      const node = entries.get(currentId)
      if (node) collected.push(node)
      currentId = parentEdges.get(currentId) ?? null
    }
    return collected
  }
  let branch = walkBranch(leafId)
  if (!branch.length && entries.size) {
    // The active branch dead-ended before reaching any retained record; fall
    // back to the most recently retained renderable record instead of
    // rendering an empty transcript.
    let fallbackId: string | null = null
    for (const id of entries.keys()) fallbackId = id
    branch = walkBranch(fallbackId)
  }
  branch.reverse()
  const transcript: TranscriptMessage[] = []
  let activeAssistant: TranscriptMessage | undefined
  // First toolCall part index per id for the active turn: tool results resolve
  // their call in O(1) instead of scanning the accumulated parts.
  let toolCallIndexById = new Map<string, number>()
  const beginAssistantTurn = (): void => {
    toolCallIndexById = new Map()
  }
  const registerToolCalls = (startIndex: number, added: MessagePart[]): void => {
    for (let offset = 0; offset < added.length; offset += 1) {
      const part = added[offset]
      if (part.type === 'toolCall' && part.id !== undefined && !toolCallIndexById.has(part.id)) {
        toolCallIndexById.set(part.id, startIndex + offset)
      }
    }
  }
  const appendAssistantParts = (added: MessagePart[]): void => {
    if (!activeAssistant) return
    registerToolCalls(activeAssistant.parts.length, added)
    activeAssistant.parts.push(...added)
  }
  for (const { id, entry } of branch) {
    const safeId = boundedString(id, 1_024)
    if (entry.type === 'compaction') {
      const timestamp = typeof entry.timestamp === 'string' ? boundedString(entry.timestamp, 128) : undefined
      const tokensBefore = typeof entry.tokensBefore === 'number' && Number.isFinite(entry.tokensBefore) && entry.tokensBefore >= 0 ? entry.tokensBefore : undefined
      const summary = typeof entry.summary === 'string' ? boundedString(entry.summary, MAX_PART_TEXT_CHARS) : undefined
      const firstKeptEntryId = typeof entry.firstKeptEntryId === 'string' ? boundedString(entry.firstKeptEntryId, 1_024) : undefined
      const customInstructions = typeof entry.customInstructions === 'string' ? boundedString(entry.customInstructions, MAX_PART_TEXT_CHARS) : undefined
      transcript.push({
        id: safeId,
        role: 'system',
        timestamp,
        startedAt: timestamp,
        completedAt: timestamp,
        parts: [{ type: 'compaction', status: 'done', tokensBefore, summary, firstKeptEntryId, customInstructions }],
      })
      activeAssistant = undefined
      continue
    }
    if (entry.type === 'custom_message') {
      const details = isRecord(entry.details) ? entry.details : undefined
      const from = isRecord(details?.from) ? details.from : undefined
      const customType = typeof entry.customType === 'string' ? boundedString(entry.customType, 200) : 'activity'
      if (customType === 'compaction_outcome') {
        const outcome = details?.outcome === 'cancelled' ? 'cancelled' : details?.outcome === 'skipped' ? 'skipped' : 'failed'
        const reason = details?.reason === 'manual' || details?.reason === 'threshold' || details?.reason === 'overflow' || details?.reason === 'requested' ? details.reason : undefined
        const timestamp = typeof entry.timestamp === 'string' ? boundedString(entry.timestamp, 128) : undefined
        const text = boundedString(textFromContent(entry.content), MAX_PART_TEXT_CHARS)
        transcript.push({
          id: safeId,
          role: 'system',
          timestamp,
          startedAt: timestamp,
          completedAt: timestamp,
          parts: [{ type: 'compaction', status: outcome === 'cancelled' ? 'cancelled' : 'failed', outcome, reason, error: text }],
        })
        activeAssistant = undefined
        continue
      }
      const isAgentMessage = customType === 'agent_message' || customType === 'intercom_message'
      const isGoalSummary = customType === 'goal_context'
      const detailMessage = typeof details?.message === 'string'
        ? details.message
        : customType === 'intercom_message' && typeof details?.bodyText === 'string'
          ? details.bodyText
          : undefined
      const goalObjective = typeof details?.objective === 'string' ? details.objective : undefined
      const rawAgentName = typeof from?.sessionName === 'string'
        ? from.sessionName
        : customType === 'intercom_message'
          ? (typeof from?.name === 'string' && from.name.trim() ? from.name : typeof from?.id === 'string' ? from.id.slice(0, 8) : undefined)
          : undefined
      const agentName = rawAgentName ? boundedString(rawAgentName, 200) : undefined
      const readableText = isGoalSummary ? (goalObjective ?? detailMessage) : detailMessage
      const text = boundedString(readableText ?? textFromContent(entry.content), MAX_PART_TEXT_CHARS)
      const timestamp = typeof entry.timestamp === 'string' ? boundedString(entry.timestamp, 128) : undefined
      const isSettlementNotice = customType === 'async-task-settled'
      const settlementDetails = isSettlementNotice && details ? compactTaskData(customType, details, true) : undefined
      if (isAgentMessage && activeAssistant) {
        appendAssistantParts([{ type: 'agentMessage', text, agentName }])
        activeAssistant.completedAt = timestamp ?? activeAssistant.completedAt
      } else if (!isAgentMessage && !isGoalSummary && activeAssistant) {
        const name = customActivityName(customType)
        appendAssistantParts([
          { type: 'toolCall', id: safeId, name },
          { type: 'toolResult', name, text, ...(settlementDetails !== undefined ? { details: settlementDetails } : {}) },
        ])
        activeAssistant.completedAt = timestamp ?? activeAssistant.completedAt
      } else {
        const name = customActivityName(customType)
        transcript.push({
          id: safeId,
          role: isAgentMessage ? 'agent' : isGoalSummary ? 'goal' : 'tool',
          timestamp,
          agentName: isAgentMessage ? agentName : undefined,
          parts:
            isAgentMessage || isGoalSummary
              ? [{ type: 'text', text }]
              : [
                  { type: 'toolCall', id: safeId, name },
                  { type: 'toolResult', name, text, ...(settlementDetails !== undefined ? { details: settlementDetails } : {}) },
                ],
        })
        activeAssistant = undefined
      }
      continue
    }
    if (entry.type !== 'message') {
      // A dialect-specific record type reached the walk; render it standalone.
      const rendered = dialect.renderEntry?.(entry, safeId)
      if (rendered) transcript.push(rendered)
      activeAssistant = undefined
      continue
    }
    const message = isRecord(entry.message) ? entry.message : {}
    // Pi persists the model's system-prompt snapshot as a message; it is context, not conversation.
    if (message.role === 'system') continue
    const collaborationMessage = message.role === 'user' ? parseApexAgentMessage(textFromContent(message.content)) : undefined
    if (collaborationMessage) {
      const rawTimestamp = typeof message.timestamp === 'string' || typeof message.timestamp === 'number' ? message.timestamp : typeof entry.timestamp === 'string' ? entry.timestamp : undefined
      transcript.push({
        id: safeId,
        role: 'agent',
        timestamp: typeof rawTimestamp === 'string' ? boundedString(rawTimestamp, 128) : rawTimestamp,
        agentName: collaborationMessage.fromTitle ? boundedString(collaborationMessage.fromTitle, 200) : undefined,
        fromSessionId: boundedString(collaborationMessage.fromSessionId, 256),
        ...(collaborationMessage.handoffId ? { handoffId: boundedString(collaborationMessage.handoffId, 128) } : {}),
        ...(collaborationMessage.isHandoffReply !== undefined ? { isHandoffReply: collaborationMessage.isHandoffReply } : {}),
        parts: [{ type: 'text', text: boundedString(collaborationMessage.text, MAX_PART_TEXT_CHARS) }],
      })
      activeAssistant = undefined
      continue
    }
    const role = roleOf(message)
    // Messages start at their own timestamp; the enclosing entry is persisted at completion.
    const entryTimestamp = typeof entry.timestamp === 'string' ? boundedString(entry.timestamp, 128) : undefined
    const rawTimestamp = typeof message.timestamp === 'string' || typeof message.timestamp === 'number' ? message.timestamp : entryTimestamp
    const timestamp = typeof rawTimestamp === 'string' ? boundedString(rawTimestamp, 128) : rawTimestamp
    const completedAt = entryTimestamp ?? timestamp
    const parts = partsFromMessage(message)
    if (role === 'tool' && activeAssistant) {
      const toolCallId = typeof message.toolCallId === 'string' ? boundedString(message.toolCallId, 1_024) : undefined
      const callIndex = toolCallId !== undefined ? (toolCallIndexById.get(toolCallId) ?? -1) : -1
      if (callIndex >= 0) {
        // Keep projected activity at the hidden transport's position, just as an ordinary result pairs with its call.
        const call = activeAssistant.parts[callIndex]
        const replaceCall = message.toolName === ANTIGRAVITY_TURN_TOOL && call?.type === 'toolCall' && call.name === ANTIGRAVITY_TURN_TOOL && !call.title
        const removed = replaceCall ? 1 : 0
        const start = callIndex + 1 - removed
        activeAssistant.parts.splice(start, removed, ...parts)
        if (replaceCall && toolCallId !== undefined) toolCallIndexById.delete(toolCallId)
        for (const [callId, index] of toolCallIndexById) {
          if (index > callIndex) toolCallIndexById.set(callId, index + parts.length - removed)
        }
        registerToolCalls(start, parts)
      } else appendAssistantParts(parts)
      activeAssistant.completedAt = completedAt ?? activeAssistant.completedAt
      continue
    }
    if (role === 'assistant') {
      const errorMessage = message.stopReason === 'error' && typeof message.errorMessage === 'string' ? boundedString(message.errorMessage, MAX_PART_TEXT_CHARS) : undefined
      if (activeAssistant) {
        appendAssistantParts(parts)
        activeAssistant.errorMessage = errorMessage
        activeAssistant.completedAt = completedAt ?? activeAssistant.completedAt
      } else {
        beginAssistantTurn()
        registerToolCalls(0, parts)
        activeAssistant = { id: safeId, role, timestamp, startedAt: timestamp, completedAt, errorMessage, parts }
        transcript.push(activeAssistant)
      }
      continue
    }
    const item: TranscriptMessage = { id: safeId, role, timestamp, parts }
    transcript.push(item)
    activeAssistant = undefined
  }
  if (isStreaming && activeAssistant) {
    activeAssistant.streaming = true
    activeAssistant.completedAt = undefined
  }
  return boundedTranscript(transcript)
}

export const readTranscript: TranscriptFileReader = createTranscriptReader()

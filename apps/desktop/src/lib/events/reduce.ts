import { ANTIGRAVITY_TURN_TOOL, antigravityNativeTools, antigravityTurnNotice } from 'apex-core/sessions/antigravity-activity'
import type { MessagePart, QueuedPrompt, TranscriptMessage } from 'apex-core/types/api'
import { applyCompactionEvent, isCompactionEvent } from './compaction'
import { createTranscriptIds } from './ids'
import { fallbackModelFromRecord, fallbackNoticeText } from './model-fallback'
import { agentMessagePart, asyncTaskSettledParts, record, resultDetails, resultImages, resultText, string } from './parse'

export interface ApexEventReplayStats {
  messageScans: number
  eventScans: number
  partScans: number
  transcriptCopies: number
}

interface PartNode {
  part: MessagePart
  previous?: PartNode
  next?: PartNode
}

interface PartDraft {
  ids: ReturnType<typeof createTranscriptIds>
  head?: PartNode
  tail?: PartNode
  length: number
  firstToolById: Map<string | undefined, PartNode>
  replyPreview?: PartNode
}

/** Applies a frame batch with one transcript scan and one scan of each drafted part list. */
/**
 * Tool events without a toolCallId must still pair their start/update/end
 * events onto one tool row instead of appending a phantom second row, so
 * they share a stable name-derived fallback id.
 */
function effectiveToolId(id: string | undefined, name: string): string {
  return id ?? `tool-fallback:${name}`
}

const MAX_ERROR_CHARS = 256 * 1024
const EMPTY_TURN_FALLBACK = 'Completed without a text response.'
const ACP_NOTICE_PREFIX = 'acp-notice:'
const ACP_REPLY_PREFIX = 'acp-reply:'
const LOCAL_STEER_PICKUP = Symbol('gooeypi-steer-pickup')
const LOCAL_STEER_ACCEPTED = Symbol('gooeypi-steer-accepted')

/** Renderer-only event: fixes an admitted steer in history at response time. */
export function createSteerAcceptedEvent(prompt: QueuedPrompt): Record<string, unknown> {
  return { type: 'gooeypi_steer_accepted', prompt, [LOCAL_STEER_ACCEPTED]: true }
}

/** Renderer-only event: the symbol prevents an agent frame from spoofing a local pickup. */
export function createSteerPickupEvent(prompts: QueuedPrompt[]): Record<string, unknown> {
  return { type: 'gooeypi_steer_pickup', prompts, [LOCAL_STEER_PICKUP]: true }
}

function userContent(parts: unknown[]) {
  const text: string[] = []
  const images: Array<{ mimeType: string; data: string }> = []
  for (const value of parts) {
    const part = record(value)
    if (part?.type === 'text' && typeof part.text === 'string') text.push(part.text)
    else if (part?.type === 'image' && typeof part.mimeType === 'string' && typeof part.data === 'string') images.push({ mimeType: part.mimeType, data: part.data })
    else return undefined
  }
  return { text: text.join(''), images }
}

export function replayApexEvents(
  messages: TranscriptMessage[],
  events: Record<string, unknown>[],
  stats?: ApexEventReplayStats,
  receivedAt = 0,
): TranscriptMessage[] {
  if (!events.length) return messages
  let now = receivedAt
  let messageIds = createTranscriptIds()
  let base = messages
  let next = base
  let copiedMessages = false
  let lastStreamingAssistant = -1
  const streaming = new Set<number>()
  const draftedMessages = new Set<number>()
  const partDrafts = new Map<number, PartDraft>()

  const scanStreaming = () => {
    for (let index = 0; index < base.length; index += 1) {
      if (stats) stats.messageScans += 1
      const message = base[index]
      messageIds.reserve(message.id)
      if (!message.streaming) continue
      streaming.add(index)
      if (message.role === 'assistant') lastStreamingAssistant = index
    }
  }
  scanStreaming()

  const copyTranscript = () => {
    if (copiedMessages) return
    next = base.slice()
    copiedMessages = true
    if (stats) stats.transcriptCopies += 1
  }
  const draftMessage = (index: number): TranscriptMessage => {
    copyTranscript()
    if (!draftedMessages.has(index)) {
      next[index] = { ...next[index] }
      draftedMessages.add(index)
    }
    return next[index]
  }
  const appendNode = (draft: PartDraft, part: MessagePart): PartNode => {
    const node: PartNode = { part, previous: draft.tail }
    if (draft.tail) draft.tail.next = node
    else draft.head = node
    draft.tail = node
    draft.length += 1
    if (part.type === 'toolCall' && !draft.firstToolById.has(part.id)) draft.firstToolById.set(part.id, node)
    if (part.type === 'text' && part.partId?.startsWith(ACP_REPLY_PREFIX)) draft.replyPreview = node
    return node
  }
  const draftParts = (index: number): PartDraft => {
    const existing = partDrafts.get(index)
    if (existing) return existing
    const message = draftMessage(index)
    const draft: PartDraft = { ids: createTranscriptIds(message.id), length: 0, firstToolById: new Map() }
    for (const part of message.parts) {
      if (stats) stats.partScans += 1
      if (part.partId) draft.ids.reserve(part.partId)
      appendNode(draft, part)
    }
    partDrafts.set(index, draft)
    return draft
  }
  const insertAfter = (draft: PartDraft, node: PartNode, part: MessagePart): PartNode => {
    const inserted: PartNode = { part, previous: node, next: node.next }
    if (node.next) node.next.previous = inserted
    else draft.tail = inserted
    node.next = inserted
    draft.length += 1
    return inserted
  }
  const appendAssistant = (prefix: 'assistant' | 'stream'): number => {
    copyTranscript()
    const index = next.length
    next.push({ id: messageIds.next(prefix), role: 'assistant', timestamp: now, startedAt: now, streaming: true, parts: [] })
    draftedMessages.add(index)
    streaming.add(index)
    lastStreamingAssistant = index
    return index
  }
  const resumeTailAssistant = (): number | undefined => {
    const tailIndex = next.length - 1
    if (tailIndex < 0 || next[tailIndex].role !== 'assistant') return undefined
    const message = draftMessage(tailIndex)
    message.streaming = true
    message.errorMessage = undefined
    message.completedAt = undefined
    streaming.add(tailIndex)
    lastStreamingAssistant = tailIndex
    return tailIndex
  }
  const assistantIndex = () => lastStreamingAssistant >= 0
    ? lastStreamingAssistant
    : resumeTailAssistant() ?? appendAssistant('stream')
  const upsertToolDraft = (index: number, id: string, name: string, args: unknown, startedAt?: number): PartNode => {
    const draft = draftParts(index)
    const existing = id ? draft.firstToolById.get(id) : undefined
    const tool: MessagePart = { type: 'toolCall', id, name, args }
    const start = existing?.part.type === 'toolCall' ? existing.part.startedAt ?? startedAt : startedAt
    if (start !== undefined) tool.startedAt = start
    if (existing) {
      // Execution updates may omit args; keep the args captured at start
      // rather than blanking the tool preview mid-execution.
      if (args === undefined && existing.part.type === 'toolCall') tool.args = existing.part.args
      existing.part = { ...tool, partId: existing.part.partId }
      return existing
    }
    return appendNode(draft, draft.ids.withPartId(tool))
  }
  const clearReplyPreview = (draft: PartDraft) => {
    const node = draft.replyPreview
    if (!node) return
    if (node.previous) node.previous.next = node.next
    else draft.head = node.next
    if (node.next) node.next.previous = node.previous
    else draft.tail = node.previous
    draft.replyPreview = undefined
    draft.length -= 1
  }
  const setToolResult = (draft: PartDraft, call: PartNode, result: MessagePart) => {
    if (call.next?.part.type === 'toolResult') call.next.part = { ...result, partId: call.next.part.partId }
    else insertAfter(draft, call, draft.ids.withPartId(result))
  }
  // A tool whose end event never arrived would otherwise read as running forever.
  const closeOrphanedResults = (index: number, message: TranscriptMessage) => {
    const isOrphan = (part: MessagePart) => part.type === 'toolResult' && part.streaming === true
    if (!partDrafts.has(index) && !message.parts.some(part => isOrphan(part) || part.partId?.startsWith(ACP_REPLY_PREFIX))) return
    const draft = draftParts(index)
    clearReplyPreview(draft)
    for (let node = draft.head; node; node = node.next) {
      if (node.part.type !== 'toolResult' || !node.part.streaming) continue
      const call = node.previous?.part
      node.part = call?.type === 'toolCall' && call.title
        ? { ...node.part, streaming: false, interrupted: true }
        : { ...node.part, streaming: false, isError: true }
    }
  }
  const finalizeStreaming = (completedAt: number, addFallback: boolean) => {
    for (const index of streaming) {
      const message = draftMessage(index)
      message.streaming = false
      message.completedAt = completedAt
      closeOrphanedResults(index, message)
      const parts = partDrafts.get(index)
      if (addFallback && !message.errorMessage && (parts?.length ?? message.parts.length) === 0) {
        const draft = draftParts(index)
        appendNode(draft, draft.ids.withPartId({ type: 'text', text: EMPTY_TURN_FALLBACK }))
      }
    }
    streaming.clear()
    lastStreamingAssistant = -1
  }
  const dropTailFallback = (index: number) => {
    const draft = draftParts(index)
    const tail = draft.tail
    if (tail?.part.type !== 'text' || tail.part.text !== EMPTY_TURN_FALLBACK) return
    draft.tail = tail.previous
    if (draft.tail) draft.tail.next = undefined
    else draft.head = undefined
    draft.length -= 1
  }
  const materializeDrafts = () => {
    for (const [index, draft] of partDrafts) {
      const parts: MessagePart[] = []
      for (let node = draft.head; node; node = node.next) parts.push(node.part)
      draftMessage(index).parts = parts
    }
    partDrafts.clear()
  }
  const rebase = (transcript: TranscriptMessage[]) => {
    messageIds = createTranscriptIds()
    base = transcript
    next = transcript
    copiedMessages = false
    draftedMessages.clear()
    streaming.clear()
    lastStreamingAssistant = -1
    scanStreaming()
  }

  const steerMessage = (value: unknown, state: 'accepted' | 'read'): TranscriptMessage | undefined => {
    const prompt = record(value)
    const id = string(prompt?.id)
    const text = string(prompt?.text)
    if (!id || !text) return undefined
    const timestamp = typeof prompt?.timestamp === 'number' && Number.isFinite(prompt.timestamp) ? prompt.timestamp : now
    const parts = Array.isArray(prompt?.parts) ? prompt.parts as MessagePart[] : [{ type: 'text' as const, text }]
    return { id: `user-${id}`, role: 'user', steerState: state, timestamp, parts }
  }

  const findAssistantWithTool = (id: string): number => {
    for (let i = next.length - 1; i >= 0; i -= 1) {
      if (next[i].role !== 'assistant') continue
      const existingDraft = partDrafts.get(i)
      if (existingDraft) {
        if (existingDraft.firstToolById.has(id)) return i
      } else if (next[i].parts.some((part) => part.type === 'toolCall' && part.id === id)) {
        return i
      }
    }
    return -1
  }
  const appendSettlementNotice = (source: Record<string, unknown>): boolean => {
    const settlement = asyncTaskSettledParts(source)
    if (!settlement) return false
    const [call, resultPart] = settlement
    if (lastStreamingAssistant >= 0) {
      const draft = draftParts(lastStreamingAssistant)
      const existing = draft.firstToolById.get(call.id)
      if (existing) setToolResult(draft, existing, resultPart)
      else setToolResult(draft, appendNode(draft, draft.ids.withPartId(call)), resultPart)
      return true
    }
    const alreadyPresent = next.some((message) =>
      message.parts.some((part) => part.type === 'toolCall' && part.id === call.id),
    )
    if (alreadyPresent) return true
    copyTranscript()
    const id = messageIds.next('tool')
    const parts = createTranscriptIds(id)
    next.push({
      id,
      role: 'tool',
      timestamp: typeof source.timestamp === 'number' && Number.isFinite(source.timestamp) ? source.timestamp : now,
      parts: [parts.withPartId(call), parts.withPartId(resultPart)],
    })
    return true
  }

  const appendAgentMessage = (source: Record<string, unknown>): boolean => {
    const part = agentMessagePart(source)
    if (!part) return false
    if (source.customType === 'intercom_message' && lastStreamingAssistant < 0) {
      copyTranscript()
      const id = messageIds.next('agent')
      next.push({
        id,
        role: 'agent',
        timestamp: typeof source.timestamp === 'number' && Number.isFinite(source.timestamp) ? source.timestamp : now,
        agentName: part.agentName,
        parts: [createTranscriptIds(id).withPartId({ type: 'text', text: part.text })],
      })
      return true
    }
    const draft = draftParts(assistantIndex())
    appendNode(draft, draft.ids.withPartId(part))
    return true
  }

  for (const raw of events) {
    now = typeof raw.timestamp === 'number' && Number.isFinite(raw.timestamp) ? raw.timestamp : receivedAt
    if (stats) stats.eventScans += 1
    const type = string(raw.type) ?? string(raw.event)
    if (type === 'desktop_user_message' && Array.isArray(raw.messages) && raw.messages.every((row) => {
      const item = record(row)
      return item && typeof item.id === 'string' && typeof item.role === 'string' && ['user', 'assistant', 'agent', 'goal', 'tool', 'system'].includes(item.role) && Array.isArray(item.parts)
    })) {
      materializeDrafts()
      const snapshot = raw.messages as TranscriptMessage[]
      const pending = next.filter((row) => row.role === 'user' && row.steerState === 'accepted')
      if (!pending.length) {
        rebase(snapshot)
        continue
      }
      // The projection assigns fresh IDs. Only this delivery can consume a pending steer.
      const message = record(raw.message)
      const delivered = message?.role === 'user' && typeof message.id === 'string' && Array.isArray(message.parts) ? userContent(message.parts) : undefined
      const pickedUp = delivered ? pending.findIndex((row) => {
        const content = userContent(row.parts)
        return content?.text === delivered.text && content.images.length === delivered.images.length && content.images.every((image, index) =>
          image.mimeType === delivered.images[index]?.mimeType && image.data === delivered.images[index]?.data,
        )
      }) : -1
      const ids = new Set(snapshot.map((row) => row.id))
      const remaining = pending.filter((row, index) => index !== pickedUp && !ids.has(row.id))
      rebase(remaining.length ? [...snapshot, ...remaining] : snapshot)
      continue
    }
    if (!type) continue
    if (type === 'gooeypi_steer_accepted' && (raw as Record<PropertyKey, unknown>)[LOCAL_STEER_ACCEPTED] === true) {
      const accepted = steerMessage(raw.prompt, 'accepted')
      if (!accepted || next.some((message) => message.id === accepted.id)) continue
      // Freeze the output already visible when the RPC response confirms
      // admission. Later deltas open a new assistant segment below this row,
      // so the steer cannot ride the live bottom edge as output grows.
      finalizeStreaming(now, false)
      copyTranscript()
      next.push(accepted)
      continue
    }
    if (type === 'gooeypi_steer_pickup' && (raw as Record<PropertyKey, unknown>)[LOCAL_STEER_PICKUP] === true) {
      const prompts = Array.isArray(raw.prompts) ? raw.prompts : []
      const pickedUp = prompts.flatMap((value) => {
        const message = steerMessage(value, 'read')
        return message ? [message] : []
      })
      if (!pickedUp.length) continue
      finalizeStreaming(now, false)
      copyTranscript()
      for (const message of pickedUp) {
        const existingIndex = next.findIndex((candidate) => candidate.id === message.id)
        if (existingIndex >= 0) draftMessage(existingIndex).steerState = 'read'
        else next.push(message)
      }
      const markerId = `steer-read-${pickedUp.map((message) => message.id).join('-')}`
      if (!next.some((message) => message.id === markerId)) {
        next.push({
          id: markerId,
          role: 'system',
          kind: 'steer-read-marker',
          timestamp: now,
          parts: [{ type: 'text', text: pickedUp.length === 1 ? 'Steer read here' : `${pickedUp.length} steers read here` }],
        })
      }
      continue
    }
    if (isCompactionEvent(raw)) {
      // Compaction changes the transcript shape (it closes the current
      // assistant turn and inserts a system activity row), so it applies to a
      // materialized transcript: flush the draft, apply the compaction policy,
      // and re-open drafting on the result.
      materializeDrafts()
      rebase(applyCompactionEvent(next, raw, now, messageIds) ?? next)
      continue
    }
    if (type === 'agent_start') {
      // A fresh agent run opens a new assistant message rather than reopening
      // a previously settled one; provider auto-retries reopen the tail
      // assistant explicitly in `auto_retry_start` before `agent_start`.
      if (lastStreamingAssistant < 0) appendAssistant('assistant')
      continue
    }
    if (type === 'turn_start') {
      // Gate on a streaming *assistant* to match the sequential reducer: a
      // compaction system row carried over from a previous batch may still be
      // streaming, yet a new turn must open a fresh assistant message.
      if (lastStreamingAssistant < 0 && resumeTailAssistant() === undefined) appendAssistant('assistant')
      continue
    }
    if (type === 'message_start') {
      const message = record(raw.message)
      if (message?.role === 'assistant' && lastStreamingAssistant >= 0) {
        const draft = partDrafts.get(lastStreamingAssistant)
        const tailPart = draft ? draft.tail?.part : next[lastStreamingAssistant].parts.at(-1)
        if (tailPart?.type === 'text' && tailPart.text.trim()) {
          finalizeStreaming(now, false)
          appendAssistant('assistant')
        }
      }
      continue
    }
    if (type === 'auto_retry_start') {
      // A provider auto-retry continues the turn that the preceding agent_end
      // finalized: reopen the tail assistant so the transcript keeps showing
      // work in progress through the backoff, and drop the empty-turn fallback
      // the finalize added so retried content does not stream in after it.
      if (lastStreamingAssistant < 0) {
        const resumed = resumeTailAssistant()
        if (resumed === undefined) appendAssistant('assistant')
        else dropTailFallback(resumed)
      }
      continue
    }
    if (type === 'message_end') {
      const message = record(raw.message)
      if (message?.role === 'custom' && (appendSettlementNotice(message) || appendAgentMessage(message))) continue
      if (message?.role !== 'assistant') continue
      const index = assistantIndex()
      const images = resultImages(message)
      if (images.length) {
        const draft = draftParts(index)
        for (const image of images) appendNode(draft, draft.ids.withPartId(image))
      }
      draftMessage(index).errorMessage = message.stopReason === 'error'
        ? string(message.errorMessage)?.slice(0, MAX_ERROR_CHARS) : undefined
      if (message.stopReason === 'error') {
        dropTailFallback(index)
        finalizeStreaming(now, false)
      }
      continue
    }
    if (type === 'auto_retry_end') {
      if (raw.success !== true) {
        const index = lastStreamingAssistant >= 0 ? lastStreamingAssistant : next.length - 1
        if (index >= 0 && next[index].role === 'assistant') {
          const message = draftMessage(index)
          message.errorMessage = string(raw.finalError)?.slice(0, MAX_ERROR_CHARS) ?? message.errorMessage
          message.streaming = false
          message.completedAt = now
          dropTailFallback(index)
        }
        finalizeStreaming(now, false)
      }
      continue
    }
    if (type === 'message_update') {
      const delta = record(raw.assistantMessageEvent) ?? record(raw.delta)
      const deltaType = string(delta?.type)
      const text = string(delta?.delta) ?? ''
      if ((deltaType === 'text_delta' || deltaType === 'thinking_delta') && text) {
        const draft = draftParts(assistantIndex())
        const partType = deltaType === 'text_delta' ? 'text' : 'thinking'
        if (draft.tail?.part.type === partType && draft.tail !== draft.replyPreview && !draft.tail.part.partId?.startsWith(ACP_NOTICE_PREFIX)) draft.tail.part = { ...draft.tail.part, text: draft.tail.part.text + text }
        else appendNode(draft, draft.ids.withPartId({ type: partType, text }))
      } else if (deltaType === 'toolcall_end') {
        const tool = record(delta?.toolCall)
        const name = string(tool?.name) ?? 'Tool'
        if (name !== ANTIGRAVITY_TURN_TOOL) upsertToolDraft(assistantIndex(), effectiveToolId(string(tool?.id), name), name, tool?.arguments ?? tool?.args)
      }
      continue
    }
    if (raw.toolName === ANTIGRAVITY_TURN_TOOL) {
      if (type === 'tool_execution_start') continue
      if (type === 'tool_execution_update' || type === 'tool_execution_end') {
        const ended = type === 'tool_execution_end'
        const result = ended ? raw.result : raw.partialResult
        const details = resultDetails(result)
        const tools = antigravityNativeTools(raw.toolCallId, details)
        const notice = ended ? antigravityTurnNotice(result, raw.isError === true) : undefined
        const reply = !ended && details?.acpReply === true ? resultText(result).slice(0, 64_000) : ''
        if (!ended && !tools.length && !reply) continue
        const draft = draftParts(assistantIndex())
        if (ended) clearReplyPreview(draft)
        for (const [call, resultPart] of tools) {
          const existing = draft.firstToolById.get(call.id)
          if (existing) {
            existing.part = { ...call, partId: existing.part.partId }
            setToolResult(draft, existing, resultPart)
          } else setToolResult(draft, appendNode(draft, draft.ids.withPartId(call)), resultPart)
        }
        if (reply) {
          const part: MessagePart = { type: 'text', text: reply, partId: `${ACP_REPLY_PREFIX}${string(raw.toolCallId) ?? ''}` }
          if (draft.replyPreview) draft.replyPreview.part = part
          else appendNode(draft, part)
        }
        if (notice) appendNode(draft, { type: 'text', text: notice, partId: `${ACP_NOTICE_PREFIX}${string(raw.toolCallId) ?? ''}` })
        continue
      }
    }
    if (type === 'tool_execution_start') {
      const name = string(raw.toolName) ?? 'Tool'
      upsertToolDraft(assistantIndex(), effectiveToolId(string(raw.toolCallId), name), name, raw.args, typeof raw.timestamp === 'number' && Number.isFinite(raw.timestamp) ? raw.timestamp : undefined)
      continue
    }
    if (type === 'tool_execution_update') {
      const name = string(raw.toolName) ?? 'Tool'
      const rawCallId = string(raw.toolCallId)
      const id = effectiveToolId(rawCallId, name)
      const existingIndex = rawCallId ? findAssistantWithTool(id) : -1
      const index = existingIndex >= 0 ? existingIndex : assistantIndex()
      upsertToolDraft(index, id, name, raw.args)
      const draft = draftParts(index)
      const call = draft.firstToolById.get(id)
      const details = resultDetails(raw.partialResult)
      const images = resultImages(raw.partialResult)
      if (call) {
        setToolResult(draft, call, {
          type: 'toolResult',
          ...(rawCallId ? { toolCallId: rawCallId } : {}),
          name,
          text: resultText(raw.partialResult),
          ...(images.length ? { images } : {}),
          streaming: true,
          ...(details ? { details } : {}),
        })
      }
      continue
    }
    if (type === 'tool_execution_end') {
      const name = string(raw.toolName) ?? 'Tool'
      const rawCallId = string(raw.toolCallId)
      const id = effectiveToolId(rawCallId, name)
      const existingIndex = rawCallId ? findAssistantWithTool(id) : -1
      const index = existingIndex >= 0 ? existingIndex : assistantIndex()
      const draft = draftParts(index)
      const call = draft.firstToolById.get(id)
      const details = resultDetails(raw.result)
      const images = resultImages(raw.result)
      const resultPart: MessagePart = {
        type: 'toolResult',
        ...(rawCallId ? { toolCallId: rawCallId } : {}),
        name,
        text: resultText(raw.result),
        ...(images.length ? { images } : {}),
        isError: raw.isError === true,
        ...(details ? { details } : {}),
      }
      if (typeof raw.timestamp === 'number' && Number.isFinite(raw.timestamp)) {
        resultPart.completedAt = raw.timestamp
        if (call?.part.type === 'toolCall' && typeof call.part.startedAt === 'number') {
          resultPart.durationMs = Math.max(0, raw.timestamp - call.part.startedAt)
        }
      }
      if (call) setToolResult(draft, call, resultPart)
      else {
        appendNode(draft, draft.ids.withPartId({ type: 'toolCall', id, name }))
        appendNode(draft, draft.ids.withPartId(resultPart))
      }
      continue
    }
    if (type === 'custom_message') {
      if (appendSettlementNotice(raw) || appendAgentMessage(raw)) continue
      continue
    }
    if (type === 'agent_end') {
      finalizeStreaming(now, true)
      continue
    }
    if (type === 'retry_fallback_applied' || type === 'model_change') {
      const fallback = fallbackModelFromRecord(raw)
      if (!fallback) continue
      const text = fallbackNoticeText(fallback.label, fallback.from)
      const last = next.at(-1)
      if (last?.role === 'system' && last.parts.length === 1 && last.parts[0]?.type === 'text' && last.parts[0].text === text) continue
      finalizeStreaming(now, false)
      copyTranscript()
      const id = messageIds.next('fallback')
      next.push({ id, role: 'system', timestamp: now, parts: [createTranscriptIds(id).withPartId({ type: 'text', text })] })
      continue
    }
    if (type === 'extension_error' || type === 'error' || type === 'transport_error') {
      const text = string(raw.error) ?? string(raw.message) ?? 'The agent encountered an error.'
      finalizeStreaming(now, false)
      if (next.at(-1)?.role === 'system') continue
      copyTranscript()
      const id = messageIds.next('error')
      next.push({ id, role: 'system', timestamp: now, parts: [createTranscriptIds(id).withPartId({ type: 'text', text })] })
      continue
    }
    if (type === 'runtime_exit') {
      finalizeStreaming(now, false)
      if (raw.expected === true || next.at(-1)?.role === 'system') continue
      const reason = raw.code !== null && raw.code !== undefined ? `exit code ${String(raw.code)}` : string(raw.signal) ?? 'an unknown error'
      copyTranscript()
      const id = messageIds.next('error')
      next.push({ id, role: 'system', timestamp: now, parts: [createTranscriptIds(id).withPartId({ type: 'text', text: `The agent stopped unexpectedly (${reason}). Send the message again to restart it.` })] })
    }
  }

  materializeDrafts()
  return next
}

export interface ApexEventBuffer {
  readonly size: number
  push(event: Record<string, unknown>): void
  replay(messages: TranscriptMessage[]): TranscriptMessage[]
}

export function createApexEventBuffer(clock?: () => number): ApexEventBuffer {
  const events: Record<string, unknown>[] = []
  let receivedAt: number | undefined
  return {
    get size() { return events.length },
    push(event) {
      receivedAt = clock?.()
      events.push(event)
    },
    replay(messages) { return replayApexEvents(messages, events, undefined, receivedAt) },
  }
}

/**
 * Sequential application is a batch of one: there is exactly one reducer, so
 * single-event and batched replay cannot diverge for any event type.
 */
export function applyApexEvent(messages: TranscriptMessage[], raw: Record<string, unknown>): TranscriptMessage[] {
  return replayApexEvents(messages, [raw])
}

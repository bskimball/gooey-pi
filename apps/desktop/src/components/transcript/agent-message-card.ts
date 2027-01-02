import type { HandoffEndpoint, HandoffRecord, HarnessId } from '@/types/api'

export interface ParsedHandoffPayload {
  kind: 'handoff' | 'handoff_reply'
  handoffId?: string
  assignment: string
  context?: string
  deliverable?: string
  due?: string
  sourceLabel?: string
  reply?: string
}

const HANDOFF_HEADER = /^User-approved Apex handoff ([0-9a-f-]+)\./i
const HANDOFF_REPLY_HEADER = /^(?:Reviewed reply|Reply) to Apex handoff ([0-9a-f-]+)\./i

function extractJsonObject(text: string): Record<string, unknown> | undefined {
  const start = text.indexOf('{')
  if (start < 0) return undefined
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) {
        try {
          const parsed: unknown = JSON.parse(text.slice(start, i + 1))
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined
        } catch {
          return undefined
        }
      }
    }
  }
  return undefined
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

/** Extracts structured fields from a verified v4 handoff or handoff-reply envelope body, stripping prompt boilerplate. */
export function parseHandoffAgentBody(text: string, verifiedHandoffId?: string, isHandoffReply?: boolean): ParsedHandoffPayload | undefined {
  if (!verifiedHandoffId) return undefined
  const replyMatch = HANDOFF_REPLY_HEADER.exec(text)
  const handoffMatch = !replyMatch ? HANDOFF_HEADER.exec(text) : null
  if (!replyMatch && !handoffMatch) return undefined
  const json = extractJsonObject(text)
  if (!json) return undefined
  const assignment = asNonEmptyString(json.assignment)
  if (!assignment) return undefined
  if (isHandoffReply || (isHandoffReply === undefined && Boolean(replyMatch))) {
    const reply = asNonEmptyString(json.reply)
    if (!reply) return undefined
    return { kind: 'handoff_reply', handoffId: verifiedHandoffId, assignment, reply }
  }
  return {
    kind: 'handoff',
    handoffId: verifiedHandoffId,
    assignment,
    context: asNonEmptyString(json.context),
    deliverable: asNonEmptyString(json.deliverable),
    due: asNonEmptyString(json.due),
    sourceLabel: asNonEmptyString(json.sourceLabel),
  }
}

export interface AgentSenderInfo {
  label: string
  projectName?: string
  sessionId?: string
  harness?: HarnessId
}

/** Resolves a human-readable sender label and jump target from handoff records or message metadata. */
export function resolveAgentSender(
  options: { fromSessionId?: string; agentName?: string; handoffId?: string; isHandoffReply?: boolean },
  handoffs: readonly HandoffRecord[] | undefined,
): AgentSenderInfo {
  const { fromSessionId, agentName, handoffId, isHandoffReply } = options
  let endpoint: HandoffEndpoint | undefined
  if (handoffs?.length) {
    if (handoffId) {
      const record = handoffs.find((item) => item.id === handoffId)
      const candidate = record ? (isHandoffReply ? record.target : record.source) : undefined
      if (candidate && (!fromSessionId || candidate.sessionId === fromSessionId)) {
        endpoint = candidate
      }
    }
    if (!endpoint && fromSessionId) {
      for (const record of handoffs) {
        if (record.source.sessionId === fromSessionId) {
          endpoint = record.source
          break
        }
        if (record.target.sessionId === fromSessionId) {
          endpoint = record.target
          break
        }
      }
    }
  }
  const sessionId = endpoint?.sessionId ?? fromSessionId
  const harness: HarnessId | undefined = sessionId ? (sessionId.startsWith('native://') ? 'native' : 'pi') : undefined
  if (endpoint) {
    const title = endpoint.title.trim() || (endpoint.kind === 'chief' ? 'Chief of Staff' : 'Session')
    const projectName = endpoint.kind === 'chief' ? undefined : endpoint.projectName.trim() || undefined
    return { label: title, projectName, sessionId, harness }
  }
  if (agentName?.trim()) return { label: agentName.trim(), sessionId, harness }
  return { label: 'Another session', sessionId, harness }
}

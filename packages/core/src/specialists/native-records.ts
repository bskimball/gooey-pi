import * as S from 'effect/Schema'
import type { MessagePart, TranscriptMessage } from '../types/api'
import { isLiveSpecialist, type SpecialistStatus } from './status'
import type { ToolResultPart } from './tool-calls'
import type { PiSpecialistSession, SpecialistTurnDraft } from './records'

export interface NativeSpecialistContext {
  specialists: PiSpecialistSession[]
  turnsBySpecId: Map<string, SpecialistTurnDraft[]>
  nativeByTaskId: Map<string, PiSpecialistSession>
  uniqueId: (base: string) => string
  getPairedResult: (index: number, includeStreaming: boolean) => ToolResultPart | undefined
  buildMessagesFromTurns: (turns: SpecialistTurnDraft[]) => TranscriptMessage[]
}

const record = S.Record(S.String, S.Unknown)
const decodeRecord = S.decodeUnknownOption(record)
const decodeJson = S.decodeUnknownOption(S.fromJsonString(record))
const decodeContent = S.decodeUnknownOption(S.Struct({ content: S.Array(S.Struct({ text: S.optional(S.String) })) }))
const decodeIds = S.decodeUnknownOption(S.Array(S.NonEmptyString))
function asRecord(value: unknown): Record<string, unknown> | undefined {
  const decoded = decodeRecord(value)
  return decoded._tag === 'Some' ? decoded.value : undefined
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

const STORAGE_TRUNCATION_MARKER = /(\\*)\n…\[truncated (\d+) chars for transcript storage\]…\n/g
const STORAGE_TRUNCATION_CLOSURES = ['"', '"}', '"}]'] as const

function decodeJsonRecord(raw: string | undefined): Record<string, unknown> | undefined {
  if (!raw) return undefined
  const direct = decodeJson(raw)
  if (direct._tag === 'Some') return direct.value
  // Legacy native transcript storage spliced raw newlines into oversized JSON strings.
  if (!raw.includes('chars for transcript storage]…')) return undefined
  const escaped = raw.replace(STORAGE_TRUNCATION_MARKER, (_, slashes: string, count: string) => {
    const kept = slashes.length % 2 === 1 ? slashes.slice(0, -1) : slashes
    return `${kept}\\n…[truncated ${count} chars for transcript storage]…\\n`
  })
  if (escaped === raw) return undefined
  const repaired = decodeJson(escaped)
  if (repaired._tag === 'Some') return repaired.value
  const first = new RegExp(STORAGE_TRUNCATION_MARKER.source).exec(raw)
  if (!first) return undefined
  const slashes = first[1] ?? ''
  const count = first[2] ?? '0'
  const kept = slashes.length % 2 === 1 ? slashes.slice(0, -1) : slashes
  const prefix = raw.slice(0, first.index)
  const suffix = raw.slice(first.index + first[0].length)
  const escapedMarker = `${kept}\\n…[truncated ${count} chars for transcript storage]…\\n`
  for (const closure of STORAGE_TRUNCATION_CLOSURES) {
    const candidate = decodeJson(`${prefix}${escapedMarker}${closure}${suffix}`)
    if (candidate._tag === 'Some') return candidate.value
  }
  return undefined
}

export function parseNativeToolResultJson(result: ToolResultPart | undefined): Record<string, unknown> | undefined {
  if (!result) return undefined
  const value = decodeJsonRecord(result.text) ?? asRecord(result.details)
  const blocks = decodeContent(value)
  if (blocks._tag === 'Some') {
    for (const block of blocks.value.content) {
      const inner = decodeJsonRecord(block.text)
      if (inner) return inner
    }
  }
  return value
}

/** Strips MCP server prefixes (`mcp__apex__`, `mcp_apex_`, `apex__`, `apex/`, `apex:`). */
export function normalizeNativeToolName(name: string): string {
  return name
    .trim()
    .replace(/^mcp__[a-z0-9_-]+?__/i, '')
    .replace(/^mcp_apex_/i, '')
    .replace(/^apex(?:__|\/|:)/i, '')
}

const NATIVE_SPECIALIST_TOOLS = new Set([
  'apex_delegate_task',
  'apex_task_wait',
  'apex_task_status',
  'apex_task_cancel',
  'collab_agent',
  'spawn_agent',
  'spawnAgent',
  'waitAgent',
  'antigravity_subagent',
  'start_subagent',
])

export function isNativeSpecialistTool(name: string): boolean {
  return NATIVE_SPECIALIST_TOOLS.has(normalizeNativeToolName(name))
}

function modelCodename(rawModel: string | undefined): string | undefined {
  if (!rawModel) return undefined
  const trimmed = rawModel.trim()
  if (!trimmed) return undefined
  const bare = trimmed.includes('/') ? trimmed.slice(trimmed.lastIndexOf('/') + 1) : trimmed
  const lower = bare.toLowerCase()
  if (lower.includes('astra')) return 'Astra'
  if (lower.includes('neon')) return 'Neon'
  if (lower.includes('sonnet')) return 'Sonnet'
  if (lower.includes('opus')) return 'Opus'
  if (lower.includes('haiku')) return 'Haiku'
  if (lower.includes('gemini')) return 'Gemini'
  if (lower.includes('codex')) return 'Codex'
  if (/^gpt[-_]/i.test(bare)) return bare.replace(/^gpt[-_]/i, 'GPT-')
  return bare
}

export function cleanDelegatedRole(role: string): string | undefined {
  const cleaned = role
    .replace(/\b(?:sub[-\s]?agent|subagent)\b/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/^[-·:\s]+|[-·:\s]+$/g, '')
    .trim()
  if (!cleaned) return undefined
  if (cleaned !== cleaned.toLowerCase()) return cleaned
  return cleaned
    .replace(/[-_]+/g, ' ')
    .replace(/\b[a-z]/g, (char) => char.toUpperCase())
}

function deriveDelegatedAgentName(
  args: Record<string, unknown> | undefined,
  parsed: Record<string, unknown> | undefined,
): string {
  const modelHint = nonEmptyString(parsed?.model) ?? nonEmptyString(args?.model)
  const codename = modelCodename(modelHint)
  const rawRole = nonEmptyString(parsed?.role) ?? nonEmptyString(args?.role)
  const cleanedRole = rawRole ? cleanDelegatedRole(rawRole) : undefined

  if (cleanedRole) {
    const lower = cleanedRole.toLowerCase()
    const isGenericModelName =
      lower === 'agent'
      || lower === 'codex'
      || lower === 'antigravity'
      || lower === 'claude'
      || (codename !== undefined && lower === codename.toLowerCase())
    if (!isGenericModelName) return cleanedRole
    if (codename) return `Agent · ${codename}`
  }

  if (codename) return `Agent · ${codename}`

  const hints = [
    nonEmptyString(parsed?.engine),
    nonEmptyString(parsed?.provider),
    modelHint,
    nonEmptyString(args?.provider),
  ]
    .filter((value): value is string => Boolean(value))
    .map((value) => value.toLowerCase())

  for (const hint of hints) {
    if (hint === 'antigravity' || hint.startsWith('antigravity/') || hint.includes('gemini')) return 'Agent · Antigravity'
    if (hint === 'codex' || hint.startsWith('codex/') || hint.includes('codex') || hint.includes('gpt-')) return 'Agent · Codex'
    if (hint === 'claude' || hint.includes('claude')) return 'Agent · Claude'
  }
  return 'Agent'
}

function deriveDelegatedStatus(
  finalResult: ToolResultPart | undefined,
  parsed: Record<string, unknown> | undefined,
): SpecialistStatus {
  if (!finalResult) return 'running'
  const rawStatus = nonEmptyString(parsed?.status)?.toLowerCase()
  if (finalResult.isError || rawStatus === 'failed' || rawStatus === 'error' || rawStatus === 'cancelled' || rawStatus === 'canceled') {
    return 'error'
  }
  if (rawStatus === 'running' || rawStatus === 'pending' || parsed?.timedOut === true) {
    return 'running'
  }
  return 'done'
}

function deriveWaitStatus(
  item: Record<string, unknown>,
  isToolError: boolean,
): SpecialistStatus | undefined {
  const rawStatus = nonEmptyString(item.status)?.toLowerCase()
  if (rawStatus === 'done' || rawStatus === 'completed' || rawStatus === 'settled' || rawStatus === 'succeeded') {
    return 'done'
  }
  if (rawStatus === 'failed' || rawStatus === 'error' || isToolError) {
    return 'error'
  }
  if (rawStatus === 'cancelled' || rawStatus === 'canceled' || rawStatus === 'closed') {
    return 'closed'
  }
  if (rawStatus === 'running' || rawStatus === 'pending' || item.timedOut === true) {
    return 'running'
  }
  return undefined
}

function applyNativeTaskUpdate(
  ctx: NativeSpecialistContext,
  item: Record<string, unknown>,
  fallbackTaskId: string | undefined,
  isToolError: boolean,
  completedAt?: number,
): void {
  const taskId = nonEmptyString(item.taskId) ?? fallbackTaskId
  if (!taskId) return
  const target = ctx.nativeByTaskId.get(taskId)
  if (!target) return

  const model = nonEmptyString(item.model)
  if (model && !target.model) target.model = model

  const thinking = nonEmptyString(item.thinking)
  if (thinking && !target.thinking) target.thinking = thinking

  const sessionFile = nonEmptyString(item.childThreadFile)
  if (sessionFile && !target.sessionFile) target.sessionFile = sessionFile

  const cwd = nonEmptyString(item.cwd)
  if (cwd && !target.cwd) target.cwd = cwd

  const nextStatus = deriveWaitStatus(item, isToolError)
  if (nextStatus) target.status = nextStatus
  if (completedAt && nextStatus && !isLiveSpecialist(nextStatus)) target.lastActivityAt = completedAt

  const report = nonEmptyString(item.report)
  const errorText = nonEmptyString(item.error)
  if (target.status === 'error' && (errorText || report)) target.activity = (errorText ?? report)?.slice(0, 500)
  if (target.status === 'done' && report) target.finalReport = report

  const turns = ctx.turnsBySpecId.get(target.id)
  const currentTurn = turns?.at(-1)
  if (currentTurn) {
    if (report) currentTurn.responseText = report
    else if (errorText && target.status === 'error') currentTurn.responseText = errorText
    currentTurn.streaming = isLiveSpecialist(target.status)
    currentTurn.isError = target.status === 'error'
    target.messages = ctx.buildMessagesFromTurns(turns!)
  }
}

function unwrapPartTool(part: Extract<MessagePart, { type: 'toolCall' }>): { toolName: string; args?: Record<string, unknown> } {
  const rawArgs = asRecord(part.args)
  const wrappedName = nonEmptyString(rawArgs?.ToolName) ?? nonEmptyString(rawArgs?.toolName)
  if (wrappedName) {
    const innerArgs = asRecord(rawArgs?.Arguments) ?? asRecord(rawArgs?.arguments)
    return { toolName: normalizeNativeToolName(wrappedName), args: innerArgs }
  }
  return { toolName: normalizeNativeToolName(part.name), args: rawArgs }
}

/**
 * Extracts Native-mode sub-agents (Apex MCP delegation, Codex `collab_agent`/`spawn_agent`,
 * and Antigravity `antigravity_subagent`/`start_subagent`) from a toolCall part.
 * Returns `true` if the tool call was handled as a native sub-agent tool.
 */
export function handleNativeSubagentToolCall(
  ctx: NativeSpecialistContext,
  part: Extract<MessagePart, { type: 'toolCall' }>,
  index: number,
): boolean {
  const { toolName, args } = unwrapPartTool(part)

  if (toolName === 'apex_delegate_task') {
    const result = ctx.getPairedResult(index, true)
    const finalResult = result && !result.streaming ? result : undefined
    const parsed = parseNativeToolResultJson(finalResult)
    const agent = deriveDelegatedAgentName(args, parsed)
    const status = deriveDelegatedStatus(finalResult, parsed)
    const taskId = nonEmptyString(parsed?.taskId)
    const model = nonEmptyString(parsed?.model) ?? nonEmptyString(args?.model)
    const thinking = nonEmptyString(parsed?.thinking) ?? nonEmptyString(args?.thinking)
    const sessionFile = nonEmptyString(parsed?.childThreadFile)
    const cwd = nonEmptyString(parsed?.cwd)
    const fullTask = nonEmptyString(args?.task) ?? nonEmptyString(args?.prompt) ?? ''
    const rawTask = fullTask.replace(/\s+/g, ' ')
    const mission = rawTask.slice(0, 120) || agent
    const reportText =
      status === 'done'
        ? nonEmptyString(parsed?.report) ?? nonEmptyString(finalResult?.text)
        : status === 'error'
          ? nonEmptyString(parsed?.error) ?? nonEmptyString(parsed?.report) ?? nonEmptyString(finalResult?.text)
          : undefined

    const id = ctx.uniqueId(part.id ?? taskId ?? `native-${ctx.specialists.length + 1}`)
    const turn: SpecialistTurnDraft = {
      id: `${id}-turn-1`,
      prompt: fullTask,
      activities: [],
      responseText: reportText,
      isError: status === 'error',
      streaming: status === 'running',
    }
    ctx.turnsBySpecId.set(id, [turn])

    const entry: PiSpecialistSession = {
      id,
      ...(taskId ? { taskId } : {}),
      ...(part.id ? { launchCallId: part.id } : {}),
      ...(sessionFile ? { sessionFile } : {}),
      ...(cwd ? { cwd } : {}),
      agent,
      ...(model ? { model } : {}),
      ...(thinking ? { thinking } : {}),
      mission,
      prompt: fullTask,
      status,
      ...(status === 'error' && reportText ? { activity: reportText.slice(0, 500) } : {}),
      ...(status === 'done' && reportText ? { finalReport: reportText } : {}),
      messages: ctx.buildMessagesFromTurns([turn]),
    }
    if (taskId) ctx.nativeByTaskId.set(taskId, entry)
    ctx.specialists.push(entry)
    return true
  }

  if (toolName === 'apex_task_wait' || toolName === 'apex_task_status') {
    const result = ctx.getPairedResult(index, true)
    const finalResult = result && !result.streaming ? result : undefined
    if (!finalResult) return true
    const parsed = parseNativeToolResultJson(finalResult)
    const fallbackTaskId = nonEmptyString(args?.taskId) ?? nonEmptyString(args?.id)
    const settledList = Array.isArray(parsed?.settled) ? parsed.settled : undefined
    const stillRunningList = Array.isArray(parsed?.stillRunning) ? parsed.stillRunning : undefined
    const tasksList = Array.isArray(parsed?.tasks) ? parsed.tasks : undefined

    if (settledList || stillRunningList || tasksList) {
      for (const item of settledList ?? []) {
        const rec = asRecord(item)
        if (rec) applyNativeTaskUpdate(ctx, rec, undefined, false, finalResult.completedAt)
      }
      for (const item of stillRunningList ?? []) {
        if (typeof item === 'string') {
          applyNativeTaskUpdate(ctx, { taskId: item, status: 'running' }, undefined, false)
        } else {
          const rec = asRecord(item)
          if (rec) applyNativeTaskUpdate(ctx, { status: 'running', ...rec }, undefined, false)
        }
      }
      for (const item of tasksList ?? []) {
        const rec = asRecord(item)
        if (rec) applyNativeTaskUpdate(ctx, rec, undefined, false, finalResult.completedAt)
      }
    } else if (parsed || fallbackTaskId) {
      applyNativeTaskUpdate(ctx, parsed ?? {}, fallbackTaskId, Boolean(finalResult.isError), finalResult.completedAt)
    }
    return true
  }

  if (toolName === 'apex_task_cancel') {
    const result = ctx.getPairedResult(index, false)
    const parsed = parseNativeToolResultJson(result)
    const taskId = nonEmptyString(parsed?.taskId) ?? nonEmptyString(args?.taskId) ?? nonEmptyString(args?.id)
    if (!taskId) return true
    const target = ctx.nativeByTaskId.get(taskId)
    if (!target) return true

    const failed = Boolean(result?.isError || parsed?.status === 'failed' || parsed?.cancelled === false)
    target.status = failed ? 'error' : 'closed'
    const turns = ctx.turnsBySpecId.get(target.id)
    const currentTurn = turns?.at(-1)
    if (currentTurn) {
      const errorText = nonEmptyString(parsed?.error)
      if (failed && errorText) currentTurn.responseText = errorText
      currentTurn.streaming = false
      currentTurn.isError = failed
      target.messages = ctx.buildMessagesFromTurns(turns!)
    }
    return true
  }

  if (toolName === 'waitAgent') {
    const parsed = parseNativeToolResultJson(ctx.getPairedResult(index, false))
    for (const [receiver, raw] of Object.entries(asRecord(parsed?.agentsStates) ?? {})) {
      const state = asRecord(raw)
      if (state) applyNativeTaskUpdate(ctx, { status: state.status, report: state.message }, `codex:${receiver}`, false)
    }
    return true
  }

  if (toolName === 'collab_agent' || toolName === 'spawn_agent' || toolName === 'spawnAgent') {
    const result = ctx.getPairedResult(index, true)
    const finalResult = result && !result.streaming ? result : undefined
    const rawAgent =
      nonEmptyString(args?.role) ??
      nonEmptyString(args?.agent) ??
      nonEmptyString(args?.nickname)
    const agent = (rawAgent ? cleanDelegatedRole(rawAgent) : undefined) ?? 'Codex sub-agent'
    const fullPrompt =
      nonEmptyString(args?.prompt) ??
      nonEmptyString(args?.task) ??
      nonEmptyString(args?.message) ??
      ''
    const rawPrompt = fullPrompt.replace(/\s+/g, ' ')
    const mission = rawPrompt.slice(0, 120) || 'Codex sub-agent'
    const parsed = parseNativeToolResultJson(finalResult)
    const model = nonEmptyString(parsed?.model) ?? nonEmptyString(args?.model)
    const thinking = nonEmptyString(parsed?.reasoningEffort) ?? nonEmptyString(args?.reasoningEffort)
    const ids = decodeIds(parsed?.receiverThreadIds ?? args?.receiverThreadIds)
    const states = asRecord(parsed?.agentsStates)
    const receivers = ids._tag === 'Some' && ids.value.length ? ids.value : Object.keys(states ?? {})
    for (const receiver of receivers.length ? receivers : [undefined]) {
      const state = receiver && states ? asRecord(states[receiver]) : undefined
      const status: SpecialistStatus = finalResult?.isError ? 'error' : state ? deriveWaitStatus(state, false) ?? 'running'
        : toolName === 'spawnAgent' || receiver || !finalResult ? 'running' : 'done'
      const responseText = nonEmptyString(state?.message) ?? (status === 'running' ? undefined : nonEmptyString(finalResult?.text))
      const id = ctx.uniqueId(part.id ?? `codex-subagent-${ctx.specialists.length + 1}`)
      const turn: SpecialistTurnDraft = {
        id: `${id}-turn-1`, prompt: fullPrompt, activities: [], responseText,
        isError: status === 'error', streaming: status === 'running',
      }
      ctx.turnsBySpecId.set(id, [turn])
      const entry: PiSpecialistSession = {
        id,
        ...(part.id ? { launchCallId: part.id } : {}),
        ...(receiver ? { sessionFile: `native://codex/${encodeURIComponent(receiver)}` } : {}),
        agent, model, thinking, mission, prompt: fullPrompt, status,
        ...(status === 'done' && responseText ? { finalReport: responseText } : {}),
        messages: ctx.buildMessagesFromTurns([turn]),
      }
      if (receiver) ctx.nativeByTaskId.set(`codex:${receiver}`, entry)
      ctx.specialists.push(entry)
    }
    return true
  }

  if (toolName === 'antigravity_subagent' || toolName === 'start_subagent') {
    const result = ctx.getPairedResult(index, true)
    const finalResult = result && !result.streaming ? result : undefined
    const rawAgent =
      nonEmptyString(args?.role) ??
      nonEmptyString(args?.subagent_type) ??
      nonEmptyString(args?.agent_type) ??
      nonEmptyString(args?.subagent) ??
      nonEmptyString(args?.title)
    const agent = (rawAgent ? cleanDelegatedRole(rawAgent) : undefined) ?? 'Antigravity sub-agent'
    const fullPrompt =
      nonEmptyString(args?.task) ??
      nonEmptyString(args?.prompt) ??
      nonEmptyString(args?.description) ??
      nonEmptyString(args?.title) ??
      ''
    const rawPrompt = fullPrompt.replace(/\s+/g, ' ')
    const mission = rawPrompt.slice(0, 120) || 'Antigravity sub-agent'
    const model = nonEmptyString(args?.model)
    const status: SpecialistStatus = finalResult ? (finalResult.isError ? 'error' : 'done') : 'running'
    const responseText = nonEmptyString(finalResult?.text)
    const id = ctx.uniqueId(part.id ?? `antigravity-subagent-${ctx.specialists.length + 1}`)
    const turn: SpecialistTurnDraft = {
      id: `${id}-turn-1`,
      prompt: fullPrompt,
      activities: [],
      responseText,
      isError: status === 'error',
      streaming: status === 'running',
    }
    ctx.turnsBySpecId.set(id, [turn])
    ctx.specialists.push({
      id,
      ...(part.id ? { launchCallId: part.id } : {}),
      agent,
      ...(model ? { model } : {}),
      mission,
      prompt: fullPrompt,
      status,
      ...(status === 'done' && responseText ? { finalReport: responseText } : {}),
      messages: ctx.buildMessagesFromTurns([turn]),
    })
    return true
  }

  return false
}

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

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function parseJsonRecord(result: ToolResultPart | undefined): Record<string, unknown> | undefined {
  if (!result) return undefined
  const trimmed = result.text.trim()
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      const record = asRecord(parsed)
      if (record) return record
    } catch {
      // Fall through to structured details if text is not valid JSON.
    }
  }
  return asRecord(result.details)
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
  'antigravity_subagent',
  'start_subagent',
])

export function isNativeSpecialistTool(name: string): boolean {
  return NATIVE_SPECIALIST_TOOLS.has(normalizeNativeToolName(name))
}

function deriveDelegatedAgentName(
  args: Record<string, unknown> | undefined,
  parsed: Record<string, unknown> | undefined,
): string {
  const explicitRole = nonEmptyString(parsed?.role) ?? nonEmptyString(args?.role)
  if (explicitRole) return explicitRole

  const hints = [
    nonEmptyString(parsed?.engine),
    nonEmptyString(parsed?.provider),
    nonEmptyString(parsed?.model),
    nonEmptyString(args?.provider),
    nonEmptyString(args?.model),
  ]
    .filter((value): value is string => Boolean(value))
    .map((value) => value.toLowerCase())

  for (const hint of hints) {
    if (hint === 'antigravity' || hint.startsWith('antigravity/') || hint.includes('gemini')) return 'Antigravity'
    if (hint === 'codex' || hint.startsWith('codex/') || hint.includes('codex') || hint.includes('gpt-')) return 'Codex'
  }
  return 'Sub-agent'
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

  const report = nonEmptyString(item.report)
  const errorText = nonEmptyString(item.error)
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
    const parsed = parseJsonRecord(finalResult)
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
    const parsed = parseJsonRecord(finalResult)
    const fallbackTaskId = nonEmptyString(args?.taskId) ?? nonEmptyString(args?.id)
    const settledList = Array.isArray(parsed?.settled) ? parsed.settled : undefined
    const stillRunningList = Array.isArray(parsed?.stillRunning) ? parsed.stillRunning : undefined
    const tasksList = Array.isArray(parsed?.tasks) ? parsed.tasks : undefined

    if (settledList || stillRunningList || tasksList) {
      for (const item of settledList ?? []) {
        const rec = asRecord(item)
        if (rec) applyNativeTaskUpdate(ctx, rec, undefined, false)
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
        if (rec) applyNativeTaskUpdate(ctx, rec, undefined, false)
      }
    } else if (parsed || fallbackTaskId) {
      applyNativeTaskUpdate(ctx, parsed ?? {}, fallbackTaskId, Boolean(finalResult.isError))
    }
    return true
  }

  if (toolName === 'apex_task_cancel') {
    const result = ctx.getPairedResult(index, false)
    const parsed = parseJsonRecord(result)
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

  if (toolName === 'collab_agent' || toolName === 'spawn_agent') {
    const result = ctx.getPairedResult(index, true)
    const finalResult = result && !result.streaming ? result : undefined
    const agent =
      nonEmptyString(args?.role) ??
      nonEmptyString(args?.agent) ??
      nonEmptyString(args?.nickname) ??
      'Codex sub-agent'
    const fullPrompt =
      nonEmptyString(args?.prompt) ??
      nonEmptyString(args?.task) ??
      nonEmptyString(args?.message) ??
      ''
    const rawPrompt = fullPrompt.replace(/\s+/g, ' ')
    const mission = rawPrompt.slice(0, 120) || 'Codex sub-agent'
    const model = nonEmptyString(args?.model)
    const status: SpecialistStatus = finalResult ? (finalResult.isError ? 'error' : 'done') : 'running'
    const responseText = nonEmptyString(finalResult?.text)
    const id = ctx.uniqueId(part.id ?? `codex-subagent-${ctx.specialists.length + 1}`)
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

  if (toolName === 'antigravity_subagent' || toolName === 'start_subagent') {
    const result = ctx.getPairedResult(index, true)
    const finalResult = result && !result.streaming ? result : undefined
    const agent =
      nonEmptyString(args?.role) ??
      nonEmptyString(args?.subagent_type) ??
      nonEmptyString(args?.agent_type) ??
      nonEmptyString(args?.subagent) ??
      nonEmptyString(args?.title) ??
      'Antigravity sub-agent'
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

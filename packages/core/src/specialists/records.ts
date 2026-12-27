import type { MessagePart, SpecialistActivity, TranscriptMessage } from '../types/api'
import {
  applySpecialistTransition,
  isLiveSpecialist,
  parseGenerationNumber,
  specialistLifecycleEvent,
  specialistOutcomeState,
  specialistStepStatus,
  uiRequestsEvent,
  workerDetails,
  type SpecialistStatus,
} from './status'
import type { SpecialistEvent } from './machine'
import {
  extractCodemodeHandleResult,
  extractCodemodeStartReceipts,
  extractStaticToolCalls,
  missionsMatch,
  normalizeMission,
  pairToolCalls,
  parentCallId,
  type CodemodeStartReceipt,
  type ToolResultPart,
} from './tool-calls'
import { handleNativeSubagentToolCall } from './native-records'

export { extractStaticToolCalls, pairToolCalls, type ToolResultPart } from './tool-calls'
export { cleanDelegatedRole, isNativeSpecialistTool, normalizeNativeToolName, parseNativeToolResultJson } from './native-records'

export interface PiSpecialistSummary extends SpecialistActivity {
  /** Stable UI key. Recycled RPC handles get distinct keys. */
  id: string
  /** RPC handle as reported by the worker receipts, not a UI key. */
  taskId?: string
  instanceId?: string
  launchCallId?: string
  agent: string
  mission: string
  status: SpecialistStatus
  generation?: number
  activity?: string
  model?: string
  thinking?: string
}

export interface PiSpecialistSession extends PiSpecialistSummary {
  prompt: string
  cwd?: string
  sessionFile?: string
  turns?: number
  maxTurns?: number
  killReason?: string
  finalReport?: string
  messages: TranscriptMessage[]
}

export interface SpecialistTurnDraft {
  id: string
  prompt: string
  label?: string
  activities: MessagePart[]
  responseText?: string
  isError?: boolean
  streaming?: boolean
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined
}

function parseActivityArgs(summary: unknown): unknown {
  if (typeof summary !== 'string') return summary
  const trimmed = summary.trim()
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      return JSON.parse(trimmed)
    } catch {
      return { summary: trimmed }
    }
  }
  return { command: trimmed }
}

function activityPartsFromDetails(rawActivities: unknown): { parts: MessagePart[]; runningLabel?: string } {
  if (!Array.isArray(rawActivities)) return { parts: [] }
  const parts: MessagePart[] = []
  let runningLabel: string | undefined
  for (let i = 0; i < rawActivities.length; i += 1) {
    const item = asRecord(rawActivities[i])
    if (!item || typeof item.tool !== 'string' || !item.tool.trim()) continue
    const tool = item.tool.trim()
    const id = typeof item.id === 'string' && item.id ? item.id : `spec-act-${i + 1}`
    const summaryText = typeof item.summary === 'string' ? item.summary : typeof item.args === 'string' ? item.args : ''
    const status = typeof item.status === 'string' ? item.status : 'completed'
    const duration = typeof item.duration === 'number' && Number.isFinite(item.duration) ? item.duration : undefined
    if (status === 'running') {
      runningLabel = summaryText ? `${tool}: ${summaryText}`.slice(0, 80) : tool
    }
    parts.push({
      type: 'toolCall',
      id,
      name: tool,
      args: asRecord(item.args) ?? parseActivityArgs(summaryText),
    })
    parts.push({
      type: 'toolResult',
      name: tool,
      text: duration !== undefined ? `${summaryText}${summaryText ? '\n\n' : ''}Duration: ${duration}ms` : summaryText,
      isError: status === 'error',
      streaming: status === 'running',
    })
  }
  return { parts, runningLabel }
}

function extractSettledResultBody(text: string): string | undefined {
  const marker = /^---\s*result(?:\s*\([^)]*\))?\s*---\r?\n([\s\S]*)$/m.exec(text)
  if (!marker) return undefined
  const body = marker[1]?.trim()
  return body && body !== '(empty)' ? body : undefined
}

function buildMessagesFromTurns(turns: SpecialistTurnDraft[]): TranscriptMessage[] {
  const out: TranscriptMessage[] = []
  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i]!
    if (turn.prompt) {
      out.push({
        id: `${turn.id}-user`,
        role: 'user',
        parts: [{ type: 'text', text: turn.label ? `**[${turn.label}]**\n\n${turn.prompt}` : turn.prompt }],
      })
    }
    const assistantParts: MessagePart[] = [...turn.activities]
    if (turn.responseText) {
      assistantParts.push({ type: 'text', text: turn.responseText })
    }
    if (assistantParts.length > 0 || turn.streaming) {
      out.push({
        id: `${turn.id}-assistant`,
        role: 'assistant',
        streaming: turn.streaming,
        parts: assistantParts,
      })
    }
  }
  return out
}

const CODEMODE_TASK_TOOLS = new Set(['task_close', 'task_abort', 'task_wait'])
const SETTLED_TEXT_HEADER = /^(?:Async RPC worker|\d+ async RPC workers) settled:/im

export function extractPiSpecialistSessions(messages: TranscriptMessage[]): PiSpecialistSession[] {
  return parseSpecialistRecords(messages.flatMap((message) => message.parts))
}

/** The one replay of task_* receipts; every specialist view reads its status from here. */
export function parseSpecialistRecords(flatParts: MessagePart[]): PiSpecialistSession[] {
  const specialists: PiSpecialistSession[] = []
  const turnsBySpecId = new Map<string, SpecialistTurnDraft[]>()
  const workerByHandle = new Map<string, PiSpecialistSession>()
  const workerByInstance = new Map<string, PiSpecialistSession>()
  const nativeByTaskId = new Map<string, PiSpecialistSession>()
  const unboundStarts: PiSpecialistSession[] = []
  const codemodeStartReceipts = new Map<string, CodemodeStartReceipt[]>()
  const codemodeTaskOutputs = new Map<string, string>()
  const usedIds = new Set<string>()
  const pairedResults = pairToolCalls(flatParts)

  const uniqueId = (base: string): string => {
    let id = base
    for (let ordinal = 2; usedIds.has(id); ordinal += 1) id = `${base}#${ordinal}`
    usedIds.add(id)
    return id
  }

  const applyState = (target: PiSpecialistSession, events: readonly SpecialistEvent[]) => {
    const next = applySpecialistTransition({ status: target.status, generation: target.generation }, events)
    target.status = next.status
    if (next.generation !== undefined) target.generation = next.generation
  }

  const applyOutcome = (target: PiSpecialistSession, tool: string, result: ToolResultPart, startsGeneration = false) => {
    const next = specialistOutcomeState({
      previous: target.status,
      generation: target.generation,
      tool,
      result,
      startsGeneration,
    })
    target.status = next.status
    if (next.generation !== undefined) target.generation = next.generation
  }

  const currentWorker = (handle: string, worker?: Record<string, unknown>): PiSpecialistSession | undefined => {
    const target = workerByHandle.get(handle)
    if (!target || (typeof worker?.id === 'string' && worker.id !== handle)) return undefined
    const instanceId = worker?.instanceId
    if (typeof instanceId === 'string' && instanceId) {
      const known = workerByInstance.get(instanceId)
      if ((target.instanceId && target.instanceId !== instanceId) || (known && known !== target)) return undefined
    }
    return target
  }

  const rememberInstance = (target: PiSpecialistSession, instanceId: unknown) => {
    if (typeof instanceId !== 'string' || !instanceId) return
    target.instanceId = instanceId
    if (target.taskId && workerByHandle.get(target.taskId) === target) workerByInstance.set(instanceId, target)
  }

  const getPairedResult = (index: number, includeStreaming: boolean): ToolResultPart | undefined => {
    const result = pairedResults.get(index)
    if (!result) return undefined
    if (result.streaming && !includeStreaming) return undefined
    return result
  }

  const applyWorkerDetails = (target: PiSpecialistSession, details: Record<string, unknown> | undefined) => {
    const worker = asRecord(details?.worker) ?? details
    const closeInfo = asRecord(details?.close)
    if (typeof closeInfo?.sessionFile === 'string' && closeInfo.sessionFile) {
      target.sessionFile = closeInfo.sessionFile
    }
    if (!worker) return
    if (typeof worker.cwd === 'string') target.cwd = worker.cwd
    applyState(target, uiRequestsEvent(worker))
    rememberInstance(target, worker.instanceId)
    if (typeof worker.sessionFile === 'string' && worker.sessionFile) target.sessionFile = worker.sessionFile
    if (typeof worker.model === 'string' && worker.model) target.model = worker.model
    if (typeof worker.thinking === 'string' && worker.thinking) target.thinking = worker.thinking
    if (typeof worker.turns === 'number') target.turns = worker.turns
    if (typeof worker.maxTurns === 'number' && worker.maxTurns <= 100_000) target.maxTurns = worker.maxTurns
    if (typeof worker.generation === 'number' && (target.generation === undefined || worker.generation > target.generation)) {
      target.generation = worker.generation
    }
    if (typeof worker.killReason === 'string' && worker.killReason) target.killReason = worker.killReason
  }

  const syncTurnState = (target: PiSpecialistSession) => {
    if (!isLiveSpecialist(target.status)) delete target.activity
    const turns = turnsBySpecId.get(target.id)
    const currentTurn = turns?.at(-1)
    if (currentTurn) {
      currentTurn.streaming = isLiveSpecialist(target.status)
      currentTurn.isError = target.status === 'error'
      target.messages = buildMessagesFromTurns(turns!)
    }
  }

  const retireHandle = (handle: string) => {
    const target = workerByHandle.get(handle)
    if (!target) return
    workerByHandle.delete(handle)
    applyState(target, [{ type: 'CLOSED' }])
    syncTurnState(target)
  }

  const bindHandle = (handle: string, target: PiSpecialistSession) => {
    if (workerByHandle.get(handle) !== target) retireHandle(handle)
    if (target.taskId && target.taskId !== handle && workerByHandle.get(target.taskId) === target) workerByHandle.delete(target.taskId)
    target.taskId = handle
    workerByHandle.set(handle, target)
    const unboundIndex = unboundStarts.indexOf(target)
    if (unboundIndex >= 0) unboundStarts.splice(unboundIndex, 1)
  }

  const claimUnboundWorker = (
    handle: string,
    hint?: { agent?: string; mission?: string; instanceId?: string },
  ): PiSpecialistSession | undefined => {
    if (workerByHandle.has(handle)) return undefined
    const liveUnbound = unboundStarts.filter((spec) => !spec.taskId && isLiveSpecialist(spec.status))
    if (!liveUnbound.length) return undefined
    const candidates = hint?.agent ? liveUnbound.filter((spec) => spec.agent === hint.agent) : liveUnbound
    if (!candidates.length) return undefined
    const hintMission = normalizeMission(hint?.mission)
    let matched: PiSpecialistSession | undefined
    if (hintMission) {
      matched = candidates.find((spec) => missionsMatch(normalizeMission(spec.mission), hintMission))
    }
    if (!matched) {
      if (hint?.agent) matched = candidates[0]
      else if (candidates.length === 1) matched = candidates[0]
    }
    if (!matched) return undefined
    bindHandle(handle, matched)
    rememberInstance(matched, hint?.instanceId)
    return matched
  }

  const resolveWorker = (
    handle: string,
    worker?: Record<string, unknown>,
    hint?: { agent?: string; mission?: string; instanceId?: string },
  ): PiSpecialistSession | undefined =>
    currentWorker(handle, worker) ?? claimUnboundWorker(handle, {
      agent: hint?.agent ?? (typeof worker?.agent === 'string' ? worker.agent : undefined),
      mission: hint?.mission ?? (typeof worker?.mission === 'string' ? worker.mission : undefined),
      instanceId: hint?.instanceId ?? (typeof worker?.instanceId === 'string' ? worker.instanceId : undefined),
    })

  const applyControlResult = (target: PiSpecialistSession, toolName: string, result: ToolResultPart) => {
    if (result.completedAt) target.lastActivityAt = result.completedAt
    const details = asRecord(result.details)
    const workerView = asRecord(details?.worker)
    applyWorkerDetails(target, details)
    const sessionFileMatch = /^session_file:\s*(.+)$/m.exec(result.text)?.[1]?.trim()
    if (sessionFileMatch) target.sessionFile = sessionFileMatch
    const killReason = /^kill_reason:[ \t]*(.+)$/m.exec(result.text)?.[1]?.trim()
    if (killReason) target.killReason = killReason

    applyOutcome(target, toolName, result)
    const rawActivity = isLiveSpecialist(target.status)
      ? /^(?:activity|running):[ \t]*(.+)$/m
          .exec(result.text)?.[1]
          ?.trim()
          .replace(/^running\s+/i, '')
      : undefined
    if (rawActivity && rawActivity !== '(none)') target.activity = rawActivity.slice(0, 80)
    else delete target.activity

    const turns = turnsBySpecId.get(target.id)
    const currentTurn = turns?.at(-1)
    if (currentTurn) {
      const { parts: detailActivities, runningLabel } = activityPartsFromDetails(workerView?.activities)
      if (detailActivities.length > 0) {
        currentTurn.activities = detailActivities
      } else if (target.activity) {
        const colon = target.activity.indexOf(':')
        const activityTool = colon > 0 ? target.activity.slice(0, colon).trim() : 'tool'
        const toolSummary = colon > 0 ? target.activity.slice(colon + 1).trim() : target.activity
        currentTurn.activities = [
          { type: 'toolCall', id: `${target.id}-live-tool`, name: activityTool, args: { command: toolSummary } },
          { type: 'toolResult', name: activityTool, text: toolSummary, streaming: true },
        ]
      }
      if (isLiveSpecialist(target.status) && runningLabel && !target.activity) {
        target.activity = runningLabel
      }
      const settledBody = typeof details?.finalReport === 'string' ? details.finalReport.trim() : extractSettledResultBody(result.text)
      if (target.status === 'done' && settledBody && (toolName === 'task_wait' || !target.finalReport)) target.finalReport = settledBody
      const latestText = typeof workerView?.latestText === 'string' && workerView.latestText.trim() ? workerView.latestText.trim() : undefined
      if (target.finalReport) currentTurn.responseText = target.finalReport
      else if (settledBody) currentTurn.responseText = settledBody
      else if (latestText) currentTurn.responseText = latestText
      currentTurn.streaming = isLiveSpecialist(target.status)
      currentTurn.isError = target.status === 'error'
      target.messages = buildMessagesFromTurns(turns!)
    }
  }

  const applyAsyncSettlement = (text: string, details?: unknown) => {
    const handled = new Set<string>()
    const rawWorkers = Array.isArray(asRecord(details)?.workers) ? (asRecord(details)!.workers as unknown[]) : []
    for (const item of rawWorkers) {
      const w = asRecord(item)
      if (!w || typeof w.id !== 'string' || !w.id) continue
      const agent = typeof w.agent === 'string' ? w.agent : undefined
      const target = resolveWorker(w.id, w, { agent })
      if (!target) continue
      if (agent && agent !== target.agent) continue
      const gen = parseGenerationNumber(w.generation)
      const event = specialistLifecycleEvent(w.lifecycle, gen)
      if (!event) continue
      applyState(target, [event])
      if (typeof w.turns === 'number') target.turns = w.turns
      if (typeof w.killReason === 'string' && w.killReason) target.killReason = w.killReason
      syncTurnState(target)
      handled.add(w.id)
    }

    const pattern = /^(task_\d+):\s*(settled|failed|aborted)\b(.*)$/gm
    let match: RegExpExecArray | null
    while ((match = pattern.exec(text)) !== null) {
      const handle = match[1]!
      if (handled.has(handle)) continue
      const tail = match[3] ?? ''
      const agent = /\bagent=(\S+)/.exec(tail)?.[1]
      const gen = parseGenerationNumber(/\bgen=(\d+)\b/.exec(tail)?.[1] ? Number(/\bgen=(\d+)\b/.exec(tail)![1]) : undefined)
      const target = resolveWorker(handle, undefined, { agent })
      if (!target) continue
      if (agent && agent !== target.agent) continue
      const word = match[2]!
      const eventType = word === 'settled' ? 'SETTLED' : word === 'failed' ? 'FAILED' : 'ABORTED'
      applyState(target, [{ type: eventType, generation: gen }])
      syncTurnState(target)
    }
  }

  const nativeCtx = {
    specialists,
    turnsBySpecId,
    nativeByTaskId,
    uniqueId,
    getPairedResult,
    buildMessagesFromTurns,
  }

  for (let index = 0; index < flatParts.length; index += 1) {
    const part = flatParts[index]!
    if (part.type === 'toolResult' && (part.name === 'Async Task Settled' || part.name === 'async-task-settled')) {
      applyAsyncSettlement(part.text, part.details)
      continue
    }
    if (part.type === 'text' && SETTLED_TEXT_HEADER.test(part.text)) {
      applyAsyncSettlement(part.text)
      continue
    }
    if (part.type !== 'toolCall') continue
    const firstNew = specialists.length
    const args = asRecord(part.args)
    if (part.name === 'task' && typeof args?.agent === 'string') {
      const result = getPairedResult(index, true)
      const finalResult = result && !result.streaming ? result : undefined
      const details = asRecord(result?.details)
      const { parts: activityParts, runningLabel } = activityPartsFromDetails(details?.activities)
      const status: PiSpecialistSession['status'] = finalResult ? (finalResult.isError ? 'error' : 'done') : 'running'
      const fullPrompt = typeof args.prompt === 'string' ? args.prompt.trim() : ''
      const rawPrompt = fullPrompt.replace(/\s+/g, ' ')
      const responseText = typeof details?.finalReport === 'string' && details.finalReport.trim() ? details.finalReport.trim() : finalResult?.text?.trim() || undefined
      const id = uniqueId(part.id ?? `task-${specialists.length + 1}`)
      const turn: SpecialistTurnDraft = {
        id,
        prompt: fullPrompt,
        activities: activityParts,
        responseText,
        isError: status === 'error',
        streaming: status === 'running',
      }
      const entry: PiSpecialistSession = {
        id,
        agent: args.agent,
        mission: rawPrompt.slice(0, 120),
        prompt: fullPrompt,
        cwd: typeof args.cwd === 'string' ? args.cwd : undefined,
        status,
        ...(status === 'running' && runningLabel ? { activity: runningLabel } : {}),
        ...(status === 'error' && responseText ? { activity: responseText.slice(0, 500) } : {}),
        ...(typeof details?.instanceId === 'string' && details.instanceId ? { instanceId: details.instanceId } : {}),
        ...(typeof details?.sessionFile === 'string' && details.sessionFile ? { sessionFile: details.sessionFile } : {}),
        ...(typeof details?.model === 'string' ? { model: details.model } : {}),
        ...(typeof details?.thinking === 'string' ? { thinking: details.thinking } : {}),
        ...(typeof details?.turns === 'number' ? { turns: details.turns } : {}),
        ...(typeof details?.maxTurns === 'number' && details.maxTurns <= 100_000 ? { maxTurns: details.maxTurns } : {}),
        ...(typeof details?.killReason === 'string' ? { killReason: details.killReason } : {}),
        finalReport: finalResult ? responseText : undefined,
        messages: buildMessagesFromTurns([turn]),
      }
      specialists.push(entry)
    } else if (part.name === 'task_chain' && Array.isArray(args?.steps)) {
      const result = getPairedResult(index, true)
      const finalResult = result && !result.streaming ? result : undefined
      const details = asRecord(result?.details)
      const detailSteps = Array.isArray(details?.steps) ? details.steps : []
      const baseId = part.id ?? `chain-${specialists.length + 1}`
      const anyStepFailed = typeof finalResult?.text === 'string' && /^step\s+\d+\s+(?:failed|aborted|timeout)\b/m.test(finalResult.text)
      const finalBody = typeof finalResult?.text === 'string' ? (extractSettledResultBody(finalResult.text) ?? finalResult.text) : undefined
      let failedEarlier = false
      for (let stepIndex = 0; stepIndex < args.steps.length; stepIndex += 1) {
        const step = asRecord(args.steps[stepIndex])
        if (!step || typeof step.agent !== 'string' || !step.agent.trim()) continue
        const stepDetail = asRecord(detailSteps[stepIndex])
        const { parts: stepActivities, runningLabel } = activityPartsFromDetails(stepDetail?.activities)
        const fullPrompt = typeof step.prompt === 'string' ? step.prompt.trim() : ''
        const rawPrompt = fullPrompt.replace(/\s+/g, ' ')
        let status: PiSpecialistSession['status'] = 'running'
        const stepStatus = specialistStepStatus(workerDetails(stepDetail)?.status)
        if (stepStatus) {
          status = stepStatus
          if (status === 'error' || status === 'stopped') failedEarlier = true
        } else if (finalResult) {
          const stepNumber = stepIndex + 1
          const stepOk = new RegExp(`^step\\s+${stepNumber}\\s+ok\\b`, 'm').test(finalResult.text)
          const stepBad = new RegExp(`^step\\s+${stepNumber}\\s+(?:failed|aborted|timeout)\\b`, 'm').test(finalResult.text)
          if (stepOk) status = 'done'
          else if (stepBad || failedEarlier || anyStepFailed) {
            status = 'error'
            failedEarlier = true
          } else {
            status = finalResult.isError ? 'error' : 'done'
          }
        }
        const id = uniqueId(`${baseId}-step-${stepIndex + 1}`)
        const isLastStep = stepIndex === args.steps.length - 1 || status === 'error'
        const stepReport = typeof stepDetail?.report === 'string' && stepDetail.report.trim() ? stepDetail.report.trim() : finalResult && isLastStep ? finalBody : undefined
        const turn: SpecialistTurnDraft = {
          id,
          prompt: fullPrompt,
          activities: stepActivities,
          responseText: stepReport,
          isError: status === 'error',
          streaming: status === 'running',
        }
        const entry: PiSpecialistSession = {
          id,
          agent: step.agent.trim(),
          mission: rawPrompt.slice(0, 120),
          prompt: fullPrompt,
          status,
          ...(status === 'running' && runningLabel ? { activity: runningLabel } : {}),
          finalReport: status === 'done' ? stepReport : undefined,
          messages: buildMessagesFromTurns([turn]),
        }
        applyWorkerDetails(entry, stepDetail)
        specialists.push(entry)
      }
    } else if (part.name === 'task_start' && typeof args?.agent === 'string') {
      const result = getPairedResult(index, false)
      const details = asRecord(result?.details)
      const workerView = workerDetails(details)
      const fullPrompt = typeof args.prompt === 'string' ? args.prompt.trim() : ''
      const rawPrompt = fullPrompt.replace(/\s+/g, ' ')
      const match = result ? /\b(started|reused)\s+(task_\d+)\b/i.exec(result.text) : null
      let verb = match?.[1]?.toLowerCase()
      let reportedHandle = (typeof workerView?.id === 'string' && workerView.id) || match?.[2]
      if (!reportedHandle && !result?.isError) {
        const parent = parentCallId(part.id)
        const pendingReceipts = parent ? codemodeStartReceipts.get(parent) : undefined
        if (pendingReceipts?.length) {
          const matchedIndex = pendingReceipts.findIndex((receipt) => !receipt.agent || receipt.agent === args.agent)
          if (matchedIndex >= 0) {
            const receipt = pendingReceipts.splice(matchedIndex, 1)[0]!
            reportedHandle = receipt.handle
            verb = receipt.verb
          }
        }
      }
      const handle = result?.isError ? undefined : reportedHandle
      const instanceId = typeof workerView?.instanceId === 'string' && workerView.instanceId ? workerView.instanceId : undefined
      const startGen = parseGenerationNumber(workerView?.generation) ?? (result ? parseGenerationNumber(result.text) : undefined)
      const { parts: activityParts, runningLabel } = activityPartsFromDetails(workerView?.activities)
      const known = instanceId ? workerByInstance.get(instanceId) : undefined
      // A receipt with the same instance is a continuation. A legacy `started` receipt means a fresh worker.
      const current = handle && verb !== 'started' ? currentWorker(handle, workerView) : undefined
      const existing = handle ? known ?? current : undefined
      if (existing && handle) {
        bindHandle(handle, existing)
        existing.agent = args.agent
        if (typeof args.cwd === 'string') existing.cwd = args.cwd
        if (rawPrompt) existing.mission = rawPrompt.slice(0, 120)
        if (fullPrompt) existing.prompt = fullPrompt
        applyState(existing, [{ type: 'NEW_GENERATION', generation: startGen }])
        delete existing.killReason
        delete existing.finalReport
        delete existing.activity
        applyWorkerDetails(existing, details)
        const turns = turnsBySpecId.get(existing.id) ?? []
        turns.push({
          id: `${existing.id}-gen-${turns.length + 1}`,
          prompt: fullPrompt,
          activities: activityParts,
          streaming: isLiveSpecialist(existing.status),
          isError: existing.status === 'error',
        })
        turnsBySpecId.set(existing.id, turns)
        existing.messages = buildMessagesFromTurns(turns)
      } else {
        const id = uniqueId((handle && instanceId ? `worker:${instanceId}` : part.id) ?? reportedHandle ?? `task-${specialists.length + 1}`)
        const turns: SpecialistTurnDraft[] = [
          {
            id: `${id}-gen-1`,
            prompt: fullPrompt,
            activities: activityParts,
            streaming: !result?.isError,
            isError: Boolean(result?.isError),
          },
        ]
        turnsBySpecId.set(id, turns)
        const entry: PiSpecialistSession = {
          id,
          ...(reportedHandle ? { taskId: reportedHandle } : {}),
          ...(part.id ? { launchCallId: part.id } : {}),
          agent: args.agent,
          mission: rawPrompt.slice(0, 120),
          prompt: fullPrompt,
          cwd: typeof args.cwd === 'string' ? args.cwd : undefined,
          status: result?.isError ? 'error' : 'running',
          ...(result?.isError && result.text ? { activity: result.text.slice(0, 500) } : {}),
          ...(startGen !== undefined && !result?.isError ? { generation: startGen } : {}),
          ...(runningLabel ? { activity: runningLabel } : {}),
          messages: buildMessagesFromTurns(turns),
        }
        if (handle) bindHandle(handle, entry)
        else if (!result?.isError) unboundStarts.push(entry)
        // Failed launches can report the worker they tried to reuse. Don't attach its transcript to the failure.
        if (!result?.isError) applyWorkerDetails(entry, details)
        specialists.push(entry)
      }
    } else if (part.name === 'task_send' && typeof args?.id === 'string') {
      const result = getPairedResult(index, false)
      const details = asRecord(result?.details)
      const workerView = workerDetails(details)
      const target = resolveWorker(args.id, workerView)
      if (!target) continue
      if (result?.isError) {
        applyOutcome(target, part.name, result, false)
        syncTurnState(target)
        continue
      }
      applyWorkerDetails(target, details)
      const fullMessage = typeof args.message === 'string' ? args.message.trim() : ''
      const rawMessage = fullMessage.replace(/\s+/g, ' ')
      // task_send requires mode; only a new prompt starts a generation.
      const mode = typeof args.mode === 'string' ? args.mode : undefined
      if (rawMessage && (mode === 'prompt' || !target.mission)) {
        target.mission = rawMessage.slice(0, 120)
        target.prompt = fullMessage
      }
      if (result) applyOutcome(target, part.name, result, mode === 'prompt')
      else if (mode === 'prompt') applyState(target, [{ type: 'NEW_GENERATION' }])
      if (!isLiveSpecialist(target.status) || mode === 'prompt') delete target.activity
      if (isLiveSpecialist(target.status) && mode === 'prompt') {
        delete target.killReason
        delete target.finalReport
      }
      if (fullMessage) {
        const turns = turnsBySpecId.get(target.id) ?? []
        turns.push({
          id: `${target.id}-send-${turns.length + 1}`,
          prompt: fullMessage,
          label: mode === 'prompt' ? undefined : mode,
          activities: [],
          streaming: isLiveSpecialist(target.status),
        })
        turnsBySpecId.set(target.id, turns)
        target.messages = buildMessagesFromTurns(turns)
      }
    } else if ((part.name === 'task_wait' || part.name === 'task_status' || part.name === 'task_close' || part.name === 'task_abort') && typeof args?.id === 'string') {
      const result = getPairedResult(index, part.name === 'task_wait' || part.name === 'task_status')
      if (!result) continue
      const workerView = workerDetails(result.details)
      const textAgent = /\bagent[=:]\s*(\S+)/i.exec(result.text)?.[1]
      const textMission = /^mission:[ \t]*(.+)$/im.exec(result.text)?.[1]
      const target = resolveWorker(args.id, workerView, { agent: textAgent, mission: textMission })
      if (!target) continue
      let effectiveResult = result
      if (!result.text && !result.details && !result.isError) {
        const parent = parentCallId(part.id)
        const parentOutput = parent ? codemodeTaskOutputs.get(parent) : undefined
        const extracted = parentOutput ? extractCodemodeHandleResult(parentOutput, args.id) : undefined
        if (extracted) effectiveResult = extracted
      }
      applyControlResult(target, part.name, effectiveResult)
    } else if (part.name === 'task_wait' && Array.isArray(args?.ids)) {
      const result = getPairedResult(index, true)
      if (!result) continue
      const workerView = workerDetails(result.details)
      const primaryId = (typeof workerView?.id === 'string' && workerView.id) || /^(task_\d+)\s+(?:already\s+)?settled\b/im.exec(result.text)?.[1] || /^(task_\d+)\b/m.exec(result.text)?.[1]
      if (primaryId) {
        const target = resolveWorker(primaryId, workerView)
        if (workerByHandle.has(primaryId) && !target) continue
        if (target) applyControlResult(target, 'task_wait', result)
      }
      const othersLine = /^others:[ \t]*(.+)$/im.exec(result.text)?.[1]
      if (othersLine) {
        const otherPattern = /\b(task_\d+)\s+(settled|running|starting|retrying|failed|aborted|closed)\b/gi
        let m: RegExpExecArray | null
        while ((m = otherPattern.exec(othersLine)) !== null) {
          const otherId = m[1]!
          if (otherId === primaryId) continue
          const other = resolveWorker(otherId)
          if (!other) continue
          applyOutcome(other, 'task_wait', { type: 'toolResult', name: 'task_wait', text: `lifecycle: ${m[2]!.toLowerCase()}` })
          syncTurnState(other)
        }
      }
    } else if (part.name === 'task_rebind') {
      const result = getPairedResult(index, false)
      if (!result || result.isError) continue
      for (const [, handle, instanceId] of result.text.matchAll(/^rebound (task_\d+) instance=(\S+)/gm)) {
        if (!handle || !instanceId) continue
        const target = workerByInstance.get(instanceId)
        if (target) bindHandle(handle, target)
        else retireHandle(handle)
      }
    } else if (part.name === 'task_list') {
      const result = getPairedResult(index, false)
      if (!result || result.isError) continue
      const details = asRecord(result.details)
      const listObj = asRecord(details?.list)
      const rawWorkers = Array.isArray(listObj?.workers) ? listObj.workers : Array.isArray(details?.workers) ? details.workers : []
      const rowPattern = /^(task_\d+)\s+(?:lifecycle=)?(settled|running|starting|retrying|failed|aborted|closed)\b(.*)$/gim
      const rowHints = new Map<string, { agent?: string; mission?: string; lifecycle: string; generation?: number }>()
      let rowMatch: RegExpExecArray | null
      while ((rowMatch = rowPattern.exec(result.text)) !== null) {
        const handle = rowMatch[1]!
        const rowTail = rowMatch[3] ?? ''
        const rowAgent = /\bagent=(\S+)/.exec(rowTail)?.[1]
        const rowGenMatch = /\bgen=(\d+)\b/.exec(rowTail)?.[1]
        const rowGen = rowGenMatch ? parseGenerationNumber(Number(rowGenMatch)) : undefined
        const rowMission = /\blast=\S+[ \t]+(.+)$/.exec(rowTail)?.[1]?.trim()
        rowHints.set(handle, { agent: rowAgent, mission: rowMission, lifecycle: rowMatch[2]!, generation: rowGen })
      }
      const listedHandles = new Set<string>()
      for (const item of rawWorkers) {
        const w = asRecord(item)
        if (!w || typeof w.id !== 'string' || !w.id) continue
        listedHandles.add(w.id)
        const rowHint = rowHints.get(w.id)
        const target = resolveWorker(w.id, w, { agent: rowHint?.agent, mission: rowHint?.mission })
        if (!target) {
          // A snapshot can show that the handle now belongs to an unrecorded worker.
          retireHandle(w.id)
          continue
        }
        if (typeof w.lifecycle !== 'string') continue
        rememberInstance(target, w.instanceId)
        applyOutcome(target, 'task_list', {
          type: 'toolResult',
          name: 'task_list',
          text: `lifecycle: ${w.lifecycle}`,
          details: { worker: w },
        })
        syncTurnState(target)
      }
      // A complete list (including settled workers) proves absent handles are no longer bound.
      if (listObj?.includeSettled === true && Array.isArray(listObj.workers) && listObj.total === listedHandles.size && listedHandles.size === rawWorkers.length) {
        for (const handle of workerByHandle.keys()) {
          if (!listedHandles.has(handle)) retireHandle(handle)
        }
      }
      for (const [handle, row] of rowHints) {
        if (listedHandles.has(handle)) continue
        const target = resolveWorker(handle, undefined, { agent: row.agent, mission: row.mission })
        if (!target) continue
        applyOutcome(target, 'task_list', {
          type: 'toolResult',
          name: 'task_list',
          text: `lifecycle: ${row.lifecycle}${row.generation !== undefined ? `\ngeneration: ${row.generation}` : ''}`,
        })
        syncTurnState(target)
      }
    } else if (part.name === 'codemode') {
      const result = getPairedResult(index, false)
      if (result && part.id && result.text) {
        if (!result.isError) {
          const receipts = extractCodemodeStartReceipts(result.text)
          if (receipts.length) codemodeStartReceipts.set(part.id, receipts)
        }
        codemodeTaskOutputs.set(part.id, result.text)
      }
      if (result?.isError || typeof args?.code !== 'string') continue
      const staticCalls = extractStaticToolCalls(args.code, CODEMODE_TASK_TOOLS)
      for (const call of staticCalls) {
        const id = typeof call.args.id === 'string' ? call.args.id : undefined
        if (!id) continue
        const target = resolveWorker(id)
        if (!target) continue
        if (call.name === 'task_close' || call.name === 'task_abort') {
          applyControlResult(target, call.name, {
            type: 'toolResult',
            name: call.name,
            text: call.name === 'task_close' ? 'lifecycle: closed' : 'lifecycle: aborted',
          })
        } else if (call.name === 'task_wait' && result?.text && (/\blifecycle[:=]\s*[a-z_]+/i.test(result.text) || /\btask_\d+\s+(?:already\s+)?settled\b/im.test(result.text))) {
          applyControlResult(target, 'task_wait', {
            type: 'toolResult',
            name: 'task_wait',
            text: result.text,
          })
        }
      }
    } else {
      handleNativeSubagentToolCall(nativeCtx, part, index)
    }
    if (firstNew < specialists.length) {
      const at = pairedResults.get(index)?.completedAt ?? part.startedAt
      if (at) for (let i = firstNew; i < specialists.length; i++) specialists[i]!.lastActivityAt = at
    }
  }

  return specialists
}

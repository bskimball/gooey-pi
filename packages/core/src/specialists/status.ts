import type { MessagePart } from '../types/api'
import {
  applySpecialistTransition,
  isLiveSpecialist,
  type SpecialistEvent,
  type SpecialistState,
  type SpecialistStatus,
} from './machine'

export { applySpecialistTransition, isLiveSpecialist, type SpecialistState, type SpecialistStatus } from './machine'

type ToolResult = Extract<MessagePart, { type: 'toolResult' }>

export const specialistStatusLabel: Record<SpecialistStatus, string> = {
  running: 'Reported running', waiting: 'Waiting for input', done: 'Finished', error: 'Failed', stopped: 'Stopped', closed: 'Closed',
}

export function specialistStepStatus(status: unknown): SpecialistStatus | undefined {
  if (status === 'completed' || status === 'done' || status === 'ok') return 'done'
  if (status === 'failed' || status === 'error' || status === 'timeout') return 'error'
  if (status === 'aborted' || status === 'cancelled') return 'stopped'
  if (status === 'running' || status === 'starting' || status === 'retrying') return 'running'
  return undefined
}

export function workerDetails(details: unknown): Record<string, unknown> | undefined {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return undefined
  const record = details as Record<string, unknown>
  const worker = record.worker
  return worker && typeof worker === 'object' && !Array.isArray(worker) ? worker as Record<string, unknown> : record
}

export function specialistLifecycle(result: ToolResult): string | undefined {
  const worker = workerDetails(result.details)
  return typeof worker?.lifecycle === 'string' ? worker.lifecycle.toLowerCase()
    : /\blifecycle[:=]\s*([a-z_]+)\b/i.exec(result.text)?.[1]?.toLowerCase()
}

export function parseGenerationNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value
  if (typeof value === 'string') {
    const match = /\b(?:generation|gen)\s*[:=#]?\s*(\d+)\b/i.exec(value)
    if (match) {
      const parsed = Number(match[1])
      if (Number.isSafeInteger(parsed) && parsed > 0) return parsed
    }
  }
  return undefined
}

export function specialistGeneration(result: ToolResult): number | undefined {
  const worker = workerDetails(result.details)
  const fromWorker = parseGenerationNumber(worker?.generation)
  if (fromWorker !== undefined) return fromWorker
  if (result.details && typeof result.details === 'object' && !Array.isArray(result.details)) {
    const send = (result.details as Record<string, unknown>).send
    if (send && typeof send === 'object' && !Array.isArray(send)) {
      const fromSend = parseGenerationNumber((send as Record<string, unknown>).generation)
        ?? parseGenerationNumber((send as Record<string, unknown>).note)
      if (fromSend !== undefined) return fromSend
    }
  }
  return parseGenerationNumber(result.text)
}

export function specialistLifecycleEvent(lifecycle: unknown, generation?: number): SpecialistEvent | undefined {
  if (typeof lifecycle !== 'string') return undefined
  const normalized = lifecycle.toLowerCase()
  if (normalized === 'settled' || normalized === 'done' || normalized === 'completed') return { type: 'SETTLED', generation }
  if (normalized === 'failed' || normalized === 'error') return { type: 'FAILED', generation }
  if (normalized === 'aborted' || normalized === 'stopped' || normalized === 'cancelled') return { type: 'ABORTED', generation }
  if (normalized === 'closed') return { type: 'CLOSED', generation }
  if (normalized === 'waiting') return { type: 'UI_REQUESTS', waiting: true, generation }
  if (normalized === 'running' || normalized === 'starting' || normalized === 'retrying') return { type: 'RUNNING', generation }
  return undefined
}

/** The worker's pending UI dialogs, when the receipt reports them. */
export function uiRequestsEvent(details: unknown, generation?: number): SpecialistEvent[] {
  const worker = workerDetails(details)
  const requests = worker?.waiting_ui_requests
  return Array.isArray(requests)
    ? [{ type: 'UI_REQUESTS', waiting: requests.length > 0, generation: generation ?? parseGenerationNumber(worker?.generation) }]
    : []
}

function explicitTerminalFromText(text: string, generation?: number): SpecialistEvent | undefined {
  const header = text.split(/^---\s*result(?:\s*\([^)]*\))?\s*---/m, 1)[0] ?? text
  const match = /^task_\d+\s+(?:is\s+|already\s+)?(settled|failed|aborted|closed)\b/im.exec(header)
  return match ? specialistLifecycleEvent(match[1], generation) : undefined
}

/** Translates one task_* receipt into its outcome event. Lifecycle receipts describe the worker process; closing it does not establish a successful outcome. */
function outcomeEvent(tool: string, result: ToolResult, startsGeneration: boolean): SpecialistEvent | undefined {
  const lifecycle = specialistLifecycle(result)
  const generation = specialistGeneration(result)
  const running = lifecycle === 'running' || lifecycle === 'starting' || lifecycle === 'retrying'
  if (result.streaming) return running ? { type: 'RUNNING', generation } : undefined
  if (lifecycle === 'failed') return { type: 'FAILED', generation }
  if (lifecycle === 'aborted') return { type: 'ABORTED', generation }
  if (result.isError && ['task_send', 'task_status', 'task_close', 'task_abort'].includes(tool)) {
    if (lifecycle === 'settled') return { type: 'SETTLED', generation }
    if (lifecycle === 'closed') return { type: 'CLOSED', generation }
    return explicitTerminalFromText(result.text, generation)
  }
  const killReason = workerDetails(result.details)?.killReason || /^kill_reason:\s*\S+/m.test(result.text)
  if (result.isError || (killReason && !running && !startsGeneration)) return { type: 'FAILED', generation }
  if (tool === 'task_abort') return { type: 'ABORTED', generation }
  if (lifecycle === 'closed' || tool === 'task_close') return { type: 'CLOSED', generation }
  if (startsGeneration) return { type: 'NEW_GENERATION', generation }
  if (running) return { type: 'RUNNING', generation }
  if (lifecycle === 'settled') return { type: 'SETTLED', generation }
  const textTerminal = explicitTerminalFromText(result.text, generation)
  if (textTerminal) return textTerminal
  return undefined
}

export function specialistOutcomeState({ previous, generation, tool, result, startsGeneration = false }: {
  previous: SpecialistStatus
  generation?: number
  tool: string
  result?: ToolResult
  startsGeneration?: boolean
}): SpecialistState {
  if (!result) return { status: previous, ...(generation !== undefined ? { generation } : {}) }
  const outcome = outcomeEvent(tool, result, startsGeneration)
  const receiptGeneration = specialistGeneration(result)
  return applySpecialistTransition(
    { status: previous, generation },
    [...(outcome ? [outcome] : []), ...uiRequestsEvent(result.details, receiptGeneration)],
  )
}

export function specialistOutcome({ previous, generation, tool, result, startsGeneration = false }: {
  previous: SpecialistStatus
  generation?: number
  tool: string
  result?: ToolResult
  startsGeneration?: boolean
}): SpecialistStatus {
  return specialistOutcomeState({ previous, generation, tool, result, startsGeneration }).status
}

/**
 * Reconciles specialist entries (typically live transcript state) with fresher
 * observations (typically main-process disk + worker.json sidecar rosters)
 * through the same XState specialist machine.
 */
export function reconcileSpecialists<T extends {
  id: string
  instanceId?: string
  status: SpecialistStatus
  generation?: number
  activity?: string
}>(
  base: readonly T[],
  updates: readonly { id: string; instanceId?: string; status: SpecialistStatus; generation?: number }[] | undefined,
): T[] {
  if (!base.length || !updates?.length) return base as T[]
  const byId = new Map<string, { id: string; instanceId?: string; status: SpecialistStatus; generation?: number }>()
  const byInstance = new Map<string, { id: string; instanceId?: string; status: SpecialistStatus; generation?: number }>()
  for (const update of updates) {
    byId.set(update.id, update)
    if (update.instanceId) byInstance.set(update.instanceId, update)
  }
  let changed = false
  const next = base.map((entry) => {
    const match = byId.get(entry.id) ?? (entry.instanceId ? byInstance.get(entry.instanceId) : undefined)
    if (!match || match.status === entry.status) return entry
    const event = specialistLifecycleEvent(match.status, match.generation)
    if (!event) return entry
    const transitioned = applySpecialistTransition({ status: entry.status, generation: entry.generation }, [event])
    if (transitioned.status === entry.status && transitioned.generation === entry.generation) return entry
    changed = true
    const updated: T = {
      ...entry,
      status: transitioned.status,
      ...(transitioned.generation !== undefined ? { generation: transitioned.generation } : {}),
    }
    if (!isLiveSpecialist(updated.status) && 'activity' in updated) {
      delete updated.activity
    }
    return updated
  })
  return changed ? next : (base as T[])
}

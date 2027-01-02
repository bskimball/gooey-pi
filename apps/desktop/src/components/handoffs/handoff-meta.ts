import type { HandoffDestination, HandoffDraft, HandoffEndpoint, HandoffRecord, HandoffStatus, PromptDeliveryIntent } from '@/types/api'

export type HandoffTone = 'neutral' | 'accent' | 'warning' | 'success' | 'danger'
export type HandoffListFilter = 'all' | 'action' | 'active' | 'closed'

export const HANDOFF_FIELD_LIMITS = {
  assignment: 4000,
  context: 8000,
  deliverable: 2000,
  due: 100,
  sourceLabel: 200,
} as const

export type HandoffBriefField = keyof typeof HANDOFF_FIELD_LIMITS

export interface HandoffStatusMeta {
  label: string
  shortLabel: string
  description: string
  tone: HandoffTone
  needsAction: boolean
  inFlight: boolean
}

export const HANDOFF_STATUS_META: Record<HandoffStatus, HandoffStatusMeta> = {
  proposed: {
    label: 'Proposal awaiting review',
    shortLabel: 'Proposed',
    description: 'Drafted for review. Nothing has crossed the project boundary yet.',
    tone: 'accent',
    needsAction: true,
    inFlight: false,
  },
  sending: {
    label: 'Sending brief',
    shortLabel: 'Sending',
    description: 'Delivering the approved brief to the destination.',
    tone: 'accent',
    needsAction: false,
    inFlight: true,
  },
  queued: {
    label: 'Queued',
    shortLabel: 'Queued',
    description: 'Waiting to run after the destination finishes its current turn.',
    tone: 'neutral',
    needsAction: false,
    inFlight: true,
  },
  delivered: {
    label: 'Delivered',
    shortLabel: 'Delivered',
    description: 'Received by the destination session.',
    tone: 'accent',
    needsAction: false,
    inFlight: true,
  },
  working: {
    label: 'Working',
    shortLabel: 'Working',
    description: 'The destination session is actively working on this brief.',
    tone: 'accent',
    needsAction: false,
    inFlight: true,
  },
  needs_user: {
    label: 'Needs your input',
    shortLabel: 'Needs input',
    description: 'Waiting for a human decision at the destination. Resolve its prompt before sending new handoffs.',
    tone: 'warning',
    needsAction: true,
    inFlight: true,
  },
  ready: {
    label: 'Reply ready',
    shortLabel: 'Ready',
    description: 'A reply is ready to review and return to the source session.',
    tone: 'success',
    needsAction: true,
    inFlight: false,
  },
  closed: {
    label: 'Closed',
    shortLabel: 'Closed',
    description: 'Completed or dismissed.',
    tone: 'neutral',
    needsAction: false,
    inFlight: false,
  },
  failed: {
    label: 'Delivery failed',
    shortLabel: 'Failed',
    description: 'The handoff could not be delivered.',
    tone: 'danger',
    needsAction: true,
    inFlight: false,
  },
}

export interface DestinationGroup {
  key: string
  label: string
  kind: 'chief' | 'project'
  liveCount: number
  waitingCount: number
  savedCount: number
  hasVirtualChief: boolean
  items: HandoffDestination[]
}

const DESTINATION_STATUS_RANK: Record<HandoffDestination['status'], number> = {
  running: 0,
  idle: 1,
  saved: 2,
  waiting: 3,
}

export function isChiefEndpoint(endpoint: Pick<HandoffEndpoint, 'kind' | 'sessionId'>): boolean {
  return endpoint.kind === 'chief' || endpoint.sessionId === 'chief'
}

export function isVirtualChiefEndpoint(endpoint: Pick<HandoffEndpoint, 'kind' | 'sessionId'>): boolean {
  return endpoint.kind === 'chief' && endpoint.sessionId === 'chief'
}

export function isNewSessionEndpoint(endpoint: Pick<HandoffEndpoint, 'kind' | 'sessionId'>): boolean {
  return endpoint.kind === 'session' && endpoint.sessionId.startsWith('new:')
}

export function isLiveDestination(status: HandoffDestination['status']): boolean {
  return status !== 'saved'
}

export function isWaitingDestination(status: HandoffDestination['status']): boolean {
  return status === 'waiting'
}

export function willWakeDestination(status: HandoffDestination['status']): boolean {
  return status === 'idle' || status === 'saved'
}

export function resolveDestinationSessionId(destinations: HandoffDestination[], preferredSessionId?: string, preferredKind?: HandoffEndpoint['kind']): string {
  if (preferredSessionId) {
    const exact = destinations.find((item) => item.sessionId === preferredSessionId)
    if (exact) return exact.sessionId
  }
  if (preferredSessionId === 'chief' || preferredKind === 'chief') {
    const chiefs = destinations.filter((item) => item.kind === 'chief')
    if (chiefs.length > 0) {
      const preferred = chiefs.find((item) => item.sessionId !== 'chief' && item.status !== 'waiting') ?? chiefs.find((item) => item.sessionId !== 'chief') ?? chiefs[0]
      return preferred.sessionId
    }
  }
  return ''
}

export function destinationStatusLabel(destination: HandoffDestination): string {
  if (isNewSessionEndpoint(destination)) {
    return 'Starts new session'
  }
  if (isVirtualChiefEndpoint(destination) && destination.status === 'saved') {
    return 'Ready to start'
  }
  switch (destination.status) {
    case 'running':
      return 'Live · running'
    case 'waiting':
      return 'Waiting for decision'
    case 'idle':
      return 'Live · idle (wakes)'
    case 'saved':
      return 'Saved (wakes)'
  }
}

export function destinationWakeExplanation(destination: HandoffDestination, intent: PromptDeliveryIntent): string {
  if (destination.status === 'waiting') {
    return 'Waiting for a human decision — handoffs cannot be delivered to this session until its pending prompt is resolved.'
  }
  if (isNewSessionEndpoint(destination)) {
    return `Starts a new session in ${destination.projectName || 'this project'} and delivers the brief right away.`
  }
  if (isVirtualChiefEndpoint(destination) && destination.status === 'saved') {
    return 'Global Chief of Staff is not running yet. Sending wakes a new multi-project coordinator session.'
  }
  switch (destination.status) {
    case 'idle':
      return intent === 'steer' ? 'Idle session — sending wakes this session immediately and delivers the brief.' : 'Idle session — sending wakes this session and queues the brief as its next turn.'
    case 'saved':
      return isChiefEndpoint(destination)
        ? 'Saved Chief of Staff session — sending resumes and wakes this session before delivering the brief.'
        : 'Saved session — sending resumes and wakes this session before delivering the brief.'
    case 'running':
      return intent === 'steer'
        ? 'Steer sends guidance to the current run at the next opportunity. It does not cancel running tools.'
        : 'Running now — Queue (default) waits until the active turn finishes before starting this brief.'
  }
}

export function intentLabel(intent: PromptDeliveryIntent): string {
  return intent === 'steer' ? 'Steer now' : 'Queue (default)'
}

export function endpointLabel(endpoint: HandoffEndpoint): string {
  if (isChiefEndpoint(endpoint)) {
    return endpoint.title.trim() || 'Chief of Staff'
  }
  return endpoint.title.trim() || 'Untitled session'
}

export function endpointContextLabel(endpoint: HandoffEndpoint): string {
  if (isChiefEndpoint(endpoint)) {
    return 'Global · all authorized projects'
  }
  return endpoint.projectName.trim() || 'Project'
}

export function groupDestinations(destinations: HandoffDestination[], query: string): DestinationGroup[] {
  const needle = query.trim().toLowerCase()
  const filtered = needle
    ? destinations.filter((item) => {
        const haystack = [
          item.title,
          item.projectName,
          item.status,
          isChiefEndpoint(item) ? 'chief of staff coordinator global multi-project' : 'session',
          isWaitingDestination(item.status) ? 'waiting human decision unavailable' : isLiveDestination(item.status) ? 'live' : 'saved',
        ]
          .join(' ')
          .toLowerCase()
        return needle.split(/\s+/).every((word) => haystack.includes(word))
      })
    : destinations

  const chiefItems: HandoffDestination[] = []
  const byProject = new Map<string, { label: string; items: HandoffDestination[] }>()

  for (const item of filtered) {
    if (isChiefEndpoint(item)) {
      chiefItems.push(item)
      continue
    }
    const key = item.projectId || item.projectName || 'other'
    const existing = byProject.get(key)
    if (existing) {
      existing.items.push(item)
    } else {
      byProject.set(key, { label: item.projectName || 'Other project', items: [item] })
    }
  }

  const sortItems = (items: HandoffDestination[]) =>
    [...items].sort((a, b) => {
      const aNew = isNewSessionEndpoint(a)
      const bNew = isNewSessionEndpoint(b)
      if (aNew !== bNew) return aNew ? -1 : 1
      const rankDiff = DESTINATION_STATUS_RANK[a.status] - DESTINATION_STATUS_RANK[b.status]
      if (rankDiff !== 0) return rankDiff
      return a.title.localeCompare(b.title)
    })

  const groups: DestinationGroup[] = []

  if (chiefItems.length > 0) {
    const sorted = sortItems(chiefItems)
    const waitingCount = sorted.filter((item) => isWaitingDestination(item.status)).length
    const savedCount = sorted.filter((item) => item.status === 'saved').length
    const liveCount = sorted.length - savedCount - waitingCount
    groups.push({
      key: 'chief',
      label: 'Global coordinator',
      kind: 'chief',
      liveCount,
      waitingCount,
      savedCount,
      hasVirtualChief: sorted.some((item) => isVirtualChiefEndpoint(item) && item.status === 'saved'),
      items: sorted,
    })
  }

  const sortedProjects = [...byProject.entries()].sort(([, a], [, b]) => {
    const aHasLive = a.items.some((item) => isLiveDestination(item.status))
    const bHasLive = b.items.some((item) => isLiveDestination(item.status))
    if (aHasLive !== bHasLive) return aHasLive ? -1 : 1
    return a.label.localeCompare(b.label)
  })

  for (const [key, entry] of sortedProjects) {
    const sorted = sortItems(entry.items)
    const waitingCount = sorted.filter((item) => isWaitingDestination(item.status)).length
    const savedCount = sorted.filter((item) => item.status === 'saved').length
    const liveCount = sorted.length - savedCount - waitingCount
    groups.push({
      key: `project:${key}`,
      label: entry.label,
      kind: 'project',
      liveCount,
      waitingCount,
      savedCount,
      hasVirtualChief: false,
      items: sorted,
    })
  }

  return groups
}

export function buildHandoffDraft(input: {
  parentId?: string
  targetSessionId: string
  intent: PromptDeliveryIntent
  assignment: string
  context: string
  deliverable: string
  due: string
  sourceLabel: string
}): HandoffDraft {
  const draft: HandoffDraft = {
    targetSessionId: input.targetSessionId,
    intent: input.intent,
    assignment: input.assignment.trim(),
  }
  const context = input.context.trim()
  const deliverable = input.deliverable.trim()
  const due = input.due.trim()
  const sourceLabel = input.sourceLabel.trim()
  if (context) draft.context = context
  if (deliverable) draft.deliverable = deliverable
  if (due) draft.due = due
  if (sourceLabel) draft.sourceLabel = sourceLabel
  if (input.parentId) draft.parentId = input.parentId
  return draft
}

const BRIEF_FIELD_LABELS: Record<HandoffBriefField, string> = {
  assignment: 'Assignment brief',
  context: 'Approved context',
  deliverable: 'Deliverable',
  due: 'Due',
  sourceLabel: 'Source label',
}

export function validateHandoffBriefLimits(draft: Pick<HandoffDraft, 'assignment' | 'context' | 'deliverable' | 'due' | 'sourceLabel'>): Partial<Record<HandoffBriefField, string>> {
  const errors: Partial<Record<HandoffBriefField, string>> = {}
  const fields: HandoffBriefField[] = ['assignment', 'context', 'deliverable', 'due', 'sourceLabel']
  for (const field of fields) {
    const value = draft[field]
    if (!value) continue
    const limit = HANDOFF_FIELD_LIMITS[field]
    if (value.length > limit) {
      errors[field] = `${BRIEF_FIELD_LABELS[field]} exceeds ${limit.toLocaleString()} characters (${value.length.toLocaleString()} / ${limit.toLocaleString()}).`
    }
  }
  return errors
}

export function matchesHandoffFilter(record: HandoffRecord, filter: HandoffListFilter): boolean {
  const meta = HANDOFF_STATUS_META[record.status]
  switch (filter) {
    case 'all':
      return true
    case 'action':
      return meta.needsAction && !(record.status === 'ready' && Boolean(record.returnedAt))
    case 'active':
      return meta.inFlight
    case 'closed':
      return record.status === 'closed'
  }
}

export function countActionableHandoffs(records: readonly HandoffRecord[]): number {
  return records.filter((record) => matchesHandoffFilter(record, 'action')).length
}

export function followUpDraft(record: HandoffRecord, records: readonly HandoffRecord[]) {
  const parent = record.parentId && records.find((item) => item.id === record.parentId)
  const linked = parent && ['queued', 'delivered', 'working', 'needs_user'].includes(parent.status)
  const reply = record.reply?.trim()
  const context = `Prior assignment: ${record.assignment.trim()}` + (reply ? `\n\nPrior reply: ${reply}` : '')
  const limit = HANDOFF_FIELD_LIMITS.context
  return {
    sourceSessionId: record.source.sessionId,
    initialTargetSessionId: record.target.sessionId,
    initialText: '',
    initialContext: context.length <= limit ? context : `${context.slice(0, limit - 1).trimEnd()}…`,
    initialSourceLabel: record.sourceLabel ? `Follow-up: ${record.sourceLabel}`.slice(0, HANDOFF_FIELD_LIMITS.sourceLabel) : 'Follow-up',
    ...(linked ? { parentId: parent.id } : {}),
  }
}

export function retryFailedDraft(record: HandoffRecord) {
  return {
    sourceSessionId: record.source.sessionId,
    initialTargetSessionId: record.target.sessionId,
    initialText: record.assignment,
    initialContext: record.context,
    initialDeliverable: record.deliverable,
    initialDue: record.due,
    initialSourceLabel: record.sourceLabel,
    initialIntent: record.intent,
    ...(record.parentId ? { parentId: record.parentId } : {}),
  }
}

export function sortHandoffRecords(records: HandoffRecord[]): HandoffRecord[] {
  const priority = (record: HandoffRecord): number => {
    if (record.status === 'proposed') return 0
    if (record.status === 'needs_user') return 1
    if (record.status === 'ready' && !record.returnedAt) return 2
    if (record.status === 'failed') return 3
    if (record.status === 'sending' || record.status === 'working' || record.status === 'delivered' || record.status === 'queued') {
      return 4
    }
    if (record.status === 'ready') return 5
    return 6
  }
  return [...records].sort((a, b) => {
    const pDiff = priority(a) - priority(b)
    if (pDiff !== 0) return pDiff
    return b.updatedAt.localeCompare(a.updatedAt)
  })
}

export function formatHandoffTimestamp(iso: string): string {
  const parsed = Date.parse(iso)
  if (Number.isNaN(parsed)) return iso
  const diffMs = Date.now() - parsed
  const diffMin = Math.round(diffMs / 60_000)
  if (diffMs >= -60_000 && diffMin < 1) return 'Just now'
  if (diffMin >= 1 && diffMin < 60) return `${diffMin}m ago`
  const diffHours = Math.round(diffMin / 60)
  if (diffHours >= 1 && diffHours < 24) return `${diffHours}h ago`
  return new Date(parsed).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

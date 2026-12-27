import { isRecord } from 'apex-core/validation'
import { assign, initialTransition, setup, transition, type SnapshotFrom } from 'xstate'
import { sanitizeAcpDisplayText } from './acp-jsonrpc'

export const DEFAULT_STALLED_TOOL_TIMEOUT_MS = 4 * 60_000
export const MAX_WATCHDOG_NUDGES_PER_TURN = 3
const MAX_NOTIFICATION_TIMEOUT_GRACE_MS = 30_000

const MAX_TOOL_LABEL_CHARS = 80
const SAFE_TOOL_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,63}$/
const APEX_WAIT_TOOL_PATTERN = /^(?:mcp__apex(?:_[0-9a-f]{8})?__)?(?:apex_task_wait|apex_delegate_task)$/i

export interface WatchableToolSnapshot {
  readonly toolCallId: string
  readonly toolName: string
  readonly nameFromTitle?: boolean
  readonly isDaemon?: boolean
  readonly backgrounded?: boolean
  readonly title?: string
  readonly args: unknown
  readonly output?: string
  readonly details?: unknown
  readonly lastActivityAt?: number
}

export interface StalledToolWatchdogContext {
  readonly nudgedToolIds: readonly string[]
  readonly nudgeCount: number
  readonly maxNudges: number
  readonly action: 'none' | 'nudge' | 'abort'
  readonly actionToolIds: readonly string[]
}

export type StalledToolWatchdogEvent =
  | { type: 'SYNC'; watchableToolIds: readonly string[]; paused: boolean }
  | { type: 'PROGRESS'; toolCallId: string }
  | { type: 'TIMEOUT'; stalledToolIds: readonly string[]; canSteer: boolean }
  | { type: 'CANCEL' }
  | { type: 'RESET' }

export const stalledToolWatchdogMachine = setup({
  types: {
    context: {} as StalledToolWatchdogContext,
    events: {} as StalledToolWatchdogEvent,
    input: {} as { maxNudges?: number } | undefined,
  },
  guards: {
    shouldArm: ({ event }) =>
      event.type === 'SYNC' && event.watchableToolIds.length > 0 && !event.paused,
    canNudge: ({ context, event }) =>
      event.type === 'TIMEOUT'
      && event.canSteer
      && context.nudgeCount < context.maxNudges
      && event.stalledToolIds.some((id) => !context.nudgedToolIds.includes(id)),
    hasStalledTools: ({ event }) =>
      event.type === 'TIMEOUT' && event.stalledToolIds.length > 0,
  },
}).createMachine({
  id: 'antigravityStalledToolWatchdog',
  initial: 'idle',
  context: ({ input }) => ({
    nudgedToolIds: [],
    nudgeCount: 0,
    maxNudges: input?.maxNudges ?? MAX_WATCHDOG_NUDGES_PER_TURN,
    action: 'none',
    actionToolIds: [],
  }),
  states: {
    idle: {
      on: {
        SYNC: [
          {
            guard: 'shouldArm',
            target: 'armed',
            actions: assign({
              nudgedToolIds: ({ context, event }) =>
                context.nudgedToolIds.filter((id) => event.watchableToolIds.includes(id)),
              action: 'none',
              actionToolIds: [],
            }),
          },
          {
            actions: assign({
              nudgedToolIds: ({ context, event }) =>
                context.nudgedToolIds.filter((id) => event.watchableToolIds.includes(id)),
              action: 'none',
              actionToolIds: [],
            }),
          },
        ],
        PROGRESS: {
          actions: assign({
            nudgedToolIds: ({ context, event }) => context.nudgedToolIds.filter((id) => id !== event.toolCallId),
            action: 'none',
            actionToolIds: [],
          }),
        },
        CANCEL: {
          target: 'cancelled',
          actions: assign({ action: 'none', actionToolIds: [] }),
        },
        RESET: {
          actions: assign({
            nudgedToolIds: [],
            nudgeCount: 0,
            action: 'none',
            actionToolIds: [],
          }),
        },
      },
    },
    armed: {
      on: {
        SYNC: [
          {
            guard: 'shouldArm',
            target: 'armed',
            actions: assign({
              nudgedToolIds: ({ context, event }) =>
                context.nudgedToolIds.filter((id) => event.watchableToolIds.includes(id)),
              action: 'none',
              actionToolIds: [],
            }),
          },
          {
            target: 'idle',
            actions: assign({
              nudgedToolIds: ({ context, event }) =>
                context.nudgedToolIds.filter((id) => event.watchableToolIds.includes(id)),
              action: 'none',
              actionToolIds: [],
            }),
          },
        ],
        TIMEOUT: [
          {
            guard: 'canNudge',
            target: 'armed',
            actions: assign({
              nudgedToolIds: ({ context, event }) =>
                [...new Set([...context.nudgedToolIds, ...event.stalledToolIds])],
              nudgeCount: ({ context }) => context.nudgeCount + 1,
              action: 'nudge',
              actionToolIds: ({ event }) => [...event.stalledToolIds],
            }),
          },
          {
            guard: 'hasStalledTools',
            target: 'aborted',
            actions: assign({
              action: 'abort',
              actionToolIds: ({ event }) => [...event.stalledToolIds],
            }),
          },
          {
            target: 'idle',
            actions: assign({
              action: 'none',
              actionToolIds: [],
            }),
          },
        ],
        PROGRESS: {
          actions: assign({
            nudgedToolIds: ({ context, event }) => context.nudgedToolIds.filter((id) => id !== event.toolCallId),
            action: 'none',
            actionToolIds: [],
          }),
        },
        CANCEL: {
          target: 'cancelled',
          actions: assign({ action: 'none', actionToolIds: [] }),
        },
        RESET: {
          target: 'idle',
          actions: assign({
            nudgedToolIds: [],
            nudgeCount: 0,
            action: 'none',
            actionToolIds: [],
          }),
        },
      },
    },
    cancelled: {
      on: {
        RESET: {
          target: 'idle',
          actions: assign({
            nudgedToolIds: [],
            nudgeCount: 0,
            action: 'none',
            actionToolIds: [],
          }),
        },
      },
    },
    aborted: {
      on: {
        RESET: {
          target: 'idle',
          actions: assign({
            nudgedToolIds: [],
            nudgeCount: 0,
            action: 'none',
            actionToolIds: [],
          }),
        },
      },
    },
  },
})

export type StalledToolWatchdogSnapshot = SnapshotFrom<typeof stalledToolWatchdogMachine>

export function createStalledToolWatchdogState(maxNudges = MAX_WATCHDOG_NUDGES_PER_TURN): StalledToolWatchdogSnapshot {
  const [snapshot] = initialTransition(stalledToolWatchdogMachine, { maxNudges })
  return snapshot
}

export function stepStalledToolWatchdog(
  state: StalledToolWatchdogSnapshot,
  event: StalledToolWatchdogEvent,
): StalledToolWatchdogSnapshot {
  const [next] = transition(stalledToolWatchdogMachine, state, event)
  return next
}

function positiveFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  return undefined
}

/** True when a command tool is configured with Antigravity async backgrounding parameters. */
export function canToolBackground(tool: WatchableToolSnapshot): boolean {
  if (!isRecord(tool.args)) return false
  return positiveFiniteNumber(tool.args.WaitMsBeforeAsync) !== undefined
    || positiveFiniteNumber(tool.args.NotificationTimeoutSeconds) !== undefined
}

/**
 * Returns the stall timeout for a specific tool, honoring `NotificationTimeoutSeconds`
 * (plus a short grace window) so Antigravity's own background-task notification fires first.
 */
export function toolWatchdogTimeoutMs(
  tool: WatchableToolSnapshot,
  defaultTimeoutMs: number,
  maxTimeoutMs?: number,
): number {
  const args = isRecord(tool.args) ? tool.args : undefined
  const notifySec = positiveFiniteNumber(args?.NotificationTimeoutSeconds)
  if (notifySec === undefined) return defaultTimeoutMs
  const graceMs = Math.min(MAX_NOTIFICATION_TIMEOUT_GRACE_MS, defaultTimeoutMs)
  const requested = Math.max(defaultTimeoutMs, Math.round(notifySec * 1_000) + graceMs)
  if (maxTimeoutMs !== undefined && Number.isFinite(maxTimeoutMs) && maxTimeoutMs > 0) {
    return Math.min(requested, maxTimeoutMs)
  }
  return requested
}

/** Excludes intentional background daemons, backgrounded async commands, and Apex delegation waits. */
export function isWatchableStalledTool(tool: WatchableToolSnapshot): boolean {
  if (tool.isDaemon === true || tool.backgrounded === true) return false
  if (isRecord(tool.args) && tool.args.IsDaemon === true) return false
  return !APEX_WAIT_TOOL_PATTERN.test(tool.toolName.trim())
}

export function findWatchableTools<T extends WatchableToolSnapshot>(
  tools: ReadonlyMap<string, T>,
  allowedToolIds?: ReadonlySet<string>,
): T[] {
  const result: T[] = []
  for (const tool of tools.values()) {
    if (allowedToolIds && !allowedToolIds.has(tool.toolCallId)) continue
    if (isWatchableStalledTool(tool)) result.push(tool)
  }
  return result
}

function truncateText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value
  return `${value.slice(0, Math.max(1, maxChars - 1))}…`
}

function cleanInlineText(value: string): string {
  return sanitizeAcpDisplayText(value.replace(/\s+/g, ' ').trim())
}

export function formatWatchdogDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 1_000) return `${Math.max(0, Math.round(ms || 0))}ms`
  if (ms < 60_000) return `${Math.round(ms / 1_000)}s`
  let minutes = Math.floor(ms / 60_000)
  let seconds = Math.round((ms % 60_000) / 1_000)
  if (seconds === 60) {
    minutes += 1
    seconds = 0
  }
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`
}

/**
 * Formats safe tool metadata for diagnostics and recovery prompts.
 * Intentionally omits raw command lines, tool arguments, and arbitrary ACP
 * titles (which may echo credential-bearing shell commands) so secrets or PII
 * are never surfaced across agent boundaries or error banners.
 */
export function describeTrackedTool(tool: WatchableToolSnapshot): string {
  const rawName = tool.nameFromTitle ? '' : cleanInlineText(tool.toolName || '')
  const name = SAFE_TOOL_NAME_PATTERN.test(rawName) ? rawName : 'tool'
  const args = isRecord(tool.args) ? tool.args : undefined
  const summary = typeof args?.toolSummary === 'string' ? cleanInlineText(args.toolSummary) : ''
  if (summary) return `${name} ("${truncateText(summary, MAX_TOOL_LABEL_CHARS)}")`
  return name
}

export function formatOpenToolsSummary(tools: readonly WatchableToolSnapshot[]): string {
  const watchable = tools.filter(isWatchableStalledTool)
  const list = watchable.length > 0 ? watchable : tools
  if (list.length === 0) return ''
  const shown = list.slice(0, 2).map(describeTrackedTool)
  const remainder = list.length - shown.length
  return remainder > 0 ? `${shown.join(', ')} (+${remainder} more)` : shown.join(', ')
}

export function formatPromptTimeoutError(
  baseMessage: string,
  openTools: readonly WatchableToolSnapshot[],
  options?: { nudged?: boolean },
): string {
  const summary = formatOpenToolsSummary(openTools)
  if (!summary) return baseMessage
  if (options?.nudged) {
    return `${baseMessage} (stalled while running ${summary}; did not recover after automatic nudge and was cancelled)`
  }
  return `${baseMessage} (stalled while running ${summary}; cancelled the stalled turn)`
}

export function formatStalledToolUpdateNote(idleMs: number): string {
  return `[Apex watchdog] No output for ${formatWatchdogDuration(idleMs)} — nudging agent to check or cancel the stalled tool.`
}

export function formatStalledToolNudge(tools: readonly WatchableToolSnapshot[], idleMs: number): string {
  const summary = formatOpenToolsSummary(tools) || 'an open tool'
  return `[Apex watchdog] ${summary} has produced no updates for ${formatWatchdogDuration(idleMs)}. Check its status or cancel it (e.g. manage_task kill), avoid hanging piped stdin commands, and continue your task.`
}

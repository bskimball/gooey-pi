import { assign, initialTransition, setup, transition, type SnapshotFrom } from 'xstate'
import type { PromptImage, QuotaOverview as QuotaSnapshot } from '@/types/api'

export interface TurnRecoveryFailure {
  kind: 'not-delivered' | 'turn-failed'
  message: string
  prompt?: string
  images?: PromptImage[]
  transient: boolean
  quotaLimited: boolean
  retryAtMs: number | null
  attempt: number
}

type FailureEvent = { message: string; quotaResetAtMs?: number | null } & (
  | { type: 'RECORD_DELIVERY_FAILURE'; prompt: string; images: PromptImage[] }
  | { type: 'RECORD_TURN_FAILURE' }
)
export type TurnRecoveryEvent = FailureEvent
  | { type: 'ARM_RETRY'; retryAtMs: number }
  | { type: 'QUOTA_RESOLVED'; failure: TurnRecoveryFailure; quotaResetAtMs: number | null }
  | { type: 'CANCEL_RETRY' | 'RETRY_EXECUTED' | 'TURN_STARTED' | 'TURN_SUCCEEDED' | 'WORKSPACE_CHANGED' | 'DISMISS' }

export function classifyFailure(message: string) {
  const rateLimit = /rate[ _-]?limit|too many requests/i.test(message)
  return {
    transient: rateLimit || /\b(?:429|5\d\d|5xx|ECONNRESET|ETIMEDOUT)\b|time[ -]?out|timed out|overload|(?:network|connection) reset|socket hang up/i.test(message),
    quotaLimited: rateLimit || /quota|usage[ _-]?limit|resets? at/i.test(message),
  }
}

const aliases = new Map([['codex', 'openai'], ['openai-codex', 'openai'], ['claude', 'anthropic'], ['antigravity', 'google']])
export function nextQuotaResetMs(snapshot: QuotaSnapshot | null, modelKey?: string): number | null {
  if (!snapshot) return null
  const provider = modelKey?.split('/')[0]?.toLowerCase()
  const now = Date.now()
  let earliest = Infinity
  for (const card of snapshot.providers) {
    if (provider ? card.id !== provider && card.id !== aliases.get(provider) : snapshot.providers.length > 1 && !card.limitReached) continue
    for (const window of [card.shortWindow, card.weeklyWindow, ...card.extraWindows]) {
      const reset = window?.resetAtMs
      if (reset != null && reset > now && reset < earliest) earliest = reset
    }
  }
  return Number.isFinite(earliest) ? earliest : null
}

interface Context {
  failure: TurnRecoveryFailure | null
  quotaResetAtMs?: number | null
}
const idle = { target: '.idle', actions: 'clear' } as const
const record = { target: '.failed', actions: 'record' } as const
export const turnRecoveryMachine = setup({
  types: {} as { context: Context; events: TurnRecoveryEvent },
  actions: {
    clear: assign({ failure: null, quotaResetAtMs: undefined }),
    record: assign(({ event, context }): Context => {
      if (event.type !== 'RECORD_DELIVERY_FAILURE' && event.type !== 'RECORD_TURN_FAILURE') return context
      return {
        failure: {
          ...(event.type === 'RECORD_DELIVERY_FAILURE'
            ? { kind: 'not-delivered', prompt: event.prompt, images: event.images }
            : { kind: 'turn-failed' }),
          message: event.message, ...classifyFailure(event.message),
          retryAtMs: null, attempt: (context.failure?.attempt ?? 0) + 1,
        },
        quotaResetAtMs: event.quotaResetAtMs,
      }
    }),
  },
}).createMachine({
  initial: 'idle',
  context: { failure: null },
  on: {
    RECORD_DELIVERY_FAILURE: record, RECORD_TURN_FAILURE: record,
    RETRY_EXECUTED: idle, TURN_STARTED: idle, TURN_SUCCEEDED: idle, WORKSPACE_CHANGED: idle, DISMISS: idle,
  },
  states: {
    idle: {},
    failed: {
      on: {
        QUOTA_RESOLVED: {
          guard: ({ context, event }) => context.failure === event.failure,
          actions: assign({ quotaResetAtMs: ({ event }) => event.quotaResetAtMs }),
        },
        ARM_RETRY: {
          guard: ({ event }) => Number.isFinite(event.retryAtMs),
          target: 'countdown',
          actions: assign({ failure: ({ context, event }) => ({ ...context.failure!, retryAtMs: event.retryAtMs }) }),
        },
      },
    },
    countdown: {
      on: {
        CANCEL_RETRY: {
          target: 'failed',
          actions: assign({ failure: ({ context }) => ({ ...context.failure!, retryAtMs: null }) }),
        },
      },
    },
  },
})

export const initialTurnRecovery = () => initialTransition(turnRecoveryMachine)[0]
export const turnRecoveryTransition = (state: SnapshotFrom<typeof turnRecoveryMachine>, event: TurnRecoveryEvent) =>
  transition(turnRecoveryMachine, state, event)[0]

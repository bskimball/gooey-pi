import { assign, setup } from 'xstate'

export type ClaudeSessionEvent =
  /** A prompt was accepted, or Claude resumed by itself (a background task finished). */
  | { type: 'RUN' }
  | { type: 'ABORT' }
  | { type: 'SETTLED'; error?: string }
  | { type: 'CLOSE' }

/** One conversation. Its process comes and goes; this tracks whether a turn is in flight. */
export const claudeSessionMachine = setup({
  types: { context: {} as { lastError: string | null }, events: {} as ClaudeSessionEvent },
}).createMachine({
  id: 'claudeSession',
  initial: 'idle',
  context: { lastError: null },
  on: { CLOSE: '.closed' },
  states: {
    idle: { on: { RUN: { target: 'running', actions: assign({ lastError: null }) } } },
    running: {
      on: {
        ABORT: 'aborting',
        SETTLED: { target: 'idle', actions: assign({ lastError: ({ event }) => event.error ?? null }) },
      },
    },
    aborting: { on: { SETTLED: 'idle' } },
    closed: { type: 'final' },
  },
})

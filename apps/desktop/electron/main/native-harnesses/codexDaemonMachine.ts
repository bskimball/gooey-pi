import { assign, createActor, fromPromise, setup } from 'xstate'

interface DaemonInput {
  connect: () => Promise<void>
  backoffMs?: number
}

type DaemonEvent = { type: 'START' } | { type: 'CRASH'; error: string } | { type: 'THREADS'; count: number } | { type: 'STOP' }

export const codexDaemonMachine = setup({
  types: {} as {
    input: DaemonInput
    context: DaemonInput & { activeThreads: number; restarts: number; lastError: string | null }
    events: DaemonEvent
  },
  actors: { connect: fromPromise(async ({ input }: { input: DaemonInput }) => input.connect()) },
  delays: { backoff: ({ context }) => Math.min(10_000, (context.backoffMs ?? 250) * 2 ** context.restarts) },
}).createMachine({
  id: 'codex-daemon',
  initial: 'idle',
  context: ({ input }) => ({ ...input, activeThreads: 0, restarts: 0, lastError: null }),
  on: {
    STOP: { target: '.stopped', actions: assign({ activeThreads: 0 }) },
    THREADS: { actions: assign({ activeThreads: ({ event }) => event.count }) },
    CRASH: { target: '.restarting', actions: assign({ lastError: ({ event }) => event.error }) },
  },
  states: {
    idle: { on: { START: 'starting' } },
    starting: {
      invoke: {
        src: 'connect',
        input: ({ context }) => context,
        onDone: 'ready',
        onError: { target: 'restarting', actions: assign({ lastError: ({ event }) => (event.error instanceof Error ? event.error.message : 'Codex startup failed') }) },
      },
    },
    ready: {
      // A process that keeps dying immediately after initialization still exhausts the retry budget.
      after: { 30_000: { actions: assign({ restarts: 0, lastError: null }) } },
    },
    restarting: {
      always: { guard: ({ context }) => context.restarts >= 4, target: 'failed' },
      after: { backoff: { target: 'starting', actions: assign({ restarts: ({ context }) => context.restarts + 1 }) } },
    },
    failed: { on: { START: { target: 'starting', actions: assign({ restarts: 0 }) } } },
    stopped: { type: 'final' },
  },
})

export function createCodexDaemon(input: DaemonInput) {
  return createActor(codexDaemonMachine, { input }).start()
}

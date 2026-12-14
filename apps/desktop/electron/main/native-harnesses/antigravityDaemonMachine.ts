import { assign, createActor, setup, type ActorRefFrom } from 'xstate'

export interface AntigravityCapabilities {
  image: boolean
  resume: boolean
  load: boolean
  mcpHttp: boolean
  systemPromptAppend: boolean
  promptSteer: boolean
}

export const EMPTY_ANTIGRAVITY_CAPABILITIES: AntigravityCapabilities = {
  image: false,
  resume: false,
  load: false,
  mcpHttp: false,
  systemPromptAppend: false,
  promptSteer: false,
}

export interface AntigravityDaemonContext {
  daemonGeneration: number
  capabilities: AntigravityCapabilities
  agentName: string | null
  agentVersion: string | null
  activeSessions: string[]
  lastError: string | null
}

export type AntigravityDaemonEvent =
  | { type: 'START' }
  | {
      type: 'READY'
      capabilities: AntigravityCapabilities
      agentName?: string | null
      agentVersion?: string | null
    }
  | { type: 'SESSION_OPENED'; sessionId: string }
  | { type: 'SESSION_CLOSED'; sessionId: string }
  | { type: 'STOP' }
  | { type: 'STOPPED' }
  | { type: 'FAIL'; error: string }

function addSession(sessions: readonly string[], sessionId: string): string[] {
  return sessions.includes(sessionId) ? [...sessions] : [...sessions, sessionId]
}

function removeSession(sessions: readonly string[], sessionId: string): string[] {
  return sessions.filter((id) => id !== sessionId)
}

/**
 * Explicit XState v5 lifecycle for the persistent `agy acp` daemon process.
 */
export const antigravityDaemonMachine = setup({
  types: {
    context: {} as AntigravityDaemonContext,
    events: {} as AntigravityDaemonEvent,
  },
}).createMachine({
  id: 'antigravityDaemon',
  initial: 'idle',
  context: {
    daemonGeneration: 0,
    capabilities: EMPTY_ANTIGRAVITY_CAPABILITIES,
    agentName: null,
    agentVersion: null,
    activeSessions: [],
    lastError: null,
  },
  states: {
    idle: {
      on: {
        START: {
          target: 'starting',
          actions: assign({
            lastError: null,
          }),
        },
        STOP: {
          target: 'stopped',
          actions: assign({
            activeSessions: [],
          }),
        },
      },
    },
    starting: {
      entry: assign({ daemonGeneration: ({ context }) => context.daemonGeneration + 1 }),
      on: {
        READY: {
          target: 'ready',
          actions: assign({
            capabilities: ({ event }) => event.capabilities,
            agentName: ({ event }) => event.agentName ?? null,
            agentVersion: ({ event }) => event.agentVersion ?? null,
            lastError: null,
          }),
        },
        STOP: {
          target: 'stopping',
        },
        FAIL: {
          target: 'failed',
          actions: assign({
            activeSessions: [],
            lastError: ({ event }) => event.error,
          }),
        },
      },
    },
    ready: {
      on: {
        SESSION_OPENED: {
          actions: assign({
            activeSessions: ({ context, event }) => addSession(context.activeSessions, event.sessionId),
          }),
        },
        SESSION_CLOSED: {
          actions: assign({
            activeSessions: ({ context, event }) => removeSession(context.activeSessions, event.sessionId),
          }),
        },
        STOP: {
          target: 'stopping',
        },
        FAIL: {
          target: 'failed',
          actions: assign({
            activeSessions: [],
            lastError: ({ event }) => event.error,
          }),
        },
      },
    },
    stopping: {
      on: {
        SESSION_CLOSED: {
          actions: assign({
            activeSessions: ({ context, event }) => removeSession(context.activeSessions, event.sessionId),
          }),
        },
        STOPPED: {
          target: 'stopped',
          actions: assign({
            activeSessions: [],
          }),
        },
        FAIL: {
          target: 'failed',
          actions: assign({
            activeSessions: [],
            lastError: ({ event }) => event.error,
          }),
        },
      },
    },
    stopped: {
      on: {
        START: {
          target: 'starting',
          actions: assign({
            capabilities: EMPTY_ANTIGRAVITY_CAPABILITIES,
            agentName: null,
            agentVersion: null,
            activeSessions: [],
            lastError: null,
          }),
        },
      },
    },
    failed: {
      on: {
        START: {
          target: 'starting',
          actions: assign({
            capabilities: EMPTY_ANTIGRAVITY_CAPABILITIES,
            agentName: null,
            agentVersion: null,
            activeSessions: [],
            lastError: null,
          }),
        },
        STOP: {
          target: 'stopped',
          actions: assign({
            activeSessions: [],
          }),
        },
      },
    },
  },
})

export type AntigravityDaemonActor = ActorRefFrom<typeof antigravityDaemonMachine>

export function createAntigravityDaemonActor(): AntigravityDaemonActor {
  return createActor(antigravityDaemonMachine).start()
}

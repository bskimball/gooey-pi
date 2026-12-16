import { connectEditorBridge, type EditorBridgeClient } from 'apex-core/sessions/editor-bridge'
import { assign, fromPromise, setup } from 'xstate'

type Options = Parameters<typeof connectEditorBridge>[0]

interface BridgeInput {
  autoConnect: boolean
  options: () => Omit<Options, 'onDisconnect'>
}

type BridgeEvent = { type: 'CONNECT' | 'DISCONNECT' | 'PAUSE' | 'DISPOSE' } | { type: 'LOST'; client: EditorBridgeClient }

export const bridgeConnectionMachine = setup({
  types: {} as {
    input: BridgeInput
    context: BridgeInput & { client: EditorBridgeClient | null }
    events: BridgeEvent
  },
  actors: {
    connect: fromPromise<EditorBridgeClient | null, { options: Omit<Options, 'onDisconnect'>; lost: (client: EditorBridgeClient) => void }>(async ({ input, signal }) => {
      const client = await connectEditorBridge({
        ...input.options,
        onRequest(method, params) {
          signal.throwIfAborted()
          return input.options.onRequest(method, params)
        },
        onDisconnect() {
          if (client) input.lost(client)
        },
      })
      // Discovery can finish after a pause, reconnect or extension shutdown.
      if (signal.aborted) {
        client?.close()
        return null
      }
      return client
    }),
  },
}).createMachine({
  id: 'bridge',
  context: ({ input }) => ({ ...input, client: null }),
  initial: 'idle',
  on: {
    CONNECT: { target: '.connecting', reenter: true },
    DISCONNECT: '.paused',
    PAUSE: '.paused',
    DISPOSE: '.disposed',
  },
  states: {
    idle: {
      always: [{ guard: ({ context }) => context.autoConnect, target: 'connecting' }, { target: 'paused' }],
    },
    connecting: {
      invoke: {
        src: 'connect',
        input: ({ context, self }) => ({
          options: context.options(),
          lost: (client) => self.send({ type: 'LOST', client }),
        }),
        onDone: [{ guard: ({ event }) => event.output !== null, target: 'connected', actions: assign({ client: ({ event }) => event.output }) }, { target: 'backoff' }],
        onError: 'backoff',
      },
    },
    connected: {
      exit: [({ context }) => context.client?.close(), assign({ client: null })],
      on: { LOST: { guard: ({ context, event }) => context.client === event.client, target: 'backoff' } },
    },
    backoff: { after: { 3000: 'connecting' } },
    paused: {},
    disposed: { type: 'final' },
  },
})

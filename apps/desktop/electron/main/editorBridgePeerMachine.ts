import { cancel, sendTo, setup } from 'xstate'

export const editorBridgePeerMachine = setup({
  types: {
    events: {} as { type: 'HELLO' } | { type: 'AUTHENTICATED' } | { type: 'CLOSE' },
  },
}).createMachine({
  id: 'editorBridgePeer',
  initial: 'awaitingHello',
  // One deadline covers both waiting for hello and resolving the workspace roots.
  entry: sendTo(({ self }) => self, { type: 'CLOSE' }, { delay: 10_000, id: 'authTimeout' }),
  on: { CLOSE: '.closed' },
  states: {
    awaitingHello: { on: { HELLO: 'authenticating' } },
    authenticating: { on: { AUTHENTICATED: 'connected' } },
    connected: { entry: cancel('authTimeout') },
    closed: { type: 'final' },
  },
})

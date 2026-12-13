import { createActor, setup } from 'xstate'

type Event = { type: 'START' } | { type: 'FINISH'; settle: () => void } | { type: 'CANCEL'; release: () => void } | { type: 'UNAVAILABLE' } | { type: 'RELEASE'; release: () => void }

const rpcWriteMachine = setup<Record<string, never>, Event>({}).createMachine({
  id: 'rpcWrite',
  context: {},
  initial: 'queued',
  // The queue's finally also runs if the writable check or timer setup throws.
  on: { RELEASE: { target: '.released', actions: ({ event }) => event.release() } },
  states: {
    queued: {
      on: {
        START: 'writing',
        CANCEL: { target: 'cancelled', actions: ({ event }) => event.release() },
        UNAVAILABLE: 'settled',
      },
    },
    writing: { on: { FINISH: { target: 'settled', actions: ({ event }) => event.settle() } } },
    settled: {},
    released: { type: 'final' },
    cancelled: { type: 'final' },
  },
})

export function startRpcWrite(release: () => void) {
  const actor = createActor(rpcWriteMachine).start()
  return {
    actor,
    release: () => actor.send({ type: 'RELEASE', release }),
    cancel(): 'cancelled' | 'flushed' {
      actor.send({ type: 'CANCEL', release })
      return actor.getSnapshot().matches('cancelled') ? 'cancelled' : 'flushed'
    },
  }
}

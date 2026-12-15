import * as S from 'effect/Schema'
import { createActor, fromPromise, setup } from 'xstate'

const isSample = S.is(S.Struct({ sourceTurnId: S.String, text: S.NullOr(S.String) }))

export function predictionText(value: string | null) {
  const text = value?.trim()
  if (!text || text.length > 180 || !/[\p{L}\p{N}]/u.test(text)) return
  // Keep the draft plain. Never propose commands, mentions or hidden control characters.
  if (/^\/|(?:^|\s)[@$]\S|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text)) return
  return text
}

interface PredictionOptions {
  enabled(): boolean
  sample(turnId: string, signal: AbortSignal): Promise<unknown>
  offer(text: string): void
}

const machine = setup({
  types: {
    input: {} as PredictionOptions,
    context: {} as PredictionOptions,
    events: {} as { type: 'completed'; turnId: string },
  },
  actors: {
    predict: fromPromise<string | undefined, { turnId: string; sample: PredictionOptions['sample'] }>(async ({ input, signal }) => {
      const { turnId, sample } = input
      const result = await sample(turnId, signal)
      if (!isSample(result) || result.sourceTurnId !== turnId) return
      return predictionText(result.text)
    }),
  },
}).createMachine({
  context: ({ input }) => input,
  initial: 'waiting',
  states: {
    waiting: { on: { completed: [{ guard: ({ context }) => context.enabled(), target: 'sampling' }, { target: 'done' }] } },
    sampling: {
      after: { 15_000: 'done' },
      invoke: {
        src: 'predict',
        input: ({ context, event }) => ({ sample: context.sample, turnId: event.turnId }),
        onDone: {
          target: 'done',
          actions: ({ context, event }) => { if (event.output && context.enabled()) context.offer(event.output) },
        },
        // Older app servers may not implement thread/sample. The actual turn already succeeded.
        onError: 'done',
      },
    },
    done: { type: 'final' },
  },
})

// One actor per submitted prompt. Compaction and reattached turns never start a prediction.
export function startPromptPrediction(options: PredictionOptions) {
  return createActor(machine, { input: options }).start()
}

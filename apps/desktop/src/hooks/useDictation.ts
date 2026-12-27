import { useCallback, useLayoutEffect } from 'react'
import { useMachine } from '@xstate/react'
import type { ApexApi, VoiceTranscriptionProvider } from '@/types/api'
import { dictationMachine, observeDictationLevel } from './dictationMachine'

export type DictationState = 'idle' | 'connecting' | 'recording' | 'transcribing'

export function useDictation(voice: ApexApi['voice'] | null | undefined, provider: VoiceTranscriptionProvider, onError: (message: string) => void) {
  const [snapshot, send, actor] = useMachine(dictationMachine)
  const state: DictationState = snapshot.matches('idle') ? 'idle'
    : snapshot.matches({ active: 'connecting' }) ? 'connecting'
      : snapshot.matches({ active: 'recording' }) ? 'recording' : 'transcribing'

  const cancel = useCallback(() => send({ type: 'CANCEL' }), [send])
  // Layout cleanup runs before useMachine's passive teardown stops the actor, so CANCEL still releases the mic on unmount.
  useLayoutEffect(() => cancel, [cancel])

  const start = useCallback(async () => {
    if (!voice || !actor.getSnapshot().matches('idle')) return
    return new Promise<void>((resolve) => send({ type: 'START', options: { voice, provider, onError }, resolve }))
  }, [voice, provider, onError, actor, send])

  const finish = useCallback(async (): Promise<string> => {
    if (!voice || !actor.getSnapshot().matches({ active: 'recording' })) return ''
    return new Promise<string>((resolve) => send({ type: 'FINISH', options: { voice, provider, onError }, resolve }))
  }, [voice, provider, onError, actor, send])

  const capture = snapshot.context.capture
  const observeLevel = useCallback((listener: (level: number) => void) => {
    if (capture) return observeDictationLevel(capture, listener)
    return undefined
  }, [capture])

  return { state, start, finish, cancel, ...(state === 'recording' && { observeLevel }) }
}

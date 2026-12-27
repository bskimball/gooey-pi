// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createActor, fromPromise, type SnapshotFrom } from 'xstate'
import { dictationMachine, observeDictationLevel } from '../../apps/desktop/src/hooks/dictationMachine'
import { Composer } from '../../apps/desktop/src/components/Composer'
import { DictationLevels } from '../../apps/desktop/src/components/ComposerDictation'
import { useDictation } from '../../apps/desktop/src/hooks/useDictation'

vi.mock('../../apps/desktop/src/hooks/useDictation', () => ({ useDictation: vi.fn() }))
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const start = vi.fn()
const finish = vi.fn()
const cancel = vi.fn()
const voice = {} as never

function composerProps(overrides: Record<string, unknown> = {}) {
  return {
    busy: false,
    model: 'auto',
    effort: 'medium' as const,
    modelsByProvider: new Map(),
    providers: [],
    reasoningLevels: ['medium' as const],
    fast: false,
    fastSupported: false,
    fastAvailable: false,
    imageInputSupported: true,
    skills: [],
    voice,
    transcriptionProvider: 'openai-live' as const,
    onModelChange: vi.fn(),
    onEffortChange: vi.fn(),
    onFastChange: vi.fn(),
    onSend: vi.fn(),
    onStop: vi.fn(),
    ...overrides,
  }
}

describe('dictation lifecycle', () => {
  it('ignores a late transcription after cancel without interrupting a new recording', async () => {
    let complete!: (text: string) => void
    const close = vi.fn().mockResolvedValue(undefined)
    const stop = vi.fn()
    const machine = dictationMachine.provide({
      actors: {
        capture: fromPromise(async (): Promise<NonNullable<SnapshotFrom<typeof dictationMachine>['context']['capture']>> => ({
          kind: 'batch' as const,
          stream: { getTracks: () => [{ stop }] } as unknown as MediaStream,
          context: { close } as unknown as AudioContext,
          source: { disconnect: vi.fn() } as unknown as MediaStreamAudioSourceNode,
          processor: { disconnect: vi.fn() } as unknown as ScriptProcessorNode,
          sink: { disconnect: vi.fn() } as unknown as GainNode,
          chunks: [], frames: 1, sampleRate: 48_000, overflowed: false,
        })),
        transcribe: fromPromise(() => new Promise<string>((resolve) => { complete = resolve })),
      },
    })
    const actor = createActor(machine).start()
    const options = { voice, provider: 'openai' as const, onError: vi.fn() }
    const result = vi.fn()
    try {
      actor.send({ type: 'START', options, resolve: vi.fn() })
      await Promise.resolve(); await Promise.resolve()
      expect(actor.getSnapshot().matches({ active: 'recording' })).toBe(true)
      actor.send({ type: 'FINISH', options, resolve: result })
      actor.send({ type: 'CANCEL' })
      expect(result).toHaveBeenCalledExactlyOnceWith('')
      expect(stop).toHaveBeenCalledOnce()
      actor.send({ type: 'START', options, resolve: vi.fn() })
      await Promise.resolve(); await Promise.resolve()
      complete('stale transcript')
      await Promise.resolve(); await Promise.resolve()
      expect(actor.getSnapshot().matches({ active: 'recording' })).toBe(true)
      expect(result).toHaveBeenCalledOnce()
      expect(options.onError.mock.calls).toEqual([[''], ['']])
    } finally {
      actor.send({ type: 'CANCEL' })
      actor.stop()
    }
  })

  it('meters the existing batch samples and releases the microphone and audio context on unmount', async () => {
    const { useDictation: realUseDictation } = await vi.importActual<typeof import('../../apps/desktop/src/hooks/useDictation')>('../../apps/desktop/src/hooks/useDictation')
    const stopTrack = vi.fn()
    const closeContext = vi.fn().mockResolvedValue(undefined)
    const node = () => ({ connect: vi.fn(), disconnect: vi.fn() })
    const processor = { ...node(), onaudioprocess: vi.fn() }
    const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] }))
    vi.stubGlobal('AudioContext', class {
      sampleRate = 48_000
      destination = {}
      createMediaStreamSource = node
      createScriptProcessor = () => processor
      createGain = () => ({ ...node(), gain: { value: 1 } })
      resume = () => Promise.resolve()
      close = closeContext
    })
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } })
    let dictation!: ReturnType<typeof realUseDictation>
    function Probe() {
      dictation = realUseDictation(voice, 'openai', vi.fn())
      return <DictationLevels observeLevel={dictation.observeLevel} instant={false} />
    }
    const container = document.createElement('div')
    const root = createRoot(container)
    try {
      await act(async () => root.render(<Probe />))
      await act(async () => { await dictation.start() })
      expect(dictation.state).toBe('recording')
      const bars = container.querySelectorAll<HTMLElement>('[aria-hidden="true"] > span')
      expect(bars).toHaveLength(12)
      const silence = bars[11]!.style.transform
      const sample = (amplitude: number) => act(() => {
        processor.onaudioprocess({ inputBuffer: { getChannelData: () => Float32Array.of(amplitude, -amplitude) } })
      })
      sample(0.1)
      const speech = bars[11]!.style.transform
      expect(speech).not.toBe(silence)
      sample(0)
      expect(bars[10]!.style.transform).toBe(speech)
      expect(bars[11]!.style.transform).toBe(silence)
      expect(getUserMedia).toHaveBeenCalledOnce()
      act(() => root.unmount())
      expect(stopTrack).toHaveBeenCalledOnce()
      expect(closeContext).toHaveBeenCalledOnce()
    } finally {
      vi.unstubAllGlobals()
      Reflect.deleteProperty(navigator, 'mediaDevices')
    }
  })

  it('samples the WebRTC stream and stops the analyser without stopping its tracks', () => {
    vi.useFakeTimers()
    const stop = vi.fn()
    const stream = { getTracks: () => [{ stop }] } as unknown as MediaStream
    const source = { connect: vi.fn(), disconnect: vi.fn() }
    const createSource = vi.fn(() => source)
    const close = vi.fn().mockResolvedValue(undefined)
    let amplitude = 0
    vi.stubGlobal('AudioContext', class {
      createMediaStreamSource = createSource
      createAnalyser = () => ({ getFloatTimeDomainData: (samples: Float32Array) => samples.fill(amplitude) })
      resume = () => Promise.resolve()
      close = close
    })
    const listener = vi.fn()
    try {
      const unsubscribe = observeDictationLevel({
        kind: 'live', stream, peer: {} as RTCPeerConnection, channel: {} as RTCDataChannel, transcript: '',
      }, listener)
      expect(createSource).toHaveBeenCalledExactlyOnceWith(stream)
      vi.advanceTimersToNextTimer()
      expect(listener).toHaveBeenLastCalledWith(0)
      amplitude = 0.5
      vi.advanceTimersToNextTimer()
      expect(listener).toHaveBeenLastCalledWith(1)
      unsubscribe?.()
      vi.advanceTimersByTime(500)
      expect(listener).toHaveBeenCalledTimes(2)
      expect(source.disconnect).toHaveBeenCalledOnce()
      expect(close).toHaveBeenCalledOnce()
      expect(stop).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })
})

describe('composer dictation controls', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    start.mockReset(); finish.mockReset(); cancel.mockReset()
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('shows a single decorative edge during admission and execution only', () => {
    vi.mocked(useDictation).mockReturnValue({ state: 'idle', start, finish, cancel })
    const render = (busy: boolean, admitting: boolean) => {
      act(() => root.render(<Composer {...composerProps()} busy={busy} admitting={admitting} />))
      return container.querySelectorAll('.composer > span[aria-hidden="true"]')
    }
    expect(render(false, true)).toHaveLength(1)
    expect(render(true, false)).toHaveLength(1)
    expect(render(false, false)).toHaveLength(0)
  })

  it('places realtime voice beside the idle microphone before Send', () => {
    vi.mocked(useDictation).mockReturnValue({ state: 'idle', start, finish, cancel })
    const onToggleVoice = vi.fn()
    act(() => root.render(<Composer {...composerProps()} voiceOpen={false} onToggleVoice={onToggleVoice} />))
    const actions = container.querySelector('.composer__actions')!
    expect([...actions.children].map((element) => element.getAttribute('aria-label'))).toEqual(['Context usage', 'Open realtime voice', 'Start dictation', 'Send message'])
    act(() => actions.querySelector<HTMLButtonElement>('[aria-label="Open realtime voice"]')!.click())
    expect(onToggleVoice).toHaveBeenCalledOnce()
    act(() => root.render(<Composer {...composerProps()} voiceOpen onToggleVoice={onToggleVoice} />))
    expect(actions.querySelector('[aria-label="Close realtime voice"]')?.getAttribute('aria-pressed')).toBe('true')
  })

  it('turns context into cancel and the microphone into stop while recording', () => {
    vi.mocked(useDictation).mockReturnValue({ state: 'recording', start, finish, cancel })
    act(() => root.render(<Composer {...composerProps()} />))
    const cancelButton = container.querySelector<HTMLButtonElement>('[aria-label="Cancel dictation"]')!
    expect(container.querySelector('[aria-label="Stop and transcribe dictation"]')).not.toBeNull()
    expect(container.querySelector('[aria-label="Transcribe and send message"]')).not.toBeNull()
    act(() => cancelButton.click())
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('updates stationary bars with reduced motion and replaces Stop with a disabled mic while transcribing', async () => {
    const unsubscribe = vi.fn()
    const observeLevel = vi.fn((_listener: (level: number) => void) => unsubscribe)
    vi.mocked(useDictation).mockReturnValue({ state: 'recording', start, finish, cancel, observeLevel })
    act(() => root.render(<Composer {...composerProps()} />))
    const bars = container.querySelectorAll<HTMLElement>('.composer__actions > [aria-hidden="true"] > span')
    expect(bars).toHaveLength(12)
    act(() => observeLevel.mock.calls[0]![0](0.5))
    expect([...bars].filter((bar) => bar.style.opacity === '1')).toHaveLength(6)
    expect([...bars].every((bar) => !bar.style.transform)).toBe(true)
    finish.mockResolvedValue('')
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Stop and transcribe dictation"]')!.click())
    expect(finish).toHaveBeenCalledOnce()
    vi.mocked(useDictation).mockReturnValue({ state: 'transcribing', start, finish, cancel })
    await act(async () => root.render(<Composer {...composerProps()} />))
    expect(unsubscribe).toHaveBeenCalledOnce()
    const mic = container.querySelector<HTMLButtonElement>('[aria-label="Transcribing dictation"]')!
    expect(mic.disabled).toBe(true)
    expect(mic.querySelector('.ph-microphone')).not.toBeNull()
    expect(mic.querySelector('.ph-circle-notch')).toBeNull()
  })

  it('transcribes and steers the active turn when Send is clicked during recording', async () => {
    finish.mockResolvedValue('ship the voice feature')
    const onSend = vi.fn().mockResolvedValue(undefined)
    vi.mocked(useDictation).mockReturnValue({ state: 'recording', start, finish, cancel })
    act(() => root.render(<Composer {...composerProps({ busy: true, onSend })} />))
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Transcribe and send message"]')?.click())
    expect(finish).toHaveBeenCalledOnce()
    expect(onSend).toHaveBeenCalledWith('ship the voice feature', [], 'steer')
  })
})

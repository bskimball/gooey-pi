import { motion, useIsPresent } from 'motion/react'
import { fadeMotionProps, useInstantMotion } from './ContentMotion'
import * as stylex from '@stylexjs/stylex'
import { styles as voiceStyles, voiceOrbMarker } from 'apex-ui/styles/voice.stylex';
import { styles as orbStyles } from 'apex-ui/styles/voice-orb.stylex';
import { styles as petContext } from 'apex-ui/styles/pets-context.stylex'
import { Microphone, MicrophoneSlash, X } from './icons'
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import { useMachine } from '@xstate/react'
import type { HarnessId, ApexApi, VoiceTaskStarted, VoiceToolRequest } from '@/types/api'
import { HARNESS_SHORT_NAMES } from '@/lib/harness'
import { DesktopPet, type DesktopPetProps } from './DesktopPet'
import type { PetActivity } from './PetAvatar'
import { voiceOrbMachine, type OrbState } from './voiceOrbMachine'
import { SignalOrb } from './react-bits/SignalOrb'

const signalStates = {
  connecting: 'thinking',
  thinking: 'thinking',
  listening: 'listening',
  'user-speaking': 'listening',
  'agent-speaking': 'speaking',
  error: 'error',
} as const

interface VoiceOrbProps {
  voice: ApexApi['voice']
  harness: HarnessId
  onClose(): void
  onTaskStarted(task: VoiceTaskStarted): Promise<void>
  pet?: Pick<DesktopPetProps, 'pets' | 'petId' | 'agentBusy' | 'reduceMotion' | 'petSize' | 'onDismiss'>
  focusPetControl?: boolean
  onPetControlFocused?(): void
}

interface OrbPosition { x: number; y: number }

function initialPosition(): OrbPosition {
  try {
    const saved = JSON.parse(localStorage.getItem('prime-work:voice-orb-position') ?? '') as Partial<OrbPosition>
    if (Number.isFinite(saved.x) && Number.isFinite(saved.y)) return { x: Number(saved.x), y: Number(saved.y) }
  } catch { /* use the default */ }
  return { x: Math.max(20, window.innerWidth - 178), y: 78 }
}

function clampPosition(position: OrbPosition): OrbPosition {
  return {
    x: Math.max(12, Math.min(window.innerWidth - 148, position.x)),
    y: Math.max(58, Math.min(window.innerHeight - 172, position.y)),
  }
}

function toolRequest(name: unknown, args: unknown): VoiceToolRequest | null {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null
  if (name === 'list_projects') return { name, arguments: args as { query?: string } }
  if (name === 'list_models') return { name, arguments: args as { query?: string } }
  if (name === 'start_task') return { name, arguments: args as { project_id: string; prompt: string; title?: string; model?: string; reasoning?: string } }
  if (name === 'get_local_context') return { name, arguments: {} }
  if (name === 'search_web') return { name, arguments: args as { query: string } }
  return null
}

function boundedErrorField(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, 500) : ''
}

function realtimeErrorMessage(message: Record<string, unknown>): string {
  if (!message.error || typeof message.error !== 'object' || Array.isArray(message.error)) return 'The realtime voice session reported an error.'
  const error = message.error as Record<string, unknown>
  const detail = boundedErrorField(error.message)
  const code = boundedErrorField(error.code)
  const param = boundedErrorField(error.param)
  const eventId = boundedErrorField(error.event_id)
  if (!detail) return 'The realtime voice session reported an error.'
  return `Realtime error${code ? ` (${code})` : ''}: ${detail}${param ? ` [${param}]` : ''}${eventId ? ` [event ${eventId}]` : ''}`
}

export function VoiceOrb({ voice, harness, onClose, onTaskStarted, pet, focusPetControl = false, onPetControlFocused }: VoiceOrbProps) {
  const present = useIsPresent()
  const instant = useInstantMotion()
  const [snapshot, send, actor] = useMachine(voiceOrbMachine)
  const { muted, error, taskReceipt, taskOpened } = snapshot.context
  const orbState: OrbState = snapshot.matches('connecting') ? 'connecting'
    : snapshot.matches('userSpeaking') ? 'user-speaking'
      : snapshot.matches('thinking') ? 'thinking'
        : snapshot.matches('agentSpeaking') ? 'agent-speaking'
          : snapshot.matches('error') ? 'error' : 'listening'
  const [position, setPosition] = useState(initialPosition)
  const streamRef = useRef<MediaStream | null>(null)
  const channelRef = useRef<RTCDataChannel | null>(null)
  const audioRef = useRef<HTMLAudioElement>(null)
  const dragRef = useRef<{ pointerId: number; dx: number; dy: number } | null>(null)
  const harnessRef = useRef(harness)
  harnessRef.current = harness
  const petVisibleRef = useRef(Boolean(pet))

  useEffect(() => {
    const wasVisible = petVisibleRef.current
    const isVisible = Boolean(pet)
    petVisibleRef.current = isVisible
    if (wasVisible || !isVisible) return
    send({ type: 'MUTE_FOR_PET' })
    for (const track of streamRef.current?.getAudioTracks() ?? []) track.enabled = false
  }, [pet, send])

  useEffect(() => {
    // Release media as soon as closing starts, including a close during lazy loading.
    if (!present) return
    let active = true
    const peer = new RTCPeerConnection()
    const channel = peer.createDataChannel('oai-events')
    channelRef.current = channel
    send({
      type: 'RESET',
      sendContinuation: (eventId) => {
        if (!active || channel.readyState !== 'open') return false
        channel.send(JSON.stringify({ type: 'response.create', event_id: eventId }))
        return true
      },
    })

    const sendToolOutput = (callId: string, output: string) => {
      if (!active) return
      const openChannel = channel.readyState === 'open'
      if (openChannel) {
        channel.send(JSON.stringify({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: callId, output } }))
      }
      send({ type: 'TOOL_FINISHED', openChannel })
    }

    const execute = async (callId: string, name: unknown, rawArguments: unknown) => {
      if (actor.getSnapshot().context.handledCalls.has(callId)) return
      let args: unknown
      try { args = typeof rawArguments === 'string' ? JSON.parse(rawArguments) : rawArguments } catch { args = null }
      const request = toolRequest(name, args)
      if (!request) return
      send({ type: 'TOOL_STARTED', callId, isStartTask: request.name === 'start_task' })
      try {
        const result = await voice.executeTool(request, harnessRef.current)
        sendToolOutput(callId, result.output)
        if (active && result.task) {
          send({ type: 'TASK_STARTED', task: result.task })
          void onTaskStarted(result.task).then(() => {
            if (active) send({ type: 'TASK_OPENED' })
          }).catch((failure) => {
            if (!active) return
            send({ type: 'TASK_OPEN_FAILED', message: failure instanceof Error ? failure.message : 'Unknown error' })
          })
        }
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : 'Voice tool failed'
        if (active && request.name === 'start_task') {
          send({ type: 'START_TASK_FAILED', message })
        }
        sendToolOutput(callId, JSON.stringify({ error: message }))
      }
    }

    channel.addEventListener('open', () => { if (active) send({ type: 'CHANNEL_OPEN' }) })
    channel.addEventListener('message', (event) => {
      if (!active) return
      let payload: unknown
      try { payload = JSON.parse(String(event.data)) } catch { return }
      if (!payload || typeof payload !== 'object') return
      const message = payload as Record<string, unknown>
      if (message.type === 'input_audio_buffer.speech_started') send({ type: 'SPEECH_STARTED' })
      else if (message.type === 'input_audio_buffer.speech_stopped') send({ type: 'SPEECH_STOPPED' })
      else if (message.type === 'response.created') send({ type: 'RESPONSE_CREATED' })
      else if (message.type === 'response.audio.delta' || message.type === 'output_audio_buffer.started') send({ type: 'AUDIO_STARTED' })
      else if (message.type === 'output_audio_buffer.stopped') send({ type: 'AUDIO_STOPPED' })
      else if (message.type === 'response.done') send({ type: 'RESPONSE_DONE' })
      else if (message.type === 'response.function_call_arguments.done' && typeof message.call_id === 'string') void execute(message.call_id, message.name, message.arguments)
      else if (message.type === 'response.output_item.done' && message.item && typeof message.item === 'object') {
        const item = message.item as Record<string, unknown>
        if (item.type === 'function_call' && typeof item.call_id === 'string') void execute(item.call_id, item.name, item.arguments)
      } else if (message.type === 'error') {
        const detail = realtimeErrorMessage(message)
        const realtimeError = message.error && typeof message.error === 'object' && !Array.isArray(message.error) ? message.error as Record<string, unknown> : {}
        const triggeringEventId = boundedErrorField(realtimeError.event_id)
        const code = boundedErrorField(realtimeError.code)
        console.error('[voice] realtime error', {
          type: boundedErrorField(realtimeError.type),
          code,
          message: boundedErrorField(realtimeError.message),
          param: boundedErrorField(realtimeError.param),
          event_id: triggeringEventId,
        })
        send({ type: 'REALTIME_ERROR', detail, code, eventId: triggeringEventId })
      }
    })
    peer.addEventListener('track', (event) => {
      if (active && audioRef.current) audioRef.current.srcObject = event.streams[0] ?? new MediaStream([event.track])
    })

    void (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false })
        if (!active) { for (const track of stream.getTracks()) track.stop(); return }
        if (actor.getSnapshot().context.muted) {
          for (const track of stream.getAudioTracks()) track.enabled = false
        }
        streamRef.current = stream
        for (const track of stream.getTracks()) peer.addTrack(track, stream)
        const offer = await peer.createOffer()
        await peer.setLocalDescription(offer)
        if (!active) return
        const answer = await voice.createRealtimeCall({ mode: 'conversation', sdp: offer.sdp ?? '', harness: harnessRef.current })
        if (!active) return
        await peer.setRemoteDescription({ type: 'answer', sdp: answer })
      } catch (failure) {
        if (!active) return
        send({ type: 'CONNECT_FAILED', message: failure instanceof Error ? failure.message : 'Could not start realtime voice.' })
      }
    })()

    return () => {
      active = false
      channelRef.current = null
      try { channel.close() } catch { /* already closed */ }
      peer.close()
      for (const track of streamRef.current?.getTracks() ?? []) track.stop()
      streamRef.current = null
      if (audioRef.current) audioRef.current.srcObject = null
    }
  }, [actor, onTaskStarted, present, send, voice])

  const toggleMute = () => {
    const next = !muted
    send({ type: 'TOGGLE_MUTE' })
    for (const track of streamRef.current?.getAudioTracks() ?? []) track.enabled = !next
  }

  const beginDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('button')) return
    dragRef.current = { pointerId: event.pointerId, dx: event.clientX - position.x, dy: event.clientY - position.y }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const drag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = dragRef.current
    if (!current || current.pointerId !== event.pointerId) return
    setPosition(clampPosition({ x: event.clientX - current.dx, y: event.clientY - current.dy }))
  }
  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return
    dragRef.current = null
    event.currentTarget.releasePointerCapture(event.pointerId)
    localStorage.setItem('prime-work:voice-orb-position', JSON.stringify(position))
  }

  const status = muted ? 'Muted' : orbState === 'connecting' ? 'Connecting' : orbState === 'user-speaking' ? 'Listening to you' : orbState === 'thinking' ? 'Thinking' : orbState === 'agent-speaking' ? 'Speaking' : orbState === 'error' ? 'Voice unavailable' : 'Listening'
  const petActivity: PetActivity = muted || orbState === 'listening' || orbState === 'user-speaking' ? 'idle'
    : orbState === 'agent-speaking' ? 'speaking'
      : orbState === 'error' ? 'failed' : 'working'
  const receipt = taskReceipt ? <div className={`voice-orb__receipt ${stylex.props(voiceStyles.voiceOrbReceipt, pet && petContext.receipt).className ?? ""}`} role="status">
    <strong {...stylex.props(orbStyles.receiptTitle)}>Task started</strong>
    <span {...stylex.props(orbStyles.receiptDetail)}>{taskReceipt.projectName} · {HARNESS_SHORT_NAMES[taskReceipt.harness]}</span>
    <small {...stylex.props(orbStyles.receiptStatus)}>{taskOpened ? 'Opened in the sidebar' : 'Opening task…'}</small>
  </div> : null
  return (
    <>
      {/* biome-ignore lint/a11y/useMediaCaption: Live assistant audio has no static caption track; status remains available as text. */}
      <audio ref={audioRef} autoPlay className={`voice-session__audio ${stylex.props(voiceStyles.voiceSessionAudio).className ?? ""}`} />
      {pet ? <DesktopPet
        {...pet}
        voiceActive
        voiceActivity={petActivity}
        voiceMuted={muted}
        voiceStatus={status}
        voiceError={error}
        onToggleVoiceMute={toggleMute}
        onCloseVoice={onClose}
        focusVoiceControl={focusPetControl}
        onVoiceControlFocused={onPetControlFocused}
      >
        {receipt}
      </DesktopPet> : <motion.aside inert={!present} aria-hidden={!present || undefined} {...fadeMotionProps(instant)} className={[`voice-orb voice-orb--${orbState} ${muted ? 'is-muted' : ''}`, stylex.props(voiceStyles.voiceOrb, voiceOrbMarker).className].filter(Boolean).join(' ')} style={{ '--orb-x': `${position.x}px`, '--orb-y': `${position.y}px` } as CSSProperties} aria-label="Realtime voice session">
        <div className={`voice-orb__drag ${stylex.props(voiceStyles.voiceOrbDrag).className ?? ""}`} onPointerDown={beginDrag} onPointerMove={drag} onPointerUp={endDrag} onPointerCancel={endDrag}>
          <div className={`voice-orb__halo ${stylex.props(voiceStyles.voiceOrbHalo, orbState === 'user-speaking' && orbStyles.userHalo, orbState === 'agent-speaking' && orbStyles.agentHalo).className ?? ""}`} aria-hidden="true" />
          <div className={`voice-orb__core ${stylex.props(voiceStyles.voiceOrbCore, orbState === 'user-speaking' && orbStyles.userCore, orbState === 'thinking' && orbStyles.thinkingCore, orbState === 'agent-speaking' && orbStyles.agentCore, orbState === 'error' && orbStyles.errorCore, muted && orbStyles.mutedCore).className ?? ""}`} aria-hidden="true">
            <SignalOrb state={muted ? 'muted' : signalStates[orbState]} size={92} />
          </div>
          <span className={`voice-orb__status ${stylex.props(voiceStyles.voiceOrbStatus).className ?? ""}`}>{status}</span>
          <div className={`voice-orb__controls ${stylex.props(voiceStyles.voiceOrbControls).className ?? ""}`}>
            <button type="button" {...stylex.props(orbStyles.controlButton)} aria-label={muted ? 'Unmute realtime voice' : 'Mute realtime voice'} onClick={toggleMute}>{muted ? <MicrophoneSlash size={15} /> : <Microphone size={15} />}</button>
            <button type="button" {...stylex.props(orbStyles.controlButton)} aria-label="Close realtime voice" onClick={onClose}><X size={16} /></button>
          </div>
        </div>
        {error ? <p {...stylex.props(orbStyles.error)} role="alert">{error}</p> : null}
        {receipt}
      </motion.aside>}
    </>
  )
}

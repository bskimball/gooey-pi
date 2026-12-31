import { LEGACY_DESKTOP_ID } from 'apex-core/legacy-desktop'
import { motion, useIsPresent } from 'motion/react'
import { fadeMotionProps, useInstantMotion } from './ContentMotion'
import * as stylex from '@stylexjs/stylex'
import { styles as petContext, desktopPetMarker } from 'apex-ui/styles/pets-context.stylex'
import { styles as petsStyles } from 'apex-ui/styles/pets.stylex'
import { useMachine } from '@xstate/react'
import { Microphone, MicrophoneSlash, Waveform, X } from './icons'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { PetDefinition, ApexApi } from '@/types/api'
import { PetAvatar, type PetActivity } from './PetAvatar'
import { desktopPetMachine } from './desktopPetMachine'

interface Position { x: number; y: number }

const BUILT_INS: PetDefinition[] = [
  { id: 'orb', petId: 'orb', displayName: 'Orb', description: 'A fluid voice orb that shifts with Apex activity.', source: 'built-in', kind: 'orb' },
  { id: 'apex', petId: 'apex', displayName: 'Apex', description: 'A friendly purple jelly pet shaped like the mathematical pi symbol.', source: 'built-in', kind: 'spritesheet' },
]

function defaultPosition(): Position {
  return { x: Math.max(16, window.innerWidth - 150), y: Math.max(70, window.innerHeight - 180) }
}

function savedPosition(): Position | undefined {
  try {
    const saved = JSON.parse(window.localStorage.getItem('apex:pet-position') ?? window.localStorage.getItem(LEGACY_DESKTOP_ID + ':pet-position') ?? '') as Partial<Position>
    return typeof saved.x === 'number' && typeof saved.y === 'number' ? { x: saved.x, y: saved.y } : undefined
  } catch { return undefined }
}

function constrained(position: Position, surfaceHeight: number, surfaceWidth: number): Position {
  return {
    x: Math.max(8, Math.min(window.innerWidth - surfaceWidth - 4, position.x)),
    y: Math.max(54, Math.min(window.innerHeight - surfaceHeight - 8, position.y)),
  }
}

export interface DesktopPetProps {
  pets: ApexApi['pets']
  petId: string
  agentBusy: boolean
  voiceActive: boolean
  reduceMotion: boolean
  petSize?: number
  /** Use the rail's free space instead of floating over a full-width conversation. */
  defaultToRail?: boolean
  instantLayout?: boolean
  voiceActivity?: PetActivity
  voiceMuted?: boolean
  voiceStatus?: string
  voiceError?: string
  onOpenVoice?(): void
  onToggleVoiceMute?(): void
  onCloseVoice?(): void
  onDismiss?(): void
  focusVoiceControl?: boolean
  onVoiceControlFocused?(): void
  children?: ReactNode
}

export function DesktopPet({ pets, petId, agentBusy, voiceActive, reduceMotion, petSize = 75, defaultToRail = false, instantLayout = false, voiceActivity, voiceMuted = false, voiceStatus, voiceError, onOpenVoice, onToggleVoiceMute, onCloseVoice, onDismiss, focusVoiceControl = false, onVoiceControlFocused, children }: DesktopPetProps) {
  const present = useIsPresent()
  const instant = useInstantMotion() || reduceMotion
  const normalizedPetSize = Math.max(50, Math.min(125, Math.round(petSize)))
  const avatarSize = Math.round(96 * normalizedPetSize / 100)
  const surfaceWidth = Math.max(112, avatarSize + 24)
  const initialSurfaceHeight = avatarSize + 34
  const [available, setAvailable] = useState<PetDefinition[]>(BUILT_INS)
  const [saved] = useState(savedPosition)
  const [placed, setPlaced] = useState(Boolean(saved))
  const [position, setPosition] = useState(() => constrained(saved ?? defaultPosition(), initialSurfaceHeight, surfaceWidth))
  // Park above Settings only when the rail has space below its destinations.
  const inRail = defaultToRail && !placed && !voiceActive && window.innerHeight >= 500
  const displayed = inRail ? { x: 5, y: window.innerHeight - 126 } : position
  const displayedSize = inRail ? 32 : avatarSize
  const [surfaceHeight, setSurfaceHeight] = useState(initialSurfaceHeight)
  const [petSnapshot, sendPet, petActor] = useMachine(desktopPetMachine)
  const dragging = petSnapshot.matches('dragging')
  const dismissArmed = petSnapshot.matches({ dragging: 'dismissArmed' })
  const jumping = petSnapshot.matches('jumping')
  const direction = petSnapshot.context.direction
  const positionRef = useRef(position)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const voiceControlRef = useRef<HTMLButtonElement>(null)
  const dismissTargetRef = useRef<HTMLSpanElement>(null)
  const metricsRef = useRef({ width: surfaceWidth, idleHeight: initialSurfaceHeight })
  const hasVoiceDetails = Boolean(voiceError || children)

  useEffect(() => {
    let active = true
    void pets.list().then((items) => { if (active && items.length) setAvailable(items) }).catch(() => undefined)
    return () => { active = false }
  }, [pets])
  useEffect(() => { positionRef.current = position }, [position])
  useEffect(() => {
    const onResize = () => setPosition((current) => constrained(placed ? current : defaultPosition(), surfaceHeight, surfaceWidth))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [placed, surfaceHeight, surfaceWidth])
  useLayoutEffect(() => {
    const surface = surfaceRef.current
    if (!surface) return
    const updateBounds = () => {
      // Measure the settled box, independent of the transform while docking.
      const measured = surface.offsetHeight || Math.ceil(surface.getBoundingClientRect().height)
      const nextHeight = Math.max(initialSurfaceHeight, measured || (voiceActive ? 320 : initialSurfaceHeight))
      const previous = metricsRef.current
      const sizeChanged = previous.width !== surfaceWidth || previous.idleHeight !== initialSurfaceHeight
      setSurfaceHeight((current) => current === nextHeight ? current : nextHeight)
      setPosition((current) => {
        const anchored = sizeChanged ? {
          x: current.x + (previous.width - surfaceWidth) / 2,
          y: current.y + previous.idleHeight - initialSurfaceHeight,
        } : current
        const next = constrained(anchored, nextHeight, surfaceWidth)
        return next.x === current.x && next.y === current.y ? current : next
      })
      metricsRef.current = { width: surfaceWidth, idleHeight: initialSurfaceHeight }
    }
    updateBounds()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(updateBounds)
    observer.observe(surface)
    return () => observer.disconnect()
  }, [voiceActive, hasVoiceDetails, initialSurfaceHeight, surfaceWidth])
  useEffect(() => {
    if (!present || !focusVoiceControl || !voiceControlRef.current) return
    voiceControlRef.current.focus()
    onVoiceControlFocused?.()
  }, [focusVoiceControl, onVoiceControlFocused, present, voiceActive])
  useEffect(() => {
    if (!jumping) return
    const timer = window.setTimeout(() => sendPet({ type: 'JUMP_END' }), reduceMotion ? 80 : 700)
    return () => window.clearTimeout(timer)
  }, [jumping, reduceMotion, sendPet])

  const pet = useMemo(() => available.find((item) => item.id === petId) ?? available.find((item) => item.id === 'orb') ?? BUILT_INS[0], [available, petId])
  const activity: PetActivity = dragging
    ? direction === 'left' ? 'running-left' : 'running-right'
    : jumping ? 'jumping'
      : voiceActive ? voiceActivity ?? 'speaking'
        : agentBusy ? 'working' : 'idle'

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    sendPet({
      type: 'POINTER_DOWN',
      pointerId: event.pointerId,
      dx: inRail ? surfaceWidth / 2 : event.clientX - position.x,
      dy: inRail ? avatarSize / 2 : event.clientY - position.y,
      clientX: event.clientX,
      clientY: event.clientY,
    })
  }
  const isOverDismissTarget = (clientX: number, clientY: number) => {
    const bounds = dismissTargetRef.current?.getBoundingClientRect()
    if (!bounds || bounds.width === 0 || bounds.height === 0) return false
    const radius = Math.min(bounds.width, bounds.height) / 2 + 12
    const dx = clientX - (bounds.left + bounds.width / 2)
    const dy = clientY - (bounds.top + bounds.height / 2)
    return dx * dx + dy * dy <= radius * radius
  }
  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = petActor.getSnapshot()
    if (!current.matches('dragging') || current.context.pointerId !== event.pointerId) return
    const { dx, dy } = current.context
    sendPet({
      type: 'POINTER_MOVE',
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      overDismiss: isOverDismissTarget(event.clientX, event.clientY),
    })
    if (!petActor.getSnapshot().context.moved) return
    setPlaced(true)
    const next = constrained({ x: event.clientX - dx, y: event.clientY - dy }, surfaceHeight, surfaceWidth)
    positionRef.current = next
    setPosition(next)
  }
  const finishDrag = (event: ReactPointerEvent<HTMLDivElement>, cancelled = false) => {
    const current = petActor.getSnapshot()
    if (!current.matches('dragging') || current.context.pointerId !== event.pointerId) return
    if (cancelled) {
      sendPet({ type: 'POINTER_CANCEL', pointerId: event.pointerId })
      if (current.context.moved) window.localStorage.setItem('apex:pet-position', JSON.stringify(positionRef.current))
      return
    }
    const overDismiss = isOverDismissTarget(event.clientX, event.clientY)
    const canDismiss = Boolean(onDismiss)
    sendPet({ type: 'POINTER_UP', pointerId: event.pointerId, overDismiss, canDismiss })
    if (overDismiss && canDismiss) {
      onDismiss?.()
      return
    }
    if (current.context.moved) window.localStorage.setItem('apex:pet-position', JSON.stringify(positionRef.current))
  }
  const moveByKeyboard = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const movement = event.shiftKey ? 24 : 8
    const delta = event.key === 'ArrowLeft' ? { x: -movement, y: 0 }
      : event.key === 'ArrowRight' ? { x: movement, y: 0 }
        : event.key === 'ArrowUp' ? { x: 0, y: -movement }
          : event.key === 'ArrowDown' ? { x: 0, y: movement } : null
    if (delta) {
      event.preventDefault()
      sendPet({ type: 'KEYBOARD_MOVE', dx: delta.x })
      setPlaced(true)
      setPosition((current) => {
        const from = inRail ? displayed : current
        const next = constrained({ x: from.x + delta.x, y: from.y + delta.y }, surfaceHeight, surfaceWidth)
        positionRef.current = next
        window.localStorage.setItem('apex:pet-position', JSON.stringify(next))
        return next
      })
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      sendPet({ type: 'JUMP' })
    } else if (onDismiss && (event.key === 'Delete' || event.key === 'Backspace')) {
      event.preventDefault()
      onDismiss()
    }
  }

  return (
    <motion.div
      ref={surfaceRef}
      inert={!present}
      aria-hidden={!present || undefined}
      {...fadeMotionProps(instant)}
      layout={!instant && !instantLayout && !placed && !dragging && !voiceActive}
      layoutDependency={inRail}
      transition={{
        opacity: { duration: instant ? 0 : 0.16, ease: [0.23, 1, 0.32, 1] },
        layout: { duration: instant ? 0 : 0.26, ease: [0.32, 0.72, 0, 1] },
      }}
      className={[`desktop-pet desktop-pet--${activity}${voiceActive ? ' is-voice-active' : ''}${dismissArmed ? ' is-dismiss-armed' : ''}`, stylex.props(petsStyles.desktopPet, desktopPetMarker).className].filter(Boolean).join(' ')}
      style={{ left: displayed.x, top: displayed.y, '--pet-avatar-size': `${displayedSize}px`, '--pet-surface-width': `${inRail ? 40 : surfaceWidth}px`, '--pet-surface-min-height': `${displayedSize + 26}px` } as React.CSSProperties}
      role={voiceActive ? 'complementary' : undefined}
      aria-label={voiceActive ? 'Realtime voice session' : undefined}
      data-horizontal-edge={displayed.x > window.innerWidth / 2 ? 'right' : 'left'}
    >
      <div
        className={`desktop-pet__drag-target ${stylex.props(petsStyles.desktopPetDragTarget, activity === 'running-left' && petContext.runningLeft, activity === 'running-right' && petContext.runningRight, dismissArmed && petContext.dismissArmed, reduceMotion && dismissArmed && petContext.noTransition).className ?? ""}`}
        role="button"
        tabIndex={0}
        aria-label={`${pet.displayName}, draggable Apex pet`}
        aria-keyshortcuts={onDismiss ? 'Delete Backspace' : undefined}
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={finishDrag}
        onPointerCancel={(event) => finishDrag(event, true)}
        onKeyDown={moveByKeyboard}
      >
        <span className={`desktop-pet__avatar ${stylex.props(petsStyles.desktopPetAvatar).className ?? ""}`}>
          <PetAvatar pet={pet} pets={pets} activity={activity} size={displayedSize} reduceMotion={reduceMotion} />
        </span>
      </div>
      {voiceActive && voiceStatus ? <span className={`desktop-pet__voice-status ${stylex.props(petsStyles.desktopPetVoiceStatus).className ?? ""}`} role="status">{voiceStatus}</span> : null}
      <div className={`desktop-pet__voice-controls ${stylex.props(petsStyles.desktopPetVoiceControls, !voiceActive && petContext.inactiveVoiceControls).className ?? ""}`} aria-label="Realtime voice controls">
        {!voiceActive && onOpenVoice ? <button {...stylex.props(petContext.voiceButton, petContext.openVoiceButton)} ref={voiceControlRef} type="button" aria-label="Open realtime voice" title="Open realtime voice" onClick={onOpenVoice}><Waveform size={15} /></button> : null}
        {voiceActive && onToggleVoiceMute ? <button {...stylex.props(petContext.voiceButton)} ref={voiceControlRef} type="button" aria-label={voiceMuted ? 'Unmute realtime voice' : 'Mute realtime voice'} title={voiceMuted ? 'Unmute realtime voice' : 'Mute realtime voice'} onClick={onToggleVoiceMute}>{voiceMuted ? <MicrophoneSlash size={15} /> : <Microphone size={15} />}</button> : null}
        {voiceActive && onCloseVoice ? <button {...stylex.props(petContext.voiceButton)} type="button" aria-label="Close realtime voice" title="Close realtime voice" onClick={onCloseVoice}><X size={16} /></button> : null}
      </div>
      {voiceError ? <p className={`desktop-pet__voice-error ${stylex.props(petsStyles.desktopPetVoiceError, position.x > window.innerWidth / 2 ? petContext.edgeRight : petContext.edgeLeft).className ?? ""}`} role="alert">{voiceError}</p> : null}
      {children}
      {present && onDismiss ? createPortal(
        <div
          className={[`pet-dismiss-drawer${dragging ? ' is-visible' : ''}${dismissArmed ? ' is-armed' : ''}`, stylex.props(petsStyles.petDismissDrawer).className].filter(Boolean).join(' ')}
          role={dragging ? 'status' : undefined}
          aria-hidden={dragging ? undefined : true}
          aria-label={dragging ? (dismissArmed ? 'Release to hide desktop pet' : 'Drag here to hide desktop pet') : undefined}
        >
          <span ref={dismissTargetRef} className={`pet-dismiss-drawer__hitbox ${stylex.props(petsStyles.petDismissDrawerHitbox).className ?? ""}`} aria-hidden="true" />
          <span className={`pet-dismiss-drawer__visual ${stylex.props(petsStyles.petDismissDrawerVisual, dragging && petContext.drawerVisible, reduceMotion && petContext.noTransition).className ?? ""}`}>
            <span className={`pet-dismiss-drawer__target ${stylex.props(petsStyles.petDismissDrawerTarget, dismissArmed && petContext.drawerArmed, dismissArmed && petContext.drawerPulse, reduceMotion && petContext.drawerReduced).className ?? ""}`}><X size={28} /></span>
          </span>
        </div>,
        document.body,
      ) : null}
    </motion.div>
  )
}

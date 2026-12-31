import { Carousel } from '@astryxdesign/core/Carousel'
import * as stylex from '@stylexjs/stylex'
import { useMachine } from '@xstate/react'
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import { styles as transcriptStyles } from 'apex-ui/styles/transcript.stylex'
import {
  Children,
  createContext,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type TouchEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import { fadeMotionProps, useInstantMotion } from '../ContentMotion'
import { CaretRight, X } from '../icons'
import { IconButton, useAppShellOverlay, useFocusTrap } from '../ui'
import { mediaCarouselMachine } from './mediaLightboxMachine'

const TOUCH_POINTER_ID = -1
const VIDEO_CONTROLS_GUARD_PX = 52

const styles = stylex.create({
  gallery: { width: 'min(100%, 440px)', minWidth: 0, marginBlock: 10 },
  rail: { width: '100%', borderRadius: 'var(--radius-md)' },
  slide: {
    display: 'grid',
    width: '100%',
    minWidth: 0,
    aspectRatio: '16 / 10',
    placeItems: 'center',
    overflow: 'hidden',
    borderRadius: 'var(--radius-md)',
    backgroundColor: 'var(--surface-subtle)',
  },
  controls: { display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 6, marginTop: 4 },
  button: {
    minWidth: { default: 32, '@media (pointer: coarse)': 44 },
    minHeight: { default: 32, '@media (pointer: coarse)': 44 },
  },
  disabled: { opacity: 0.4, cursor: 'default' },
  count: {
    minWidth: '5ch',
    textAlign: 'center',
    fontSize: 'var(--fs-meta)',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--text-secondary)',
  },
  previous: { transform: 'rotate(180deg)' },
  expandedPanel: { flexDirection: 'column', gap: 10 },
  expandedStage: {
    display: 'grid',
    placeItems: 'center',
    maxWidth: '100%',
    minWidth: 120,
    minHeight: 80,
    userSelect: 'none',
  },
  expandedStageSwipeable: { touchAction: 'pan-y' },
  expandedStageLocked: { touchAction: 'none' },
  expandedControls: {
    paddingInline: 6,
    paddingBlock: 2,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'var(--border-strong)',
    borderRadius: 'var(--radius-md)',
    backgroundColor: 'var(--surface-raised)',
  },
})

export interface LightboxContextValue {
  swipeLocked: boolean
  setSwipeLocked(locked: boolean): void
}

export const LightboxContext = createContext<LightboxContextValue | null>(null)

export interface ImageSlideContextValue {
  expand(): void
  expandedTarget: HTMLDivElement | null
  slideDirection: -1 | 0 | 1
  setSwipeLocked(locked: boolean): void
}

export const ImageSlideContext = createContext<ImageSlideContextValue | null>(null)

export function pauseMediaElements(root: ParentNode | null | undefined, except?: ParentNode | null): void {
  if (!root) return
  const videos = root.querySelectorAll('video')
  for (const video of videos) {
    if (except && except.contains(video)) continue
    if (typeof video.pause === 'function') {
      try {
        video.pause()
      } catch {
        /* jsdom without HTMLMediaElement.pause implementation */
      }
    }
  }
}

function shouldIgnoreSwipeTarget(target: EventTarget | null, clientY: number): boolean {
  if (!(target instanceof Element)) return false
  if (target.closest('button, a, input, [data-lightbox-controls="true"]')) return true
  if (target instanceof HTMLVideoElement) {
    const rect = target.getBoundingClientRect()
    if (rect.height > 0 && clientY > rect.bottom - VIDEO_CONTROLS_GUARD_PX) return true
  }
  return false
}

export function ImageLightbox({
  children,
  onClose,
  onKeyDown,
  title = 'Expanded image',
  swipeLocked: controlledSwipeLocked,
  setSwipeLocked: controlledSetSwipeLocked,
}: {
  children: ReactNode
  onClose(): void
  onKeyDown?(event: KeyboardEvent<HTMLElement>): void
  title?: string
  swipeLocked?: boolean
  setSwipeLocked?(locked: boolean): void
}) {
  const titleId = useId()
  const [localSwipeLocked, setLocalSwipeLocked] = useState(false)
  const present = useIsPresent()
  const instant = useInstantMotion()
  const ref = useFocusTrap<HTMLElement>(present, onClose)
  useAppShellOverlay(present)
  useEffect(() => {
    if (!present) pauseMediaElements(ref.current)
  }, [present, ref])

  const swipeLocked = controlledSwipeLocked ?? localSwipeLocked
  const setSwipeLocked = controlledSetSwipeLocked ?? setLocalSwipeLocked
  const contextValue = useMemo(
    () => ({ swipeLocked, setSwipeLocked }),
    [swipeLocked, setSwipeLocked],
  )

  if (!present && instant) return null
  return createPortal(
    <motion.div
      inert={!present}
      aria-hidden={!present || undefined}
      {...fadeMotionProps(instant)}
      className={`image-lightbox ${stylex.props(transcriptStyles.imageLightbox).className}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <motion.section
        ref={ref}
        initial={instant ? false : { scale: 0.965, y: 6 }}
        animate={{ scale: 1, y: 0 }}
        exit={instant ? undefined : { scale: 0.98, y: 3, transition: { duration: 0.1, ease: [0.2, 0, 0, 1] } }}
        transition={{ duration: instant ? 0 : 0.18, ease: [0.23, 1, 0.32, 1] }}
        className={`image-lightbox__panel ${stylex.props(transcriptStyles.imageLightboxPanel, styles.expandedPanel).className}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) onClose()
        }}
      >
        <h2 id={titleId} {...stylex.props(baseStyles.srOnly)}>
          {title}
        </h2>
        <IconButton
          label="Close expanded image"
          className="image-lightbox__close"
          xstyle={transcriptStyles.imageLightboxClose}
          onClick={onClose}
        >
          <X size={18} />
        </IconButton>
        <LightboxContext.Provider value={contextValue}>{children}</LightboxContext.Provider>
      </motion.section>
    </motion.div>,
    document.body,
  )
}

function ImageControls({
  index,
  count,
  go,
  expanded = false,
}: {
  index: number
  count: number
  go(index: number): void
  expanded?: boolean
}) {
  return (
    <div
      data-lightbox-controls="true"
      {...stylex.props(styles.controls, expanded && styles.expandedControls)}
    >
      <IconButton
        label="Previous image"
        size="small"
        aria-disabled={index === 0}
        xstyle={[styles.button, index === 0 && styles.disabled]}
        onClick={() => {
          if (index > 0) go(index - 1)
        }}
      >
        <CaretRight {...stylex.props(styles.previous)} size={15} />
      </IconButton>
      <span {...stylex.props(styles.count)} aria-live="polite" aria-atomic="true">
        {index + 1} / {count}
      </span>
      <IconButton
        label="Next image"
        size="small"
        aria-disabled={index === count - 1}
        xstyle={[styles.button, index === count - 1 && styles.disabled]}
        onClick={() => {
          if (index < count - 1) go(index + 1)
        }}
      >
        <CaretRight size={15} />
      </IconButton>
    </div>
  )
}

export function ImageCarousel({ children }: { children: ReactNode[] }) {
  const rail = useRef<HTMLDivElement>(null)
  const activePointerId = useRef<number | null>(null)
  const [expandedTarget, setExpandedTarget] = useState<HTMLDivElement | null>(null)
  const instant = useInstantMotion()
  const count = children.length
  const [state, send] = useMachine(mediaCarouselMachine, { input: { count } })

  useEffect(() => {
    send({ type: 'SYNC_COUNT', count })
  }, [count, send])

  useEffect(() => {
    if (!state.context.swiping) {
      activePointerId.current = null
    }
  }, [state.context.swiping])

  const last = Math.max(0, count - 1)
  const current = Math.min(state.context.visible, last)
  const zoomed = state.context.expanded === null ? null : Math.min(state.context.expanded, last)
  const { direction, swipeLocked, swipeOffsetX } = state.context

  const scrollInlineTrack = useCallback(
    (index: number, immediate: boolean, focusPreview = false) => {
      const track = rail.current?.querySelector<HTMLElement>('[aria-roledescription="slide"]')?.parentElement
      if (!track || index < 0 || index > last) return
      if (focusPreview) {
        const nextFocus = track.children[index]?.querySelector<HTMLElement>('.image-part__preview, .video-part__expand') ?? track
        nextFocus.focus({ preventScroll: true })
      }
      if (typeof track.scrollTo === 'function') {
        track.scrollTo({ left: index * track.clientWidth, behavior: instant || immediate || focusPreview ? 'instant' : 'smooth' })
      } else {
        track.scrollLeft = index * track.clientWidth
      }
    },
    [instant, last],
  )

  useEffect(() => {
    if (zoomed !== null) {
      pauseMediaElements(rail.current)
      return
    }
    const track = rail.current?.querySelector<HTMLElement>('[aria-roledescription="slide"]')?.parentElement
    const activeSlide = track?.children[current] ?? null
    pauseMediaElements(rail.current, activeSlide)
  }, [current, zoomed])

  useEffect(() => {
    const railNode = rail.current
    return () => {
      pauseMediaElements(railNode)
    }
  }, [])

  const setSwipeLocked = useCallback(
    (locked: boolean) => {
      send({ type: 'SET_SWIPE_LOCKED', locked })
    },
    [send],
  )

  if (count < 2) return children[0] ?? null

  const goInline = (index: number, focusPreview = false) => {
    if (index < 0 || index > last) return
    send({ type: 'SET_VISIBLE', index })
    scrollInlineTrack(index, false, focusPreview)
  }

  const openLightbox = (index: number) => {
    pauseMediaElements(rail.current)
    send({ type: 'OPEN_LIGHTBOX', index })
  }

  const goExpanded = (index: number) => {
    if (index < 0 || index > last || index === zoomed) return
    activePointerId.current = null
    pauseMediaElements(expandedTarget)
    send({ type: 'GO_EXPANDED', index })
  }

  const closeLightbox = () => {
    const lastViewed = zoomed
    activePointerId.current = null
    pauseMediaElements(expandedTarget)
    send({ type: 'CLOSE_LIGHTBOX' })
    if (lastViewed !== null) {
      scrollInlineTrack(lastViewed, true)
    }
  }

  const arrowKey = (event: KeyboardEvent, index: number, move: (next: number) => void) => {
    if (event.altKey || event.ctrlKey || event.metaKey || (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft')) return
    event.preventDefault()
    event.stopPropagation()
    move(Math.max(0, Math.min(last, index + (event.key === 'ArrowRight' ? 1 : -1))))
  }

  const handleStagePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (swipeLocked || state.context.swiping || activePointerId.current !== null) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    if (shouldIgnoreSwipeTarget(event.target, event.clientY)) return
    activePointerId.current = event.pointerId
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId)
    } catch {
      /* Ignore synthetic or unsupported pointerId capture failures. */
    }
    send({ type: 'SWIPE_START', pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY })
  }

  const handleStagePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (swipeLocked || activePointerId.current !== event.pointerId) return
    send({ type: 'SWIPE_MOVE', pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY })
  }

  const handleStagePointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (activePointerId.current !== event.pointerId) return
    activePointerId.current = null
    try {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture?.(event.pointerId)
      }
    } catch {
      /* Ignore capture release errors on detached elements. */
    }
    send({ type: 'SWIPE_END', pointerId: event.pointerId, clientX: event.clientX })
  }

  const handleStagePointerCancel = (event: PointerEvent<HTMLDivElement>) => {
    if (activePointerId.current !== null && activePointerId.current !== event.pointerId) return
    activePointerId.current = null
    try {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture?.(event.pointerId)
      }
    } catch {
      /* Ignore capture release errors on detached elements. */
    }
    send({ type: 'SWIPE_CANCEL', pointerId: event.pointerId })
  }

  const handleStageLostPointerCapture = (event: PointerEvent<HTMLDivElement>) => {
    if (activePointerId.current !== null && activePointerId.current !== event.pointerId) return
    activePointerId.current = null
    send({ type: 'SWIPE_CANCEL', pointerId: event.pointerId })
  }

  const handleStageTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    if (activePointerId.current !== null || swipeLocked) return
    if (event.touches.length !== 1) {
      if (state.context.swiping && state.context.swipePointerId === TOUCH_POINTER_ID) {
        send({ type: 'SWIPE_CANCEL', pointerId: TOUCH_POINTER_ID })
      }
      return
    }
    if (state.context.swiping) return
    const touch = event.touches[0]
    if (!touch || shouldIgnoreSwipeTarget(event.target, touch.clientY)) return
    send({ type: 'SWIPE_START', pointerId: TOUCH_POINTER_ID, clientX: touch.clientX, clientY: touch.clientY })
  }

  const handleStageTouchMove = (event: TouchEvent<HTMLDivElement>) => {
    if (activePointerId.current !== null || swipeLocked) return
    if (event.touches.length !== 1) {
      if (state.context.swiping && state.context.swipePointerId === TOUCH_POINTER_ID) {
        send({ type: 'SWIPE_CANCEL', pointerId: TOUCH_POINTER_ID })
      }
      return
    }
    const touch = event.touches[0]
    if (!touch) return
    send({ type: 'SWIPE_MOVE', pointerId: TOUCH_POINTER_ID, clientX: touch.clientX, clientY: touch.clientY })
  }

  const handleStageTouchEnd = (event: TouchEvent<HTMLDivElement>) => {
    if (activePointerId.current !== null) return
    const touch = event.changedTouches[0]
    send({ type: 'SWIPE_END', pointerId: TOUCH_POINTER_ID, clientX: touch?.clientX })
  }

  const handleStageTouchCancel = () => {
    if (activePointerId.current === null) send({ type: 'SWIPE_CANCEL', pointerId: TOUCH_POINTER_ID })
  }

  return (
    <div className={`chat-image-carousel ${stylex.props(styles.gallery).className}`} dir="ltr">
      <div
        onKeyDown={(event) =>
          arrowKey(event, current, (index) =>
            goInline(index, event.target instanceof Element && Boolean(event.target.closest('.image-part__preview, .video-part__expand'))),
          )
        }
        onScrollCapture={(event) => {
          const track = event.target
          if (track instanceof HTMLElement && track.clientWidth && track.firstElementChild?.getAttribute('aria-roledescription') === 'slide') {
            send({ type: 'SET_VISIBLE', index: Math.round(track.scrollLeft / track.clientWidth) })
          }
        }}
      >
        <Carousel ref={rail} xstyle={styles.rail} aria-label="Chat images" gap={0} hasSnap hasEdgeFade={false} hasButtons={false}>
          {Children.map(children, (child, index) => (
            <div {...stylex.props(styles.slide)}>
              <ImageSlideContext.Provider
                value={{
                  expand: () => openLightbox(index),
                  // The last viewed slide still owns its portal until the lightbox finishes exiting.
                  expandedTarget: (zoomed ?? current) === index ? expandedTarget : null,
                  slideDirection: direction,
                  setSwipeLocked,
                }}
              >
                {child}
              </ImageSlideContext.Provider>
            </div>
          ))}
        </Carousel>
        <ImageControls index={current} count={count} go={goInline} />
      </div>
      <AnimatePresence initial={false}>
        {zoomed !== null && (
          <ImageLightbox
            onClose={closeLightbox}
            onKeyDown={(event) => arrowKey(event, zoomed, goExpanded)}
            swipeLocked={swipeLocked}
            setSwipeLocked={setSwipeLocked}
          >
            <div
              className={`chat-image-carousel__expanded ${stylex.props(styles.expandedStage, swipeLocked ? styles.expandedStageLocked : styles.expandedStageSwipeable).className}`}
              ref={setExpandedTarget}
              data-swipe-locked={swipeLocked ? 'true' : 'false'}
              style={swipeOffsetX ? { transform: `translate3d(${swipeOffsetX}px, 0, 0)` } : undefined}
              onPointerDown={handleStagePointerDown}
              onPointerMove={handleStagePointerMove}
              onPointerUp={handleStagePointerUp}
              onPointerCancel={handleStagePointerCancel}
              onLostPointerCapture={handleStageLostPointerCapture}
              onTouchStart={handleStageTouchStart}
              onTouchMove={handleStageTouchMove}
              onTouchEnd={handleStageTouchEnd}
              onTouchCancel={handleStageTouchCancel}
            />
            <ImageControls index={zoomed} count={count} go={goExpanded} expanded />
          </ImageLightbox>
        )}
      </AnimatePresence>
    </div>
  )
}

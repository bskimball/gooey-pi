import * as stylex from '@stylexjs/stylex'
import { useMachine } from '@xstate/react'
import { styles as transcriptStyles } from 'apex-ui/styles/transcript.stylex'
import { AnimatePresence, motion } from 'motion/react'
import {
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
  type WheelEvent,
} from 'react'
import { createPortal } from 'react-dom'
import type { MessagePart } from '@/types/api'
import { useInstantMotion } from '../ContentMotion'
import { ArrowsOutSimple, Minus, Plus } from '../icons'
import { ApexButton, IconButton } from '../ui'
import { ImageCarousel, ImageLightbox, ImageSlideContext, LightboxContext, pauseMediaElements } from './ImageCarousel'
import { isMediaZoomed, lightboxZoomMachine, numericMediaZoom } from './mediaLightboxMachine'

type ImagePart = Extract<MessagePart, { type: 'image' }>
interface PreviewStyles {
  xstyle?: stylex.StyleXStyles
  imageXstyle?: stylex.StyleXStyles
}

const styles = stylex.create({
  expandedImageWrap: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 10,
    maxWidth: '100%',
  },
  expandedViewport: {
    position: 'relative',
    display: 'grid',
    placeItems: 'center',
    maxWidth: 'calc(100vw - 88px)',
    maxHeight: 'calc(100vh - 156px)',
    overflow: 'hidden',
    borderRadius: 'var(--radius-sm)',
  },
  expandedViewportActual: {
    display: 'flex',
    overflow: 'auto',
  },
  expandedViewportZoomIn: { cursor: 'zoom-in' },
  expandedViewportGrab: { cursor: 'grab', touchAction: 'none' },
  expandedViewportGrabbing: { cursor: 'grabbing', touchAction: 'none' },
  expandedImageFit: {
    maxWidth: 'calc(100vw - 88px)',
    maxHeight: 'calc(100vh - 156px)',
    userSelect: 'none',
  },
  expandedImageActual: {
    maxWidth: 'none',
    maxHeight: 'none',
    width: 'auto',
    height: 'auto',
    flexShrink: 0,
    margin: 'auto',
    userSelect: 'none',
  },
  zoomToolbar: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    paddingBlock: 4,
    paddingInline: 8,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'var(--border-strong)',
    borderRadius: 'var(--radius-md)',
    backgroundColor: 'var(--surface-raised)',
    boxShadow: '0 4px 16px rgba(0,0,0,.28)',
  },
  zoomReadout: {
    minWidth: '4.5ch',
    textAlign: 'center',
    fontSize: 'var(--fs-meta)',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--text-secondary)',
  },
  videoCard: {
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 'min(100%, 560px)',
    marginBlock: 10,
    overflow: 'hidden',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'var(--border)',
    borderRadius: 'var(--radius-lg)',
    backgroundColor: '#090909',
  },
  videoCardInSlide: {
    width: '100%',
    height: '100%',
    marginBlock: 0,
    borderWidth: 0,
    borderRadius: 'var(--radius-md)',
  },
  videoElement: {
    display: 'block',
    width: '100%',
    maxWidth: '100%',
    maxHeight: 440,
    objectFit: 'contain',
    backgroundColor: '#090909',
  },
  videoElementInSlide: {
    height: '100%',
    maxHeight: '100%',
  },
  videoExpandButton: {
    position: 'absolute',
    zIndex: 2,
    top: 8,
    right: 8,
    color: '#fff',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'rgba(255,255,255,.22)',
    backgroundColor: {
      default: 'rgba(10,10,10,.68)',
      ':hover': 'rgba(10,10,10,.9)',
      ':focus-visible': 'rgba(10,10,10,.9)',
    },
    backdropFilter: 'blur(6px)',
  },
  expandedVideoWrap: {
    display: 'grid',
    placeItems: 'center',
    maxWidth: 'calc(100vw - 88px)',
    maxHeight: 'calc(100vh - 140px)',
  },
  expandedVideo: {
    display: 'block',
    maxWidth: 'calc(100vw - 88px)',
    maxHeight: 'calc(100vh - 140px)',
    borderRadius: 'var(--radius-sm)',
    backgroundColor: '#090909',
    boxShadow: '0 18px 60px rgba(0,0,0,.48)',
    objectFit: 'contain',
  },
})

/** Render an adjacent run once, at the position of its first attachment. */
export function imageRunAt(parts: MessagePart[], start: number, key: string) {
  if (parts[start - 1]?.type === 'image') return null
  const images: ImagePart[] = []
  for (let i = start; i < parts.length; i++) {
    const part = parts[i]
    if (part.type !== 'image') break
    images.push(part)
  }
  return <ImageParts key={key} images={images} />
}

export function ImageParts({ images, alt = 'Chat image', ...stylesProps }: PreviewStyles & { images?: ImagePart[]; alt?: string }) {
  if (!images?.length) return null
  const slides = images.map((image, index) => <PartPreview key={image.partId ?? index} image={image} alt={alt} {...stylesProps} />)
  return slides.length === 1 ? slides[0] : <ImageCarousel>{slides}</ImageCarousel>
}

function PartPreview({ image, alt, ...stylesProps }: PreviewStyles & { image: ImagePart; alt: string }) {
  const source = useMemo(() => {
    if (
      image.dataTruncated ||
      !image.data ||
      !/^image\/(png|jpeg|gif|webp)$/i.test(image.mimeType ?? '') ||
      !/^[a-z\d+/=\s]+$/i.test(image.data)
    ) {
      return undefined
    }
    return `data:${image.mimeType};base64,${image.data.replace(/\s/g, '')}`
  }, [image])
  return <TranscriptImage source={source} alt={alt} {...stylesProps} />
}

function ExpandedImage({
  source,
  alt,
  slideDirection = 0,
  setSwipeLocked: slideSetSwipeLocked,
}: {
  source: string
  alt: string
  slideDirection?: -1 | 0 | 1
  setSwipeLocked?(locked: boolean): void
}) {
  const instant = useInstantMotion()
  const lightbox = useContext(LightboxContext)
  const setSwipeLocked = slideSetSwipeLocked ?? lightbox?.setSwipeLocked
  const [state, send] = useMachine(lightboxZoomMachine)
  const { zoom, panX, panY, dragging } = state.context
  const imgRef = useRef<HTMLImageElement>(null)
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null)
  const zoomed = isMediaZoomed(zoom)
  const isFit = zoom === 'fit'
  const isActualSize = zoom === 1
  const scale = numericMediaZoom(zoom)
  const zoomLabel = isFit ? 'Fit' : `${Math.round(zoom * 100)}%`

  useEffect(() => {
    send({ type: 'RESET' })
    const img = imgRef.current
    if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
      setNaturalSize({ width: img.naturalWidth, height: img.naturalHeight })
    } else {
      setNaturalSize(null)
    }
  }, [source, send])

  useEffect(() => {
    setSwipeLocked?.(zoomed)
    return () => {
      setSwipeLocked?.(false)
    }
  }, [setSwipeLocked, zoomed])

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return
      if (event.target instanceof HTMLElement && event.target.closest('input, textarea, select')) return
      if (event.key === '+' || event.key === '=') {
        event.preventDefault()
        send({ type: 'ZOOM_IN' })
      } else if (event.key === '-' || event.key === '_') {
        event.preventDefault()
        send({ type: 'ZOOM_OUT' })
      } else if (event.key === '0') {
        event.preventDefault()
        send({ type: 'ZOOM_FIT' })
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [send])

  const handleWheel = (event: WheelEvent<HTMLDivElement>) => {
    event.preventDefault()
    send({ type: 'WHEEL_ZOOM', deltaY: event.deltaY })
  }

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!zoomed) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    event.stopPropagation()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    send({ type: 'PAN_START', pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY })
  }

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!zoomed) return
    event.stopPropagation()
    send({ type: 'PAN_MOVE', pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY })
  }

  const handlePointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (!zoomed) return
    event.stopPropagation()
    send({ type: 'PAN_END', pointerId: event.pointerId })
  }

  const liveWidth = naturalSize?.width || imgRef.current?.naturalWidth || 0
  const liveHeight = naturalSize?.height || imgRef.current?.naturalHeight || 0
  const imageStyle: CSSProperties | undefined = isFit
    ? undefined
    : {
        ...(liveWidth > 0 && liveHeight > 0
          ? { width: `${liveWidth}px`, height: `${liveHeight}px` }
          : undefined),
        transform: `translate3d(${panX}px, ${panY}px, 0) scale(${zoom})`,
        transformOrigin: 'center center',
      }

  return (
    <div {...stylex.props(styles.expandedImageWrap)}>
      <motion.div
        key={source}
        className={`image-lightbox__viewport ${stylex.props(
          styles.expandedViewport,
          isActualSize && styles.expandedViewportActual,
          dragging ? styles.expandedViewportGrabbing : zoomed ? styles.expandedViewportGrab : styles.expandedViewportZoomIn,
        ).className}`}
        data-zoom={isFit ? 'fit' : String(zoom)}
        data-size-mode={isFit ? 'fit' : 'actual'}
        data-pan-x={String(panX)}
        data-pan-y={String(panY)}
        initial={instant ? false : { opacity: 0.65, x: slideDirection * 24 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
        onWheel={handleWheel}
        onDoubleClick={() => send({ type: 'TOGGLE_DOUBLE_CLICK' })}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onLostPointerCapture={handlePointerUp}
      >
        <img
          ref={imgRef}
          className={`image-lightbox__image ${stylex.props(
            transcriptStyles.imageLightboxImage,
            isFit ? styles.expandedImageFit : styles.expandedImageActual,
          ).className}`}
          src={source}
          alt={alt}
          draggable={false}
          style={imageStyle}
          onLoad={(event) => {
            const { naturalWidth, naturalHeight } = event.currentTarget
            if (naturalWidth > 0 && naturalHeight > 0) {
              setNaturalSize({ width: naturalWidth, height: naturalHeight })
            }
          }}
        />
      </motion.div>
      <div
        className={`image-lightbox__toolbar ${stylex.props(styles.zoomToolbar).className}`}
        data-lightbox-controls="true"
        role="toolbar"
        aria-label="Image zoom controls"
      >
        <IconButton
          label="Zoom out"
          size="small"
          disabled={scale <= 0.5}
          onClick={() => send({ type: 'ZOOM_OUT' })}
        >
          <Minus size={14} />
        </IconButton>
        <span className={`image-lightbox__zoom-readout ${stylex.props(styles.zoomReadout).className}`} aria-live="polite">
          {zoomLabel}
        </span>
        <IconButton
          label="Zoom in"
          size="small"
          disabled={scale >= 3}
          onClick={() => send({ type: 'ZOOM_IN' })}
        >
          <Plus size={14} />
        </IconButton>
        <ApexButton
          compact
          variant={zoom === 1 ? 'primary' : 'quiet'}
          onClick={() => send({ type: 'ZOOM_ACTUAL' })}
        >
          100%
        </ApexButton>
        <ApexButton
          compact
          variant={zoom === 'fit' ? 'primary' : 'quiet'}
          onClick={() => send({ type: 'ZOOM_FIT' })}
        >
          Fit
        </ApexButton>
      </div>
    </div>
  )
}

function ExpandedVideo({
  source,
  mimeType,
  alt,
  slideDirection = 0,
  setSwipeLocked: slideSetSwipeLocked,
}: {
  source: string
  mimeType?: string
  alt: string
  slideDirection?: -1 | 0 | 1
  setSwipeLocked?(locked: boolean): void
}) {
  const instant = useInstantMotion()
  const lightbox = useContext(LightboxContext)
  const setSwipeLocked = slideSetSwipeLocked ?? lightbox?.setSwipeLocked
  const videoRef = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    setSwipeLocked?.(false)
  }, [setSwipeLocked])

  useEffect(() => {
    const video = videoRef.current
    return () => {
      if (video && typeof video.pause === 'function') {
        try {
          video.pause()
        } catch {
          /* jsdom without HTMLMediaElement.pause implementation */
        }
      }
    }
  }, [source])

  return (
    <motion.div
      key={source}
      className={`image-lightbox__video-wrap ${stylex.props(styles.expandedVideoWrap).className}`}
      initial={instant ? false : { opacity: 0.65, x: slideDirection * 24 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
    >
      <video
        ref={videoRef}
        className={`image-lightbox__video ${stylex.props(styles.expandedVideo).className}`}
        src={source}
        crossOrigin={typeof window !== 'undefined' && window.location?.protocol === 'file:' ? undefined : 'anonymous'}
        data-mime-type={mimeType}
        aria-label={alt}
        controls
        playsInline
        preload="metadata"
      />
    </motion.div>
  )
}

export function TranscriptImage({
  source,
  alt,
  placeholder,
  previewLabel = 'Expand image',
  xstyle,
  imageXstyle,
}: PreviewStyles & { source?: string; alt: string; placeholder?: ReactNode; previewLabel?: string }) {
  const [open, setOpen] = useState(false)
  const [failedSource, setFailedSource] = useState<string>()
  const slide = useContext(ImageSlideContext)
  const fallback = placeholder ?? (
    <span className={`image-part--unavailable ${stylex.props(transcriptStyles.imagePartUnavailable).className}`}>
      Image attachment unavailable
    </span>
  )
  const available = source && source !== failedSource
  const expandedImage = available ? (
    <ExpandedImage
      source={source}
      alt={alt}
      slideDirection={slide?.slideDirection ?? 0}
      setSwipeLocked={slide?.setSwipeLocked}
    />
  ) : (
    fallback
  )

  return (
    <>
      {available ? (
        <button
          type="button"
          className={`image-part__preview ${stylex.props(transcriptStyles.imagePartPreview, xstyle).className}`}
          aria-label={previewLabel}
          onClick={slide?.expand ?? (() => setOpen(true))}
        >
          <img
            className={`image-part ${stylex.props(transcriptStyles.imagePart, imageXstyle).className}`}
            src={source}
            alt={alt}
            loading={slide ? 'lazy' : undefined}
            onError={() => setFailedSource(source)}
          />
        </button>
      ) : (
        fallback
      )}
      {slide?.expandedTarget && createPortal(expandedImage, slide.expandedTarget)}
      <AnimatePresence initial={false}>{open && <ImageLightbox onClose={() => setOpen(false)}>{expandedImage}</ImageLightbox>}</AnimatePresence>
    </>
  )
}

export function TranscriptVideo({
  source,
  mimeType,
  alt,
  placeholder,
  xstyle,
}: {
  source?: string
  mimeType?: string
  alt: string
  placeholder?: ReactNode
  xstyle?: stylex.StyleXStyles
}) {
  const [open, setOpen] = useState(false)
  const [failedSource, setFailedSource] = useState<string>()
  const slide = useContext(ImageSlideContext)
  const cardRef = useRef<HTMLDivElement>(null)
  const fallback = placeholder ?? (
    <span className={`image-part--unavailable ${stylex.props(transcriptStyles.imagePartUnavailable).className}`}>
      Video attachment unavailable
    </span>
  )
  const available = Boolean(source && source !== failedSource)

  useEffect(() => {
    const card = cardRef.current
    return () => {
      pauseMediaElements(card)
    }
  }, [source])

  const handleExpand = () => {
    pauseMediaElements(cardRef.current)
    if (slide) slide.expand()
    else setOpen(true)
  }

  const expandedVideo =
    available && source ? (
      <ExpandedVideo
        source={source}
        mimeType={mimeType}
        alt={alt}
        slideDirection={slide?.slideDirection ?? 0}
        setSwipeLocked={slide?.setSwipeLocked}
      />
    ) : (
      fallback
    )

  return (
    <>
      {available && source ? (
        <div
          ref={cardRef}
          className={`video-part__preview ${stylex.props(styles.videoCard, Boolean(slide) && styles.videoCardInSlide, xstyle).className}`}
        >
          <video
            className={`video-part ${stylex.props(styles.videoElement, Boolean(slide) && styles.videoElementInSlide).className}`}
            src={source}
            crossOrigin={typeof window !== 'undefined' && window.location?.protocol === 'file:' ? undefined : 'anonymous'}
            data-mime-type={mimeType}
            aria-label={alt}
            controls
            playsInline
            preload="metadata"
            onError={() => setFailedSource(source)}
          />
          <IconButton
            label="Expand video"
            size="small"
            className="video-part__expand"
            xstyle={styles.videoExpandButton}
            onClick={handleExpand}
          >
            <ArrowsOutSimple size={14} />
          </IconButton>
        </div>
      ) : (
        fallback
      )}
      {slide?.expandedTarget && createPortal(expandedVideo, slide.expandedTarget)}
      <AnimatePresence initial={false}>{open && <ImageLightbox onClose={() => setOpen(false)}>{expandedVideo}</ImageLightbox>}</AnimatePresence>
    </>
  )
}

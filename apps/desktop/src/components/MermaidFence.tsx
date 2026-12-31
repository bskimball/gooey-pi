import * as stylex from '@stylexjs/stylex'
import { Banner } from '@astryxdesign/core/Banner'
import { useMachine } from '@xstate/react'
import { useEffect, useRef } from 'react'
import { styles as markdownStyles } from 'apex-ui/styles/markdown.stylex'
import { StreamingWidgetSkeleton } from 'apex-ui/RichWidgets'
import { parseSanitizedMermaidSvg } from '@/lib/mermaid-svg'
import { AnimatePresence } from 'motion/react'
import { SurfaceSwap, useInstantMotion } from './ContentMotion'
import { ArrowsOutSimple, Check, Code, Copy, Eye, Minus, Plus } from './icons'
import { mermaidFenceMachine, type MermaidZoom } from './mermaidFenceMachine'
import { ImageLightbox } from './transcript/ImageCarousel'
import { ApexButton, IconButton } from './ui'

const styles = stylex.create({
  card: {
    marginTop: 0,
    marginRight: 0,
    marginBottom: 20,
    marginLeft: 0,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'var(--border)',
    borderRadius: 'var(--radius-md)',
    backgroundColor: 'var(--canvas)',
    overflow: 'hidden',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingTop: 6,
    paddingRight: 8,
    paddingBottom: 6,
    paddingLeft: 12,
    borderBottomWidth: 1,
    borderBottomStyle: 'solid',
    borderBottomColor: 'var(--border)',
    backgroundColor: 'var(--surface-subtle)',
  },
  label: {
    fontSize: 'var(--fs-micro)',
    fontWeight: 600,
    letterSpacing: '0.04em',
    textTransform: 'uppercase',
    color: 'var(--text-secondary)',
  },
  actions: {
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    flexWrap: 'wrap',
  },
  stage: {
    paddingTop: 14,
    paddingRight: 16,
    paddingBottom: 14,
    paddingLeft: 16,
    overflowX: 'auto',
    overflowY: 'auto',
    maxHeight: 460,
    cursor: 'zoom-in',
  },
  sourcePre: {
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    borderWidth: 0,
    borderRadius: 0,
  },
  errorWrap: {
    paddingTop: 10,
    paddingRight: 12,
    paddingBottom: 8,
    paddingLeft: 12,
  },
  lightboxSurface: {
    display: 'flex',
    flexDirection: 'column',
    width: 'min(92vw, 1360px)',
    maxHeight: '84vh',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'var(--border-strong)',
    borderRadius: 'var(--radius-lg)',
    backgroundColor: 'var(--canvas)',
    boxShadow: 'var(--shadow-elevation-high)',
    overflow: 'hidden',
  },
  lightboxToolbar: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingTop: 8,
    paddingRight: 12,
    paddingBottom: 8,
    paddingLeft: 14,
    borderBottomWidth: 1,
    borderBottomStyle: 'solid',
    borderBottomColor: 'var(--border)',
    backgroundColor: 'var(--surface-subtle)',
  },
  lightboxCanvas: {
    flex: 1,
    minHeight: 240,
    overflow: 'auto',
    paddingTop: 24,
    paddingRight: 28,
    paddingBottom: 24,
    paddingLeft: 28,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'safe center',
  },
  zoomReadout: {
    minWidth: '4.5ch',
    textAlign: 'center',
    fontSize: 'var(--fs-meta)',
    fontVariantNumeric: 'tabular-nums',
    color: 'var(--text-secondary)',
  },
})

function intrinsicSvgSize(svg: SVGSVGElement): { width: number; height: number } | null {
  const viewBox = svg.getAttribute('viewBox')
  if (viewBox) {
    const parts = viewBox
      .trim()
      .split(/[\s,]+/)
      .map(Number)
    if (parts.length === 4 && Number.isFinite(parts[2]) && Number.isFinite(parts[3]) && parts[2] > 0 && parts[3] > 0) {
      return { width: parts[2], height: parts[3] }
    }
  }
  const w = Number.parseFloat(svg.getAttribute('width') ?? '')
  const h = Number.parseFloat(svg.getAttribute('height') ?? '')
  if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) return { width: w, height: h }
  return null
}

function applySvgPresentation(svg: SVGSVGElement, mode: 'inline' | 'lightbox', zoom: MermaidZoom): void {
  const intrinsic = intrinsicSvgSize(svg)
  svg.style.display = 'block'
  svg.style.margin = '0 auto'
  if (mode === 'inline') {
    svg.style.maxWidth = '100%'
    svg.style.height = 'auto'
    svg.style.width = intrinsic ? `${intrinsic.width}px` : '100%'
    return
  }
  if (zoom === 'fit') {
    // Expand to fill the spacious lightbox cleanly without distorting aspect ratio.
    svg.style.width = '100%'
    svg.style.maxWidth = '100%'
    svg.style.height = 'auto'
    svg.style.maxHeight = '70vh'
    return
  }
  svg.style.maxWidth = 'none'
  svg.style.maxHeight = 'none'
  if (intrinsic) {
    svg.style.width = `${Math.round(intrinsic.width * zoom)}px`
    svg.style.height = `${Math.round(intrinsic.height * zoom)}px`
  } else {
    svg.style.width = `${Math.round(zoom * 100)}%`
    svg.style.height = 'auto'
  }
}

type Props = {
  source: string
  xstyle?: stylex.StyleXStyles
  sourceXstyle?: stylex.StyleXStyles
}

function SanitizedSvgHost({ svg, mode, zoom = 'fit' }: { svg: string; mode: 'inline' | 'lightbox'; zoom?: MermaidZoom }) {
  const hostRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    try {
      const parsed = parseSanitizedMermaidSvg(svg)
      const imported = document.importNode(parsed, true)
      applySvgPresentation(imported, mode, zoom)
      host.replaceChildren(imported)
    } catch {
      host.replaceChildren()
    }
  }, [svg, mode, zoom])
  return <div ref={hostRef} />
}

export function MermaidFence(props: Props) {
  return <MermaidFenceCard key={props.source} {...props} />
}

function MermaidFenceCard({ source, xstyle, sourceXstyle }: Props) {
  const instant = useInstantMotion()
  const [state, send] = useMachine(mermaidFenceMachine, { input: { source } })
  const { svg, error, showSource, lightboxOpen, zoom } = state.context
  const renderState = state.value.render
  const copied = state.value.copy === 'copied'
  const trimmedSource = source.replace(/\n$/, '')
  const zoomLabel = zoom === 'fit' ? 'Fit' : `${Math.round(zoom * 100)}%`

  return (
    <>
      <figure className={`mermaid-preview ${stylex.props(styles.card, xstyle).className ?? ''}`}>
        <div {...stylex.props(styles.header)}>
          <span {...stylex.props(styles.label)}>Mermaid</span>
          <div {...stylex.props(styles.actions)}>
            {renderState === 'ready' ? (
              <>
                <ApexButton compact variant="quiet" icon={showSource ? <Eye size={13} /> : <Code size={13} />} onClick={() => send({ type: 'TOGGLE_SOURCE' })}>
                  {showSource ? 'Diagram' : 'Source'}
                </ApexButton>
                {!showSource ? (
                  <ApexButton compact variant="quiet" icon={<ArrowsOutSimple size={13} />} onClick={() => send({ type: 'OPEN_LIGHTBOX' })}>
                    Enlarge
                  </ApexButton>
                ) : null}
              </>
            ) : null}
            <ApexButton compact variant="quiet" icon={copied ? <Check size={13} /> : <Copy size={13} />} onClick={() => send({ type: 'COPY' })}>
              {copied ? 'Copied' : 'Copy'}
            </ApexButton>
          </div>
        </div>

        {renderState === 'loading' ? (
          <StreamingWidgetSkeleton label="Rendering diagram…" />
        ) : renderState === 'error' ? (
          <>
            <div {...stylex.props(styles.errorWrap)}>
              <Banner status="warning" title="Could not render Mermaid diagram" description={error ?? undefined} />
            </div>
            <pre {...stylex.props(markdownStyles.pre, sourceXstyle, styles.sourcePre)} dir="ltr">
              <code {...stylex.props(markdownStyles.code, markdownStyles.blockCode)}>{trimmedSource}</code>
            </pre>
          </>
        ) : (
          <SurfaceSwap contentKey={showSource ? 'source' : 'diagram'} instant={instant}>
            {showSource ? (
              <pre {...stylex.props(markdownStyles.pre, sourceXstyle, styles.sourcePre)} dir="ltr">
                <code {...stylex.props(markdownStyles.code, markdownStyles.blockCode)}>{trimmedSource}</code>
              </pre>
            ) : (
              <div {...stylex.props(styles.stage)} title="Click to enlarge diagram" onClick={() => send({ type: 'OPEN_LIGHTBOX' })}>
                {svg ? <SanitizedSvgHost svg={svg} mode="inline" /> : null}
              </div>
            )}
          </SurfaceSwap>
        )}
      </figure>

      <AnimatePresence initial={false}>
        {lightboxOpen && svg ? (
          <ImageLightbox onClose={() => send({ type: 'CLOSE_LIGHTBOX' })}>
            <div className={`mermaid-lightbox ${stylex.props(styles.lightboxSurface).className ?? ''}`}>
              <div {...stylex.props(styles.lightboxToolbar)}>
                <span {...stylex.props(styles.label)}>Mermaid Diagram</span>
                <div {...stylex.props(styles.actions)}>
                  <IconButton label="Zoom out" size="small" onClick={() => send({ type: 'ZOOM_OUT' })}>
                    <Minus size={14} />
                  </IconButton>
                  <span {...stylex.props(styles.zoomReadout)} aria-live="polite">
                    {zoomLabel}
                  </span>
                  <IconButton label="Zoom in" size="small" onClick={() => send({ type: 'ZOOM_IN' })}>
                    <Plus size={14} />
                  </IconButton>
                  <ApexButton compact variant={zoom === 1 ? 'primary' : 'quiet'} onClick={() => send({ type: 'ZOOM_ACTUAL' })}>
                    100%
                  </ApexButton>
                  <ApexButton compact variant={zoom === 'fit' ? 'primary' : 'quiet'} onClick={() => send({ type: 'ZOOM_FIT' })}>
                    Fit
                  </ApexButton>
                  <ApexButton compact variant="quiet" icon={copied ? <Check size={13} /> : <Copy size={13} />} onClick={() => send({ type: 'COPY' })}>
                    {copied ? 'Copied' : 'Copy'}
                  </ApexButton>
                </div>
              </div>
              <div {...stylex.props(styles.lightboxCanvas)}>
                <SanitizedSvgHost svg={svg} mode="lightbox" zoom={zoom} />
              </div>
            </div>
          </ImageLightbox>
        ) : null}
      </AnimatePresence>
    </>
  )
}

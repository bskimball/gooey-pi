import * as stylex from '@stylexjs/stylex'
import { Banner } from '@astryxdesign/core/Banner'
import { useMachine } from '@xstate/react'
import { useEffect, useRef } from 'react'
import { styles as markdownStyles } from 'apex-ui/styles/markdown.stylex'
import { StreamingWidgetSkeleton } from 'apex-ui/RichWidgets'
import { parseSanitizedMermaidSvg } from '@/lib/mermaid-svg'
import { SurfaceSwap, useInstantMotion } from './ContentMotion'
import { ArrowsInSimple, ArrowsOutSimple, Check, Code, Copy, Eye } from './icons'
import { mermaidFenceMachine } from './mermaidFenceMachine'
import { ApexButton } from './ui'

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
  },
  enlarged: {
    maxHeight: 780,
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
})

type Props = {
  source: string
  xstyle?: stylex.StyleXStyles
  sourceXstyle?: stylex.StyleXStyles
}

function SanitizedSvgHost({ svg }: { svg: string }) {
  const hostRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    try {
      const parsed = parseSanitizedMermaidSvg(svg)
      host.replaceChildren(document.importNode(parsed, true))
    } catch {
      host.replaceChildren()
    }
  }, [svg])
  return <div ref={hostRef} />
}

export function MermaidFence(props: Props) {
  return <MermaidFenceCard key={props.source} {...props} />
}

function MermaidFenceCard({ source, xstyle, sourceXstyle }: Props) {
  const instant = useInstantMotion()
  const [state, send] = useMachine(mermaidFenceMachine, { input: { source } })
  const { svg, error, showSource, enlarged } = state.context
  const renderState = state.value.render
  const copied = state.value.copy === 'copied'
  const trimmedSource = source.replace(/\n$/, '')

  return (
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
                <ApexButton
                  compact
                  variant="quiet"
                  icon={enlarged ? <ArrowsInSimple size={13} /> : <ArrowsOutSimple size={13} />}
                  aria-pressed={enlarged}
                  onClick={() => send({ type: 'TOGGLE_SIZE' })}
                >
                  {enlarged ? 'Fit' : 'Enlarge'}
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
            <div {...stylex.props(styles.stage, enlarged && styles.enlarged)}>{svg ? <SanitizedSvgHost svg={svg} /> : null}</div>
          )}
        </SurfaceSwap>
      )}
    </figure>
  )
}

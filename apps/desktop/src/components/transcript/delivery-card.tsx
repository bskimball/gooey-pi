import * as stylex from '@stylexjs/stylex'
import { styles as transcriptStyles } from 'apex-ui/styles/transcript.stylex'
import { AnimatePresence, motion } from 'motion/react'
import { memo, useId, useState } from 'react'
import { CaretRight, Check } from '../icons'
import { collapseMotionProps, useInstantMotion } from '../ContentMotion'
import { MarkdownText } from '../MarkdownText'

export interface DeliveryFooter {
  verified: string
  delivery: string
}

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/
const HR_RE = /^ {0,3}(?:[-*_]\s*){3,}$/
const MARKER_RE =
  /^\s*(?:[-*+]\s+)?(?:\*\*(Verified|Delivery):\*\*|\*\*(Verified|Delivery)\*\*\s*:|(Verified|Delivery):)(?:\s*(.*))?$/
const HEADING_RE = /^ {0,3}#{1,6}\s/
const LIST_OR_INDENT_RE = /^(?:\s{2,}|\t|\s*[-*+]\s+|\s*\d+\.\s+)/

interface ParsedMarker {
  kind: 'verified' | 'delivery'
  lineIndex: number
  inlineText: string
}

function matchMarker(line: string, lineIndex: number): ParsedMarker | null {
  const match = MARKER_RE.exec(line)
  if (!match) return null
  const label = match[1] ?? match[2] ?? match[3]
  if (!label) return null
  return {
    kind: label === 'Verified' ? 'verified' : 'delivery',
    lineIndex,
    inlineText: (match[4] ?? '').trim(),
  }
}

function cleanSectionText(inlineText: string, continuationLines: string[]): string {
  const rest = continuationLines.join('\n').trim()
  if (inlineText && rest) return `${inlineText}\n${rest}`
  return inlineText || rest
}

/**
 * Extracts a trailing `Verified:` + `Delivery:` closing footer from settled assistant markdown.
 * Requires both labels outside fenced code blocks at the end of the text so normal prose is untouched.
 */
export function splitDeliveryFooter(text: string): { body: string; footer: DeliveryFooter | null } {
  if (!text.includes('Verified') || !text.includes('Delivery')) {
    return { body: text, footer: null }
  }

  const lines = text.split(/\r?\n/)
  const outsideFence = Array.from<boolean>({ length: lines.length }).fill(true)
  let fenceChar: string | null = null
  let fenceLen = 0

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const fence = FENCE_RE.exec(line)
    if (fence) {
      const marker = fence[1]
      if (!fenceChar) {
        fenceChar = marker[0]
        fenceLen = marker.length
        outsideFence[i] = false
        continue
      }
      if (marker[0] === fenceChar && marker.length >= fenceLen && /^\s*$/.test(line.slice(fence[0].length))) {
        outsideFence[i] = false
        fenceChar = null
        fenceLen = 0
        continue
      }
    }
    if (fenceChar) outsideFence[i] = false
  }

  let lastVerified: ParsedMarker | null = null
  let lastDelivery: ParsedMarker | null = null
  for (let i = 0; i < lines.length; i += 1) {
    if (!outsideFence[i]) continue
    const marker = matchMarker(lines[i], i)
    if (!marker) continue
    if (marker.kind === 'verified') lastVerified = marker
    else lastDelivery = marker
  }

  if (!lastVerified || !lastDelivery) return { body: text, footer: null }

  const [first, second] =
    lastVerified.lineIndex < lastDelivery.lineIndex
      ? [lastVerified, lastDelivery]
      : [lastDelivery, lastVerified]

  // Ensure neither section contains a fenced block or markdown heading.
  for (let i = first.lineIndex; i < lines.length; i += 1) {
    if (!outsideFence[i] || HEADING_RE.test(lines[i])) {
      return { body: text, footer: null }
    }
  }

  // After the second marker, reject if a blank line is followed by non-list, non-indented prose
  // (which means the markers were mid-message rather than a trailing footer).
  let sawBlankAfterSecond = false
  for (let i = second.lineIndex + 1; i < lines.length; i += 1) {
    const line = lines[i]
    if (!line.trim()) {
      sawBlankAfterSecond = true
      continue
    }
    if (sawBlankAfterSecond && !LIST_OR_INDENT_RE.test(line)) {
      return { body: text, footer: null }
    }
  }

  const firstContent = cleanSectionText(first.inlineText, lines.slice(first.lineIndex + 1, second.lineIndex))
  const secondContent = cleanSectionText(second.inlineText, lines.slice(second.lineIndex + 1))

  const verified = first.kind === 'verified' ? firstContent : secondContent
  const delivery = first.kind === 'delivery' ? firstContent : secondContent
  if (!verified || !delivery) return { body: text, footer: null }

  let bodyEnd = first.lineIndex
  while (bodyEnd > 0 && !lines[bodyEnd - 1].trim()) bodyEnd -= 1
  if (bodyEnd > 0 && outsideFence[bodyEnd - 1] && HR_RE.test(lines[bodyEnd - 1])) {
    bodyEnd -= 1
    while (bodyEnd > 0 && !lines[bodyEnd - 1].trim()) bodyEnd -= 1
  }

  return {
    body: lines.slice(0, bodyEnd).join('\n'),
    footer: { verified, delivery },
  }
}

export function deliveryStatusTag(delivery: string): string | null {
  const normalized = delivery.toLowerCase()
  const isNegated = (term: string) =>
    new RegExp(`\\b(?:not|never|un|no|without)(?:\\s+(?:yet|currently))?(?:\\s+[a-z]+\\s+(?:or|and|/))?\\s*${term}\\b`).test(normalized)
  if (/\bdeployed\b/.test(normalized) && !isNegated('deployed')) return 'Deployed'
  if (/\bpushed\b/.test(normalized) && !isNegated('pushed')) return 'Pushed'
  if (/\bcommitted\b/.test(normalized) && !isNegated('committed')) return 'Committed'
  if (/\blocal(?:\s+only|\s+workspace)?\b/.test(normalized)) return 'Local'
  return null
}

function plainPreview(markdown: string): string {
  return markdown
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[`*_~]/g, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const styles = stylex.create({
  card: {
    marginTop: 10,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'var(--border)',
    borderRadius: 'var(--radius-md)',
    backgroundColor: 'var(--surface-subtle)',
    overflow: 'hidden',
  },
  summary: {
    width: '100%',
    minHeight: 32,
    display: 'flex',
    alignItems: 'center',
    gap: 7,
    paddingBlock: 5,
    paddingInline: 9,
    borderWidth: 0,
    color: 'var(--text-secondary)',
    backgroundColor: { default: 'transparent', ':hover': 'var(--surface-hover)' },
    fontFamily: 'inherit',
    fontSize: 'var(--chat-meta)',
    textAlign: 'left',
    cursor: 'pointer',
    transition: 'background var(--fast), color var(--fast)',
    outlineWidth: { default: null, ':focus-visible': 2 },
    outlineStyle: { default: null, ':focus-visible': 'solid' },
    outlineColor: { default: null, ':focus-visible': 'var(--focus)' },
    outlineOffset: { default: null, ':focus-visible': -2 },
  },
  badge: {
    flexShrink: 0,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    paddingBlock: 1,
    paddingInline: 6,
    borderRadius: 999,
    fontSize: 'var(--fs-micro)',
    fontWeight: 550,
    lineHeight: 1.4,
  },
  verifiedBadge: {
    color: 'var(--success)',
    backgroundColor: 'color-mix(in srgb, var(--success) 12%, transparent)',
  },
  deliveryBadge: {
    color: 'var(--text-secondary)',
    backgroundColor: 'var(--surface-selected)',
  },
  preview: {
    flex: '1 1 auto',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    color: 'var(--text-tertiary)',
  },
  chevron: {
    flexShrink: 0,
    marginLeft: 'auto',
    color: 'var(--text-tertiary)',
  },
  body: {
    borderTopWidth: 1,
    borderTopStyle: 'solid',
    borderTopColor: 'var(--border)',
    paddingBlock: 9,
    paddingInline: 11,
    display: 'grid',
    gap: 8,
    backgroundColor: 'var(--canvas)',
  },
  row: {
    display: 'grid',
    gridTemplateColumns: '64px minmax(0, 1fr)',
    gap: 8,
    alignItems: 'baseline',
  },
  label: {
    color: 'var(--text-tertiary)',
    fontSize: 'var(--fs-micro)',
    fontWeight: 600,
    letterSpacing: '0.01em',
  },
  value: {
    minWidth: 0,
  },
})

export const DeliveryReceiptCard = memo(function DeliveryReceiptCard({ footer }: { footer: DeliveryFooter }) {
  const [open, setOpen] = useState(false)
  const [keyboardToggle, setKeyboardToggle] = useState(false)
  const instant = useInstantMotion() || keyboardToggle
  const contentId = useId()
  const deliveryTag = deliveryStatusTag(footer.delivery)
  const preview = plainPreview(footer.verified)

  return (
    <section
      className={[`delivery-card ${open ? 'is-open' : ''}`, stylex.props(styles.card).className].filter(Boolean).join(' ')}
      aria-label="Verification and delivery"
    >
      <button
        type="button"
        className={`delivery-card__summary ${stylex.props(styles.summary).className ?? ''}`}
        aria-expanded={open}
        aria-controls={contentId}
        onClick={(event) => {
          setKeyboardToggle(event.detail === 0)
          setOpen((value) => !value)
        }}
      >
        <span className={`delivery-card__badge delivery-card__badge--verified ${stylex.props(styles.badge, styles.verifiedBadge).className ?? ''}`}>
          <Check size={11} aria-hidden="true" />
          Verified
        </span>
        <span className={`delivery-card__badge delivery-card__badge--delivery ${stylex.props(styles.badge, styles.deliveryBadge).className ?? ''}`}>
          {deliveryTag ?? 'Delivery'}
        </span>
        {preview ? <span className={`delivery-card__preview ${stylex.props(styles.preview).className ?? ''}`}>{preview}</span> : null}
        <CaretRight
          className={`delivery-card__chevron disclosure-caret ${stylex.props(styles.chevron, transcriptStyles.disclosureCaret).className ?? ''}`}
          size={12}
        />
      </button>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div {...collapseMotionProps(instant)}>
            <div className={`delivery-card__body ${stylex.props(styles.body).className ?? ''}`} id={contentId}>
              <div className={`delivery-card__row ${stylex.props(styles.row).className ?? ''}`}>
                <span className={`delivery-card__label ${stylex.props(styles.label).className ?? ''}`}>Verified</span>
                <div className={`delivery-card__value ${stylex.props(styles.value).className ?? ''}`}>
                  <MarkdownText variant="muted" text={footer.verified} />
                </div>
              </div>
              <div className={`delivery-card__row ${stylex.props(styles.row).className ?? ''}`}>
                <span className={`delivery-card__label ${stylex.props(styles.label).className ?? ''}`}>Delivery</span>
                <div className={`delivery-card__value ${stylex.props(styles.value).className ?? ''}`}>
                  <MarkdownText variant="muted" text={footer.delivery} />
                </div>
              </div>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </section>
  )
})

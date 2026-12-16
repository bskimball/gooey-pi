import * as stylex from '@stylexjs/stylex'
import { styles as transcriptStyles } from 'apex-ui/styles/transcript.stylex'
import { AnimatePresence, motion } from 'motion/react'
import { memo, useId, useState } from 'react'
import { formatWatchBatchSummary, formatWatchEventLabel, type ParsedWatchBatch, type WatchBatchItem } from '@/lib/watch-batch'
import type { HarnessId } from '@/types/api'
import { collapseMotionProps, useInstantMotion } from '../ContentMotion'
import { Bell, CaretRight } from '../icons'
import { ApexButton } from '../ui'

const styles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    marginTop: 4,
    marginBottom: 10,
  },
  summary: {
    minHeight: 26,
    maxWidth: '100%',
    paddingBlock: 3,
    paddingInline: 8,
    gap: 6,
    borderRadius: 'var(--radius-sm)',
    color: {
      default: 'var(--text-tertiary)',
      ':hover': 'var(--text-secondary)',
    },
    fontSize: 'var(--chat-meta)',
    fontWeight: 450,
    lineHeight: 1.4,
    textAlign: 'left',
  },
  staticSummary: {
    display: 'inline-flex',
    maxWidth: '100%',
    alignItems: 'center',
    gap: 6,
    minHeight: 26,
    paddingBlock: 3,
    paddingInline: 8,
    color: 'var(--text-tertiary)',
    fontSize: 'var(--chat-meta)',
    lineHeight: 1.4,
  },
  eyebrow: {
    fontWeight: 550,
    color: 'var(--text-secondary)',
    whiteSpace: 'nowrap',
  },
  dot: {
    opacity: 0.6,
  },
  summaryDot: {
    paddingInline: 5,
  },
  label: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  chevron: {
    flexShrink: 0,
    color: 'var(--text-tertiary)',
    transitionProperty: 'transform',
    transitionDuration: '140ms',
    transitionTimingFunction: 'cubic-bezier(0.23, 1, 0.32, 1)',
  },
  chevronOpen: {
    transform: 'rotate(90deg)',
  },
  instant: {
    transitionDuration: '0ms',
  },
  disclosure: {
    maxWidth: '100%',
  },
  details: {
    marginTop: 4,
    marginLeft: 10,
    paddingLeft: 10,
    borderLeftWidth: 2,
    borderLeftStyle: 'solid',
    borderLeftColor: 'var(--border-subtle)',
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    maxWidth: 'min(calc(100% - 10px), 620px)',
    overflowWrap: 'anywhere',
  },
  item: {
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    fontSize: 'var(--chat-meta)',
    lineHeight: 1.45,
    color: 'var(--text-secondary)',
  },
  itemHeader: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
  },
  itemTitle: {
    fontWeight: 550,
    color: 'var(--text)',
  },
  itemLink: {
    maxWidth: '100%',
    whiteSpace: 'normal',
    overflowWrap: 'anywhere',
    minHeight: 20,
    paddingBlock: 0,
    paddingInline: 4,
    marginLeft: -4,
    fontSize: 'var(--chat-meta)',
    fontWeight: 550,
    color: 'var(--text)',
  },
  itemMeta: {
    color: 'var(--text-tertiary)',
  },
  itemEventWaiting: {
    color: 'var(--warning)',
  },
  itemEventFailed: {
    color: 'var(--danger)',
  },
  itemDetail: {
    color: 'var(--text-tertiary)',
    overflowWrap: 'anywhere',
  },
})

function itemHarness(sessionId: string): HarnessId {
  return sessionId.startsWith('native://') ? 'native' : 'pi'
}

function WatchBatchItemRow({ item, onOpenSessionReference }: { item: WatchBatchItem; onOpenSessionReference?(sessionId: string, harness: HarnessId): void }) {
  const title = item.title.trim() || item.sessionId
  const eventLabel = formatWatchEventLabel(item.event)
  const detail = item.dialogTitle ?? item.lastError ?? item.note
  return (
    <div className={`watch-batch__item ${stylex.props(styles.item).className ?? ''}`}>
      <div {...stylex.props(styles.itemHeader)}>
        {onOpenSessionReference && item.sessionId ? (
          <ApexButton
            variant="quiet"
            compact
            xstyle={styles.itemLink}
            aria-label={`Open session ${title}`}
            onClick={() => onOpenSessionReference(item.sessionId, itemHarness(item.sessionId))}
          >
            {title}
          </ApexButton>
        ) : (
          <span {...stylex.props(styles.itemTitle)}>{title}</span>
        )}
        <span
          {...stylex.props(
            styles.itemMeta,
            item.event === 'waiting_for_user' && styles.itemEventWaiting,
            item.event === 'failed' && styles.itemEventFailed,
          )}
        >
          {eventLabel}
        </span>
        {item.project ? <span {...stylex.props(styles.itemMeta)}>· {item.project}</span> : null}
      </div>
      {detail ? <div {...stylex.props(styles.itemDetail)}>{detail}</div> : null}
    </div>
  )
}

export const WatchBatchMessage = memo(function WatchBatchMessage({
  batch,
  onOpenSessionReference,
}: {
  batch: ParsedWatchBatch
  onOpenSessionReference?(sessionId: string, harness: HarnessId): void
}) {
  const [open, setOpen] = useState(false)
  const [keyboardToggle, setKeyboardToggle] = useState(false)
  const instant = useInstantMotion() || keyboardToggle
  const contentId = useId()
  const summary = formatWatchBatchSummary(batch)
  const hasDetails = batch.items.length > 0

  return (
    <article
      className={[`message message--watch-batch ${open ? 'is-open' : ''}`, stylex.props(transcriptStyles.message, styles.root).className].filter(Boolean).join(' ')}
      role="note"
      aria-label={`Session watch: ${summary}`}
    >
      {hasDetails ? (
        <ApexButton
          variant="quiet"
          compact
          className="watch-batch__summary"
          xstyle={styles.summary}
          aria-expanded={open}
          aria-controls={open ? contentId : undefined}
          icon={<Bell size={12} aria-hidden="true" />}
          endIcon={<CaretRight aria-hidden="true" className={`watch-batch__chevron disclosure-caret ${stylex.props(styles.chevron, open && styles.chevronOpen, instant && styles.instant).className ?? ''}`} size={11} />}
          onClick={(event) => {
            setKeyboardToggle(event.detail === 0)
            setOpen((value) => !value)
          }}
        >
          <span {...stylex.props(styles.eyebrow)}>Session watch</span>
          <span aria-hidden="true" {...stylex.props(styles.dot, styles.summaryDot)}>·</span>
          <span className={`watch-batch__label ${stylex.props(styles.label).className ?? ''}`}>{summary}</span>
        </ApexButton>
      ) : (
        <div className={`watch-batch__summary ${stylex.props(styles.staticSummary).className ?? ''}`}>
          <Bell size={12} aria-hidden="true" />
          <span {...stylex.props(styles.eyebrow)}>Session watch</span>
          <span aria-hidden="true" {...stylex.props(styles.dot)}>·</span>
          <span className={`watch-batch__label ${stylex.props(styles.label).className ?? ''}`}>{summary}</span>
        </div>
      )}
      <AnimatePresence initial={false}>
        {hasDetails && open ? (
          <motion.div {...stylex.props(styles.disclosure)} {...collapseMotionProps(instant)}>
            <div className={`watch-batch__details ${stylex.props(styles.details).className ?? ''}`} id={contentId}>
              {batch.items.map((item, index) => (
                <WatchBatchItemRow key={`${item.sessionId}-${index}`} item={item} onOpenSessionReference={onOpenSessionReference} />
              ))}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </article>
  )
})

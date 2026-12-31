import { useId, useMemo, useState } from 'react'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import { Collapse, collapseMotionProps, Reveal, useInstantMotion } from './ContentMotion'
import * as stylex from '@stylexjs/stylex'
import { splitEditorContextBlock } from '@/lib/editor-context'
import { splitVsCodeContextBlock } from '@/lib/vscode-context'
import type { QueuedPrompt } from '@/types/api'
import { ArrowUp, CaretDown, Clock, PencilSimpleLine, Trash } from './icons'
import { IconButton } from './ui'
import { rowMarker, styles } from './composer-queue.stylex'

interface ComposerQueueProps {
  queuedMessages: QueuedPrompt[]
  onSendNow(message: QueuedPrompt): void
  onEdit(message: QueuedPrompt): void
  onDelete?(message: QueuedPrompt): void
}

/** Messages waiting for a turn boundary, shown above the composer. */
export function ComposerQueue({ queuedMessages, onSendNow, onEdit, onDelete }: ComposerQueueProps) {
  const [expanded, setExpanded] = useState(false)
  const listId = useId()
  const instant = useInstantMotion()
  const present = useIsPresent()
  const rows = useMemo(() => queuedMessages.map(queued => ({
    queued, visibleText: splitEditorContextBlock(splitVsCodeContextBlock(queued.text).text).text,
  })), [queuedMessages])
  const collapsible = queuedMessages.length > 1
  const open = !collapsible || expanded
  return (
    <motion.section
      className={`composer-queue ${stylex.props(styles.region).className}`}
      aria-label="Queued messages"
      aria-live="polite"
      inert={!present}
      aria-hidden={!present || undefined}
      {...collapseMotionProps(instant)}
    >
      <div {...stylex.props(styles.root, !open && styles.collapsed)}>
        {collapsible ? (
          <button type="button" {...stylex.props(styles.header, styles.toggle)} aria-expanded={open} aria-controls={open ? listId : undefined} onClick={() => setExpanded((value) => !value)}>
            <span {...stylex.props(styles.heading)}>
              <Clock size={13} />
              {queuedMessages.length} queued messages
            </span>
            <CaretDown size={12} {...stylex.props(styles.caret, open && styles.openCaret)} />
          </button>
        ) : (
          <div {...stylex.props(styles.header)}>
            <span {...stylex.props(styles.heading)}>
              <Clock size={13} />
              Queued message
            </span>
          </div>
        )}
        <Reveal instant={instant}>
          {open ? (
            <div {...stylex.props(styles.list)} id={listId}>
              <AnimatePresence initial={false}>
                {rows.map(({ queued, visibleText }, index) => (
                  <Collapse key={queued.id} instant={instant}>
                    <div className={`composer-queue__item ${stylex.props(rowMarker, styles.item, index > 0 && styles.divider).className}`}>
                      <span {...stylex.props(styles.text)}>{visibleText}</span>
                      <span className={`composer-queue__actions ${stylex.props(styles.actions).className}`}>
                        <IconButton
                          size="small"
                          label={`Send queued message immediately: ${visibleText}`}
                          className="composer-queue__action"
                          xstyle={styles.action}
                          title="Send queued message immediately"
                          onClick={() => onSendNow(queued)}
                        >
                          <ArrowUp size={13} />
                        </IconButton>
                        <IconButton
                          size="small"
                          label={`Edit queued message: ${visibleText}`}
                          className="composer-queue__action"
                          xstyle={styles.action}
                          title="Edit queued message"
                          onClick={() => onEdit(queued)}
                        >
                          <PencilSimpleLine size={13} />
                        </IconButton>
                        <IconButton
                          size="small"
                          label={`Delete queued message: ${visibleText}`}
                          className="composer-queue__action"
                          xstyle={[styles.action, styles.deleteAction]}
                          title="Delete queued message"
                          onClick={() => onDelete?.(queued)}
                        >
                          <Trash size={13} />
                        </IconButton>
                      </span>
                    </div>
                  </Collapse>
                ))}
              </AnimatePresence>
            </div>
          ) : null}
        </Reveal>
      </div>
    </motion.section>
  )
}

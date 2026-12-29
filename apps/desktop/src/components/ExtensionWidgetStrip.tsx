import { Badge } from '@astryxdesign/core/Badge'
import * as stylex from '@stylexjs/stylex'
import { AnimatePresence, motion } from 'motion/react'
import { memo, useState } from 'react'
import type { ExtensionStatusEntry, ExtensionWidgetEntry } from '@/lib/extension-ui'
import { collapseMotionProps, useInstantMotion } from './ContentMotion'
import { styles } from './extension-widget-strip.stylex'
import { CaretDown, CaretRight } from './icons'
import { IconButton } from './ui'

export interface ExtensionWidgetStripProps {
  statuses: readonly ExtensionStatusEntry[]
  widgets: readonly ExtensionWidgetEntry[]
}

/**
 * Compact, zero-iframe Pi extension status & widget strip rendered above the composer.
 * Returns `null` when both lists are empty so idle sessions pay zero DOM cost.
 */
export const ExtensionWidgetStrip = memo(function ExtensionWidgetStrip({
  statuses,
  widgets,
}: ExtensionWidgetStripProps) {
  const [collapsed, setCollapsed] = useState(false)
  const instant = useInstantMotion()

  if (statuses.length === 0 && widgets.length === 0) return null

  const hasWidgets = widgets.length > 0
  const showHeader = statuses.length > 0 || hasWidgets

  return (
    <section
      aria-label="Extension status and widgets"
      {...stylex.props(styles.strip)}
    >
      {showHeader ? (
        <div {...stylex.props(styles.header)}>
          <div {...stylex.props(styles.statusRow)}>
            {statuses.map((status) => (
              <Badge
                key={status.key}
                variant="neutral"
                label={`${status.key}: ${status.text}`}
                xstyle={styles.statusBadge}
              />
            ))}
            {statuses.length === 0 && hasWidgets ? (
              <span {...stylex.props(styles.summaryLabel)}>
                {widgets.length === 1 ? widgets[0].key : `${widgets.length} extension widgets`}
              </span>
            ) : null}
          </div>
          {hasWidgets ? (
            <IconButton
              size="small"
              xstyle={styles.toggleButton}
              label={collapsed ? 'Expand extension widgets' : 'Collapse extension widgets'}
              aria-expanded={!collapsed}
              onClick={() => setCollapsed((value) => !value)}
            >
              {collapsed ? <CaretRight size={12} /> : <CaretDown size={12} />}
            </IconButton>
          ) : null}
        </div>
      ) : null}
      <AnimatePresence initial={false}>
        {hasWidgets && !collapsed ? (
          <motion.div
            key="extension-widgets-body"
            {...collapseMotionProps(instant)}
          >
            <div {...stylex.props(styles.widgetsBody)}>
              {widgets.map((widget) => (
                <div key={widget.key} {...stylex.props(styles.widgetCard)}>
                  {statuses.length > 0 || widgets.length > 1 ? (
                    <span {...stylex.props(styles.widgetTitle)}>{widget.key}</span>
                  ) : null}
                  <pre {...stylex.props(styles.widgetLines)}>{widget.lines.join('\n')}</pre>
                </div>
              ))}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </section>
  )
})

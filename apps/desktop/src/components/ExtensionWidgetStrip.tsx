import { Badge } from '@astryxdesign/core/Badge'
import * as stylex from '@stylexjs/stylex'
import { AnimatePresence } from 'motion/react'
import { memo, useState } from 'react'
import type { ExtensionStatusEntry, ExtensionWidgetEntry } from '@/lib/extension-ui'
import { Collapse, InlineReveal, PickerCaret, Reveal, TrayItem, useInstantMotion } from './ContentMotion'
import { styles } from './extension-widget-strip.stylex'
import { CaretDown } from './icons'
import { IconButton } from './ui'

export interface ExtensionWidgetStripProps {
  statuses: readonly ExtensionStatusEntry[]
  widgets: readonly ExtensionWidgetEntry[]
}

/**
 * Compact, zero-iframe Pi extension status & widget strip rendered above the composer.
 * Unmounts the strip after the last widget or status leaves.
 */
export const ExtensionWidgetStrip = memo(function ExtensionWidgetStrip({
  statuses,
  widgets,
}: ExtensionWidgetStripProps) {
  const [collapsed, setCollapsed] = useState(false)
  const instant = useInstantMotion()

  const hasWidgets = widgets.length > 0
  const visible = statuses.length > 0 || hasWidgets

  return (
    <Reveal instant={instant}>
      {visible && (
        <section
          aria-label="Extension status and widgets"
          {...stylex.props(styles.strip)}
        >
          <div {...stylex.props(styles.header)}>
            <div {...stylex.props(styles.statusRow)}>
              <AnimatePresence initial={false} mode="popLayout">
                {statuses.map((status, index) => (
                  <TrayItem key={`status:${status.key}`} index={index} {...stylex.props(styles.badgeSlot)}>
                    <Badge variant="neutral" label={`${status.key}: ${status.text}`} xstyle={styles.statusBadge} />
                  </TrayItem>
                ))}
                {statuses.length === 0 && hasWidgets && (
                  <TrayItem key="summary" {...stylex.props(styles.summaryLabel)}>
                    {widgets.length === 1 ? widgets[0].key : `${widgets.length} extension widgets`}
                  </TrayItem>
                )}
              </AnimatePresence>
            </div>
            <InlineReveal instant={instant}>
              {hasWidgets ? (
                <IconButton
                  size="small"
                  xstyle={styles.toggleButton}
                  label={collapsed ? 'Expand extension widgets' : 'Collapse extension widgets'}
                  aria-expanded={!collapsed}
                  onClick={() => setCollapsed((value) => !value)}
                >
                  <PickerCaret disclosure open={!collapsed} instant={instant}><CaretDown size={12} /></PickerCaret>
                </IconButton>
              ) : null}
            </InlineReveal>
          </div>
          <Reveal instant={instant}>
            {hasWidgets && !collapsed && (
              <div {...stylex.props(styles.widgetsBody)}>
                <AnimatePresence initial={false}>
                  {widgets.map((widget) => (
                    <Collapse key={widget.key} instant={instant}>
                      <div {...stylex.props(styles.widgetCard)}>
                        <Reveal instant={instant}>
                          {statuses.length > 0 || widgets.length > 1 ? (
                            <span {...stylex.props(styles.widgetTitle)}>{widget.key}</span>
                          ) : null}
                        </Reveal>
                        <pre {...stylex.props(styles.widgetLines)}>{widget.lines.join('\n')}</pre>
                      </div>
                    </Collapse>
                  ))}
                </AnimatePresence>
              </div>
            )}
          </Reveal>
        </section>
      )}
    </Reveal>
  )
})

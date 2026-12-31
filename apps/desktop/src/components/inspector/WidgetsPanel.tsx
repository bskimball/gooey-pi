import { Badge } from '@astryxdesign/core/Badge'
import { Banner } from '@astryxdesign/core/Banner'
import * as stylex from '@stylexjs/stylex'
import { decodeWidgetPostMessage } from 'apex-core/widgets'
import { memo, useContext, useEffect, useRef } from 'react'
import type { WidgetWorkspaceApi } from '@/hooks/useWidgetWorkspace'
import { InspectorWindowContext } from '../InspectorWindow'
import { ArrowClockwise, ArrowCounterClockwise, Cube, Trash } from '../icons'
import { EmptyState, IconButton, SelectControl } from '../ui'
import { styles } from './widgetsPanel.stylex'

export interface WidgetsPanelProps {
  widgets: WidgetWorkspaceApi
  onWidgetFeedback?(text: string): void
}

const MESSAGE_RATE_WINDOW_MS = 1_000
const MESSAGE_RATE_MAX = 20

/**
 * Lazy-loaded sandboxed Widgets panel.
 * Strictly enforces single-iframe hibernation: an `<iframe>` mounts ONLY when
 * `widgets.shouldMountFrame` is true (`isVisible && activeBundle !== null`).
 */
export const WidgetsPanel = memo(function WidgetsPanel({
  widgets,
  onWidgetFeedback,
}: WidgetsPanelProps) {
  const { popup } = useContext(InspectorWindowContext)
  const ownerWindow = popup && !popup.closed ? popup : window
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const rateTimestampsByKeyRef = useRef<Map<string, number[]>>(new Map())
  const feedbackRef = useRef(onWidgetFeedback)
  feedbackRef.current = onWidgetFeedback
  const saveWidgetStateRef = useRef(widgets.saveWidgetState)
  saveWidgetStateRef.current = widgets.saveWidgetState

  const activeBundle = widgets.activeBundle
  const activeSlug = activeBundle?.widget.slug ?? widgets.activeSlug
  const activeScope = activeBundle?.widget.scope
  const activeCwd = activeScope === 'project' ? widgets.activeCwd : undefined
  const activeFrameKey = activeBundle
    ? `${activeBundle.widget.slug}:${widgets.frameRevision}:${activeBundle.frameUrl ?? activeBundle.revision}`
    : null
  const mountFrame = widgets.shouldMountFrame && activeBundle !== null

  useEffect(() => {
    if (!mountFrame || !activeFrameKey || !activeSlug || !activeScope) return
    const capturedSlug = activeSlug
    const capturedScope = activeScope
    const capturedCwd = activeCwd
    const bucketKey = activeFrameKey

    const handleMessage = (event: MessageEvent<unknown>) => {
      const frameWindow = iframeRef.current?.contentWindow
      if (!frameWindow || event.source !== frameWindow) return
      // Sandboxed frames without allow-same-origin have an opaque origin.
      if (event.origin && event.origin !== 'null') return

      const now = Date.now()
      const existing = rateTimestampsByKeyRef.current.get(bucketKey) ?? []
      const recent = existing.filter((ts) => now - ts < MESSAGE_RATE_WINDOW_MS)
      if (recent.length >= MESSAGE_RATE_MAX) {
        rateTimestampsByKeyRef.current.set(bucketKey, recent)
        return
      }
      recent.push(now)
      if (rateTimestampsByKeyRef.current.size > 32 && !rateTimestampsByKeyRef.current.has(bucketKey)) {
        const oldestKey = rateTimestampsByKeyRef.current.keys().next().value
        if (oldestKey !== undefined) rateTimestampsByKeyRef.current.delete(oldestKey)
      }
      rateTimestampsByKeyRef.current.set(bucketKey, recent)

      const parsed = decodeWidgetPostMessage(event.data)
      if (!parsed) return

      if (parsed.type !== 'apex:widget:save-state') {
        feedbackRef.current?.(parsed.text)
        return
      }
      saveWidgetStateRef.current(capturedSlug, parsed.state, {
        cwd: capturedCwd,
        scope: capturedScope,
      })
    }

    ownerWindow.addEventListener('message', handleMessage)
    return () => {
      ownerWindow.removeEventListener('message', handleMessage)
    }
  }, [activeCwd, activeFrameKey, activeScope, activeSlug, mountFrame, ownerWindow])

  return (
    <div {...stylex.props(styles.root)}>
      <div {...stylex.props(styles.toolbar)}>
        <div {...stylex.props(styles.pickerWrap)}>
          {widgets.widgets.length > 0 ? (
            <SelectControl
              label="Active widget"
              value={activeSlug ?? ''}
              xstyle={styles.switcher}
              icon={<Cube size={13} />}
              onChange={(event) => {
                const next = event.target.value
                if (next) void widgets.selectWidget(next)
              }}
            >
              {widgets.widgets.map((item) => (
                <option key={item.slug} value={item.slug}>
                  {item.title}
                </option>
              ))}
            </SelectControl>
          ) : (
            <Badge variant="neutral" label="Widgets" />
          )}
        </div>
        <div {...stylex.props(styles.actions)}>
          <IconButton
            size="small"
            label="Refresh widget"
            disabled={!activeSlug || widgets.loading}
            onClick={() => void widgets.refreshFrame()}
          >
            <ArrowClockwise size={14} />
          </IconButton>
          <IconButton
            size="small"
            label="Reset widget state"
            disabled={!activeBundle?.widget.hasState || widgets.loading}
            onClick={() => {
              if (activeSlug) void widgets.resetWidgetState(activeSlug)
            }}
          >
            <ArrowCounterClockwise size={14} />
          </IconButton>
          <IconButton
            size="small"
            label="Delete widget"
            disabled={!activeSlug || widgets.loading}
            onClick={() => {
              if (activeSlug) void widgets.deleteWidget(activeSlug)
            }}
          >
            <Trash size={14} />
          </IconButton>
        </div>
      </div>

      {activeBundle?.widget.description || activeBundle?.widget.hasState ? (
        <div {...stylex.props(styles.metaBar)}>
          <span {...stylex.props(styles.description)}>
            {activeBundle.widget.description ?? activeBundle.widget.slug}
          </span>
          {activeBundle.widget.hasState ? (
            <Badge variant="neutral" label="State saved" />
          ) : null}
        </div>
      ) : null}

      {widgets.error ? (
        <div {...stylex.props(styles.errorWrap)}>
          <Banner status="error" role="alert" title={widgets.error} />
        </div>
      ) : null}

      <div {...stylex.props(styles.stage)}>
        {mountFrame && activeBundle && activeFrameKey ? (
          <iframe
            ref={iframeRef}
            key={activeFrameKey}
            title={activeBundle.widget.title}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            src={activeBundle.frameUrl}
            {...stylex.props(styles.frame)}
          />
        ) : widgets.widgets.length === 0 ? (
          <EmptyState
            icon={<Cube size={28} />}
            title="No widgets yet"
          >
            Pin any HTML preview from chat or ask your agent to save a persistent widget. Inactive widgets hibernate automatically with zero background CPU.
          </EmptyState>
        ) : null}
      </div>
    </div>
  )
})

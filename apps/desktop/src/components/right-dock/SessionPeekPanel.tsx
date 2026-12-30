import { Badge, type BadgeVariant } from '@astryxdesign/core/Badge'
import * as stylex from '@stylexjs/stylex'
import { styles as activityStyles } from 'apex-ui/styles/activity.stylex'
import { styles as overlaysStyles } from 'apex-ui/styles/overlays.stylex'
import { styles } from 'apex-ui/styles/right-dock.stylex'
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import type { GitStatus, SessionRecord, SessionStatus, TranscriptMessage } from '@/types/api'
import { TaskWorkflowContext } from '@/lib/task-context'
import { ArrowsLeftRight, At, CircleNotch, Eye, X } from '../icons'
import { Transcript } from '../Transcript'
import { ApexButton, EmptyState, IconButton } from '../ui'

const EMPTY_GIT_STATUS: GitStatus = {
  isRepo: false,
  files: [],
}

const NOOP = () => undefined

export interface SessionPeekPanelProps {
  session: SessionRecord | null
  messages: TranscriptMessage[]
  loading: boolean
  liveStatus?: string
  onSwapToMain(session: SessionRecord): void
  onMentionSession?(session: SessionRecord): void
  onQuoteToMain?(text: string, session: SessionRecord): void
  onClose(): void
}

function badgeVariantForStatus(status: SessionStatus, liveStatus?: string): BadgeVariant {
  const normalized = (liveStatus ?? status).toLowerCase()
  if (normalized.includes('run') || normalized.includes('work') || normalized.includes('stream')) {
    return 'info'
  }
  if (normalized.includes('wait') || normalized.includes('question') || normalized.includes('pause')) {
    return 'warning'
  }
  if (normalized.includes('fail') || normalized.includes('error')) {
    return 'error'
  }
  if (normalized.includes('complete') || normalized.includes('done') || normalized.includes('ready')) {
    return 'success'
  }
  return 'neutral'
}

function formatStatusLabel(status: SessionStatus, liveStatus?: string): string {
  if (liveStatus && liveStatus.trim().length > 0) return liveStatus.trim()
  switch (status) {
    case 'running':
      return 'Running'
    case 'waiting':
      return 'Waiting'
    case 'complete':
      return 'Complete'
    case 'failed':
      return 'Failed'
    case 'idle':
      return 'Idle'
    default:
      return 'Session'
  }
}

export const SessionPeekPanel = memo(function SessionPeekPanel({
  session,
  messages,
  loading,
  liveStatus,
  onSwapToMain,
  onMentionSession,
  onQuoteToMain,
  onClose,
}: SessionPeekPanelProps) {
  const bodyRef = useRef<HTMLDivElement>(null)
  const [selectedQuote, setSelectedQuote] = useState('')

  useEffect(() => {
    setSelectedQuote('')
  }, [session?.id])

  const captureSelection = useCallback(() => {
    if (!onQuoteToMain || !bodyRef.current || typeof window === 'undefined') {
      setSelectedQuote('')
      return
    }
    const selection = bodyRef.current.ownerDocument.getSelection()
    if (!selection || selection.isCollapsed) {
      setSelectedQuote('')
      return
    }
    const anchor = selection.anchorNode
    const focus = selection.focusNode
    if (
      !anchor ||
      !focus ||
      !bodyRef.current.contains(anchor) ||
      !bodyRef.current.contains(focus)
    ) {
      setSelectedQuote('')
      return
    }
    const text = selection.toString().trim()
    setSelectedQuote(text)
  }, [onQuoteToMain])

  if (!session) {
    return (
      <div {...stylex.props(styles.peekRoot)} data-session-peek="empty">
        <EmptyState icon={<Eye size={22} />} title="Session Peek">
          Alt-click any session in the sidebar or click a @session chip to peek here.
        </EmptyState>
      </div>
    )
  }

  const statusLabel = formatStatusLabel(session.status, liveStatus)
  const statusVariant = badgeVariantForStatus(session.status, liveStatus)
  const modelLabel = session.model
    ? session.provider
      ? `${session.provider}/${session.model}`
      : session.model
    : null

  return (
    <section
      {...stylex.props(styles.peekRoot)}
      aria-label={`Session peek: ${session.title}`}
      data-session-peek={session.id}
    >
      <header {...stylex.props(styles.peekHeader)}>
        <div {...stylex.props(styles.peekIdentity)}>
          <Eye size={15} aria-hidden="true" />
          <div {...stylex.props(styles.peekTitleGroup)}>
            <div {...stylex.props(styles.peekTitleRow)}>
              <h2 {...stylex.props(styles.peekTitle)} title={session.title}>
                {session.title}
              </h2>
              <Badge label={statusLabel} variant={statusVariant} />
            </div>
            {modelLabel ? (
              <div {...stylex.props(styles.peekMetaRow)}>
                <span {...stylex.props(styles.peekModel)}>{modelLabel}</span>
              </div>
            ) : null}
          </div>
        </div>

        <div {...stylex.props(styles.peekActions)}>
          <ApexButton
            compact
            variant="quiet"
            label="Swap to main"
            title="Open this session in the main conversation"
            icon={<ArrowsLeftRight size={13} />}
            onClick={() => onSwapToMain(session)}
          >
            Swap
          </ApexButton>
          {onMentionSession ? (
            <ApexButton
              compact
              variant="quiet"
              label="Mention session"
              title="Insert @session reference in main composer"
              icon={<At size={13} />}
              onClick={() => onMentionSession(session)}
            >
              Mention
            </ApexButton>
          ) : null}
          <IconButton label="Close session peek" size="small" onClick={onClose}>
            <X size={14} />
          </IconButton>
        </div>
      </header>

      {onQuoteToMain && selectedQuote ? (
        <div {...stylex.props(styles.peekQuoteBar)} role="region" aria-label="Quote selection">
          <span {...stylex.props(styles.peekQuotePreview)}>&ldquo;{selectedQuote}&rdquo;</span>
          <ApexButton
            compact
            variant="primary"
            label="Quote to main"
            onClick={() => {
              onQuoteToMain(selectedQuote, session)
              setSelectedQuote('')
              window.getSelection()?.removeAllRanges()
            }}
          >
            Quote to Main
          </ApexButton>
        </div>
      ) : null}

      <div
        ref={bodyRef}
        {...stylex.props(styles.peekBody)}
        onMouseUp={captureSelection}
        onKeyUp={captureSelection}
      >
        {loading && messages.length === 0 ? (
          <div {...stylex.props(styles.peekPlaceholder)} role="status">
            <CircleNotch
              className={`spin ${stylex.props(activityStyles.spin, overlaysStyles.spin).className ?? ''}`}
              size={15}
            />
            <span>Loading session…</span>
          </div>
        ) : messages.length === 0 ? (
          <div {...stylex.props(styles.peekPlaceholder)}>
            <span>{session.preview ?? 'No transcript messages recorded yet.'}</span>
          </div>
        ) : (
          <TaskWorkflowContext.Provider value={null}>
            <Transcript
              messages={messages}
              git={EMPTY_GIT_STATUS}
              cwd={session.projectPath}
              projectPath={session.projectPath}
              harness={session.harness}
              loading={loading}
              active={session.status === 'running'}
              showPinnedChanges={false}
              suggestionsDisabled
              onOpenChanges={NOOP}
              onSuggestion={NOOP}
            />
          </TaskWorkflowContext.Provider>
        )}
      </div>
    </section>
  )
})

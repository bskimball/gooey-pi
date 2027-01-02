import { Badge, type BadgeVariant } from '@astryxdesign/core/Badge'
import { TextInput } from '@astryxdesign/core/TextInput'
import * as stylex from '@stylexjs/stylex'
import { styles as activityStyles } from 'apex-ui/styles/activity.stylex'
import { styles as overlaysStyles } from 'apex-ui/styles/overlays.stylex'
import { styles } from 'apex-ui/styles/right-dock.stylex'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { formatRelative } from '@/lib/data'
import type { GitStatus, SessionRecord, SessionStatus, TranscriptMessage } from '@/types/api'
import { TaskWorkflowContext } from '@/lib/task-context'
import { ArrowsLeftRight, At, CircleNotch, Eye, MagnifyingGlass, X } from '../icons'
import { Reveal, useInstantMotion } from '../ContentMotion'
import { SelectionCopyButton } from '../ContextExcerpt'
import { ActivityReplyBox } from '../activity/ActivityReplyBox'
import { SessionHistoryTransition } from '../SessionHistoryTransition'
import { Transcript } from '../Transcript'
import { ApexButton, EmptyState, IconButton } from '../ui'

const pickerStyles = stylex.create({
  emptyWrap: {
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
    padding: 16,
    height: '100%',
    minHeight: 0,
    overflowY: 'auto',
  },
  emptyHeader: {
    flexShrink: 0,
  },
  pickerSection: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    minHeight: 0,
    flex: '1 1 auto',
  },
  pickerHeading: {
    fontSize: 'var(--fs-micro)',
    fontWeight: 600,
    letterSpacing: '0.04em',
    textTransform: 'uppercase',
    color: 'var(--text-tertiary)',
    margin: 0,
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    margin: 0,
    padding: 0,
    listStyle: 'none',
  },
  item: {
    width: '100%',
    justifyContent: 'space-between',
    height: 'auto',
    minHeight: 38,
    paddingBlock: 6,
    paddingInline: 10,
    textAlign: 'left',
  },
  itemText: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    minWidth: 0,
    flex: '1 1 auto',
    gap: 2,
  },
  itemTitle: {
    maxWidth: '100%',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: 'var(--fs-ui)',
    fontWeight: 550,
    color: 'var(--text)',
  },
  itemMeta: {
    fontSize: 'var(--fs-micro)',
    color: 'var(--text-tertiary)',
  },
})

const EMPTY_GIT_STATUS: GitStatus = {
  isRepo: false,
  files: [],
}

const NOOP = () => undefined

const peekFooterStyles = stylex.create({
  footer: {
    flexShrink: 0,
    borderTopWidth: 1,
    borderTopStyle: 'solid',
    borderTopColor: 'var(--border-subtle)',
    paddingTop: 8,
    paddingBottom: 8,
    paddingLeft: 12,
    paddingRight: 12,
    backgroundColor: 'var(--surface)',
  },
})

export interface SessionPeekPanelProps {
  instant?: boolean
  session: SessionRecord | null
  messages: TranscriptMessage[]
  loading: boolean
  liveStatus?: string
  canFollowUp?: boolean
  onSendReply?(session: SessionRecord, text: string, mode: 'steer' | 'follow-up', runtimeId?: string): Promise<void>
  sessions?: readonly SessionRecord[]
  activeSessionId?: string
  onSelectSession?(session: SessionRecord): void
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
  instant: instantProp = false,
  session,
  messages,
  loading,
  liveStatus,
  canFollowUp = false,
  onSendReply,
  sessions,
  activeSessionId,
  onSelectSession,
  onSwapToMain,
  onMentionSession,
  onQuoteToMain,
  onClose,
}: SessionPeekPanelProps) {
  const instant = useInstantMotion() || instantProp
  const bodyRef = useRef<HTMLDivElement>(null)
  const [selectedQuote, setSelectedQuote] = useState('')
  const [query, setQuery] = useState('')

  const pickableSessions = useMemo(() => {
    if (!sessions?.length) return []
    const needle = query.trim().toLowerCase()
    return sessions
      .filter((candidate) => !candidate.archived && candidate.depth === 0)
      .filter((candidate) => !needle || candidate.title.toLowerCase().includes(needle) || candidate.projectPath.toLowerCase().includes(needle))
      .slice(0, 20)
  }, [query, sessions])

  useEffect(() => {
    setSelectedQuote('')
  }, [session?.id])

  const captureSelection = useCallback(() => {
    if (!bodyRef.current || typeof window === 'undefined') {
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
    const raw = selection.toString()
    if (!raw.trim()) {
      setSelectedQuote('')
      return
    }
    setSelectedQuote(raw)
  }, [])

  if (!session) {
    const hasPicker = Boolean(onSelectSession && sessions && sessions.some((candidate) => !candidate.archived && candidate.depth === 0))
    return (
      <div {...stylex.props(styles.peekRoot)} data-session-peek="empty">
        <div {...stylex.props(pickerStyles.emptyWrap)}>
          <div {...stylex.props(pickerStyles.emptyHeader)}>
            <EmptyState icon={<Eye size={22} />} title="Session Peek">
              Pick a session below, click the eye icon, or Alt-click any session in the sidebar to peek here.
            </EmptyState>
          </div>
          {hasPicker && onSelectSession ? (
            <section {...stylex.props(pickerStyles.pickerSection)} aria-label="Pick a session to peek">
              <h3 {...stylex.props(pickerStyles.pickerHeading)}>Open a session</h3>
              {(sessions?.length ?? 0) > 6 ? (
                <TextInput
                  size="sm"
                  label="Filter sessions"
                  isLabelHidden
                  placeholder="Filter sessions…"
                  startIcon={<MagnifyingGlass size={13} />}
                  value={query}
                  onChange={setQuery}
                />
              ) : null}
              <ul {...stylex.props(pickerStyles.list)}>
                {pickableSessions.map((candidate) => (
                  <li key={candidate.filePath}>
                    <ApexButton
                      variant="quiet"
                      xstyle={pickerStyles.item}
                      onClick={() => onSelectSession(candidate)}
                    >
                      <span {...stylex.props(pickerStyles.itemText)}>
                        <span {...stylex.props(pickerStyles.itemTitle)}>
                          {candidate.title}
                          {candidate.id === activeSessionId ? ' (Current)' : ''}
                        </span>
                        <span {...stylex.props(pickerStyles.itemMeta)}>
                          {candidate.projectPath.split(/[\\/]/).pop()} · {formatRelative(candidate.updatedAt)}
                        </span>
                      </span>
                      <Badge label={formatStatusLabel(candidate.status)} variant={badgeVariantForStatus(candidate.status)} />
                    </ApexButton>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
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

      <Reveal instant={instant}>
        {selectedQuote ? (
          <div {...stylex.props(styles.peekQuoteBar)} role="region" aria-label="Selection actions">
            <span {...stylex.props(styles.peekQuotePreview)}>&ldquo;{selectedQuote.trim()}&rdquo;</span>
            <SelectionCopyButton key={selectedQuote} text={selectedQuote} />
            {onQuoteToMain ? (
              <ApexButton
                compact
                variant="primary"
                label="Quote to main"
                onClick={() => {
                  onQuoteToMain(selectedQuote.trim(), session)
                  setSelectedQuote('')
                  window.getSelection()?.removeAllRanges()
                }}
              >
                Quote to Main
              </ApexButton>
            ) : null}
          </div>
        ) : null}
      </Reveal>

      <div
        ref={bodyRef}
        {...stylex.props(styles.peekBody)}
        onMouseUp={captureSelection}
        onKeyUp={captureSelection}
      >
        <SessionHistoryTransition instant={instant} sessionKey={`${session.id}:${messages.length ? 'messages' : loading ? 'loading' : 'empty'}`}>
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
        </SessionHistoryTransition>
      </div>

      {onSendReply ? (
        <div {...stylex.props(peekFooterStyles.footer)}>
          <ActivityReplyBox
            session={session}
            isRunning={session.status === 'running' || Boolean(liveStatus && /run|work|stream/i.test(liveStatus))}
            canFollowUp={canFollowUp}
            disabledHint={session.harness === 'native' ? 'Swap to main to wake this Native session' : 'Open session to continue'}
            onSend={onSendReply}
          />
        </div>
      ) : null}
    </section>
  )
})

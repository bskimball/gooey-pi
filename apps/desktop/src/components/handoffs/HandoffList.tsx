import * as stylex from '@stylexjs/stylex'
import { AnimatePresence } from 'motion/react'
import { Collapse, PickerCaret, Reveal, SurfaceSwap, useInstantMotion } from '../ContentMotion'
import { TextInput } from '@astryxdesign/core/TextInput'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ArrowRight, ArrowUUpLeft, CalendarDots, CaretDown, CheckCircle, Clock, MagnifyingGlass, ShieldCheck, Sparkle, WarningCircle } from '@/components/icons'
import { ApexButton, EmptyState, Segmented } from '@/components/ui'
import type { HandoffEndpoint, HandoffRecord } from '@/types/api'
import {
  HANDOFF_STATUS_META,
  type HandoffListFilter,
  type HandoffTone,
  countActionableHandoffs,
  endpointLabel,
  formatHandoffTimestamp,
  intentLabel,
  isChiefEndpoint,
  matchesHandoffFilter,
  sortHandoffRecords,
} from './handoff-meta'
import { styles } from './handoffs.stylex'
import { dock } from './handoff-dock.stylex'

export interface HandoffListProps {
  records: HandoffRecord[]
  onReview(record: HandoffRecord): void
  onOpen(endpoint: HandoffEndpoint): void
  onClose(record: HandoffRecord): void
  onReturn(record: HandoffRecord): void
  onFollowUp?(record: HandoffRecord): void
  onRetryFailed?(record: HandoffRecord): void
  prefiltered?: boolean
  sessionId?: string
  compact?: boolean
}

function FollowUpButton({ record, sessionId, onFollowUp }: Pick<HandoffListProps, 'sessionId' | 'onFollowUp'> & { record: HandoffRecord }) {
  if (!onFollowUp || record.target.sessionId === sessionId || (record.status !== 'ready' && record.status !== 'needs_user')) return null
  return (
    <ApexButton compact onClick={() => onFollowUp(record)}>
      Follow up
    </ApexButton>
  )
}

function toneStyles(tone: HandoffTone) {
  switch (tone) {
    case 'accent':
      return { pill: styles.pillAccent, dot: styles.dotAccent }
    case 'warning':
      return { pill: styles.pillWarning, dot: styles.dotWarning }
    case 'success':
      return { pill: styles.pillSuccess, dot: styles.dotSuccess }
    case 'danger':
      return { pill: styles.pillDanger, dot: styles.dotDanger }
    default:
      return { pill: styles.pillNeutral, dot: styles.dotNeutral }
  }
}

function EndpointButton({ endpoint, onOpen, showProject = true }: { endpoint: HandoffEndpoint; onOpen(endpoint: HandoffEndpoint): void; showProject?: boolean }) {
  const chief = isChiefEndpoint(endpoint)
  const label = endpointLabel(endpoint)
  return (
    <button type="button" onClick={() => onOpen(endpoint)} title={chief ? `${label} (Global Chief of Staff)` : `${endpoint.projectName} · ${label}`} {...stylex.props(styles.endpointLink)}>
      {chief ? <Sparkle size={12} /> : null}
      <span {...stylex.props(styles.endpointText)}>
        {showProject && !chief && endpoint.projectName ? (
          <>
            <span {...stylex.props(styles.endpointProject)}>{endpoint.projectName} / </span>
            {label}
          </>
        ) : (
          label
        )}
      </span>
    </button>
  )
}

function CompactHandoffDock({ records, onReview, onOpen, onClose, onReturn, onFollowUp, onRetryFailed, sessionId, prefiltered }: Omit<HandoffListProps, 'compact'>) {
  const dockBodyId = useId()

  const instant = useInstantMotion()
  const relevant = useMemo(() => {
    const filtered = records.filter((record) => {
      if (record.status === 'closed') return false
      if (prefiltered || !sessionId) return true
      return record.source.sessionId === sessionId || record.target.sessionId === sessionId
    })
    return sortHandoffRecords(filtered)
  }, [records, sessionId, prefiltered])

  const needsActionCount = countActionableHandoffs(relevant)
  const [collapsed, setCollapsed] = useState(() => relevant.length > 2 && needsActionCount === 0)
  const [userToggled, setUserToggled] = useState(false)
  const actionableIds = useMemo(
    () => relevant.filter((record) => matchesHandoffFilter(record, 'action')).map((record) => record.id).join(','),
    [relevant],
  )
  const prevActionableIds = useRef(actionableIds)

  useEffect(() => {
    if (actionableIds && actionableIds !== prevActionableIds.current) {
      setCollapsed(false)
    } else if (!userToggled) {
      setCollapsed(relevant.length > 2 && needsActionCount === 0)
    }
    prevActionableIds.current = actionableIds
  }, [actionableIds, needsActionCount, relevant.length, userToggled])

  if (relevant.length === 0) return null

  const incomingCount = sessionId ? relevant.filter((record) => record.target.sessionId === sessionId).length : 0
  const outgoingCount = sessionId ? relevant.filter((record) => record.source.sessionId === sessionId).length : 0

  const summaryParts = [
    sessionId && incomingCount > 0 ? `${incomingCount} incoming` : null,
    sessionId && outgoingCount > 0 ? `${outgoingCount} outgoing` : null,
    needsActionCount > 0 ? `${needsActionCount} needs attention` : null,
  ].filter(Boolean)

  return (
    <section aria-label="Session handoffs" {...stylex.props(dock.compactRoot)}>
      <button
        type="button"
        aria-expanded={!collapsed}
        aria-controls={collapsed ? undefined : dockBodyId}
        onClick={() => {
          setUserToggled(true)
          setCollapsed((prev) => !prev)
        }}
        {...stylex.props(dock.compactHeader)}
      >
        <span {...stylex.props(dock.compactHeaderLeft)}>
          <PickerCaret disclosure open={!collapsed} instant={instant}><CaretDown size={12} /></PickerCaret>
          <span {...stylex.props(dock.compactTitle)}>{relevant.length === 1 ? '1 active handoff' : `${relevant.length} active handoffs`}</span>
          {summaryParts.length > 0 ? <span {...stylex.props(dock.compactSummary)}>· {summaryParts.join(' · ')}</span> : null}
        </span>
        <span {...stylex.props(dock.compactSummary)}>{collapsed ? 'Show' : 'Hide'}</span>
      </button>

      <Reveal instant={instant}>
        {!collapsed ? (
          <div id={dockBodyId} {...stylex.props(dock.compactBody)}>
            <AnimatePresence initial={false}>
              {relevant.map((record, index) => {
                const meta = HANDOFF_STATUS_META[record.status]
                const tones = toneStyles(meta.tone)
                const isIncoming = Boolean(sessionId && record.target.sessionId === sessionId)
                const counterpart = isIncoming ? record.source : record.target
                const canReturn = record.status === 'ready' && !record.returnedAt
                return (
                  <Collapse key={record.id} instant={instant}>
                    <article {...stylex.props(dock.compactRow, index > 0 && dock.compactRowDivided)}>
                      <div {...stylex.props(dock.compactRowTop)}>
                        <div {...stylex.props(dock.compactRowLead)}>
                          {isIncoming || record.source.sessionId === sessionId ? <span {...stylex.props(dock.compactDirection)}>{isIncoming ? 'In' : 'Out'}</span> : null}
                          <EndpointButton endpoint={counterpart} onOpen={onOpen} showProject={false} />
                          <span {...stylex.props(styles.pill, tones.pill)}>
                            <span aria-hidden="true" {...stylex.props(styles.dot, tones.dot)} />
                            {record.status === 'ready' && record.returnedAt ? 'Returned' : meta.shortLabel}
                          </span>
                          {record.due ? <span {...stylex.props(dock.compactSummary)}>Due {record.due}</span> : null}
                        </div>

                        <div {...stylex.props(dock.compactRowActions)}>
                          <FollowUpButton record={record} sessionId={sessionId} onFollowUp={onFollowUp} />
                          {record.status === 'proposed' ? (
                            <>
                              <ApexButton compact variant="primary" onClick={() => onReview(record)}>
                                Review & send
                              </ApexButton>
                              <ApexButton compact variant="quiet" onClick={() => onClose(record)}>
                                Dismiss
                              </ApexButton>
                            </>
                          ) : null}
                          {canReturn ? (
                            <ApexButton compact variant="primary" onClick={() => onReturn(record)}>
                              Return reply
                            </ApexButton>
                          ) : null}
                          {record.status === 'needs_user' ? (
                            <ApexButton compact onClick={() => onOpen(record.target)}>
                              Open
                            </ApexButton>
                          ) : null}
                          {record.status === 'failed' ? (
                            <>
                              {!record.reply && onRetryFailed ? (
                                <ApexButton compact variant="primary" onClick={() => onRetryFailed(record)}>
                                  Edit & retry
                                </ApexButton>
                              ) : null}
                              <ApexButton compact onClick={() => onOpen(record.reply ? record.source : record.target)}>
                                Check session
                              </ApexButton>
                              <ApexButton compact variant="quiet" onClick={() => onClose(record)}>
                                Dismiss
                              </ApexButton>
                            </>
                          ) : null}
                        </div>
                      </div>

                      <p {...stylex.props(dock.compactAssignment)} title={record.assignment}>
                        {record.assignment}
                      </p>

                      {record.status === 'ready' && record.reply ? (
                        <p {...stylex.props(dock.compactReplySnippet)} title={record.reply}>
                          Reply: {record.reply}
                        </p>
                      ) : null}
                      {record.status === 'failed' && record.error ? (
                        <p {...stylex.props(dock.compactReplySnippet)} title={record.error}>
                          Error: {record.error}
                        </p>
                      ) : null}
                    </article>
                  </Collapse>
                )
              })}
            </AnimatePresence>
          </div>
        ) : null}
      </Reveal>
    </section>
  )
}

export function HandoffList({ records, onReview, onOpen, onClose, onReturn, onFollowUp, onRetryFailed, sessionId, prefiltered, compact = false }: HandoffListProps) {
  const instant = useInstantMotion()
  const [filter, setFilter] = useState<HandoffListFilter>('all')
  const [query, setQuery] = useState('')
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set())

  const sorted = useMemo(() => sortHandoffRecords(records), [records])

  const counts = useMemo(() => {
    let action = 0
    let active = 0
    let closed = 0
    for (const record of sorted) {
      if (matchesHandoffFilter(record, 'action')) action += 1
      if (matchesHandoffFilter(record, 'active')) active += 1
      if (record.status === 'closed') closed += 1
    }
    return { all: sorted.length, action, active, closed }
  }, [sorted])

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return sorted.filter((record) => {
      if (!matchesHandoffFilter(record, filter)) return false
      if (!needle) return true
      const haystack = [
        record.assignment,
        record.context,
        record.deliverable,
        record.due,
        record.sourceLabel,
        record.reply,
        record.error,
        record.source.title,
        record.source.projectName,
        record.target.title,
        record.target.projectName,
        HANDOFF_STATUS_META[record.status].label,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      return haystack.includes(needle)
    })
  }, [filter, query, sorted])

  const filterOptions = useMemo<Array<{ value: HandoffListFilter; label: string }>>(
    () => [
      { value: 'all', label: `All (${counts.all})` },
      { value: 'action', label: `Needs action (${counts.action})` },
      { value: 'active', label: `In flight (${counts.active})` },
      { value: 'closed', label: `Closed (${counts.closed})` },
    ],
    [counts],
  )

  const toggleExpanded = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  if (compact) {
    return <CompactHandoffDock records={records} onReview={onReview} onOpen={onOpen} onClose={onClose} onReturn={onReturn} onFollowUp={onFollowUp} onRetryFailed={onRetryFailed} sessionId={sessionId} prefiltered={prefiltered} />
  }

  if (records.length === 0) {
    return (
      <EmptyState icon={<ShieldCheck size={22} />} title="No handoffs yet">
        Send an approved brief from any session to another project or Chief of Staff without sharing the source transcript.
      </EmptyState>
    )
  }

  return (
    <section aria-label="Handoffs" {...stylex.props(styles.listRoot)}>
      <div {...stylex.props(styles.listToolbar)}>
        <Segmented<HandoffListFilter> label="Filter handoffs by status" value={filter} options={filterOptions} onChange={setFilter} />
        <div {...stylex.props(styles.listSearchWrap)}>
          <TextInput
            type="search"
            size="sm"
            label="Search handoffs"
            isLabelHidden
            value={query}
            onChange={setQuery}
            placeholder="Search handoffs…"
            aria-label="Search handoffs"
            startIcon={<MagnifyingGlass size={14} />}
            containerStyle={{ flex: 1, minWidth: 0 }}
          />
        </div>
      </div>

      <SurfaceSwap contentKey={visible.length ? 'list' : 'empty'} instant={instant}>
        {visible.length === 0 ? (
          <div {...stylex.props(styles.filteredEmpty)} role="status">
            <span>No handoffs match the current filter{query.trim() ? ` "${query.trim()}"` : ''}.</span>
            <ApexButton
              compact
              variant="quiet"
              onClick={() => {
                setFilter('all')
                setQuery('')
              }}
            >
              Show all
            </ApexButton>
          </div>
        ) : (
          <ul {...stylex.props(styles.listItems)}>
            <AnimatePresence initial={false}>
              {visible.map((record) => {
                const meta = HANDOFF_STATUS_META[record.status]
                const tones = toneStyles(meta.tone)
                const expanded = expandedIds.has(record.id)
                const detailsId = `handoff-details-${record.id}`
                const isIncoming = Boolean(sessionId && record.target.sessionId === sessionId)
                const isOutgoing = Boolean(sessionId && record.source.sessionId === sessionId)
                const canReturn = record.status === 'ready' && !record.returnedAt

                const cardBorderStyle =
                  record.status === 'closed'
                    ? styles.cardClosed
                    : record.status === 'needs_user'
                      ? styles.cardWarning
                      : record.status === 'ready' && !record.returnedAt
                        ? styles.cardSuccess
                        : record.status === 'failed'
                          ? styles.cardDanger
                          : record.status === 'proposed'
                            ? styles.cardAttention
                            : null

                return (
                  <li key={record.id}>
                    <Collapse instant={instant}>
                      <article {...stylex.props(styles.card, cardBorderStyle)}>
                        <div {...stylex.props(styles.cardTop)}>
                          <div {...stylex.props(styles.routeLine)}>
                            <EndpointButton endpoint={record.source} onOpen={onOpen} />
                            <ArrowRight size={12} aria-hidden="true" />
                            <EndpointButton endpoint={record.target} onOpen={onOpen} />
                            {isIncoming ? (
                              <span {...stylex.props(styles.pill, styles.pillNeutral)}>Incoming</span>
                            ) : isOutgoing ? (
                              <span {...stylex.props(styles.pill, styles.pillNeutral)}>Outgoing</span>
                            ) : null}
                            {record.parentId ? (
                              <span {...stylex.props(styles.pill, styles.pillAccent)}>
                                <Sparkle size={11} />
                                Routed item
                              </span>
                            ) : null}
                          </div>

                          <span {...stylex.props(styles.pill, tones.pill)} title={meta.description}>
                            <span aria-hidden="true" {...stylex.props(styles.dot, tones.dot)} />
                            {record.status === 'ready' && record.returnedAt ? 'Reply returned' : meta.label}
                          </span>
                        </div>

                        <p {...stylex.props(styles.assignmentText)}>{record.assignment}</p>

                        <div {...stylex.props(styles.metaRow)}>
                          {record.due ? (
                            <span {...stylex.props(styles.metaItem)}>
                              <CalendarDots size={12} />
                              Due {record.due}
                            </span>
                          ) : null}
                          {record.deliverable ? <span {...stylex.props(styles.metaItem)}>Deliverable: {record.deliverable}</span> : null}
                          <span {...stylex.props(styles.metaItem)}>{intentLabel(record.intent)}</span>
                          <span {...stylex.props(styles.metaItem)}>
                            <Clock size={12} />
                            Updated {formatHandoffTimestamp(record.updatedAt)}
                          </span>
                          {record.returnedAt ? (
                            <span {...stylex.props(styles.metaItem)}>
                              <CheckCircle size={12} />
                              Returned {formatHandoffTimestamp(record.returnedAt)}
                            </span>
                          ) : null}
                        </div>

                        <Reveal instant={instant}>
                          {record.status === 'ready' && record.reply ? (
                            <div {...stylex.props(styles.replyBox)}>
                              <span {...stylex.props(styles.replyLabel)}>Ready reply</span>
                              <p {...stylex.props(styles.replyText)}>{record.reply}</p>
                            </div>
                          ) : null}
                        </Reveal>

                        <Reveal instant={instant}>
                          {record.status === 'failed' && record.error ? (
                            <p role="alert" {...stylex.props(styles.errorBox)}>
                              <WarningCircle size={13} /> {record.error}
                            </p>
                          ) : null}
                        </Reveal>

                        <div {...stylex.props(styles.cardFooter)}>
                          <button type="button" aria-expanded={expanded} aria-controls={expanded ? detailsId : undefined} onClick={() => toggleExpanded(record.id)} {...stylex.props(styles.optionalToggle)}>
                            <PickerCaret disclosure open={expanded} instant={instant}><CaretDown size={12} /></PickerCaret>
                            <span>{expanded ? 'Hide details' : 'Details'}</span>
                          </button>

                          <div {...stylex.props(styles.cardActions)}>
                            <FollowUpButton record={record} sessionId={sessionId} onFollowUp={onFollowUp} />
                            {record.status === 'proposed' ? (
                              <>
                                <ApexButton compact variant="quiet" onClick={() => onClose(record)}>
                                  Dismiss
                                </ApexButton>
                                <ApexButton compact variant="primary" onClick={() => onReview(record)}>
                                  Review & send
                                </ApexButton>
                              </>
                            ) : null}

                            {record.status === 'needs_user' ? (
                              <ApexButton compact variant="primary" onClick={() => onOpen(record.target)}>
                                Open destination
                              </ApexButton>
                            ) : null}

                            {record.status === 'ready' ? (
                              <>
                                <ApexButton compact variant="quiet" onClick={() => onClose(record)}>
                                  Close
                                </ApexButton>
                                {canReturn ? (
                                  <ApexButton compact variant="primary" icon={<ArrowUUpLeft size={13} />} onClick={() => onReturn(record)}>
                                    Return to {endpointLabel(record.source)}
                                  </ApexButton>
                                ) : null}
                              </>
                            ) : null}

                            {record.status === 'failed' ? (
                              <>
                                <ApexButton compact variant="quiet" onClick={() => onClose(record)}>
                                  Dismiss
                                </ApexButton>
                                <ApexButton compact onClick={() => onOpen(record.reply ? record.source : record.target)}>
                                  Check session
                                </ApexButton>
                                {!record.reply && onRetryFailed ? (
                                  <ApexButton compact variant="primary" onClick={() => onRetryFailed(record)}>
                                    Edit & retry
                                  </ApexButton>
                                ) : null}
                              </>
                            ) : null}

                            {record.status === 'queued' || record.status === 'delivered' || record.status === 'working' ? (
                              <ApexButton compact variant="quiet" onClick={() => onClose(record)}>
                                Close
                              </ApexButton>
                            ) : null}
                          </div>
                        </div>

                        <Reveal instant={instant}>
                          {expanded ? (
                            <div id={detailsId} {...stylex.props(styles.detailsPanel)}>
                              <dl {...stylex.props(styles.detailsGrid)}>
                                <dt {...stylex.props(styles.detailsTerm)}>Status</dt>
                                <dd {...stylex.props(styles.detailsValue)}>{meta.description}</dd>

                                {record.context ? (
                                  <>
                                    <dt {...stylex.props(styles.detailsTerm)}>Context</dt>
                                    <dd {...stylex.props(styles.detailsValue)}>{record.context}</dd>
                                  </>
                                ) : null}

                                {record.deliverable ? (
                                  <>
                                    <dt {...stylex.props(styles.detailsTerm)}>Deliverable</dt>
                                    <dd {...stylex.props(styles.detailsValue)}>{record.deliverable}</dd>
                                  </>
                                ) : null}

                                {record.sourceLabel ? (
                                  <>
                                    <dt {...stylex.props(styles.detailsTerm)}>Source label</dt>
                                    <dd {...stylex.props(styles.detailsValue)}>{record.sourceLabel}</dd>
                                  </>
                                ) : null}

                                <dt {...stylex.props(styles.detailsTerm)}>Delivery</dt>
                                <dd {...stylex.props(styles.detailsValue)}>{intentLabel(record.intent)}</dd>

                                <dt {...stylex.props(styles.detailsTerm)}>Created</dt>
                                <dd {...stylex.props(styles.detailsValue)}>{new Date(record.createdAt).toLocaleString()}</dd>

                                {record.parentId ? (
                                  <>
                                    <dt {...stylex.props(styles.detailsTerm)}>Parent</dt>
                                    <dd {...stylex.props(styles.detailsValue)}>
                                      {records.find((item) => item.id === record.parentId)?.assignment ?? record.parentId}
                                    </dd>
                                  </>
                                ) : null}

                                {record.reply && record.status !== 'ready' ? (
                                  <>
                                    <dt {...stylex.props(styles.detailsTerm)}>Reply</dt>
                                    <dd {...stylex.props(styles.detailsValue)}>{record.reply}</dd>
                                  </>
                                ) : null}
                              </dl>
                            </div>
                          ) : null}
                        </Reveal>
                      </article>
                    </Collapse>
                  </li>
                )
              })}
            </AnimatePresence>
          </ul>
        )}
      </SurfaceSwap>
    </section>
  )
}

import { Banner } from '@astryxdesign/core/Banner'
import { TextArea } from '@astryxdesign/core/TextArea'
import { TextInput } from '@astryxdesign/core/TextInput'
import * as stylex from '@stylexjs/stylex'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, CalendarDots, CaretDown, CaretRight, Check, Folder, MagnifyingGlass, ShieldCheck, Sparkle } from '@/components/icons'
import { ApexButton, Modal, Segmented } from '@/components/ui'
import { errorMessage } from '@/lib/errors'
import type { HandoffApi, HandoffDestination, HandoffRecord, PromptDeliveryIntent } from '@/types/api'
import {
  HANDOFF_FIELD_LIMITS,
  buildHandoffDraft,
  destinationStatusLabel,
  destinationWakeExplanation,
  endpointContextLabel,
  endpointLabel,
  groupDestinations,
  intentLabel,
  isChiefEndpoint,
  isVirtualChiefEndpoint,
  isWaitingDestination,
  resolveDestinationSessionId,
  validateHandoffBriefLimits,
  willWakeDestination,
} from './handoff-meta'
import { styles } from './handoffs.stylex'

export interface HandoffDialogProps {
  api: HandoffApi
  sourceSessionId: string
  initialText: string
  onClose(): void
  onSent(record: HandoffRecord): void
  proposal?: HandoffRecord
  initialTargetSessionId?: string
  initialSearch?: string
}

const INTENT_OPTIONS: Array<{ value: PromptDeliveryIntent; label: string }> = [
  { value: 'queue', label: 'Queue (default)' },
  { value: 'steer', label: 'Steer now' },
]

function destinationTone(status: HandoffDestination['status']): 'accent' | 'warning' | 'neutral' {
  if (status === 'running') return 'accent'
  if (status === 'waiting') return 'warning'
  return 'neutral'
}

export function HandoffDialog({ api, sourceSessionId, initialText, onClose, onSent, proposal, initialTargetSessionId, initialSearch }: HandoffDialogProps) {
  const searchId = useId()
  const optionalPanelId = useId()

  const [step, setStep] = useState<'compose' | 'review'>('compose')
  const [assignment, setAssignment] = useState(() => proposal?.assignment ?? initialText)
  const [context, setContext] = useState(() => proposal?.context ?? '')
  const [deliverable, setDeliverable] = useState(() => proposal?.deliverable ?? '')
  const [due, setDue] = useState(() => proposal?.due ?? '')
  const [sourceLabel, setSourceLabel] = useState(() => proposal?.sourceLabel ?? '')
  const [intent, setIntent] = useState<PromptDeliveryIntent>(() => proposal?.intent ?? 'queue')
  const [showOptional, setShowOptional] = useState(() => Boolean(proposal?.context || proposal?.deliverable || proposal?.due || proposal?.sourceLabel))

  const [destinations, setDestinations] = useState<HandoffDestination[]>([])
  const [loadingDestinations, setLoadingDestinations] = useState(true)
  const [destinationsError, setDestinationsError] = useState('')
  const [destinationQuery, setDestinationQuery] = useState(() => (proposal ? '' : (initialSearch ?? '')))
  const [selectedTargetId, setSelectedTargetId] = useState(() => proposal?.target.sessionId ?? initialTargetSessionId ?? '')

  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')
  const sendingRef = useRef(false)
  const proposalId = proposal?.id

  // Reset form state when switching proposals, source session, or initial target hints.
  // Proposals and preselected targets always start in 'compose' so manual Review -> Send is retained.
  useEffect(() => {
    setStep('compose')
    setAssignment(proposal?.assignment ?? initialText)
    setContext(proposal?.context ?? '')
    setDeliverable(proposal?.deliverable ?? '')
    setDue(proposal?.due ?? '')
    setSourceLabel(proposal?.sourceLabel ?? '')
    setIntent(proposal?.intent ?? 'queue')
    setShowOptional(Boolean(proposal?.context || proposal?.deliverable || proposal?.due || proposal?.sourceLabel))
    setSelectedTargetId(proposal?.target.sessionId ?? initialTargetSessionId ?? '')
    setDestinationQuery(proposal ? '' : (initialSearch ?? ''))
    setSendError('')
  }, [proposalId, sourceSessionId, initialTargetSessionId, initialSearch])

  const loadDestinations = useCallback(async () => {
    setLoadingDestinations(true)
    setDestinationsError('')
    return api.destinations(sourceSessionId)
  }, [api, sourceSessionId])

  const applyResolvedSelection = useCallback(
    (list: HandoffDestination[]) => {
      const targetForProposal = proposal ? resolveDestinationSessionId(list, proposal.target.sessionId, proposal.target.kind) : ''
      const targetForInitial = !proposal && initialTargetSessionId ? resolveDestinationSessionId(list, initialTargetSessionId, initialTargetSessionId === 'chief' ? 'chief' : undefined) : ''
      setSelectedTargetId((current) => {
        if (current && list.some((item) => item.sessionId === current)) return current
        if (proposal) return targetForProposal
        if (initialTargetSessionId) return targetForInitial
        if (initialSearch?.trim()) {
          const matches = list.filter((item) => [item.projectName, item.title].join(' ').toLowerCase() === initialSearch.trim().toLowerCase())
          return matches.length === 1 ? matches[0].sessionId : ''
        }
        if (list.length === 1 && !isWaitingDestination(list[0].status)) {
          return list[0].sessionId
        }
        return ''
      })
      if (!proposal && initialTargetSessionId && targetForInitial) {
        setDestinationQuery('')
      }
    },
    [initialSearch, initialTargetSessionId, proposal],
  )

  useEffect(() => {
    let active = true
    setLoadingDestinations(true)
    setDestinationsError('')
    void loadDestinations().then(
      (list) => {
        if (!active) return
        setDestinations(list)
        setLoadingDestinations(false)
        applyResolvedSelection(list)
      },
      (error: unknown) => {
        if (!active) return
        setDestinations([])
        setDestinationsError(errorMessage(error))
        setLoadingDestinations(false)
      },
    )
    return () => {
      active = false
    }
  }, [applyResolvedSelection, loadDestinations])

  const retryLoadDestinations = useCallback(() => {
    setLoadingDestinations(true)
    setDestinationsError('')
    void loadDestinations().then(
      (list) => {
        setDestinations(list)
        setLoadingDestinations(false)
        applyResolvedSelection(list)
      },
      (error: unknown) => {
        setDestinations([])
        setDestinationsError(errorMessage(error))
        setLoadingDestinations(false)
      },
    )
  }, [applyResolvedSelection, loadDestinations])

  const groupedDestinations = useMemo(() => groupDestinations(destinations, destinationQuery), [destinations, destinationQuery])

  const selectedDestination = useMemo(() => destinations.find((item) => item.sessionId === selectedTargetId) ?? null, [destinations, selectedTargetId])

  const selectedIsWaiting = Boolean(selectedDestination && isWaitingDestination(selectedDestination.status))

  const proposalTargetUnavailable = Boolean(
    proposal && !loadingDestinations && !destinationsError && !resolveDestinationSessionId(destinations, proposal.target.sessionId, proposal.target.kind) && !selectedDestination,
  )

  const draft = useMemo(
    () =>
      buildHandoffDraft({
        targetSessionId: selectedTargetId,
        intent,
        assignment,
        context,
        deliverable,
        due,
        sourceLabel,
      }),
    [selectedTargetId, intent, assignment, context, deliverable, due, sourceLabel],
  )

  const fieldErrors = useMemo(() => validateHandoffBriefLimits(draft), [draft])
  const hasLimitErrors = Object.keys(fieldErrors).length > 0

  useEffect(() => {
    if (fieldErrors.context || fieldErrors.deliverable || fieldErrors.due || fieldErrors.sourceLabel) {
      setShowOptional(true)
    }
  }, [fieldErrors.context, fieldErrors.deliverable, fieldErrors.due, fieldErrors.sourceLabel])

  const canReview = Boolean(!loadingDestinations && !destinationsError && selectedDestination && !selectedIsWaiting && draft.assignment.length > 0 && !hasLimitErrors)

  const handleOpenReview = useCallback(() => {
    if (!canReview) return
    setSendError('')
    setStep('review')
  }, [canReview])

  const handleConfirmSend = useCallback(async () => {
    if (!selectedDestination || selectedIsWaiting || !draft.assignment || hasLimitErrors || sendingRef.current) return
    sendingRef.current = true
    setSending(true)
    setSendError('')
    try {
      // A returned record with status 'failed' is already persisted by the host;
      // always forward it to onSent(record) so the host closes the dialog and reports status.
      const token = selectedDestination.reviewToken
      const record = await api.send(sourceSessionId, token ? { ...draft, reviewToken: token } : draft, proposal?.id)
      onSent(record)
    } catch (error) {
      setSendError(errorMessage(error))
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }, [api, draft, hasLimitErrors, onSent, proposal?.id, selectedDestination, selectedIsWaiting, sourceSessionId])

  const modalTitle = step === 'review' ? (proposal ? 'Review proposed handoff' : 'Review handoff') : proposal ? 'Approve handoff proposal' : 'Send handoff brief'

  const destinationName = selectedDestination ? endpointLabel(selectedDestination) : ''

  const optionalFilledCount = [context, deliverable, due, sourceLabel].filter((value) => value.trim().length > 0).length

  const footer =
    step === 'compose' ? (
      <>
        <ApexButton variant="quiet" onClick={onClose}>
          Cancel
        </ApexButton>
        <ApexButton variant="primary" disabled={!canReview} endIcon={<ArrowRight size={14} />} onClick={handleOpenReview}>
          Review handoff
        </ApexButton>
      </>
    ) : (
      <div {...stylex.props(styles.footerSplit)}>
        <ApexButton
          variant="quiet"
          disabled={sending}
          icon={<ArrowLeft size={14} />}
          onClick={() => {
            if (sendError) retryLoadDestinations()
            setSendError('')
            setStep('compose')
          }}
        >
          Edit brief
        </ApexButton>
        <div {...stylex.props(styles.footerActions)}>
          <ApexButton variant="quiet" disabled={sending} onClick={onClose}>
            Cancel
          </ApexButton>
          <ApexButton variant="primary" disabled={sending || !selectedDestination || selectedIsWaiting || !draft.assignment || hasLimitErrors} onClick={() => void handleConfirmSend()}>
            {sending ? 'Sending…' : `Send to ${destinationName}`}
          </ApexButton>
        </div>
      </div>
    )

  return (
    <Modal
      title={modalTitle}
      onClose={() => {
        if (!sendingRef.current) onClose()
      }}
      footer={footer}
    >
      <div {...stylex.props(styles.dialogStack)}>
        {proposal ? (
          <div {...stylex.props(styles.proposalHeader)} role="note">
            <Sparkle size={15} {...stylex.props(styles.boundaryIcon)} />
            <div>
              <div {...stylex.props(styles.proposalTitle)}>{isChiefEndpoint(proposal.source) ? 'Proposed by Chief of Staff' : `Proposed by ${endpointLabel(proposal.source)}`}</div>
              <p {...stylex.props(styles.proposalSub)}>Nothing has been sent yet. Check the destination and edit the brief before approving it.</p>
            </div>
          </div>
        ) : (
          <p {...stylex.props(styles.boundaryNote)} role="note">
            <ShieldCheck size={15} {...stylex.props(styles.boundaryIcon)} />
            <span>Only the reviewed brief is sent. No transcript, email, or attachments are added automatically.</span>
          </p>
        )}

        {step === 'compose' ? (
          <>
            <section {...stylex.props(styles.section)} aria-label="Destination">
              <div {...stylex.props(styles.sectionHead)}>
                <label htmlFor={searchId} {...stylex.props(styles.sectionLabel)}>
                  Destination
                </label>
                <span {...stylex.props(styles.sectionHint)}>Choose a session or the global Chief</span>
              </div>

              {destinationsError ? (
                <>
                  <Banner status="error" role="alert" title={destinationsError} />
                  <ApexButton compact onClick={retryLoadDestinations}>
                    Retry
                  </ApexButton>
                </>
              ) : (
                <>
                  <div {...stylex.props(styles.searchRow)}>
                    <MagnifyingGlass size={14} {...stylex.props(styles.searchIcon)} />
                    <input
                      id={searchId}
                      type="search"
                      value={destinationQuery}
                      onChange={(event) => setDestinationQuery(event.target.value)}
                      placeholder="Filter projects, sessions, or Chief of Staff…"
                      aria-label="Search authorized destinations"
                      disabled={loadingDestinations}
                      {...stylex.props(styles.searchInput)}
                    />
                  </div>

                  {proposalTargetUnavailable && proposal ? (
                    <Banner
                      status="warning"
                      role="alert"
                      title={`Proposed destination "${endpointLabel(proposal.target)}" is not currently in your authorized destinations. Select an authorized destination below.`}
                    />
                  ) : null}

                  <div role="radiogroup" aria-label="Authorized destinations" {...stylex.props(styles.destinationViewport)}>
                    {loadingDestinations ? (
                      <div role="status" {...stylex.props(styles.destinationEmpty)}>
                        Loading authorized destinations…
                      </div>
                    ) : groupedDestinations.length === 0 ? (
                      <div {...stylex.props(styles.destinationEmpty)}>
                        {destinations.length === 0 ? 'No authorized destinations are available for this session.' : `No destinations match "${destinationQuery.trim()}".`}
                      </div>
                    ) : (
                      groupedDestinations.map((group) => (
                        <div key={group.key} {...stylex.props(styles.destinationGroup)}>
                          <div {...stylex.props(styles.destinationGroupHeader)}>
                            <span {...stylex.props(styles.destinationGroupTitle)}>
                              {group.kind === 'chief' ? <Sparkle size={12} /> : <Folder size={12} />}
                              {group.label}
                            </span>
                            <span {...stylex.props(styles.destinationGroupCounts)}>
                              {group.kind === 'chief'
                                ? group.hasVirtualChief
                                  ? 'Starts on approval'
                                  : group.waitingCount > 0 && group.liveCount === 0
                                    ? 'Waiting for decision'
                                    : group.liveCount > 0
                                      ? 'Live'
                                      : 'Saved'
                                : [
                                    group.liveCount > 0 ? `${group.liveCount} live` : null,
                                    group.waitingCount > 0 ? `${group.waitingCount} waiting` : null,
                                    group.savedCount > 0 ? `${group.savedCount} saved` : null,
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')}
                            </span>
                          </div>
                          {group.items.map((item) => {
                            const selected = item.sessionId === selectedTargetId
                            const waiting = isWaitingDestination(item.status)
                            const tone = destinationTone(item.status)
                            const pillToneStyle = tone === 'accent' ? styles.pillAccent : tone === 'warning' ? styles.pillWarning : styles.pillNeutral
                            const dotToneStyle = tone === 'accent' ? styles.dotAccent : tone === 'warning' ? styles.dotWarning : styles.dotNeutral
                            const chief = isChiefEndpoint(item)
                            const virtualChief = isVirtualChiefEndpoint(item) && item.status === 'saved'
                            const subtitle = waiting
                              ? `${chief ? 'Global coordinator' : item.projectName} · unavailable until decision is resolved`
                              : chief
                                ? virtualChief
                                  ? 'Global coordinator · starts on first handoff'
                                  : 'Global coordinator · routes across projects'
                                : item.projectName
                            return (
                              <button
                                key={item.sessionId}
                                type="button"
                                role="radio"
                                aria-checked={selected}
                                onClick={() => setSelectedTargetId(item.sessionId)}
                                {...stylex.props(
                                  styles.destinationOption,
                                  waiting && styles.destinationOptionWaiting,
                                  selected && (waiting ? styles.destinationOptionWaitingSelected : styles.destinationOptionSelected),
                                )}
                              >
                                <span {...stylex.props(styles.destinationMain)}>
                                  <span aria-hidden="true" {...stylex.props(styles.dot, dotToneStyle)} />
                                  <span {...stylex.props(styles.destinationText)}>
                                    <span {...stylex.props(styles.destinationTitle)}>{endpointLabel(item)}</span>
                                    <span {...stylex.props(styles.destinationSub)}>{subtitle}</span>
                                  </span>
                                </span>
                                <span {...stylex.props(styles.pill, pillToneStyle)}>
                                  {selected && !waiting ? <Check size={11} /> : null}
                                  {destinationStatusLabel(item)}
                                </span>
                              </button>
                            )
                          })}
                        </div>
                      ))
                    )}
                  </div>
                </>
              )}
            </section>

            <section {...stylex.props(styles.section)} aria-label="Brief">
              <TextArea
                label="Assignment brief"
                isRequired
                rows={4}
                maxLength={HANDOFF_FIELD_LIMITS.assignment}
                status={fieldErrors.assignment ? { type: 'error', message: fieldErrors.assignment } : undefined}
                value={assignment}
                onChange={setAssignment}
                placeholder="Write the minimal approved brief to send across projects…"
                containerClassName="field"
              />

              <button type="button" aria-expanded={showOptional} aria-controls={optionalPanelId} onClick={() => setShowOptional((prev) => !prev)} {...stylex.props(styles.optionalToggle)}>
                {showOptional ? <CaretDown size={12} /> : <CaretRight size={12} />}
                <span>
                  Optional brief fields
                  {optionalFilledCount > 0 ? ` (${optionalFilledCount} filled)` : ''}
                </span>
              </button>

              {showOptional ? (
                <div id={optionalPanelId} {...stylex.props(styles.optionalPanel)}>
                  <TextArea
                    label="Approved context"
                    rows={3}
                    maxLength={HANDOFF_FIELD_LIMITS.context}
                    status={fieldErrors.context ? { type: 'error', message: fieldErrors.context } : undefined}
                    value={context}
                    onChange={setContext}
                    placeholder="Only include sanitized facts the destination needs…"
                    containerClassName="field"
                  />
                  <div {...stylex.props(styles.fieldGrid)}>
                    <div>
                      <TextInput
                        label="Deliverable"
                        status={fieldErrors.deliverable ? { type: 'error', message: fieldErrors.deliverable } : undefined}
                        value={deliverable}
                        onChange={setDeliverable}
                        placeholder="e.g. Architecture recommendation"
                        containerClassName="field"
                      />
                      {deliverable.trim().length > 0 ? (
                        <div {...stylex.props(styles.fieldCounter, Boolean(fieldErrors.deliverable) && styles.fieldCounterOver)}>
                          {deliverable.trim().length.toLocaleString()} / {HANDOFF_FIELD_LIMITS.deliverable.toLocaleString()}
                        </div>
                      ) : null}
                    </div>
                    <div>
                      <TextInput
                        label="Due"
                        status={fieldErrors.due ? { type: 'error', message: fieldErrors.due } : undefined}
                        value={due}
                        onChange={setDue}
                        placeholder="e.g. Friday 2pm"
                        containerClassName="field"
                      />
                      {due.trim().length > 0 ? (
                        <div {...stylex.props(styles.fieldCounter, Boolean(fieldErrors.due) && styles.fieldCounterOver)}>
                          {due.trim().length.toLocaleString()} / {HANDOFF_FIELD_LIMITS.due.toLocaleString()}
                        </div>
                      ) : null}
                    </div>
                  </div>
                  <div>
                    <TextInput
                      label="Source label"
                      status={fieldErrors.sourceLabel ? { type: 'error', message: fieldErrors.sourceLabel } : undefined}
                      value={sourceLabel}
                      onChange={setSourceLabel}
                      placeholder="e.g. Work brief (Teams/email excluded)"
                      containerClassName="field"
                    />
                    {sourceLabel.trim().length > 0 ? (
                      <div {...stylex.props(styles.fieldCounter, Boolean(fieldErrors.sourceLabel) && styles.fieldCounterOver)}>
                        {sourceLabel.trim().length.toLocaleString()} / {HANDOFF_FIELD_LIMITS.sourceLabel.toLocaleString()}
                      </div>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </section>

            <section {...stylex.props(styles.section)} aria-label="Delivery timing">
              {selectedIsWaiting && selectedDestination ? (
                <Banner
                  status="warning"
                  role="alert"
                  title={`${destinationName} is waiting for a human decision and cannot accept handoffs right now. Resolve its pending question first or choose another destination.`}
                />
              ) : (
                <>
                  <div {...stylex.props(styles.intentRow)}>
                    <span {...stylex.props(styles.sectionLabel)}>Delivery timing</span>
                    <Segmented<PromptDeliveryIntent> label="Delivery timing" value={intent} options={INTENT_OPTIONS} onChange={setIntent} />
                  </div>
                  <p
                    role="note"
                    {...stylex.props(
                      styles.wakeCallout,
                      selectedDestination && (willWakeDestination(selectedDestination.status) || (selectedDestination.status === 'running' && intent === 'steer')) && styles.wakeCalloutAttention,
                    )}
                  >
                    {selectedDestination
                      ? destinationWakeExplanation(selectedDestination, intent)
                      : intent === 'steer'
                        ? 'Steer guides an active run at the next opportunity. Select a destination first.'
                        : 'Queue (default) waits for the destination to finish its current turn, or wakes an idle/saved session.'}
                  </p>
                </>
              )}
            </section>
          </>
        ) : (
          <>
            {sendError ? <Banner status="error" role="alert" title={sendError} /> : null}

            <dl {...stylex.props(styles.reviewRows)} aria-label="Handoff destination and delivery">
              {proposal ? (
                <div {...stylex.props(styles.reviewRow)}>
                  <dt {...stylex.props(styles.reviewLabel)}>Proposal</dt>
                  <dd {...stylex.props(styles.reviewValue)}>
                    {endpointLabel(proposal.source)} · {endpointContextLabel(proposal.source)}
                  </dd>
                </div>
              ) : null}
              <div {...stylex.props(styles.reviewRow)}>
                <dt {...stylex.props(styles.reviewLabel, proposal && styles.reviewDivided)}>Destination</dt>
                <dd {...stylex.props(styles.reviewValue, proposal && styles.reviewDivided)}>
                  <strong>{destinationName}</strong>
                  {selectedDestination ? (
                    <>
                      {' '}
                      · {endpointContextLabel(selectedDestination)} · {destinationStatusLabel(selectedDestination)}
                    </>
                  ) : null}
                </dd>
              </div>
              <div {...stylex.props(styles.reviewRow)}>
                <dt {...stylex.props(styles.reviewLabel, styles.reviewDivided)}>Delivery</dt>
                <dd {...stylex.props(styles.reviewValue, styles.reviewDivided)}>
                  <div>{intentLabel(draft.intent)}</div>
                  {selectedDestination ? <div {...stylex.props(styles.proposalSub)}>{destinationWakeExplanation(selectedDestination, draft.intent)}</div> : null}
                </dd>
              </div>
            </dl>

            {selectedDestination?.kind === 'chief' && (
              <p {...stylex.props(styles.wakeCallout)}>
                The global Chief can read authorized projects. Until this handoff is ready or closed, the Chief’s session assignments require individual approval.
              </p>
            )}
            <section {...stylex.props(styles.section)} aria-label="What crosses the boundary">
              <div {...stylex.props(styles.sectionHead)}>
                <h3 {...stylex.props(styles.sectionLabel)}>What will be sent</h3>
                <span {...stylex.props(styles.sectionHint)}>No transcript attached</span>
              </div>

              <div {...stylex.props(styles.payloadBox)}>
                <div {...stylex.props(styles.payloadBlock)}>
                  <span {...stylex.props(styles.payloadFieldLabel)}>Assignment</span>
                  <p {...stylex.props(styles.payloadText)}>{draft.assignment}</p>
                </div>

                {draft.context ? (
                  <div {...stylex.props(styles.payloadBlock)}>
                    <span {...stylex.props(styles.payloadFieldLabel)}>Approved context</span>
                    <p {...stylex.props(styles.payloadText)}>{draft.context}</p>
                  </div>
                ) : null}

                {draft.deliverable || draft.due || draft.sourceLabel ? (
                  <div {...stylex.props(styles.payloadMetaRow)}>
                    {draft.deliverable ? (
                      <span {...stylex.props(styles.payloadMetaChip)}>
                        <strong>Deliverable:</strong> {draft.deliverable}
                      </span>
                    ) : null}
                    {draft.due ? (
                      <span {...stylex.props(styles.payloadMetaChip)}>
                        <CalendarDots size={12} />
                        <strong>Due:</strong> {draft.due}
                      </span>
                    ) : null}
                    {draft.sourceLabel ? (
                      <span {...stylex.props(styles.payloadMetaChip)}>
                        <strong>Source:</strong> {draft.sourceLabel}
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </section>
          </>
        )}
      </div>
    </Modal>
  )
}

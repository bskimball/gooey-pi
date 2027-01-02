import { Banner } from '@astryxdesign/core/Banner'
import { TextArea } from '@astryxdesign/core/TextArea'
import { TextInput } from '@astryxdesign/core/TextInput'
import * as stylex from '@stylexjs/stylex'
import { useEffect, useId, useMemo, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useMachine } from '@xstate/react'
import { handoffDialogMachine } from './handoffDialogMachine'
import { ArrowLeft, ArrowRight, CalendarDots, CaretDown, CaretRight, Check, Folder, MagnifyingGlass, ShieldCheck, Sparkle } from '@/components/icons'
import { ApexButton, Modal, Segmented } from '@/components/ui'
import { errorMessage } from '@/lib/errors'
import type { HandoffApi, HandoffDestination, HandoffEndpoint, HandoffRecord, PromptDeliveryIntent } from '@/types/api'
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
  onOpenDestination?(endpoint: HandoffEndpoint): void
  proposal?: HandoffRecord
  initialTargetSessionId?: string
  initialSearch?: string
  initialContext?: string
  initialDeliverable?: string
  initialDue?: string
  initialSourceLabel?: string
  initialIntent?: PromptDeliveryIntent
  parentId?: string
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

export function HandoffDialog({
  api,
  sourceSessionId,
  initialText,
  onClose,
  onSent,
  onOpenDestination,
  proposal,
  initialTargetSessionId,
  initialSearch,
  initialContext,
  initialDeliverable,
  initialDue,
  initialSourceLabel,
  initialIntent,
  parentId,
}: HandoffDialogProps) {
  const searchId = useId()
  const optionalPanelId = useId()

  const input = useMemo(
    () => ({ api, sourceSessionId, initialText, proposal, initialTargetSessionId, initialSearch, initialContext, initialDeliverable, initialDue, initialSourceLabel, initialIntent, parentId }),
    [api, sourceSessionId, initialText, proposal, initialTargetSessionId, initialSearch, initialContext, initialDeliverable, initialDue, initialSourceLabel, initialIntent, parentId],
  )
  const [snapshot, send, actor] = useMachine(handoffDialogMachine, { input })
  const { assignment, context, deliverable, due, sourceLabel, intent, showOptional, destinations, destinationsError, destinationQuery, selectedTargetId, sendError } = snapshot.context
  const loadingDestinations = snapshot.matches({ destinations: 'loading' })
  const sending = snapshot.matches({ flow: 'sending' })
  const step = snapshot.matches({ flow: 'review' }) || (snapshot.matches({ flow: 'sending' }) && Boolean(proposal)) ? 'review' : 'compose'
  const isProposal = Boolean(proposal)
  const retryLoadDestinations = () => send({ type: 'RETRY' })

  useEffect(() => {
    if (actor.getSnapshot().context.input !== input) send({ type: 'LOAD', input })
  }, [actor, input, send])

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
        parentId: proposal ? undefined : parentId,
        intent,
        assignment,
        context,
        deliverable,
        due,
        sourceLabel,
      }),
    [selectedTargetId, intent, assignment, context, deliverable, due, sourceLabel, proposal, parentId],
  )

  const fieldErrors = useMemo(() => validateHandoffBriefLimits(draft), [draft])
  const hasLimitErrors = Object.keys(fieldErrors).length > 0

  useEffect(() => {
    if (fieldErrors.context || fieldErrors.deliverable || fieldErrors.due || fieldErrors.sourceLabel) {
      send({ type: 'CHANGE', fields: { showOptional: true } })
    }
  }, [fieldErrors.context, fieldErrors.deliverable, fieldErrors.due, fieldErrors.sourceLabel, send])

  const canReview = Boolean(!loadingDestinations && !destinationsError && selectedDestination && !selectedIsWaiting && draft.assignment.length > 0 && !hasLimitErrors)

  const handleOpenReview = () => {
    if (canReview) send({ type: 'REVIEW' })
  }

  const flatDestinations = useMemo(() => groupedDestinations.flatMap((group) => group.items), [groupedDestinations])
  const activeTabTargetId = useMemo(() => {
    if (flatDestinations.some((item) => item.sessionId === selectedTargetId)) return selectedTargetId
    return flatDestinations[0]?.sessionId ?? ''
  }, [flatDestinations, selectedTargetId])

  const handleRadioKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!flatDestinations.length) return
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return
    event.preventDefault()
    const currentIndex = Math.max(0, flatDestinations.findIndex((item) => item.sessionId === activeTabTargetId))
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? flatDestinations.length - 1
          : (currentIndex + (event.key === 'ArrowDown' ? 1 : -1) + flatDestinations.length) % flatDestinations.length
    const next = flatDestinations[nextIndex]
    if (!next) return
    send({ type: 'CHANGE', fields: { selectedTargetId: next.sessionId } })
    const container = event.currentTarget
    requestAnimationFrame(() => {
      container.querySelector<HTMLButtonElement>(`button[data-destination-id="${CSS.escape(next.sessionId)}"]`)?.focus()
    })
  }

  const handleConfirmSend = async () => {
    const canSendFromCurrentStep = isProposal
      ? actor.getSnapshot().matches({ flow: 'review' })
      : actor.getSnapshot().matches({ flow: 'compose' }) || actor.getSnapshot().matches({ flow: 'review' })
    if (sendError || !selectedDestination || selectedIsWaiting || !draft.assignment || hasLimitErrors || !canSendFromCurrentStep) return
    send({ type: 'SEND' })
    try {
      // A returned record with status 'failed' is already persisted by the host;
      // always forward it to onSent(record) so the host closes the dialog and reports status.
      const token = selectedDestination.reviewToken
      const record = await api.send(sourceSessionId, token ? { ...draft, reviewToken: token } : draft, proposal?.id)
      onSent(record)
      send({ type: 'SENT' })
    } catch (error) {
      send({ type: 'SEND_FAILED', error: errorMessage(error) })
    }
  }

  const handleDialogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !sending) {
      event.preventDefault()
      if (step === 'compose' && isProposal) handleOpenReview()
      else void handleConfirmSend()
    }
  }

  const modalTitle = step === 'review' ? (proposal ? 'Review proposed handoff' : 'Review handoff') : proposal ? 'Approve handoff proposal' : 'Send handoff brief'

  const destinationName = selectedDestination ? endpointLabel(selectedDestination) : ''

  const optionalFilledCount = [context, deliverable, due, sourceLabel].filter((value) => value.trim().length > 0).length

  const footer =
    step === 'compose' ? (
      <>
        <ApexButton variant="quiet" disabled={sending} onClick={onClose}>
          Cancel
        </ApexButton>
        {isProposal ? (
          <ApexButton variant="primary" disabled={!canReview} endIcon={<ArrowRight size={14} />} onClick={handleOpenReview}>
            Review handoff
          </ApexButton>
        ) : (
          <ApexButton
            variant="primary"
            disabled={!canReview || sending || Boolean(sendError)}
            onClick={() => void handleConfirmSend()}
          >
            {sending ? 'Sending…' : destinationName ? `Send to ${destinationName}` : 'Send handoff'}
          </ApexButton>
        )}
      </>
    ) : (
      <div {...stylex.props(styles.footerSplit)}>
        <ApexButton
          variant="quiet"
          disabled={sending}
          icon={<ArrowLeft size={14} />}
          onClick={() => {
            if (sendError) retryLoadDestinations()
            send({ type: 'EDIT' })
          }}
        >
          {sendError ? 'Reopen handoff' : 'Edit brief'}
        </ApexButton>
        <div {...stylex.props(styles.footerActions)}>
          <ApexButton variant="quiet" disabled={sending} onClick={onClose}>
            Cancel
          </ApexButton>
          <ApexButton
            variant="primary"
            disabled={sending || Boolean(sendError) || !selectedDestination || selectedIsWaiting || !draft.assignment || hasLimitErrors}
            onClick={() => void handleConfirmSend()}
          >
            {sending ? 'Sending…' : `Send to ${destinationName}`}
          </ApexButton>
        </div>
      </div>
    )

  return (
    <Modal
      xstyle={styles.dialogSurface}
      title={modalTitle}
      onClose={() => {
        if (!actor.getSnapshot().matches({ flow: 'sending' })) onClose()
      }}
      footer={footer}
    >
      <div {...stylex.props(styles.dialogStack)} onKeyDown={handleDialogKeyDown}>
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
            {sendError ? (
              <>
                <Banner status="error" role="alert" title={sendError} />
                <ApexButton compact variant="quiet" onClick={() => { retryLoadDestinations(); send({ type: 'CHANGE', fields: {} }) }}>
                  Refresh destinations
                </ApexButton>
              </>
            ) : null}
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
                    <TextInput
                      size="sm"
                      label="Search authorized destinations"
                      isLabelHidden
                      startIcon={<MagnifyingGlass size={14} />}
                      containerStyle={{ flex: 1, minWidth: 0 }}
                      id={searchId}
                      type="search"
                      value={destinationQuery}
                      onChange={(destinationQuery) => send({ type: 'CHANGE', fields: { destinationQuery } })}
                      placeholder="Filter projects, sessions, or Chief of Staff…"
                      aria-label="Search authorized destinations"
                      isDisabled={loadingDestinations}
                      ref={(node) => {
                        if (node) node.disabled = loadingDestinations
                      }}
                    />
                  </div>

                  {proposalTargetUnavailable && proposal ? (
                    <Banner
                      status="warning"
                      role="alert"
                      title={`Proposed destination "${endpointLabel(proposal.target)}" is not currently in your authorized destinations. Select an authorized destination below.`}
                    />
                  ) : null}

                  <div role="radiogroup" aria-label="Authorized destinations" onKeyDown={handleRadioKeyDown} {...stylex.props(styles.destinationViewport)}>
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
                                data-destination-id={item.sessionId}
                                tabIndex={item.sessionId === activeTabTargetId ? 0 : -1}
                                aria-checked={selected}
                                onClick={() => send({ type: 'CHANGE', fields: { selectedTargetId: item.sessionId } })}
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
                onChange={(assignment) => send({ type: 'CHANGE', fields: { assignment } })}
                placeholder="Write the minimal approved brief to send across projects…"
                containerClassName="field"
              />

              <button
                type="button"
                aria-expanded={showOptional}
                aria-controls={optionalPanelId}
                onClick={() => send({ type: 'CHANGE', fields: { showOptional: !showOptional } })}
                {...stylex.props(styles.optionalToggle)}
              >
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
                    onChange={(context) => send({ type: 'CHANGE', fields: { context } })}
                    placeholder="Only include sanitized facts the destination needs…"
                    containerClassName="field"
                  />
                  <div {...stylex.props(styles.fieldGrid)}>
                    <div>
                      <TextInput
                        label="Deliverable"
                        status={fieldErrors.deliverable ? { type: 'error', message: fieldErrors.deliverable } : undefined}
                        value={deliverable}
                        onChange={(deliverable) => send({ type: 'CHANGE', fields: { deliverable } })}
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
                        onChange={(due) => send({ type: 'CHANGE', fields: { due } })}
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
                      onChange={(sourceLabel) => send({ type: 'CHANGE', fields: { sourceLabel } })}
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
                <>
                  <Banner
                    status="warning"
                    role="alert"
                    title={`${destinationName} is waiting for a human decision and cannot accept handoffs right now. Resolve its pending question first or choose another destination.`}
                  />
                  {onOpenDestination ? (
                    <ApexButton
                      compact
                      variant="quiet"
                      onClick={() => {
                        onOpenDestination(selectedDestination)
                        onClose()
                      }}
                    >
                      Open {destinationName}
                    </ApexButton>
                  ) : null}
                </>
              ) : (
                <>
                  <div {...stylex.props(styles.intentRow)}>
                    <span {...stylex.props(styles.sectionLabel)}>Delivery timing</span>
                    <Segmented<PromptDeliveryIntent> label="Delivery timing" value={intent} options={INTENT_OPTIONS} onChange={(intent) => send({ type: 'CHANGE', fields: { intent } })} />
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
                {draft.parentId ? (
                  <div {...stylex.props(styles.payloadBlock)}>
                    <span {...stylex.props(styles.payloadFieldLabel)}>Linked Chief of Staff assignment</span>
                    <p {...stylex.props(styles.payloadText)}>{draft.parentId}</p>
                  </div>
                ) : null}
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

import { Banner } from '@astryxdesign/core/Banner'
import * as stylex from '@stylexjs/stylex'
import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, type ReactNode } from 'react'
import { useMachine } from '@xstate/react'
import { attentionKind, handoffHubMachine, type Draft, type Confirmation } from './handoffHubMachine'
import { countActionableHandoffs, followUpDraft, retryFailedDraft } from './handoff-meta'
import { styles as handoffStyles } from './handoffs.stylex'
import type { ToastInput } from '@/hooks/useToast'
import { AnimatePresence } from 'motion/react'
import { Reveal, SurfaceSwap, useInstantMotion } from '../ContentMotion'
import { ApexButton, Modal } from '@/components/ui'
import { errorMessage } from '@/lib/errors'
import type { HandoffApi, HandoffAttentionKind, HandoffEndpoint, HandoffRecord } from '@/types/api'

const Dialog = lazy(() => import('./HandoffDialog').then((module) => ({ default: module.HandoffDialog })))
const List = lazy(() => import('./HandoffList').then((module) => ({ default: module.HandoffList })))
const styles = stylex.create({
  scroll: { minWidth: 0, minHeight: 0, flex: 1, overflowY: 'auto', padding: 16 },
  reply: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '40dvh', overflowY: 'auto', color: 'var(--text)' },
})

interface Hub {
  records: HandoffRecord[]
  failure?: string
  refresh(): void
  compose(draft: Draft): void
  open(endpoint: HandoffEndpoint): void
  confirm(action: Confirmation): void
}
const Context = createContext<Hub | null>(null)
export const useHandoffs = () => useContext(Context)
const AttentionCount = createContext(0)
export const useHandoffAttentionCount = () => useContext(AttentionCount)

function reviewDraft(proposal: HandoffRecord): Draft {
  return { sourceSessionId: proposal.source.sessionId, initialText: proposal.assignment, proposal }
}

interface Props {
  api?: HandoffApi
  grantKey: string
  open(endpoint: HandoffEndpoint): void
  notify(message: ToastInput): void
  children: ReactNode
}

export function HandoffHub({ api, children, open, notify, grantKey }: Props) {
  const [snapshot, send, actor] = useMachine(handoffHubMachine)
  const { records, failure, draft, action, pendingAlert, openAlert } = snapshot.context
  const attentionCount = useMemo(() => countActionableHandoffs(records), [records])
  const loaded = snapshot.matches({ records: 'ready' })
  const pending = snapshot.matches({ modal: 'submitting' })
  const refresh = useCallback(() => send({ type: 'REFRESH' }), [send])
  const compose = useCallback((draft: Draft) => send({ type: 'COMPOSE', draft }), [send])
  const confirm = useCallback((action: Confirmation) => send({ type: 'CONFIRM', action }), [send])
  const dismiss = () => send({ type: 'DISMISS' })
  useEffect(() => api?.onChanged(refresh), [api, refresh])
  useEffect(() => {
    send({ type: 'RESET', api })
  }, [api, grantKey, send])
  useEffect(() => api?.onOpenAlert?.((payload) => send({ type: 'OPEN_ALERT', payload })), [api, send])

  const activate = useCallback(
    (kind: HandoffAttentionKind, record: HandoffRecord) => {
      if (kind === 'needs_user') open(record.target)
      else if (kind === 'proposed' && record.status === 'proposed') compose(reviewDraft(record))
      else if (kind === 'ready' && attentionKind(record) === 'ready') confirm({ type: 'return', record })
    },
    [compose, confirm, open],
  )

  useEffect(() => {
    if (!loaded || !openAlert || actor.getSnapshot().context.openAlert !== openAlert) return
    send({ type: 'ACK_OPEN' })
    const record = records.find((item) => item.id === openAlert.handoffId)
    if (record) activate(openAlert.kind, record)
    else if (openAlert.sessionId) {
      const endpoint = records.flatMap((item) => [item.source, item.target]).find((item) => item.sessionId === openAlert.sessionId)
      if (endpoint) open(endpoint)
    }
  }, [actor, loaded, openAlert, records, send, activate, open])

  useEffect(() => {
    if (!pendingAlert || actor.getSnapshot().context.pendingAlert !== pendingAlert) return
    send({ type: 'ACK_ALERT' })
    const kind = attentionKind(pendingAlert)
    if (!kind) return
    const title = pendingAlert.target.title
    const onAction = () => {
      const current = actor.getSnapshot().context.records.find((item) => item.id === pendingAlert.id)
      if (current && attentionKind(current) === kind) activate(kind, current)
    }
    switch (kind) {
      case 'proposed':
        notify({ message: `Review handoff to ${title}`, action: { label: 'Review & send', onAction } })
        break
      case 'ready':
        notify({ message: `Handoff reply ready from ${title}`, action: { label: 'Return reply', onAction } })
        break
      case 'needs_user':
        notify({ message: `Handoff needs your input: ${title}`, action: { label: 'Open', onAction } })
    }
  }, [actor, activate, notify, pendingAlert, send])
  const context = useMemo(() => (api ? { records, failure, refresh, compose, open, confirm } : null), [api, records, failure, refresh, compose, open, confirm])
  const finish = async () => {
    if (!action || !api || !actor.getSnapshot().matches({ modal: 'confirming' })) return
    send({ type: 'SUBMIT' })
    try {
      const result = action.type === 'return' ? await api.returnReply(action.record.id) : await api.close(action.record.id)
      notify(result.error && result.status === 'failed' ? result.error : action.type === 'return' ? 'Result returned to the source session.' : 'Handoff closed.')
      if (actor.getSnapshot().context.action === action) send({ type: 'FINISHED' })
    } catch (error) {
      notify(errorMessage(error))
      if (actor.getSnapshot().context.action === action) send({ type: 'FAILED' })
    }
  }
  return (
    <Context.Provider value={context}>
      <AttentionCount.Provider value={attentionCount}>{children}</AttentionCount.Provider>
      <AnimatePresence initial={false}>
        {api && draft && (
          <Suspense fallback={null}>
            <Dialog
              api={api}
              {...draft}
              onClose={dismiss}
              onOpenDestination={open}
              onSent={(record) => {
                if (record.status === 'queued' || record.status === 'delivered') draft.onAccepted?.()
                send({ type: 'FINISHED' })
                notify(record.status === 'failed' ? (record.error ?? 'Delivery could not be confirmed.') : `${record.status === 'queued' ? 'Queued for' : 'Sent to'} ${record.target.title}.`)
              }}
            />
          </Suspense>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {api && action && (
          <Modal
            xstyle={handoffStyles.dialogSurface}
            title={action.type === 'return' ? 'Return result to source?' : 'Close handoff?'}
            onClose={dismiss}
            footer={
              <>
                <ApexButton variant="quiet" disabled={pending} onClick={dismiss}>
                  Cancel
                </ApexButton>
                <ApexButton variant="primary" disabled={pending} onClick={() => void finish()}>
                  {action.type === 'return' ? 'Return result' : 'Close handoff'}
                </ApexButton>
              </>
            }
          >
            <strong>{action.record.assignment}</strong>
            {action.type === 'return' ? (
              <>
                <p>
                  Send the following result to {action.record.source.projectName} / {action.record.source.title}. A busy session queues it. An idle session will wake up.
                </p>
                <div {...stylex.props(styles.reply)}>{action.record.reply}</div>
              </>
            ) : (
              <p>This removes it from active handoffs. It won’t interrupt any running session.</p>
            )}
          </Modal>
        )}
      </AnimatePresence>
    </Context.Provider>
  )
}

export function HandoffCards({ sessionId }: { sessionId?: string }) {
  const hub = useHandoffs()
  const instant = useInstantMotion()
  if (!hub) return null
  const parents = new Set(hub.records.filter((r) => r.source.sessionId === sessionId && r.target.kind === 'chief').map((r) => r.id))
  // Proposed briefs are never shown in the destination session before review.
  const rows = !sessionId
    ? hub.records
    : hub.records.filter((r) => r.status !== 'closed' && (r.source.sessionId === sessionId || (r.target.sessionId === sessionId && r.status !== 'proposed') || (r.parentId && parents.has(r.parentId))))
  const list = (
    <Suspense fallback={null}>
      <List
        records={rows}
        compact={Boolean(sessionId)}
        sessionId={sessionId}
        prefiltered
        onReview={(record) => hub.compose(reviewDraft(record))}
        onFollowUp={(record) => hub.compose(followUpDraft(record, hub.records))}
        onRetryFailed={(record) => hub.compose(retryFailedDraft(record))}
        onReturn={(record) => hub.confirm({ type: 'return', record })}
        onClose={(record) => hub.confirm({ type: 'close', record })}
        onOpen={hub.open}
      />
    </Suspense>
  )
  return sessionId ? (
    <Reveal instant={instant}>{rows.length > 0 && list}</Reveal>
  ) : (
    <div {...stylex.props(styles.scroll)}>
      <SurfaceSwap contentKey={hub.failure ? 'error' : rows.length ? 'list' : 'empty'} instant={instant}>
        {hub.failure ? (
          <>
            <Banner status="error" title={hub.failure} />
            <ApexButton compact onClick={hub.refresh}>
              Retry
            </ApexButton>
          </>
        ) : (
          list
        )}
      </SurfaceSwap>
    </div>
  )
}

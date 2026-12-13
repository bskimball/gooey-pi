import { Banner } from '@astryxdesign/core/Banner'
import * as stylex from '@stylexjs/stylex'
import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, type ReactNode } from 'react'
import { useMachine } from '@xstate/react'
import { handoffHubMachine, type Draft, type Confirmation } from './handoffHubMachine'
import { ApexButton, Modal } from '@/components/ui'
import { errorMessage } from '@/lib/errors'
import type { HandoffApi, HandoffEndpoint, HandoffRecord } from '@/types/api'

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

interface Props {
  api?: HandoffApi
  grantKey: string
  open(endpoint: HandoffEndpoint): void
  notify(message: string): void
  children: ReactNode
}

export function HandoffHub({ api, children, open, notify, grantKey }: Props) {
  const [snapshot, send, actor] = useMachine(handoffHubMachine)
  const { records, failure, draft, action } = snapshot.context
  const pending = snapshot.matches({ modal: 'submitting' })
  const refresh = useCallback(() => send({ type: 'REFRESH' }), [send])
  const compose = useCallback((draft: Draft) => send({ type: 'COMPOSE', draft }), [send])
  const confirm = useCallback((action: Confirmation) => send({ type: 'CONFIRM', action }), [send])
  const dismiss = () => send({ type: 'DISMISS' })
  useEffect(() => api?.onChanged(refresh), [api, refresh])
  useEffect(() => {
    send({ type: 'RESET', api })
  }, [api, grantKey, send])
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
      {children}
      {api && draft && (
        <Suspense fallback={null}>
          <Dialog
            api={api}
            {...draft}
            onClose={dismiss}
            onSent={(record) => {
              if (record.status === 'queued' || record.status === 'delivered') draft.onAccepted?.()
              send({ type: 'FINISHED' })
              notify(record.status === 'failed' ? (record.error ?? 'Delivery could not be confirmed.') : `${record.status === 'queued' ? 'Queued for' : 'Sent to'} ${record.target.title}.`)
            }}
          />
        </Suspense>
      )}
      {api && action && (
        <Modal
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
    </Context.Provider>
  )
}

export function HandoffCards({ sessionId }: { sessionId?: string }) {
  const hub = useHandoffs()
  if (!hub) return null
  const parents = new Set(hub.records.filter((r) => r.source.sessionId === sessionId && r.target.kind === 'chief').map((r) => r.id))
  // Proposed briefs are never shown in the destination session before review.
  const rows = !sessionId
    ? hub.records
    : hub.records.filter((r) => r.status !== 'closed' && (r.source.sessionId === sessionId || (r.target.sessionId === sessionId && r.status !== 'proposed') || (r.parentId && parents.has(r.parentId))))
  if (sessionId && !rows.length) return null
  const list = (
    <Suspense fallback={null}>
      <List
        records={rows}
        compact={Boolean(sessionId)}
        sessionId={rows.some((r) => r.parentId && parents.has(r.parentId)) ? undefined : sessionId}
        onReview={(record) => hub.compose({ sourceSessionId: record.source.sessionId, initialText: record.assignment, proposal: record })}
        onReturn={(record) => hub.confirm({ type: 'return', record })}
        onClose={(record) => hub.confirm({ type: 'close', record })}
        onOpen={hub.open}
      />
    </Suspense>
  )
  return sessionId ? (
    list
  ) : (
    <div {...stylex.props(styles.scroll)}>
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
    </div>
  )
}

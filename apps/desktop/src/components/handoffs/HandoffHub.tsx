import { Banner } from '@astryxdesign/core/Banner'
import * as stylex from '@stylexjs/stylex'
import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { ApexButton, Modal } from '@/components/ui'
import { errorMessage } from '@/lib/errors'
import type { HandoffApi, HandoffEndpoint, HandoffRecord } from '@/types/api'

const Dialog = lazy(() => import('./HandoffDialog').then((module) => ({ default: module.HandoffDialog })))
const List = lazy(() => import('./HandoffList').then((module) => ({ default: module.HandoffList })))
const styles = stylex.create({
  scroll: { minWidth: 0, minHeight: 0, flex: 1, overflowY: 'auto', padding: 16 },
  reply: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '40dvh', overflowY: 'auto', color: 'var(--text)' },
})

interface Draft {
  sourceSessionId: string
  initialText: string
  initialTargetSessionId?: string
  initialSearch?: string
  proposal?: HandoffRecord
  onAccepted?(): void
}

interface Hub {
  records: HandoffRecord[]
  failure?: string
  refresh(): void
  compose(draft: Draft): void
  open(endpoint: HandoffEndpoint): void
  confirm(action: { type: 'close' | 'return'; record: HandoffRecord }): void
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
  const [revision, setRevision] = useState(0)
  const [records, setRecords] = useState<HandoffRecord[]>([])
  const [failure, setFailure] = useState<string>()
  const [draft, compose] = useState<Draft>()
  const [action, confirm] = useState<Parameters<Hub['confirm']>[0]>()
  const [pending, setPending] = useState(false)
  const refresh = useCallback(() => setRevision((v) => v + 1), [])
  useEffect(() => api?.onChanged(refresh), [api, refresh])
  useEffect(() => {
    setRecords([])
    compose(undefined)
    confirm(undefined)
  }, [api, grantKey])
  useEffect(() => {
    if (!api) return
    let current = true
    api.list().then(
      (rows) => {
        if (!current) return
        setRecords(rows)
        setFailure(undefined)
      },
      (error) => {
        if (current) {
          setRecords([])
          setFailure(errorMessage(error))
        }
      },
    )
    return () => {
      current = false
    }
  }, [api, grantKey, revision])
  const context = useMemo(() => (api ? { records, failure, refresh, compose, open, confirm } : null), [api, records, failure, refresh, open])
  const finish = async () => {
    if (!action || !api || pending) return
    setPending(true)
    try {
      const result = action.type === 'return' ? await api.returnReply(action.record.id) : await api.close(action.record.id)
      notify(result.error && result.status === 'failed' ? result.error : action.type === 'return' ? 'Result returned to the source session.' : 'Handoff closed.')
      confirm(undefined)
      refresh()
    } catch (error) {
      notify(errorMessage(error))
    } finally {
      setPending(false)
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
            onClose={() => compose(undefined)}
            onSent={(record) => {
              if (record.status === 'queued' || record.status === 'delivered') draft.onAccepted?.()
              compose(undefined)
              refresh()
              notify(record.status === 'failed' ? (record.error ?? 'Delivery could not be confirmed.') : `${record.status === 'queued' ? 'Queued for' : 'Sent to'} ${record.target.title}.`)
            }}
          />
        </Suspense>
      )}
      {api && action && (
        <Modal
          title={action.type === 'return' ? 'Return result to source?' : 'Close handoff?'}
          onClose={() => {
            if (!pending) confirm(undefined)
          }}
          footer={
            <>
              <ApexButton variant="quiet" disabled={pending} onClick={() => confirm(undefined)}>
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

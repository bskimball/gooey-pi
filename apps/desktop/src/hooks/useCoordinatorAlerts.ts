import { useMachine } from '@xstate/react'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { SessionLiveMap } from '@/app/session-live'
import type { ToastInput } from '@/hooks/useToast'
import type { ApexApi, CoordinatorAlertEvent, CoordinatorOpenAlertPayload, SessionRecord, WorkspaceView } from '@/types/api'
import { coordinatorAlertsMachine, type ScopeAlertUnread } from './coordinatorAlertsMachine'

export interface UseCoordinatorAlertsOptions {
  bridge: ApexApi | null | undefined
  view: WorkspaceView
  activeScopeId: string
  activeSessionId?: string
  sessions: readonly SessionRecord[]
  liveBySession?: SessionLiveMap
  onNavigateActivity(scopeId: string): void
  onOpenSession(sessionId: string): void
  setToast(next: ToastInput): void
}

export interface CoordinatorAlertsState {
  unreadByScope: Readonly<Record<string, ScopeAlertUnread>>
  totalUnreadCount: number
  hasUrgentUnread: boolean
  clearScope(scopeId: string): void
}

export function useCoordinatorAlerts({
  bridge,
  view,
  activeScopeId,
  activeSessionId,
  sessions,
  liveBySession,
  onNavigateActivity,
  onOpenSession,
  setToast,
}: UseCoordinatorAlertsOptions): CoordinatorAlertsState {
  const [snapshot, send] = useMachine(coordinatorAlertsMachine)
  const latestRef = useRef({ view, activeScopeId, activeSessionId, sessions, liveBySession, onNavigateActivity, onOpenSession, setToast })
  latestRef.current = { view, activeScopeId, activeSessionId, sessions, liveBySession, onNavigateActivity, onOpenSession, setToast }

  const clearScope = useCallback((scopeId: string) => {
    send({ type: 'CLEAR_SCOPE', scopeId })
  }, [send])

  useEffect(() => {
    if (view === 'activity' && activeScopeId) {
      send({ type: 'CLEAR_SCOPE', scopeId: activeScopeId })
    }
  }, [view, activeScopeId, send])

  useEffect(() => {
    const onAlert = bridge?.coordinator?.onAlert
    if (!onAlert) return
    return onAlert((alert: CoordinatorAlertEvent) => {
      const current = latestRef.current
      const scopeId = alert.scopeId || 'global'
      const urgent = alert.items.some((item) => item.event === 'waiting_for_user' || item.event === 'failed')
      const count = Math.max(1, alert.items.length)

      // (a) Already viewing this exact Chief / Space scope: Chief streams inline and Watch Strip updates.
      if (current.view === 'activity' && current.activeScopeId === scopeId) {
        return
      }

      // (c) Already viewing the exact single session that triggered the alert.
      if (current.view === 'session' && alert.items.length === 1 && alert.items[0].sessionId === current.activeSessionId) {
        return
      }

      send({ type: 'RECORD_UNREAD', scopeId, count, urgent })

      // (b) Viewing Activity on a different scope: offer one-click switch.
      if (current.view === 'activity') {
        current.setToast({
          message: alert.digest,
          action: {
            label: 'Switch space',
            onAction: () => {
              send({ type: 'CLEAR_SCOPE', scopeId })
              current.onNavigateActivity(scopeId)
            },
          },
        })
        return
      }

      // (d) In another view or another session.
      const singleWaiting = alert.items.length === 1 && alert.items[0].event === 'waiting_for_user'
      if (singleWaiting) {
        const targetSessionId = alert.items[0].sessionId
        current.setToast({
          message: alert.digest,
          action: {
            label: 'Open session',
            onAction: () => {
              send({ type: 'CLEAR_SCOPE', scopeId })
              current.onOpenSession(targetSessionId)
            },
          },
        })
        return
      }

      current.setToast({
        message: alert.digest,
        action: {
          label: 'Open Chief',
          onAction: () => {
            send({ type: 'CLEAR_SCOPE', scopeId })
            current.onNavigateActivity(scopeId)
          },
        },
      })
    })
  }, [bridge, send])

  useEffect(() => {
    const onOpenAlert = bridge?.coordinator?.onOpenAlert
    if (!onOpenAlert) return
    return onOpenAlert((payload: CoordinatorOpenAlertPayload) => {
      const current = latestRef.current
      const scopeId = payload.scopeId || 'global'
      send({ type: 'CLEAR_SCOPE', scopeId })
      if (payload.sessionId) {
        const session = current.sessions.find((candidate) => candidate.id === payload.sessionId)
        const isWaiting = Boolean(
          session && (session.status === 'waiting' || current.liveBySession?.[session.filePath]?.pendingQuestion),
        )
        if (isWaiting) {
          current.onOpenSession(payload.sessionId)
          return
        }
      }
      current.onNavigateActivity(scopeId)
    })
  }, [bridge, send])

  const { unreadByScope } = snapshot.context
  const { totalUnreadCount, hasUrgentUnread } = useMemo(() => {
    let total = 0
    let urgent = false
    for (const entry of Object.values(unreadByScope)) {
      if (entry.count > 0) {
        total += entry.count
        if (entry.urgent) urgent = true
      }
    }
    return { totalUnreadCount: total, hasUrgentUnread: urgent }
  }, [unreadByScope])

  return {
    unreadByScope,
    totalUnreadCount,
    hasUrgentUnread,
    clearScope,
  }
}

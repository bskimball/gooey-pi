import { useActorRef, useSelector } from '@xstate/react'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { assign, setup } from 'xstate'
import type {
  LiveHarnessApplyResult,
  LiveHarnessChangeKind,
  LiveHarnessPhase,
  LiveHarnessReloadSkillsResult,
  LiveHarnessRollbackNotice,
  LiveHarnessStatus,
} from 'apex-core/live-harness'

export type {
  LiveHarnessApplyResult,
  LiveHarnessChangeKind,
  LiveHarnessPhase,
  LiveHarnessReloadSkillsResult,
  LiveHarnessRollbackNotice,
  LiveHarnessStatus,
}

export interface LiveHarnessBridge {
  getStatus(): Promise<LiveHarnessStatus>
  checkChanges(): Promise<LiveHarnessStatus>
  applyUi(): Promise<LiveHarnessApplyResult>
  rebuildAndRestart(options?: { resumeSessionId?: string }): Promise<LiveHarnessApplyResult>
  reloadSkills(): Promise<LiveHarnessReloadSkillsResult>
  dismissRollback(): Promise<LiveHarnessStatus>
  onStatusChanged(callback: (status: LiveHarnessStatus) => void): () => void
}

export type LiveHarnessNotificationTone = 'info' | 'success' | 'warning' | 'error'

export interface LiveHarnessNotification {
  tone: LiveHarnessNotificationTone
  title: string
  detail?: string
}

export interface UseLiveHarnessOptions {
  bridge?: LiveHarnessBridge | null
  resumeSessionId?: string
  onSkillsReloaded?: () => void
  onNotify?: (notification: LiveHarnessNotification) => void
}

export interface UseLiveHarnessResult {
  status: LiveHarnessStatus | null
  busy: boolean
  checkChanges(): Promise<LiveHarnessStatus | null>
  applyUi(): Promise<LiveHarnessApplyResult | null>
  rebuildAndRestart(): Promise<LiveHarnessApplyResult | null>
  reloadSkills(): Promise<LiveHarnessReloadSkillsResult | null>
  dismissRollback(): Promise<LiveHarnessStatus | null>
}

export function isLiveHarnessBusyPhase(phase: LiveHarnessPhase | undefined): boolean {
  return (
    phase === 'checking' ||
    phase === 'applyingUi' ||
    phase === 'rebuildingRestart' ||
    phase === 'reloadingSkills'
  )
}

type LiveHarnessActionName =
  | 'checkChanges'
  | 'applyUi'
  | 'rebuildAndRestart'
  | 'reloadSkills'
  | 'dismissRollback'

interface LiveHarnessMachineContext {
  status: LiveHarnessStatus | null
  receivedPush: boolean
  activeAction: LiveHarnessActionName | null
  actionToken: symbol | null
}

type LiveHarnessMachineEvent =
  | { type: 'HYDRATE_STATUS'; status: LiveHarnessStatus }
  | { type: 'PUSH_STATUS'; status: LiveHarnessStatus }
  | { type: 'RESET' }
  | { type: 'BEGIN_ACTION'; action: LiveHarnessActionName; token: symbol }
  | { type: 'END_ACTION'; token: symbol; status?: LiveHarnessStatus }

const liveHarnessMachine = setup({
  types: {
    context: {} as LiveHarnessMachineContext,
    events: {} as LiveHarnessMachineEvent,
  },
  guards: {
    notYetPushed: ({ context }) => !context.receivedPush,
    matchesToken: ({ context, event }) =>
      event.type === 'END_ACTION' && context.actionToken === event.token,
  },
  actions: {
    applyHydratedStatus: assign(({ event }) =>
      event.type === 'HYDRATE_STATUS' ? { status: event.status } : {},
    ),
    applyPushedStatus: assign(({ event }) =>
      event.type === 'PUSH_STATUS' ? { status: event.status, receivedPush: true } : {},
    ),
    resetState: assign({
      status: null,
      receivedPush: false,
      activeAction: null,
      actionToken: null,
    }),
    startAction: assign(({ event }) =>
      event.type === 'BEGIN_ACTION'
        ? { activeAction: event.action, actionToken: event.token }
        : {},
    ),
    finishAction: assign(({ context, event }) => {
      if (event.type !== 'END_ACTION') return {}
      return {
        status: event.status ?? context.status,
        receivedPush: event.status ? true : context.receivedPush,
        activeAction: null,
        actionToken: null,
      }
    }),
  },
}).createMachine({
  id: 'liveHarness',
  initial: 'idle',
  context: {
    status: null,
    receivedPush: false,
    activeAction: null,
    actionToken: null,
  },
  on: {
    HYDRATE_STATUS: {
      guard: 'notYetPushed',
      actions: 'applyHydratedStatus',
    },
    PUSH_STATUS: {
      actions: 'applyPushedStatus',
    },
    RESET: {
      target: '.idle',
      actions: 'resetState',
    },
  },
  states: {
    idle: {
      on: {
        BEGIN_ACTION: {
          target: 'acting',
          actions: 'startAction',
        },
      },
    },
    acting: {
      on: {
        END_ACTION: {
          guard: 'matchesToken',
          target: 'idle',
          actions: 'finishAction',
        },
      },
    },
  },
})

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message
  if (typeof error === 'string' && error.trim()) return error
  return 'Unexpected live harness error.'
}

function toneForApplyResult(result: LiveHarnessApplyResult): LiveHarnessNotificationTone {
  if (!result.ok) return 'error'
  if (result.action === 'restart-required') return 'warning'
  if (result.action === 'none') return 'info'
  return 'success'
}

export function useLiveHarness({
  bridge,
  resumeSessionId,
  onSkillsReloaded,
  onNotify,
}: UseLiveHarnessOptions): UseLiveHarnessResult {
  const actorRef = useActorRef(liveHarnessMachine)
  const status = useSelector(actorRef, (snapshot) => snapshot.context.status)
  const acting = useSelector(actorRef, (snapshot) => snapshot.matches('acting'))

  const resumeSessionIdRef = useRef(resumeSessionId)
  resumeSessionIdRef.current = resumeSessionId
  const onSkillsReloadedRef = useRef(onSkillsReloaded)
  onSkillsReloadedRef.current = onSkillsReloaded
  const onNotifyRef = useRef(onNotify)
  onNotifyRef.current = onNotify
  const seenSkillsReloadedAtRef = useRef<string | undefined>(undefined)

  useEffect(() => {
    const reloadedAt = status?.lastSkillsReloadedAt
    if (!reloadedAt) return
    if (seenSkillsReloadedAtRef.current === reloadedAt) return
    seenSkillsReloadedAtRef.current = reloadedAt
    onSkillsReloadedRef.current?.()
  }, [status?.lastSkillsReloadedAt])

  useEffect(() => {
    if (!bridge) {
      actorRef.send({ type: 'RESET' })
      return
    }
    let active = true
    const unsubscribe = bridge.onStatusChanged((nextStatus) => {
      if (!active) return
      actorRef.send({ type: 'PUSH_STATUS', status: nextStatus })
    })
    void bridge
      .getStatus()
      .then((initialStatus) => {
        if (!active) return
        actorRef.send({ type: 'HYDRATE_STATUS', status: initialStatus })
      })
      .catch(() => undefined)

    return () => {
      active = false
      unsubscribe()
    }
  }, [actorRef, bridge])

  const runGuarded = useCallback(
    async <T,>(
      action: LiveHarnessActionName,
      task: () => Promise<{ value: T; status?: LiveHarnessStatus }>,
      fallbackErrorTitle: string,
    ): Promise<T | null> => {
      if (!bridge) return null
      if (actorRef.getSnapshot().matches('acting')) return null
      const token = Symbol(action)
      actorRef.send({ type: 'BEGIN_ACTION', action, token })
      try {
        const outcome = await task()
        actorRef.send({ type: 'END_ACTION', token, status: outcome.status })
        return outcome.value
      } catch (error) {
        actorRef.send({ type: 'END_ACTION', token })
        onNotifyRef.current?.({
          tone: 'error',
          title: fallbackErrorTitle,
          detail: errorMessage(error),
        })
        return null
      }
    },
    [actorRef, bridge],
  )

  const checkChanges = useCallback(
    () =>
      runGuarded(
        'checkChanges',
        async () => {
          const nextStatus = await bridge!.checkChanges()
          return { value: nextStatus, status: nextStatus }
        },
        'Could not check for changes',
      ),
    [bridge, runGuarded],
  )

  const applyUi = useCallback(
    () =>
      runGuarded(
        'applyUi',
        async () => {
          const result = await bridge!.applyUi()
          onNotifyRef.current?.({
            tone: toneForApplyResult(result),
            title:
              result.message ||
              (result.ok ? 'UI reloaded' : 'Could not reload UI'),
            detail: result.detail,
          })
          return { value: result }
        },
        'Could not reload UI',
      ),
    [bridge, runGuarded],
  )

  const rebuildAndRestart = useCallback(
    () =>
      runGuarded(
        'rebuildAndRestart',
        async () => {
          const sessionId = resumeSessionIdRef.current
          const result = await bridge!.rebuildAndRestart(
            sessionId ? { resumeSessionId: sessionId } : undefined,
          )
          onNotifyRef.current?.({
            tone: toneForApplyResult(result),
            title:
              result.message ||
              (result.ok ? 'Rebuilding and restarting Apex' : 'Rebuild and restart failed'),
            detail: result.detail,
          })
          return { value: result }
        },
        'Rebuild and restart failed',
      ),
    [bridge, runGuarded],
  )

  const reloadSkills = useCallback(
    () =>
      runGuarded(
        'reloadSkills',
        async () => {
          const result = await bridge!.reloadSkills()
          if (result.ok) {
            onSkillsReloadedRef.current?.()
            onNotifyRef.current?.({
              tone: 'success',
              title: result.message || 'Skills & extensions reloaded',
              detail:
                result.skillCount > 0
                  ? `${result.skillCount} ${result.skillCount === 1 ? 'skill' : 'skills'} loaded`
                  : undefined,
            })
          } else {
            onNotifyRef.current?.({
              tone: 'error',
              title: result.message || 'Could not reload skills',
            })
          }
          return { value: result }
        },
        'Could not reload skills',
      ),
    [bridge, runGuarded],
  )

  const dismissRollback = useCallback(
    () =>
      runGuarded(
        'dismissRollback',
        async () => {
          const nextStatus = await bridge!.dismissRollback()
          onNotifyRef.current?.({
            tone: 'info',
            title: 'Rollback notice dismissed',
          })
          return { value: nextStatus, status: nextStatus }
        },
        'Could not dismiss rollback notice',
      ),
    [bridge, runGuarded],
  )

  const busy = acting || isLiveHarnessBusyPhase(status?.phase)

  return useMemo<UseLiveHarnessResult>(
    () => ({
      status,
      busy,
      checkChanges,
      applyUi,
      rebuildAndRestart,
      reloadSkills,
      dismissRollback,
    }),
    [status, busy, checkChanges, applyUi, rebuildAndRestart, reloadSkills, dismissRollback],
  )
}

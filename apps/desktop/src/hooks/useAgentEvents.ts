import { useCallback, useEffect, useState } from 'react'
import * as S from 'effect/Schema'
import { contextUsageFromEvent, sessionUsageFromEvent } from '@/app/agent-events'
import { applySessionLifecycleEvent, sessionLifecycleChange } from '@/app/session-attention'
import { fallbackModelFromRecord } from '@/lib/events/model-fallback'
import { parseSessionActionSnapshot } from '@/lib/session-actions'
import { indexStartedSession } from './started-session-index'
import type { WorkspaceSnapshot } from '@/app/workspace'
import type { ApexApi, RuntimeInfo, SessionActionSnapshot, SessionRecord } from '@/types/api'

const isPrediction = S.is(S.Struct({ text: S.NonEmptyString }))

interface UseAgentEventsOptions {
  onTurnFailure?(message: string): void
  onTurnStarted?(): void
  bridge: ApexApi | null
  runtimeIdRef: React.RefObject<string | null>
  runtimeSessionsRef: React.RefObject<Map<string, string>>
  runtimeOwnerRef: React.RefObject<{ runtimeId: string; generation: number } | null>
  workspaceRef: React.RefObject<WorkspaceSnapshot>
  setSessions: React.Dispatch<React.SetStateAction<SessionRecord[]>>
  setRuntime: React.Dispatch<React.SetStateAction<RuntimeInfo | null>>
  promoteStartedSession?(session: SessionRecord, runtimeId: string): void
  reconcileQueuedPrompts?(snapshot: SessionActionSnapshot): void
  clearQueuedPromptFlushFailures?(): void
  clearQueuedPrompts?(): void
  queueAgentEvent(event: Record<string, unknown>): void
  queueBackgroundEvent?(runtimeId: string, event: Record<string, unknown>): void
  reconcileTranscriptForEvent(runtimeId: string, event: Record<string, unknown>): void
  showExtensionUi(runtimeId: string, event: Record<string, unknown>): void
  clearExtensionUi(runtimeId?: string): void
  refreshGit(): Promise<void>
  refreshGitOnTerminalEvent: boolean
  activeSessionVisible: boolean
}

export function useAgentEvents({
  onTurnFailure, onTurnStarted,
  bridge,
  runtimeIdRef,
  runtimeSessionsRef,
  runtimeOwnerRef,
  workspaceRef,
  setSessions,
  setRuntime,
  promoteStartedSession,
  reconcileQueuedPrompts = () => undefined,
  clearQueuedPromptFlushFailures = () => undefined,
  clearQueuedPrompts = () => undefined,
  queueAgentEvent,
  queueBackgroundEvent,
  reconcileTranscriptForEvent,
  showExtensionUi,
  clearExtensionUi,
  refreshGit,
  refreshGitOnTerminalEvent,
  activeSessionVisible,
}: UseAgentEventsOptions) {
  const [prediction, setPrediction] = useState<{ runtimeId: string; text: string }>()
  const dismissPrediction = useCallback(() => setPrediction(undefined), [])
  useEffect(() => {
    if (!bridge) return
    let gitRefreshTimer: number | null = null
    const scheduleGitRefresh = () => {
      if (gitRefreshTimer !== null) return
      gitRefreshTimer = window.setTimeout(() => {
        gitRefreshTimer = null
        void refreshGit()
      }, 160)
    }
    const unsubscribe = bridge.agent.onEvent(({ runtimeId, event }) => {
      const type = typeof event.type === 'string' ? event.type : ''
      if (type === 'prompt_prediction') {
        if (activeSessionVisible && runtimeIdRef.current === runtimeId && isPrediction(event)) {
          setPrediction({ runtimeId, text: event.text })
        }
        return
      }
      if (type === 'agent_start' || type === 'agent_end' || type === 'runtime_exit' || type === 'compaction_start') {
        setPrediction(current => current?.runtimeId === runtimeId ? undefined : current)
      }
      if (type === 'session_persisted' && typeof event.sessionFile === 'string'
        && (event.harness === 'pi' || event.harness === 'native')) {
        const harness = event.harness
        const persistedFile = event.sessionFile
        runtimeSessionsRef.current.set(runtimeId, persistedFile)
        const isCurrentHarness = () => workspaceRef.current.project?.harness === harness
        const activeFile = () => activeSessionVisible
          ? workspaceRef.current.sessionFile ?? (runtimeIdRef.current === runtimeId ? persistedFile : undefined)
          : undefined
        void indexStartedSession({ bridge, harness, sessionFile: persistedFile, setSessions, isCurrent: isCurrentHarness, activeFile })
          .then((session) => { if (session && isCurrentHarness()) promoteStartedSession?.(session, runtimeId) })
          .catch(() => undefined)
        return
      }
      const sessionFile = runtimeSessionsRef.current.get(runtimeId)
        ?? (runtimeIdRef.current === runtimeId ? workspaceRef.current.sessionFile : undefined)
      if (sessionFile) {
        runtimeSessionsRef.current.set(runtimeId, sessionFile)
        if (sessionLifecycleChange(event)) {
          const visible = activeSessionVisible
            && (workspaceRef.current.sessionFile === sessionFile || (!workspaceRef.current.sessionFile && runtimeIdRef.current === runtimeId))
          setSessions((items) => items.map((session) => session.filePath === sessionFile
            ? applySessionLifecycleEvent(session, event, visible)
            : session))
        }
      }
      showExtensionUi(runtimeId, event)
      if (type === 'runtime_exit') clearExtensionUi(runtimeId)
      if (runtimeIdRef.current !== runtimeId) {
        queueBackgroundEvent?.(runtimeId, event)
        if (type === 'runtime_exit') runtimeSessionsRef.current.delete(runtimeId)
        return
      }
      if (type === 'context_usage') {
        const contextUsage = contextUsageFromEvent(event)
        if (contextUsage) setRuntime((current) => current?.runtimeId === runtimeId ? { ...current, contextUsage } : current)
        return
      }
      if (type === 'session_usage') {
        const sessionUsage = sessionUsageFromEvent(event)
        if (sessionUsage) setRuntime((current) => current?.runtimeId === runtimeId ? { ...current, sessionUsage } : current)
        return
      }
      if (type === 'session_action_update') {
        const sessionActions = parseSessionActionSnapshot(event.actions)
        if (sessionActions) {
          setRuntime((current) => current?.runtimeId === runtimeId ? { ...current, sessionActions } : current)
          reconcileQueuedPrompts(sessionActions)
        }
      }

      if (activeSessionVisible) {
        if (type === 'error' || type === 'transport_error' || (type === 'auto_retry_end' && event.success !== true)
          || (type === 'runtime_exit' && event.expected !== true) || (type === 'agent_end' && event.errorMessage)) {
          const detail = [event.finalError, event.errorMessage, event.error, event.message].find((value): value is string => typeof value === 'string' && Boolean(value.trim()))
          onTurnFailure?.(detail ?? (type === 'runtime_exit' ? 'The agent runtime exited unexpectedly.' : 'The agent encountered an error.'))
        } else if (type === 'agent_start' || (type === 'agent_end' && event.stopReason !== 'error' && event.stopReason !== 'aborted' && event.success !== false)) {
          onTurnStarted?.()
        }
      }
      queueAgentEvent(event)
      reconcileTranscriptForEvent(runtimeId, event)
      if (type === 'agent_start') {
        setRuntime((current) => current?.runtimeId === runtimeId
          ? { ...current, isStreaming: true, isCompacting: false, executingModel: null }
          : current)
      }
      if (type === 'retry_fallback_applied' || type === 'retry_fallback_succeeded') {
        const fallback = fallbackModelFromRecord(event)
        if (fallback) {
          setRuntime((current) => current?.runtimeId === runtimeId
            ? { ...current, executingModel: { provider: fallback.provider, id: fallback.id, label: fallback.label, isFallback: true } }
            : current)
        }
      }
      if (type === 'compaction_start') {
        setRuntime((current) => current?.runtimeId === runtimeId ? { ...current, isCompacting: true } : current)
      }
      if (type === 'compaction_end') {
        setRuntime((current) => current?.runtimeId === runtimeId
          ? { ...current, isCompacting: false, isStreaming: event.willRetry === true || current.isStreaming }
          : current)
      }
      // A provider auto-retry continues the same turn after a backoff delay:
      // the agent_end that preceded auto_retry_start was not the end of the
      // turn, so the runtime stays busy until the retry resolves.
      if (type === 'auto_retry_start') {
        setRuntime((current) => current?.runtimeId === runtimeId ? { ...current, isStreaming: true } : current)
      }
      if (type === 'auto_retry_end' && event.success !== true) {
        setRuntime((current) => current?.runtimeId === runtimeId ? { ...current, isStreaming: false } : current)
      }
      if (type === 'runtime_exit') {
        clearExtensionUi(runtimeId)
        runtimeSessionsRef.current.delete(runtimeId)
        runtimeIdRef.current = null
        runtimeOwnerRef.current = null
        setRuntime((current) => current?.runtimeId === runtimeId ? null : current)
      } else if (type === 'agent_end' || type === 'extension_error' || type === 'error' || type === 'transport_error') {
        clearQueuedPromptFlushFailures()
        setRuntime((current) => current?.runtimeId === runtimeId ? { ...current, isStreaming: false, isCompacting: false } : current)
        if (refreshGitOnTerminalEvent) scheduleGitRefresh()
      }
    })
    return () => {
      unsubscribe()
      if (gitRefreshTimer !== null) window.clearTimeout(gitRefreshTimer)
    }
  }, [
    onTurnFailure, onTurnStarted,
    activeSessionVisible,
    bridge,
    clearExtensionUi,
    clearQueuedPromptFlushFailures,
    clearQueuedPrompts,
    reconcileQueuedPrompts,
    workspaceRef,
    queueBackgroundEvent,
    queueAgentEvent,
    reconcileTranscriptForEvent,
    refreshGit,
    refreshGitOnTerminalEvent,
    runtimeIdRef,
    runtimeOwnerRef,
    runtimeSessionsRef,
    setRuntime,
    promoteStartedSession,
    setSessions,
    showExtensionUi,
  ])
  return { prediction, dismissPrediction }
}

import { useMachine } from '@xstate/react'
import { taskWorkflowsMachine } from './taskWorkflowsMachine'
import { useStableCallback } from './useStableCallback'
import { useCallback, useEffect, useMemo, useRef, type Dispatch, type SetStateAction } from 'react'
import type { ApexApi, RuntimeInfo, SessionRecord } from '@/types/api'
import { errorMessage } from '@/lib/errors'
import { startWorkspaceRuntime } from '@/lib/runtime-start'
import { EXCERPT_LIMIT, type TaskExcerpt, type TaskWorkflowContextValue } from '@/lib/task-context'

const EMPTY_EXCERPTS: TaskExcerpt[] = []

export type { TaskDialog } from './taskWorkflowsMachine'

export function useTaskWorkflows({ bridge, session, runtime, busy, loading = false, setSessions, selectSession, onStartSessionFromExcerpt, reportError }: {
  bridge: ApexApi | null; session?: SessionRecord; runtime: RuntimeInfo | null; busy: boolean; loading?: boolean
  setSessions: Dispatch<SetStateAction<SessionRecord[]>>
  selectSession(session: SessionRecord): Promise<void>
  onStartSessionFromExcerpt?(excerpt: Omit<TaskExcerpt, 'id'>): void
  reportError(error: unknown): void
}) {
  const sessionFile = session?.filePath
  const [state, send, actor] = useMachine(taskWorkflowsMachine)
  const { receipts, persistedUserIds, finishedTasks, side, children, contexts, draft, dialog, failure } = state.context
  const pending = state.matches({ operation: 'confirming' })
  const error = failure?.sessionFile === sessionFile ? failure?.message ?? '' : ''
  const setError = useCallback((message: string) => send({ type: 'FAILURE', failure: { sessionFile, message } }), [sessionFile, send])
  // Saved sessions can be resumed for review without admitting a prompt.
  const idle = Boolean(bridge && sessionFile && session?.harness === 'pi' && !busy && !loading
    && !(runtime?.sessionFile === sessionFile && (runtime?.isStreaming || runtime?.isCompacting)))
  const selection = useRef({ file: sessionFile, revision: 0, idle })
  if (selection.current.file !== sessionFile) selection.current.revision += 1
  selection.current.file = sessionFile
  selection.current.idle = idle
  const refresh = useCallback(async () => {
    if (!bridge) return
    send({ type: 'REFRESH' })
    const sequence = actor.getSnapshot().context.refreshSequence
    try {
      const markers = await bridge.sessions.listFinishedTasks()
      if (sequence !== actor.getSnapshot().context.refreshSequence) return
      send({ type: 'MARKERS', sequence, markers, hasSession: Boolean(sessionFile) })
      if (!sessionFile) return
      const [runs, saved, relation, descendants] = await Promise.all([
        bridge.sessions.listRunReceipts(sessionFile), bridge.sessions.read(sessionFile),
        bridge.sessions.getSideConversation(sessionFile), bridge.sessions.listSideConversations(sessionFile),
      ])
      if (sequence !== actor.getSnapshot().context.refreshSequence || selection.current.file !== sessionFile) return
      const userIds = new Set(saved.filter((message) => message.role === 'user' && !message.id.startsWith('desktop-user-')).map((message) => message.id))
      send({ type: 'REFRESHED', sequence, data: { receipts: runs, persistedUserIds: userIds, side: relation, children: descendants } })
    } catch (reason) {
      send({ type: 'REFRESH_FAILED', sequence, failure: { sessionFile, message: errorMessage(reason) } })
    }
  }, [bridge, sessionFile, send, actor])
  useEffect(() => {
    send({ type: 'SESSION', sessionFile })
    return () => send({ type: 'INVALIDATE' })
  }, [refresh, sessionFile, send])
  useEffect(() => { void refresh() }, [busy, runtime?.runtimeId, refresh])
  useEffect(() => {
    if (!bridge) return
    const offSession = bridge.sessions.onChanged(() => { void refresh() })
    const offAgent = bridge.agent.onEvent(({ event }) => {
      if (event.type === 'agent_end' || event.type === 'agent_start' || event.type === 'message_end' || event.type === 'session_action_update' || event.type === 'runtime_exit') void refresh()
    })
    return () => { offSession(); offAgent() }
  }, [bridge, refresh])
  const run = async (action: () => Promise<void>) => {
    if (!actor.getSnapshot().can({ type: 'RUN', sessionFile })) return
    const revision = selection.current.revision
    send({ type: 'RUN', sessionFile })
    try { await action() } catch (reason) {
      if (selection.current.revision === revision) { setError(errorMessage(reason)); reportError(reason) }
    }
    finally { send({ type: 'END' }) }
  }
  const guardSelection = (requireIdle: boolean) => {
    const revision = selection.current.revision
    return () => {
      if (selection.current.revision !== revision) throw new Error('The selected conversation changed. Retry from the intended conversation.')
      if (requireIdle && !selection.current.idle) throw new Error('This session is busy. Retry when it is idle.')
    }
  }
  const ensureRuntime = async (filePath: string, guard: () => void, parent = false): Promise<RuntimeInfo> => {
    if (!bridge) throw new Error('Task review is available in the desktop app.')
    guard()
    let resumed = (await bridge.agent.list()).find((item) => item.harness === 'pi' && item.sessionFile === filePath)
    guard()
    if (!resumed) {
      const catalog = await bridge.sessions.list(undefined, true, 'pi', true)
      guard()
      const saved = catalog.find((item) => item.harness === 'pi' && item.filePath === filePath)
      if (!saved) throw new Error('The saved Pi session is no longer in the catalog.')
      // The shared helper joins a concurrent prewarm. Saved-session model and
      // policy are loaded by agent.start; no prompt or new session is created.
      const started = await startWorkspaceRuntime(bridge, { cwd: saved.projectPath, sessionPath: saved.filePath, harness: 'pi' }, selection.current.revision)
      guard()
      resumed = (await bridge.agent.list()).find((item) => item.runtimeId === started.runtimeId && item.harness === 'pi' && item.sessionFile === filePath)
      guard()
      if (!resumed) throw new Error('The resumed session is no longer available. Retry the action.')
    }
    if (resumed.isStreaming || resumed.isCompacting) throw new Error(parent
      ? 'Parent is busy. Bring back is unavailable until it is idle. Retry when the parent finishes.'
      : 'This session is busy. Retry when it is idle.')
    return resumed
  }
  const navigate = async (filePath: string, guard?: () => void) => {
    if (!bridge) return
    const catalog = await bridge.sessions.list(undefined, true, 'pi', true)
    guard?.()
    const target = catalog.find((item) => item.filePath === filePath)
    if (!target) throw new Error(`The saved session is not in the catalog yet: ${filePath}. Refresh and open it from the session list.`)
    setSessions(catalog)
    // Existing navigation only detaches the view. It never stops the parent runtime.
    await selectSession(target)
  }
  const attachTo = useCallback((target: string, excerpt: Omit<TaskExcerpt, 'id'>) => {
    if (!excerpt.text.trim()) return
    if (excerpt.text.length > EXCERPT_LIMIT) throw new Error('Select at most 32,768 characters.')
    send({ type: 'ATTACH', target, excerpt: { ...excerpt, id: crypto.randomUUID() } })
  }, [send])
  const createSide = useStableCallback((excerpt?: string) => {
    void run(async () => {
      if (!bridge || !sessionFile) return
      const created = await bridge.sessions.createSideConversation(sessionFile, { excerpt, harness: 'pi' })
      if (created.initialContext) attachTo(created.sessionFile, { source: 'Parent conversation', sessionFile, text: created.initialContext })
      await navigate(created.sessionFile)
    })
  })
  const bringBack = useStableCallback((text: string) => {
    void run(async () => {
      if (!bridge || !side) return
      const guard = guardSelection(false)
      const parent = await ensureRuntime(side.parentSession, guard, true)
      guard()
      const result = await bridge.sessions.prepareSideReturn(parent.runtimeId, side.sessionFile, text)
      guard()
      attachTo(side.parentSession, { source: 'Side conversation reply', sessionFile: result.sourceSession, text: result.text })
      await navigate(side.parentSession, guard)
    })
  })
  const edit = useStableCallback((userEntryId: string) => {
    void run(async () => {
      if (!idle || !bridge || !sessionFile || !persistedUserIds.has(userEntryId)) return
      const guard = guardSelection(true)
      const owner = await ensureRuntime(sessionFile, guard)
      guard()
      const preview = await bridge.sessions.previewRewind(owner.runtimeId, sessionFile, userEntryId)
      guard()
      send({ type: 'DIALOG', dialog: { kind: 'rewind', preview, runtimeId: owner.runtimeId, sessionFile } })
    })
  })
  const excerpts = (sessionFile && contexts[sessionFile]) || EMPTY_EXCERPTS
  const finished = useMemo(() => new Set(finishedTasks.map((task) => task.sessionFile)), [finishedTasks])
  const startNewSession = useStableCallback((excerpt: Omit<TaskExcerpt, 'id'>) => {
    if (!excerpt.text.trim()) return
    onStartSessionFromExcerpt?.(excerpt)
  })
  const context = useMemo<TaskWorkflowContextValue>(() => ({
    sessionFile, excerpts, receipts, persistedUserIds, idle, pending, finished, createSide, startNewSession: onStartSessionFromExcerpt ? startNewSession : undefined, bringBack, edit, isSide: Boolean(side),
    attach: (excerpt) => { if (sessionFile) { try { attachTo(sessionFile, excerpt) } catch (reason) { setError(errorMessage(reason)) } } },
    remove: (ids) => { if (sessionFile) send({ type: 'REMOVE', target: sessionFile, ids }) },
    review: (receipt) => { if (sessionFile) send({ type: 'DIALOG', dialog: { kind: 'history', receipt, sessionFile } }) },
  }), [sessionFile, excerpts, receipts, persistedUserIds, idle, pending, finished, createSide, onStartSessionFromExcerpt, startNewSession, bringBack, edit, side, attachTo, setError, send])
  const reviewFinish = () => { void run(async () => {
    if (!idle || !bridge || !sessionFile) return
    const guard = guardSelection(true)
    const owner = await ensureRuntime(sessionFile, guard)
    guard()
    const review = await bridge.sessions.reviewFinish(owner.runtimeId, sessionFile)
    guard()
    send({ type: 'DIALOG', dialog: { kind: 'finish', review, runtimeId: owner.runtimeId, sessionFile } })
  }) }
  const confirm = (restoreFiles: boolean, cleanup?: { deleteBranch: boolean }) => { void run(async () => {
    if (!bridge || !dialog || dialog.kind === 'history' || !idle || dialog.sessionFile !== sessionFile) return
    const guard = guardSelection(true)
    const owner = (await bridge.agent.list()).find((item) => item.runtimeId === dialog.runtimeId && item.harness === 'pi' && item.sessionFile === dialog.sessionFile)
    guard()
    if (!owner) throw new Error('The session runtime changed. Close this dialog and review again.')
    if (owner.isStreaming || owner.isCompacting) throw new Error('This session is busy. Retry when it is idle.')
    if (dialog.kind === 'finish') {
      if (cleanup && dialog.review.cleanup.eligible) {
        await bridge.taskWorkflow.cleanupWorktree(dialog.runtimeId, dialog.sessionFile, dialog.review.token, 'remove-worktree', cleanup)
        guard()
        send({ type: 'DIALOG', dialog: null })
        return
      }
      const finished = await bridge.sessions.finishTask(dialog.runtimeId, dialog.sessionFile, dialog.review.token, 'finish')
      guard()
      send({ type: 'FINISHED', task: finished })
      return
    }
    const { preview } = dialog
    if (restoreFiles && (!preview.restore.available || !preview.restore.fingerprint)) throw new Error('File restore is unavailable. Preview again.')
    const result = await bridge.sessions.rewind(dialog.runtimeId, dialog.sessionFile, preview.token, restoreFiles && preview.restore.fingerprint
      ? { restoreFiles: true, confirmation: 'restore', fingerprint: preview.restore.fingerprint } : { restoreFiles: false })
    guard()
    if (result.kind === 'cancelled') { send({ type: 'DIALOG', dialog: null }); return }
    send({ type: 'DRAFT', draft: { sessionFile: result.sessionFile, id: Date.now(), text: result.prompt } })
    await navigate(result.sessionFile, guard)
    if (result.kind === 'restore-failed') {
      const message = `Conversation forked, but file restore failed: ${result.error}. ${result.filesMayBePartial ? 'Files may be partially restored. Inspect the checkout before continuing.' : 'Files were not restored.'} The recovered prompt has not been sent.`
      send({ type: 'FAILURE', failure: { sessionFile: result.sessionFile, message } }); reportError(message)
    }
  }) }
  const openConversation = useStableCallback((file: string) => { void run(() => navigate(file)) })
  return { context, side, children, dialog, pending, error, idle, createSide, reviewFinish, confirm,
    navigate: openConversation,
    close: () => { if (!pending) send({ type: 'DIALOG', dialog: null }) },
    insertDraft: draft?.sessionFile === sessionFile ? draft : undefined,
    draftInserted: (id: number) => send({ type: 'INSERTED', id }),
  }
}

import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { TranscriptMessage } from '@/types/api'
import { useStableCallback } from './useStableCallback'
import { appendTaskContext } from '@/lib/task-context'
import { useTaskWorkflows } from './useTaskWorkflows'

type Location = { generation: number; sessionFile?: string }
type SideQuestion = { text: string; source: Location }
type SideSubmission = { text: string; target: Location }
type RecoveredDraft = { sessionFile: string; id: number; text: string }
type Options = Parameters<typeof useTaskWorkflows>[0] & {
  workspaceRef: RefObject<Location>
  takeSelectionRead?(filePath: string): Promise<TranscriptMessage[]> | undefined
  onSend(prompt: string): Promise<void>
}

/** Composer commands compose the existing task actions; they never start or select runtimes themselves. */
export function useTaskWorkflowCommands({ workspaceRef, onSend, takeSelectionRead, ...options }: Options) {
  const question = useRef<SideQuestion | undefined>(undefined)
  const [submission, setSubmission] = useState<SideSubmission>()
  const submitted = useRef<SideSubmission | undefined>(undefined)
  const [recovered, setRecovered] = useState<RecoveredDraft>()
  const recover = (sessionFile: string | undefined, text: string) => {
    if (sessionFile) setRecovered({ sessionFile, id: -Date.now(), text })
  }
  const { bridge, session } = options
  const sessionFile = session?.filePath
  const taskBridge = useMemo(() => {
    if (!bridge || !sessionFile || !takeSelectionRead) return bridge
    // Task refresh reads markers first. Claim the selection snapshot at that
    // point so a newer refresh (e.g. sessions:changed) always reads fresh data.
    let saved: Promise<TranscriptMessage[]> | undefined
    return { ...bridge, sessions: {
      ...bridge.sessions,
      listFinishedTasks() {
        saved = takeSelectionRead(sessionFile)
        return bridge.sessions.listFinishedTasks()
      },
      read(filePath: string) {
        const snapshot = saved
        saved = undefined
        return filePath === sessionFile && snapshot ? snapshot : bridge.sessions.read(filePath)
      },
    } }
  }, [bridge, sessionFile, takeSelectionRead])
  const workflow = useTaskWorkflows({
    ...options,
    bridge: taskBridge,
    selectSession: async (session) => {
      // Only navigation completed by createSide can consume this question, not a sidebar click.
      const pending = question.current
      question.current = undefined
      const source = workspaceRef.current
      const stillAtSource = pending && source.generation === pending.source.generation && source.sessionFile === pending.source.sessionFile
      try {
        const navigation = options.selectSession(session)
        const target = { ...workspaceRef.current }
        await navigation
        if (!pending) return
        if (!stillAtSource || target.sessionFile !== session.filePath
          || workspaceRef.current.generation !== target.generation || workspaceRef.current.sessionFile !== target.sessionFile) {
          recover(pending.source.sessionFile, `/btw ${pending.text}`)
          return
        }
        setSubmission({ text: pending.text, target })
      } catch (error) {
        if (pending) recover(pending.source.sessionFile, `/btw ${pending.text}`)
        throw error
      }
    },
  })
  useEffect(() => {
    // A failed creation never reaches selectSession. Preserve the user's command for retry.
    if (!workflow.pending && question.current) {
      const pending = question.current
      question.current = undefined
      recover(pending.source.sessionFile, `/btw ${pending.text}`)
    }
    if (!submission || submitted.current === submission) return
    const current = workspaceRef.current
    if (current.generation !== submission.target.generation || current.sessionFile !== submission.target.sessionFile) {
      setSubmission(undefined)
      recover(submission.target.sessionFile, submission.text)
      return
    }
    if (workflow.pending || options.busy || options.loading || workflow.context.sessionFile !== submission.target.sessionFile) return
    submitted.current = submission
    setSubmission(undefined)
    const excerpts = workflow.context.excerpts
    void onSend(appendTaskContext(submission.text, excerpts)).then(
      () => workflow.context.remove(excerpts.map((excerpt) => excerpt.id)),
      (error: unknown) => { recover(submission.target.sessionFile, submission.text); options.reportError(error) },
    )
  })
  const createSideWithQuestion = useStableCallback((text?: string) => {
    if (!workflow.context.sessionFile || options.session?.harness !== 'pi' || workflow.pending || question.current) return
    if (text?.trim()) question.current = { text: text.trim(), source: { ...workspaceRef.current } }
    workflow.createSide()
  })
  const reviewFinish = useStableCallback(workflow.reviewFinish)
  const confirm = useStableCallback(workflow.confirm)
  const close = useStableCallback(workflow.close)
  const draftInserted = useStableCallback((id: number) => {
    if (recovered?.id === id) setRecovered(undefined)
    else workflow.draftInserted(id)
  })
  const { context, side, children, dialog, pending, error, idle, createSide, navigate } = workflow
  const insertDraft = recovered?.sessionFile === options.session?.filePath ? recovered : workflow.insertDraft
  return useMemo(() => ({
    context, side, children, dialog, pending, error, idle, createSide, navigate,
    createSideWithQuestion, reviewFinish, confirm, close, insertDraft, draftInserted,
  }), [
    context, side, children, dialog, pending, error, idle, createSide, navigate,
    createSideWithQuestion, reviewFinish, confirm, close, insertDraft, draftInserted,
  ])
}

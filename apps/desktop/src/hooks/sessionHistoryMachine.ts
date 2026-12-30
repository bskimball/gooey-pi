import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react'
import { assign, initialTransition, setup, transition } from 'xstate'
import { isOverlayOpen } from '@/lib/app-shortcuts'
import type { SessionRecord } from '@/types/api'

export const MAX_SESSION_HISTORY = 50

export interface SessionHistoryContext {
  entries: string[]
  index: number
}

export type SessionHistoryEvent =
  | { type: 'VISIT'; sessionId: string }
  | { type: 'GO_BACK' }
  | { type: 'GO_FORWARD' }
  | { type: 'JUMP'; targetIndex: number }
  | { type: 'PRUNE'; validIds: ReadonlySet<string> }

export const sessionHistoryMachine = setup({
  types: {
    context: {} as SessionHistoryContext,
    events: {} as SessionHistoryEvent,
  },
}).createMachine({
  id: 'sessionHistory',
  initial: 'ready',
  context: {
    entries: [],
    index: -1,
  },
  states: {
    ready: {
      on: {
        VISIT: {
          actions: assign(({ context, event }) => {
            const id = event.sessionId.trim()
            if (!id) return context
            if (context.index >= 0 && context.entries[context.index] === id) return context
            const prefix = context.index >= 0 ? context.entries.slice(0, context.index + 1) : []
            const next = [...prefix, id]
            if (next.length > MAX_SESSION_HISTORY) {
              next.splice(0, next.length - MAX_SESSION_HISTORY)
            }
            return { entries: next, index: next.length - 1 }
          }),
        },
        GO_BACK: {
          actions: assign(({ context }) => {
            if (context.index <= 0) return context
            return { ...context, index: context.index - 1 }
          }),
        },
        GO_FORWARD: {
          actions: assign(({ context }) => {
            if (context.index < 0 || context.index >= context.entries.length - 1) return context
            return { ...context, index: context.index + 1 }
          }),
        },
        JUMP: {
          actions: assign(({ context, event }) => {
            if (event.targetIndex < 0 || event.targetIndex >= context.entries.length) return context
            return { ...context, index: event.targetIndex }
          }),
        },
        PRUNE: {
          actions: assign(({ context, event }) => {
            if (context.entries.length === 0) return context
            const next: string[] = []
            let nextIndex = -1
            for (let i = 0; i < context.entries.length; i += 1) {
              const id = context.entries[i]!
              if (!event.validIds.has(id)) continue
              // Avoid adjacent duplicates created when an intermediate session is archived/deleted.
              if (next.length > 0 && next[next.length - 1] === id) {
                if (i <= context.index) nextIndex = next.length - 1
                continue
              }
              next.push(id)
              if (i <= context.index) nextIndex = next.length - 1
            }
            if (next.length > 0 && nextIndex < 0) nextIndex = 0
            if (
              next.length === context.entries.length &&
              nextIndex === context.index &&
              next.every((id, i) => id === context.entries[i])
            ) {
              return context
            }
            return { entries: next, index: nextIndex }
          }),
        },
      },
    },
  },
})

export const [initialSessionHistory] = initialTransition(sessionHistoryMachine)

export function reduceSessionHistory(
  state: typeof initialSessionHistory,
  event: SessionHistoryEvent,
): typeof initialSessionHistory {
  const [next] = transition(sessionHistoryMachine, state, event)
  return next
}

export function canSessionHistoryGoBack(context: SessionHistoryContext): boolean {
  return context.index > 0
}

export function canSessionHistoryGoForward(context: SessionHistoryContext): boolean {
  return context.index >= 0 && context.index < context.entries.length - 1
}

export interface SessionHistoryEntry {
  readonly index: number
  readonly session: SessionRecord
}

export interface SessionHistoryControls {
  readonly canGoBack: boolean
  readonly canGoForward: boolean
  readonly backEntries: readonly SessionHistoryEntry[]
  readonly forwardEntries: readonly SessionHistoryEntry[]
  onGoBack(): void
  onGoForward(): void
  onJump(targetIndex: number): void
}

export interface UseSessionHistoryOptions {
  activeSessionId: string | undefined
  sessions: readonly SessionRecord[]
  onSelectSession(session: SessionRecord): void
  onMissing?(direction: 'back' | 'forward'): void
}

/**
 * Tracks session navigation history with Back / Forward stacks (including
 * mouse side buttons 3/4) while preserving forward history during traversal.
 */
export function useSessionHistory({
  activeSessionId,
  sessions,
  onSelectSession,
  onMissing,
}: UseSessionHistoryOptions): SessionHistoryControls {
  const [state, dispatch] = useReducer(reduceSessionHistory, initialSessionHistory)
  const pendingTraversalIdRef = useRef<string | null>(null)
  const sessionsRef = useRef(sessions)
  sessionsRef.current = sessions
  const onSelectRef = useRef(onSelectSession)
  onSelectRef.current = onSelectSession
  const onMissingRef = useRef(onMissing)
  onMissingRef.current = onMissing
  const stateRef = useRef(state)
  stateRef.current = state

  const sessionsById = useMemo(() => {
    const map = new Map<string, SessionRecord>()
    for (const session of sessions) {
      if (!session.archived && session.depth === 0) map.set(session.id, session)
    }
    return map
  }, [sessions])

  // Prune archived/deleted sessions from history once the catalog is populated.
  useEffect(() => {
    if (sessions.length === 0) return
    dispatch({ type: 'PRUNE', validIds: new Set(sessionsById.keys()) })
  }, [sessions.length, sessionsById])

  // Record visits when activeSessionId changes (ignoring our own Back/Forward jumps).
  useEffect(() => {
    if (!activeSessionId) return
    if (pendingTraversalIdRef.current === activeSessionId) {
      pendingTraversalIdRef.current = null
      return
    }
    pendingTraversalIdRef.current = null
    dispatch({ type: 'VISIT', sessionId: activeSessionId })
  }, [activeSessionId])

  const jumpTo = useCallback((targetIndex: number) => {
    const { entries } = stateRef.current.context
    const targetId = entries[targetIndex]
    if (!targetId) return
    const target = sessionsRef.current.find((candidate) => candidate.id === targetId && !candidate.archived)
    if (!target) return
    pendingTraversalIdRef.current = target.id
    dispatch({ type: 'JUMP', targetIndex })
    onSelectRef.current(target)
  }, [])

  const goBack = useCallback(() => {
    const { entries, index } = stateRef.current.context
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
      const target = sessionsRef.current.find((candidate) => candidate.id === entries[cursor] && !candidate.archived)
      if (target) {
        pendingTraversalIdRef.current = target.id
        dispatch({ type: 'JUMP', targetIndex: cursor })
        onSelectRef.current(target)
        return
      }
    }
    onMissingRef.current?.('back')
  }, [])

  const goForward = useCallback(() => {
    const { entries, index } = stateRef.current.context
    for (let cursor = index + 1; cursor < entries.length; cursor += 1) {
      const target = sessionsRef.current.find((candidate) => candidate.id === entries[cursor] && !candidate.archived)
      if (target) {
        pendingTraversalIdRef.current = target.id
        dispatch({ type: 'JUMP', targetIndex: cursor })
        onSelectRef.current(target)
        return
      }
    }
    onMissingRef.current?.('forward')
  }, [])

  // Support standard browser/IDE mouse back (button 3) and forward (button 4) buttons.
  useEffect(() => {
    const onMouseUp = (event: MouseEvent) => {
      if (event.button !== 3 && event.button !== 4) return
      if (isOverlayOpen()) return
      event.preventDefault()
      if (event.button === 3) goBack()
      else goForward()
    }
    window.addEventListener('mouseup', onMouseUp)
    return () => window.removeEventListener('mouseup', onMouseUp)
  }, [goBack, goForward])

  const { entries, index } = state.context
  const backEntries = useMemo<SessionHistoryEntry[]>(() => {
    const list: SessionHistoryEntry[] = []
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
      const session = sessionsById.get(entries[cursor]!)
      if (session) list.push({ index: cursor, session })
    }
    return list
  }, [entries, index, sessionsById])

  const forwardEntries = useMemo<SessionHistoryEntry[]>(() => {
    const list: SessionHistoryEntry[] = []
    for (let cursor = index + 1; cursor < entries.length; cursor += 1) {
      const session = sessionsById.get(entries[cursor]!)
      if (session) list.push({ index: cursor, session })
    }
    return list
  }, [entries, index, sessionsById])

  return useMemo<SessionHistoryControls>(
    () => ({
      canGoBack: backEntries.length > 0,
      canGoForward: forwardEntries.length > 0,
      backEntries,
      forwardEntries,
      onGoBack: goBack,
      onGoForward: goForward,
      onJump: jumpTo,
    }),
    [backEntries, forwardEntries, goBack, goForward, jumpTo],
  )
}

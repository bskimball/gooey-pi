import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { SpecialistRosterEntry } from '@/types/api'

type Dismissals = ReadonlyMap<string, ReadonlySet<string>>
function useDismissals() {
  const [entries, setEntries] = useState<Dismissals>(() => new Map())
  return useMemo(() => [entries, setEntries] as const, [entries])
}

const DismissalContext = createContext<ReturnType<typeof useDismissals> | null>(null)

/** Keep acknowledgements across inspector tab changes, scoped to this window and parent. */
export function FailureDismissals({ children }: { children: ReactNode }) {
  return <DismissalContext value={useDismissals()}>{children}</DismissalContext>
}

export function useFailureDismissals() {
  return useContext(DismissalContext)?.[0]
}

const empty = new Set<string>()
export function useDismissedFailures(parent: string, agents: readonly SpecialistRosterEntry[], loading = false) {
  const shared = useContext(DismissalContext)
  const local = useDismissals()
  const [entries, setEntries] = shared ?? local
  const dismissed = entries.get(parent) ?? empty
  useEffect(() => {
    if (loading || !dismissed.size) return
    const unresolved = new Set(agents.filter((entry) => entry.status === 'error' && !entry.retriedBy).map((entry) => entry.id))
    if ([...dismissed].every((id) => unresolved.has(id))) return
    setEntries((previous) => {
      const next = new Map(previous)
      const keep = new Set([...(previous.get(parent) ?? [])].filter((id) => unresolved.has(id)))
      if (keep.size) next.set(parent, keep)
      else next.delete(parent)
      return next
    })
  }, [parent, agents, dismissed, loading, setEntries])
  function dismiss(id: string) {
    setEntries((previous) => new Map(previous).set(parent, new Set(previous.get(parent)).add(id)))
  }
  return { dismissed, dismiss }
}

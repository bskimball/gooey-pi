import { reconcileSpecialists as reconcileReceipts } from 'apex-core/specialists/status'
import type { SpecialistRosterEntry } from '@/types/api'

export * from 'apex-core/specialists/status'

/** Model ids arrive as `provider/model`; tabs and sidebar rows have room for the model alone. */
export function shortModelName(model: string | undefined): string | undefined {
  const name = model?.split('/').at(-1)?.trim()
  return name || undefined
}

// The manager owns native state, including fresh retries without a tool call.
// Preserve the transcript's UI key and any full prompt and messages it carries.
type RosterUpdate = Pick<SpecialistRosterEntry, 'id' | 'status'> & Partial<SpecialistRosterEntry>
type Updates = readonly RosterUpdate[] | undefined

export function reconcileSpecialists<T extends SpecialistRosterEntry>(
  base: readonly T[], tracked: Updates, create: (entry: SpecialistRosterEntry) => T,
): T[]
export function reconcileSpecialists(base: readonly SpecialistRosterEntry[], tracked: Updates): SpecialistRosterEntry[]
export function reconcileSpecialists(
  base: readonly SpecialistRosterEntry[],
  tracked: Updates,
  create: (entry: SpecialistRosterEntry) => SpecialistRosterEntry = (entry) => entry,
): SpecialistRosterEntry[] {
  const entries = reconcileReceipts(base, tracked)
  if (!tracked?.some((entry) => entry.nativeConfirmed !== undefined)) return entries
  const native = new Map<string, SpecialistRosterEntry>()
  for (const entry of tracked) {
    if (entry.taskId && entry.nativeConfirmed !== undefined && entry.agent !== undefined && entry.mission !== undefined) {
      native.set(entry.taskId, { ...entry, agent: entry.agent, mission: entry.mission })
    }
  }
  const result = entries.map((entry) => {
    if (!entry.taskId) return entry
    const update = native.get(entry.taskId)
    if (!update) return entry
    native.delete(entry.taskId)
    return update.nativeConfirmed ? { ...entry, ...update, id: entry.id } : { ...entry, nativeConfirmed: false }
  })
  for (const entry of native.values()) {
    if (entry.retryOf) result.push(create(entry))
  }
  return result
}

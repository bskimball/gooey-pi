import { existsSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { LEGACY_DESKTOP_ID } from 'apex-core/legacy-desktop'

export const CURRENT_DESKTOP_STATE_FILENAME = 'prime-work-state-v4.json'
export const LEGACY_DESKTOP_STATE_FILENAME = 'prime-work-state.json'

function hasState(directory: string) {
  return [CURRENT_DESKTOP_STATE_FILENAME, LEGACY_DESKTOP_STATE_FILENAME].some(name => existsSync(join(directory, name)))
}

// Before Electron takes the profile lock, reuse an existing installation in
// place. Never move a user's files or merge two profiles.
export function previousDesktopProfile(appData: string, current: string): string | undefined {
  if (current !== join(appData, 'apex') && current !== join(appData, 'Apex')) return
  if (hasState(current)) return
  const previous = join(appData, LEGACY_DESKTOP_ID)
  if (hasState(previous) && lstatSync(previous, { throwIfNoEntry: false })?.isDirectory()) return previous
}

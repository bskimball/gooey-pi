import type {
  LiveHarnessChangeKind,
  LiveHarnessPhase,
  LiveHarnessRollbackNotice,
} from '@/hooks/useLiveHarness'
import type { LiveHarnessChipAction, LiveHarnessFeedbackTone } from './liveHarnessChipMachine'

export function shortGitHead(head: string | undefined): string | null {
  const trimmed = head?.trim()
  return trimmed ? trimmed.slice(0, 7) : null
}

export function checkoutLabel(root: string | undefined): string | null {
  if (!root) return null
  const normalized = root.replace(/[\\/]+$/, '')
  const parts = normalized.split(/[\\/]/)
  return parts[parts.length - 1] || normalized
}

export function busyLabelForPhase(phase: LiveHarnessPhase, activeAction: LiveHarnessChipAction | null): string {
  if (phase === 'applyingUi' || activeAction === 'applyUi') return 'Reloading UI…'
  if (phase === 'reloadingSkills' || activeAction === 'reloadSkills') return 'Reloading skills…'
  if (phase === 'rebuildingRestart' || activeAction === 'rebuildAndRestart') return 'Restarting…'
  if (phase === 'checking' || activeAction === 'checkChanges') return 'Checking…'
  return 'Working…'
}

export function rollbackReasonLabel(notice: LiveHarnessRollbackNotice): string {
  const base = notice.reason === 'build-failed' ? 'Build failed' : 'Early crash'
  return notice.exitCode !== undefined ? `${base} (exit ${notice.exitCode})` : base
}

export function changeCategoryLabel(kind: LiveHarnessChangeKind): string {
  if (kind === 'ui') return 'renderer UI'
  if (kind === 'assets') return 'skills & assets'
  if (kind === 'main') return 'main process'
  return 'clean'
}

export function formatError(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message
  if (typeof error === 'string' && error.trim()) return error
  return 'Action failed.'
}

export function extractFeedback(
  result: unknown,
): { tone: LiveHarnessFeedbackTone; message: string; detail?: string } | undefined {
  if (!result || typeof result !== 'object') return undefined
  const record = result as { ok?: boolean; action?: string; message?: string; detail?: string }
  if (typeof record.ok !== 'boolean' || !record.message) return undefined
  const tone: LiveHarnessFeedbackTone = !record.ok
    ? 'error'
    : record.action === 'restart-required'
      ? 'warning'
      : record.action === 'none'
        ? 'info'
        : 'success'
  return { tone, message: record.message, detail: record.detail }
}

export function railTooltipText({
  supervised,
  isPreviewClone,
  sha,
  phase,
  changeKind,
  changedCount,
  hasRollback,
  isBusy,
  busyText,
}: {
  supervised: boolean
  isPreviewClone: boolean
  sha: string | null
  phase: LiveHarnessPhase
  changeKind: LiveHarnessChangeKind
  changedCount: number
  hasRollback: boolean
  isBusy: boolean
  busyText: string
}): string {
  const prefix = supervised ? 'Live harness' : 'Local checkout'
  const previewSuffix = isPreviewClone ? ' · Preview clone' : ''

  if (isBusy) return `${prefix} · ${busyText}${previewSuffix}`
  if (hasRollback) return `${prefix}${sha ? ` · ${sha}` : ''} · Rolled back${previewSuffix}`
  if (phase === 'error') return `${prefix}${sha ? ` · ${sha}` : ''} · Error${previewSuffix}`
  if (changeKind === 'ui') {
    const label = changedCount > 0 ? `${changedCount} UI ${changedCount === 1 ? 'change' : 'changes'} ready` : 'UI changes ready'
    return `${prefix} · ${label}${previewSuffix}`
  }
  if (changeKind === 'assets') {
    const label = changedCount > 0 ? `${changedCount} skill ${changedCount === 1 ? 'change' : 'changes'} ready` : 'Skill changes ready'
    return `${prefix} · ${label}${previewSuffix}`
  }
  if (changeKind === 'main') {
    const label = changedCount > 0
      ? `${changedCount} main-process ${changedCount === 1 ? 'change' : 'changes'}`
      : 'Main-process changes'
    const actionHint = supervised ? 'Restart ready' : 'Restart needed'
    return `${prefix} · ${label} · ${actionHint}${previewSuffix}`
  }
  return `${prefix}${sha ? ` · ${sha}` : ''} · Up to date${previewSuffix}`
}

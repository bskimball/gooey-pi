import * as stylex from '@stylexjs/stylex'
import { nativeEngineLabel } from '@/lib/native-engine'
import type { NativePermissionMode } from '@/types/api'
import { LockKey, ShieldCheck, Terminal } from './icons'
import { ApexButton } from './ui'

const styles = stylex.create({
  truncate: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  dockChip: {
    height: 24,
    minHeight: 24,
    paddingBlock: 0,
    minWidth: 0,
    maxWidth: '100%',
    paddingInline: 5,
    gap: 4,
    flexShrink: 0,
    borderRadius: 'var(--radius-sm)',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: { default: 'transparent', ':hover': 'var(--border)' },
    backgroundColor: { default: 'transparent', ':hover': 'var(--surface-hover)' },
    color: { default: 'var(--text-secondary)', ':hover': 'var(--text)' },
    fontSize: 'var(--fs-micro)',
    fontWeight: 540,
    boxShadow: 'none',
  },
  supervisedChip: {
    borderColor: { default: 'var(--border)', ':hover': 'var(--border-strong)' },
    backgroundColor: { default: 'var(--surface-hover)', ':hover': 'var(--surface-selected)' },
    color: { default: 'var(--text)', ':hover': 'var(--text)' },
  },
})

export function NativeEngineDockChip({ model, onClick }: { model?: string; onClick(): void }) {
  const label = nativeEngineLabel(model)
  if (!label) return null
  return (
    <ApexButton
      variant="quiet"
      compact
      label={`Active native engine: ${label}`}
      title={`Chat settings · Engine: ${label}`}
      icon={<Terminal size={12} aria-hidden="true" />}
      xstyle={styles.dockChip}
      onClick={onClick}
    >
      <span {...stylex.props(styles.truncate)}>{label}</span>
    </ApexButton>
  )
}

export function NativePermissionToggle({
  mode = 'full',
  disabled = false,
  onToggle,
}: {
  mode?: NativePermissionMode
  disabled?: boolean
  onToggle(next: NativePermissionMode): void
}) {
  const isSupervised = mode === 'supervised'
  const label = isSupervised ? 'Supervised' : 'Full access'
  const nextMode: NativePermissionMode = isSupervised ? 'full' : 'supervised'
  return (
    <ApexButton
      variant="quiet"
      compact
      disabled={disabled}
      aria-pressed={isSupervised}
      label={`Permission mode: ${label}`}
      title={
        isSupervised
          ? 'Supervised — asks before running actions (Ctrl+Shift+A to switch)'
          : 'Full access — runs actions autonomously (Ctrl+Shift+A to switch)'
      }
      icon={
        isSupervised ? (
          <LockKey size={12} aria-hidden="true" />
        ) : (
          <ShieldCheck size={12} aria-hidden="true" />
        )
      }
      xstyle={[styles.dockChip, isSupervised && styles.supervisedChip]}
      onClick={() => onToggle(nextMode)}
    >
      <span {...stylex.props(styles.truncate)}>{label}</span>
    </ApexButton>
  )
}

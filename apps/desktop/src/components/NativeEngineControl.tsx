import * as stylex from '@stylexjs/stylex'
import { nativeEngineLabel } from '@/lib/native-engine'
import { detectRendererPlatform, shortcutLabel } from '@/lib/platform-shortcuts'
import type { NativePermissionMode } from '@/types/api'
import { NativeEngineLogo } from './NativeEngineAvatar'
import { LockKey, ShieldCheck } from './icons'
import { ApexButton } from './ui'

const styles = stylex.create({
  truncate: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  dockChip: {
    height: 26,
    minHeight: 26,
    paddingBlock: 0,
    minWidth: 0,
    maxWidth: '100%',
    paddingLeft: 7,
    paddingRight: 7,
    gap: 5,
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
    borderColor: { default: 'color-mix(in srgb, var(--apex) 24%, transparent)', ':hover': 'var(--border-strong)' },
    backgroundColor: { default: 'var(--apex-soft)', ':hover': 'var(--surface-selected)' },
    color: { default: 'var(--apex)', ':hover': 'var(--text)' },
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
      icon={<NativeEngineLogo engine={label === 'Codex' ? 'codex' : 'antigravity'} size={14} />}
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
  platform,
  onToggle,
}: {
  mode?: NativePermissionMode
  disabled?: boolean
  platform?: NodeJS.Platform
  onToggle(next: NativePermissionMode): void
}) {
  const isSupervised = mode === 'supervised'
  const label = isSupervised ? 'Supervised' : 'Full access'
  const nextMode: NativePermissionMode = isSupervised ? 'full' : 'supervised'
  const resolvedPlatform = platform ?? detectRendererPlatform()
  const shortcut = `${shortcutLabel(resolvedPlatform, ['Primary', 'Shift'])}${resolvedPlatform === 'darwin' ? '' : '+'}A`
  return (
    <ApexButton
      variant="quiet"
      compact
      disabled={disabled}
      aria-pressed={isSupervised}
      label={`Permission mode: ${label}`}
      title={
        isSupervised
          ? `Supervised — asks before running actions (${shortcut} to switch)`
          : `Full access — runs actions autonomously (${shortcut} to switch)`
      }
      icon={
        isSupervised ? (
          <LockKey size={14} aria-hidden="true" />
        ) : (
          <ShieldCheck size={14} aria-hidden="true" />
        )
      }
      xstyle={[styles.dockChip, isSupervised && styles.supervisedChip]}
      onClick={() => onToggle(nextMode)}
    >
      <span {...stylex.props(styles.truncate)}>{label}</span>
    </ApexButton>
  )
}

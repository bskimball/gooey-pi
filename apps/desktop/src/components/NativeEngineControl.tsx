import * as stylex from '@stylexjs/stylex'
import { nativeEngineDescriptor } from 'apex-core/native-engines'
import { engineForModelKey } from '@/lib/native-engine'
import { detectRendererPlatform, shortcutLabel } from '@/lib/platform-shortcuts'
import type { HarnessId, NativePermissionMode, SessionRecord } from '@/types/api'
import { NativeEngineLogo } from './NativeEngineAvatar'
import { Lightning, LockKey, Robot, ShieldCheck } from './icons'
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
  const engine = engineForModelKey(model)
  if (engine === 'pi') return null
  const { name: label, provider } = nativeEngineDescriptor(engine)
  return (
    <ApexButton
      variant="quiet"
      compact
      label={`Active native engine: ${label}`}
      title={`Chat settings · Engine: ${label}`}
      icon={<NativeEngineLogo engine={provider} size={14} />}
      xstyle={styles.dockChip}
      onClick={onClick}
    >
      <span {...stylex.props(styles.truncate)}>{label}</span>
    </ApexButton>
  )
}

export function NativePermissionToggle({
  mode = 'full',
  model,
  disabled = false,
  platform,
  onToggle,
}: {
  mode?: NativePermissionMode
  model?: string
  disabled?: boolean
  platform?: NodeJS.Platform
  onToggle(next: NativePermissionMode): void
}) {
  const isSupervised = mode === 'supervised'
  const label = isSupervised ? 'Supervised' : 'Full access'
  // Claude loads the user's own settings, whose allow rules are applied before Apex is asked.
  const ownRules = engineForModelKey(model) === 'claude-agent-sdk' ? ', except those your Claude Code settings already allow' : ''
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
          ? `Supervised — asks before running actions${ownRules} (${shortcut} to switch)`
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

export function SessionHarnessChip({
  session,
  onOpenSessionInHarness,
}: {
  session?: SessionRecord
  onOpenSessionInHarness?(session: SessionRecord, targetHarness: HarnessId): void
}) {
  if (!session || session.role === 'coordinator' || !onOpenSessionInHarness) return null
  const sourceHarness: HarnessId =
    session.harness ?? (session.filePath.startsWith('native://') ? 'native' : 'pi')
  const targetHarness: HarnessId = sourceHarness === 'native' ? 'pi' : 'native'
  const label =
    targetHarness === 'native'
      ? 'Open this session in Native mode'
      : 'Open this session in Pi mode'
  const shortLabel = targetHarness === 'native' ? 'Open in Native' : 'Open in Pi'
  return (
    <ApexButton
      variant="quiet"
      compact
      label={label}
      title={label}
      icon={
        targetHarness === 'native' ? (
          <Lightning size={14} aria-hidden="true" />
        ) : (
          <Robot size={14} aria-hidden="true" />
        )
      }
      xstyle={styles.dockChip}
      onClick={() => onOpenSessionInHarness(session, targetHarness)}
    >
      <span {...stylex.props(styles.truncate)}>{shortLabel}</span>
    </ApexButton>
  )
}

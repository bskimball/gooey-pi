import type { AppMeta, AppSettings, HarnessId, ProjectRecord } from '@/types/api'

export type SettingsSection = 'general' | 'appearance' | 'agent' | 'providers' | 'voice' | 'pets' | 'browser' | 'terminal' | 'privacy' | 'about'

export type SettingsUpdate = (patch: Partial<AppSettings>) => Promise<void> | void

export interface SettingsSectionProps {
  settings: AppSettings
  onUpdate: SettingsUpdate
}

export interface SettingsMetaSectionProps extends SettingsSectionProps {
  meta?: AppMeta | null
  projects?: ProjectRecord[]
  activeProjectPath?: string
  onSwitchHarness?(harness: HarnessId): void
  onRefreshHarnesses(): Promise<void>
  onReloadRuntime?(): Promise<void> | void
  reloadRuntimeDisabled?: boolean
}

import * as stylex from '@stylexjs/stylex'
import { styles as settingsStyles } from 'apex-ui/styles/settings.stylex'
import { styles as activityStyles } from 'apex-ui/styles/activity.stylex'
import { styles as overlaysStyles } from 'apex-ui/styles/overlays.stylex'
import { styles as inspectorStyles } from 'apex-ui/styles/inspector.stylex'
import { Banner } from '@astryxdesign/core/Banner'
import { ArrowsClockwise, Keyboard, Robot } from '@/components/icons'
import { ApexButton, Segmented } from '@/components/ui'
import { useState } from 'react'
import { HARNESS_IDS, type HarnessId } from '@/types/api'
import { useI18n } from '@/lib/i18n'
import { errorMessage } from '@/lib/errors'
import { HARNESS_AGENT_NAMES } from '@/lib/harness'
import { detectRendererPlatform, shortcutLabel } from '@/lib/platform-shortcuts'
import type { SettingsMetaSectionProps } from './contracts'
import { DraftSettingField } from './DraftSettingField'
import { McpHubSection } from './McpHubSection'
import { SettingsToggle } from './SettingsToggle'

export function AgentSettings({ settings, meta, projects, activeProjectPath, onUpdate, onSwitchHarness, onRefreshHarnesses, onReloadRuntime, reloadRuntimeDisabled }: SettingsMetaSectionProps) {
  const { t } = useI18n()
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState('')
  const [reloadingRuntime, setReloadingRuntime] = useState(false)
  const platform = meta?.platform ?? detectRendererPlatform()
  const oppositeActionShortcut = shortcutLabel(platform, ['Primary', 'Enter'])
  const newLineShortcut = shortcutLabel(platform, ['Shift', 'Enter'])
  const refreshHarnesses = async () => {
    if (refreshing) return
    setRefreshing(true)
    setRefreshError('')
    try { await onRefreshHarnesses() } catch (error) { setRefreshError(errorMessage(error)) }
    finally { setRefreshing(false) }
  }
  const reloadRuntime = async () => {
    if (!onReloadRuntime || reloadingRuntime || reloadRuntimeDisabled) return
    setReloadingRuntime(true)
    try { await onReloadRuntime() } finally { setReloadingRuntime(false) }
  }
  const runtimePathValidation = (value: string, harness: HarnessId): string => {
    if (!value) return ''
    const absolute = platform === 'win32' ? /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\') : value.startsWith('/')
    return absolute ? '' : `${HARNESS_AGENT_NAMES[harness]} path must be absolute (or blank for automatic discovery)`
  }
  return (
    <>
      <header><h1>{t('settings.harness')}</h1><p>Configure agent executables, transcript, and message shortcuts.</p></header>
      <section className={`settings-group ${stylex.props(settingsStyles.settingsGroup).className ?? ""}`}>
        <div className={`settings-group__heading ${stylex.props(settingsStyles.settingsGroupHeading).className ?? ""}`}>
          <h2>Runtime</h2>
          <ApexButton compact disabled={refreshing} icon={<ArrowsClockwise className={[refreshing ? 'spin' : '', stylex.props((refreshing) && activityStyles.spin, (refreshing) && overlaysStyles.spin).className].filter(Boolean).join(' ')} size={13} />} onClick={() => { void refreshHarnesses() }}>
            {refreshing ? 'Refreshing…' : 'Refresh harnesses'}
          </ApexButton>
        </div>
        <div className={`settings-row ${stylex.props(settingsStyles.settingsRow).className ?? ""}`}>
          <span><strong>Workspace harness</strong><small>Choose which agent runs new sessions in this workspace.</small></span>
          <Segmented<HarnessId>
            label="Workspace harness"
            value={settings.activeHarness}
            options={[{ value: 'pi', label: 'Pi' }, { value: 'native', label: 'Native' }]}
            onChange={onSwitchHarness ?? ((next) => { void onUpdate({ activeHarness: next }) })}
          />
        </div>
        {refreshError ? <Banner xstyle={[inspectorStyles.settingsError]} status="error" role="alert" className="settings-error" title={refreshError} /> : null}
        {HARNESS_IDS.map((harness) => {
          const name = HARNESS_AGENT_NAMES[harness]
          const status = meta?.harnesses[harness]
          return (
            <div className={`runtime-card ${stylex.props(settingsStyles.runtimeCard).className ?? ""}`} key={harness}>
              <span className={status?.path ? 'is-online' : ''}><Robot size={17} /></span>
              <div>
                <strong>{status?.path ? `${name} is ready` : `${name} not detected`}</strong>
                <small title={status?.problem ? `${status.problem.path}: ${status.problem.reason}` : undefined}>{status?.path ?? (status?.problem ? `${status.problem.path}: ${status.problem.reason}` : `Install ${name}, then refresh harnesses.`)}</small>
              </div>
              {status?.version ? <code>{/^\d/.test(status.version) ? `v${status.version}` : status.version}</code> : null}
            </div>
          )
        })}
        <p className={`settings-group__description ${stylex.props(settingsStyles.settingsGroupDescription).className ?? ""}`}>Refresh after installing or changing an agent executable. New sessions use the detected executable.</p>
        {HARNESS_IDS.filter((harness) => harness !== 'native').map((harness) => <DraftSettingField
          key={harness}
          id={`runtime-path-${harness}`}
          label={`${HARNESS_AGENT_NAMES[harness]} executable override`}
          description="Optional absolute path. Leave blank to keep automatic discovery."
          committedValue={settings.runtimePaths[harness]}
          validate={(value) => runtimePathValidation(value.trim(), harness)}
          normalize={(value) => value.trim()}
          onCommit={async (value) => {
            await onUpdate({ runtimePaths: { ...settings.runtimePaths, [harness]: value } })
            await refreshHarnesses()
          }}
        />)}
        {onReloadRuntime ? (
          <div className={`settings-row ${stylex.props(settingsStyles.settingsRow).className ?? ""}`}>
            <span>
              <strong>Reload MCP &amp; runtime config</strong>
              <small>Stop the idle session runtime and reload MCP servers, skills, and runtime config for the next message.</small>
            </span>
            <ApexButton
              disabled={reloadingRuntime || reloadRuntimeDisabled}
              icon={<ArrowsClockwise className={[reloadingRuntime ? 'spin' : '', stylex.props(reloadingRuntime && activityStyles.spin, reloadingRuntime && overlaysStyles.spin).className].filter(Boolean).join(' ')} size={13} />}
              onClick={() => { void reloadRuntime() }}
            >
              {reloadingRuntime ? 'Reloading…' : 'Reload config'}
            </ApexButton>
          </div>
        ) : null}
      </section>
      {typeof window !== 'undefined' && window.apex?.mcpHub ? (
        <McpHubSection
          projects={projects}
          activeProjectPath={activeProjectPath}
          computerUseEnabled={settings.computerUseEnabled}
          onEnableComputerUse={async () => { await onUpdate({ computerUseEnabled: true }) }}
          onDisableComputerUse={async () => { await onUpdate({ computerUseEnabled: false }) }}
        />
      ) : null}
      <section className={`settings-group ${stylex.props(settingsStyles.settingsGroup).className ?? ""}`}>
        <h2>Transcript</h2>
        <SettingsToggle checked={settings.showReasoningSummaries} onChange={(showReasoningSummaries) => { void onUpdate({ showReasoningSummaries }) }} label="Show reasoning summaries" description="Show expandable thoughts in the transcript." />
        <SettingsToggle checked={settings.showToolCalls} onChange={(showToolCalls) => { void onUpdate({ showToolCalls }) }} label="Show tool calls" description="Display compact tool activity, arguments, and expandable results." />
      </section>
      <section className={`settings-group ${stylex.props(settingsStyles.settingsGroup).className ?? ""}`}>
        <h2>Message shortcuts</h2>
        <div className={`settings-row ${stylex.props(settingsStyles.settingsRow).className ?? ""}`}>
          <span><strong>Enter while agent is working</strong><small>{oppositeActionShortcut} always uses the opposite action. {newLineShortcut} adds a new line.</small></span>
          <Segmented
            label="Primary Enter action"
            value={settings.messageEnterAction}
            options={[{ value: 'queue', label: 'Queue' }, { value: 'steer', label: 'Steer' }]}
            onChange={(next) => { void onUpdate({ messageEnterAction: next }) }}
          />
        </div>
        <div className={`shortcut-row ${stylex.props(settingsStyles.shortcutRow).className ?? ""}`}><span><Keyboard size={14} />{settings.messageEnterAction === 'queue' ? 'Queue message' : 'Steer current turn'}</span><kbd>Enter</kbd></div>
        <div className={`shortcut-row ${stylex.props(settingsStyles.shortcutRow).className ?? ""}`}><span><Keyboard size={14} />{settings.messageEnterAction === 'queue' ? 'Steer current turn' : 'Queue message'}</span><kbd>{oppositeActionShortcut}</kbd></div>
      </section>
    </>
  )
}

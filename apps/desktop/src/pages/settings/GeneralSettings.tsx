import * as stylex from '@stylexjs/stylex'
import { styles as settingsStyles } from 'apex-ui/styles/settings.stylex'
import { inspectorTabs } from '@/components/inspector/tabs'
import { SelectControl } from '@/components/ui'
import type { AppSettings } from '@/types/api'
import type { SettingsSectionProps } from './contracts'
import { SettingsToggle } from './SettingsToggle'

export function GeneralSettings({ settings, onUpdate, platform }: SettingsSectionProps & { platform: NodeJS.Platform }) {
  return (
    <>
      <header><h1>General</h1><p>Choose how Apex behaves across projects.</p></header>
      <section className={`settings-group ${stylex.props(settingsStyles.settingsGroup).className ?? ""}`}>
        <h2>Window</h2>
        <SettingsToggle checked={settings.sidebarOpen} onChange={(sidebarOpen) => { void onUpdate({ sidebarOpen }) }} label="Show project sidebar" description="Keep projects and sessions visible when the app opens." />
        <SettingsToggle checked={settings.inspectorOpen} onChange={(inspectorOpen) => { void onUpdate({ inspectorOpen }) }} label="Open session inspector" description="Show session details beside the conversation." />
      </section>
      {platform === 'darwin' || platform === 'win32' || platform === 'linux' ? (
        <section className={`settings-group ${stylex.props(settingsStyles.settingsGroup).className ?? ""}`}>
          <h2>Startup &amp; background</h2>
          <SettingsToggle checked={settings.keepRunningInBackground} onChange={(keepRunningInBackground) => { void onUpdate({ keepRunningInBackground }) }} label="Keep running after closing the app window" description={`Keep scheduled work running from the ${platform === 'darwin' ? 'menu bar' : 'system tray'} until you quit the app.`} />
          {platform !== 'linux' ? (
            <SettingsToggle checked={settings.launchAtLogin} onChange={(launchAtLogin) => { void onUpdate({ launchAtLogin }) }} label="Launch at login" description={platform === 'darwin' ? 'Start the app in the background when you log in to this Mac.' : 'Start Apex in the system tray when you sign in to Windows.'} />
          ) : null}
        </section>
      ) : null}
      <section className={`settings-group ${stylex.props(settingsStyles.settingsGroup).className ?? ""}`}>
        <h2>Session defaults</h2>
        <div className={`settings-row ${stylex.props(settingsStyles.settingsRow).className ?? ""}`}>
          <span><strong>Git checkout style</strong><small>Worktrees use separate folders. Branches use the same folder and require a clean, idle project.</small></span>
          <SelectControl fullWidth xstyle={settingsStyles.select} label="Git checkout style" value={settings.checkoutStrategy} onChange={(event) => {
            const checkoutStrategy = event.target.value
            if (checkoutStrategy === 'worktree' || checkoutStrategy === 'branch') void onUpdate({ checkoutStrategy })
          }}>
            <option value="worktree">Worktrees</option>
            <option value="branch">Branches</option>
          </SelectControl>
        </div>
        <div className={`settings-row ${stylex.props(settingsStyles.settingsRow).className ?? ""}`}>
          <span><strong>Default inspector tab</strong><small>Choose the tab shown when the inspector first opens.</small></span>
          <SelectControl fullWidth xstyle={settingsStyles.select} label="Default inspector tab" value={settings.defaultInspectorTab} onChange={(event) => { void onUpdate({ defaultInspectorTab: event.target.value as AppSettings['defaultInspectorTab'] }) }}>
            {inspectorTabs.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </SelectControl>
        </div>
      </section>
    </>
  )
}

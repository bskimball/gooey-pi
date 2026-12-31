import { SurfaceSwap, useInstantMotion } from '@/components/ContentMotion'
import { styles as settingsStyles } from 'apex-ui/styles/settings.stylex'
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import { styles as inspectorStyles } from 'apex-ui/styles/inspector.stylex'
import { Banner } from '@astryxdesign/core/Banner'
import { Button as AstryxButton } from '@astryxdesign/core/Button'
import * as stylex from '@stylexjs/stylex'
import { Cube, Info, LockKey, PawPrint, Robot, SlidersHorizontal, Sun, Terminal, Waveform } from '@/components/icons'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from 'react'
import { useMachine } from '@xstate/react'
import { browserResetMachine } from './browserResetMachine'
import { useI18n, type MessageKey } from '@/lib/i18n'
import { detectRendererPlatform } from '@/lib/platform-shortcuts'
import { ApexButton, BrowserGlobe, Modal } from '@/components/ui'
import type { AppMeta, AppSettings, AppUpdateState, ApexModelCatalog, ApexApi, HarnessId, ProjectRecord } from '@/types/api'
import { AboutSettings } from './settings/AboutSettings'
import { AgentSettings } from './settings/AgentSettings'
import { AppearanceSettings } from './settings/AppearanceSettings'
import { BrowserSettings } from './settings/BrowserSettings'
import type { SettingsSection, SettingsUpdate } from './settings/contracts'
import { GeneralSettings } from './settings/GeneralSettings'
import { PrivacySettings } from './settings/PrivacySettings'
import { PetsSettings } from './settings/PetsSettings'
import { ProvidersSettings } from './settings/ProviderSettings'
import { TerminalSettings } from './settings/TerminalSettings'
import { VoiceSettings } from './settings/VoiceSettings'

const navStyles = stylex.create({
  itemWrap: {
    position: 'relative',
    flexShrink: 0,
  },
  activePill: {
    position: 'absolute',
    inset: 0,
    borderRadius: 'var(--radius-md)',
    backgroundColor: 'var(--surface-selected)',
    pointerEvents: 'none',
    zIndex: 0,
  },
  item: {
    position: 'relative',
    zIndex: 1,
    width: '100%',
    minHeight: 34,
    height: 34,
    justifyContent: 'flex-start',
    paddingInline: 9,
    borderRadius: 'var(--radius-md)',
    color: 'var(--text-secondary)',
    backgroundColor: 'transparent',
    backgroundImage: 'none',
    boxShadow: 'none',
    fontWeight: 500,
    transitionProperty: 'transform, color, background-color',
    transitionDuration: '120ms',
    transitionTimingFunction: 'cubic-bezier(0.23, 1, 0.32, 1)',
    ':hover': {
      color: 'var(--text)',
      backgroundColor: 'var(--surface-hover)',
    },
    ':active:not(:disabled)': {
      transform: 'scale(0.98)',
    },
  },
  itemActive: {
    color: 'var(--interaction-accent, var(--text))',
    backgroundColor: 'transparent',
    ':hover': {
      color: 'var(--interaction-accent, var(--text))',
      backgroundColor: 'transparent',
    },
  },
  itemActiveStatic: {
    color: 'var(--interaction-accent, var(--text))',
    backgroundColor: 'var(--surface-selected)',
    ':hover': {
      color: 'var(--interaction-accent, var(--text))',
      backgroundColor: 'var(--surface-selected)',
    },
  },
})

const sections: Array<{ id: SettingsSection; label: MessageKey; icon: ComponentType<{ size?: number }> }> = [
  { id: 'general', label: 'settings.general', icon: SlidersHorizontal },
  { id: 'appearance', label: 'settings.appearance', icon: Sun },
  { id: 'agent', label: 'settings.harness', icon: Robot },
  { id: 'providers', label: 'settings.providers', icon: Cube },
  { id: 'voice', label: 'settings.voice', icon: Waveform },
  { id: 'pets', label: 'settings.pets', icon: PawPrint },
  { id: 'browser', label: 'settings.browser', icon: BrowserGlobe },
  { id: 'terminal', label: 'settings.terminal', icon: Terminal },
  { id: 'privacy', label: 'settings.privacy', icon: LockKey },
  { id: 'about', label: 'settings.about', icon: Info },
]

interface SettingsPageProps {
  settings: AppSettings
  meta?: AppMeta | null
  projects?: ProjectRecord[]
  activeProjectPath?: string
  providerCatalog: ApexModelCatalog | null
  voice: ApexApi['voice'] | null
  pets: ApexApi['pets'] | null
  updateState: AppUpdateState
  onUpdate: SettingsUpdate
  onCheckForUpdates(): Promise<void> | void
  onResetBrowser(): Promise<void> | void
  onOpenDocs(): void
  onRefreshProviders(): Promise<void>
  onSwitchHarness?(harness: HarnessId): void
  onRefreshHarnesses(): Promise<void>
  onReloadRuntime?(): Promise<void> | void
  reloadRuntimeDisabled?: boolean
  onSetProviderEnabled(providerId: string, enabled: boolean): Promise<void>
  onSetAllProvidersEnabled(): Promise<void>
  onSetAllProvidersDisabled(): Promise<void>
  onSetModelEnabled(modelKey: string, enabled: boolean): Promise<void>
  initialSection?: SettingsSection
  /** Re-applies initialSection for repeated navigation requests to the same section. */
  initialSectionRequestId?: number
}

export function SettingsPage({ settings, meta, projects, activeProjectPath, providerCatalog, voice, pets, updateState, onCheckForUpdates, onUpdate, onResetBrowser, onOpenDocs, onRefreshProviders, onSwitchHarness, onRefreshHarnesses, onReloadRuntime, reloadRuntimeDisabled, onSetProviderEnabled, onSetAllProvidersEnabled, onSetAllProvidersDisabled, onSetModelEnabled, initialSection = 'general', initialSectionRequestId = 0 }: SettingsPageProps) {
  const [section, setSection] = useState<SettingsSection>(initialSection)
  const [resetState, sendReset] = useMachine(browserResetMachine)
  const confirmReset = !resetState.matches('idle')
  const resetting = resetState.matches('resetting')
  const { resetError } = resetState.context
  const { t } = useI18n()
  const platform = meta?.platform ?? detectRendererPlatform()
  const instant = useInstantMotion()
  const contentRef = useRef<HTMLDivElement>(null)
  const activeNavRef = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0
    activeNavRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [section])

  useEffect(() => { setSection(initialSection) }, [initialSection, initialSectionRequestId])

  const content = (() => {
    switch (section) {
      case 'general': return <GeneralSettings settings={settings} onUpdate={onUpdate} platform={platform} />
      case 'appearance': return <AppearanceSettings settings={settings} onUpdate={onUpdate} />
      case 'agent': return <AgentSettings settings={settings} meta={meta} projects={projects} activeProjectPath={activeProjectPath} onUpdate={onUpdate} onSwitchHarness={onSwitchHarness} onRefreshHarnesses={onRefreshHarnesses} onReloadRuntime={onReloadRuntime} reloadRuntimeDisabled={reloadRuntimeDisabled} />
      case 'providers': return <ProvidersSettings settings={settings} onUpdate={onUpdate} harness={settings.activeHarness} catalog={providerCatalog} onRefresh={onRefreshProviders} onRefreshHarnesses={onRefreshHarnesses} onSetEnabled={onSetProviderEnabled} onSetAllEnabled={onSetAllProvidersEnabled} onSetAllDisabled={onSetAllProvidersDisabled} onSetModelEnabled={onSetModelEnabled} onOpenDocs={onOpenDocs} />
      case 'voice': return <VoiceSettings settings={settings} onUpdate={onUpdate} voice={voice} platform={platform} />
      case 'pets': return <PetsSettings settings={settings} onUpdate={onUpdate} pets={pets} />
      case 'browser': return <BrowserSettings settings={settings} onUpdate={onUpdate} onRequestReset={() => sendReset({ type: 'REQUEST' })} />
      case 'terminal': return <TerminalSettings settings={settings} onUpdate={onUpdate} platform={platform} />
      case 'privacy': return <PrivacySettings settings={settings} onUpdate={onUpdate} />
      case 'about': return <AboutSettings meta={meta} updateState={updateState} onCheckForUpdates={onCheckForUpdates} onOpenDocs={onOpenDocs} />
    }
  })()

  return (
    <div className={`settings-page ${stylex.props(settingsStyles.settingsPage).className ?? ""}`}>
      <nav className={`settings-nav ${stylex.props(settingsStyles.settingsNav).className ?? ""}`} aria-label={t('settings.sections')}>
        {sections.map((item) => {
          const Icon = item.icon
          const active = section === item.id
          return (
            <div key={item.id} {...stylex.props(navStyles.itemWrap)}>
              {active && !instant ? (
                <motion.span
                  layoutId="settings-active-pill"
                  aria-hidden="true"
                  {...stylex.props(navStyles.activePill)}
                  transition={{ duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
                />
              ) : null}
              <AstryxButton
                ref={active ? activeNavRef : undefined}
                label={t(item.label)}
                variant="ghost"
                size="sm"
                icon={<Icon size={14} />}
                aria-current={active ? 'page' : undefined}
                className={active ? 'is-active' : ''}
                xstyle={[navStyles.item, active && (instant ? navStyles.itemActiveStatic : navStyles.itemActive)]}
                onClick={() => setSection(item.id)}
              >
                <span>{t(item.label)}</span>
              </AstryxButton>
            </div>
          )
        })}
      </nav>
      <div ref={contentRef} className={`settings-content scroll-area ${stylex.props(baseStyles.scrollArea, settingsStyles.settingsContent).className ?? ""}`}>
        <div className={`settings-content__inner ${stylex.props(settingsStyles.settingsContentInner).className ?? ""}`}>
          <SurfaceSwap contentKey={section} instant={instant}>{content}</SurfaceSwap>
        </div>
      </div>
      <AnimatePresence initial={false}>
        {confirmReset ? (
          <Modal
            key="confirm-browser-reset"
            title="Clear browser data?"
            onClose={() => sendReset({ type: 'CANCEL' })}
            footer={(
              <>
                <ApexButton variant="quiet" disabled={resetting} onClick={() => sendReset({ type: 'CANCEL' })}>Cancel</ApexButton>
                <ApexButton variant="danger" disabled={resetting} onClick={() => sendReset({ type: 'CONFIRM', reset: onResetBrowser })}>{resetting ? 'Clearing…' : 'Clear browsing data'}</ApexButton>
              </>
            )}
          >
            <p>This clears cookies, cached files, and site storage for the built-in browser and signs you out of websites.</p>
            {resetError ? <Banner xstyle={[inspectorStyles.settingsError]} status="error" role="alert" className="settings-error" title={resetError} /> : null}
          </Modal>
        ) : null}
      </AnimatePresence>
    </div>
  )
}

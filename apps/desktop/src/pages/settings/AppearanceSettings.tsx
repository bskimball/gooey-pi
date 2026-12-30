import { styles as responsiveLayoutStyles } from 'apex-ui/styles/responsive-layout.stylex';
import * as stylex from '@stylexjs/stylex'
import { styles as settingsStyles } from 'apex-ui/styles/settings.stylex'
import { styles as responsiveStyles } from 'apex-ui/styles/responsive.stylex'
import { Button as AstryxButton } from '@astryxdesign/core/Button'
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import { Slider } from '@astryxdesign/core/Slider'
import { Check, Laptop, Moon, Sun } from '@/components/icons'
import { SelectControl } from '@/components/ui'
import { useRef, type KeyboardEvent } from 'react'
import { isChatBackdropStyle, updateInkBloom, useInkBloom } from '@/lib/ink-bloom'
import { AnimatePresence, motion } from 'motion/react'
import { collapseMotionProps, useInstantMotion } from '@/components/ContentMotion'
import { useI18n, type MessageKey } from '@/lib/i18n'
import type { InterfaceFontScale, LocalePreference, ThemeMode } from '@/types/api'
import type { SettingsSectionProps } from './contracts'
import { SettingsToggle } from './SettingsToggle'

const inkStyles = stylex.create({
  range: { display: 'flex', minWidth: 0, width: 180, alignItems: 'center', gap: 12, fontVariantNumeric: 'tabular-nums' },
  slider: { minWidth: 0, flex: 1 },
})

const themes: Array<{ id: ThemeMode; label: MessageKey; icon: typeof Sun }> = [
  { id: 'system', label: 'appearance.theme.system', icon: Laptop },
  { id: 'light', label: 'appearance.theme.light', icon: Sun },
  { id: 'dark', label: 'appearance.theme.dark', icon: Moon },
]

const fontScales: Array<{ value: InterfaceFontScale; label: MessageKey }> = [
  { value: 105, label: 'appearance.text.smaller' },
  { value: 110, label: 'appearance.text.default' },
  { value: 115, label: 'appearance.text.larger' },
]

const locales: Array<{ value: LocalePreference; label: MessageKey }> = [
  { value: 'system', label: 'appearance.language.system' },
  { value: 'en', label: 'appearance.language.english' },
  { value: 'zh-CN', label: 'appearance.language.chinese' },
]

function nextScaleIndex(key: string, current: number, count: number): number | null {
  if (key === 'ArrowRight' || key === 'ArrowDown') return (current + 1) % count
  if (key === 'ArrowLeft' || key === 'ArrowUp') return (current - 1 + count) % count
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  return null
}

export function AppearanceSettings({ settings, onUpdate }: SettingsSectionProps) {
  const { t } = useI18n()
  const inkBloom = useInkBloom()
  const instant = useInstantMotion()
  const keyDrivenRef = useRef(false)
  const selectedScale = Math.max(0, fontScales.findIndex((option) => option.value === settings.interfaceFontScale))
  const onScaleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = nextScaleIndex(event.key, selectedScale, fontScales.length)
    if (next === null) return
    event.preventDefault()
    const target = event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]
    keyDrivenRef.current = true
    target?.focus()
    keyDrivenRef.current = false
    void onUpdate({ interfaceFontScale: fontScales[next].value })
  }
  return (
    <>
      <header><h1>{t('appearance.title')}</h1><p>{t('appearance.description')}</p></header>
      <section className={`settings-group ${stylex.props(settingsStyles.settingsGroup).className ?? ""}`}>
        <h2>{t('appearance.theme.title')}</h2>
        <div className={`theme-options ${stylex.props(settingsStyles.themeOptions).className ?? ""}`}>
          {themes.map((item) => {
            const Icon = item.icon
            const active = settings.theme === item.id
            return (
              <AstryxButton
                key={item.id}
                label={t(item.label)}
                variant="ghost"
                aria-pressed={active}
                icon={<Icon size={15} />}
                endContent={active ? <Check size={12} /> : undefined}
                xstyle={[settingsStyles.themeOption, active && settingsStyles.themeOptionSelected]}
                onClick={() => { void onUpdate({ theme: item.id }) }}
              >
                {t(item.label)}
              </AstryxButton>
            )
          })}
        </div>
        <SettingsToggle
          label={t('appearance.inkBloom.label')}
          description={t('appearance.inkBloom.description')}
          checked={inkBloom.enabled}
          onChange={(enabled) => updateInkBloom({ enabled })}
        />
        {inkBloom.enabled && (
          <>
            <div className={`settings-row ${stylex.props(settingsStyles.settingsRow).className ?? ''}`}>
              <strong>{t('appearance.inkBloom.intensity')}</strong>
              <div {...stylex.props(inkStyles.range)}>
                <Slider id="ink-intensity" label={t('appearance.inkBloom.intensity')} isLabelHidden valueDisplay="none"
                  min={0} max={100} step={1} value={inkBloom.intensity} containerXstyle={inkStyles.slider}
                  onChange={(intensity: number) => updateInkBloom({ intensity })} />
                <output htmlFor="ink-intensity">{inkBloom.intensity}%</output>
              </div>
            </div>
            {(['sidebar', 'workspace', 'inspector'] as const).map((area) => (
              <SettingsToggle key={area} label={t(`appearance.inkBloom.${area}`)} checked={inkBloom[area]} onChange={(enabled) => updateInkBloom({ [area]: enabled })} />
            ))}
            <AnimatePresence initial={false}>
              {inkBloom.workspace && (
                <motion.div {...collapseMotionProps(instant)}>
                  <div className={`settings-row ${stylex.props(settingsStyles.settingsRow).className ?? ''}`}>
                    <strong>{t('appearance.backdrop.label')}</strong>
                    <SelectControl compact xstyle={settingsStyles.select} label={t('appearance.backdrop.aria')} value={inkBloom.backdropStyle}
                      onChange={({ target: { value } }) => {
                        if (isChatBackdropStyle(value)) updateInkBloom({ backdropStyle: value })
                      }}>
                      <option value="particle-rays">{t('appearance.backdrop.particleRays')}</option>
                      <option value="soft-aurora">{t('appearance.backdrop.softAurora')}</option>
                      <option value="ink-only">{t('appearance.backdrop.inkOnly')}</option>
                    </SelectControl>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </>
        )}
      </section>
      <section className={`settings-group ${stylex.props(settingsStyles.settingsGroup).className ?? ""}`}>
        <h2>{t('appearance.language.title')}</h2>
        <div className={`settings-row ${stylex.props(settingsStyles.settingsRow).className ?? ""}`}>
          <span><strong>{t('appearance.language.label')}</strong><small>{t('appearance.language.description')} {t('appearance.language.available', { count: locales.length - 1 })}</small></span>
          <SelectControl fullWidth xstyle={settingsStyles.select} label={t('appearance.language.label')} value={settings.locale} onChange={(event) => { void onUpdate({ locale: event.target.value as LocalePreference }) }}>
            {locales.map((locale) => <option key={locale.value} value={locale.value}>{t(locale.label)}</option>)}
          </SelectControl>
        </div>
      </section>
      <section className={`settings-group ${stylex.props(settingsStyles.settingsGroup).className ?? ""}`}>
        <h2>{t('appearance.text.title')}</h2>
        <div className={`settings-row settings-row--text-size ${stylex.props(settingsStyles.settingsRow, [responsiveStyles.settingsRowTextSize, responsiveLayoutStyles.settingsRowTextSize]).className ?? ""}`}>
          <span><strong>{t('appearance.text.label')}</strong><small>{t('appearance.text.description')}</small></span>
          <SegmentedControl
            label={t('appearance.text.aria')}
            size="sm"
            value={String(settings.interfaceFontScale)}
            onChange={(next) => {
              if (keyDrivenRef.current) return
              const parsed = Number(next) as InterfaceFontScale
              if (fontScales.some((option) => option.value === parsed)) void onUpdate({ interfaceFontScale: parsed })
            }}
            onKeyDown={onScaleKeyDown}
            className={`text-size-options ${stylex.props(settingsStyles.textSizeOptions, responsiveStyles.textSizeOptions).className ?? ""}`}
          >
            {fontScales.map((option) => (
              <SegmentedControlItem
                key={option.value}
                value={String(option.value)}
                label={t(option.label)}
                className={settings.interfaceFontScale === option.value ? 'is-active' : ''}
              />
            ))}
          </SegmentedControl>
        </div>
      </section>
      <section className={`settings-group ${stylex.props(settingsStyles.settingsGroup).className ?? ""}`}>
        <h2>{t('appearance.motion.title')}</h2>
        <SettingsToggle checked={settings.reduceMotion} onChange={(reduceMotion) => { void onUpdate({ reduceMotion }) }} label={t('appearance.motion.reduce')} description={t('appearance.motion.description')} />
      </section>
    </>
  )
}

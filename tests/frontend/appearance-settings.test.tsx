// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '../../apps/desktop/src/lib/data'
import { I18nProvider } from '../../apps/desktop/src/lib/i18n'
import { restoreInkBloom, updateInkBloom } from '../../apps/desktop/src/lib/ink-bloom'
import { AppearanceSettings } from '../../apps/desktop/src/pages/settings/AppearanceSettings'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('AppearanceSettings', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    localStorage.removeItem('apex.ink-bloom')
    restoreInkBloom()
  })

  it('restores the artwork switch before rendering and leaves the selected theme alone', () => {
    const update = vi.fn()
    const render = () => act(() => root.render(<AppearanceSettings settings={DEFAULT_SETTINGS} onUpdate={update} />))
    const artwork = () => container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Ink bloom artwork"]')!
    render()
    expect(artwork().getAttribute('aria-checked')).toBe('true')
    act(() => artwork().click())
    expect(document.documentElement.classList.contains('ink-bloom-off')).toBe(true)

    act(() => root.render(null))
    document.documentElement.classList.remove('ink-bloom-off')
    restoreInkBloom()
    render()
    expect(artwork().getAttribute('aria-checked')).toBe('false')
    act(() => artwork().click())
    restoreInkBloom()
    expect(document.documentElement.classList.contains('ink-bloom-off')).toBe(false)
    expect(update).not.toHaveBeenCalled()
  })

  it('keeps ink placement and intensity when hiding and restoring artwork', () => {
    act(() => root.render(<AppearanceSettings settings={DEFAULT_SETTINGS} onUpdate={vi.fn()} />))
    const sidebar = container.querySelector<HTMLButtonElement>('[aria-label="Sidebar artwork"]')!
    act(() => sidebar.click())
    expect(document.documentElement.classList.contains('ink-bloom-no-sidebar')).toBe(true)
    act(() => updateInkBloom({ intensity: 34, enabled: false }))
    act(() => restoreInkBloom())
    act(() => updateInkBloom({ enabled: true }))
    const intensity = container.querySelector('[role="slider"]')!
    expect(document.getElementById(intensity.getAttribute('aria-labelledby')!)?.textContent).toBe('Ink intensity')
    expect(intensity.getAttribute('aria-valuenow')).toBe('34')
    expect(intensity.getAttribute('aria-valuemin')).toBe('0')
    expect(intensity.getAttribute('aria-valuemax')).toBe('100')
    expect(document.documentElement.style.getPropertyValue('--ink-bloom-intensity')).toBe('0.34')
    expect(container.querySelector('[aria-label="Sidebar artwork"]')?.getAttribute('aria-checked')).toBe('false')
  })

  it('offers only the bounded interface text sizes and persists the selected choice', () => {
    const update = vi.fn()
    act(() => root.render(<AppearanceSettings settings={DEFAULT_SETTINGS} onUpdate={update} />))

    const options = [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
    expect(options.map((option) => option.textContent)).toEqual(['Smaller', 'Default', 'Larger'])
    expect(options.map((option) => option.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false'])

    act(() => options[2].click())
    expect(update).toHaveBeenCalledWith({ interfaceFontScale: 115 })
  })

  it('renders Simplified Chinese, translates accessibility text, and persists a locale override', () => {
    const update = vi.fn()
    act(() => root.render(
      <I18nProvider preference="zh-CN">
        <AppearanceSettings settings={{ ...DEFAULT_SETTINGS, locale: 'zh-CN' }} onUpdate={update} />
      </I18nProvider>,
    ))

    expect(container.querySelector('h1')?.textContent).toBe('外观')
    expect(container.querySelector('[role="radiogroup"]')?.getAttribute('aria-label')).toBe('界面文本大小')
    expect(container.textContent).toContain('支持 2 种语言')
    const locale = container.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="界面语言"]')!
    const listbox = container.querySelector<HTMLElement>(`#${CSS.escape(locale.getAttribute('aria-controls')!)}`)!
    const localeOptions = [...listbox.querySelectorAll<HTMLElement>('[role="option"]')]
    expect(localeOptions.map((option) => option.textContent?.trim())).toEqual(['跟随系统', '英语', '简体中文'])
    act(() => { locale.click() })
    act(() => { localeOptions.find((option) => option.textContent?.includes('英语'))!.click() })
    expect(update).toHaveBeenCalledWith({ locale: 'en' })
  })

  it('exposes one tab stop and selects the interface size with arrow, Home, and End keys', () => {
    const update = vi.fn()
    act(() => root.render(<AppearanceSettings settings={DEFAULT_SETTINGS} onUpdate={update} />))

    const group = container.querySelector<HTMLDivElement>('[role="radiogroup"]')!
    const options = [...container.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
    expect(options.map((option) => option.tabIndex)).toEqual([-1, 0, -1])

    const press = (key: string) => {
      act(() => { group.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })) })
    }

    press('ArrowRight')
    expect(update).toHaveBeenLastCalledWith({ interfaceFontScale: 115 })
    expect(document.activeElement).toBe(options[2])

    press('ArrowLeft')
    expect(update).toHaveBeenLastCalledWith({ interfaceFontScale: 105 })
    expect(document.activeElement).toBe(options[0])

    press('Home')
    expect(update).toHaveBeenLastCalledWith({ interfaceFontScale: 105 })

    press('End')
    expect(update).toHaveBeenLastCalledWith({ interfaceFontScale: 115 })
    expect(update).toHaveBeenCalledTimes(4)
  })
})

// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '../../apps/desktop/src/lib/data'
import { GeneralSettings } from '../../apps/desktop/src/pages/settings/GeneralSettings'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('GeneralSettings background controls', () => {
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
  })

  it('describes and persists the opt-in macOS behavior', () => {
    const update = vi.fn()
    act(() => root.render(<GeneralSettings settings={DEFAULT_SETTINGS} onUpdate={update} platform="darwin" />))

    expect(container.textContent).toContain('Startup & background')
    expect(container.textContent).toContain('Keep running after closing the app window')
    expect(container.textContent).toContain('Keep scheduled work running from the menu bar until you quit the app.')
    expect(container.textContent).toContain('Launch at login')
    expect(container.textContent).toContain('Start the app in the background when you log in to this Mac.')

    const toggles = [...container.querySelectorAll<HTMLButtonElement>('[role="switch"]')]
    expect(toggles.slice(-2).map((toggle) => toggle.getAttribute('aria-checked'))).toEqual(['false', 'false'])
    act(() => toggles.at(-2)?.click())
    act(() => toggles.at(-1)?.click())
    expect(update).toHaveBeenNthCalledWith(1, { keepRunningInBackground: true })
    expect(update).toHaveBeenNthCalledWith(2, { launchAtLogin: true })
  })

  it.each(['win32', 'linux'] as const)('offers system tray settings on %s', (platform) => {
    act(() => root.render(<GeneralSettings settings={DEFAULT_SETTINGS} onUpdate={vi.fn()} platform={platform} />))
    expect(container.textContent).toContain('Startup & background')
    expect(container.textContent).toContain('system tray')
    expect(container.textContent?.includes('Launch at login')).toBe(platform === 'win32')
  })

  it('offers worktree isolation or in-place branch switching', () => {
    const update = vi.fn()
    act(() => root.render(<GeneralSettings settings={DEFAULT_SETTINGS} onUpdate={update} platform="linux" />))

    const combobox = container.querySelector<HTMLButtonElement>('[role="combobox"][aria-label="Git checkout style"]')!
    expect(combobox.textContent).toBe('Worktrees')
    const listbox = container.querySelector<HTMLElement>(`#${CSS.escape(combobox.getAttribute('aria-controls')!)}`)!
    const options = [...listbox.querySelectorAll<HTMLElement>('[role="option"]')]
    expect(options.map((option) => option.textContent?.trim())).toEqual(['Worktrees', 'Branches'])
    expect(container.textContent).toContain('separate folders')
    expect(container.textContent).toContain('same folder')

    act(() => {
      combobox.click()
    })
    act(() => {
      options[1].click()
    })
    expect(update).toHaveBeenCalledWith({ checkoutStrategy: 'branch' })
  })
})

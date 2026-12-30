// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ChatParticleBackdrop,
  ParticleRays,
  SpotlightCard,
  parseCssColorToRgb,
  readApexThemePalette,
} from '../../apps/desktop/src/components/react-bits'
import { restoreInkBloom, updateInkBloom } from '../../apps/desktop/src/lib/ink-bloom'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('React Bits StyleX integration', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    document.documentElement.dataset.theme = 'dark'
    document.documentElement.classList.remove('reduce-motion')
    document.documentElement.style.removeProperty('--apex')
    document.documentElement.style.removeProperty('--interaction-accent')
    localStorage.removeItem('apex.ink-bloom')
    restoreInkBloom()
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    document.documentElement.dataset.theme = ''
    document.documentElement.classList.remove('reduce-motion')
    document.documentElement.style.removeProperty('--apex')
    document.documentElement.style.removeProperty('--interaction-accent')
    localStorage.removeItem('apex.ink-bloom')
    restoreInkBloom()
  })

  it('parses CSS color formats into normalized RGB tuples for shaders', () => {
    expect(parseCssColorToRgb('#3b82f6')).toEqual([0x3b / 255, 0x82 / 255, 0xf6 / 255])
    expect(parseCssColorToRgb('#0f8')).toEqual([0, 1, 0x88 / 255])
    expect(parseCssColorToRgb('rgb(126, 176, 220)')).toEqual([126 / 255, 176 / 255, 220 / 255])
    expect(parseCssColorToRgb('rgba(96 80 145 / 0.5)')).toEqual([96 / 255, 80 / 255, 145 / 255])
    expect(parseCssColorToRgb('color(srgb 0.2 0.4 0.8)')).toEqual([0.2, 0.4, 0.8])
    expect(parseCssColorToRgb('not-a-color', [0.1, 0.2, 0.3])).toEqual([0.1, 0.2, 0.3])
  })

  it('resolves live Apex theme tokens and reduced-motion state', () => {
    document.documentElement.dataset.theme = 'dark'
    expect(readApexThemePalette()).toMatchObject({
      apex: '#7eb0dc',
      interactionAccent: '#b6a9df',
      isLight: false,
      reducedMotion: false,
    })

    document.documentElement.dataset.theme = 'light'
    document.documentElement.style.setProperty('--apex', '#1e5080')
    document.documentElement.style.setProperty('--interaction-accent', '#504088')
    document.documentElement.classList.add('reduce-motion')
    expect(readApexThemePalette()).toMatchObject({
      apex: '#1e5080',
      interactionAccent: '#504088',
      isLight: true,
      reducedMotion: true,
    })
  })

  it('renders ChatParticleBackdrop with live theme awareness and workspace artwork gating', async () => {
    act(() => root.render(<ChatParticleBackdrop active={false} />))

    const backdrop = () => container.querySelector<HTMLDivElement>('[data-testid="chat-particle-backdrop"]')
    expect(backdrop()).not.toBeNull()
    expect(backdrop()?.getAttribute('data-mode')).toBe('hero')
    expect(backdrop()?.getAttribute('data-backdrop-style')).toBe('particle-rays')
    expect(backdrop()?.getAttribute('data-theme-mode')).toBe('dark')
    expect(backdrop()?.querySelector('canvas')?.getAttribute('aria-hidden')).toBe('true')

    act(() => updateInkBloom({ backdropStyle: 'soft-aurora' }))
    expect(backdrop()?.getAttribute('data-backdrop-style')).toBe('soft-aurora')
    expect(backdrop()?.querySelector('canvas')).not.toBeNull()

    act(() => updateInkBloom({ backdropStyle: 'ink-only' }))
    expect(backdrop()).toBeNull()

    act(() => updateInkBloom({ backdropStyle: 'particle-rays' }))
    expect(backdrop()?.getAttribute('data-backdrop-style')).toBe('particle-rays')

    act(() => root.render(<ChatParticleBackdrop active />))
    expect(backdrop()?.getAttribute('data-mode')).toBe('ambient')

    await act(async () => {
      document.documentElement.dataset.theme = 'light'
      await Promise.resolve()
    })
    expect(backdrop()?.getAttribute('data-theme-mode')).toBe('light')

    act(() => updateInkBloom({ workspace: false }))
    expect(backdrop()).toBeNull()

    act(() => updateInkBloom({ workspace: true, intensity: 0 }))
    expect(backdrop()).toBeNull()

    act(() => updateInkBloom({ enabled: true, workspace: true, intensity: 80 }))
    expect(backdrop()).not.toBeNull()
  })

  it('mounts ParticleRays and SpotlightCard cleanly without WebGL2 and preserves semantics', () => {
    act(() =>
      root.render(
        <SpotlightCard as="article" aria-label="Anthropic">
          <ParticleRays color="#7eb0dc" particleColor="#b6a9df" />
          <p>Quota summary</p>
        </SpotlightCard>,
      ),
    )

    const article = container.querySelector('article[aria-label="Anthropic"]')
    expect(article).not.toBeNull()
    expect(article?.querySelector('canvas')?.getAttribute('aria-hidden')).toBe('true')
    expect(article?.textContent).toContain('Quota summary')
  })
})

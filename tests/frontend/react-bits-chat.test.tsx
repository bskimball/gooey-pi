// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ComposerBusyIndicator } from '../../apps/desktop/src/components/ComposerBusyIndicator'
import * as contentMotion from '../../apps/desktop/src/components/ContentMotion'
import { Transcript } from '../../apps/desktop/src/components/Transcript'
import { BlurText } from '../../apps/desktop/src/components/react-bits/BlurText'
import { BorderGlow } from '../../apps/desktop/src/components/react-bits/BorderGlow'
import { GradualBlur } from '../../apps/desktop/src/components/react-bits/GradualBlur'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

describe('React Bits chat & composer surfaces', () => {
  let root: Root
  let container: HTMLDivElement

  beforeEach(() => {
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    document.documentElement.classList.remove('reduce-motion')
    document.documentElement.removeAttribute('data-theme')
    vi.restoreAllMocks()
  })

  describe('BlurText', () => {
    it('renders plain text with zero span-splitting overhead when instant or in SSR/reduced-motion', () => {
      const html = renderToStaticMarkup(<BlurText as="h1" text="What should we work on?" />)
      expect(html).toBe('<h1>What should we work on?</h1>')

      vi.spyOn(contentMotion, 'useInstantMotion').mockReturnValue(false)
      act(() => root.render(<BlurText as="h2" text="Instant headline" instant />))
      const heading = container.querySelector('h2')
      expect(heading).not.toBeNull()
      expect(heading?.textContent).toBe('Instant headline')
      expect(heading?.querySelectorAll('span')).toHaveLength(0)
    })

    it('renders custom tag and animated word spans when motion is enabled', () => {
      vi.spyOn(contentMotion, 'useInstantMotion').mockReturnValue(false)
      act(() =>
        root.render(
          <BlurText
            as="h1"
            text="What should we work on?"
            delay={35}
            stepDuration={0.22}
            blur={6}
            distance={8}
          />,
        ),
      )

      const heading = container.querySelector('h1')
      expect(heading).not.toBeNull()
      expect(heading?.getAttribute('aria-label')).toBe('What should we work on?')
      expect(heading?.textContent).toBe('What should we work on?')
      const wordSpans = heading?.querySelectorAll('span')
      expect(wordSpans).toHaveLength(5)
      expect([...(wordSpans ?? [])].map((node) => node.textContent)).toEqual([
        'What',
        'should',
        'we',
        'work',
        'on?',
      ])
    })

    it('supports letter-by-letter animation while preserving word spacing and textContent', () => {
      vi.spyOn(contentMotion, 'useInstantMotion').mockReturnValue(false)
      act(() => root.render(<BlurText as="span" text="Hi Pi" animateBy="letters" />))

      const node = container.querySelector('span')
      expect(node?.textContent).toBe('Hi Pi')
      // 2 word wrappers + 4 character spans
      expect(node?.querySelectorAll('span')).toHaveLength(6)
    })
  })

  describe('GradualBlur', () => {
    it('renders aria-hidden progressive blur layers for top and bottom positions', () => {
      act(() => root.render(<GradualBlur position="top" height={28} strength={1} divCount={5} opacity={0.85} />))
      const topBlur = container.querySelector<HTMLElement>('[data-gradual-blur="true"]')
      expect(topBlur).not.toBeNull()
      expect(topBlur?.getAttribute('aria-hidden')).toBe('true')
      expect(topBlur?.getAttribute('data-position')).toBe('top')
      expect(topBlur?.style.height).toBe('28px')
      expect(topBlur?.children).toHaveLength(5)
      const topClassName = topBlur?.className
      const firstLayer = topBlur?.firstElementChild as HTMLElement
      expect(firstLayer.style.maskImage).toContain('to top')

      act(() => root.render(<GradualBlur position="bottom" height="3rem" divCount={4} />))
      const bottomBlur = container.querySelector<HTMLElement>('[data-gradual-blur="true"]')
      expect(bottomBlur?.getAttribute('data-position')).toBe('bottom')
      expect(bottomBlur?.style.height).toBe('3rem')
      expect(bottomBlur?.className).not.toBe(topClassName)
      expect(bottomBlur?.children).toHaveLength(4)
      const bottomFirstLayer = bottomBlur?.firstElementChild as HTMLElement
      expect(bottomFirstLayer.style.maskImage).toContain('linear-gradient(')
      expect(bottomFirstLayer.style.maskImage).not.toContain('to top')
    })
  })

  describe('BorderGlow', () => {
    it('renders an animated sweep when active with motion enabled and switches to static ring under reduced motion', () => {
      vi.spyOn(contentMotion, 'useInstantMotion').mockReturnValue(false)
      act(() =>
        root.render(
          <BorderGlow active animated>
            <span>Composer body</span>
          </BorderGlow>,
        ),
      )

      const host = container.querySelector<HTMLElement>('[data-border-glow="true"]')
      expect(host).not.toBeNull()
      expect(host?.getAttribute('data-active')).toBe('true')
      expect(host?.getAttribute('data-reduced-motion')).toBe('false')
      expect(host?.textContent).toContain('Composer body')
      expect(host?.querySelector('[data-border-glow-sweep="true"]')).not.toBeNull()
      expect(host?.querySelector('[data-border-glow-static="true"]')).toBeNull()

      vi.spyOn(contentMotion, 'useInstantMotion').mockReturnValue(true)
      act(() =>
        root.render(
          <BorderGlow active animated>
            <span>Composer body</span>
          </BorderGlow>,
        ),
      )

      expect(host?.getAttribute('data-reduced-motion')).toBe('true')
      expect(host?.querySelector('[data-border-glow-sweep="true"]')).toBeNull()
      expect(host?.querySelector('[data-border-glow-static="true"]')).not.toBeNull()
    })

    it('renders overlay halo only while active and stays aria-hidden', async () => {
      vi.spyOn(contentMotion, 'useInstantMotion').mockReturnValue(false)
      act(() => root.render(<BorderGlow overlay active={false} />))
      expect(container.querySelector('[data-border-glow="true"]')).toBeNull()

      act(() => root.render(<BorderGlow overlay active animated />))
      const overlay = container.querySelector<HTMLElement>('[data-border-glow="true"]')
      expect(overlay).not.toBeNull()
      expect(overlay?.getAttribute('aria-hidden')).toBe('true')
      const sweep = overlay?.querySelector<HTMLElement>('[data-border-glow-sweep="true"]')
      expect(sweep).not.toBeNull()
      // Light theme default resolves --apex (#2d6595) to 0-255 RGB channels.
      expect(sweep?.style.backgroundImage).toContain('rgba(45, 101, 149,')

      await act(async () => {
        document.documentElement.dataset.theme = 'dark'
        await Promise.resolve()
        root.render(<BorderGlow overlay active instant />)
      })
      expect(overlay?.getAttribute('data-reduced-motion')).toBe('true')
      expect(overlay?.querySelector('[data-border-glow-sweep="true"]')).toBeNull()
      const staticRing = overlay?.querySelector<HTMLElement>('[data-border-glow-static="true"]')
      expect(staticRing).not.toBeNull()
      expect(staticRing?.style.backgroundImage).toContain('rgba(126, 176, 220,')
      await act(async () => {
        document.documentElement.dataset.theme = ''
        await Promise.resolve()
      })
    })
  })

  describe('surface integrations', () => {
    it('renders BlurText on empty Transcript and GradualBlur only when messages exist', () => {
      const git = { isRepo: false, files: [] }
      const noop = () => undefined

      const emptyHtml = renderToStaticMarkup(
        <Transcript messages={[]} git={git} onOpenChanges={noop} onSuggestion={noop} />,
      )
      const emptyDoc = new DOMParser().parseFromString(emptyHtml, 'text/html')
      expect(emptyDoc.querySelector('.session-welcome h1')?.textContent).toBe('What should we work on?')
      expect(emptyDoc.querySelector('[data-gradual-blur="true"]')).toBeNull()

      const filledHtml = renderToStaticMarkup(
        <Transcript
          messages={[{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Hello' }] }]}
          git={git}
          onOpenChanges={noop}
          onSuggestion={noop}
        />,
      )
      const filledDoc = new DOMParser().parseFromString(filledHtml, 'text/html')
      const blur = filledDoc.querySelector('[data-gradual-blur="true"]')
      expect(blur).not.toBeNull()
      expect(blur?.getAttribute('aria-hidden')).toBe('true')
      expect(blur?.getAttribute('data-position')).toBe('top')
    })

    it('renders ComposerBusyIndicator with BorderGlow halo when active and respects instant', () => {
      vi.spyOn(contentMotion, 'useInstantMotion').mockReturnValue(false)
      act(() => root.render(<ComposerBusyIndicator busy={false} admitting={false} instant={false} />))
      expect(container.querySelector('[data-border-glow="true"]')).toBeNull()

      act(() => root.render(<ComposerBusyIndicator busy admitting={false} instant={false} />))
      expect(container.querySelector('[data-border-glow="true"]')).not.toBeNull()
      expect(container.querySelector('[data-border-glow-sweep="true"]')).not.toBeNull()

      act(() => root.render(<ComposerBusyIndicator busy admitting={false} instant />))
      expect(container.querySelector('[data-border-glow="true"]')?.getAttribute('data-reduced-motion')).toBe('true')
      expect(container.querySelector('[data-border-glow-static="true"]')).not.toBeNull()
      expect(container.querySelector('[data-border-glow-sweep="true"]')).toBeNull()
    })
  })
})

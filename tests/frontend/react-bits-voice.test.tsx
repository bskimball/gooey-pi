// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SignalOrb } from '@/components/react-bits/SignalOrb'
import { VoicePill } from '@/components/react-bits/VoicePill'
import { DictationLevels } from '@/components/ComposerDictation'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

describe('voice visuals', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    document.documentElement.classList.remove('reduce-motion')
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('renders every orb state with a styled fallback without opening a canvas context in jsdom', () => {
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    for (const state of ['idle', 'listening', 'thinking', 'speaking', 'muted', 'error'] as const) {
      act(() => root.render(<SignalOrb state={state} size={72} level={0.5} reducedMotion />))
      const orb = container.querySelector('canvas')!
      expect(orb.dataset.state).toBe(state)
      expect(orb.dataset.reducedMotion).toBe('true')
      expect(orb.style.width).toBe('72px')
      expect(orb.className).toBeTruthy()
      expect(orb.getAttribute('aria-hidden')).toBe('true')
    }
    expect(getContext).not.toHaveBeenCalled()
  })

  it('keeps time across level changes and releases the subscription and clock on stop', () => {
    vi.useFakeTimers()
    const stop = vi.fn()
    const observeLevel = vi.fn((_listener: (level: number) => void) => stop)
    act(() => root.render(<DictationLevels observeLevel={observeLevel} instant />))
    expect(container.querySelector('time')?.textContent).toBe('0:00')
    const bars = container.querySelectorAll<HTMLElement>('[aria-hidden="true"] > span')
    expect(bars).toHaveLength(12)
    act(() => { vi.advanceTimersByTime(59000) })
    expect(container.querySelector('time')?.textContent).toBe('0:59')
    act(() => observeLevel.mock.calls[0]![0](0.75))
    expect([...bars].filter(bar => bar.style.opacity === '1')).toHaveLength(9)
    expect([...bars].every(bar => !bar.style.transform)).toBe(true)
    act(() => { vi.advanceTimersByTime(1000) })
    expect(container.querySelector('time')?.textContent).toBe('1:00')
    expect(observeLevel).toHaveBeenCalledOnce()
    act(() => root.render(null))
    expect(stop).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('switches live bars to stationary fill when Apex reduces motion', async () => {
    const observeLevel = vi.fn((_listener: (level: number) => void) => undefined)
    act(() => root.render(<VoicePill observeLevel={observeLevel} instant={false} />))
    act(() => observeLevel.mock.calls[0]![0](1))
    const last = container.querySelectorAll<HTMLElement>('[aria-hidden="true"] > span')[11]!
    expect(last.style.transform).toBe('scaleY(1)')
    await act(async () => { document.documentElement.classList.add('reduce-motion') })
    expect(last.style.transform).toBe('')
    expect(last.style.opacity).toBe('1')
    expect(observeLevel).toHaveBeenCalledOnce()
  })

  it('honors the system motion preference even when the caller requests animation', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
    act(() => root.render(<VoicePill observeLevel={() => undefined} instant={false} />))
    const first = container.querySelector<HTMLElement>('[aria-hidden="true"] > span')!
    expect(first.style.transform).toBe('')
    expect(first.style.opacity).toBe('0.3')
  })
})

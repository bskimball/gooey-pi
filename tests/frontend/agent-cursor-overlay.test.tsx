// @vitest-environment jsdom

import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentCursorOverlay } from '../../apps/desktop/src/components/AgentBrowserLayer'
import type { StampedPointerEvent } from '../../apps/desktop/src/hooks/useAgentBrowserTabs'

const click: StampedPointerEvent = {
  seq: 1,
  sessionFile: 'session.jsonl',
  tabId: 'preview',
  from: { x: 240, y: 90 },
  to: { x: 34, y: 48 },
  action: 'click',
  durationMs: 220,
}

const animations: { target: Element; frames: Keyframe[]; timing: KeyframeAnimationOptions; cancel: ReturnType<typeof vi.fn> }[] = []
let host: HTMLDivElement
let root: Root

function render(pointerEvent: StampedPointerEvent | null) {
  flushSync(() => root.render(<AgentCursorOverlay pointerEvent={pointerEvent} />))
}

beforeEach(() => {
  vi.useFakeTimers()
  host = document.createElement('div')
  root = createRoot(host)
  Object.defineProperty(Element.prototype, 'animate', {
    configurable: true,
    value(this: Element, frames: Keyframe[], timing: KeyframeAnimationOptions) {
      const animation = { target: this, frames, timing, cancel: vi.fn() }
      animations.push(animation)
      return animation
    },
  })
  render(null)
})

afterEach(() => {
  root.unmount()
  animations.length = 0
  Reflect.deleteProperty(Element.prototype, 'animate')
  document.documentElement.classList.remove('reduce-motion')
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('AgentCursorOverlay', () => {
  it('keeps the short dash at the arrow tip and starts the ring at arrival', () => {
    render(click)
    const [cursor, trail, ring] = animations
    expect(cursor.frames).toEqual([{ transform: 'translate(240px, 90px)' }, { transform: 'translate(34px, 48px)' }])
    expect(cursor.timing.duration).toBe(220)
    expect(cursor.timing.fill).toBeUndefined()
    expect(trail.target.getAttribute('pathLength')).toBe('100')
    expect(['x1', 'y1', 'x2', 'y2'].map((name) => trail.target.getAttribute(name))).toEqual(['240', '90', '34', '48'])
    expect(trail.frames.map((frame) => frame.strokeDashoffset)).toEqual([16, -84, -100])
    expect(trail.frames[0].easing).toBe(cursor.timing.easing)
    expect(trail.timing.duration).toBe(364)
    expect(trail.frames[1].offset).toBeCloseTo(220 / 364)
    expect(ring.target).toBe(host.querySelector('.agent-cursor-ripple'))
    expect(ring.target).toMatchObject({ style: { left: '34px', top: '48px' } })
    expect(ring.timing).toEqual({ duration: 252, delay: 220 })
    expect(ring.frames).toEqual([
      { transform: 'translate(-50%, -50%) scale(.56)', opacity: 0.9 },
      { transform: 'translate(-50%, -50%) scale(.65)', opacity: 0 },
    ])
  })

  it.each(['app', 'system'])('skips travel under %s reduced motion without advancing the click', (preference) => {
    if (preference === 'app') document.documentElement.classList.add('reduce-motion')
    else vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' }))
    render(click)
    expect(host.querySelector('.agent-cursor')).toMatchObject({ style: { transform: 'translate(34px, 48px)' } })
    expect(host.querySelector('line')).toBeNull()
    expect(animations).toHaveLength(1)
    const [ring] = animations
    expect(ring.timing.delay).toBe(220)
    expect(ring.frames[0].transform).toBe(ring.frames[1].transform)
    expect(ring.frames.map((frame) => frame.opacity)).toEqual([0.9, 0])
  })

  it('stops travel on a preference change without replaying the event', () => {
    render(click)
    document.documentElement.classList.add('reduce-motion')
    render({ ...click })
    const [cursor, trail, ring] = animations
    expect(cursor.cancel).toHaveBeenCalledOnce()
    expect(trail.cancel).toHaveBeenCalledOnce()
    expect(ring.cancel).not.toHaveBeenCalled()
    expect(host.querySelector('line')).toBeNull()
    document.documentElement.classList.remove('reduce-motion')
    render({ ...click })
    expect(animations).toHaveLength(3)
  })

  it('cancels superseded effects and clears the idle timer when the event disappears', () => {
    render(click)
    render({ ...click, seq: 2, action: 'move' })
    for (const animation of animations.slice(0, 3)) expect(animation.cancel).toHaveBeenCalledOnce()
    expect(host.querySelector('.agent-cursor-ripple')).toBeNull()
    expect(animations).toHaveLength(5)
    render(null)
    for (const animation of animations.slice(3)) expect(animation.cancel).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    expect(host.childElementCount).toBe(0)
  })

  it('restarts the idle timeout for repeated in-place clicks without a persistent opacity animation', () => {
    const first = { ...click, from: null, durationMs: 0 }
    render(first)
    const cursor = host.querySelector('.agent-cursor')!
    const activeClass = cursor.className
    expect(animations).toHaveLength(1)
    expect(animations[0].timing.delay).toBe(0)
    flushSync(() => vi.advanceTimersByTime(3000))
    render({ ...first, seq: 2 })
    expect(animations).toHaveLength(2)
    flushSync(() => vi.advanceTimersByTime(3499))
    expect(cursor.className).toBe(activeClass)
    flushSync(() => vi.advanceTimersByTime(1))
    expect(cursor.className).not.toBe(activeClass)
    render({ ...first, seq: 3 })
    expect(cursor.className).toBe(activeClass)
  })
})

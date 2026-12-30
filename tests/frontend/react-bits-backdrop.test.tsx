// @vitest-environment jsdom
import { act } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CountUp } from '../../apps/desktop/src/components/react-bits/CountUp'
import { SoftAurora } from '../../apps/desktop/src/components/react-bits/SoftAurora'
import { DEFAULT_SETTINGS } from '../../apps/desktop/src/lib/data'
import { I18nProvider } from '../../apps/desktop/src/lib/i18n'
import { restoreInkBloom, updateInkBloom, useInkBloom } from '../../apps/desktop/src/lib/ink-bloom'
import { AppearanceSettings } from '../../apps/desktop/src/pages/settings/AppearanceSettings'

let container: HTMLDivElement
let root: Root
const key = 'apex.ink-bloom'

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  flushSync(() => root.unmount())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  container.remove()
  document.documentElement.classList.remove('reduce-motion')
  localStorage.removeItem(key)
  restoreInkBloom()
})

it('paints once when static, pauses offscreen and rebuilds after context loss', () => {
  const gl = {
    createProgram: vi.fn(() => ({})), createShader: () => ({}), shaderSource: vi.fn(), compileShader: vi.fn(),
    attachShader: vi.fn(), deleteShader: vi.fn(), linkProgram: vi.fn(), getProgramParameter: () => true,
    useProgram: vi.fn(), getUniformLocation: vi.fn(), uniform1f: vi.fn(), uniform3fv: vi.fn(), viewport: vi.fn(),
    isContextLost: () => false, drawArrays: vi.fn(), deleteProgram: vi.fn(),
  }
  vi.stubGlobal('WebGL2RenderingContext', class {})
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(gl as unknown as WebGL2RenderingContext)
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(800)
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(450)
  const frame = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(7)
  const cancel = vi.spyOn(window, 'cancelAnimationFrame')
  let resize!: () => void
  let intersect!: (entries: { isIntersecting: boolean }[]) => void
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: typeof resize) { resize = callback }
    observe() {}
    disconnect() {}
  })
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: typeof intersect) { intersect = callback }
    observe() {}
    disconnect() {}
  })
  act(() => root.render(<SoftAurora reducedMotion />))
  resize()
  expect(gl.drawArrays).toHaveBeenCalledTimes(1)
  expect(frame).not.toHaveBeenCalled()
  act(() => root.render(<SoftAurora />))
  expect(frame).toHaveBeenCalledTimes(1)
  intersect([{ isIntersecting: false }])
  expect(cancel).toHaveBeenCalledWith(7)
  intersect([{ isIntersecting: true }])
  expect(frame).toHaveBeenCalledTimes(2)
  const canvas = container.querySelector('canvas')!
  const lost = new Event('webglcontextlost', { cancelable: true })
  canvas.dispatchEvent(lost)
  expect(lost.defaultPrevented).toBe(true)
  canvas.dispatchEvent(new Event('webglcontextrestored'))
  expect(gl.createProgram).toHaveBeenCalledTimes(2)
  expect(frame).toHaveBeenCalledTimes(3)
  act(() => root.render(null))
  expect(gl.deleteProgram).toHaveBeenCalledTimes(1)
})

it('mounts silently without requesting an unsupported canvas context', () => {
  const warn = vi.spyOn(console, 'warn')
  const error = vi.spyOn(console, 'error')
  const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
  act(() => root.render(<SoftAurora />))
  expect(container.querySelector('canvas')?.getAttribute('aria-hidden')).toBe('true')
  expect(context).not.toHaveBeenCalled()
  expect(warn).not.toHaveBeenCalled()
  expect(error).not.toHaveBeenCalled()
})

it.each(['instant', 'class', 'system'])('formats immediately without scheduling animation for %s motion', (mode) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
  if (mode === 'class') document.documentElement.classList.add('reduce-motion')
  if (mode === 'system') vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('prefers-reduced-motion') }))
  const frame = vi.spyOn(window, 'requestAnimationFrame')
  const timer = vi.spyOn(window, 'setTimeout')
  for (const value of [21, 34]) {
    flushSync(() => root.render(<CountUp value={value} instant={mode === 'instant'} format={(n) => `${n} tokens`} />))
    expect(container.textContent).toBe(`${value} tokens`)
  }
  expect(frame).not.toHaveBeenCalled()
  expect(timer).not.toHaveBeenCalled()
})

function Preference() {
  return <span>{useInkBloom().backdropStyle}</span>
}

it.each([undefined, 'unknown', null])('defaults legacy or invalid style %s without losing other settings', (backdropStyle) => {
  const saved = { enabled: false, sidebar: false, inspector: false, workspace: false, intensity: 32 }
  localStorage.setItem(key, JSON.stringify({ ...saved, backdropStyle }))
  restoreInkBloom()
  act(() => root.render(<Preference />))
  expect(container.textContent).toBe('particle-rays')
  act(() => updateInkBloom({ backdropStyle: 'soft-aurora' }))
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ ...saved, backdropStyle: 'soft-aurora' })
  act(() => restoreInkBloom())
  expect(container.textContent).toBe('soft-aurora')
})

it('migrates legacy ink-only backdrop preference to none', () => {
  localStorage.setItem(key, JSON.stringify({ enabled: true, backdropStyle: 'ink-only' }))
  restoreInkBloom()
  act(() => root.render(<Preference />))
  expect(container.textContent).toBe('none')
})

it.each([
  ['en', 'Chat backdrop style', ['Particle rays', 'Soft aurora', 'None']],
  ['zh-CN', '聊天背景样式', ['粒子光线', '柔和极光', '无']],
] as const)('selects and persists the %s chat backdrop independently of ink bloom artwork', (locale, label, labels) => {
  act(() => root.render(
    <I18nProvider preference={locale}>
      <AppearanceSettings settings={{ ...DEFAULT_SETTINGS, locale }} onUpdate={vi.fn()} />
    </I18nProvider>,
  ))
  const selector = () => container.querySelector<HTMLElement>(`[role="combobox"][aria-label="${label}"]`)
  const trigger = selector()!
  const controlRoot = trigger.closest('.select-control')
  expect(controlRoot?.classList.contains('select-control--full-width')).toBe(true)
  expect(controlRoot?.classList.contains('select-control--compact')).toBe(false)
  const listbox = document.getElementById(trigger.getAttribute('aria-controls')!)!
  const options = [...listbox.querySelectorAll<HTMLElement>('[role="option"]')]
  expect(options.map((option) => option.textContent?.trim())).toEqual(labels)
  act(() => trigger.click())
  act(() => options[2].click())
  expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({ backdropStyle: 'none' })
  act(() => updateInkBloom({ workspace: false }))
  expect(selector()).not.toBeNull()
  act(() => updateInkBloom({ workspace: true, enabled: false }))
  expect(selector()).not.toBeNull()
  expect(selector()?.textContent).toContain(labels[2])
})

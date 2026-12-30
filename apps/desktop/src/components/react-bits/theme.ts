import { useEffect, useState } from 'react'

export interface ApexThemePalette {
  /** Resolved `--apex` brand blue from the active light/dark theme. */
  apex: string
  /** Resolved `--interaction-accent` secondary brand color from the active theme. */
  interactionAccent: string
  /** Resolved `--accent` color from the active theme. */
  accent: string
  /** Resolved `--canvas` surface color from the active theme. */
  canvas: string
  /** Whether the active theme is light mode (`data-theme !== 'dark'`). */
  isLight: boolean
  /** Whether Apex or the OS prefers reduced motion. */
  reducedMotion: boolean
}

const DARK_FALLBACK = {
  apex: '#7eb0dc',
  interactionAccent: '#b6a9df',
  accent: '#7eb0dc',
  canvas: '#080c15',
} as const

const LIGHT_FALLBACK = {
  apex: '#2d6595',
  interactionAccent: '#605091',
  accent: '#2d6595',
  canvas: '#f8fafc',
} as const

const DEFAULT_RGB: readonly [number, number, number] = [126 / 255, 176 / 255, 220 / 255]

function clampUnit(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0
}

/**
 * Parses hex (`#rgb`, `#rrggbb`, `#rrggbbaa`), `rgb(...)`, `rgba(...)`, or
 * `color(srgb r g b)` strings into normalized `[0..1]` RGB tuples for WebGL shaders.
 */
export function parseCssColorToRgb(
  input: string,
  fallback: readonly [number, number, number] = DEFAULT_RGB,
): [number, number, number] {
  const value = input.trim()
  if (!value) return [fallback[0], fallback[1], fallback[2]]

  if (value.startsWith('#')) {
    const raw = value.slice(1)
    if (/^[0-9a-f]{3,4}$/i.test(raw)) {
      const r = parseInt(raw[0] + raw[0], 16) / 255
      const g = parseInt(raw[1] + raw[1], 16) / 255
      const b = parseInt(raw[2] + raw[2], 16) / 255
      return [r, g, b]
    }
    if (/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(raw)) {
      const r = parseInt(raw.slice(0, 2), 16) / 255
      const g = parseInt(raw.slice(2, 4), 16) / 255
      const b = parseInt(raw.slice(4, 6), 16) / 255
      return [r, g, b]
    }
  }

  const rgbMatch = value.match(/^rgba?\(\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)\s*[,\s]\s*([0-9.]+%?)/i)
  if (rgbMatch) {
    const parseChannel = (channel: string) =>
      channel.endsWith('%') ? clampUnit(parseFloat(channel) / 100) : clampUnit(parseFloat(channel) / 255)
    return [parseChannel(rgbMatch[1]), parseChannel(rgbMatch[2]), parseChannel(rgbMatch[3])]
  }

  const srgbMatch = value.match(/^color\(\s*srgb\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)/i)
  if (srgbMatch) {
    return [clampUnit(parseFloat(srgbMatch[1])), clampUnit(parseFloat(srgbMatch[2])), clampUnit(parseFloat(srgbMatch[3]))]
  }

  return [fallback[0], fallback[1], fallback[2]]
}

export function prefersApexReducedMotion(): boolean {
  if (typeof document !== 'undefined' && document.documentElement.classList.contains('reduce-motion')) {
    return true
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  }
  return false
}

export function readApexThemePalette(): ApexThemePalette {
  if (typeof document === 'undefined') {
    return { ...DARK_FALLBACK, isLight: false, reducedMotion: false }
  }
  const root = document.documentElement
  const isLight = root.dataset.theme !== 'dark'
  const fallback = isLight ? LIGHT_FALLBACK : DARK_FALLBACK
  const computed = typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
    ? window.getComputedStyle(root)
    : null
  const token = (name: string, defaultValue: string) => {
    const resolved = computed?.getPropertyValue(name).trim()
    return resolved || defaultValue
  }

  return {
    apex: token('--apex', fallback.apex),
    interactionAccent: token('--interaction-accent', fallback.interactionAccent),
    accent: token('--accent', fallback.accent),
    canvas: token('--canvas', fallback.canvas),
    isLight,
    reducedMotion: prefersApexReducedMotion(),
  }
}

function samePalette(a: ApexThemePalette, b: ApexThemePalette): boolean {
  return (
    a.apex === b.apex &&
    a.interactionAccent === b.interactionAccent &&
    a.accent === b.accent &&
    a.canvas === b.canvas &&
    a.isLight === b.isLight &&
    a.reducedMotion === b.reducedMotion
  )
}

/**
 * Subscribes to Apex's live CSS theme tokens (`--apex`, `--interaction-accent`, etc.),
 * light/dark mode (`data-theme`), and reduced-motion preferences.
 */
export function useApexThemePalette(): ApexThemePalette {
  const [palette, setPalette] = useState<ApexThemePalette>(readApexThemePalette)

  useEffect(() => {
    const sync = () => {
      const next = readApexThemePalette()
      setPalette((current) => (samePalette(current, next) ? current : next))
    }

    sync()

    const observer = typeof MutationObserver !== 'undefined'
      ? new MutationObserver(sync)
      : null
    observer?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class', 'style'],
    })

    const motionQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null
    motionQuery?.addEventListener('change', sync)

    return () => {
      observer?.disconnect()
      motionQuery?.removeEventListener('change', sync)
    }
  }, [])

  return palette
}

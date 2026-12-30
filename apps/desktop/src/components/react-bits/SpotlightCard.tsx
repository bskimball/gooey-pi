// Adapted from React Bits SpotlightCard (https://reactbits.dev/components/spotlight-card)
// and integrated with StyleX and Apex's theme + reduced-motion contracts.
import * as stylex from '@stylexjs/stylex'
import { useEffect, useRef, type HTMLAttributes, type ReactNode } from 'react'
import { prefersApexReducedMotion, useApexThemePalette } from './theme'

const NOISE =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/%3E%3CfeColorMatrix type='saturate' values='0'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E\")"

const styles = stylex.create({
  root: {
    position: 'relative',
    isolation: 'isolate',
    overflow: 'hidden',
    borderRadius: 'var(--radius-lg)',
    backgroundColor: 'var(--surface-raised)',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'var(--border)',
  },
  layer: {
    position: 'absolute',
    inset: 0,
    borderRadius: 'inherit',
    pointerEvents: 'none',
  },
  light: {
    zIndex: -1,
    opacity: 0,
  },
  grain: {
    zIndex: -1,
    opacity: 0,
    backgroundImage: NOISE,
    backgroundSize: '160px 160px',
    mixBlendMode: 'overlay',
  },
  edge: {
    zIndex: 1,
    padding: 1,
    opacity: 0,
    maskImage: 'linear-gradient(#000 0 0), linear-gradient(#000 0 0)',
    maskClip: 'content-box, border-box',
    maskOrigin: 'content-box, border-box',
    maskComposite: 'exclude',
  },
})

export type SpotlightShape = 'circle' | 'beam'

export interface SpotlightCardProps extends HTMLAttributes<HTMLElement> {
  as?: 'div' | 'article' | 'section'
  children?: ReactNode
  xstyle?: stylex.StyleXStyles
  /** Spotlight tint color. Defaults to Apex's `--apex` theme token. */
  spotlightColor?: string
  intensity?: number
  spotlightSize?: number
  softness?: number
  shape?: SpotlightShape
  borderGlow?: number
  proximity?: number
  smoothing?: number
  ambient?: boolean
  flare?: boolean
  grain?: number
}

interface Settings {
  shape: SpotlightShape
  fill: string
  edge: string
  size: number
  intensity: number
  borderGlow: number
  proximity: number
  smoothing: number
  ambient: boolean
  flare: boolean
  grain: number
  reducedMotion: boolean
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

const falloff = (color: string, softness: number) => {
  const soft = clamp(softness, 0, 1)
  const core = (1 - soft) ** 1.5 * 0.85
  const stop = (alpha: number, at: number) =>
    `color-mix(in srgb, ${color} ${(alpha * 100).toFixed(2)}%, transparent) ${(at * 100).toFixed(2)}%`
  const list = [stop(1, 0)]
  for (let i = 0; i <= 14; i++) {
    const t = core + ((1 - core) * i) / 14
    const g = (t - core) / (1 - core)
    const smooth = 1 - g * g * (3 - 2 * g)
    const glow = Math.exp(-4.6 * g * g) * (1 - g ** 6)
    list.push(stop(smooth + (glow - smooth) * soft, t))
  }
  return list.join(', ')
}

export function SpotlightCard({
  as = 'div',
  children,
  xstyle,
  className,
  style,
  spotlightColor = 'var(--apex)',
  intensity = 0.14,
  spotlightSize = 240,
  softness = 0.72,
  shape = 'circle',
  borderGlow = 0.55,
  proximity = 72,
  smoothing = 0.28,
  ambient = false,
  flare = false,
  grain = 0,
  ...rest
}: SpotlightCardProps) {
  const palette = useApexThemePalette()
  const rootRef = useRef<HTMLDivElement>(null)
  const lightRef = useRef<HTMLSpanElement>(null)
  const grainRef = useRef<HTMLSpanElement>(null)
  const edgeRef = useRef<HTMLSpanElement>(null)
  const wakeRef = useRef<(() => void) | null>(null)

  const fillScale = palette.isLight ? 0.55 : 1
  const edgeScale = palette.isLight ? 0.65 : 1
  const settings: Settings = {
    shape,
    fill: falloff(spotlightColor, softness),
    edge: falloff(spotlightColor, 1),
    size: Math.max(20, spotlightSize),
    intensity: clamp(intensity, 0, 1) * fillScale,
    borderGlow: clamp(borderGlow, 0, 1) * edgeScale,
    proximity: Math.max(0, proximity),
    smoothing: clamp(smoothing, 0, 1),
    ambient,
    flare,
    grain: clamp(grain, 0, 1),
    reducedMotion: palette.reducedMotion,
  }
  const settingsRef = useRef(settings)
  settingsRef.current = settings

  useEffect(() => {
    wakeRef.current?.()
  })

  useEffect(() => {
    const root = rootRef.current
    const light = lightRef.current
    const noise = grainRef.current
    const edge = edgeRef.current
    if (!root || !light || !noise || !edge) return undefined

    const state = { x: 0, y: 0, presence: 0, flare: 0, time: Math.random() * 60, pressed: false, visible: true }
    const pointer = { x: 0, y: 0, active: false }
    const drawn = { light: '', edge: '', noise: '' }
    let focus: Element | null = null
    let raf = 0
    let last = 0
    let alive = true

    const gradient = (s: Settings, size: number, x: number, y: number, stops: string) => {
      if (s.shape === 'beam') {
        const reach = Math.max(size * 0.6, y + size * 0.55)
        return `radial-gradient(${(size * 0.55).toFixed(1)}px ${reach.toFixed(1)}px at ${x.toFixed(1)}px 0px, ${stops})`
      }
      return `radial-gradient(circle ${size.toFixed(1)}px at ${x.toFixed(1)}px ${y.toFixed(1)}px, ${stops})`
    }

    const paint = (s: Settings) => {
      const size = s.size * (1 + 0.2 * state.flare)
      const boost = 1 + 0.7 * state.flare
      const fill = gradient(s, size, state.x, state.y, s.fill)
      const rim = gradient(s, size * 0.6, state.x, s.shape === 'beam' ? 0 : state.y, s.edge)
      if (fill !== drawn.light) {
        drawn.light = fill
        light.style.background = fill
      }
      if (rim !== drawn.edge) {
        drawn.edge = rim
        edge.style.background = rim
      }
      light.style.opacity = String(Math.min(1, state.presence * s.intensity * boost))
      edge.style.opacity = String(Math.min(1, state.presence * s.borderGlow * boost))
      const grainy = s.grain > 0 ? gradient(s, size, state.x, state.y, '#000 0%, transparent 100%') : 'none'
      if (grainy !== drawn.noise) {
        drawn.noise = grainy
        noise.style.maskImage = grainy
      }
      noise.style.opacity = String(state.presence * s.grain)
    }

    const tick = (now: number) => {
      raf = 0
      if (!alive) return
      const s = settingsRef.current
      const reduce = s.reducedMotion || prefersApexReducedMotion()
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000))
      last = now
      const rect = root.getBoundingClientRect()
      let tx = state.x
      let ty = state.y
      let target = 0
      if (focus && root.contains(focus)) {
        const box = focus.getBoundingClientRect()
        tx = box.left + box.width / 2 - rect.left
        ty = box.top + box.height / 2 - rect.top
        target = 1
      } else if (pointer.active) {
        tx = pointer.x - rect.left
        ty = pointer.y - rect.top
        const gap = Math.hypot(Math.max(0, -tx, tx - rect.width), Math.max(0, -ty, ty - rect.height))
        if (gap === 0) target = 1
        else if (s.proximity > 0) target = Math.max(0, 1 - gap / s.proximity) ** 2
      }
      if (target < 0.6 && s.ambient && state.visible) {
        if (!reduce) state.time += dt
        const drift = 0.6 - target
        tx += (rect.width * (0.5 + 0.34 * Math.sin(state.time * 0.43)) - tx) * (drift / 0.6)
        ty += (rect.height * (0.5 + 0.3 * Math.sin(state.time * 0.61 + 1.3)) - ty) * (drift / 0.6)
        target = 0.6
      }
      if (state.presence < 0.02 && target > 0 && !s.ambient) {
        state.x = tx
        state.y = ty
      }
      const follow = reduce || s.smoothing === 0 ? 1 : 1 - Math.exp(-dt / (0.015 + s.smoothing * 0.22))
      state.x += (tx - state.x) * follow
      state.y += (ty - state.y) * follow
      const fade = reduce ? 1 : 1 - Math.exp(-dt / (target > state.presence ? 0.1 : 0.32))
      state.presence += (target - state.presence) * fade
      if (Math.abs(target - state.presence) < 0.002) state.presence = target
      const press = state.pressed && s.flare && !reduce ? 1 : 0
      state.flare += (press - state.flare) * (1 - Math.exp(-dt / (press ? 0.05 : 0.28)))
      if (Math.abs(press - state.flare) < 0.002) state.flare = press
      paint(s)
      const moving = Math.abs(tx - state.x) > 0.1 || Math.abs(ty - state.y) > 0.1
      const settled = !moving && state.presence === target && state.flare === press
      if (!settled || (s.ambient && state.visible && !reduce)) raf = requestAnimationFrame(tick)
    }

    const wake = () => {
      if (raf || !alive) return
      last = performance.now()
      raf = requestAnimationFrame(tick)
    }
    wakeRef.current = wake

    const onMove = (event: PointerEvent) => {
      pointer.x = event.clientX
      pointer.y = event.clientY
      pointer.active = true
      if (state.presence > 0 || settingsRef.current.proximity > 0 || root.contains(event.target as Node | null)) wake()
    }
    const onOut = (event: PointerEvent) => {
      if (event.relatedTarget) return
      pointer.active = false
      wake()
    }
    const onDown = (event: PointerEvent) => {
      pointer.x = event.clientX
      pointer.y = event.clientY
      pointer.active = true
      state.pressed = true
      wake()
    }
    const onUp = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') pointer.active = false
      if (!state.pressed && event.pointerType === 'mouse') return
      state.pressed = false
      wake()
    }
    const onFocusIn = (event: FocusEvent) => {
      if (!(event.target instanceof Element) || !event.target.matches(':focus-visible')) return
      focus = event.target
      wake()
    }
    const onFocusOut = (event: FocusEvent) => {
      if (root.contains(event.relatedTarget as Node | null)) return
      focus = null
      wake()
    }
    const onScroll = () => {
      if (pointer.active || state.presence > 0) wake()
    }

    const observer = typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver((entries) => {
          state.visible = entries.some((entry) => entry.isIntersecting)
          if (state.visible) wake()
        })
      : null
    observer?.observe(root)

    const controller = new AbortController()
    const { signal } = controller
    window.addEventListener('pointermove', onMove, { signal })
    window.addEventListener('pointerup', onUp, { signal })
    window.addEventListener('pointercancel', onUp, { signal })
    window.addEventListener('scroll', onScroll, { capture: true, passive: true, signal })
    document.addEventListener('pointerout', onOut, { signal })
    root.addEventListener('pointerdown', onDown, { signal })
    root.addEventListener('focusin', onFocusIn, { signal })
    root.addEventListener('focusout', onFocusOut, { signal })
    wake()

    return () => {
      alive = false
      cancelAnimationFrame(raf)
      observer?.disconnect()
      controller.abort()
      wakeRef.current = null
    }
  }, [])

  const sx = stylex.props(styles.root, xstyle)
  const mergedClassName = [sx.className, className].filter(Boolean).join(' ')
  const mergedStyle = sx.style || style ? { ...sx.style, ...style } : undefined
  const Tag = as

  return (
    <Tag ref={rootRef as never} className={mergedClassName} style={mergedStyle} {...rest}>
      <span ref={lightRef} {...stylex.props(styles.layer, styles.light)} aria-hidden="true" />
      <span ref={grainRef} {...stylex.props(styles.layer, styles.grain)} aria-hidden="true" />
      {children}
      <span ref={edgeRef} {...stylex.props(styles.layer, styles.edge)} aria-hidden="true" />
    </Tag>
  )
}

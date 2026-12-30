import * as stylex from '@stylexjs/stylex'
import { useCallback, useMemo, useRef, type CSSProperties, type PointerEvent, type ReactNode } from 'react'
import { useInstantMotion } from '@/components/ContentMotion'
import { parseCssColorToRgb, useApexThemePalette } from './theme'

const sweepSpin = stylex.keyframes({
  from: { transform: 'translate(-50%, -50%) rotate(0deg)' },
  to: { transform: 'translate(-50%, -50%) rotate(360deg)' },
})

const styles = stylex.create({
  card: {
    position: 'relative',
    isolation: 'isolate',
    overflow: 'visible',
  },
  overlayHost: {
    position: 'absolute',
    inset: -1,
    borderRadius: 'inherit',
    pointerEvents: 'none',
    overflow: 'visible',
    zIndex: 0,
  },
  ringMask: {
    position: 'absolute',
    inset: 0,
    borderRadius: 'inherit',
    padding: 1,
    overflow: 'hidden',
    pointerEvents: 'none',
    maskImage: 'linear-gradient(#000 0 0), linear-gradient(#000 0 0)',
    maskClip: 'content-box, border-box',
    maskComposite: 'exclude',
  },
  spinner: {
    position: 'absolute',
    top: '50%',
    left: '50%',
    width: '220%',
    aspectRatio: '1 / 1',
    pointerEvents: 'none',
    willChange: 'transform',
    animationName: {
      default: sweepSpin,
      '@media (prefers-reduced-motion: reduce)': 'none',
    },
    animationDuration: '4.6s',
    animationTimingFunction: 'linear',
    animationIterationCount: 'infinite',
  },
  staticRing: {
    position: 'absolute',
    inset: 0,
    borderRadius: 'inherit',
    pointerEvents: 'none',
  },
  outerHalo: {
    position: 'absolute',
    inset: 0,
    borderRadius: 'inherit',
    pointerEvents: 'none',
    transitionProperty: 'opacity',
    transitionDuration: '200ms',
    transitionTimingFunction: 'cubic-bezier(0.23, 1, 0.32, 1)',
  },
  inner: {
    position: 'relative',
    zIndex: 1,
  },
})

export interface BorderGlowProps {
  children?: ReactNode
  active?: boolean
  animated?: boolean
  instant?: boolean
  interactive?: boolean
  overlay?: boolean
  borderRadius?: number | string
  glowIntensity?: number
  glowRadius?: number
  coneSpread?: number
  colors?: readonly [string, string, ...string[]]
  xstyle?: stylex.StyleXStyles
  className?: string
}

function clamp01(value: number): number {
  return Math.min(Math.max(value, 0), 1)
}

function toByteChannels(color: string, fallback: readonly [number, number, number]): [number, number, number] {
  const [r, g, b] = parseCssColorToRgb(color, fallback)
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)]
}

export function BorderGlow({
  children,
  active = true,
  animated = true,
  instant,
  interactive,
  overlay = false,
  borderRadius,
  glowIntensity = 0.65,
  glowRadius = 14,
  coneSpread = 28,
  colors,
  xstyle,
  className,
}: BorderGlowProps) {
  const palette = useApexThemePalette()
  const instantMotion = useInstantMotion()
  const reducedMotion = Boolean(instant) || instantMotion
  const hostRef = useRef<HTMLDivElement>(null)

  const allowInteractive = Boolean(interactive ?? (!overlay && Boolean(children))) && !reducedMotion

  const handlePointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (!allowInteractive) return
      const node = hostRef.current
      if (!node) return
      const rect = node.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      const cx = rect.width / 2
      const cy = rect.height / 2
      const dx = event.clientX - rect.left - cx
      const dy = event.clientY - rect.top - cy
      const angle = ((Math.atan2(dy, dx) * 180) / Math.PI + 90 + 360) % 360
      node.style.setProperty('--border-glow-angle', `${angle.toFixed(1)}deg`)
    },
    [allowInteractive],
  )

  const resolved = useMemo(() => {
    const primary = colors?.[0] ?? palette.apex
    const secondary = colors?.[1] ?? palette.interactionAccent
    const [pr, pg, pb] = toByteChannels(primary, [126 / 255, 176 / 255, 220 / 255])
    const [sr, sg, sb] = toByteChannels(secondary, [182 / 255, 169 / 255, 223 / 255])
    const intensity = clamp01(glowIntensity) * (palette.isLight ? 0.72 : 1)
    const spread = Math.max(12, Math.min(coneSpread, 48))

    const conic = `conic-gradient(from var(--border-glow-angle, 0deg), transparent 0%, rgba(${pr}, ${pg}, ${pb}, ${(0.88 * intensity).toFixed(3)}) ${(spread * 0.45).toFixed(1)}%, rgba(${sr}, ${sg}, ${sb}, ${(0.82 * intensity).toFixed(3)}) ${spread.toFixed(1)}%, transparent ${(spread * 1.65).toFixed(1)}%, transparent 52%, rgba(${sr}, ${sg}, ${sb}, ${(0.42 * intensity).toFixed(3)}) ${(52 + spread * 0.5).toFixed(1)}%, rgba(${pr}, ${pg}, ${pb}, ${(0.55 * intensity).toFixed(3)}) ${(52 + spread).toFixed(1)}%, transparent ${(52 + spread * 1.65).toFixed(1)}%)`

    const staticBorderGradient = `linear-gradient(135deg, rgba(${pr}, ${pg}, ${pb}, ${(0.52 * intensity).toFixed(3)}), rgba(${sr}, ${sg}, ${sb}, ${(0.42 * intensity).toFixed(3)}) 55%, rgba(${pr}, ${pg}, ${pb}, ${(0.28 * intensity).toFixed(3)}))`

    const spreadBlur = Math.max(6, glowRadius)
    const outerShadow = `0 0 ${Math.round(spreadBlur * 0.55)}px rgba(${pr}, ${pg}, ${pb}, ${(0.22 * intensity).toFixed(3)}), 0 0 ${Math.round(spreadBlur * 1.2)}px rgba(${sr}, ${sg}, ${sb}, ${(0.14 * intensity).toFixed(3)}), inset 0 0 0 1px rgba(${pr}, ${pg}, ${pb}, ${(0.24 * intensity).toFixed(3)})`

    return {
      conic,
      staticBorderGradient,
      outerShadow,
    }
  }, [colors, coneSpread, glowIntensity, glowRadius, palette.apex, palette.interactionAccent, palette.isLight])

  const shouldSweep = active && animated && !reducedMotion
  const radiusValue =
    borderRadius !== undefined
      ? typeof borderRadius === 'number'
        ? `${borderRadius}px`
        : borderRadius
      : overlay
        ? undefined
        : '18px'

  const glowLayers = active ? (
    <>
      <div
        aria-hidden="true"
        data-border-glow-layer="halo"
        {...stylex.props(styles.outerHalo)}
        style={{ boxShadow: resolved.outerShadow }}
      />
      <div aria-hidden="true" data-border-glow-layer="ring" {...stylex.props(styles.ringMask)}>
        {shouldSweep ? (
          <span
            data-border-glow-sweep="true"
            {...stylex.props(styles.spinner)}
            style={{ backgroundImage: resolved.conic }}
          />
        ) : (
          <span
            data-border-glow-static="true"
            {...stylex.props(styles.staticRing)}
            style={{ backgroundImage: resolved.staticBorderGradient }}
          />
        )}
      </div>
    </>
  ) : null

  if (overlay) {
    if (!active) return null
    const sx = stylex.props(styles.overlayHost, xstyle)
    const combinedClassName = [className, sx.className].filter(Boolean).join(' ') || undefined
    const runtimeStyle: CSSProperties | undefined =
      radiusValue || sx.style ? { ...sx.style, ...(radiusValue ? { borderRadius: radiusValue } : null) } : undefined
    return (
      <div
        ref={hostRef}
        aria-hidden="true"
        data-border-glow="true"
        data-active="true"
        data-reduced-motion={reducedMotion ? 'true' : 'false'}
        className={combinedClassName}
        style={runtimeStyle}
      >
        {glowLayers}
      </div>
    )
  }

  const sx = stylex.props(styles.card, xstyle)
  const combinedClassName = [className, sx.className].filter(Boolean).join(' ') || undefined
  const runtimeStyle: CSSProperties = {
    ...sx.style,
    ...(radiusValue ? { borderRadius: radiusValue } : null),
  }

  return (
    <div
      ref={hostRef}
      data-border-glow="true"
      data-active={active ? 'true' : 'false'}
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
      className={combinedClassName}
      style={runtimeStyle}
      onPointerMove={allowInteractive ? handlePointerMove : undefined}
    >
      {glowLayers}
      {children ? <div {...stylex.props(styles.inner)}>{children}</div> : null}
    </div>
  )
}

export default BorderGlow

import * as stylex from '@stylexjs/stylex'
import { useMemo, type CSSProperties } from 'react'

export type GradualBlurPosition = 'top' | 'bottom'
export type GradualBlurCurve = 'linear' | 'bezier' | 'ease-in' | 'ease-out' | 'ease-in-out'

export interface GradualBlurProps {
  position?: GradualBlurPosition
  height?: number | string
  strength?: number
  divCount?: number
  opacity?: number
  curve?: GradualBlurCurve
  exponential?: boolean
  tint?: string
  zIndex?: number
  xstyle?: stylex.StyleXStyles
  className?: string
}

const CURVES: Record<GradualBlurCurve, (t: number) => number> = {
  linear: (t) => t,
  bezier: (t) => t * t * (3 - 2 * t),
  'ease-in': (t) => t * t,
  'ease-out': (t) => 1 - (1 - t) * (1 - t),
  'ease-in-out': (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
}

const styles = stylex.create({
  root: {
    position: 'absolute',
    left: 0,
    right: 0,
    pointerEvents: 'none',
    overflow: 'hidden',
    userSelect: 'none',
  },
  top: {
    top: 0,
  },
  bottom: {
    bottom: 0,
  },
  layer: {
    position: 'absolute',
    inset: 0,
    borderRadius: 'inherit',
    pointerEvents: 'none',
  },
})

function clamp01(value: number): number {
  return Math.min(Math.max(value, 0), 1)
}

function toCssLength(value: number | string): string {
  return typeof value === 'number' ? `${value}px` : value
}

export function GradualBlur({
  position = 'top',
  height = 32,
  strength = 1,
  divCount = 6,
  opacity = 1,
  curve = 'bezier',
  exponential = true,
  tint,
  zIndex = 5,
  xstyle,
  className,
}: GradualBlurProps) {
  const { layers, washStyle } = useMemo(() => {
    const count = Math.min(Math.max(Math.round(divCount) || 1, 1), 16)
    const shape = CURVES[curve] ?? CURVES.bezier
    const maxBlur = Math.max(strength, 0) * 8
    const direction = position === 'top' ? 'to top' : 'to bottom'

    const levelAt = (u: number) => {
      const t = shape(clamp01(u))
      return maxBlur * (exponential ? (Math.pow(2, 4 * t) - 1) / 15 : t)
    }

    const nextLayers: CSSProperties[] = []
    for (let i = 0; i < count; i += 1) {
      const from = levelAt(i / count)
      const to = levelAt((i + 1) / count)
      const radius = Math.sqrt(Math.max(to * to - from * from, 0))
      const filter = `blur(${radius.toFixed(3)}px)`
      const mask = `linear-gradient(${direction}, transparent ${((i / count) * 100).toFixed(2)}%, #000 ${(((i + 1) / count) * 100).toFixed(2)}%)`
      nextLayers.push({
        backdropFilter: filter,
        WebkitBackdropFilter: filter,
        maskImage: mask,
        WebkitMaskImage: mask,
        opacity: clamp01(opacity),
      })
    }

    let nextWash: CSSProperties | null = null
    if (tint && tint !== 'transparent') {
      const stops = Array.from({ length: 7 }, (_, index) => {
        const u = index / 6
        const t = shape(u)
        const alpha = t * t * (3 - 2 * t)
        return `rgba(0, 0, 0, ${alpha.toFixed(3)}) ${(u * 100).toFixed(1)}%`
      }).join(', ')
      const tintMask = `linear-gradient(${direction}, ${stops})`
      nextWash = {
        background: tint,
        maskImage: tintMask,
        WebkitMaskImage: tintMask,
        opacity: clamp01(opacity),
      }
    }

    return { layers: nextLayers, washStyle: nextWash }
  }, [curve, divCount, exponential, opacity, position, strength, tint])

  const sx = stylex.props(styles.root, position === 'top' ? styles.top : styles.bottom, xstyle)
  const combinedClassName = [className, sx.className].filter(Boolean).join(' ') || undefined
  const runtimeStyle: CSSProperties = {
    ...sx.style,
    height: toCssLength(height),
    zIndex,
  }

  return (
    <div
      aria-hidden="true"
      data-gradual-blur="true"
      data-position={position}
      className={combinedClassName}
      style={runtimeStyle}
    >
      {layers.map((layerStyle, index) => (
        <div key={index} {...stylex.props(styles.layer)} style={layerStyle} />
      ))}
      {washStyle ? <div {...stylex.props(styles.layer)} style={washStyle} /> : null}
    </div>
  )
}

export default GradualBlur

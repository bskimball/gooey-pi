import * as stylex from '@stylexjs/stylex'
import { memo } from 'react'
import { useInkBloom } from '@/lib/ink-bloom'
import { ParticleRays } from './ParticleRays'
import { SoftAurora } from './SoftAurora'
import { useApexThemePalette } from './theme'

const styles = stylex.create({
  backdrop: {
    position: 'absolute',
    inset: 0,
    zIndex: -1,
    overflow: 'clip',
    pointerEvents: 'none',
    userSelect: 'none',
    maskImage: 'linear-gradient(to bottom, black 0%, black 66%, transparent 100%)',
  },
  ambient: {
    maskImage: 'linear-gradient(to bottom, black 0%, rgba(0, 0, 0, 0.56) 46%, transparent 90%)',
  },
})

export interface ChatParticleBackdropProps {
  /** Softens rays into an ambient top glow once a conversation has messages. */
  active?: boolean
  xstyle?: stylex.StyleXStyles
}

/**
 * Theme-aware ambient backdrop for Apex's main chat and Chief of Staff panes.
 * Renders React Bits ParticleRays or SoftAurora using Apex's live `--apex` and
 * `--interaction-accent` tokens, honoring workspace artwork and reduced-motion settings.
 */
export const ChatParticleBackdrop = memo(function ChatParticleBackdrop({ active = false, xstyle }: ChatParticleBackdropProps) {
  const palette = useApexThemePalette()
  const inkBloom = useInkBloom()

  if (!inkBloom.enabled || !inkBloom.workspace || inkBloom.intensity <= 0 || inkBloom.backdropStyle === 'ink-only') {
    return null
  }

  const intensityScale = Math.min(1.25, inkBloom.intensity / 80)
  const baseIntensity = active
    ? (palette.isLight ? 0.2 : 0.28)
    : (palette.isLight ? 0.44 : 0.62)

  return (
    <div
      data-testid="chat-particle-backdrop"
      data-backdrop-style={inkBloom.backdropStyle}
      data-mode={active ? 'ambient' : 'hero'}
      data-theme-mode={palette.isLight ? 'light' : 'dark'}
      aria-hidden="true"
      {...stylex.props(styles.backdrop, active && styles.ambient, xstyle)}
    >
      {inkBloom.backdropStyle === 'soft-aurora' ? (
        <SoftAurora
          color1={palette.apex}
          color2={palette.interactionAccent}
          lightMode={palette.isLight}
          reducedMotion={palette.reducedMotion}
          intensity={baseIntensity * intensityScale * 1.15}
          speed={active ? 0.55 : 0.9}
        />
      ) : (
        <ParticleRays
          color={palette.apex}
          particleColor={palette.interactionAccent}
          lightMode={palette.isLight}
          reducedMotion={palette.reducedMotion}
          intensity={baseIntensity * intensityScale}
          spread={active ? 1.15 : 1.05}
          length={active ? 0.92 : 1.08}
          rayCount={12}
          particleCount={active ? (palette.isLight ? 3600 : 4800) : (palette.isLight ? 8500 : 11500)}
          particleSize={active ? 0.9 : 1}
          speed={active ? 0.45 : 0.72}
          sparkle={active ? 0.42 : 0.8}
          hoverRadius={0.16}
          rippleStrength={active ? 0.26 : 0.58}
          rippleSpeed={0.95}
          intro={!active}
          introDuration={1.35}
        />
      )}
    </div>
  )
})

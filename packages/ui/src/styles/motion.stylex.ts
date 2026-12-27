import * as stylex from '@stylexjs/stylex'

export const motionMarker = stylex.defineMarker()

const sweep = stylex.keyframes({
  '0%': { backgroundPosition: '106% 50%' },
  '83%, 100%': { backgroundPosition: '-6% 50%' },
})

export const shimmer = stylex.create({
  text: {
    color: { default: 'transparent', '@media (forced-colors: active)': 'CanvasText' },
    backgroundImage: 'linear-gradient(105deg, var(--text-tertiary) 30%, var(--apex) 42%, color-mix(in srgb, var(--apex) 30%, var(--text)) 49%, var(--apex) 56%, var(--text-tertiary) 65%)',
    backgroundClip: 'text', backgroundSize: '290% 100%', backgroundPosition: '106% 50%',
    animationName: { default: sweep, '@media (prefers-reduced-motion: reduce)': 'none' },
    animationDuration: '3.2s', animationDelay: '0s', animationIterationCount: 'infinite',
    animationTimingFunction: 'cubic-bezier(.3, .05, .4, 1)',
  },
  agentName: {
    fontWeight: 650,
    backgroundImage: 'linear-gradient(105deg, var(--apex) 30%, color-mix(in srgb, var(--apex) 30%, var(--text)) 49%, var(--apex) 65%)',
  },
  staggered: { animationDelay: '0.55s' },
})

// Recording indicator adapted from React Bits VoicePill. Apex owns microphone capture.
import * as stylex from '@stylexjs/stylex'
import { motion, useIsPresent } from 'motion/react'
import { useEffect, useState, type Ref } from 'react'
import { arrivalMotionProps, useInstantMotion } from '@/components/ContentMotion'
import { Microphone } from '@/components/icons'
import { styles as meter } from '@/components/composer.stylex'
import { useApexThemePalette } from './theme'

export interface VoicePillProps {
  observeLevel: (listener: (level: number) => void) => (() => void) | undefined
  instant?: boolean
  xstyle?: stylex.StyleXStyles
  ref?: Ref<HTMLSpanElement>
}

const styles = stylex.create({
  capsule: {
    height: 26,
    paddingInline: { default: 8, '@container (max-width: 400px)': 5 },
    borderRadius: 99,
    color: 'var(--danger)',
    backgroundColor: 'color-mix(in srgb, var(--danger) 9%, transparent)',
    boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--danger) 18%, transparent)',
  },
  mic: { display: { default: 'block', '@container (max-width: 400px)': 'none' }, marginRight: 3 },
  clock: {
    marginLeft: 4,
    fontSize: 'var(--fs-meta)',
    fontWeight: 600,
    fontVariantNumeric: 'tabular-nums',
    lineHeight: 1,
    color: 'var(--text)',
  },
})

function ElapsedTime() {
  const present = useIsPresent()
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    if (!present) return
    const start = performance.now()
    setSeconds(0)
    const timer = window.setInterval(() => setSeconds(Math.floor((performance.now() - start) / 1000)), 1000)
    return () => window.clearInterval(timer)
  }, [present])
  return <time {...stylex.props(styles.clock)} dateTime={`PT${seconds}S`}>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</time>
}

export function VoiceEqualizer({ observeLevel, instant }: Pick<VoicePillProps, 'observeLevel' | 'instant'>) {
  const present = useIsPresent()
  const [levels, setLevels] = useState(() => Array<number>(12).fill(0))
  useEffect(() => {
    if (!present) return
    return observeLevel((level) => setLevels((history) => [...history.slice(1), Math.max(0, Math.min(1, level))]))
  }, [observeLevel, present])

  const current = levels[levels.length - 1]!
  return levels.map((level, index) => (
    <span
      key={index}
      {...stylex.props(meter.level, instant && meter.stationaryLevel)}
      style={instant
        ? { opacity: current * levels.length > index ? 1 : 0.3 }
        : { transform: `scaleY(${0.16 + 0.84 * level})` }}
    />
  ))
}

export function VoicePill({ observeLevel, instant, xstyle, ref }: VoicePillProps) {
  const defaultInstant = useInstantMotion()
  const palette = useApexThemePalette()
  const still = (instant ?? defaultInstant) || palette.reducedMotion
  return (
    <motion.span
      ref={ref}
      aria-hidden="true"
      {...stylex.props(meter.levels, styles.capsule, xstyle)}
      {...arrivalMotionProps(still, true)}
      exit={still ? undefined : { opacity: 0, transition: { duration: 0.1, ease: [0.2, 0, 0, 1] } }}
    >
      <Microphone size={13} weight="fill" {...stylex.props(styles.mic)} />
      <VoiceEqualizer observeLevel={observeLevel} instant={still} />
      <ElapsedTime />
    </motion.span>
  )
}

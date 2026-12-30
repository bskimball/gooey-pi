// Inspired by React Bits CountUp (https://reactbits.dev/text-animations/count-up).
import * as stylex from '@stylexjs/stylex'
import { animate } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { useInstantMotion } from '../ContentMotion'

const styles = stylex.create({
  number: { fontVariantNumeric: 'tabular-nums' },
})

export interface CountUpProps {
  value: number
  format?: (n: number) => string
  /** Duration in seconds. */
  duration?: number
  instant?: boolean
  xstyle?: stylex.StyleXStyles
}

function rounded(n: number) {
  return String(Math.round(n))
}

export function CountUp({ value, format = rounded, duration = 0.28, instant, xstyle }: CountUpProps) {
  const skip = useInstantMotion() || instant || duration <= 0
  const current = useRef(skip ? value : 0)
  const [displayed, setDisplayed] = useState(current.current)

  useEffect(() => {
    if (skip) {
      current.current = value
      setDisplayed(value)
      return
    }
    if (current.current === value) return
    const animation = animate(current.current, value, {
      duration,
      ease: [0.23, 1, 0.32, 1],
      onUpdate(n) {
        current.current = n
        setDisplayed(n)
      },
    })
    return () => animation.stop()
  }, [duration, skip, value])

  return <span {...stylex.props(styles.number, xstyle)}>{format(skip ? value : displayed)}</span>
}

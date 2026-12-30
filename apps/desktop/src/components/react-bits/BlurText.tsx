import * as stylex from '@stylexjs/stylex'
import { motion } from 'motion/react'
import { Fragment, useMemo } from 'react'
import { useInstantMotion } from '@/components/ContentMotion'

const EASE_OUT = [0.23, 1, 0.32, 1] as const

const styles = stylex.create({
  piece: {
    display: 'inline-block',
    willChange: 'transform, filter, opacity',
  },
  word: {
    display: 'inline-flex',
    whiteSpace: 'nowrap',
  },
})

export type BlurTextTag = 'h1' | 'h2' | 'h3' | 'p' | 'span'

export interface BlurTextProps {
  as?: BlurTextTag
  text: string
  delay?: number
  stepDuration?: number
  blur?: number
  distance?: number
  direction?: 'top' | 'bottom'
  animateBy?: 'words' | 'letters'
  instant?: boolean
  xstyle?: stylex.StyleXStyles
  className?: string
  onAnimationComplete?: () => void
}

interface WordGroup {
  wordIndex: number
  pieces: Array<{ content: string; key: string; index: number }>
}

export function BlurText({
  as = 'p',
  text,
  delay = 35,
  stepDuration = 0.22,
  blur = 6,
  distance = 8,
  direction = 'bottom',
  animateBy = 'words',
  instant,
  xstyle,
  className,
  onAnimationComplete,
}: BlurTextProps) {
  const instantMotion = useInstantMotion()
  const shouldSkipMotion = Boolean(instant) || instantMotion

  const sx = stylex.props(xstyle)
  const combinedClassName = [className, sx.className].filter(Boolean).join(' ') || undefined

  const { groups, totalPieces } = useMemo(() => {
    if (!text) return { groups: [] as WordGroup[], totalPieces: 0 }
    const words = text.split(' ')
    const nextGroups: WordGroup[] = []
    let counter = 0

    for (let wordIndex = 0; wordIndex < words.length; wordIndex += 1) {
      const word = words[wordIndex]
      if (animateBy === 'words') {
        nextGroups.push({
          wordIndex,
          pieces: [{ content: word, key: `w-${wordIndex}`, index: counter }],
        })
        counter += 1
      } else {
        const chars = Array.from(word)
        const pieces = chars.map((char, charIndex) => {
          const item = { content: char, key: `c-${wordIndex}-${charIndex}`, index: counter }
          counter += 1
          return item
        })
        nextGroups.push({ wordIndex, pieces })
      }
    }

    return { groups: nextGroups, totalPieces: counter }
  }, [animateBy, text])

  const Tag = as

  if (shouldSkipMotion) {
    return (
      <Tag className={combinedClassName} style={sx.style}>
        {text}
      </Tag>
    )
  }

  const safeBlur = Math.max(0, blur)
  const startY = direction === 'top' ? -distance : distance
  const staggerSeconds = Math.max(0, delay) / 1000
  const durationSeconds = Math.max(0.05, Math.min(stepDuration, 0.3))
  const lastIndex = totalPieces - 1

  const initialSnapshot = { opacity: 0, filter: `blur(${safeBlur}px)`, y: startY }
  const targetSnapshot = { opacity: 1, filter: 'blur(0px)', y: 0 }

  return (
    <Tag className={combinedClassName} style={sx.style} aria-label={text || undefined}>
      {groups.map((group, groupIndex) => {
        const isLastGroup = groupIndex === groups.length - 1
        if (animateBy === 'words') {
          const piece = group.pieces[0]
          return (
            <Fragment key={piece.key}>
              <motion.span
                aria-hidden="true"
                {...stylex.props(styles.piece)}
                initial={initialSnapshot}
                animate={targetSnapshot}
                transition={{
                  duration: durationSeconds,
                  delay: piece.index * staggerSeconds,
                  ease: EASE_OUT,
                }}
                onAnimationComplete={piece.index === lastIndex ? onAnimationComplete : undefined}
              >
                {piece.content}
              </motion.span>
              {isLastGroup ? null : ' '}
            </Fragment>
          )
        }

        return (
          <Fragment key={`group-${group.wordIndex}`}>
            <span aria-hidden="true" {...stylex.props(styles.word)}>
              {group.pieces.map((piece) => (
                <motion.span
                  key={piece.key}
                  {...stylex.props(styles.piece)}
                  initial={initialSnapshot}
                  animate={targetSnapshot}
                  transition={{
                    duration: durationSeconds,
                    delay: piece.index * staggerSeconds,
                    ease: EASE_OUT,
                  }}
                  onAnimationComplete={piece.index === lastIndex ? onAnimationComplete : undefined}
                >
                  {piece.content}
                </motion.span>
              ))}
            </span>
            {isLastGroup ? null : ' '}
          </Fragment>
        )
      })}
    </Tag>
  )
}

export default BlurText

import * as stylex from '@stylexjs/stylex'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import { useContext, useLayoutEffect, useRef, type ReactNode } from 'react'
import { useInstantMotion } from '../ContentMotion'
import { InspectorWindowContext } from '../InspectorWindow'
import { styles } from './editorPanel.stylex'

interface PopoverProps {
  id: string
  label: string
  open: boolean
  focusLive?: boolean
  onClose(): void
  xstyle: stylex.StyleXStyles
  children: ReactNode
}

function Card({ id, label, focusLive, onClose, xstyle, children }: PopoverProps) {
  const { popup } = useContext(InspectorWindowContext)
  const card = useRef<HTMLDivElement>(null)
  const present = useIsPresent()
  const instant = useInstantMotion()
  useLayoutEffect(() => {
    const node = card.current
    if (!node || !present) return
    const doc = popup?.document ?? document
    const opener = doc.activeElement as HTMLElement | null
    const dismiss = (event: Event) => {
      const path = event.composedPath()
      if (path.includes(node)) return
      const target = event.target as Element | null
      if (target?.closest?.('[aria-controls]')?.getAttribute('aria-controls') === node.id) return
      onClose()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
      opener?.focus?.({ preventScroll: true })
    }
    const preferred = focusLive ? node.querySelector<HTMLButtonElement>('[data-live-file]') : null
    const first = preferred ?? node.querySelector<HTMLInputElement>('input:not(:disabled)') ?? node.querySelector<HTMLButtonElement>('button:not(:disabled)')
    first?.focus({ preventScroll: true })
    preferred?.scrollIntoView?.({ block: 'nearest' })
    doc.addEventListener('pointerdown', dismiss, true)
    doc.addEventListener('click', dismiss, true)
    doc.addEventListener('keydown', escape, true)
    return () => {
      doc.removeEventListener('pointerdown', dismiss, true)
      doc.removeEventListener('click', dismiss, true)
      doc.removeEventListener('keydown', escape, true)
    }
  }, [popup, present, onClose, focusLive])

  return (
    <motion.div
      ref={card}
      id={id}
      role="dialog"
      aria-label={label}
      inert={!present}
      {...stylex.props(styles.card, xstyle)}
      initial={instant ? false : { opacity: 0, scale: 0.97 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={instant ? undefined : { opacity: 0, scale: 0.98, transition: { duration: 0.1, ease: [0.2, 0, 0, 1] } }}
      transition={{ duration: instant ? 0 : 0.15, ease: [0.23, 1, 0.32, 1] }}
    >
      {children}
    </motion.div>
  )
}

export function EditorPopover(props: PopoverProps) {
  const instant = useInstantMotion()
  const card = props.open && <Card {...props} />
  return instant ? card : <AnimatePresence initial={false}>{card}</AnimatePresence>
}

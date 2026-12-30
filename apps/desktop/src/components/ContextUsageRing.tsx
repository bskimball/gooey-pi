import * as stylex from '@stylexjs/stylex'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ContextMeter } from './react-bits/ContextMeter'
import { useInstantMotion } from './ContentMotion'
import { AnimatePresence, motion, type Transition } from 'motion/react'
import type { ApexContextUsage, SessionUsage } from '@/types/api'
import { contextDialLabel } from '@/lib/format-cost'

const styles = stylex.create({
  popup: { position: 'fixed', zIndex: 310, overflowY: 'auto', borderRadius: 'var(--radius-lg)', boxShadow: 'var(--shadow-popover)' },
  open: { '::after': { display: 'none' } },
  instant: { '::after': { transition: 'none' } },
  dial: {
    position: 'relative',
    width: 26.4,
    height: 26.4,
    display: 'grid',
    placeItems: 'center',
    flex: '0 0 26.4px',
    borderRadius: '50%',
    color: 'var(--text-secondary)',
    cursor: 'pointer',
    fontVariantNumeric: 'tabular-nums',
    '::before': { content: '""', position: 'absolute', inset: 2.65, borderRadius: 'inherit', backgroundColor: 'var(--surface-raised)' },
    '::after': {
      content: 'attr(data-tooltip)',
      position: 'absolute',
      zIndex: 60,
      right: -10,
      bottom: 38,
      width: 'max-content',
      maxWidth: 250,
      paddingBlock: 5,
      paddingInline: 7,
      borderWidth: 1,
      borderStyle: 'solid',
      borderColor: 'var(--border)',
      borderRadius: 'var(--radius-sm)',
      color: 'var(--text)',
      backgroundColor: 'var(--surface-raised)',
      boxShadow: 'var(--shadow-popover)',
      fontSize: 'var(--fs-micro)',
      fontWeight: 400,
      lineHeight: 1.35,
      whiteSpace: 'nowrap',
      opacity: { default: 0, ':hover': 1, ':focus-visible': 1 },
      pointerEvents: 'none',
      transform: { default: 'translateY(2px)', ':hover': 'translateY(0)', ':focus-visible': 'translateY(0)', '@media (prefers-reduced-motion: reduce)': 'none' },
      transition: 'opacity 120ms ease-out, transform 120ms ease-out',
      transitionDelay: { default: '0ms', ':hover': '200ms' },
    },
  },
  fill: (percent: number, color: string) => ({ backgroundImage: `conic-gradient(${color} ${percent}%, var(--surface-selected) 0)` }),
  label: {
    position: 'absolute',
    zIndex: 1,
    inset: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '100%',
    height: '100%',
    padding: 0,
    fontSize: 'var(--fs-micro)',
    fontWeight: 600,
    lineHeight: 1,
    textAlign: 'center',
    transform: 'translateY(0.25px)',
  },
})

/** How much of the model's context the session has used, as a ring beside the send controls. */
export function ContextUsageRing({
  contextUsage,
  sessionUsage,
  layout = false,
  layoutDependency,
  layoutTransition,
  xstyle,
}: {
  contextUsage?: ApexContextUsage | null
  sessionUsage?: SessionUsage | null
  layout?: 'position' | false
  layoutDependency?: unknown
  layoutTransition?: Transition
  xstyle?: stylex.StyleXStyles
}) {
  const percent = contextUsage?.percent === null || contextUsage?.percent === undefined ? null : Math.min(100, Math.max(0, contextUsage.percent))
  const label = contextDialLabel(contextUsage ?? undefined, sessionUsage ?? undefined)
  const color = percent === null ? 'var(--text-tertiary)' : percent >= 95 ? 'var(--danger)' : percent >= 80 ? 'var(--warning)' : 'var(--apex)'
  const instant = useInstantMotion()
  const id = useId()
  const anchor = useRef<HTMLSpanElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const [mounted, setMounted] = useState(false)
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState({ right: 0, bottom: 0, maxHeight: 0 })
  useEffect(() => {
    setMounted(true)
  }, [])
  useLayoutEffect(() => {
    if (!open) return
    function update() {
      const rect = anchor.current?.getBoundingClientRect()
      if (!rect) return
      setPosition({
        right: Math.max(8, Math.min(window.innerWidth - rect.right, window.innerWidth - 308)),
        bottom: window.innerHeight - rect.top + 8,
        maxHeight: Math.max(0, rect.top - 16),
      })
    }
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !anchor.current?.contains(event.target) && !popup.current?.contains(event.target)) setOpen(false)
    }
    function onFocusIn(event: FocusEvent) {
      if (event.target instanceof Node && !anchor.current?.contains(event.target) && !popup.current?.contains(event.target)) setOpen(false)
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      const activeEl = document.activeElement
      const focusedInside = activeEl instanceof Node && (Boolean(anchor.current?.contains(activeEl)) || Boolean(popup.current?.contains(activeEl)))
      if (!focusedInside && activeEl && activeEl !== document.body && activeEl !== document.documentElement) {
        setOpen(false)
        return
      }
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      anchor.current?.focus()
    }
    update()
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', onFocusIn, true)
    document.addEventListener('keydown', escape, true)
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', onFocusIn, true)
      document.removeEventListener('keydown', escape, true)
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [open])
  const dialStyle = stylex.props(styles.dial, open && styles.open, instant && styles.instant, styles.fill(percent ?? 0, color), xstyle)
  return (
    <>
      <motion.span
        ref={anchor}
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (open && event.key === 'Tab' && !event.shiftKey) {
            const target = popup.current?.querySelector<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])') ?? popup.current
            if (target) {
              event.preventDefault()
              target.focus()
            }
            return
          }
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          event.stopPropagation()
          if (!event.repeat) setOpen(!open)
        }}
        layout={instant ? false : layout}
        layoutDependency={layoutDependency}
        transition={layoutTransition ? { layout: layoutTransition } : undefined}
        className={`context-usage-dial ${dialStyle.className}`}
        role="meter"
        tabIndex={0}
        aria-label="Context usage"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent === null ? undefined : Math.round(percent)}
        aria-valuetext={label}
        title={label}
        data-tooltip={label}
        style={dialStyle.style}
      >
        <span {...stylex.props(styles.label)}>{percent === null ? '—' : Math.min(99, Math.round(percent))}</span>
      </motion.span>
      {mounted &&
        typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence initial={false}>
            {open && (
              <motion.div
                ref={popup}
                id={id}
                role="dialog"
                tabIndex={-1}
                aria-label="Context breakdown"
                onKeyDown={(event) => {
                  if (event.key === 'Tab' && event.shiftKey) {
                    event.preventDefault()
                    anchor.current?.focus()
                  }
                }}
                {...stylex.props(styles.popup)}
                style={position}
                initial={instant ? false : { opacity: 0, y: 4, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={instant ? undefined : { opacity: 0, y: 3 }}
                transition={{ duration: instant ? 0 : 0.16, ease: [0.23, 1, 0.32, 1] }}
              >
                <ContextMeter contextUsage={contextUsage} sessionUsage={sessionUsage} />
              </motion.div>
            )}
          </AnimatePresence>,
          document.body,
        )}
    </>
  )
}

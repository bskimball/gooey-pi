import * as stylex from '@stylexjs/stylex'
import { useMachine } from '@xstate/react'
import { assign, setup } from 'xstate'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import { cloneElement, createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useInstantMotion } from '@/components/ContentMotion'

const styles = stylex.create({
  anchor: { display: 'inline-flex', flexShrink: 0 },
  tip: {
    position: 'fixed',
    zIndex: 500,
    inset: 'auto',
    margin: 0,
    width: 'max-content',
    pointerEvents: 'none',
    paddingBlock: 5,
    paddingInline: 8,
    maxWidth: 'min(280px, 75vw)',
    overflowWrap: 'anywhere',
    borderRadius: 'var(--radius-sm)',
    color: 'var(--text)',
    backgroundColor: 'var(--surface-raised)',
    boxShadow: 'var(--shadow-popover)',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'var(--border-strong)',
    fontSize: 'var(--fs-ui)',
    lineHeight: 1.4,
  },
})

type TriggerEvent = { type: 'enter' | 'leave'; id: string }
const tooltipMachine = setup({
  types: { context: {} as { id: string }, events: {} as TriggerEvent },
  actions: { select: assign({ id: ({ event }) => event.id }) },
  guards: { selected: ({ context, event }) => context.id === event.id },
}).createMachine({
  initial: 'cold',
  context: { id: '' },
  states: {
    cold: { on: { enter: { target: 'waiting', actions: 'select' } } },
    waiting: {
      after: { 400: 'visible' },
      on: {
        enter: { target: 'waiting', reenter: true, actions: 'select' },
        leave: { guard: 'selected', target: 'cold' },
      },
    },
    visible: { on: { enter: { actions: 'select' }, leave: { guard: 'selected', target: 'cooling' } } },
    cooling: { after: { 350: 'cold' }, on: { enter: { target: 'visible', actions: 'select' } } },
  },
})

const Group = createContext<{ active?: string; visible: boolean; send(event: TriggerEvent): void } | null>(null)

export function WarmTooltipGroup({ children }: { children: ReactNode }) {
  const [state, send] = useMachine(tooltipMachine)
  const visible = state.matches('visible')
  const active = visible || state.matches('waiting') ? state.context.id : undefined
  useEffect(() => {
    if (!visible || !active) return
    const activeId = active
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      send({ type: 'leave', id: activeId })
    }
    document.addEventListener('keydown', escape, true)
    return () => document.removeEventListener('keydown', escape, true)
  }, [active, visible, send])
  return <Group value={{ active, visible, send }}>{children}</Group>
}

interface WarmTooltipProps {
  children: ReactElement<{ title?: string; 'aria-describedby'?: string }>
  content: ReactNode
  placement?: 'right' | 'left'
}

export function WarmTooltip(props: WarmTooltipProps) {
  const group = useContext(Group)
  if (!group)
    return (
      <WarmTooltipGroup>
        <WarmTooltip {...props} />
      </WarmTooltipGroup>
    )
  return <Trigger {...props} {...group} />
}

function Trigger({ children, content, placement = 'right', active, visible, send }: WarmTooltipProps & NonNullable<React.ContextType<typeof Group>>) {
  const id = useId()
  const anchor = useRef<HTMLSpanElement>(null)
  const open = active === id && visible
  const enter = () => send({ type: 'enter', id })
  const leave = () => send({ type: 'leave', id })
  useEffect(() => () => send({ type: 'leave', id }), [send, id])

  return (
    <span
      {...stylex.props(styles.anchor)}
      ref={anchor}
      data-warm-tooltip=""
      onPointerEnter={event => { if (event.pointerType !== 'touch') enter() }}
      onPointerLeave={leave}
      onFocus={event => { if (!event.currentTarget.matches(':hover') || event.target.matches(':focus-visible')) enter() }}
      onBlur={leave}
      onPointerDown={leave}
    >
      {active === id ? cloneElement(children, {
        title: '',
        'aria-describedby': [children.props['aria-describedby'], open && id].filter(Boolean).join(' ') || undefined,
      }) : children}
      <AnimatePresence initial={false}>
        {open && <Bubble id={id} anchor={anchor} placement={placement}>{content}</Bubble>}
      </AnimatePresence>
    </span>
  )
}

function Bubble({ anchor, id, placement, children }: {
  anchor: { current: HTMLElement | null }
  id: string
  placement?: 'right' | 'left'
  children: ReactNode
}) {
  const instant = useInstantMotion()
  const present = useIsPresent()
  const tip = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ top: 0, left: 0 })
  useLayoutEffect(() => {
    const popup = tip.current
    const target = anchor.current
    if (!popup || !target || !present) return
    // A manual popover also paints above native dialogs and nested menus.
    if (popup.showPopover && !popup.matches(':popover-open')) popup.showPopover()
    const describe = target.matches('button, [role="meter"]') && !target.hasAttribute('aria-describedby')
      && (target.ariaLabel || target.textContent) !== popup.textContent && !target.hasAttribute('aria-valuetext')
    if (describe) target.setAttribute('aria-describedby', id)
    const update = () => {
      const rect = target.getBoundingClientRect()
      const width = popup.offsetWidth
      const height = popup.offsetHeight
      const left = placement === 'right' ? rect.right + 8 : placement === 'left' ? rect.left - width - 8 : rect.left + (rect.width - width) / 2
      const top = placement ? rect.top + (rect.height - height) / 2 : rect.top > height + 14 ? rect.top - height - 8 : rect.bottom + 8
      setPosition({
        left: Math.max(6, Math.min(left, window.innerWidth - width - 6)),
        top: Math.max(6, Math.min(top, window.innerHeight - height - 6)),
      })
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      if (describe && target.getAttribute('aria-describedby') === id) target.removeAttribute('aria-describedby')
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [anchor, id, placement, children, present])

  if (!present && instant) return null
  const offset = placement ? { x: placement === 'right' ? -3 : 3 } : { y: 2 }
  return createPortal(
    <motion.div
      id={id}
      ref={tip}
      role="tooltip"
      popover="manual"
      aria-hidden={!present || undefined}
      {...stylex.props(styles.tip)}
      style={position}
      initial={instant ? false : { opacity: 0, scale: 0.97, ...offset }}
      animate={{ opacity: 1, scale: 1, x: 0, y: 0 }}
      exit={instant ? undefined : { opacity: 0, scale: 0.97, ...offset, transition: { duration: 0.09, ease: [0.2, 0, 0, 1] } }}
      transition={{ duration: instant ? 0 : 0.13, ease: [0.23, 1, 0.32, 1] }}
    >
      {children}
    </motion.div>,
    document.body,
  )
}

// Delegate common control hints so long lists don't need a tooltip, portal and timer per row.
export function ControlTooltips() {
  const [state, send] = useMachine(tooltipMachine)
  const prefix = useId()
  const [hint, setHint] = useState<{ current: HTMLElement; id: string; title: string } | null>(null)
  useEffect(() => {
    let sequence = 0
    let active: typeof hint = null
    const observer = new MutationObserver(() => {
      if (!active) return
      const { current, title } = active
      if (!current.isConnected || (current.title && current.title !== title) || current.closest('[inert], [aria-expanded="true"][aria-haspopup]')) leave()
    })
    const leave = () => {
      if (!active) return
      observer.disconnect()
      const { current, title, id } = active
      if (current.getAttribute('title') === '') current.title = title
      active = null
      send({ type: 'leave', id })
      setHint(null)
    }
    const enter = (event: PointerEvent | FocusEvent) => {
      if (!(event.target instanceof Element) || event.target.closest('[data-warm-tooltip]')) return
      if ('pointerType' in event && (event.pointerType === 'touch' || event.buttons)) return
      const current = event.target.closest<HTMLElement>('button[title], .context-usage-dial[title]')
      if (!current?.title.trim() || current.closest('[inert], [aria-expanded="true"][aria-haspopup]')) return
      const keyboard = event.type === 'focusin'
      if (keyboard && !current.matches(':focus-visible')) return
      if (current === active?.current) {
        if (!keyboard) current.title = ''
        return
      }
      leave()
      active = { current, title: current.title, id: prefix + '-' + ++sequence }
      // Preserve the native description for keyboard focus during the warm-up delay.
      if (!keyboard) current.title = ''
      observer.observe(current, { attributes: true, attributeFilter: ['title', 'aria-expanded'] })
      // Removing a focused trigger need not emit blur. Watch its ancestors, not the streaming transcript.
      for (let parent = current.parentElement; parent; parent = parent.parentElement) {
        observer.observe(parent, { childList: true, attributes: true, attributeFilter: ['inert'] })
      }
      setHint(active)
      send({ type: 'enter', id: active.id })
    }
    const out = (event: PointerEvent | FocusEvent) => {
      if (!active || !(event.target instanceof Node) || !active.current.contains(event.target)) return
      if (event.relatedTarget instanceof Node && active.current.contains(event.relatedTarget)) return
      leave()
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') leave()
    }
    document.addEventListener('pointerover', enter, true)
    document.addEventListener('pointerout', out, true)
    document.addEventListener('focusin', enter, true)
    document.addEventListener('focusout', out, true)
    document.addEventListener('pointerdown', leave, true)
    document.addEventListener('keydown', escape, true)
    window.addEventListener('blur', leave)
    return () => {
      leave()
      document.removeEventListener('pointerover', enter, true)
      document.removeEventListener('pointerout', out, true)
      document.removeEventListener('focusin', enter, true)
      document.removeEventListener('focusout', out, true)
      document.removeEventListener('pointerdown', leave, true)
      document.removeEventListener('keydown', escape, true)
      window.removeEventListener('blur', leave)
    }
  }, [prefix, send])

  return (
    <AnimatePresence initial={false}>
      {hint && state.matches('visible') && hint.current.isConnected && (
        <Bubble key={hint.id} id={hint.id} anchor={hint}>{hint.title}</Bubble>
      )}
    </AnimatePresence>
  )
}

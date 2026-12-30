import * as stylex from '@stylexjs/stylex'
import { useMachine } from '@xstate/react'
import { assign, setup } from 'xstate'
import { AnimatePresence, motion } from 'motion/react'
import { cloneElement, createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useInstantMotion } from '@/components/ContentMotion'

const styles = stylex.create({
  anchor: { display: 'inline-flex', flexShrink: 0 },
  tip: {
    position: 'fixed',
    zIndex: 500,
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
  children: ReactElement<{ title?: string }>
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
  const instant = useInstantMotion()
  const anchor = useRef<HTMLSpanElement>(null)
  const tip = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ top: 0, left: 0 })
  const [mounted, setMounted] = useState(false)
  const open = active === id && visible
  const enter = () => send({ type: 'enter', id })
  const leave = () => send({ type: 'leave', id })

  useEffect(() => {
    setMounted(true)
    return () => send({ type: 'leave', id })
  }, [send, id])
  useLayoutEffect(() => {
    if (!open) return
    function update() {
      const rect = anchor.current?.getBoundingClientRect()
      const popup = tip.current
      if (!rect || !popup) return
      const left = placement === 'right' ? rect.right + 8 : rect.left - popup.offsetWidth - 8
      const top = rect.top + (rect.height - popup.offsetHeight) / 2
      setPosition({
        left: Math.max(6, Math.min(left, window.innerWidth - popup.offsetWidth - 6)),
        top: Math.max(6, Math.min(top, window.innerHeight - popup.offsetHeight - 6)),
      })
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [open, placement, content])

  return (
    <span {...stylex.props(styles.anchor)} ref={anchor} onPointerEnter={enter} onPointerLeave={leave} onFocus={enter} onBlur={leave} onPointerDown={leave}>
      {active === id && children.props.title ? cloneElement(children, { title: '' }) : children}
      {mounted &&
        typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence initial={false}>
            {open && (
              <motion.div
                ref={tip}
                role="tooltip"
                {...stylex.props(styles.tip)}
                style={position}
                initial={instant ? false : { opacity: 0, scale: 0.97 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={instant ? undefined : { opacity: 0 }}
                transition={{ duration: instant ? 0 : 0.12, ease: [0.23, 1, 0.32, 1] }}
              >
                {content}
              </motion.div>
            )}
          </AnimatePresence>,
          document.body,
        )}
    </span>
  )
}

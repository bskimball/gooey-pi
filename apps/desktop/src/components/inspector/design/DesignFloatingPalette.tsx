import * as stylex from '@stylexjs/stylex'
import { useMachine } from '@xstate/react'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import { memo, useCallback, useContext, useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react'
import type { ActorRefFrom, SnapshotFrom } from 'xstate'
import { useInstantMotion } from '../../ContentMotion'
import { InspectorWindowContext } from '../../InspectorWindow'
import { CaretDown, DotsThree, Minus, Palette, PushPin, SlidersHorizontal, Stack, X } from '../../icons'
import { IconButton } from '../../ui'
import { styles as focus } from '../editorPanel.stylex'
import { DesignInspectorSidebar, type DesignInspectorSidebarProps, type DesignSidebarTab } from './DesignInspectorSidebar'
import { type designFloatingUiMachine, MAX_WIDTH, MIN_WIDTH, paletteGeometryMachine } from './designFloatingUiMachine'

const styles = stylex.create({
  glass: {
    position: 'absolute',
    top: 12,
    right: 12,
    pointerEvents: 'auto',
    zIndex: 12,
    display: 'flex',
    flexDirection: 'column',
    padding: 0,
    maxHeight: 'calc(100% - 64px)',
    maxWidth: 'calc(100% - 24px)',
    overflow: 'hidden',
    backgroundColor: 'color-mix(in srgb, var(--surface-raised) 88%, transparent)',
    backdropFilter: 'blur(14px)',
    transformOrigin: 'top right',
  },
  rail: { padding: 4, gap: 2, overflowY: 'auto', scrollbarWidth: 'none' },
  tool: { position: 'relative', width: 28, height: 28, borderRadius: 6 },
  badge: { position: 'absolute', top: 0, right: 0, paddingInline: 3, fontSize: 9, lineHeight: '12px', color: 'var(--apex)', backgroundColor: 'var(--surface-selected)' },
  header: {
    display: 'flex',
    alignItems: 'center',
    height: 32,
    flexShrink: 0,
    paddingLeft: 9,
    paddingRight: 4,
    gap: 3,
    cursor: 'grab',
    touchAction: 'none',
    userSelect: 'none',
    color: 'var(--text-tertiary)',
  },
  dragging: { cursor: 'grabbing' },
  title: { flexGrow: 1, fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)' },
  body: { display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' },
  resize: { position: 'absolute', left: 0, top: 6, bottom: 6, width: 5, cursor: 'ew-resize', touchAction: 'none', backgroundColor: { default: 'transparent', ':hover': 'var(--apex-soft)' } },
})

const tools = [
  ['style', 'Style', SlidersHorizontal],
  ['tokens', 'Tokens', Palette],
  ['layers', 'Layers', Stack],
  ['pins', 'Pins', PushPin],
] as const

interface Props extends Omit<DesignInspectorSidebarProps, 'activeTab' | 'onTabChange'> {
  hideRail: boolean
  state: SnapshotFrom<typeof designFloatingUiMachine>
  send: ActorRefFrom<typeof designFloatingUiMachine>['send']
}

const PaletteBody = memo(function PaletteBody(props: DesignInspectorSidebarProps) {
  const instant = useInstantMotion()
  const present = useIsPresent()
  return (
    <motion.div
      {...stylex.props(styles.body)}
      inert={!present}
      initial={instant ? false : { height: 0, opacity: 0 }}
      animate={{ height: 'auto', opacity: 1 }}
      transition={{ duration: instant ? 0 : 0.16, ease: [0.23, 1, 0.32, 1] }}
      exit={instant ? undefined : { height: 0, opacity: 0, transition: { duration: 0.12, ease: [0.2, 0, 0, 1] } }}
    >
      <DesignInspectorSidebar {...props} />
    </motion.div>
  )
})

function measure(node: HTMLDivElement) {
  const layer = node.parentElement!.getBoundingClientRect()
  return { width: Math.round(layer.width), height: Math.round(layer.height), paletteHeight: node.offsetHeight }
}

export function DesignFloatingPalette({ state, send, hideRail, ...sidebar }: Props) {
  const { popup } = useContext(InspectorWindowContext)
  const ownerWindow = popup && !popup.closed ? popup : window
  const instant = useInstantMotion()
  const palette = useRef<HTMLDivElement>(null)
  const [geometry, move] = useMachine(paletteGeometryMachine)
  const onTabChange = useCallback((tab: DesignSidebarTab) => send({ type: 'OPEN', tab }), [send])
  const rail = state.matches('rail')
  const shaded = state.matches('shaded')
  const interacting = !geometry.matches('idle')

  useLayoutEffect(() => {
    const node = palette.current
    if (rail || !node || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (node.parentElement) move({ type: 'MEASURE', ...measure(node) })
    })
    observer.observe(node)
    observer.observe(node.parentElement!)
    return () => observer.disconnect()
  }, [rail, move])

  useLayoutEffect(() => {
    if (!interacting || rail) return
    const update = (e: PointerEvent) => move({ type: 'MOVE', x: e.clientX, y: e.clientY })
    const end = () => move({ type: 'END' })
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation()
        move({ type: 'CANCEL' })
      }
    }
    ownerWindow.addEventListener('pointermove', update)
    ownerWindow.addEventListener('pointerup', end)
    ownerWindow.addEventListener('pointercancel', end)
    ownerWindow.addEventListener('blur', end)
    ownerWindow.addEventListener('keydown', escape, true)
    return () => {
      ownerWindow.removeEventListener('pointermove', update)
      ownerWindow.removeEventListener('pointerup', end)
      ownerWindow.removeEventListener('pointercancel', end)
      ownerWindow.removeEventListener('blur', end)
      ownerWindow.removeEventListener('keydown', escape, true)
      end()
    }
  }, [interacting, rail, ownerWindow, move])

  function start(event: ReactPointerEvent<HTMLDivElement>, type: 'DRAG' | 'RESIZE') {
    if (!palette.current || interacting || event.isPrimary === false || event.button !== 0 || (event.target as Element).closest('button')) return
    event.preventDefault()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    move({ type, x: event.clientX, y: event.clientY, ...measure(palette.current) })
  }

  const transition = {
    initial: instant ? (false as const) : { opacity: 0, scale: 0.97 },
    animate: { opacity: 1, scale: 1 },
    transition: { duration: instant ? 0 : 0.15, ease: [0.23, 1, 0.32, 1] as const },
    exit: instant ? undefined : { opacity: 0, scale: 0.98, transition: { duration: 0.1, ease: [0.2, 0, 0, 1] as const } },
  }
  const maxWidth = geometry.context.width ? Math.min(MAX_WIDTH, Math.max(0, geometry.context.width - geometry.context.box.right - 12)) : MAX_WIDTH
  const surface = rail && hideRail ? null : rail ? (
    <motion.div key="rail" role="group" aria-label="Inspector tools" {...stylex.props(focus.card, styles.glass, styles.rail)} {...transition}>
      {tools.map(([tab, label, Icon]) => (
        <IconButton key={tab} size="small" label={label} xstyle={styles.tool} onClick={() => send({ type: 'OPEN', tab })}>
          <Icon size={15} />
          {tab === 'pins' && <span {...stylex.props(focus.count, styles.badge)}>{sidebar.pins.length}</span>}
        </IconButton>
      ))}
    </motion.div>
  ) : (
    <motion.div key="window" ref={palette} role="group" aria-label="Floating inspector" {...stylex.props(focus.card, styles.glass)} style={geometry.context.box} {...transition}>
      <div
        {...stylex.props(styles.header, geometry.matches('dragging') && styles.dragging)}
        title="Drag to move · Double-click to reset position"
        onPointerDown={(e) => start(e, 'DRAG')}
        onDoubleClick={(e) => {
          if (!(e.target as Element).closest('button')) move({ type: 'RESET' })
        }}
      >
        <DotsThree size={16} />
        <span {...stylex.props(styles.title)}>Inspector</span>
        <IconButton size="small" label={shaded ? 'Expand inspector' : 'Shade inspector'} aria-expanded={!shaded} xstyle={focus.icon} onClick={() => send({ type: 'SHADE' })}>
          {shaded ? <CaretDown size={13} /> : <Minus size={13} />}
        </IconButton>
        <IconButton size="small" label="Close inspector" xstyle={focus.icon} onClick={() => send({ type: 'CLOSE' })}>
          <X size={13} />
        </IconButton>
      </div>
      <AnimatePresence initial={false}>{!shaded && <PaletteBody {...sidebar} activeTab={state.context.tab} onTabChange={onTabChange} />}</AnimatePresence>
      <div
        role="separator"
        aria-label="Resize inspector"
        tabIndex={0}
        onKeyDown={(e) => {
          if (!palette.current || interacting || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
          e.preventDefault()
          move({ type: 'RESIZE', x: 0, y: 0, ...measure(palette.current) })
          move({ type: 'MOVE', x: e.key === 'ArrowLeft' ? -8 : 8, y: 0 })
          move({ type: 'END' })
        }}
        aria-orientation="vertical"
        aria-valuemin={Math.min(MIN_WIDTH, maxWidth)}
        aria-valuemax={maxWidth}
        aria-valuenow={geometry.context.box.width}
        {...stylex.props(styles.resize)}
        onPointerDown={(e) => start(e, 'RESIZE')}
      />
    </motion.div>
  )
  return instant ? surface : <AnimatePresence initial={false}>{surface}</AnimatePresence>
}

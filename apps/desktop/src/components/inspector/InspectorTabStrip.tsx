import { DropdownMenu, type DropdownMenuOption } from '@astryxdesign/core/DropdownMenu'
import { TransientMenu } from '../TransientMenu'
import * as stylex from '@stylexjs/stylex'
import { inspectorTabMarker, styles } from 'apex-ui/styles/inspector.stylex'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import { memo, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { useStableCallback } from '@/hooks/useStableCallback'
import type { InspectorTab } from '@/types/api'
import { ArrowSquareOut, X } from '../icons'
import { InspectorWindowContext } from '../InspectorWindow'
import { IconButton } from '../ui'
import { inspectorTabs } from './tabs'

const tabTransition = { duration: 0.15, ease: [0.23, 1, 0.32, 1] as const }

type FocusMode = 'keyboard' | 'pointer'
type FocusOptionsWithVisible = FocusOptions & { focusVisible?: boolean }

function focusTab(tab: HTMLButtonElement | null, mode: FocusMode) {
  if (!tab) return
  if (mode === 'keyboard') {
    tab.focus()
    return
  }
  if (tab.matches(':focus-visible')) tab.blur()
  tab.focus({ preventScroll: true, focusVisible: false } as FocusOptionsWithVisible)
}

const tabStripStyles = stylex.create({
  tabButton: {
    paddingInline: 10,
  },
  tabButtonClosable: {
    paddingInlineStart: 10,
    paddingInlineEnd: 4,
  },
  tabButtonCompact: {
    paddingInline: { default: 10, '@container inspector-tabs (width < 28em)': 4 },
  },
  tabButtonClosableCompact: {
    paddingInlineStart: { default: 10, '@container inspector-tabs (width < 28em)': 4 },
    paddingInlineEnd: { default: 4, '@container inspector-tabs (width < 28em)': 2 },
  },
  tabClose: {
    marginInlineEnd: 4,
  },
  tabCloseCompact: {
    marginInlineEnd: { default: 4, '@container inspector-tabs (width < 28em)': 2 },
  },
  contextAnchor: {
    position: 'absolute',
    inset: 0,
    pointerEvents: 'none',
  },
  menuEndContent: {
    display: 'inline-flex',
    alignItems: 'center',
    columnGap: 6,
    color: 'var(--text-tertiary)',
  },
})

const addButtonStyles = stylex.create({
  button: {
    alignSelf: 'center',
    position: 'relative',
    width: 20,
    height: 20,
    maxWidth: 20,
    maxHeight: 20,
    '--_button-radius': '999px',
    borderTopLeftRadius: '999px',
    borderTopRightRadius: '999px',
    borderBottomRightRadius: '999px',
    borderBottomLeftRadius: '999px',
    borderWidth: 0,
    backgroundColor: {
      default: 'transparent',
      '@media (hover: hover) and (pointer: fine)': { default: null, ':hover': 'transparent' },
    },
    '--inspector-add-bg': {
      default: 'var(--surface-subtle)',
      '@media (hover: hover) and (pointer: fine)': { default: null, ':hover': 'var(--surface-hover)' },
    },
    // Astryx paints its press layer on ::before. Extend only the hit target.
    '::after': { position: 'absolute', inset: '-7px -4px', content: '""' },
  },
  buttonOpen: {
    '--inspector-add-bg': 'var(--surface-selected)',
    backgroundColor: 'transparent',
    color: 'var(--text)',
  },
  glyph: {
    position: 'absolute',
    inset: 0,
    width: 20,
    height: 20,
    display: 'block',
    pointerEvents: 'none',
  },
})

const EMPTY_DETACHED_TABS: readonly InspectorTab[] = []

interface TabStripProps {
  openTabs: readonly InspectorTab[]
  detachedTabs?: readonly InspectorTab[]
  activeTab: InspectorTab
  counts: Partial<Record<InspectorTab, number>>
  browserActive: boolean
  instant: boolean
  instantIndicator: boolean
  onSelect(tab: InspectorTab, keyboard: boolean): void
  onClose(tab: InspectorTab): void
  onDetach?(tab: InspectorTab): void
}

function TabSlot({ children, instant, layoutDependency, ref, onClose, onContextMenu }: { children: ReactNode; instant: boolean; layoutDependency: string; ref?: Ref<HTMLDivElement>; onClose?: () => void; onContextMenu?: (event: React.MouseEvent<HTMLDivElement>) => void }) {
  const present = useIsPresent()
  if (!present && instant) return null
  return (
    <motion.div
      {...stylex.props(styles.inspectorTabSlot, inspectorTabMarker)}
      ref={ref}
      role="presentation"
      inert={!present}
      aria-hidden={!present || undefined}
      layout={instant ? false : 'position'}
      layoutDependency={layoutDependency}
      initial={instant ? false : { opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={instant ? undefined : { opacity: 0, scale: 0.95, transition: { duration: 0.1, ease: [0.2, 0, 0, 1] } }}
      transition={instant ? { duration: 0 } : tabTransition}
      onContextMenu={onContextMenu}
      onAuxClick={(event) => {
        if (event.button !== 1 || !onClose) return
        event.preventDefault()
        onClose()
      }}
    >
      {children}
    </motion.div>
  )
}

// Inspector recreates handlers and counts on each message. Keep event handlers current
// while letting the projected tab subtree skip renders with identical visible inputs.
export const InspectorTabStrip = memo(function InspectorTabStrip(props: TabStripProps) {
  const onSelect = useStableCallback(props.onSelect)
  const onClose = useStableCallback(props.onClose)
  const onDetachStable = useStableCallback((tab: InspectorTab) => props.onDetach?.(tab))
  return (
    <TabStripContent
      {...props}
      detachedTabs={props.detachedTabs ?? EMPTY_DETACHED_TABS}
      onSelect={onSelect}
      onClose={onClose}
      onDetach={props.onDetach ? onDetachStable : undefined}
    />
  )
})

function sameTabList(a: readonly InspectorTab[], b: readonly InspectorTab[]) {
  return a.length === b.length && a.every((id, i) => id === b[i])
}

function sameTabStrip(a: TabStripProps, b: TabStripProps) {
  return a.activeTab === b.activeTab && a.browserActive === b.browserActive &&
    a.instant === b.instant && a.instantIndicator === b.instantIndicator &&
    a.onSelect === b.onSelect && a.onClose === b.onClose && a.onDetach === b.onDetach &&
    sameTabList(a.openTabs, b.openTabs) &&
    sameTabList(a.detachedTabs ?? EMPTY_DETACHED_TABS, b.detachedTabs ?? EMPTY_DETACHED_TABS) &&
    inspectorTabs.every(({ id }) => a.counts[id] === b.counts[id])
}

const TabStripContent = memo(function TabStripContent({ openTabs, detachedTabs = EMPTY_DETACHED_TABS, activeTab, counts, browserActive, instant, instantIndicator, onSelect, onClose, onDetach }: TabStripProps) {
  const { popup } = useContext(InspectorWindowContext)
  const indicatorId = useId()
  const list = useRef<HTMLDivElement>(null)
  const group = useRef<HTMLDivElement>(null)
  const [capacity, setCapacity] = useState(inspectorTabs.length)
  const [contextTab, setContextTab] = useState<{ id: InspectorTab; openedAt: number } | null>(null)
  useLayoutEffect(() => {
    const node = group.current
    if (!node) return
    // Keep the selection and its close target reachable even in the smallest drawer.
    const measure = () => {
      if (!node.clientWidth) return
      setCapacity(Math.max(1, Math.floor((node.clientWidth - 24) / 44)))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [popup])
  const lastInput = useRef<FocusMode>('keyboard')
  const focusAfterChange = useRef<FocusMode | null>(null)
  // Track the active input modality so DropdownMenu's synthetic pointer clicks
  // (which dispatch `click` with `detail: 0`) do not paint a keyboard focus ring.
  useEffect(() => {
    const doc = popup?.document ?? document
    const onPointerDown = () => { lastInput.current = 'pointer' }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.altKey || event.ctrlKey || event.key === 'Shift') return
      lastInput.current = 'keyboard'
    }
    doc.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true })
    doc.addEventListener('keydown', onKeyDown, { capture: true, passive: true })
    return () => {
      doc.removeEventListener('pointerdown', onPointerDown, true)
      doc.removeEventListener('keydown', onKeyDown, true)
    }
  }, [popup])
  // Focus the replacement even when the last menu selection removes its own trigger,
  // while keeping pointer selections free of a keyboard focus ring.
  useLayoutEffect(() => {
    const mode = focusAfterChange.current
    if (!mode) return
    focusAfterChange.current = null
    focusTab(list.current?.querySelector<HTMLButtonElement>(`#inspector-tab-${activeTab}`) ?? null, mode)
  }, [activeTab, openTabs])

  useEffect(() => {
    if (contextTab && !openTabs.includes(contextTab.id)) setContextTab(null)
  }, [contextTab, openTabs])

  const visible = openTabs.slice(0, capacity)
  if (visible.length > 0 && openTabs.includes(activeTab) && !visible.includes(activeTab)) {
    visible[visible.length - 1] = activeTab
  }
  const available = inspectorTabs.filter(({ id }) => !visible.includes(id))
  const compact = visible.length >= 3
  const tabLayout = `${activeTab}:${openTabs.map((id) => `${id}=${counts[id] ?? 0}`).join(',')}`
  const tabs = visible.map((id) => {
    const index = openTabs.indexOf(id)
    const tab = inspectorTabs.find((entry) => entry.id === id)
    if (!tab) return null
    const selected = id === activeTab
    const close = id === 'summary' ? undefined : (keyboard: boolean) => {
      focusAfterChange.current = keyboard ? 'keyboard' : 'pointer'
      onClose(id)
    }
    const menuItems: DropdownMenuOption[] = []
    if (onDetach) {
      menuItems.push({
        id: 'detach',
        label: `Detach ${tab.label} tab`,
        icon: <ArrowSquareOut size={14} aria-hidden="true" />,
        onClick: () => {
          setContextTab(null)
          onDetach(id)
        },
      })
    }
    if (close) {
      menuItems.push({
        id: 'close',
        label: `Close ${tab.label} tab`,
        icon: <X size={14} aria-hidden="true" />,
        onClick: () => {
          setContextTab(null)
          close(false)
        },
      })
    }
    return (
      <TabSlot
        key={id}
        instant={instant}
        layoutDependency={tabLayout}
        onClose={close ? () => close(false) : undefined}
        onContextMenu={menuItems.length > 0 ? (event) => {
          event.preventDefault()
          setContextTab({ id: id, openedAt: event.timeStamp })
        } : undefined}
      >
        <button
          id={`inspector-tab-${id}`}
          type="button"
          role="tab"
          aria-label={tab.label}
          aria-selected={selected}
          aria-controls={`inspector-panel-${id}`}
          tabIndex={selected ? 0 : -1}
          className={`${selected ? 'is-active ' : ''}${stylex.props(
            styles.inspectorTabButton,
            close
              ? (compact ? tabStripStyles.tabButtonClosableCompact : tabStripStyles.tabButtonClosable)
              : (compact ? tabStripStyles.tabButtonCompact : tabStripStyles.tabButton),
          ).className ?? ''}`}
          title={counts[id] ? `${tab.label} (${counts[id]})` : tab.label}
          onClick={(event) => onSelect(id, event.detail === 0)}
          onKeyDown={(event) => {
            let next: number
            if (event.key === 'ArrowRight') next = (index + 1) % openTabs.length
            else if (event.key === 'ArrowLeft') next = (index - 1 + openTabs.length) % openTabs.length
            else if (event.key === 'Home') next = 0
            else if (event.key === 'End') next = openTabs.length - 1
            else return
            event.preventDefault()
            if (openTabs[next] === activeTab) return
            focusAfterChange.current = 'keyboard'
            onSelect(openTabs[next], true)
          }}
        >
          <tab.Icon {...stylex.props(styles.inspectorTabIcon)} size={16} aria-hidden="true" />
          <span className={`inspector__tab-label ${stylex.props(styles.inspectorTabLabel).className ?? ''}`}>{tab.label}</span>
          {id === 'browser' && browserActive && !selected ? <span className={`inspector__browser-activity ${stylex.props(styles.inspectorBrowserActivity, styles.inspectorTabActivity).className ?? ''}`} aria-label="Browser activity" /> : null}
          {counts[id] ? <span className={`inspector__tab-count ${stylex.props(styles.inspectorTabCount, styles.inspectorTabBadge).className ?? ''}`}>{counts[id]}</span> : null}
        </button>
        {close ? <IconButton label={`Close ${tab.label} tab`} size="small" xstyle={[styles.inspectorTabClose, compact ? tabStripStyles.tabCloseCompact : tabStripStyles.tabClose, selected && styles.inspectorTabCloseActive]} onClick={(event) => close(event.detail === 0 && lastInput.current === 'keyboard')}><X size={12} /></IconButton> : null}
        {selected ? <motion.span layoutId={indicatorId} layoutDependency={tabLayout} {...stylex.props(styles.inspectorTabIndicator)} transition={instantIndicator ? { duration: 0 } : tabTransition} /> : null}
        <AnimatePresence initial={false}>
          {contextTab?.id === id && menuItems.length > 0 ? (
            <TransientMenu key={contextTab.openedAt}
              presentation="popover"
              placement="below"
              alignment="start"
              menuWidth={172}
              onOpenChange={(open) => { if (!open) setContextTab(null) }}
              renderTrigger={(trigger) => <span ref={trigger.ref} aria-hidden="true" {...stylex.props(tabStripStyles.contextAnchor)} />}
              items={menuItems}
            />
          ) : null}
        </AnimatePresence>
      </TabSlot>
    )
  })

  return (
    <div ref={group} {...stylex.props(styles.inspectorTabGroup)}>
      <div
        ref={list}
        role="tablist"
        aria-label="Inspector views"
        {...stylex.props(styles.inspectorTabList, tabs.length === 2 && styles.inspectorTwoTabs, tabs.length === 3 && styles.inspectorThreeTabs, tabs.length === 4 && styles.inspectorFourTabs, tabs.length >= 5 && styles.inspectorManyTabs)}
      >
        {/* Keep button nodes mounted when a pointer press ends keyboard navigation. */}
        <AnimatePresence initial={false} mode="popLayout">{tabs}</AnimatePresence>
      </div>
      {available.length > 0 ? (
        <DropdownMenu
          key={popup ? 'detached' : 'docked'}
          presentation="popover"
          placement="below"
          alignment="start"
          menuWidth={172}
          renderTrigger={(props) => (
            <IconButton
              {...props}
              // Astryx tracks in-flight presses in the opener. In the popup, open on click
              // so native light dismiss cannot close the popover on the same pointerup.
              onPointerDown={popup ? undefined : props.onPointerDown}
              label="Add inspector tab"
              size="small"
              xstyle={[addButtonStyles.button, props['aria-expanded'] && addButtonStyles.buttonOpen]}
            >
              <svg {...stylex.props(addButtonStyles.glyph)} width={20} height={20} viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false">
                <circle cx="10" cy="10" r="9.25" fill="var(--inspector-add-bg, var(--surface-subtle))" stroke="var(--edge)" strokeWidth="1" />
                <path d="M10 6.25V13.75M6.25 10H13.75" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
              </svg>
            </IconButton>
          )}
          items={available.map(({ id, label, Icon }) => {
            const isDetached = detachedTabs.includes(id)
            const badge = counts[id]
              ? <span {...stylex.props(styles.inspectorTabCount)} aria-hidden="true">{counts[id]}</span>
              : id === 'browser' && browserActive
                ? <span {...stylex.props(styles.inspectorBrowserActivity)} aria-label="Browser activity" />
                : null
            return {
              id,
              label,
              icon: <Icon size={16} aria-hidden="true" />,
              endContent: isDetached || badge ? (
                <span {...stylex.props(tabStripStyles.menuEndContent)}>
                  {badge}
                  {isDetached ? <ArrowSquareOut size={13} aria-label="Open in separate window" /> : null}
                </span>
              ) : undefined,
              onClick: (event) => {
                const keyboard = event.detail === 0 && lastInput.current === 'keyboard'
                if (!isDetached) focusAfterChange.current = keyboard ? 'keyboard' : 'pointer'
                onSelect(id, keyboard)
              },
            }
          })}
        />
      ) : null}
    </div>
  )
}, sameTabStrip)

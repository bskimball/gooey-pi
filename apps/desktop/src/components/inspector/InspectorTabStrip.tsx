import { DropdownMenu } from '@astryxdesign/core/DropdownMenu'
import * as stylex from '@stylexjs/stylex'
import { inspectorTabMarker, styles } from 'apex-ui/styles/inspector.stylex'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import { useId, useLayoutEffect, useRef, type ReactNode, type Ref } from 'react'
import type { InspectorTab } from '@/types/api'
import { Plus, X } from '../icons'
import { IconButton } from '../ui'
import { inspectorTabs } from './tabs'

const tabTransition = { duration: 0.15, ease: [0.23, 1, 0.32, 1] as const }

interface TabStripProps {
  openTabs: readonly InspectorTab[]
  activeTab: InspectorTab
  counts: Partial<Record<InspectorTab, number>>
  browserActive: boolean
  instant: boolean
  instantIndicator: boolean
  onSelect(tab: InspectorTab, keyboard: boolean): void
  onClose(tab: InspectorTab): void
}

function TabSlot({ children, instant, ref, onClose }: { children: ReactNode; instant: boolean; ref?: Ref<HTMLDivElement>; onClose?: () => void }) {
  const present = useIsPresent()
  return (
    <motion.div
      {...stylex.props(styles.inspectorTabSlot, inspectorTabMarker)}
      ref={ref}
      role="presentation"
      inert={!present}
      aria-hidden={!present || undefined}
      layout={instant ? false : 'position'}
      initial={instant ? false : { opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={instant ? undefined : { opacity: 0, scale: 0.95, transition: { duration: 0.1, ease: [0.2, 0, 0, 1] } }}
      transition={instant ? { duration: 0 } : tabTransition}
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

export function InspectorTabStrip({ openTabs, activeTab, counts, browserActive, instant, instantIndicator, onSelect, onClose }: TabStripProps) {
  const indicatorId = useId()
  const list = useRef<HTMLDivElement>(null)
  const focusAfterChange = useRef(false)
  // Focus the replacement even when the last menu selection removes its own trigger.
  useLayoutEffect(() => {
    if (!focusAfterChange.current) return
    focusAfterChange.current = false
    list.current?.querySelector<HTMLButtonElement>(`#inspector-tab-${activeTab}`)?.focus()
  }, [activeTab, openTabs])

  const unopened = inspectorTabs.filter(({ id }) => !openTabs.includes(id))
  const tabs = openTabs.map((id, index) => {
    const tab = inspectorTabs.find((entry) => entry.id === id)
    if (!tab) return null
    const selected = id === activeTab
    const close = id === 'summary' ? undefined : () => {
      focusAfterChange.current = true
      onClose(id)
    }
    return (
      <TabSlot key={id} instant={instant} onClose={close}>
        <button
          id={`inspector-tab-${id}`}
          type="button"
          role="tab"
          aria-label={tab.label}
          aria-selected={selected}
          aria-controls={`inspector-panel-${id}`}
          tabIndex={selected ? 0 : -1}
          className={`${selected ? 'is-active ' : ''}${stylex.props(styles.inspectorTabButton).className ?? ''}`}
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
            focusAfterChange.current = true
            onSelect(openTabs[next], true)
          }}
        >
          <tab.Icon {...stylex.props(styles.inspectorTabIcon)} size={16} aria-hidden="true" />
          <span className={`inspector__tab-label ${stylex.props(styles.inspectorTabLabel).className ?? ''}`}>{tab.label}</span>
          {id === 'browser' && browserActive && !selected ? <span className={`inspector__browser-activity ${stylex.props(styles.inspectorBrowserActivity, styles.inspectorTabActivity).className ?? ''}`} aria-label="Browser activity" /> : null}
          {counts[id] ? <span className={`inspector__tab-count ${stylex.props(styles.inspectorTabCount, styles.inspectorTabBadge).className ?? ''}`}>{counts[id]}</span> : null}
        </button>
        {close ? <IconButton label={`Close ${tab.label} tab`} size="small" xstyle={[styles.inspectorTabClose, selected && styles.inspectorTabCloseActive]} onClick={close}><X size={12} /></IconButton> : null}
        {selected ? <motion.span layoutId={indicatorId} {...stylex.props(styles.inspectorTabIndicator)} transition={instantIndicator ? { duration: 0 } : tabTransition} /> : null}
      </TabSlot>
    )
  })

  return (
    <div {...stylex.props(styles.inspectorTabGroup)}>
      <div
        ref={list}
        role="tablist"
        aria-label="Inspector views"
        {...stylex.props(styles.inspectorTabList, tabs.length === 3 && styles.inspectorThreeTabs, tabs.length === 4 && styles.inspectorFourTabs, tabs.length >= 5 && styles.inspectorManyTabs)}
      >
        {instant ? tabs : <AnimatePresence initial={false} mode="popLayout">{tabs}</AnimatePresence>}
      </div>
      {unopened.length > 0 ? (
        <DropdownMenu
          presentation="popover"
          placement="below"
          alignment="start"
          menuWidth={160}
          renderTrigger={(props) => (
            <IconButton {...props} label="Add inspector tab" size="small" xstyle={[styles.inspectorTabAdd, props['aria-expanded'] && styles.inspectorTabAddOpen]}>
              <Plus size={12} />
            </IconButton>
          )}
          items={unopened.map(({ id, label, Icon }) => ({
            id,
            label,
            icon: <Icon size={16} aria-hidden="true" />,
            endContent: counts[id] ? <span {...stylex.props(styles.inspectorTabCount)} aria-hidden="true">{counts[id]}</span>
              : id === 'browser' && browserActive ? <span {...stylex.props(styles.inspectorBrowserActivity)} aria-label="Browser activity" /> : undefined,
            onClick: (event) => {
              focusAfterChange.current = true
              onSelect(id, event.detail === 0)
            },
          }))}
        />
      ) : null}
    </div>
  )
}

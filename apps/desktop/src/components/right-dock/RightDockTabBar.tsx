import { scrollTabStrip, useHorizontalTabStrip } from '../useHorizontalTabStrip'
import { DropdownMenu, type DropdownMenuOption } from '@astryxdesign/core/DropdownMenu'
import { TransientMenu } from '../TransientMenu'
import { Popover } from '@astryxdesign/core/Popover'
import * as stylex from '@stylexjs/stylex'
import type { RightDockPane, RightDockTabId } from 'apex-core/right-dock-layout'
import {
  dockAddRowMarker,
  dockHeaderMarker,
  dockTabMarker,
  styles,
} from 'apex-ui/styles/right-dock.stylex'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type Ref,
} from 'react'
import { useInstantMotion } from '../ContentMotion'
import {
  ArrowCounterClockwise,
  ArrowSquareOut,
  ArrowsInSimple,
  ArrowsOutSimple,
  Check,
  Columns,
  DotsThree,
  Equals,
  Rows,
  X,
} from '../icons'
import { ApexButton, IconButton } from '../ui'
import {
  SPLIT_X_MAX_REASON,
  SPLIT_X_NARROW_REASON,
  SPLIT_Y_MAX_REASON,
} from './rightDockDragMachine'
import {
  RIGHT_DOCK_TAB_LIST,
  getRightDockTabMeta,
  getSpecialistIdFromDockTab,
  type RightDockSpecialistTabInfo,
  type RightDockSplitAxis,
} from './rightDockTabs'
import { specialistStatusLabel } from '@/lib/specialist-status'

const TAB_TRANSITION = { duration: 0.15, ease: [0.23, 1, 0.32, 1] as const }
const TAB_EXIT_TRANSITION = { duration: 0.1, ease: [0.2, 0, 0, 1] as const }

const statusPulse = stylex.keyframes({
  '50%': { opacity: 0.45 },
})

const specialistTabStyles = stylex.create({
  dot: {
    width: 7,
    height: 7,
    borderRadius: '50%',
    flexShrink: 0,
    backgroundColor: 'var(--text-tertiary)',
  },
  dotRunning: {
    backgroundColor: 'var(--apex)',
    boxShadow: '0 0 0 2px color-mix(in srgb, var(--apex) 24%, transparent)',
    animationName: { default: statusPulse, '@media (prefers-reduced-motion: reduce)': 'none' },
    animationDuration: '1.8s',
    animationTimingFunction: 'ease-in-out',
    animationIterationCount: 'infinite',
  },
  dotWaiting: {
    backgroundColor: 'var(--warning)',
    boxShadow: '0 0 0 2px color-mix(in srgb, var(--warning) 24%, transparent)',
  },
  dotDone: {
    backgroundColor: 'var(--success)',
  },
  dotError: {
    backgroundColor: 'var(--danger)',
  },
  sectionHeading: {
    paddingTop: 6,
    paddingBottom: 3,
    paddingInline: 8,
    marginTop: 4,
    borderTopWidth: 1,
    borderTopStyle: 'solid',
    borderTopColor: 'var(--border-subtle)',
    fontSize: 'var(--fs-micro)',
    fontWeight: 600,
    letterSpacing: '0.04em',
    textTransform: 'uppercase',
    color: 'var(--text-tertiary)',
  },
})

export interface RightDockTabBarProps {
  pane: RightDockPane
  isActivePane: boolean
  isMaximized: boolean
  visiblePaneCount: number
  canSplitX: boolean
  canFitTwoColumns: boolean
  canSplitY: boolean
  canClosePane: boolean
  canCloseTab(tab: RightDockTabId): boolean
  detachedTabs?: readonly RightDockTabId[]
  openInOtherPanes?: readonly RightDockTabId[]
  counts?: Partial<Record<RightDockTabId, number>>
  specialistTabs?: ReadonlyMap<RightDockTabId, RightDockSpecialistTabInfo>
  browserActive?: boolean
  draggingTab?: RightDockTabId | null
  tabDropIndicatorX?: number | null
  instant?: boolean
  headerRef?: Ref<HTMLDivElement>
  onSelectTab(tab: RightDockTabId): void
  onCloseTab(tab: RightDockTabId): void
  onCloseOtherTabs(keepTab: RightDockTabId): void
  onAddTab(tab: RightDockTabId): void
  onSplitWithTab(axis: RightDockSplitAxis, tab: RightDockTabId): void
  onSplitPane(axis: RightDockSplitAxis): void
  onDetachTab?(tab: RightDockTabId): void
  onRedockSpecialistToHub?(specialistId: string): void
  onToggleMaximize?(): void
  onEqualizePanes?(): void
  onClosePane?(): void
  onPromoteEphemeralPane?(): void
  onFocusPane(): void
  onTabPointerDown?(
    tab: RightDockTabId,
    paneId: string,
    event: ReactPointerEvent<HTMLButtonElement>,
  ): void
}

function DockTabSlot({
  ref,
  tab,
  hasBadge,
  children,
  instant,
  layoutDependency,
  onMiddleClose,
  onContextMenu,
}: {
  ref?: Ref<HTMLDivElement>
  tab: RightDockTabId
  hasBadge: boolean
  children: ReactNode
  instant: boolean
  layoutDependency: string
  onMiddleClose?: () => void
  onContextMenu?: (event: ReactMouseEvent<HTMLDivElement>) => void
}) {
  const present = useIsPresent()
  if (!present && instant) return null
  return (
    <motion.div
      ref={ref}
      {...stylex.props(styles.tabSlot, hasBadge && styles.tabSlotWithBadge, dockTabMarker)}
      data-dock-tab-slot={present ? tab : undefined}
      role="presentation"
      inert={!present}
      aria-hidden={!present || undefined}
      layout={instant ? false : 'position'}
      layoutDependency={layoutDependency}
      initial={instant ? false : { opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={instant ? undefined : { opacity: 0, scale: 0.95, transition: TAB_EXIT_TRANSITION }}
      transition={instant ? { duration: 0 } : TAB_TRANSITION}
      onContextMenu={onContextMenu}
      onMouseDown={event => {
        // Chromium can start autoscroll instead of dispatching auxclick on a scrollable strip.
        if (event.button === 1 && onMiddleClose) event.preventDefault()
      }}
      onAuxClick={(event) => {
        if (event.button !== 1 || !onMiddleClose) return
        event.preventDefault()
        onMiddleClose()
      }}
    >
      {children}
    </motion.div>
  )
}

const EMPTY_TABS: readonly RightDockTabId[] = []

export const RightDockTabBar = memo(function RightDockTabBar({
  pane,
  isActivePane,
  isMaximized,
  visiblePaneCount,
  canSplitX,
  canFitTwoColumns,
  canSplitY,
  canClosePane,
  canCloseTab,
  detachedTabs = EMPTY_TABS,
  openInOtherPanes = EMPTY_TABS,
  counts,
  specialistTabs,
  browserActive = false,
  draggingTab = null,
  tabDropIndicatorX = null,
  instant: instantProp = false,
  headerRef,
  onSelectTab,
  onCloseTab,
  onCloseOtherTabs,
  onAddTab,
  onSplitWithTab,
  onSplitPane,
  onDetachTab,
  onRedockSpecialistToHub,
  onToggleMaximize,
  onEqualizePanes,
  onClosePane,
  onPromoteEphemeralPane,
  onFocusPane,
  onTabPointerDown,
}: RightDockTabBarProps) {
  const reducedMotion = useInstantMotion()
  const instant = instantProp || reducedMotion
  const indicatorId = useId()
  const tabOrder = JSON.stringify(pane.tabs)
  const tabListRef = useHorizontalTabStrip(pane.activeTab, tabOrder)

  const pointerInput = useRef(false)
  const restoreFocus = useRef(false)
  useEffect(() => {
    const pointer = () => { pointerInput.current = true }
    const keyboard = () => { pointerInput.current = false }
    document.addEventListener('pointerdown', pointer, true)
    document.addEventListener('keydown', keyboard, true)
    return () => {
      document.removeEventListener('pointerdown', pointer, true)
      document.removeEventListener('keydown', keyboard, true)
    }
  }, [])
  useLayoutEffect(() => {
    const list = tabListRef.current
    const selected = list?.querySelector<HTMLButtonElement>('[data-dock-tab-slot] [aria-selected="true"]')
    if (!restoreFocus.current) return
    restoreFocus.current = false
    if (pointerInput.current) selected?.focus({ preventScroll: true, focusVisible: false } as FocusOptions)
    else selected?.focus()
  }, [tabOrder, pane.activeTab, tabListRef])

  const [addPopoverOpen, setAddPopoverOpen] = useState(false)
  const [overflowOpen, setOverflowOpen] = useState(false)
  const [contextTab, setContextTab] = useState<{ id: RightDockTabId; openedAt: number } | null>(null)

  useEffect(() => {
    if (contextTab && !pane.tabs.includes(contextTab.id)) {
      setContextTab(null)
    }
  }, [contextTab, pane.tabs])

  const splitXDisabledReason = !canFitTwoColumns ? SPLIT_X_NARROW_REASON : SPLIT_X_MAX_REASON
  const availableTabs = RIGHT_DOCK_TAB_LIST.filter((entry) => !pane.tabs.includes(entry.id))
  const availableSpecialistTabs = specialistTabs
    ? [...specialistTabs.values()].filter((entry) => !pane.tabs.includes(entry.tabId))
    : []
  const isMultiPane = visiblePaneCount > 1
  const layoutDependency = `${pane.activeTab}:${pane.tabs.map((id) => `${id}=${counts?.[id] ?? 0}`).join(',')}`

  const handleTabKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    tabIndex: number,
  ) => {
    if (pane.tabs.length <= 1) return
    let nextIndex = -1
    if (event.key === 'ArrowRight') nextIndex = (tabIndex + 1) % pane.tabs.length
    else if (event.key === 'ArrowLeft') nextIndex = (tabIndex - 1 + pane.tabs.length) % pane.tabs.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = pane.tabs.length - 1
    else return

    event.preventDefault()
    const nextTab = pane.tabs[nextIndex]
    if (!nextTab) return
    onSelectTab(nextTab)
    const buttons = tabListRef.current?.querySelectorAll<HTMLButtonElement>('[data-dock-tab-slot] [data-dock-tab]')
    if (buttons) Array.from(buttons).find(button => button.dataset.dockTab === nextTab)?.focus()
  }

  const overflowItems: DropdownMenuOption[] = [
    {
      id: 'split-right',
      label: 'Split Right',
      description: !canSplitX ? splitXDisabledReason : undefined,
      icon: <Columns size={14} aria-hidden="true" />,
      isDisabled: !canSplitX,
      onClick: () => onSplitPane('x'),
    },
    {
      id: 'split-down',
      label: 'Split Down',
      description: !canSplitY ? SPLIT_Y_MAX_REASON : undefined,
      icon: <Rows size={14} aria-hidden="true" />,
      isDisabled: !canSplitY,
      onClick: () => onSplitPane('y'),
    },
  ]
  if (onDetachTab) {
    overflowItems.push({
      id: 'detach-tab',
      label: 'Detach Tab',
      icon: <ArrowSquareOut size={14} aria-hidden="true" />,
      onClick: () => onDetachTab(pane.activeTab),
    })
  }
  if (isMultiPane && onEqualizePanes) {
    overflowItems.push({
      id: 'equalize-panes',
      label: 'Equalize Panes',
      icon: <Equals size={14} aria-hidden="true" />,
      onClick: onEqualizePanes,
    })
  }
  if (canClosePane && onClosePane) {
    overflowItems.push({ type: 'divider' })
    overflowItems.push({
      id: 'close-pane',
      label: 'Close Pane',
      icon: <X size={14} aria-hidden="true" />,
      variant: 'destructive',
      onClick: onClosePane,
    })
  }

  return (
    <div
      ref={headerRef}
      data-dock-pane-header={pane.id}
      {...stylex.props(
        dockHeaderMarker,
        styles.tabBar,
        isMultiPane && isActivePane && styles.tabBarActiveMulti,
      )}
      onPointerDown={onFocusPane}
    >
      <div {...stylex.props(styles.tabCluster)}>
        <motion.div
          layoutScroll
          ref={tabListRef}
          onWheel={scrollTabStrip}
          role="tablist"
          aria-label="Dock pane tabs"
          {...stylex.props(styles.tabList)}
        >
          <AnimatePresence initial={false} mode="popLayout">
            {pane.tabs.map((tabId, tabIndex) => {
              const meta = getRightDockTabMeta(tabId, specialistTabs)
              const specInfo = specialistTabs?.get(tabId)
              const specialistId = getSpecialistIdFromDockTab(tabId)
              const selected = tabId === pane.activeTab
              const closable = canCloseTab(tabId)
              // Keep the default Overview header quiet. Middle-click and its menu still close the last tab.
              const showClose = closable && (tabId !== 'summary' || isMultiPane || pane.tabs.length > 1)
              const count = counts?.[tabId]
              const isDraggingThis = draggingTab === tabId

              const contextItems: DropdownMenuOption[] = [
                {
                  id: 'ctx-split-right',
                  label: 'Split Right',
                  description: !canSplitX ? splitXDisabledReason : undefined,
                  icon: <Columns size={14} aria-hidden="true" />,
                  isDisabled: !canSplitX,
                  onClick: () => {
                    setContextTab(null)
                    onSplitWithTab('x', tabId)
                  },
                },
                {
                  id: 'ctx-split-down',
                  label: 'Split Down',
                  description: !canSplitY ? SPLIT_Y_MAX_REASON : undefined,
                  icon: <Rows size={14} aria-hidden="true" />,
                  isDisabled: !canSplitY,
                  onClick: () => {
                    setContextTab(null)
                    onSplitWithTab('y', tabId)
                  },
                },
              ]
              if (onDetachTab) {
                contextItems.push({
                  id: 'ctx-detach',
                  label: 'Move to New Window',
                  icon: <ArrowSquareOut size={14} aria-hidden="true" />,
                  onClick: () => {
                    setContextTab(null)
                    onDetachTab(tabId)
                  },
                })
              }
              if (specialistId && onRedockSpecialistToHub) {
                contextItems.push({
                  id: 'ctx-return-hub',
                  label: 'Return to Agents',
                  icon: <ArrowCounterClockwise size={14} aria-hidden="true" />,
                  onClick: () => {
                    setContextTab(null)
                    onRedockSpecialistToHub(specialistId)
                  },
                })
              }
              if (closable || pane.tabs.length > 1) {
                contextItems.push({ type: 'divider' })
              }
              if (closable) {
                contextItems.push({
                  id: 'ctx-close',
                  label: 'Close Tab',
                  icon: <X size={14} aria-hidden="true" />,
                  onClick: () => {
                    setContextTab(null)
                    onCloseTab(tabId)
                  },
                })
              }
              if (pane.tabs.length > 1) {
                contextItems.push({
                  id: 'ctx-close-others',
                  label: 'Close Other Tabs',
                  onClick: () => {
                    setContextTab(null)
                    onCloseOtherTabs(tabId)
                  },
                })
              }

              const titleText = specInfo
                ? `${specInfo.label}${specInfo.model ? ` · ${specInfo.model}` : ''} · ${specialistStatusLabel[specInfo.status]}${specInfo.mission ? `\n${specInfo.mission}` : ''}`
                : count
                  ? `${meta.label} (${count})`
                  : meta.label

              return (
                <DockTabSlot
                  key={tabId}
                  tab={tabId}
                  hasBadge={Boolean(count) || (tabId === 'browser' && browserActive && !selected)}
                  instant={instant}
                  layoutDependency={layoutDependency}
                  onMiddleClose={closable ? () => {
                    restoreFocus.current = selected && Boolean(tabListRef.current?.contains(document.activeElement))
                    onCloseTab(tabId)
                  } : undefined}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    onFocusPane()
                    setContextTab({ id: tabId, openedAt: event.timeStamp })
                  }}
                >
                  <button
                    id={`right-dock-tab-${pane.id}-${tabId}`}
                    type="button"
                    role="tab"
                    data-dock-tab={tabId}
                    data-specialist-status={specInfo?.status}
                    aria-label={meta.label}
                    aria-selected={selected}
                    aria-controls={`right-dock-panel-${tabId}`}
                    tabIndex={selected ? 0 : -1}
                    title={titleText}
                    {...stylex.props(
                      styles.tabButton,
                      showClose && styles.tabButtonClosable,
                      selected &&
                        (isActivePane || !isMultiPane
                          ? styles.tabButtonActive
                          : styles.tabButtonActiveInactivePane),
                      isDraggingThis && styles.tabButtonDragging,
                    )}
                    onClick={() => onSelectTab(tabId)}
                    onKeyDown={(event) => handleTabKeyDown(event, tabIndex)}
                    onPointerDown={(event) => onTabPointerDown?.(tabId, pane.id, event)}
                  >
                    {specInfo ? (
                      <span
                        aria-hidden="true"
                        {...stylex.props(
                          specialistTabStyles.dot,
                          specInfo.status === 'running' && specialistTabStyles.dotRunning,
                          specInfo.status === 'waiting' && specialistTabStyles.dotWaiting,
                          specInfo.status === 'done' && specialistTabStyles.dotDone,
                          specInfo.status === 'error' && specialistTabStyles.dotError,
                        )}
                      />
                    ) : (
                      <meta.Icon size={14} {...stylex.props(styles.tabIcon)} aria-hidden="true" />
                    )}
                    <span {...stylex.props(styles.tabLabel)}>{meta.label}</span>
                    {tabId === 'browser' && browserActive && !selected ? (
                      <span
                        {...stylex.props(styles.tabActivityDot)}
                        aria-label="Browser activity"
                      />
                    ) : null}
                    {count ? (
                      <span {...stylex.props(styles.tabCount)} aria-hidden="true">
                        {count}
                      </span>
                    ) : null}
                  </button>
                  {showClose ? (
                    <IconButton
                      label={`Close ${meta.label} tab`}
                      size="small"
                      xstyle={[styles.tabClose, selected && styles.tabCloseActive]}
                      onClick={(event) => {
                        event.stopPropagation()
                        restoreFocus.current = true
                        onCloseTab(tabId)
                      }}
                    >
                      <X size={11} />
                    </IconButton>
                  ) : null}
                  {selected ? (
                    <motion.span
                      layoutId={indicatorId}
                      layoutDependency={layoutDependency}
                      {...stylex.props(styles.tabIndicator)}
                      transition={instant ? { duration: 0 } : TAB_TRANSITION}
                    />
                  ) : null}
                  <AnimatePresence initial={false}>
                    {contextTab?.id === tabId ? (
                      <TransientMenu key={contextTab.openedAt}
                        presentation="popover"
                        placement="below"
                        alignment="start"
                        menuWidth={196}
                        onOpenChange={(open) => {
                          if (!open) setContextTab(null)
                        }}
                        renderTrigger={(trigger) => (
                          <span
                            ref={trigger.ref}
                            aria-hidden="true"
                            {...stylex.props(styles.tabContextAnchor)}
                          />
                        )}
                        items={contextItems}
                      />
                    ) : null}
                  </AnimatePresence>
                </DockTabSlot>
              )
            })}
          </AnimatePresence>
        </motion.div>

        {availableTabs.length > 0 || availableSpecialistTabs.length > 0 ? (
          <Popover
            presentation="popover"
            placement="below"
            alignment="start"
            padding={1}
            width={268}
            label="Add tool tab"
            isOpen={addPopoverOpen}
            onOpenChange={setAddPopoverOpen}
            content={
              <div {...stylex.props(styles.addPopoverList)} role="group" aria-label="Available tools">
                {availableTabs.map((entry) => {
                  const isDetached = detachedTabs.includes(entry.id)
                  const isOpenElsewhere = openInOtherPanes.includes(entry.id)
                  const count = counts?.[entry.id]
                  return (
                    <div
                      key={entry.id}
                      data-add-tab-row={entry.id}
                      {...stylex.props(dockAddRowMarker, styles.addPopoverRow)}
                    >
                      <ApexButton
                        variant="quiet"
                        compact
                        label={entry.label}
                        icon={<entry.Icon size={14} aria-hidden="true" />}
                        xstyle={styles.addPopoverPrimary}
                        onClick={() => {
                          setAddPopoverOpen(false)
                          restoreFocus.current = !isDetached && !isOpenElsewhere
                          onAddTab(entry.id)
                        }}
                      >
                        <span {...stylex.props(styles.addPopoverRowText)}>
                          <span {...stylex.props(styles.addPopoverLabel)}>{entry.label}</span>
                          {count ? (
                            <span {...stylex.props(styles.tabCount)} aria-hidden="true">
                              {count}
                            </span>
                          ) : null}
                          {isDetached ? (
                            <span {...stylex.props(styles.addPopoverStatus)}>Window</span>
                          ) : isOpenElsewhere ? (
                            <span {...stylex.props(styles.addPopoverStatus)}>Open</span>
                          ) : null}
                        </span>
                      </ApexButton>

                      <div {...stylex.props(styles.addPopoverActions)}>
                        <IconButton
                          label={`Split ${entry.label} right`}
                          title={canSplitX ? `Split ${entry.label} right` : splitXDisabledReason}
                          disabled={!canSplitX}
                          size="small"
                          xstyle={styles.addPopoverActionBtn}
                          onClick={(event) => {
                            event.stopPropagation()
                            setAddPopoverOpen(false)
                            onSplitWithTab('x', entry.id)
                          }}
                        >
                          <Columns size={13} />
                        </IconButton>
                        <IconButton
                          label={`Split ${entry.label} down`}
                          title={canSplitY ? `Split ${entry.label} down` : SPLIT_Y_MAX_REASON}
                          disabled={!canSplitY}
                          size="small"
                          xstyle={styles.addPopoverActionBtn}
                          onClick={(event) => {
                            event.stopPropagation()
                            setAddPopoverOpen(false)
                            onSplitWithTab('y', entry.id)
                          }}
                        >
                          <Rows size={13} />
                        </IconButton>
                        {onDetachTab ? (
                          <IconButton
                            label={`Open ${entry.label} in new window`}
                            title={`Open ${entry.label} in new window`}
                            size="small"
                            xstyle={styles.addPopoverActionBtn}
                            onClick={(event) => {
                              event.stopPropagation()
                              setAddPopoverOpen(false)
                              onDetachTab(entry.id)
                            }}
                          >
                            <ArrowSquareOut size={13} />
                          </IconButton>
                        ) : null}
                      </div>
                    </div>
                  )
                })}
                {availableSpecialistTabs.length > 0 ? (
                  <>
                    <div {...stylex.props(specialistTabStyles.sectionHeading)}>Sub-agents</div>
                    {availableSpecialistTabs.map((entry) => {
                      const isDetached = detachedTabs.includes(entry.tabId)
                      const isOpenElsewhere = openInOtherPanes.includes(entry.tabId)
                      return (
                        <div
                          key={entry.tabId}
                          data-add-tab-row={entry.tabId}
                          {...stylex.props(dockAddRowMarker, styles.addPopoverRow)}
                        >
                          <ApexButton
                            variant="quiet"
                            compact
                            label={entry.label}
                            icon={
                              <span
                                aria-hidden="true"
                                {...stylex.props(
                                  specialistTabStyles.dot,
                                  entry.status === 'running' && specialistTabStyles.dotRunning,
                                  entry.status === 'waiting' && specialistTabStyles.dotWaiting,
                                  entry.status === 'done' && specialistTabStyles.dotDone,
                                  entry.status === 'error' && specialistTabStyles.dotError,
                                )}
                              />
                            }
                            xstyle={styles.addPopoverPrimary}
                            onClick={() => {
                              setAddPopoverOpen(false)
                              restoreFocus.current = !isDetached && !isOpenElsewhere
                              onAddTab(entry.tabId)
                            }}
                          >
                            <span {...stylex.props(styles.addPopoverRowText)}>
                              <span {...stylex.props(styles.addPopoverLabel)}>{entry.label}</span>
                              {isDetached ? (
                                <span {...stylex.props(styles.addPopoverStatus)}>Window</span>
                              ) : isOpenElsewhere ? (
                                <span {...stylex.props(styles.addPopoverStatus)}>Open</span>
                              ) : (
                                <span {...stylex.props(styles.addPopoverStatus)}>
                                  {specialistStatusLabel[entry.status]}
                                </span>
                              )}
                            </span>
                          </ApexButton>

                          <div {...stylex.props(styles.addPopoverActions)}>
                            <IconButton
                              label={`Split ${entry.label} right`}
                              title={canSplitX ? `Split ${entry.label} right` : splitXDisabledReason}
                              disabled={!canSplitX}
                              size="small"
                              xstyle={styles.addPopoverActionBtn}
                              onClick={(event) => {
                                event.stopPropagation()
                                setAddPopoverOpen(false)
                                onSplitWithTab('x', entry.tabId)
                              }}
                            >
                              <Columns size={13} />
                            </IconButton>
                            <IconButton
                              label={`Split ${entry.label} down`}
                              title={canSplitY ? `Split ${entry.label} down` : SPLIT_Y_MAX_REASON}
                              disabled={!canSplitY}
                              size="small"
                              xstyle={styles.addPopoverActionBtn}
                              onClick={(event) => {
                                event.stopPropagation()
                                setAddPopoverOpen(false)
                                onSplitWithTab('y', entry.tabId)
                              }}
                            >
                              <Rows size={13} />
                            </IconButton>
                            {onDetachTab ? (
                              <IconButton
                                label={`Open ${entry.label} in new window`}
                                title={`Open ${entry.label} in new window`}
                                size="small"
                                xstyle={styles.addPopoverActionBtn}
                                onClick={(event) => {
                                  event.stopPropagation()
                                  setAddPopoverOpen(false)
                                  onDetachTab(entry.tabId)
                                }}
                              >
                                <ArrowSquareOut size={13} />
                              </IconButton>
                            ) : null}
                          </div>
                        </div>
                      )
                    })}
                  </>
                ) : null}
              </div>
            }
          >
            {(triggerProps) => (
              <IconButton
                ref={triggerProps.ref}
                aria-haspopup={triggerProps['aria-haspopup']}
                aria-expanded={triggerProps['aria-expanded']}
                aria-controls={triggerProps['aria-controls']}
                onClick={triggerProps.onClick}
                label="Add tool tab"
                size="small"
                xstyle={[styles.addButton, addPopoverOpen && styles.addButtonOpen]}
              >
                <svg
                  {...stylex.props(styles.addButtonGlyph)}
                  width={20}
                  height={20}
                  viewBox="0 0 20 20"
                  fill="none"
                  aria-hidden="true"
                  focusable="false"
                >
                  <circle
                    cx="10"
                    cy="10"
                    r="9.25"
                    fill="var(--dock-add-bg, var(--surface-subtle))"
                    stroke="var(--edge)"
                    strokeWidth="1"
                  />
                  <path
                    d="M10 6.25V13.75M6.25 10H13.75"
                    stroke="currentColor"
                    strokeWidth="1.25"
                    strokeLinecap="round"
                  />
                </svg>
              </IconButton>
            )}
          </Popover>
        ) : null}
      </div>

      <span {...stylex.props(styles.tabSpacer)} aria-hidden="true" />

      {pane.ephemeral ? (
        <div {...stylex.props(styles.ephemeralGroup)} data-ephemeral-pane="true">
          <span {...stylex.props(styles.ephemeralPill)}>Auto-split</span>
          <span {...stylex.props(styles.ephemeralControls)}>
            {onPromoteEphemeralPane ? (
              <ApexButton
                variant="quiet"
                compact
                label="Keep split"
                title="Keep this split pane open"
                icon={<Check size={11} />}
                xstyle={styles.ephemeralKeepButton}
                onClick={onPromoteEphemeralPane}
              >
                Keep
              </ApexButton>
            ) : null}
            {canClosePane && onClosePane ? (
              <IconButton
                label="Close auto-split pane"
                size="small"
                xstyle={styles.addPopoverActionBtn}
                onClick={onClosePane}
              >
                <X size={12} />
              </IconButton>
            ) : null}
          </span>
        </div>
      ) : null}

      <div
        data-dock-pane-trailing={pane.id}
        {...stylex.props(
          styles.trailingActions,
          isMultiPane && styles.trailingActionsMulti,
          (overflowOpen || isMaximized) && styles.trailingActionsVisible,
        )}
      >
        {isMultiPane && onToggleMaximize ? (
          <IconButton
            label={isMaximized ? 'Restore pane size' : 'Maximize pane'}
            aria-pressed={isMaximized}
            size="small"
            xstyle={styles.trailingIconBtn}
            onClick={onToggleMaximize}
          >
            {isMaximized ? <ArrowsInSimple size={14} /> : <ArrowsOutSimple size={14} />}
          </IconButton>
        ) : null}

        <DropdownMenu
          presentation="popover"
          placement="below"
          alignment="end"
          menuWidth={196}
          isMenuOpen={overflowOpen}
          onOpenChange={setOverflowOpen}
          renderTrigger={(triggerProps) => (
            <IconButton
              {...triggerProps}
              label="Pane actions"
              size="small"
              xstyle={styles.trailingIconBtn}
            >
              <DotsThree size={15} />
            </IconButton>
          )}
          items={overflowItems}
        />
      </div>

      {tabDropIndicatorX !== null ? (
        <span
          data-dock-tab-insert={pane.id}
          aria-hidden="true"
          {...stylex.props(styles.tabInsertIndicator)}
          style={{ left: tabDropIndicatorX }}
        />
      ) : null}
    </div>
  )
})

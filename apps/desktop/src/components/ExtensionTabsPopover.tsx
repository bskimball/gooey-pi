import * as stylex from '@stylexjs/stylex'
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import { AnimatePresence, motion } from 'motion/react'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ExtensionTabControls } from '@/hooks/useAgentBrowserTabs'
import type { AgentBrowserTabRecord } from '@/types/api'
import { styles as composerStyles } from './composer.stylex'
import { useInstantMotion } from './ContentMotion'
import { TabActions, TabDot, TabStatus, selectionLabel, tabHost, tabState, tabTitle } from './ExtensionTabControls'
import { Browsers, CaretDown, Crosshair, GlobeSimple, X } from './icons'
import { ApexButton, IconButton } from './ui'

const styles = stylex.create({
  summary: {
    minWidth: 0, maxWidth: '100%', height: 30, paddingInline: 8, borderWidth: 0,
    fontSize: 'var(--fs-meta)', color: 'var(--text-secondary)', gap: 8,
  },
  expanded: { color: 'var(--apex)', backgroundColor: 'var(--apex-soft)' },
  browser: { display: 'flex', position: 'relative', flexShrink: 0 },
  indicator: { position: 'absolute', right: -2, bottom: 0, display: 'flex', borderRadius: '50%', boxShadow: '0 0 0 1.5px var(--canvas)' },
  line: { display: 'flex', alignItems: 'center', minWidth: 0, gap: 9 },
  label: { gap: 8, whiteSpace: 'nowrap' },
  count: { flexShrink: 0, fontWeight: 610 },
  actions: { gap: 3, flexShrink: 0 },
  clip: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  hint: { maxWidth: 190, color: 'var(--text-tertiary)', fontWeight: 450, display: { default: 'block', '@container (max-width: 265px)': 'none' } },
  wide: { display: { default: 'inline', '@container (max-width: 383px)': 'none' } },
  narrow: { display: { default: 'none', '@container (max-width: 383px)': 'block' }, fontWeight: 610 },
  paused: { color: 'var(--warning)' },
  selectionCount: { gap: 3, flexShrink: 0, color: 'var(--apex)', fontSize: 'var(--fs-micro)', fontWeight: 600 },
  tag: {
    display: 'inline-flex', alignItems: 'center', gap: 3, flexShrink: 0, maxWidth: '60%',
    color: 'var(--apex)', backgroundColor: 'var(--apex-soft)', borderRadius: 5,
    paddingBlock: 2, paddingInline: 5, fontWeight: 600, fontSize: 'var(--fs-micro)',
  },
  panel: {
    position: 'fixed', zIndex: 100, display: 'flex', flexDirection: 'column',
    backgroundColor: 'var(--surface-raised)', color: 'var(--text)', fontSize: 'var(--fs-ui)',
    border: '1px solid var(--border)', borderRadius: 14, boxShadow: 'var(--shadow-popover)',
    paddingInline: 12, paddingBottom: 3, transformOrigin: 'left bottom',
  },
  panelBelow: { transformOrigin: 'left top' },
  header: { paddingBlock: 10, paddingInline: 3, fontWeight: 620, borderBottom: '1px solid var(--border-subtle)' },
  muted: { color: 'var(--text-tertiary)', fontSize: 'var(--fs-meta)', fontWeight: 450 },
  spacer: { flex: 1, minWidth: 0 },
  list: { overflowY: 'auto', overscrollBehavior: 'contain', maxHeight: 360 },
  row: {
    gap: { default: 12, '@media (max-width: 460px)': 7 },
    paddingInline: { default: 6, '@media (max-width: 460px)': 1 },
    paddingBlock: 12,
  },
  separator: { borderTop: '1px solid var(--border-subtle)' },
  site: { color: 'var(--text-tertiary)', flexShrink: 0, display: { default: 'flex', '@media (max-width: 360px)': 'none' } },
  title: { fontWeight: 600 },
  detail: { marginTop: 4, gap: 8 },
})

type Props = { tabs: readonly AgentBrowserTabRecord[]; extension: ExtensionTabControls }

export function ExtensionTabs({ tabs, extension }: Props) {
  if (tabs.length === 0) return null
  return <ExtensionTabsSummary key={tabs.length === 1 ? 'single' : 'group'} tabs={tabs} extension={extension} />
}

function panelPosition(trigger: HTMLElement) {
  const rect = trigger.getBoundingClientRect()
  const margin = 10
  const width = Math.max(0, Math.min(476, window.innerWidth - 2 * margin))
  const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin))
  const above = rect.top - 9 - margin
  const below = window.innerHeight - rect.bottom - 9 - margin
  if (above < 160 && below > above) return { left, width, top: rect.bottom + 9, maxHeight: Math.max(0, below) }
  return { left, width, bottom: window.innerHeight - rect.top + 9, maxHeight: Math.max(0, above) }
}

function ExtensionTabsSummary({ tabs, extension }: Props) {
  const instant = useInstantMotion()
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<ReturnType<typeof panelPosition> | null>(null)
  const open = position !== null
  const below = position?.top !== undefined
  const single = tabs.length === 1 ? tabs[0] : undefined
  const active = single ?? tabs.find(tab => tab.active)
  const state = active && tabState(active)
  const site = active && (tabHost(active) || tabTitle(active))
  const selected = tabs.filter(tab => tab.selection).length
  const paused = tabs.filter(tab => tab.paused).length
  const label = single ? '1 shared tab' : `${tabs.length} shared tabs`

  function dismiss() {
    setPosition(null)
    trigger.current?.focus({ preventScroll: true })
  }

  useLayoutEffect(() => {
    const anchor = trigger.current
    if (!open || !anchor) return
    panel.current?.focus({ preventScroll: true })
    const update = () => setPosition(panelPosition(anchor))
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(anchor)) update()
    }
    const outside = (event: Event) => {
      if (event.target instanceof Node && !anchor.contains(event.target) && !panel.current?.contains(event.target)) {
        setPosition(null)
      }
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (document.querySelector('dialog[open]')) return
      event.preventDefault()
      event.stopPropagation()
      dismiss()
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(anchor.closest('.composer-wrap') ?? anchor)
    window.addEventListener('resize', update)
    document.addEventListener('scroll', onScroll, true)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('click', outside, true)
    document.addEventListener('keydown', escape, true)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', update)
      document.removeEventListener('scroll', onScroll, true)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('click', outside, true)
      document.removeEventListener('keydown', escape, true)
    }
  }, [open])

  return (
    <>
      <ApexButton
        ref={trigger}
        compact
        variant="quiet"
        xstyle={[styles.summary, open && styles.expanded]}
        data-testid="composer-extension-tabs-summary"
        aria-label={label}
        aria-description={[site, state, selected > 0 && `${selected} selected`].filter(Boolean).join(', ')}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-haspopup="dialog"
        onClick={event => setPosition(open ? null : panelPosition(event.currentTarget))}
        endIcon={<span {...stylex.props(styles.line, !open && composerStyles.openCaret)}><CaretDown size={13} /></span>}
      >
        <span {...stylex.props(styles.line, styles.label)}>
          <span {...stylex.props(styles.browser)}>
            <Browsers size={16} />
            {active && <span {...stylex.props(styles.indicator)}><TabDot tab={active} /></span>}
          </span>
          <strong {...stylex.props(styles.count, single && styles.wide)}>{label}</strong>
          {single && <strong {...stylex.props(styles.clip, styles.narrow)} title={single.url}>{tabTitle(single)}</strong>}
          {active && <span {...stylex.props(styles.clip, styles.hint, single && styles.wide)} title={tabTitle(active)}>·&ensp;{site}</span>}
          {state === 'Paused' && <span {...stylex.props(styles.paused)}>Paused</span>}
          {state === 'Selecting' && <span {...stylex.props(styles.selectionCount)}>Selecting</span>}
          {selected > 0 && (
            <span {...stylex.props(styles.line, styles.selectionCount)} title={single?.selection?.selector ?? 'Selected elements'}>
              <Crosshair size={14} />{selected}
            </span>
          )}
        </span>
      </ApexButton>
      {single && <TabActions tab={single} extension={extension} compact />}
      {createPortal(
        <AnimatePresence initial={false}>
          {position && (
            <motion.div
              ref={panel}
              id={id}
              role="dialog"
              aria-label="Shared browser tabs"
              tabIndex={-1}
              {...stylex.props(styles.panel, below && styles.panelBelow)}
              style={position}
              initial={instant ? false : { opacity: 0, y: below ? -4 : 4, scale: 0.985 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ duration: instant ? 0 : 0.18, ease: [0.23, 1, 0.32, 1] }}
              exit={instant ? undefined : { opacity: 0, y: below ? -3 : 3, scale: 0.985, transition: { duration: 0.12, ease: [0.2, 0, 0, 1] } }}
            >
              <div {...stylex.props(styles.line, styles.header)}>
                <Browsers size={16} />
                <span {...stylex.props(styles.spacer)}>Shared browser tabs ({tabs.length})</span>
                {paused > 0 && <span {...stylex.props(styles.muted)}>{paused} paused</span>}
                <IconButton size="small" label="Close shared browser tabs" onClick={dismiss}><X size={14} /></IconButton>
              </div>
              <div {...stylex.props(baseStyles.scrollArea, styles.list)} role="list">
                {tabs.map((tab, index) => (
                  <div key={tab.tabId} role="listitem" {...stylex.props(styles.line, styles.row, index > 0 && styles.separator)}>
                    <span {...stylex.props(styles.site)}><GlobeSimple size={19} /></span>
                    <div {...stylex.props(styles.spacer)}>
                      <div {...stylex.props(styles.clip, styles.title)} title={tabTitle(tab)}>{tabTitle(tab)}</div>
                      <div {...stylex.props(styles.line, styles.muted, styles.detail)}>
                        <span {...stylex.props(styles.clip)} title={tab.url}>{tabHost(tab) || tab.url}</span>
                        {tab.selection && (
                          <span {...stylex.props(styles.tag)} title={tab.selection.selector}>
                            <Crosshair size={13} />
                            <span {...stylex.props(styles.clip)}>{selectionLabel(tab.selection)}</span>
                          </span>
                        )}
                      </div>
                    </div>
                    <TabStatus tab={tab} />
                    <span {...stylex.props(styles.line, styles.actions)}><TabActions tab={tab} extension={extension} /></span>
                  </div>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  )
}

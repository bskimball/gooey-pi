import { styles as responsiveLayoutStyles } from 'apex-ui/styles/responsive-layout.stylex';
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import { styles as workbenchStyles } from 'apex-ui/styles/workbench.stylex'
import { styles as responsiveStyles } from 'apex-ui/styles/responsive.stylex'
import { Badge } from '@astryxdesign/core/Badge'
import { Button as AstryxButton } from '@astryxdesign/core/Button'
import { DropdownMenu, type DropdownMenuOption } from '@astryxdesign/core/DropdownMenu'
import * as stylex from '@stylexjs/stylex'
import { ArrowLeft, ArrowRight, ChatCircleText, GitBranch, SidebarRight } from './icons'
import { InlineReveal, MorphInline, useInstantMotion } from './ContentMotion'
import { IconButton, PiMark } from './ui'
import { ProjectTools, type ProjectToolsProps } from './ProjectTools'
import { shortcutLabel } from '@/lib/platform-shortcuts'
import type { SessionHistoryControls } from '@/hooks/sessionHistoryMachine'
import type { HarnessId, WorkspaceView } from '@/types/api'
import { useI18n, type MessageKey } from '@/lib/i18n'
import { memo, useMemo, useState, type ReactNode } from 'react'

const styles = stylex.create({
  toolbar: { containerType: 'inline-size', columnGap: { default: 8, '@media (max-width: 560px)': 2 } },
  macFullWidth: { paddingInlineStart: 90 },
  macClearance: { paddingInlineStart: 46 },
  identity: { overflow: 'hidden' },
  active: { color: 'var(--apex)', backgroundColor: 'var(--surface-selected)' },
  historyGroup: { display: 'inline-flex', alignItems: 'center', gap: 1, flexShrink: 0 },
  heading: { position: 'relative' },
  back: { display: 'inline-flex', flexShrink: 0 },
  backLabel: { display: { default: 'inline', '@media (max-width: 560px)': 'none' } },
  divider: { width: 1, height: 16, flexShrink: 0, backgroundColor: 'var(--edge)' },
  branchBadge: {
    height: 22,
    paddingInline: 7,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'var(--border)',
    borderRadius: 999,
    color: 'var(--text-secondary)',
    backgroundColor: 'var(--surface-subtle)',
    fontSize: 'var(--fs-micro)',
    fontWeight: 500,
    lineHeight: 1,
  },
  separator: { flexShrink: 0, color: 'var(--text-tertiary)', fontSize: 'var(--fs-body)', fontWeight: 400 },
  session: {
    position: 'relative',
    minWidth: 0,
    maxWidth: '36vw',
    flexShrink: 1,
    overflow: 'hidden',
    color: 'var(--text-secondary)',
    fontSize: 'var(--fs-body)',
    fontWeight: 500,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
})

const viewTitles: Record<Exclude<WorkspaceView, 'session'>, MessageKey> = {
  projects: 'nav.projects', activity: 'nav.activity', scheduled: 'nav.scheduled', quota: 'nav.quota', plugins: 'nav.capabilities', settings: 'nav.settings',
}

interface TitleToolbarProps extends ProjectToolsProps {
  platform?: NodeJS.Platform
  activeHarness?: HarnessId
  browserFocused?: boolean
  sidebarOpen?: boolean
  onToggleSidebar?(): void
  /** Title of the open session, shown after the project name. */
  sessionTitle?: string
  instant?: boolean
  gitBranch?: string
  view: WorkspaceView
  /** Active harness product name; the session view's fallback title. */
  productName?: string
  /** Subtle session status shown beside project controls. */
  sessionActions?: ReactNode
  liveHarnessSlot?: ReactNode
  navigationHistory?: SessionHistoryControls
  inspectorOpen?: boolean
  inspectorDetached?: boolean
  onToggleInspector?(): void
  onBackToSession?(): void
}

export const TitleToolbar = memo(function TitleToolbar({ browserFocused, project, sessionTitle, gitBranch, view, instant = false, productName = 'Apex', sessionActions, liveHarnessSlot, navigationHistory, inspectorOpen = false, inspectorDetached = false, onToggleInspector, onBackToSession, platform = 'darwin', activeHarness, sidebarOpen, ...tools }: TitleToolbarProps) {
  const { t } = useI18n()
  const reduced = useInstantMotion()
  const skip = instant || reduced
  const heading = view === 'session' ? project?.name ?? productName : view === 'plugins' && activeHarness === 'native' ? 'Skills & MCP' : t(viewTitles[view])
  const branch = gitBranch ?? project?.gitBranch
  const [historyMenu, setHistoryMenu] = useState<'back' | 'forward' | null>(null)
  const backShortcut = shortcutLabel(platform, platform === 'darwin' ? ['Primary', '['] : ['Alt', 'ArrowLeft'])
  const forwardShortcut = shortcutLabel(platform, platform === 'darwin' ? ['Primary', ']'] : ['Alt', 'ArrowRight'])
  const backMenuItems = useMemo<DropdownMenuOption[]>(() => (
    (navigationHistory?.backEntries ?? []).slice(0, 12).map((entry) => ({
      id: `back-${entry.index}`,
      label: entry.session.title,
      icon: <ChatCircleText size={13} aria-hidden="true" />,
      onClick: () => {
        setHistoryMenu(null)
        navigationHistory?.onJump(entry.index)
      },
    }))
  ), [navigationHistory])
  const forwardMenuItems = useMemo<DropdownMenuOption[]>(() => (
    (navigationHistory?.forwardEntries ?? []).slice(0, 12).map((entry) => ({
      id: `forward-${entry.index}`,
      label: entry.session.title,
      icon: <ChatCircleText size={13} aria-hidden="true" />,
      onClick: () => {
        setHistoryMenu(null)
        navigationHistory?.onJump(entry.index)
      },
    }))
  ), [navigationHistory])
  return (
    <header className={`title-toolbar drag-region ${stylex.props(baseStyles.dragRegion, workbenchStyles.titleToolbar, responsiveStyles.titleToolbar, styles.toolbar, platform === 'darwin' && !sidebarOpen && styles.macClearance, platform === 'darwin' && browserFocused && styles.macFullWidth, (platform === 'win32' || platform === 'linux') && workbenchStyles.titleToolbarWindowControls).className ?? ""}`}>
      <span className="ink-bloom" aria-hidden="true" />
      <InlineReveal instant={skip}>
        {browserFocused ? <span {...stylex.props(styles.back)}><PiMark size={25} /></span> : null}
      </InlineReveal>
      <InlineReveal instant={skip}>
        {!browserFocused && navigationHistory ? (
          <div className={stylex.props(baseStyles.noDrag, styles.historyGroup).className} role="group" aria-label="Session history">
            <DropdownMenu
              presentation="popover"
              placement="below"
              alignment="start"
              menuWidth={240}
              isMenuOpen={historyMenu === 'back' && backMenuItems.length > 0}
              onOpenChange={(open) => setHistoryMenu(open ? 'back' : null)}
              items={backMenuItems}
              renderTrigger={(triggerProps) => (
                <IconButton
                  ref={triggerProps.ref}
                  label={`Back (${backShortcut})`}
                  title={navigationHistory.canGoBack ? `Back (${backShortcut}) · Right-click for history` : `Back (${backShortcut})`}
                  disabled={!navigationHistory.canGoBack}
                  size="small"
                  onClick={navigationHistory.onGoBack}
                  onContextMenu={(event) => {
                    if (backMenuItems.length === 0) return
                    event.preventDefault()
                    setHistoryMenu((current) => (current === 'back' ? null : 'back'))
                  }}
                >
                  <ArrowLeft size={15} />
                </IconButton>
              )}
            />
            <DropdownMenu
              presentation="popover"
              placement="below"
              alignment="start"
              menuWidth={240}
              isMenuOpen={historyMenu === 'forward' && forwardMenuItems.length > 0}
              onOpenChange={(open) => setHistoryMenu(open ? 'forward' : null)}
              items={forwardMenuItems}
              renderTrigger={(triggerProps) => (
                <IconButton
                  ref={triggerProps.ref}
                  label={`Forward (${forwardShortcut})`}
                  title={navigationHistory.canGoForward ? `Forward (${forwardShortcut}) · Right-click for history` : `Forward (${forwardShortcut})`}
                  disabled={!navigationHistory.canGoForward}
                  size="small"
                  onClick={navigationHistory.onGoForward}
                  onContextMenu={(event) => {
                    if (forwardMenuItems.length === 0) return
                    event.preventDefault()
                    setHistoryMenu((current) => (current === 'forward' ? null : 'forward'))
                  }}
                >
                  <ArrowRight size={15} />
                </IconButton>
              )}
            />
          </div>
        ) : null}
      </InlineReveal>
      <InlineReveal instant={skip}>
        {view !== 'session' && onBackToSession ? (
          <>
            <span {...stylex.props(baseStyles.noDrag, styles.back)} title={sessionTitle ? `${t('nav.backToSession')}: ${sessionTitle}` : t('nav.backToSession')}>
              <AstryxButton
                label={t('nav.backToSession')}
                aria-keyshortcuts="Escape"
                variant="ghost"
                size="sm"
                icon={<ArrowLeft size={15} />}
                xstyle={workbenchStyles.navigationAction}
                onClick={onBackToSession}
              >
                <span {...stylex.props(styles.backLabel)}>{t('nav.backToSession')}</span>
                <kbd {...stylex.props(workbenchStyles.shortcutKey)} aria-hidden="true">Esc</kbd>
              </AstryxButton>
            </span>
            <span {...stylex.props(styles.divider)} aria-hidden="true" />
          </>
        ) : null}
      </InlineReveal>
      <div className={`title-toolbar__identity ${stylex.props(workbenchStyles.titleToolbarIdentity, styles.identity, [responsiveStyles.titleToolbarIdentity, responsiveLayoutStyles.titleToolbarIdentity]).className ?? ""}`}>
        <strong {...stylex.props(styles.heading)}><MorphInline morphKey={heading} instant={skip}>{heading}</MorphInline></strong>
        <InlineReveal instant={skip} shrink>
          {sessionTitle && view === 'session' ? (
            <>
              <span className={`title-toolbar__separator ${stylex.props(styles.separator).className ?? ''}`} aria-hidden="true">/</span>
              <span className={`title-toolbar__session ${stylex.props(styles.session).className ?? ''}`} title={sessionTitle}><MorphInline morphKey={sessionTitle} instant={skip}>{sessionTitle}</MorphInline></span>
            </>
          ) : null}
        </InlineReveal>
        <InlineReveal instant={skip} shrink>
          {branch && view === 'session' ? <Badge icon={<GitBranch size={12} />} label={branch} className="branch-pill" xstyle={[workbenchStyles.branchPill, styles.branchBadge, responsiveStyles.branchPill]} /> : null}
        </InlineReveal>
      </div>
      <InlineReveal instant={skip}>
        {!browserFocused && <div className={`title-toolbar__actions no-drag ${stylex.props(baseStyles.noDrag, workbenchStyles.titleToolbarActions).className ?? ""}`}>
          {liveHarnessSlot}
          <InlineReveal instant={skip}>
            {view === 'session' && <>{sessionActions}<ProjectTools {...tools} project={project} /></>}
          </InlineReveal>
          <InlineReveal instant={skip}>
            {onToggleInspector && (view === 'session' || view === 'activity') ? <IconButton className={inspectorOpen ? 'is-active' : ''} label={inspectorDetached ? 'Dock inspector' : 'Toggle inspector'} aria-pressed={inspectorDetached ? undefined : inspectorOpen} onClick={onToggleInspector}><SidebarRight size={16} /></IconButton> : null}
          </InlineReveal>
        </div>}
      </InlineReveal>
    </header>
  )
})

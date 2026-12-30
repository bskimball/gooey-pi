import { styles as responsiveLayoutStyles } from 'apex-ui/styles/responsive-layout.stylex';
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import { styles as workbenchStyles } from 'apex-ui/styles/workbench.stylex'
import { styles as responsiveStyles } from 'apex-ui/styles/responsive.stylex'
import { Badge } from '@astryxdesign/core/Badge'
import { Button as AstryxButton } from '@astryxdesign/core/Button'
import * as stylex from '@stylexjs/stylex'
import { ArrowLeft, GitBranch, SidebarLeft, SidebarRight } from './icons'
import { MorphInline, useInstantMotion } from './ContentMotion'
import { IconButton, PiMark } from './ui'
import { ProjectTools, type ProjectToolsProps } from './ProjectTools'
import { shortcutLabel } from '@/lib/platform-shortcuts'
import type { HarnessId, WorkspaceView } from '@/types/api'
import { useI18n, type MessageKey } from '@/lib/i18n'
import { memo, type ReactNode } from 'react'

const styles = stylex.create({
  toolbar: { containerType: 'inline-size', columnGap: { default: 8, '@media (max-width: 560px)': 2 } },
  macFullWidth: { paddingInlineStart: 90 },
  macClearance: { paddingInlineStart: 46 },
  identity: { overflow: 'hidden' },
  active: { color: 'var(--apex)', backgroundColor: 'var(--surface-selected)' },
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
  activeHarness?: HarnessId
  browserFocused?: boolean
  sidebarOpen?: boolean
  onToggleSidebar?(): void
  sessionControls?: ReactNode
  /** Title of the open session, shown after the project name. */
  sessionTitle?: string
  instant?: boolean
  gitBranch?: string
  view: WorkspaceView
  /** Active harness product name; the session view's fallback title. */
  productName?: string
  /** Subtle session status shown beside project controls. */
  sessionActions?: ReactNode
  layoutControls?: ReactNode
  inspectorOpen?: boolean
  inspectorDetached?: boolean
  onToggleInspector?(): void
  onBackToSession?(): void
}

export const TitleToolbar = memo(function TitleToolbar({ browserFocused, project, sessionTitle, gitBranch, view, instant = false, productName = 'Apex', sessionActions, layoutControls, inspectorOpen = false, inspectorDetached = false, onToggleInspector, onBackToSession, platform = 'darwin', activeHarness, sidebarOpen, onToggleSidebar, sessionControls, ...tools }: TitleToolbarProps) {
  const { t } = useI18n()
  const reduced = useInstantMotion()
  const branch = gitBranch ?? project?.gitBranch
  return (
    <header className={`title-toolbar drag-region ${stylex.props(baseStyles.dragRegion, workbenchStyles.titleToolbar, responsiveStyles.titleToolbar, styles.toolbar, platform === 'darwin' && !sidebarOpen && styles.macClearance, platform === 'darwin' && browserFocused && styles.macFullWidth, (platform === 'win32' || platform === 'linux') && workbenchStyles.titleToolbarWindowControls).className ?? ""}`}>
      <span className="ink-bloom" aria-hidden="true" />
      {browserFocused ? <span {...stylex.props(styles.back)}><PiMark size={25} /></span> : onToggleSidebar && (
        <IconButton xstyle={sidebarOpen && styles.active} className={`${stylex.props(baseStyles.noDrag).className} ${sidebarOpen ? 'is-active' : ''}`}
          label={`${sidebarOpen ? 'Hide' : 'Show'} sidebar (${shortcutLabel(platform, ['Primary', 'B'])})`}
          aria-pressed={sidebarOpen} onClick={onToggleSidebar}><SidebarLeft size={18} /></IconButton>
      )}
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
      <div className={`title-toolbar__identity ${stylex.props(workbenchStyles.titleToolbarIdentity, styles.identity, [responsiveStyles.titleToolbarIdentity, responsiveLayoutStyles.titleToolbarIdentity]).className ?? ""}`}>
        <strong>{view === 'session' ? project?.name ?? productName : view === 'plugins' && activeHarness === 'native' ? 'Skills & MCP' : t(viewTitles[view])}</strong>
        {sessionTitle && view === 'session' ? (
          <>
            <span className={`title-toolbar__separator ${stylex.props(styles.separator).className ?? ''}`} aria-hidden="true">/</span>
            <span className={`title-toolbar__session ${stylex.props(styles.session).className ?? ''}`} title={sessionTitle}><MorphInline morphKey={sessionTitle} instant={instant || reduced}>{sessionTitle}</MorphInline></span>
          </>
        ) : null}
        {branch && view === 'session' ? <Badge icon={<GitBranch size={12} />} label={branch} className="branch-pill" xstyle={[workbenchStyles.branchPill, styles.branchBadge, responsiveStyles.branchPill]} /> : null}
      </div>
      {!browserFocused && <div className={`title-toolbar__actions no-drag ${stylex.props(baseStyles.noDrag, workbenchStyles.titleToolbarActions).className ?? ""}`}>
        {view === 'session' ? sessionActions : null}
        {sessionControls}
        {view === 'session' && <ProjectTools {...tools} project={project} platform={platform} />}
        {layoutControls}
        {onToggleInspector && (view === 'session' || view === 'activity') ? <IconButton className={inspectorOpen ? 'is-active' : ''} label={inspectorDetached ? 'Dock inspector' : 'Toggle inspector'} aria-pressed={inspectorDetached ? undefined : inspectorOpen} onClick={onToggleInspector}><SidebarRight size={16} /></IconButton> : null}
      </div>}
    </header>
  )
})

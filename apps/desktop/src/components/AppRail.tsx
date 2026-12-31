import { memo, lazy, Suspense, type ReactNode } from 'react'
import * as stylex from '@stylexjs/stylex'
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import { styles as railStyles } from 'apex-ui/styles/rail.stylex'
import type { HarnessId, WorkspaceView } from '@/types/api'
import { useHandoffAttentionCount } from './handoffs/HandoffHub'
import { useI18n } from '@/lib/i18n'
import { shortcutLabel } from '@/lib/platform-shortcuts'
import { Chats, Folders, Pulse, CalendarDots, Package, Gauge, Gear, SidebarLeft } from './icons'
import { WarmTooltip, WarmTooltipGroup } from './react-bits/WarmTooltip'
import { IconButton, PiMark } from './ui'

const WindowsAppMenu = lazy(() => import('./WindowsAppMenu'))

interface AppRailProps {
  view: WorkspaceView
  activeHarness?: HarnessId
  activityAlertCount?: number
  activityAlertUrgent?: boolean
  onNavigate(view: WorkspaceView): void
  platform?: NodeJS.Platform
  sidebarOpen?: boolean
  onToggleSidebar?(): void
  liveHarnessSlot?: ReactNode
}

export const AppRail = memo(function AppRail({ view, activeHarness = 'pi', activityAlertCount = 0, activityAlertUrgent = false, onNavigate, platform = 'darwin', sidebarOpen = false, onToggleSidebar, liveHarnessSlot }: AppRailProps) {
  const { t } = useI18n()
  const handoffAttentionCount = useHandoffAttentionCount()
  const totalActivityCount = activityAlertCount + handoffAttentionCount
  const totalActivityUrgent = activityAlertUrgent || handoffAttentionCount > 0
  const activityLabel = [
    activityAlertCount > 0 && `${activityAlertCount} unread Chief of Staff ${activityAlertCount === 1 ? 'alert' : 'alerts'}`,
    handoffAttentionCount > 0 && `${handoffAttentionCount} pending ${handoffAttentionCount === 1 ? 'handoff' : 'handoffs'}`,
  ]
    .filter(Boolean)
    .join(', ')

  function destination(target: WorkspaceView, label: string, icon: ReactNode) {
    const current = view === target
    const alerts = target === 'activity' && totalActivityCount > 0
    const title = alerts ? `${label} (${activityLabel})` : label
    return (
      <WarmTooltip content={title} placement="right">
        <IconButton
          label={label}
          title={title}
          aria-description={alerts ? activityLabel : undefined}
          aria-current={current ? 'page' : undefined}
          xstyle={[railStyles.button, current && railStyles.current]}
          className={current ? 'is-active' : ''}
          onClick={() => onNavigate(target)}
        >
          {icon}
          {alerts && (
            <span
              className={`nav-count ${totalActivityUrgent ? 'nav-count--urgent' : ''} ${stylex.props(railStyles.badge, totalActivityUrgent && railStyles.urgent).className ?? ''}`}
              aria-label={activityLabel}
            >
              <span {...stylex.props(baseStyles.srOnly)}>{totalActivityCount > 99 ? '99+' : totalActivityCount}</span>
            </span>
          )}
        </IconButton>
      </WarmTooltip>
    )
  }

  return (
    <WarmTooltipGroup>
      <nav aria-label="App controls" className={`app-rail drag-region ${stylex.props(baseStyles.dragRegion, railStyles.rail, platform === 'darwin' && railStyles.macRail).className ?? ''}`}>
        <div className={`app-rail__top no-drag ${stylex.props(baseStyles.noDrag, railStyles.group).className ?? ''}`}>
          {platform === 'win32' ? (
            <Suspense fallback={<PiMark size={28} />}>
              <WindowsAppMenu />
            </Suspense>
          ) : (
            <PiMark size={28} />
          )}
        </div>
        <div {...stylex.props(baseStyles.noDrag, railStyles.group)}>
          {destination('session', t('nav.sessions'), <Chats size={20} />)}
          {destination('projects', t('nav.projects'), <Folders size={20} />)}
          {destination('activity', t('nav.activity'), <Pulse size={20} />)}
          {activeHarness === 'pi' && destination('scheduled', t('nav.scheduled'), <CalendarDots size={20} />)}
          {destination('plugins', activeHarness === 'native' ? 'Skills & MCP' : t('nav.capabilities'), <Package size={20} />)}
          {destination('quota', t('nav.quota'), <Gauge size={20} />)}
        </div>
        <div className={`app-rail__bottom no-drag ${stylex.props(baseStyles.noDrag, railStyles.group, railStyles.bottom).className ?? ''}`}>
          {liveHarnessSlot}
          {onToggleSidebar ? (
            <WarmTooltip content={`${sidebarOpen ? 'Hide' : 'Show'} sidebar (${shortcutLabel(platform, ['Primary', 'B'])})`} placement="right">
              <IconButton
                label={`${sidebarOpen ? 'Hide' : 'Show'} sidebar (${shortcutLabel(platform, ['Primary', 'B'])})`}
                aria-pressed={sidebarOpen}
                xstyle={[railStyles.button, sidebarOpen && railStyles.current]}
                className={sidebarOpen ? 'is-active' : ''}
                onClick={onToggleSidebar}
              >
                <SidebarLeft size={18} />
              </IconButton>
            </WarmTooltip>
          ) : null}
          {destination('settings', `${t('nav.settings')} (${shortcutLabel(platform, ['Primary', ','])})`, <Gear size={18} />)}
        </div>
      </nav>
    </WarmTooltipGroup>
  )
})

import * as stylex from '@stylexjs/stylex'
import { styles as sidebarStyles } from 'apex-ui/styles/sidebar.stylex'
import { AnimatePresence } from 'motion/react'
import type { ProjectRecord } from '@/types/api'
import { useI18n } from '@/lib/i18n'
import { InlineReveal, useInstantMotion } from './ContentMotion'
import { CaretDown, DotsThree, NotePencil, PushPin, Trash } from './icons'
import { WorkingDot } from './SidebarAttention'
import { SidebarRowMenu } from './SidebarMotion'
import type { useSidebarMenu } from './sidebar-navigation'
import { IconButton } from './ui'

interface SidebarProjectRowProps {
  project: ProjectRecord
  rowId: `project:${string}`
  menu: ReturnType<typeof useSidebarMenu>
  current: boolean
  collapsed: boolean
  running: boolean
  attentionCount: number
  matches: boolean
  onToggle?(): void
  onSelect(): void
  onNew(): void
  onPin(): void
  onRemove(): void
}

export function SidebarProjectRow({
  project, rowId, menu, current, collapsed, running, attentionCount, matches,
  onToggle, onSelect, onNew, onPin, onRemove,
}: SidebarProjectRowProps) {
  const { t } = useI18n()
  const instant = useInstantMotion()
  const open = menu.active === rowId
  const toggleLabel = `${collapsed ? 'Expand' : 'Collapse'} ${project.name}`
  return (
    <div
      className={`project-row ${current ? 'is-selected' : ''} ${open ? 'is-menu-open' : ''} ${stylex.props(sidebarStyles.projectRow, open && sidebarStyles.projectRowIsMenuOpen).className}`}
      onContextMenu={(event) => { event.preventDefault(); menu.open(rowId) }}
    >
      {onToggle && (
        <button className={`project-row__collapse ${stylex.props(sidebarStyles.projectRowCollapse).className}`}
          type="button" aria-expanded={!collapsed} aria-label={toggleLabel} title={toggleLabel} onClick={onToggle}>
          <CaretDown size={12} />
        </button>
      )}
      <button data-sidebar-item={matches ? undefined : 'project'} className={`project-row__main ${stylex.props(sidebarStyles.projectRowMain).className}`}
        type="button" onClick={onSelect} title={project.path}>
        <span>{project.name}</span>
      </button>
      <IconButton size="small" className="project-row__more row-action" xstyle={sidebarStyles.rowAction}
        label={`Manage project ${project.name}`} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menu.panelId : undefined}
        onClick={() => menu.toggle(rowId)}><DotsThree size={14} /></IconButton>
      <IconButton xstyle={[sidebarStyles.rowAction, sidebarStyles.projectRowNewSession]} size="small"
        className="project-row__new-session row-action" label={`New session in ${project.name}`} onClick={onNew}><NotePencil size={13} /></IconButton>
      <InlineReveal instant={instant}>
        {running && <span className={`project-working ${stylex.props(sidebarStyles.projectWorking).className}`} role="img" aria-label="Agent working" title="Agent working"><WorkingDot /></span>}
      </InlineReveal>
      <InlineReveal instant={instant}>
        {attentionCount > 0 && <span className={`project-attention ${stylex.props(sidebarStyles.projectAttention).className}`} role="img"
          aria-label={`${attentionCount} sessions need attention`} title={`${attentionCount} sessions need attention`}>{attentionCount}</span>}
      </InlineReveal>
      <InlineReveal instant={instant}>
        {project.pinned && <PushPin className={`project-row__pin ${stylex.props(sidebarStyles.projectRowPin).className}`} size={11} />}
      </InlineReveal>
      <AnimatePresence initial={false}>
        {open && (
          <SidebarRowMenu id={menu.panelId} key="project-menu" kind="project" label={`Project options for ${project.name}`} instant={instant}>
            {!project.inferred && <button type="button" role="menuitem" onClick={onPin}><PushPin size={12} /> {t(project.pinned ? 'projects.unpin' : 'projects.pin')}</button>}
            <button type="button" role="menuitem" className="is-danger" onClick={onRemove}><Trash size={12} /> Remove project</button>
          </SidebarRowMenu>
        )}
      </AnimatePresence>
    </div>
  )
}

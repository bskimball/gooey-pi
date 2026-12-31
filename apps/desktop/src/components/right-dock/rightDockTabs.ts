import {
  RIGHT_DOCK_TAB_IDS,
  getSpecialistIdFromDockTab,
  isRightDockTabId,
  isSpecialistDockTabId,
  isStaticRightDockTabId,
  makeSpecialistDockTabId,
  type RightDockTabId,
  type SpecialistDockTabId,
  type StaticRightDockTabId,
} from 'apex-core/right-dock-layout'
import type { SpecialistStatus } from '@/lib/specialist-status'
import {
  Code,
  Cube,
  Eye,
  Folder,
  GitDiff,
  Globe,
  Info,
  Palette,
  Robot,
  Terminal,
} from '../icons'

export {
  RIGHT_DOCK_TAB_IDS,
  getSpecialistIdFromDockTab,
  isRightDockTabId,
  isSpecialistDockTabId,
  isStaticRightDockTabId,
  makeSpecialistDockTabId,
  type RightDockTabId,
  type SpecialistDockTabId,
  type StaticRightDockTabId,
}

export type RightDockDropZone = 'center' | 'left' | 'right' | 'top' | 'bottom'
export type RightDockSplitAxis = 'x' | 'y'

export interface RightDockTabMeta {
  readonly id: RightDockTabId
  readonly label: string
  readonly Icon: typeof Info
  readonly description: string
}

export interface RightDockSpecialistTabInfo {
  readonly id: string
  readonly tabId: SpecialistDockTabId
  readonly label: string
  readonly status: SpecialistStatus
  readonly model?: string
  readonly mission?: string
}

export const RIGHT_DOCK_TABS: Readonly<Record<StaticRightDockTabId, RightDockTabMeta>> = {
  summary: {
    id: 'summary',
    label: 'Overview',
    Icon: Info,
    description: 'Session progress, plan status, and active work',
  },
  specialists: {
    id: 'specialists',
    label: 'Agents',
    Icon: Robot,
    description: 'Sub-agents, specialists, and delegated runs',
  },
  changes: {
    id: 'changes',
    label: 'Changes',
    Icon: GitDiff,
    description: 'Working tree diffs, staging, and commits',
  },
  files: {
    id: 'files',
    label: 'Files',
    Icon: Folder,
    description: 'Project file explorer and quick open',
  },
  editor: {
    id: 'editor',
    label: 'Editor',
    Icon: Code,
    description: 'Code editor and live buffer view',
  },
  browser: {
    id: 'browser',
    label: 'Browser',
    Icon: Globe,
    description: 'Embedded browser preview and visual annotations',
  },
  design: {
    id: 'design',
    label: 'Design',
    Icon: Palette,
    description: 'Design artboards and interactive visual specs',
  },
  widgets: {
    id: 'widgets',
    label: 'Widgets',
    Icon: Cube,
    description: 'Interactive workspace widgets and tools',
  },
  terminal: {
    id: 'terminal',
    label: 'Terminal',
    Icon: Terminal,
    description: 'Integrated shell sessions for this workspace',
  },
  peek: {
    id: 'peek',
    label: 'Session Peek',
    Icon: Eye,
    description: 'Read-only live viewer for another session',
  },
}

export const RIGHT_DOCK_TAB_LIST: readonly RightDockTabMeta[] = RIGHT_DOCK_TAB_IDS.map(
  (id) => RIGHT_DOCK_TABS[id],
)

export function getRightDockTabMeta(
  id: RightDockTabId,
  specialistTabs?: ReadonlyMap<RightDockTabId, RightDockSpecialistTabInfo>,
): RightDockTabMeta {
  if (isStaticRightDockTabId(id)) {
    return RIGHT_DOCK_TABS[id]
  }
  const info = specialistTabs?.get(id)
  const fallback = getSpecialistIdFromDockTab(id) ?? 'Agent'
  return {
    id,
    label: info?.label || fallback,
    Icon: Robot,
    description: info?.mission || 'Sub-agent session transcript',
  }
}

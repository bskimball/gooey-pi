import {
  RIGHT_DOCK_TAB_IDS,
  isRightDockTabId,
  type RightDockTabId,
} from 'apex-core/right-dock-layout'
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

export { RIGHT_DOCK_TAB_IDS, isRightDockTabId, type RightDockTabId }

export type RightDockDropZone = 'center' | 'left' | 'right' | 'top' | 'bottom'
export type RightDockSplitAxis = 'x' | 'y'

export interface RightDockTabMeta {
  readonly id: RightDockTabId
  readonly label: string
  readonly Icon: typeof Info
  readonly description: string
}

export const RIGHT_DOCK_TABS: Readonly<Record<RightDockTabId, RightDockTabMeta>> = {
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

export function getRightDockTabMeta(id: RightDockTabId): RightDockTabMeta {
  return RIGHT_DOCK_TABS[id]
}

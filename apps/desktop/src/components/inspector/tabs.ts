import type { InspectorTab } from '@/types/api'
import { Code, Cube, Folder, GitDiff, Globe, Info, Palette, Robot } from '../icons'

export const inspectorTabs: Array<{ id: InspectorTab; label: string; Icon: typeof Info }> = [
  { id: 'changes', label: 'Changes', Icon: GitDiff },
  { id: 'summary', label: 'Overview', Icon: Info },
  { id: 'specialists', label: 'Agents', Icon: Robot },
  { id: 'files', label: 'Files', Icon: Folder },
  { id: 'editor', label: 'Editor', Icon: Code },
  { id: 'browser', label: 'Browser', Icon: Globe },
  { id: 'design', label: 'Design', Icon: Palette },
  { id: 'widgets', label: 'Widgets', Icon: Cube },
]

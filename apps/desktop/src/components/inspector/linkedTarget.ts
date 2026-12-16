import type { EditorBridgeWindowState, HarnessId, ProjectRecord } from '@/types/api'
import type { EditorTarget } from './editorPanelMachine'

export function linkedTarget(
  active: { path: string; line?: number } | null | undefined,
  window: EditorBridgeWindowState | null | undefined,
  project: ProjectRecord | undefined,
  cwd: string | undefined,
  harness: HarnessId,
): EditorTarget | undefined {
  if (!active) return
  const roots = [cwd, project?.primaryFolder, ...(project?.folders ?? []), ...(window?.workspaceFolders.map((folder) => folder.path) ?? [])]
  const fullPath = active.path.replaceAll('\\', '/')
  for (const root of roots) {
    if (!root) continue
    const prefix = root.replaceAll('\\', '/').replace(/\/$/, '') + '/'
    const candidate = fullPath.slice(0, prefix.length)
    if (candidate === prefix || (/^[a-z]:/i.test(prefix) && candidate.toLowerCase() === prefix.toLowerCase())) {
      return { root, path: fullPath.slice(prefix.length), fullPath: active.path, harness, line: active.line }
    }
  }
}

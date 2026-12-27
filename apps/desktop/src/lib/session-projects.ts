import type { ProjectRecord, SessionRecord } from '@/types/api'

export interface SessionProjects {
  activeCwd?: string
  byPath?: ReadonlyMap<string, ProjectRecord>
}

function normalizeProjectPath(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const windows = /^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\')
  const normalized = windows
    ? trimmed.replaceAll('/', '\\').replace(/(?!^[a-zA-Z]:\\$)[\\]+$/, '').toLowerCase()
    : trimmed.replace(/(?!^\/$)\/+$/, '')
  return normalized
}

/** Index once per catalog refresh, including secondary folders of a workspace. */
export function indexSessionProjects(projects: readonly ProjectRecord[], activeCwd?: string): SessionProjects {
  const byPath = new Map<string, ProjectRecord>()
  for (const project of projects) {
    for (const path of [project.path, ...project.folders]) {
      const key = normalizeProjectPath(path)
      if (key && !byPath.has(key)) byPath.set(key, project)
    }
  }
  return { byPath, activeCwd }
}

export function sessionProjectName(session: SessionRecord, projects?: SessionProjects): string {
  const key = normalizeProjectPath(session.projectPath)
  return (key ? projects?.byPath?.get(key)?.name.trim() : undefined)
    || session.projectPath.split(/[\\/]/).filter(Boolean).at(-1)
    || session.projectPath || 'Unknown project'
}

export function isCurrentProject(session: SessionRecord, projects?: SessionProjects): boolean {
  const { activeCwd, byPath } = projects ?? {}
  if (!activeCwd) return false
  const activeKey = normalizeProjectPath(activeCwd)
  const sessionKey = normalizeProjectPath(session.projectPath)
  if (!activeKey || !sessionKey) return false
  const active = byPath?.get(activeKey)
  return sessionKey === activeKey || Boolean(active && active === byPath?.get(sessionKey))
}

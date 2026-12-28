import { isLiveSpecialist } from 'apex-core/specialists/status'
import { isSessionRunning, isSessionWaiting, sessionAttentionSignature, signatureCleared } from '@/app/session-attention'
import type { SessionLive } from '@/app/session-live'
import type { ProjectRecord, ProjectSortMode, SessionRecord, SpecialistRosterEntry } from '@/types/api'
import { sortProjects } from './project-order'
import { classifyTool, type ToolKind } from './tool-kind'

const RECENT_PROJECT_LIMIT = 5

export function compareByLastUserMessage(left: SessionRecord, right: SessionRecord): number {
  const difference = Date.parse(right.lastUserMessageAt ?? right.createdAt) - Date.parse(left.lastUserMessageAt ?? left.createdAt)
  return difference || right.createdAt.localeCompare(left.createdAt) || left.filePath.localeCompare(right.filePath)
}

export function projectSearchText(project: ProjectRecord): string {
  return [project.name, project.path, ...project.folders].join(' ').toLowerCase()
}

/** A project-only hit should not expand every session in the sidebar. For mixed
 * queries, words already matched by the project need not occur in the session. */
export function matchesSession(session: SessionRecord, terms: readonly string[], projectText = ''): boolean {
  if (terms.length === 1 && terms[0] === session.id.toLowerCase()) return true
  const text = `${session.title} ${session.preview ?? ''}`.toLowerCase()
  return terms.every((term) => text.includes(term) || projectText.includes(term))
}

export function sidebarLibrary({ projects, sessionsByProject, query, sort, activeProjectId, expanded, draftScopes }: {
  draftScopes?: ReadonlySet<string>
  projects: readonly ProjectRecord[]
  sessionsByProject: ReadonlyMap<string, SessionRecord[]>
  query: string
  sort: ProjectSortMode
  activeProjectId?: string
  expanded: boolean
}) {
  const matchingSessions = new Map<string, SessionRecord[]>()
  if (query || draftScopes) {
    const terms = query.split(/\s+/)
    const projectHits: ProjectRecord[] = []
    const sessionHits: ProjectRecord[] = []
    let resultCount = 0
    for (const project of projects) {
      const projectText = projectSearchText(project)
      const projectMatch = terms.every((term) => projectText.includes(term))
      if (projectMatch && !draftScopes) projectHits.push(project)
      const matches = sessionsByProject.get(project.id)?.filter((session) =>
        (!draftScopes || draftScopes.has(`${project.id}:${session.id}`)) && matchesSession(session, terms, draftScopes || !projectMatch ? projectText : ''))
      if (matches?.length) {
        matchingSessions.set(project.id, matches)
        sessionHits.push(project)
        resultCount += matches.length
      }
    }
    return {
      projectSections: [
        { id: 'project-matches', label: 'Project matches', projects: sortProjects(projectHits, sort) },
        { id: 'session-matches', label: 'Session matches', projects: sortProjects(sessionHits, sort) },
      ],
      matchingSessions, resultCount: resultCount + projectHits.length, extraProjects: 0,
    }
  }

  const pinned = projects.filter((project) => project.pinned)
  const unpinned = projects.filter((project) => !project.pinned)
  const extraProjects = Math.max(0, unpinned.length - RECENT_PROJECT_LIMIT)
  let visible = unpinned
  if (!expanded && extraProjects) {
    visible = sortProjects(unpinned, 'recent').slice(0, RECENT_PROJECT_LIMIT)
    const current = unpinned.find((project) => project.id === activeProjectId)
    if (current && !visible.includes(current)) visible[RECENT_PROJECT_LIMIT - 1] = current
  }
  const rows = sortProjects([...pinned, ...visible], sort)
  return {
    projectSections: [{ id: 'projects', label: 'Projects', projects: rows }],
    matchingSessions, resultCount: rows.length, extraProjects,
  }
}

export function sessionNeedsAttention(session: SessionRecord, cleared: Readonly<Record<string, string>>): boolean {
  const signature = sessionAttentionSignature(session)
  return Boolean(signature && !signatureCleared(signature, cleared[session.id], session.unread))
}

type AgentStatuses = readonly Pick<SpecialistRosterEntry, 'status'>[]
export type SessionGroup = 'running' | 'attention'

export function sessionGroup(session: SessionRecord, live: SessionLive | undefined, specialists: AgentStatuses | undefined, cleared: Readonly<Record<string, string>>): SessionGroup | undefined {
  if (isSessionRunning(session, live, specialists)) return 'running'
  if (isSessionWaiting(session) || live?.pendingQuestion || sessionNeedsAttention(session, cleared)) return 'attention'
  return undefined
}

const toolActivity: Record<ToolKind, string> = {
  terminal: 'Running command', web: 'Web activity', file: 'File activity', git: 'Git activity',
  question: 'Asking a question', mcp: 'Using tool',
}

/** Keep prompts, command arguments and question contents out of the navigation chrome. */
export function activityLabel(session: SessionRecord, live?: SessionLive, specialists?: AgentStatuses): string {
  if (live?.pendingQuestion || isSessionWaiting(session)) return 'Needs input'
  if (live?.phase === 'compacting') return 'Compacting'
  if (live?.phase === 'retrying') return 'Retrying'
  const agents = specialists?.filter((specialist) => isLiveSpecialist(specialist.status)).length
  if (agents) return `${agents} active agent${agents === 1 ? '' : 's'}`
  if (live?.phase === 'tool') return toolActivity[classifyTool(live.currentTool?.name ?? '')]
  if (isSessionRunning(session, live)) return 'Working'
  return session.status === 'failed' ? 'Failed' : 'Ready to review'
}

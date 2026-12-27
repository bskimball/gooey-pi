import { endsMention } from '@/lib/capability-mentions'
import { isCurrentProject, sessionProjectName, type SessionProjects } from '@/lib/session-projects'
import type { HarnessId, SessionRecord } from '@/types/api'

export interface SessionMention {
  start: number
  end: number
  text: string
  session: SessionRecord
}

export const SESSION_ROUTING_BEGIN = '===== BEGIN GOOEYPI SESSION REFERENCES ====='
export const SESSION_ROUTING_END = '===== END GOOEYPI SESSION REFERENCES ====='

export interface SessionRoutingSplit {
  text: string
  block?: string
}

export interface RoutedSessionReference {
  label: string
  sessionId: string
  harness: HarnessId
}

const boundaryBefore = (value: string | undefined): boolean => value === undefined || /[\s([{"'`]/.test(value)

/** Resolves exact visible @title references to stable session IDs. */
export function findSessionMentions(
  value: string,
  sessions: readonly SessionRecord[],
  preferredIds: ReadonlyMap<string, string> = new Map(),
  projects?: SessionProjects,
): SessionMention[] {
  if (!value.includes('@')) return []
  const byTitle = new Map<string, SessionRecord>()
  for (const session of sessions) {
    const title = session.title.trim().toLocaleLowerCase()
    if (!title) continue
    const previous = byTitle.get(title)
    const preferred = preferredIds.get(title)
    if (!previous || preferred === session.id ||
      (previous.id !== preferred && isCurrentProject(session, projects) && !isCurrentProject(previous, projects))) {
      byTitle.set(title, session)
    }
  }
  const candidates = [...byTitle].sort(([left], [right]) => right.length - left.length)
  const lowerValue = value.toLocaleLowerCase()
  const mentions: SessionMention[] = []
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] !== '@' || !boundaryBefore(value[index - 1])) continue
    const match = candidates.find(([title]) =>
      lowerValue.startsWith(title, index + 1) && endsMention(value, index + 1 + title.length))
    if (!match) continue
    const [, session] = match
    const end = index + session.title.trim().length + 1
    mentions.push({ start: index, end, text: value.slice(index, end), session })
    index = end - 1
  }
  return mentions
}

/** Adds immutable ids for the model while preserving the user's visible @title text. */
export function appendSessionRouting(
  prompt: string,
  sessions: readonly SessionRecord[],
  preferredIds?: ReadonlyMap<string, string>,
  projects?: SessionProjects,
): string {
  const mentions = findSessionMentions(prompt, sessions, preferredIds, projects)
  const unique = mentions.filter((mention, index) => mentions.findIndex((candidate) => candidate.session.id === mention.session.id && candidate.session.harness === mention.session.harness) === index)
  if (!unique.length) return prompt
  const visiblePrompt = prompt
    .replaceAll(SESSION_ROUTING_BEGIN, '[session reference boundary omitted]')
    .replaceAll(SESSION_ROUTING_END, '[session reference boundary omitted]')
  const references = unique.map(({ text, session }) => {
    // Keep metadata on one line and prevent project names from opening routing blocks or invoking skills.
    const project = JSON.stringify(sessionProjectName(session, projects)).replaceAll('=', '\\u003d').replaceAll('$', '\\u0024').replaceAll('@', '\\u0040')
    return `- ${JSON.stringify(text)}: ${session.harness} session UUID ${session.id}. Project: ${project}.`
  })
  return [
    visiblePrompt, '', SESSION_ROUTING_BEGIN,
    'Use the exact session IDs below. Titles and project names are display labels only.',
    'Use gooeypi_session_read to inspect a session. Use gooeypi_session_send only when the user explicitly asks to message or coordinate with that session. Use gooeypi_session_wait if a reply is needed.',
    ...references, SESSION_ROUTING_END,
  ].join('\n')
}

/** Removes model-only session routing before a sent prompt is rendered to the user. */
export function splitSessionRouting(value: string): SessionRoutingSplit {
  const begin = value.lastIndexOf(SESSION_ROUTING_BEGIN)
  if (begin < 0) return { text: value }
  const end = value.indexOf(SESSION_ROUTING_END, begin + SESSION_ROUTING_BEGIN.length)
  if (end < 0) return { text: value }
  return {
    text: `${value.slice(0, begin)}${value.slice(end + SESSION_ROUTING_END.length)}`.trimEnd(),
    block: value.slice(begin + SESSION_ROUTING_BEGIN.length, end).trim(),
  }
}

// Match the native store's canonical, single encodeURIComponent path segment.
function isNativeSessionId(id: string): boolean {
  const match = /^native:\/\/(?:codex|antigravity|claude)\/([^/?#]+)$/.exec(id)
  if (!match) return false
  try {
    return encodeURIComponent(decodeURIComponent(match[1])) === match[1]
  } catch {
    return false
  }
}

/** Parses only the bounded reference lines emitted by appendSessionRouting. */
export function routedSessionReferences(block: string | undefined): RoutedSessionReference[] {
  if (!block) return []
  const references: RoutedSessionReference[] = []
  const seen = new Set<string>()
  for (const line of block.split('\n').slice(0, 100)) {
    const match = /^- ("(?:\\.|[^"\\])*"): (prime|omp|pi|native) session UUID (\S{1,4096})\.(?=\s|$)/.exec(line)
    if (!match) continue
    const [, rawLabel, harness, sessionId] = match
    if (harness === 'native' ? !isNativeSessionId(sessionId) : !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(sessionId)) continue
    let label: unknown
    try { label = JSON.parse(rawLabel) } catch { continue }
    if (typeof label !== 'string' || !label.startsWith('@') || label.length > 201) continue
    const key = `${harness}:${sessionId}`
    if (seen.has(key)) continue
    seen.add(key)
    references.push({ label, harness: harness as HarnessId, sessionId })
  }
  return references
}

// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Sidebar, type SidebarProps } from '../../apps/desktop/src/components/Sidebar'
import { AppToast } from '../../apps/desktop/src/components/AppToast'
import { sessionAttentionSignature } from '../../apps/desktop/src/app/session-attention'
import type { ProjectRecord, SessionRecord } from '../../apps/desktop/src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const project: ProjectRecord = {
  id: 'project', harness: 'pi', name: 'Project', path: '/project', folders: ['/project'], primaryFolder: '/project',
  pinned: false, createdAt: '2026-01-01T00:00:00.000Z', lastOpenedAt: '2026-01-01T00:00:00.000Z', sessionCount: 1,
}
const session: SessionRecord = {
  id: 'session', harness: 'pi', filePath: '/sessions/session.jsonl', projectPath: '/project', title: 'Session',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', status: 'idle', depth: 0,
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  window.localStorage.clear()
  vi.restoreAllMocks()
})

const noop = () => undefined

async function press(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}
async function rightClick(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
  })
}

async function renderSidebar(overrides: Partial<SidebarProps> = {}) {
  await act(async () => root.render(<Sidebar
    projects={[project]} sessions={[session]} activeView="session"
    onSelectProject={noop} onSelectSession={noop} onNewSession={noop}
    onAddProject={noop} onRemoveProject={noop} onClose={noop}
    onRenameSession={async () => undefined} onArchiveSession={async () => undefined}
    {...overrides}
  />))
}

async function search(value: string) {
  const input = container.querySelector<HTMLInputElement>('[aria-label="Search projects and sessions"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const library = Array.from({ length: 8 }, (_, index): ProjectRecord => ({
  ...project, id: `project-${index}`, name: `Project ${index}`, path: `/project-${index}`,
  folders: [`/project-${index}`], primaryFolder: `/project-${index}`,
  lastOpenedAt: `2026-01-0${index + 1}T00:00:00.000Z`,
}))

const projectNames = (selector = '.project-row__main') => [...container.querySelectorAll(selector)].map((button) => button.textContent)

describe('sidebar project working set', () => {
  it('keeps all pinned projects and five recent projects, including the current project, collapsed by default', async () => {
    const projects = [...library, { ...project, pinned: true, name: 'Pinned' }]
    await renderSidebar({ projects, activeProjectId: 'project-0' })
    expect(projectNames()).toEqual(['Pinned', 'Project 7', 'Project 6', 'Project 5', 'Project 4', 'Project 0'])
    expect(container.querySelector('.project-row .project-row__pin')).not.toBeNull()
    expect(container.querySelector('[aria-label="Expand Project 0"]')?.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelectorAll('[aria-expanded="false"].project-row__collapse')).toHaveLength(6)
    expect(container.querySelector('.session-list')).toBeNull()

    await renderSidebar({ projects, activeProjectId: 'project-0', projectSortMode: 'alphabetical' })
    expect(projectNames()).toEqual(['Pinned', 'Project 0', 'Project 4', 'Project 5', 'Project 6', 'Project 7'])
  })

  it('reveals the full sorted project library without dropping pins, the current project, or expansion state', async () => {
    const projects = [...library, { ...project, pinned: true, name: 'Pinned' }]
    await renderSidebar({ projects, activeProjectId: 'project-0', projectSortMode: 'alphabetical' })
    const initial = projectNames()
    await press(container.querySelector('[aria-label="Expand Project 0"]')!)
    const toggle = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Show 3 more projects')!
    await press(toggle)
    expect(projectNames()).toEqual(['Pinned', ...library.map((item) => item.name)])
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    await search('Project 2')
    expect(projectNames()).toEqual(['Project 2'])
    await search('')
    expect(projectNames()).toHaveLength(9)
    await press([...container.querySelectorAll('button')].find((button) => button.textContent === 'Show fewer projects')!)
    expect(projectNames()).toEqual(initial)
    expect(container.querySelector('[aria-label="Collapse Project 0"]')).not.toBeNull()
  })

  it('remembers explicit expansion and collapse across remounts, including collapse all', async () => {
    const second = { ...project, id: 'second', name: 'Second' }
    const props = { projects: [project, second], activeProjectId: project.id }
    await renderSidebar(props)
    expect(container.querySelectorAll('.session-list')).toHaveLength(0)
    expect(JSON.parse(window.localStorage.getItem('prime-work.sidebar-collapsed-projects') ?? '{}')).toEqual({})

    await press(container.querySelector('[aria-label="Expand Project"]')!)
    await act(async () => root.render(null))
    await renderSidebar(props)
    expect(container.querySelector('[aria-label="Collapse Project"]')?.getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelector('[aria-label="Expand Second"]')?.getAttribute('aria-expanded')).toBe('false')

    await press(container.querySelector('[aria-label="Collapse Project"]')!)
    await press(container.querySelector('[aria-label="Expand Second"]')!)
    await act(async () => root.render(null))
    await renderSidebar(props)
    expect(container.querySelector('[aria-label="Expand Project"]')?.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('[aria-label="Collapse Second"]')?.getAttribute('aria-expanded')).toBe('true')

    await press(container.querySelector('[aria-label="Collapse all projects"]')!)
    await act(async () => root.render(null))
    await renderSidebar(props)
    expect(container.querySelectorAll('.session-list')).toHaveLength(0)
    expect(container.querySelectorAll('.project-row__collapse[aria-expanded="false"]')).toHaveLength(2)
  })

  it('keeps active and new projects collapsed through async hydration', async () => {
    await renderSidebar({ projects: [], sessions: [], loading: true })
    await renderSidebar({ projects: [project], sessions: [session], loading: false, activeProjectId: project.id, activeSessionId: session.id })
    expect(container.querySelector('[aria-label="Expand Project"]')?.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('.session-list')).toBeNull()
    expect(JSON.parse(window.localStorage.getItem('prime-work.sidebar-collapsed-projects') ?? '{}')).toEqual({})

    const added: ProjectRecord = { ...project, id: 'added', name: 'Added', path: '/added', folders: ['/added'], primaryFolder: '/added' }
    const addedSession: SessionRecord = { ...session, id: 'added-session', projectPath: '/added', title: 'Added session' }
    await renderSidebar({ projects: [project, added], sessions: [session, addedSession], activeProjectId: added.id, activeSessionId: addedSession.id })
    expect(container.querySelector('[aria-label="Expand Added"]')?.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('.session-list')).toBeNull()
  })

  it('searches the entire library without expanding sessions for a project name or folder match', async () => {
    const onSelectProject = vi.fn()
    await renderSidebar({ projects: library, sessions: [{ ...session, projectPath: '/project-0' }], onSelectProject })
    expect(projectNames()).not.toContain('Project 0')
    await search('Project 0')
    expect(projectNames()).toEqual(['Project 0'])
    expect(container.querySelector('.session-list')).toBeNull()
    expect(container.querySelector('[aria-label="Project matches"]')).not.toBeNull()
    await search('/project-0')
    expect(projectNames()).toEqual(['Project 0'])
    await press(container.querySelector('.project-row__main')!)
    expect(onSelectProject).toHaveBeenCalledWith(library[0])
    expect(container.querySelector<HTMLInputElement>('#session-search')?.value).toBe('')
  })

  it('combines project, folder, title and preview terms and finds exact session IDs outside the working set', async () => {
    const target = { ...session, projectPath: '/project-0', title: 'Invoice export', preview: 'Fix rounding', id: '019fdf24-abcd-7000-8000-000000000010' }
    const sessions = [target, { ...target, id: 'closed', archived: true }, { ...target, id: 'hidden', role: 'coordinator' as const }]
    const onSelectSession = vi.fn()
    await renderSidebar({ projects: library, sessions, onSelectSession })
    await search('  ROUNDING   project-0 invoice ')
    expect(container.querySelectorAll('.session-row')).toHaveLength(1)
    expect(container.querySelector('.session-row__title')?.textContent).toBe(target.title)
    await search('project-1 rounding')
    expect(container.querySelector('.session-row')).toBeNull()
    await search(target.id.toUpperCase())
    const input = container.querySelector<HTMLInputElement>('#session-search')!
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', isComposing: true })) })
    expect(onSelectSession).not.toHaveBeenCalled()
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' })) })
    expect(onSelectSession).toHaveBeenCalledWith(target)
    expect(input.value).toBe('')
  })

  it('searches without changing collapse state, pages matches, and expands the chosen session project', async () => {
    const matches = Array.from({ length: 9 }, (_, index) => ({ ...session, id: `match-${index}`, title: `Needle ${index}` }))
    const onSelectSession = vi.fn()
    await renderSidebar({ sessions: [...matches, { ...session, id: 'unrelated', title: 'Unrelated' }, { ...session, id: 'archived', title: 'Needle archived', archived: true }], onSelectSession })
    await press(container.querySelector('[aria-label="Collapse all projects"]')!)
    await search('needle')
    expect(container.querySelector('[aria-label="Project matches"]')).toBeNull()
    expect(container.querySelector('[aria-label="Session matches"]')).not.toBeNull()
    expect(container.querySelectorAll('.session-row-wrap')).toHaveLength(7)
    expect(container.textContent).not.toContain('Unrelated')
    expect(container.textContent).not.toContain('Needle archived')
    await press(container.querySelector('.session-row--empty')!)
    expect(container.querySelectorAll('.session-row-wrap')).toHaveLength(9)
    expect(JSON.parse(window.localStorage.getItem('prime-work.sidebar-collapsed-projects')!)).toEqual({ project: true })
    await press(container.querySelector('[title="Needle 0"]')!)
    expect(onSelectSession).toHaveBeenCalledWith(matches[0])
    expect(container.querySelector('.session-list')).not.toBeNull()
    await search('unmatched')
    expect(container.textContent).toContain('No matching projects or sessions')
    await press(container.querySelector('[aria-label="Clear search"]')!)
    expect(container.querySelector('[aria-label="Collapse Project"]')).not.toBeNull()
  })

  it('keeps selected, running, and attention sessions visible beyond the recent slice and pages older history', async () => {
    const sessions: SessionRecord[] = Array.from({ length: 18 }, (_, index) => ({
      ...session, id: `history-${index}`, title: `History ${index}`, filePath: `/sessions/${index}.jsonl`,
      lastUserMessageAt: new Date(Date.UTC(2026, 0, 20 - index)).toISOString(),
      status: index === 9 ? 'running' : index === 11 ? 'waiting' : index === 12 ? 'failed' : 'complete',
      unread: index === 13,
    }))
    const props = { sessions, activeProjectId: project.id, activeSessionId: 'history-17' }
    await renderSidebar(props)
    await press(container.querySelector('[aria-label="Expand Project"]')!)
    const titles = () => [...container.querySelectorAll('.session-row__title')].map((row) => row.textContent)
    expect(titles()).toEqual([...Array.from({ length: 7 }, (_, index) => `History ${index}`), 'History 9', 'History 11', 'History 12', 'History 13', 'History 17'])
    expect(container.querySelector('.session-row--empty')?.textContent).toBe('Show older sessions (6)')
    await press(container.querySelector('.session-row--empty')!)
    expect(titles()).toHaveLength(15)
    expect(new Set(titles()).size).toBe(15)
    expect(container.querySelector('.session-row--empty')?.textContent).toBe('Show older sessions (3)')
    await press(container.querySelector('.session-row--empty')!)
    expect(titles()).toHaveLength(18)
    expect(container.querySelector('.session-row--empty')).toBeNull()
    await search('unmatched')
    await press(container.querySelector('[aria-label="Clear search"]')!)
    expect(titles()).toHaveLength(18)
  })

  it('does not promote cleared notifications into the recent slice', async () => {
    const sessions: SessionRecord[] = Array.from({ length: 9 }, (_, index) => ({
      ...session, id: `history-${index}`, title: `History ${index}`,
      lastUserMessageAt: new Date(Date.UTC(2026, 0, 20 - index)).toISOString(),
      status: index === 8 ? 'failed' : 'idle',
    }))
    await renderSidebar({ sessions, activeProjectId: project.id, clearedAttention: { 'history-8': sessionAttentionSignature(sessions[8])! } })
    await press(container.querySelector('[aria-label="Expand Project"]')!)
    expect(container.querySelectorAll('.session-row-wrap')).toHaveLength(7)
    expect(container.querySelector('[title="History 8"]')).toBeNull()
    expect(container.querySelector('.session-row--empty')?.textContent).toBe('Show older sessions (2)')
  })

  it('does not force open collapsed projects on external activeSession changes, while intentional sidebar reveals open them', async () => {
    const sessions = [session, { ...session, id: 'second', title: 'Second session' }]
    await renderSidebar({ sessions, activeProjectId: project.id, activeSessionId: session.id })
    expect(container.querySelector('.session-list')).toBeNull()

    await renderSidebar({ sessions, activeProjectId: project.id, activeSessionId: 'second' })
    expect(container.querySelector('.session-list')).toBeNull()

    await press(container.querySelector('.project-row__main')!)
    expect(container.querySelector('.session-list')).not.toBeNull()
    expect(container.querySelector('.session-row-wrap.is-selected')?.textContent).toContain('Second session')

    await press(container.querySelector('[aria-label="Collapse Project"]')!)
    expect(container.querySelector('.session-list')).toBeNull()

    await renderSidebar({ sessions, activeProjectId: project.id, activeSessionId: session.id })
    expect(container.querySelector('.session-list')).toBeNull()

    await press(container.querySelector('[aria-label="Expand Project"]')!)
    expect(container.querySelector('.session-row-wrap.is-selected')?.textContent).toContain('Session')
  })

  it.each(['project', 'session'])('persists selection expansion when choosing a %s closes the sidebar drawer', async (target) => {
    const closeDrawer = () => root.render(null)
    await renderSidebar({ activeProjectId: project.id, onSelectProject: closeDrawer, onSelectSession: closeDrawer })
    await press(container.querySelector('[aria-label="Collapse all projects"]')!)
    if (target === 'session') await search('Session')
    await press(container.querySelector(target === 'project' ? '.project-row__main' : '.session-row')!)
    expect(container.childElementCount).toBe(0)
    await renderSidebar({ activeProjectId: project.id, activeSessionId: session.id })
    expect(container.querySelector('[aria-label="Collapse Project"]')).not.toBeNull()
    expect(container.querySelector('.session-row-wrap.is-selected')?.textContent).toContain('Session')
  })

  it('shows concise recency in session meta and trailing status glyphs for attention and running states', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-01-01T00:10:00.000Z'))
    await renderSidebar({ activeProjectId: project.id, sessions: [{ ...session, status: 'complete' }] })
    await press(container.querySelector('[aria-label="Expand Project"]')!)
    expect(container.querySelector('.session-row__meta')?.textContent).not.toBe('Finished')
    expect(container.querySelector('.session-row__meta')?.textContent).toContain('10')
    expect(container.querySelector('.session-row__meta')?.getAttribute('title')).toBe('10 minutes ago')
    expect(container.querySelector('.session-row-wrap .session-row__trail')?.childElementCount).toBe(0)
    await renderSidebar({ activeProjectId: project.id, sessions: [{ ...session, status: 'waiting' }] })
    expect(container.querySelector('.session-row-wrap .session-row .sr-only')?.textContent).toBe('Waiting for input: ')
    expect(container.querySelector('.session-row-wrap .session-row__waiting')).not.toBeNull()
    expect(container.querySelector('.session-row-wrap .session-row__dot')).toBeNull()
    await renderSidebar({ activeProjectId: project.id, sessions: [{ ...session, status: 'complete', unread: true }] })
    expect(container.querySelector('.session-row-wrap .session-row__dot')).not.toBeNull()
    expect(container.querySelector('.session-row-wrap .session-row__waiting')).toBeNull()
    await renderSidebar({ activeProjectId: project.id, sessions: [{ ...session, status: 'failed' }] })
    expect(container.querySelector('.session-row-wrap .session-row .sr-only')?.textContent).toBe('Failed: ')
    expect(container.querySelector('.session-row-wrap .status-mark--failed')).not.toBeNull()
  })

  it('keeps activity indicators visible while collapsed and surfaces cross-project attention and running groups', async () => {
    const sessions: SessionRecord[] = [
      { ...session, id: 'running', title: 'Recent running', projectPath: '/project-7', status: 'running' },
      { ...session, id: 'waiting', title: 'Recent waiting', projectPath: '/project-7', status: 'waiting' },
      { ...session, id: 'other-running', title: 'Other running', projectPath: '/project-0', status: 'running' },
      { ...session, id: 'other-failed', title: 'Other failed', projectPath: '/project-0', status: 'failed' },
    ]
    const onSelectSession = vi.fn()
    await renderSidebar({ projects: library, sessions, onSelectSession })
    const before = projectNames()
    expect(container.querySelector('.session-list')).toBeNull()
    expect(container.querySelector('.project-working')).not.toBeNull()
    expect(container.querySelector('.project-attention')?.textContent).toBe('1')
    expect(container.querySelectorAll('[aria-label="Needs you"] .sidebar-attention__row')).toHaveLength(2)
    expect(container.querySelectorAll('[aria-label="Running"] .sidebar-attention__row')).toHaveLength(2)
    await press(container.querySelector('[aria-label="Needs you"] .sidebar-attention__row')!)
    expect(onSelectSession).toHaveBeenCalled()
    expect(container.textContent).not.toContain('All projects')

    await renderSidebar({ projects: library, sessions, clearedAttention: { waiting: sessionAttentionSignature(sessions[1])!, 'other-failed': sessionAttentionSignature(sessions[3])! } })
    expect(container.querySelector('.project-attention')).toBeNull()
    expect(container.querySelectorAll('[aria-label="Needs you"] .sidebar-attention__row')).toHaveLength(1)
    expect(projectNames()).toEqual(before)
  })

  it('shows live agents on an otherwise idle session without counting settled agents', async () => {
    await renderSidebar({ specialistRosters: { [session.filePath]: [
      { id: 'a', agent: 'scout', mission: 'Look up', status: 'running' },
      { id: 'b', agent: 'oracle', mission: 'Check', status: 'waiting' },
      { id: 'c', agent: 'scout', mission: 'Finished', status: 'done' },
    ] } })
    expect(container.querySelector('[aria-label="Running"] .sidebar-attention__row')?.textContent).toContain('2 active agents')
  })

  it('prioritizes pending questions over running work and skips folded activity groups on the keyboard', async () => {
    const busy = { ...session, id: 'busy', filePath: '/busy', title: 'Run the suite' }
    const waiting = { ...session, id: 'waiting', filePath: '/waiting', title: 'Choose a plan', status: 'running' as const }
    await renderSidebar({ sessions: [busy, waiting], liveBySession: {
      '/busy': { runtimeId: 'a', lastEventAt: 1, phase: 'tool', currentTool: { startedAt: 1, name: 'bash', summary: 'private arguments' } },
      '/waiting': { runtimeId: 'b', lastEventAt: 2, phase: 'thinking', pendingQuestion: { id: 'q', method: 'select', title: 'private question', runtimeId: 'b' } },
    } })
    const attention = container.querySelector('[aria-label="Needs you"]')!
    const running = container.querySelector('[aria-label="Running"]')!
    expect(attention.textContent).toContain('Needs input')
    expect(running.textContent).toContain('Running command')
    expect(running.textContent).not.toContain(waiting.title)
    expect(container.textContent).not.toContain('private')
    await press(attention.querySelector('button[aria-expanded]')!)
    const input = container.querySelector<HTMLInputElement>('#session-search')!
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown' })) })
    expect(document.activeElement).toBe(running.querySelector('.sidebar-attention__row'))
    await act(async () => { document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowUp' })) })
    expect(document.activeElement).toBe(input)
  })

  it('ignores invalid stored collapse data and stays usable when storage is unavailable', async () => {
    window.localStorage.setItem('prime-work.sidebar-collapsed-projects', '{broken')
    await renderSidebar({ activeProjectId: project.id })
    expect(container.querySelector('[aria-label="Expand Project"]')).not.toBeNull()
    expect(container.querySelector('.session-list')).toBeNull()
    await act(async () => root.render(null))
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('Storage unavailable') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage unavailable') })
    await renderSidebar()
    await press(container.querySelector('[aria-label="Expand Project"]')!)
    expect(container.querySelector('.session-list')).not.toBeNull()
  })
})

describe('sidebar project context menu', () => {
  it('sorts projects from the section menu and toggles pinning from project options', async () => {
    const projects = [
      { ...project, id: 'zeta', name: 'Zeta', lastOpenedAt: '2026-01-01T00:00:00.000Z' },
      { ...project, id: 'alpha', name: 'Alpha', lastOpenedAt: '2026-02-01T00:00:00.000Z' },
    ]
    const onSetProjectSortMode = vi.fn()
    const onTogglePinProject = vi.fn()
    await act(async () => {
      root.render(
        <Sidebar
          projects={projects} sessions={[session]} activeView="session" projectSortMode="recent"
          onSetProjectSortMode={onSetProjectSortMode} onTogglePinProject={onTogglePinProject}
          onSelectProject={noop} onSelectSession={noop} onNewSession={noop} onAddProject={noop} onRemoveProject={noop}
          onClose={noop} onRenameSession={async () => undefined} onArchiveSession={async () => undefined}
        />,
      )
    })

    expect([...container.querySelectorAll('.project-row__main')].map((button) => button.textContent)).toEqual(['Alpha', 'Zeta'])
    await press(container.querySelector('[aria-label="Sort projects"]')!)
    const alphabetical = [...container.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((item) => item.textContent?.includes('Alphabetical'))
    expect(alphabetical).toBeDefined()
    await press(alphabetical!)
    expect(onSetProjectSortMode).toHaveBeenCalledWith('alphabetical')

    await rightClick(container.querySelector('.project-row')!)
    const pin = [...container.querySelectorAll('[aria-label^="Project options"] button')].find((button) => button.textContent?.includes('Pin project'))
    expect(pin).toBeDefined()
    await press(pin!)
    expect(onTogglePinProject).toHaveBeenCalledWith(projects[1])
  })

  it('exposes pinning without requiring a right click', async () => {
    const onTogglePinProject = vi.fn()
    await renderSidebar({ onTogglePinProject })
    await press(container.querySelector('[aria-label="Manage project Project"]')!)
    const pin = container.querySelector('[role="menu"] [role="menuitem"]')!
    expect(pin.textContent).toContain('Pin project')
    await press(pin)
    expect(onTogglePinProject).toHaveBeenCalledWith(project)
  })

  it('dismisses the sort menu when adding a project', async () => {
    await act(async () => {
      root.render(
        <Sidebar
          projects={[project]} sessions={[session]} activeView="session" projectSortMode="recent"
          onSelectProject={noop} onSelectSession={noop} onNewSession={noop} onAddProject={noop} onRemoveProject={noop}
          onClose={noop} onRenameSession={async () => undefined} onArchiveSession={async () => undefined}
        />,
      )
    })

    await press(container.querySelector('[aria-label="Sort projects"]')!)
    expect(container.querySelector('[role="menuitemradio"]')).not.toBeNull()
    await act(async () => {
      container.querySelector('[aria-label="Add project"]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    })
    expect(container.querySelector('[role="menuitemradio"]')).toBeNull()
  })

  it('omits pinning for inferred projects', async () => {
    await act(async () => {
      root.render(
        <Sidebar
          projects={[{ ...project, inferred: true }]} sessions={[session]} activeView="session"
          onSelectProject={noop} onSelectSession={noop} onNewSession={noop} onAddProject={noop} onRemoveProject={noop}
          onClose={noop} onRenameSession={async () => undefined} onArchiveSession={async () => undefined}
        />,
      )
    })
    await rightClick(container.querySelector('.project-row')!)
    expect([...container.querySelectorAll('[aria-label^="Project options"] button')].some((button) => button.textContent?.includes('Pin project'))).toBe(false)
  })

  it('offers a mention only for another session with an available chat and never selects it', async () => {
    const onMentionSession = vi.fn()
    const onSelectSession = vi.fn()
    const props = { onSelectSession, activeSessionId: 'other' }
    const action = () => [...container.querySelectorAll('[aria-label="Session options"] button')]
      .find((button) => button.textContent?.includes('Mention in current chat'))
    await renderSidebar(props)
    await press(container.querySelector('[aria-label="Expand Project"]')!)
    await press(container.querySelector('[aria-label="Session options for Session"]')!)
    expect(action()).toBeUndefined()
    await renderSidebar({ ...props, onMentionSession, activeSessionId: session.id })
    expect(action()).toBeUndefined()
    await renderSidebar({ ...props, onMentionSession, activeView: 'settings' })
    expect(action()).toBeUndefined()
    await renderSidebar({ ...props, onMentionSession })
    await press(action()!)
    expect(onMentionSession).toHaveBeenCalledExactlyOnceWith(session)
    expect(onSelectSession).not.toHaveBeenCalled()
  })

  it('copies the exact session UUID from the session context menu', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    await act(async () => {
      root.render(
        <Sidebar
          projects={[project]} sessions={[session]} activeView="session"
          onSelectProject={noop} onSelectSession={noop} onNewSession={noop} onAddProject={noop} onRemoveProject={noop}
          onClose={noop} onRenameSession={async () => undefined} onArchiveSession={async () => undefined}
        />,
      )
    })

    await press(container.querySelector('[aria-label="Expand Project"]')!)
    await rightClick(container.querySelector('.session-row')!)
    const copy = [...container.querySelectorAll('[aria-label="Session options"] button')].find((button) => button.textContent?.includes('Copy session UUID'))
    expect(copy).toBeDefined()
    await press(copy!)
    expect(writeText).toHaveBeenCalledWith(session.id)
  })

  it('offers a confirmed remove action without deleting the project folder', async () => {
    const onRemoveProject = vi.fn()
    await act(async () => {
      root.render(
        <Sidebar
          projects={[project]}
          sessions={[session]}
          activeView="session"
          onSelectProject={noop}
          onSelectSession={noop}
          onNewSession={noop}
          onAddProject={noop}
          onRemoveProject={onRemoveProject}
          onClose={noop}
          onRenameSession={async () => undefined}
          onArchiveSession={async () => undefined}
        />,
      )
    })

    await rightClick(container.querySelector('.project-row')!)
    const menu = container.querySelector('[aria-label="Project options for Project"]')
    expect(menu).not.toBeNull()
    const remove = [...menu!.querySelectorAll('button')].find((button) => button.textContent?.includes('Remove project'))
    expect(remove).toBeDefined()
    await press(remove!)

    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull()
    expect(document.body.textContent).toContain('The folder and saved sessions will not be deleted.')
    await press(document.body.querySelector('.modal .button--danger')!)
    expect(onRemoveProject).toHaveBeenCalledOnce()
    expect(onRemoveProject).toHaveBeenCalledWith(project)
  })

  it('starts a session in its project and opens the add-project flow', async () => {
    const onNewSession = vi.fn()
    const onAddProject = vi.fn()
    await act(async () => {
      root.render(
        <Sidebar
          projects={[project]}
          sessions={[session]}
          activeView="session"
          onSelectProject={noop}
          onSelectSession={noop}
          onNewSession={onNewSession}
          onAddProject={onAddProject}
          onRemoveProject={noop}
          onClose={noop}
          onRenameSession={async () => undefined}
          onArchiveSession={async () => undefined}
        />,
      )
    })

    await press(container.querySelector('button[aria-label="New session in Project"]')!)
    expect(onNewSession).toHaveBeenCalledExactlyOnceWith(project)
    await press(container.querySelector('button[aria-label="Add project"]')!)
    expect(onAddProject).toHaveBeenCalledOnce()
  })

  it('shows Linux shortcut names on Linux', async () => {
    await act(async () => {
      root.render(
        <Sidebar
          platform="linux"
          overlay
          projects={[project]}
          sessions={[session]}
          activeView="session"
          onSelectProject={noop}
          onSelectSession={noop}
          onNewSession={noop}
          onAddProject={noop}
          onRemoveProject={noop}
          onClose={noop}
          onRenameSession={async () => undefined}
          onArchiveSession={async () => undefined}
        />,
      )
    })

    expect(container.querySelector('[aria-label="Hide sidebar (Ctrl+B)"]')).not.toBeNull()
    expect(container.textContent).not.toContain('⌘')
  })
})

describe('sidebar archive confirmation', () => {
  it('requires a second click and cancels when clicking elsewhere', async () => {
    const onArchiveSession = vi.fn(async () => undefined)
    await act(async () => {
      root.render(
        <Sidebar
          projects={[project]}
          sessions={[session]}
          activeView="session"
          onSelectProject={noop}
          onSelectSession={noop}
          onNewSession={noop}
          onAddProject={noop}
          onRemoveProject={noop}
          onClose={noop}
          onRenameSession={async () => undefined}
          onArchiveSession={onArchiveSession}
        />,
      )
    })

    await press(container.querySelector('[aria-label="Expand Project"]')!)
    const archive = container.querySelector('[aria-label="Archive Session"]')
    expect(archive).not.toBeNull()
    expect(archive?.getAttribute('title')).toBe('Archive Session')
    await press(archive!)
    expect(onArchiveSession).not.toHaveBeenCalled()
    expect(container.querySelector('[aria-label="Confirm archive Session"]')).not.toBeNull()

    await act(async () => document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
    expect(container.querySelector('[aria-label="Confirm archive Session"]')).toBeNull()
    expect(container.querySelector('[aria-label="Archive Session"]')).not.toBeNull()

    const restarted = container.querySelector('[aria-label="Archive Session"]')
    await press(restarted!)
    const confirm = container.querySelector('[aria-label="Confirm archive Session"]')
    await press(confirm!)
    expect(onArchiveSession).toHaveBeenCalledOnce()
    expect(onArchiveSession).toHaveBeenCalledWith(session)
  })
})

describe('sidebar session notifications', () => {
  it('mutes an acknowledged failed session without changing its failed status', async () => {
    const failedSession = { ...session, status: 'failed' as const }
    const props = {
      projects: [project],
      sessions: [failedSession],
      activeProjectId: project.id,
      activeView: 'session' as const,
      onSelectProject: noop,
      onSelectSession: noop,
      onNewSession: noop,
      onAddProject: noop,
      onRemoveProject: noop,
      onClose: noop,
      onRenameSession: async () => undefined,
      onArchiveSession: async () => undefined,
    }
    await act(async () => { root.render(<Sidebar {...props} />) })
    await press(container.querySelector('[aria-label="Expand Project"]')!)

    expect(container.querySelector('.session-row-wrap')?.classList.contains('has-attention')).toBe(true)

    const signature = sessionAttentionSignature(failedSession)!
    await act(async () => { root.render(<Sidebar {...props} clearedAttention={{ [failedSession.id]: signature }} />) })
    expect(container.querySelector('.session-row-wrap')?.classList.contains('has-attention')).toBe(false)
    const row = container.querySelector('.session-row-wrap')
    expect(row?.classList.contains('session-row-wrap--failed')).toBe(true)
    expect(row?.querySelector('.session-row .sr-only')?.textContent).toBe('Failed: ')
  })

  it('keeps only one row or sort menu open and returns focus to its trigger on Escape', async () => {
    await renderSidebar({ onSetProjectSortMode: noop })
    await press(container.querySelector('[aria-label="Expand Project"]')!)
    await press(container.querySelector('.project-row__more')!)
    expect(container.querySelector('.project-row__menu')).not.toBeNull()
    await rightClick(container.querySelector('.session-row')!)
    expect(container.querySelector('.project-row__menu')).toBeNull()
    expect(container.querySelector('.session-row__menu')).not.toBeNull()
    const sort = container.querySelector<HTMLButtonElement>('.sidebar__sort-toggle')!
    await press(sort)
    expect(container.querySelector('.session-row__menu')).toBeNull()
    const key = (element: Element, value: string) => act(async () => {
      element.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }))
    })
    await key(sort, 'ArrowDown')
    expect(document.activeElement?.textContent).toContain('Recent activity')
    await key(document.activeElement!, 'ArrowDown')
    expect(document.activeElement?.textContent).toContain('Alphabetical')
    await key(document.activeElement!, 'Escape')
    expect(container.querySelector('.sidebar__sort-menu')).toBeNull()
    expect(document.activeElement).toBe(sort)
  })

  it('allows keyboard focus within the rename form and saves only when leaving the form', async () => {
    const onRenameSession = vi.fn(async () => undefined)
    await renderSidebar({ onRenameSession })
    await press(container.querySelector('[aria-label="Expand Project"]')!)
    const edit = async () => {
      await press(container.querySelector('.session-row__more')!)
      await press([...container.querySelectorAll('.session-row__menu button')].find(button => button.textContent?.includes('Rename'))!)
      const input = container.querySelector<HTMLInputElement>('[aria-label="Rename session"]')!
      await act(async () => {
        input.focus()
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Edited title')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    await edit()
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Save session name"]')!.focus())
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Cancel rename"]')!.focus())
    expect(onRenameSession).not.toHaveBeenCalled()
    await act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onRenameSession).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(container.querySelector('.session-row'))
    await edit()
    const search = container.querySelector<HTMLInputElement>('#session-search')!
    await act(async () => search.focus())
    expect(onRenameSession).toHaveBeenCalledExactlyOnceWith(session, 'Edited title')
    expect(document.activeElement).toBe(search)
  })

  it('renames a session inline from the session menu and cancels on Escape', async () => {
    const onRenameSession = vi.fn(async () => undefined)
    await renderSidebar({ activeProjectId: project.id, onRenameSession })
    await press(container.querySelector('[aria-label="Expand Project"]')!)
    await press(container.querySelector('[aria-label="Session options for Session"]')!)

    const renameMenuItem = Array.from(container.querySelectorAll('.session-row__menu button')).find((btn) => btn.textContent?.includes('Rename'))!
    await press(renameMenuItem)

    expect(document.querySelector('[role="dialog"]')).toBeNull()
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Rename session"]')!
    expect(input).not.toBeNull()
    expect(input.value).toBe('Session')

    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(container.querySelector('input[aria-label="Rename session"]')).toBeNull()
    expect(onRenameSession).not.toHaveBeenCalled()

    await press(container.querySelector('[aria-label="Session options for Session"]')!)
    const renameAgain = Array.from(container.querySelectorAll('.session-row__menu button')).find((btn) => btn.textContent?.includes('Rename'))!
    await press(renameAgain)
    const editInput = container.querySelector<HTMLInputElement>('input[aria-label="Rename session"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(editInput, 'Renamed thread')
      editInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      editInput.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(onRenameSession).toHaveBeenCalledWith(session, 'Renamed thread')
    expect(container.querySelector('input[aria-label="Rename session"]')).toBeNull()
  })

  it('renders an Undo action on AppToast and triggers restore + dismiss on click', async () => {
    const onAction = vi.fn()
    const onDismiss = vi.fn()
    await act(async () => {
      root.render(<AppToast message="Session archived." action={{ label: 'Undo', onAction }} onDismiss={onDismiss} />)
    })
    const undo = container.querySelector<HTMLButtonElement>('.toast__action')!
    expect(undo.textContent).toBe('Undo')
    await press(undo)
    expect(onAction).toHaveBeenCalledOnce()
    expect(onDismiss).toHaveBeenCalledOnce()
  })
})

// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ProjectsPage } from '../../apps/desktop/src/pages/ProjectsPage'
import { ChangesPanel } from '../../apps/desktop/src/components/inspector/ChangesPanel'
import type { ProjectRecord } from '../../apps/desktop/src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement
let root: Root
const repos = [
  { name: 'app', path: '/app', relativePath: '.', isPrimary: true, isExtraFolder: false },
  { name: 'api', path: '/api', relativePath: '.', isPrimary: false, isExtraFolder: true },
]
const project: ProjectRecord = {
  id: 'demo', name: 'Demo', harness: 'pi', path: '/app', primaryFolder: '/app', folders: ['/app', '/api'],
  extraFolders: ['/api'], repositories: repos, sessionCount: 0, pinned: false, createdAt: '2026-04-01', lastOpenedAt: '2026-04-01',
}
beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  Reflect.deleteProperty(window, 'apex')
  vi.restoreAllMocks()
})
async function click(label: string) {
  const button = [...container.querySelectorAll('button')].find(item => item.textContent?.trim() === label)
  expect(button, label).toBeDefined()
  await act(async () => button!.click())
}

it('imports a workspace, refreshes the catalog and allows unlinking only explicitly attached folders', async () => {
  const projects = {
    importCodeWorkspace: vi.fn(async () => project), addFolder: vi.fn(async () => project),
    removeFolder: vi.fn(async () => project), list: vi.fn(async () => [project]),
  }
  Object.defineProperty(window, 'apex', { configurable: true, value: { projects } })
  const changed = vi.fn()
  const render = (record: ProjectRecord) => root.render(<ProjectsPage projects={[record]} sortMode="recent"
    onProjectsChanged={changed} onOpen={vi.fn()} onAdd={vi.fn()} onRemove={vi.fn()} onTogglePin={vi.fn()}/>)
  await act(async () => render(project))
  await click('Import .code-workspace')
  expect(projects.importCodeWorkspace).toHaveBeenCalledWith('pi')
  expect(changed).toHaveBeenCalledWith([project])
  expect(container.textContent).toContain('Repositories & folders')
  expect(container.textContent).toContain('/api')
  await click('Add folder')
  expect(projects.addFolder).toHaveBeenCalledWith('demo', 'pi')
  expect([...container.querySelectorAll('button')].filter(item => item.textContent === 'Remove')).toHaveLength(1)
  await click('Remove')
  expect(projects.removeFolder).toHaveBeenCalledWith('demo', '/api', 'pi')
  await act(async () => render({ ...project, inferred: true, readOnly: true }))
  expect(container.textContent).not.toContain('Add folder')
})

it('searches nested branches, filters pinned projects and keeps each folder disclosure across searches', async () => {
  const pinned = { ...project, pinned: true, repositories: [repos[0], { ...repos[1], branch: 'feature/sidebar' }] }
  const other = { ...project, id: 'docs', name: 'Docs', path: '/docs', primaryFolder: '/docs', folders: ['/docs'], extraFolders: [], repositories: [] }
  const onOpen = vi.fn()
  await act(async () => root.render(<ProjectsPage projects={[other, pinned]} sortMode="alphabetical"
    onOpen={onOpen} onAdd={vi.fn()} onRemove={vi.fn()} onTogglePin={vi.fn()}/>))
  const names = () => [...container.querySelectorAll('.project-item')].map(row => row.querySelector('strong')?.textContent)
  const input = container.querySelector<HTMLInputElement>('input')!
  const filter = async (term: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, term)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(names()).toEqual(['Demo', 'Docs'])
  await click('Folders (2)')
  await click('Folders (1)')
  await filter('  FEATURE/sidebar ')
  expect(names()).toEqual(['Demo'])
  expect(container.textContent).not.toContain('Repositories & folders')
  await filter('docs')
  await click('Pinned')
  expect(container.textContent).toContain('No matching projects')
  await click('Clear filters')
  expect(names()).toEqual(['Demo', 'Docs'])
  const toggles = container.querySelectorAll('[aria-expanded]')
  expect([...toggles].map(toggle => toggle.getAttribute('aria-expanded'))).toEqual(['false', 'true'])
  expect(document.getElementById(toggles[1].getAttribute('aria-controls')!)?.textContent).toContain('/docs')
  await click('Pinned')
  expect(names()).toEqual(['Demo'])
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Demo"]')!.click())
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(pinned)
})

it('routes diffs, stage and refresh to the selected repo without switching the session', async () => {
  const file = { path: 'server.ts', status: 'M', staged: false, additions: 1, deletions: 0 }
  const git = {
    status: vi.fn(async () => ({ isRepo: true, branch: 'feature', files: [file] })),
    diff: vi.fn(async () => ({ text: '+hello' })), stage: vi.fn(async () => true),
  }
  Object.defineProperty(window, 'apex', { configurable: true, value: { git } })
  const refresh = vi.fn()
  await act(async () => root.render(<ChangesPanel cwd="/app" repositories={repos} git={{ isRepo: true, branch: 'main', files: [] }} onRefreshGit={refresh}/>))
  const trigger = container.querySelector<HTMLElement>('[role=combobox]')!
  expect(trigger.textContent).toContain('app')
  await act(async () => trigger.click())
  const option = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(item => item.textContent?.includes('api'))
  await act(async () => option!.click())
  expect(git.status).toHaveBeenCalledWith('/api')
  expect(container.textContent).toContain('feature')
  expect(git.diff).toHaveBeenCalledWith('/api', 'server.ts', false)
  await click('Stage all')
  expect(git.stage).toHaveBeenCalledWith('/api', ['server.ts'])
  expect(git.status).toHaveBeenCalledTimes(2)
  expect(refresh).not.toHaveBeenCalled()
})

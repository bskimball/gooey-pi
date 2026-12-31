// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Sidebar } from '../../apps/desktop/src/components/Sidebar'
import { AppRail } from '../../apps/desktop/src/components/AppRail'
import { SessionControls } from '../../apps/desktop/src/components/SessionControls'
import { TranscriptHeader } from '../../apps/desktop/src/components/TranscriptHeader'
import { IconButton } from '../../apps/desktop/src/components/ui'
import { TitleToolbar } from '../../apps/desktop/src/components/TitleToolbar'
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
  vi.restoreAllMocks()
})

const noop = () => undefined

describe('sidebar chrome', () => {
  it('keeps one Windows menu in the rail with the sidebar open or closed', async () => {
    const toolbar = (sidebarOpen: boolean) => <>
      <AppRail onNavigate={noop} view="session" platform="win32" sidebarOpen={sidebarOpen} onToggleSidebar={noop} />
      <TitleToolbar view="session" platform="win32" sidebarOpen={sidebarOpen} onToggleSidebar={noop} />
    </>
    await act(async () => root.render(toolbar(true)))
    await vi.waitFor(() => expect(container.querySelectorAll('[aria-label="Application menu"]')).toHaveLength(1))
    await act(async () => root.render(toolbar(false)))
    const labels = [...container.querySelectorAll('.app-rail button')].map(button => button.getAttribute('aria-label'))
    expect(labels).toEqual(['Application menu', 'Sessions', 'Projects', 'Activity', 'Scheduled', 'Capabilities', 'Quota', 'Show sidebar (Ctrl+B)', 'Settings (Ctrl+,)'])
    expect(container.querySelectorAll('.app-rail__top .pi-mark')).toHaveLength(1)
  })

  it('keeps navigation in the rail and groups session actions in the transcript header', async () => {
    const onNavigate = vi.fn()
    const onReload = vi.fn()
    const onOpenInVsCode = vi.fn()
    const onToggleSidebar = vi.fn()
    const onNewSession = vi.fn()
    const controls = <SessionControls projects={[project]} sessions={[session]} platform="linux" onNewSession={onNewSession} onSelectSession={noop} />
    const render = (sidebarOpen: boolean) => act(async () => root.render(<>
      <AppRail onNavigate={onNavigate} view="session" platform="linux" sidebarOpen={sidebarOpen} onToggleSidebar={onToggleSidebar} />
      {sidebarOpen && <Sidebar
        projects={[project]} sessions={[session]} activeProjectId={project.id} activeView="session" platform="linux"
        onSelectProject={noop} onSelectSession={noop} onNewSession={onNewSession} onAddProject={noop} onRemoveProject={noop}
        onClose={noop} onRenameSession={async () => undefined} onArchiveSession={async () => undefined}
      />}
      <TitleToolbar project={project} view="session" platform="linux" onToggleInspector={noop}
        onOpenInVsCode={onOpenInVsCode}
        sidebarOpen={sidebarOpen} onToggleSidebar={onToggleSidebar} />
      <TranscriptHeader scrollRef={{ current: null }} active loading>
        {controls}
        <IconButton label="Reload" onClick={onReload}>Reload</IconButton>
      </TranscriptHeader>
    </>))
    await render(true)
    const toolbar = container.querySelector('.title-toolbar')!
    const rail = container.querySelector('.app-rail')!
    expect(rail.querySelector('[aria-current="page"]')?.getAttribute('aria-label')).toBe('Sessions')
    expect(container.querySelector('.sidebar__titlebar strong')?.textContent).toBe('Sessions')
    expect(toolbar.querySelector('[aria-label="Session history"]')).toBeNull()
    expect(toolbar.querySelector('[aria-label^="Toggle terminal"]')).toBeNull()
    await act(async () => {
      rail.querySelector<HTMLButtonElement>('[aria-label="Settings (Ctrl+,)"]')!.click()
      toolbar.querySelector<HTMLButtonElement>('[aria-label*="in VS Code"]')!.click()
      rail.querySelector<HTMLButtonElement>('[aria-label="Hide sidebar (Ctrl+B)"]')!.click()
    })
    expect(onNavigate).toHaveBeenCalledWith('settings')
    expect(onOpenInVsCode).toHaveBeenCalledWith('/project')
    expect(onToggleSidebar).toHaveBeenCalledOnce()
    await render(false)
    expect(toolbar.querySelector('[aria-label="Session history"]')).toBeNull()
    const actions = container.querySelector('[aria-label="Reload"]')!.parentElement!
    expect(actions.querySelector('[aria-label="Session history"]')).not.toBeNull()
    await act(async () => {
      actions.querySelector<HTMLButtonElement>('[aria-label="New session (Ctrl+N)"]')!.click()
      actions.querySelector<HTMLButtonElement>('[aria-label="Reload"]')!.click()
    })
    expect(onReload).toHaveBeenCalledOnce()
    expect(onNewSession).toHaveBeenCalledOnce()
  })

  it('omits Run from both layouts when the project has no scripts', async () => {
    const onRun = vi.fn()
    await act(async () => root.render(
      <TitleToolbar project={project} view="session" onRunProjectScript={onRun} onStopProjectScript={noop} />
    ))
    expect(container.querySelector('.project-run-control, [aria-label="Project tools"], [aria-label^="Run "]')).toBeNull()
    expect(onRun).not.toHaveBeenCalled()
  })

  it('runs a project script and stops the active script', async () => {
    const onRun = vi.fn()
    const onStop = vi.fn()
    const target = { ...project, discoveredScripts: [{ name: 'dev', command: 'npm run dev' }] }
    const render = (active?: 'run') => act(async () => root.render(
      <TitleToolbar project={target} view="session" onRunProjectScript={onRun} onStopProjectScript={onStop} activeProjectScriptKind={active} />
    ))
    await render()
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Run dev"]')!.click())
    expect(onRun).toHaveBeenCalledWith({ label: 'dev', command: 'npm run dev' })
    await render('run')
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Stop project script"]')!.click())
    expect(onStop).toHaveBeenCalledOnce()
  })

  it('offers each discovered script in the project tools menu', async () => {
    const onRun = vi.fn()
    const target = { ...project, discoveredScripts: [{ name: 'dev', command: 'npm run dev' }, { name: 'test', command: 'npm test' }] }
    await act(async () => root.render(
      <TitleToolbar project={target} view="session" onRunProjectScript={onRun} onStopProjectScript={noop} onOpenInVsCode={noop} />
    ))
    const trigger = container.querySelector<HTMLButtonElement>('[aria-label="Project tools"]')!
    await act(async () => trigger.click())
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    const menu = document.getElementById(trigger.getAttribute('aria-controls')!)!
    const options = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    expect(options.map(item => item.textContent)).toEqual(['Run dev', 'Run test', 'Open Project in VS Code'])
    await act(async () => options[1].click())
    expect(onRun).toHaveBeenCalledWith({ label: 'test', command: 'npm test' })
  })
})

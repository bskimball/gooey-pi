// @vitest-environment jsdom

import { createActor } from 'xstate'
import { editorPanelMachine } from '../../apps/desktop/src/components/inspector/editorPanelMachine'
import { getCachedProjectFiles, useProjectFileIndex } from '../../apps/desktop/src/hooks/useProjectFileIndex'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  FilesPanel,
  type FilesPanelViewState,
  buildTreeFromEntries,
  buildProjectTree,
  filterFileTree,
  flattenVisibleTree,
  collectDirectoryIds,
  resolveDropTarget,
} from '../../apps/desktop/src/components/inspector/FilesPanel'
import { DRAG_EXPAND_DELAY_MS } from '../../apps/desktop/src/components/inspector/filesPanelMachine'
import { ROOT_DROP_HIGHLIGHT_ID } from '../../apps/desktop/src/components/inspector/fileTree'
import type { GitStatus, ProjectFileEntry, ProjectRecord } from '../../apps/desktop/src/types/api'
import { TaskWorkflowContext, type TaskWorkflowContextValue } from '../../apps/desktop/src/lib/task-context'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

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
  Reflect.deleteProperty(window, 'apex')
  vi.restoreAllMocks()
})

async function enter(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const sampleEntries: ProjectFileEntry[] = [
  { path: 'src', type: 'directory' },
  { path: 'src/components', type: 'directory' },
  { path: 'src/components/chat', type: 'directory' },
  { path: 'src/components/chat/AgentProgress.tsx', type: 'file' },
  { path: 'src/components/chat/ChatPanel.tsx', type: 'file' },
  { path: 'src/components/layout', type: 'directory' },
  { path: 'src/components/layout/AppLayout.tsx', type: 'file' },
  { path: 'src/components/terminal', type: 'directory' },
  { path: 'package.json', type: 'file' },
  { path: 'README.md', type: 'file' },
]

const sampleProject: ProjectRecord = {
  id: 'test-project',
  harness: 'pi',
  name: 'test-project',
  path: '/workspace/test-project',
  folders: ['/workspace/test-project'],
  primaryFolder: '/workspace/test-project',
  pinned: false,
  createdAt: new Date().toISOString(),
  lastOpenedAt: new Date().toISOString(),
  sessionCount: 1,
}

const emptyGit: GitStatus = { isRepo: true, files: [] }

describe('FilesPanel tree building logic', () => {
  it('builds a hierarchical tree with proper depths and ordering', () => {
    const tree = buildTreeFromEntries(sampleEntries, '/workspace/test-project', 0)

    // Top-level should have 'src' (dir), 'package.json' (file), 'README.md' (file)
    // Directories first, then files sorted alphabetically
    expect(tree.map((n) => ({ name: n.name, type: n.type, depth: n.depth }))).toEqual([
      { name: 'src', type: 'directory', depth: 0 },
      { name: 'package.json', type: 'file', depth: 0 },
      { name: 'README.md', type: 'file', depth: 0 },
    ])

    // Inside 'src'
    const srcNode = tree[0]
    expect(srcNode.children.map((n) => ({ name: n.name, type: n.type, depth: n.depth }))).toEqual([
      { name: 'components', type: 'directory', depth: 1 },
    ])

    // Inside 'src/components'
    const componentsNode = srcNode.children[0]
    expect(
      componentsNode.children.map((n) => ({ name: n.name, type: n.type, depth: n.depth })),
    ).toEqual([
      { name: 'chat', type: 'directory', depth: 2 },
      { name: 'layout', type: 'directory', depth: 2 },
      { name: 'terminal', type: 'directory', depth: 2 },
    ])

    // Inside 'src/components/chat'
    const chatNode = componentsNode.children[0]
    expect(
      chatNode.children.map((n) => ({ name: n.name, type: n.type, depth: n.depth })),
    ).toEqual([
      { name: 'AgentProgress.tsx', type: 'file', depth: 3 },
      { name: 'ChatPanel.tsx', type: 'file', depth: 3 },
    ])
  })

  it('creates ancestor directory placeholders if missing from listing', () => {
    const entries: ProjectFileEntry[] = [
      { path: 'a/b/c/deep.txt', type: 'file' },
    ]
    const tree = buildTreeFromEntries(entries, '/root', 0)
    expect(tree.length).toBe(1)
    expect(tree[0].name).toBe('a')
    expect(tree[0].type).toBe('directory')
    expect(tree[0].children[0].name).toBe('b')
    expect(tree[0].children[0].children[0].name).toBe('c')
    expect(tree[0].children[0].children[0].children[0].name).toBe('deep.txt')
    expect(tree[0].children[0].children[0].children[0].depth).toBe(3)
  })

  it('normalizes slashes while preserving backslashes in POSIX filenames', () => {
    const entries: ProjectFileEntry[] = [
      { path: '/src///components/chat/', type: 'directory' },
      { path: '/src///components/chat/AgentProgress.tsx', type: 'file' },
      { path: 'weird\\name.txt', type: 'file' },
    ]
    const tree = buildTreeFromEntries(entries, '/workspace', 0)
    expect(tree.length).toBe(2)
    expect(tree[0].name).toBe('src')
    expect(tree[0].children[0].name).toBe('components')
    expect(tree[0].children[0].children[0].name).toBe('chat')
    expect(tree[0].children[0].children[0].children[0].name).toBe('AgentProgress.tsx')
    expect(tree[0].children[0].children[0].children[0].depth).toBe(3)
    expect(tree[1]).toMatchObject({
      name: 'weird\\name.txt',
      path: 'weird\\name.txt',
      fullPath: '/workspace/weird\\name.txt',
      type: 'file',
      depth: 0,
    })
  })

  it('filters tree nodes keeping matching files and their ancestors', () => {
    const tree = buildTreeFromEntries(sampleEntries, '/workspace/test-project', 0)
    const filtered = filterFileTree(tree, 'AgentProgress')

    expect(filtered.length).toBe(1)
    expect(filtered[0].name).toBe('src')
    expect(filtered[0].children.length).toBe(1)
    expect(filtered[0].children[0].name).toBe('components')
    expect(filtered[0].children[0].children[0].name).toBe('chat')
    expect(filtered[0].children[0].children[0].children[0].name).toBe('AgentProgress.tsx')
  })

  it('flattens visible nodes respecting expanded directories', () => {
    const tree = buildTreeFromEntries(sampleEntries, '/workspace/test-project', 0)
    const allDirIds = collectDirectoryIds(tree)

    // All collapsed by default
    const allCollapsed = flattenVisibleTree(tree, new Set(), false)
    expect(allCollapsed.map((n) => n.name)).toEqual([
      'src',
      'package.json',
      'README.md',
    ])

    // Expand only 'src'
    const srcId = '/workspace/test-project\0src'
    const srcExpanded = flattenVisibleTree(tree, new Set([srcId]), false)
    expect(srcExpanded.map((n) => n.name)).toEqual([
      'src',
      'components',
      'package.json',
      'README.md',
    ])

    // Expand all
    const allVisible = flattenVisibleTree(tree, allDirIds, false)
    expect(allVisible.map((n) => n.name)).toEqual([
      'src',
      'components',
      'chat',
      'AgentProgress.tsx',
      'ChatPanel.tsx',
      'layout',
      'AppLayout.tsx',
      'terminal',
      'package.json',
      'README.md',
    ])
  })

  it('builds multi-root tree with top-level root folders', () => {
    const groups = [
      {
        root: '/workspace/client',
        listing: {
          entries: [{ path: 'App.tsx', type: 'file' as const }],
          skipped: 0,
        },
      },
      {
        root: '/workspace/server',
        listing: {
          entries: [{ path: 'index.ts', type: 'file' as const }],
          skipped: 0,
        },
      },
    ]
    const tree = buildProjectTree(groups, '/workspace/client')
    expect(tree.length).toBe(2)
    expect(tree[0].name).toBe('client')
    expect(tree[0].depth).toBe(0)
    expect(tree[0].children[0].name).toBe('App.tsx')
    expect(tree[0].children[0].depth).toBe(1)
    expect(tree[1].name).toBe('server')
    expect(tree[1].depth).toBe(0)
    expect(tree[1].children[0].name).toBe('index.ts')
    expect(tree[1].children[0].depth).toBe(1)
  })

  it('validates drag-and-drop move targets and rejects self, descendant, same-parent, and cross-root drops', () => {
    const file = { root: '/repo', path: 'src/a.ts', name: 'a.ts', type: 'file' as const }
    const folder = { root: '/repo', path: 'src/components', name: 'components', type: 'directory' as const }

    // Valid moves
    expect(resolveDropTarget(file, '/repo', 'lib', false)).toEqual({
      root: '/repo',
      dirPath: 'lib',
      nextPath: 'lib/a.ts',
      highlightId: '/repo\0lib',
    })
    expect(resolveDropTarget(file, '/repo', '', false)).toEqual({
      root: '/repo',
      dirPath: '',
      nextPath: 'a.ts',
      highlightId: ROOT_DROP_HIGHLIGHT_ID,
    })
    expect(resolveDropTarget(file, '/repo', '', true)).toEqual({
      root: '/repo',
      dirPath: '',
      nextPath: 'a.ts',
      highlightId: '/repo',
    })
    expect(resolveDropTarget(folder, '/repo', 'lib', false)).toEqual({
      root: '/repo',
      dirPath: 'lib',
      nextPath: 'lib/components',
      highlightId: '/repo\0lib',
    })

    // Invalid moves
    expect(resolveDropTarget(file, '/repo', 'src', false)).toBeNull() // same parent
    expect(resolveDropTarget(file, '/other', 'lib', true)).toBeNull() // cross-root
    expect(resolveDropTarget(folder, '/repo', 'src/components', false)).toBeNull() // self
    expect(resolveDropTarget(folder, '/repo', 'src/components/chat', false)).toBeNull() // descendant
    expect(resolveDropTarget(folder, '/repo', 'src', false)).toBeNull() // same parent
  })
})

describe('FilesPanel component', () => {
  it('renders empty state when no project is provided', async () => {
    await act(async () => {
      root.render(<FilesPanel git={emptyGit} onReveal={vi.fn()} />)
    })
    expect(container.textContent).toContain('No project files')
    expect(container.textContent).toContain('Choose a local project to inspect files.')
  })

  it('renders files in a hierarchical tree and expands/collapses folders on click', async () => {
    const listFiles = vi.fn(async () => ({
      entries: sampleEntries,
      skipped: 0,
    }))
    const readTextFile = vi.fn(async (_root: string, path: string) => ({ path, text: 'Current file text', truncated: false }))
    Object.defineProperty(window, 'apex', {
      configurable: true,
      value: { projects: { listFiles, readTextFile } },
    })

    const onOpen = vi.fn()
    const onReveal = vi.fn()
    await act(async () => {
      root.render(
        <FilesPanel project={sampleProject} git={emptyGit} onOpen={onOpen} onReveal={onReveal} />,
      )
      await Promise.resolve()
    })

    expect(listFiles).toHaveBeenCalledWith('/workspace/test-project', 'pi')

    // Root button should show project name
    const treeRoot = container.querySelector('.tree-root')
    expect(treeRoot?.textContent).toContain('test-project')

    // Initially collapsed by default: top-level files and folders only
    const initialItems = [...container.querySelectorAll<HTMLButtonElement>('.file-tree__item')]
    const initialNames = initialItems.map((el) => el.querySelector('.file-tree__name')?.textContent)

    expect(initialNames).toEqual([
      'src',
      'package.json',
      'README.md',
    ])

    // Indentation on top-level
    const srcButton = initialItems[0]
    expect(srcButton.style.paddingLeft).toBe('8px') // depth 0

    // Clicking 'src' expands it -> 'components' appears
    act(() => {
      srcButton.click()
    })

    const afterSrcItems = [...container.querySelectorAll<HTMLButtonElement>('.file-tree__item')]
    const afterSrcNames = afterSrcItems.map((el) => el.querySelector('.file-tree__name')?.textContent)
    expect(afterSrcNames).toEqual([
      'src',
      'components',
      'package.json',
      'README.md',
    ])

    const componentsButton = afterSrcItems[1]
    expect(componentsButton.style.paddingLeft).toBe('22px') // depth 1

    // Clicking 'components' expands it -> chat, layout, terminal appear
    act(() => {
      componentsButton.click()
    })

    const afterComponentsItems = [...container.querySelectorAll<HTMLButtonElement>('.file-tree__item')]
    const afterComponentsNames = afterComponentsItems.map((el) => el.querySelector('.file-tree__name')?.textContent)
    expect(afterComponentsNames).toEqual([
      'src',
      'components',
      'chat',
      'layout',
      'terminal',
      'package.json',
      'README.md',
    ])

    const chatButton = afterComponentsItems[2]
    expect(chatButton.style.paddingLeft).toBe('36px') // depth 2

    // Clicking 'chat' expands it -> AgentProgress.tsx, ChatPanel.tsx appear
    act(() => {
      chatButton.click()
    })

    const afterChatItems = [...container.querySelectorAll<HTMLButtonElement>('.file-tree__item')]
    const agentProgressButton = afterChatItems[3]
    expect(agentProgressButton.querySelector('.file-tree__name')?.textContent).toBe('AgentProgress.tsx')
    expect(agentProgressButton.style.paddingLeft).toBe('50px') // depth 3

    // File rows now preview in-app; opening externally remains an explicit action.
    await act(async () => {
      agentProgressButton.click()
    })
    expect(readTextFile).toHaveBeenCalledWith('/workspace/test-project', 'src/components/chat/AgentProgress.tsx', 'pi')
    expect(document.querySelector('dialog pre')?.textContent).toBe('Current file text')
    expect(onOpen).not.toHaveBeenCalled()
    expect(onReveal).not.toHaveBeenCalled()
    await act(async () => {
      [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find((button) => button.textContent === 'Open external')!.click()
    })
    expect(onOpen).toHaveBeenCalledWith('/workspace/test-project/src/components/chat/AgentProgress.tsx')
    await act(async () => document.querySelector<HTMLButtonElement>('dialog button[aria-label="Close"]')!.click())

    // Clicking the row reveal action reveals the file in its parent folder without triggering open
    onOpen.mockClear()
    const revealFileButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Reveal AgentProgress.tsx in file manager"]',
    )
    expect(revealFileButton).toBeTruthy()
    act(() => {
      revealFileButton?.click()
    })
    expect(onReveal).toHaveBeenCalledWith('/workspace/test-project/src/components/chat/AgentProgress.tsx')
    expect(onOpen).not.toHaveBeenCalled()

    // Clicking a folder's reveal action reveals the folder without toggling its expansion state
    onReveal.mockClear()
    const revealFolderButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Reveal components in file manager"]',
    )
    expect(revealFolderButton).toBeTruthy()
    act(() => {
      revealFolderButton?.click()
    })
    expect(onReveal).toHaveBeenCalledWith('/workspace/test-project/src/components')
    expect(componentsButton.getAttribute('aria-expanded')).toBe('true')

    // Double clicking folder still reveals folder
    onReveal.mockClear()
    act(() => {
      componentsButton.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    expect(onReveal).toHaveBeenCalledWith('/workspace/test-project/src/components')
  })

  it('attaches the exact current-file span with BOM, CRLF, source root and resolved line range', async () => {
    const text = '\uFEFFfirst\r\nselected β\r\nlast\n'
    const readTextFile = vi.fn(async () => ({ path: 'readme.txt', text, truncated: false }))
    Object.defineProperty(window, 'apex', { configurable: true, value: { projects: {
      listFiles: vi.fn(async () => ({ entries: [{ path: 'readme.txt', type: 'file' }], skipped: 0 })), readTextFile,
    } } })
    const attach = vi.fn()
    const startNewSession = vi.fn()
    const workflow: TaskWorkflowContextValue = { sessionFile: '/sessions/current.jsonl', excerpts: [], attach, startNewSession, remove: vi.fn(), receipts: [], persistedUserIds: new Set(), idle: true, pending: false, edit: vi.fn(), review: vi.fn(), createSide: vi.fn(), bringBack: vi.fn(), isSide: false, finished: new Set() }
    await act(async () => root.render(<TaskWorkflowContext.Provider value={workflow}><FilesPanel project={sampleProject} git={emptyGit} onReveal={vi.fn()} /></TaskWorkflowContext.Provider>))
    await act(async () => container.querySelector<HTMLButtonElement>('.file-tree__item.is-file')!.click())
    const pre = document.querySelector('dialog pre')!
    expect(pre.textContent).toBe(text)
    const selected = document.createRange()
    selected.setStart(pre.firstChild!, 0)
    selected.setEnd(pre.firstChild!, text.indexOf('last'))
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(selected)
    await act(async () => pre.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })))
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find((button) => button.textContent?.includes('Quote'))!.click())
    expect(attach).toHaveBeenCalledWith({ source: 'Current file in /workspace/test-project', path: 'readme.txt', text: '\uFEFFfirst\r\nselected β\r\n', range: 'lines 1–2', sessionFile: '/sessions/current.jsonl' })
    expect(document.querySelector('dialog')?.textContent).toContain('Added to composer')
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(selected)
    await act(async () => pre.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })))
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find((button) => button.textContent?.includes('New session'))!.click())
    expect(startNewSession).toHaveBeenCalledWith({ source: 'Current file in /workspace/test-project', path: 'readme.txt', text: '\uFEFFfirst\r\nselected β\r\n', range: 'lines 1–2', sessionFile: '/sessions/current.jsonl' })
  })

  it('uses the selected root, reports read failures, and retries with a truncated preview', async () => {
    const readTextFile = vi.fn(async () => ({ path: 'readme.txt', text: 'partial text', truncated: true }))
    readTextFile.mockRejectedValueOnce(new Error('Binary files cannot be previewed'))
    const project = { ...sampleProject, folders: ['/workspace/one', '/workspace/two'] }
    Object.defineProperty(window, 'apex', { configurable: true, value: { projects: {
      listFiles: vi.fn(async () => ({ entries: [{ path: 'readme.txt', type: 'file' }], skipped: 0 })), readTextFile,
    } } })
    await act(async () => root.render(<FilesPanel project={project} git={emptyGit} onReveal={vi.fn()} />))
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Expand all folders"]')!.click())
    await act(async () => container.querySelectorAll<HTMLButtonElement>('.file-tree__item.is-file')[1].click())
    expect(readTextFile).toHaveBeenCalledWith('/workspace/two', 'readme.txt', 'pi')
    expect(document.querySelector('dialog [role="alert"]')?.textContent).toContain('Binary files cannot be previewed')
    expect(document.querySelector('dialog pre')).toBeNull()
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('dialog button')].find((button) => button.textContent === 'Try again')!.click())
    expect(document.querySelector('dialog')?.textContent).toContain('Preview truncated at 256 KiB')
    expect(document.querySelector('dialog pre')?.textContent).toBe('partial text')
  })

  it('uses native modal cancellation and ignores file responses after closing', async () => {
    let resolveResponse!: (value: { path: string; text: string; truncated: boolean }) => void
    const response = new Promise<{ path: string; text: string; truncated: boolean }>((resolve) => { resolveResponse = resolve })
    Object.defineProperty(window, 'apex', { configurable: true, value: { projects: {
      listFiles: vi.fn(async () => ({ entries: [{ path: 'readme.txt', type: 'file' }], skipped: 0 })), readTextFile: vi.fn(() => response),
    } } })
    await act(async () => root.render(<FilesPanel project={sampleProject} git={emptyGit} onReveal={vi.fn()} />))
    const trigger = container.querySelector<HTMLButtonElement>('.file-tree__item.is-file')!
    trigger.focus()
    await act(async () => trigger.click())
    const dialog = document.querySelector('dialog')!
    expect(dialog.textContent).toContain('Loading file…')
    expect(dialog.contains(document.activeElement)).toBe(true)
    await act(async () => dialog.dispatchEvent(new Event('cancel', { cancelable: true })))
    expect(document.querySelector('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    await act(async () => resolveResponse({ path: 'readme.txt', text: 'late response', truncated: false }))
    expect(document.querySelector('dialog')).toBeNull()
    expect(container.textContent).not.toContain('late response')
  })

  it('uses platform-specific file manager labels on reveal buttons', async () => {
    const listFiles = vi.fn(async () => ({
      entries: [{ path: 'package.json', type: 'file' as const }],
      skipped: 0,
    }))
    Object.defineProperty(window, 'apex', {
      configurable: true,
      value: { projects: { listFiles } },
    })

    await act(async () => {
      root.render(<FilesPanel project={sampleProject} git={emptyGit} platform="win32" onReveal={vi.fn()} />)
      await Promise.resolve()
    })
    expect(
      container.querySelector('button[aria-label="Reveal package.json in File Explorer"]'),
    ).toBeTruthy()

    await act(async () => {
      root.render(<FilesPanel project={sampleProject} git={emptyGit} platform="darwin" onReveal={vi.fn()} />)
      await Promise.resolve()
    })
    expect(
      container.querySelector('button[aria-label="Reveal package.json in Finder"]'),
    ).toBeTruthy()
  })

  it('displays git modification status for changed files', async () => {
    const listFiles = vi.fn(async () => ({
      entries: sampleEntries,
      skipped: 0,
    }))
    Object.defineProperty(window, 'apex', {
      configurable: true,
      value: { projects: { listFiles } },
    })

    const git: GitStatus = {
      isRepo: true,
      files: [
        { path: 'src/components/chat/AgentProgress.tsx', status: 'M', staged: false, additions: 5, deletions: 2 },
        { path: 'package.json', status: 'A', staged: true, additions: 10, deletions: 0 },
      ],
    }

    await act(async () => {
      root.render(<FilesPanel project={sampleProject} git={git} onReveal={vi.fn()} />)
      await Promise.resolve()
    })

    // Root-level changed file is visible initially
    let statuses = [...container.querySelectorAll('.file-tree__status')].map((el) => el.textContent)
    expect(statuses).toEqual(['A'])

    // Expand all folders to see nested changed file
    const expandAllBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Expand all folders"]',
    )
    act(() => {
      expandAllBtn?.click()
    })

    statuses = [...container.querySelectorAll('.file-tree__status')].map((el) => el.textContent)
    expect(statuses).toEqual(['M', 'A'])
  })

  it('filters project paths with search input', async () => {
    const listFiles = vi.fn(async () => ({
      entries: sampleEntries,
      skipped: 0,
    }))
    Object.defineProperty(window, 'apex', {
      configurable: true,
      value: { projects: { listFiles } },
    })

    await act(async () => {
      root.render(<FilesPanel project={sampleProject} git={emptyGit} onReveal={vi.fn()} />)
      await Promise.resolve()
    })

    const searchInput = container.querySelector<HTMLInputElement>('.files-search input')!
    await enter(searchInput, 'Progress')

    const filteredNames = [
      ...container.querySelectorAll<HTMLButtonElement>('.file-tree__item'),
    ].map((el) => el.querySelector('.file-tree__name')?.textContent)

    expect(filteredNames).toEqual(['src', 'components', 'chat', 'AgentProgress.tsx'])

    act(() => {
      container.querySelector<HTMLButtonElement>('.file-tree__item.is-directory')?.click()
    })
    await enter(searchInput, '')

    const namesAfterSearch = [
      ...container.querySelectorAll<HTMLButtonElement>('.file-tree__item'),
    ].map((el) => el.querySelector('.file-tree__name')?.textContent)
    expect(namesAfterSearch).toEqual(['src', 'package.json', 'README.md'])
  })

  it('displays skipped folder message when skipped > 0', async () => {
    const listFiles = vi.fn(async () => ({
      entries: [{ path: 'App.tsx', type: 'file' as const }],
      skipped: 2,
    }))
    Object.defineProperty(window, 'apex', {
      configurable: true,
      value: { projects: { listFiles } },
    })

    await act(async () => {
      root.render(<FilesPanel project={sampleProject} git={emptyGit} onReveal={vi.fn()} />)
      await Promise.resolve()
    })

    expect(container.textContent).toContain('2 folders could not be read and were skipped.')
  })

  it('handles collapse all and expand all toolbar actions', async () => {
    const listFiles = vi.fn(async () => ({
      entries: sampleEntries,
      skipped: 0,
    }))
    Object.defineProperty(window, 'apex', {
      configurable: true,
      value: { projects: { listFiles } },
    })

    await act(async () => {
      root.render(<FilesPanel project={sampleProject} git={emptyGit} onReveal={vi.fn()} />)
      await Promise.resolve()
    })

    // Initially all collapsed, toolbar button has label "Expand all folders"
    const expandAllBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Expand all folders"]',
    )
    expect(expandAllBtn).toBeTruthy()

    act(() => {
      expandAllBtn?.click()
    })

    // Now all 10 nodes are visible
    const expandedNames = [
      ...container.querySelectorAll<HTMLButtonElement>('.file-tree__item'),
    ].map((el) => el.querySelector('.file-tree__name')?.textContent)
    expect(expandedNames).toHaveLength(10)

    // Toolbar button changes to "Collapse all folders"
    const collapseAllBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Collapse all folders"]',
    )
    expect(collapseAllBtn).toBeTruthy()

    act(() => {
      collapseAllBtn?.click()
    })

    const collapsedNames = [
      ...container.querySelectorAll<HTMLButtonElement>('.file-tree__item'),
    ].map((el) => el.querySelector('.file-tree__name')?.textContent)
    expect(collapsedNames).toEqual(['src', 'package.json', 'README.md'])
  })

  it('renders multi-root project folders in component', async () => {
    const multiProject: ProjectRecord = {
      ...sampleProject,
      folders: ['/workspace/frontend', '/workspace/backend'],
    }

    const listFiles = vi.fn(async (root: string) => {
      if (root.includes('frontend')) {
        return {
          entries: [{ path: 'src/App.tsx', type: 'file' as const }],
          skipped: 0,
        }
      }
      return {
        entries: [{ path: 'src/server.ts', type: 'file' as const }],
        skipped: 0,
      }
    })
    Object.defineProperty(window, 'apex', {
      configurable: true,
      value: { projects: { listFiles } },
    })

    await act(async () => {
      root.render(<FilesPanel project={multiProject} git={emptyGit} onReveal={vi.fn()} />)
      await Promise.resolve()
    })

    expect(container.querySelector('.tree-root')?.textContent).toContain('2 project folders')

    // Multi-root starts with root folders collapsed
    const initialNames = [
      ...container.querySelectorAll<HTMLButtonElement>('.file-tree__item'),
    ].map((el) => el.querySelector('.file-tree__name')?.textContent)
    expect(initialNames).toEqual(['frontend', 'backend'])
  })

  it('renders error banner if listFiles fails', async () => {
    const listFiles = vi.fn(async () => {
      throw new Error('Permission denied')
    })
    Object.defineProperty(window, 'apex', {
      configurable: true,
      value: { projects: { listFiles } },
    })

    await act(async () => {
      root.render(<FilesPanel project={sampleProject} git={emptyGit} onReveal={vi.fn()} />)
      await Promise.resolve()
    })

    expect(container.textContent).toContain('Unable to list project files: Permission denied')
  })

  it('displays message when search query does not match any file', async () => {
    const listFiles = vi.fn(async () => ({
      entries: sampleEntries,
      skipped: 0,
    }))
    Object.defineProperty(window, 'apex', {
      configurable: true,
      value: { projects: { listFiles } },
    })

    await act(async () => {
      root.render(<FilesPanel project={sampleProject} git={emptyGit} onReveal={vi.fn()} />)
      await Promise.resolve()
    })

    const searchInput = container.querySelector<HTMLInputElement>('.files-search input')!
    await enter(searchInput, 'non-existent-file-name')

    expect(container.textContent).toContain('No files match “non-existent-file-name”.')
  })

  it('lists files for an inferred project discovered from sessions without error', async () => {
    const inferredProject: ProjectRecord = {
      ...sampleProject,
      id: 'inferred-123',
      harness: 'pi',
      inferred: true,
    }

    const listFiles = vi.fn(async () => ({
      entries: sampleEntries,
      skipped: 0,
    }))
    Object.defineProperty(window, 'apex', {
      configurable: true,
      value: { projects: { listFiles } },
    })

    await act(async () => {
      root.render(<FilesPanel project={inferredProject} git={emptyGit} onReveal={vi.fn()} />)
      await Promise.resolve()
    })

    expect(listFiles).toHaveBeenCalledWith('/workspace/test-project', 'pi')
    expect(container.textContent).toContain('test-project')
    expect(container.textContent).toContain('src')
    expect(container.textContent).toContain('package.json')
    expect(container.textContent).toContain('This project is read-only')
    expect(container.querySelector('button[aria-label="New file"]')).toBeNull()
    expect(container.querySelector('button[aria-label="New folder"]')).toBeNull()
    expect(container.querySelector('button[aria-label^="Actions for "]')).toBeNull()
  })

  it('creates files and folders from toolbar and folder menus, refreshes git, and opens new files in editor', async () => {
    const entries: ProjectFileEntry[] = [...sampleEntries]
    const listFiles = vi.fn(async () => ({ entries: [...entries], skipped: 0 }))
    const createFile = vi.fn(async (_root: string, path: string) => {
      entries.push({ path, type: 'file' })
      return { path, fullPath: `/workspace/test-project/${path}`, revision: '1:0' }
    })
    const createDirectory = vi.fn(async (_root: string, path: string) => {
      entries.push({ path, type: 'directory' })
      return { path, fullPath: `/workspace/test-project/${path}` }
    })
    Object.defineProperty(window, 'apex', {
      configurable: true,
      value: { projects: { listFiles, createFile, createDirectory } },
    })

    const onOpenInEditor = vi.fn()
    const onRefreshGit = vi.fn()
    await act(async () => {
      root.render(
        <FilesPanel
          project={sampleProject}
          git={emptyGit}
          onReveal={vi.fn()}
          onOpenInEditor={onOpenInEditor}
          onRefreshGit={onRefreshGit}
        />,
      )
      await Promise.resolve()
    })

    // Create a file from the toolbar.
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="New file"]')!.click()
    })
    const createInput = document.querySelector<HTMLInputElement>('dialog input')!
    await enter(createInput, 'src/newFile.ts')
    await act(async () => {
      ;[...document.querySelectorAll<HTMLButtonElement>('dialog button')]
        .find((button) => button.textContent === 'Create file')!
        .click()
      await Promise.resolve()
    })
    expect(createFile).toHaveBeenCalledWith('/workspace/test-project', 'src/newFile.ts', '', 'pi')
    expect(onOpenInEditor).toHaveBeenCalledWith({
      root: '/workspace/test-project',
      path: 'src/newFile.ts',
      fullPath: '/workspace/test-project/src/newFile.ts',
      harness: 'pi',
    })
    expect(onRefreshGit).toHaveBeenCalledTimes(1)
    expect(document.querySelector('dialog')).toBeNull()
    // Parent folder 'src' is expanded automatically so the new file is visible.
    expect(
      [...container.querySelectorAll<HTMLButtonElement>('.file-tree__item')].map(
        (el) => el.querySelector('.file-tree__name')?.textContent,
      ),
    ).toContain('newFile.ts')

    // Create a folder inside 'src' using the row actions menu.
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Actions for src"]')!.click()
    })
    await act(async () => {
      ;[...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((item) => item.textContent?.includes('New folder'))!
        .click()
    })
    const folderInput = document.querySelector<HTMLInputElement>('dialog input')!
    await enter(folderInput, 'hooks')
    await act(async () => {
      ;[...document.querySelectorAll<HTMLButtonElement>('dialog button')]
        .find((button) => button.textContent === 'Create folder')!
        .click()
      await Promise.resolve()
    })
    expect(createDirectory).toHaveBeenCalledWith('/workspace/test-project', 'src/hooks', 'pi')
    expect(onRefreshGit).toHaveBeenCalledTimes(2)
    expect(
      [...container.querySelectorAll<HTMLButtonElement>('.file-tree__item')].map(
        (el) => el.querySelector('.file-tree__name')?.textContent,
      ),
    ).toContain('hooks')
  })

  it('renames and deletes files and folders, notifies editor callbacks, and preserves expanded folders', async () => {
    let entries: ProjectFileEntry[] = [...sampleEntries]
    const listFiles = vi.fn(async () => ({ entries: [...entries], skipped: 0 }))
    const renamePath = vi.fn(async (_root: string, oldPath: string, newPath: string) => {
      const isDir = entries.some((entry) => entry.path === oldPath && entry.type === 'directory')
      entries = entries.map((entry) => {
        if (entry.path === oldPath) return { ...entry, path: newPath }
        if (entry.path.startsWith(`${oldPath}/`)) {
          return { ...entry, path: `${newPath}${entry.path.slice(oldPath.length)}` }
        }
        return entry
      })
      return {
        oldPath,
        path: newPath,
        fullPath: `/workspace/test-project/${newPath}`,
        type: (isDir ? 'directory' : 'file') as 'file' | 'directory',
      }
    })
    const deletePath = vi.fn(async (_root: string, path: string) => {
      const isDir = entries.some((entry) => entry.path === path && entry.type === 'directory')
      entries = entries.filter((entry) => entry.path !== path && !entry.path.startsWith(`${path}/`))
      return { path, type: (isDir ? 'directory' : 'file') as 'file' | 'directory' }
    })
    Object.defineProperty(window, 'apex', {
      configurable: true,
      value: { projects: { listFiles, renamePath, deletePath } },
    })

    const onPathRenamed = vi.fn()
    const onPathDeleted = vi.fn()
    await act(async () => {
      root.render(
        <FilesPanel
          project={sampleProject}
          git={emptyGit}
          onReveal={vi.fn()}
          onPathRenamed={onPathRenamed}
          onPathDeleted={onPathDeleted}
        />,
      )
      await Promise.resolve()
    })

    // Expand 'src' first, then rename 'src' -> 'app' via F2 keyboard shortcut.
    const srcButton = container.querySelector<HTMLButtonElement>('.file-tree__item.is-directory')!
    await act(async () => srcButton.click())
    await act(async () => {
      srcButton.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true }))
    })
    const renameInput = document.querySelector<HTMLInputElement>('dialog input')!
    expect(renameInput.value).toBe('src')
    await enter(renameInput, 'app')
    await act(async () => {
      ;[...document.querySelectorAll<HTMLButtonElement>('dialog button')]
        .find((button) => button.textContent === 'Rename')!
        .click()
      await Promise.resolve()
    })
    expect(renamePath).toHaveBeenCalledWith('/workspace/test-project', 'src', 'app', 'pi')
    expect(onPathRenamed).toHaveBeenCalledWith({
      root: '/workspace/test-project',
      oldPath: 'src',
      newPath: 'app',
    })
    // Renamed folder stays expanded so 'components' remains visible.
    const namesAfterRename = [...container.querySelectorAll<HTMLButtonElement>('.file-tree__item')].map(
      (el) => el.querySelector('.file-tree__name')?.textContent,
    )
    expect(namesAfterRename).toContain('app')
    expect(namesAfterRename).toContain('components')

    // Delete 'README.md' via row actions menu and confirmation modal.
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Actions for README.md"]')!.click()
    })
    await act(async () => {
      ;[...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find((item) => item.textContent?.includes('Delete'))!
        .click()
    })
    expect(document.querySelector('dialog')?.textContent).toContain('Permanently delete README.md?')
    await act(async () => {
      ;[...document.querySelectorAll<HTMLButtonElement>('dialog button')]
        .find((button) => button.textContent === 'Delete')!
        .click()
      await Promise.resolve()
    })
    expect(deletePath).toHaveBeenCalledWith('/workspace/test-project', 'README.md', 'pi')
    expect(onPathDeleted).toHaveBeenCalledWith({
      root: '/workspace/test-project',
      path: 'README.md',
    })
    const namesAfterDelete = [...container.querySelectorAll<HTMLButtonElement>('.file-tree__item')].map(
      (el) => el.querySelector('.file-tree__name')?.textContent,
    )
    expect(namesAfterDelete).not.toContain('README.md')
  })

  it('surfaces mutation errors inside the modal without dismissing it', async () => {
    const listFiles = vi.fn(async () => ({ entries: sampleEntries, skipped: 0 }))
    const createFile = vi.fn(async () => {
      throw new Error('A file or folder already exists at that path')
    })
    Object.defineProperty(window, 'apex', {
      configurable: true,
      value: { projects: { listFiles, createFile } },
    })

    await act(async () => {
      root.render(<FilesPanel project={sampleProject} git={emptyGit} onReveal={vi.fn()} />)
      await Promise.resolve()
    })

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="New file"]')!.click()
    })
    const input = document.querySelector<HTMLInputElement>('dialog input')!
    await enter(input, 'README.md')
    await act(async () => {
      ;[...document.querySelectorAll<HTMLButtonElement>('dialog button')]
        .find((button) => button.textContent === 'Create file')!
        .click()
      await Promise.resolve()
    })
    expect(document.querySelector('dialog [role="alert"]')?.textContent).toContain(
      'A file or folder already exists at that path',
    )
  })

  it('moves files and folders via drag-and-drop onto folders and project root, and rejects invalid drops', async () => {
    let entries: ProjectFileEntry[] = [...sampleEntries]
    const listFiles = vi.fn(async () => ({ entries: [...entries], skipped: 0 }))
    const renamePath = vi.fn(async (_root: string, oldPath: string, newPath: string) => {
      const isDir = entries.some((entry) => entry.path === oldPath && entry.type === 'directory')
      entries = entries.map((entry) => {
        if (entry.path === oldPath) return { ...entry, path: newPath }
        if (entry.path.startsWith(`${oldPath}/`)) {
          return { ...entry, path: `${newPath}${entry.path.slice(oldPath.length)}` }
        }
        return entry
      })
      return {
        oldPath,
        path: newPath,
        fullPath: `/workspace/test-project/${newPath}`,
        type: (isDir ? 'directory' : 'file') as 'file' | 'directory',
      }
    })
    Object.defineProperty(window, 'apex', {
      configurable: true,
      value: { projects: { listFiles, renamePath } },
    })

    const onPathRenamed = vi.fn()
    const onRefreshGit = vi.fn()
    await act(async () => {
      root.render(
        <FilesPanel
          project={sampleProject}
          git={emptyGit}
          onReveal={vi.fn()}
          onPathRenamed={onPathRenamed}
          onRefreshGit={onRefreshGit}
        />,
      )
      await Promise.resolve()
    })

    const rowFor = (name: string) =>
      [...container.querySelectorAll<HTMLDivElement>('.file-tree__row')].find(
        (row) => row.querySelector('.file-tree__name')?.textContent === name,
      )!

    const readmeRow = rowFor('README.md')
    const srcRow = rowFor('src')
    expect(readmeRow.draggable).toBe(true)
    expect(srcRow.draggable).toBe(true)

    // Drag README.md onto src folder.
    await act(async () => {
      readmeRow.dispatchEvent(new Event('dragstart', { bubbles: true }))
    })
    expect(readmeRow.getAttribute('data-dragging')).toBe('true')
    await act(async () => {
      srcRow.dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true }))
    })
    expect(srcRow.getAttribute('data-drop-target')).toBe('true')
    await act(async () => {
      srcRow.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }))
      await Promise.resolve()
    })

    expect(renamePath).toHaveBeenCalledWith('/workspace/test-project', 'README.md', 'src/README.md', 'pi')
    expect(onPathRenamed).toHaveBeenCalledWith({
      root: '/workspace/test-project',
      oldPath: 'README.md',
      newPath: 'src/README.md',
    })
    expect(onRefreshGit).toHaveBeenCalledTimes(1)
    // Target folder 'src' auto-expanded so moved README.md is visible inside it.
    expect(rowFor('README.md')).toBeTruthy()
    expect(rowFor('src').querySelector('button')?.getAttribute('aria-expanded')).toBe('true')

    // Reject dropping 'src' onto its descendant 'components'.
    renamePath.mockClear()
    const updatedSrcRow = rowFor('src')
    const componentsRow = rowFor('components')
    await act(async () => {
      updatedSrcRow.dispatchEvent(new Event('dragstart', { bubbles: true }))
    })
    await act(async () => {
      componentsRow.dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true }))
    })
    expect(componentsRow.getAttribute('data-drop-target')).toBeNull()
    await act(async () => {
      componentsRow.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }))
      await Promise.resolve()
    })
    expect(renamePath).not.toHaveBeenCalled()

    // Drag 'src/README.md' back to workspace root via .tree-root.
    const nestedReadmeRow = rowFor('README.md')
    const treeRoot = container.querySelector<HTMLButtonElement>('.tree-root')!
    await act(async () => {
      nestedReadmeRow.dispatchEvent(new Event('dragstart', { bubbles: true }))
    })
    await act(async () => {
      treeRoot.dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true }))
    })
    expect(treeRoot.getAttribute('data-drop-target')).toBe('true')
    await act(async () => {
      treeRoot.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }))
      await Promise.resolve()
    })
    expect(renamePath).toHaveBeenCalledWith('/workspace/test-project', 'src/README.md', 'README.md', 'pi')
  })

  it('auto-expands a collapsed folder after hovering during drag and surfaces dismissible move errors', async () => {
    vi.useFakeTimers()
    try {
      const listFiles = vi.fn(async () => ({ entries: sampleEntries, skipped: 0 }))
      const renamePath = vi.fn(async () => {
        throw new Error('A file or folder already exists at that path')
      })
      Object.defineProperty(window, 'apex', {
        configurable: true,
        value: { projects: { listFiles, renamePath } },
      })

      await act(async () => {
        root.render(<FilesPanel project={sampleProject} git={emptyGit} onReveal={vi.fn()} />)
        await Promise.resolve()
      })

      const rowFor = (name: string) =>
        [...container.querySelectorAll<HTMLDivElement>('.file-tree__row')].find(
          (row) => row.querySelector('.file-tree__name')?.textContent === name,
        )!

      const readmeRow = rowFor('README.md')
      const srcRow = rowFor('src')
      expect(srcRow.querySelector('button')?.getAttribute('aria-expanded')).toBe('false')

      await act(async () => {
        readmeRow.dispatchEvent(new Event('dragstart', { bubbles: true }))
      })
      await act(async () => {
        srcRow.dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true }))
      })
      await act(async () => {
        vi.advanceTimersByTime(DRAG_EXPAND_DELAY_MS)
      })
      expect(srcRow.querySelector('button')?.getAttribute('aria-expanded')).toBe('true')

      // Drop triggers error banner which can be dismissed.
      await act(async () => {
        srcRow.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }))
        await Promise.resolve()
      })
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        'Unable to move item: A file or folder already exists at that path',
      )
      await act(async () => {
        container.querySelector<HTMLButtonElement>('button[aria-label="Dismiss move error"]')!.click()
      })
      expect(container.querySelector('[role="alert"]')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('disables drag-and-drop for read-only projects', async () => {
    const listFiles = vi.fn(async () => ({ entries: sampleEntries, skipped: 0 }))
    Object.defineProperty(window, 'apex', {
      configurable: true,
      value: { projects: { listFiles } },
    })

    await act(async () => {
      root.render(<FilesPanel project={{ ...sampleProject, readOnly: true }} git={emptyGit} onReveal={vi.fn()} />)
      await Promise.resolve()
    })

    const rows = [...container.querySelectorAll<HTMLDivElement>('.file-tree__row')]
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every((row) => row.draggable === false)).toBe(true)
  })
})

describe('Files tab interactions', () => {
  const folder = sampleProject.primaryFolder
  const props = { project: sampleProject, git: emptyGit, onReveal: vi.fn() }
  const item = (path: string) => container.querySelector<HTMLButtonElement>(`[role="treeitem"][title="${path}"]`)!
  const tree = () => container.querySelector<HTMLDivElement>('[role="tree"]')!
  const search = () => container.querySelector<HTMLInputElement>('.files-search input')!

  function install(extra = {}) {
    const entries = [...sampleEntries]
    const listFiles = vi.fn(async () => ({ entries: [...entries], skipped: 0 }))
    Object.defineProperty(window, 'apex', { configurable: true, value: { projects: { listFiles, ...extra } } })
    return { listFiles, entries }
  }

  async function action(name: string, label: string) {
    await act(async () => container.querySelector<HTMLButtonElement>(`[aria-label="Actions for ${name}"]`)!.click())
    await act(async () => {
      const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      items.find(option => option.textContent?.includes(label))!.click()
    })
  }

  it('restores the filter, scroll and expanded folders immediately and shares listings with completion', async () => {
    const { listFiles } = install()
    const cache = new Map<string, FilesPanelViewState>()
    const panel = <FilesPanel {...props} viewStateCache={cache} />
    await act(async () => root.render(panel))
    await act(async () => item('src').click())
    await enter(search(), 'Progress')
    tree().scrollTop = 73
    act(() => { tree().dispatchEvent(new Event('scroll')) })
    function Completion() {
      return <span>{useProjectFileIndex(folder, 'pi', true)?.length}</span>
    }
    await act(async () => root.render(<Completion />))
    expect(container.textContent).toBe(String(sampleEntries.length))
    act(() => root.render(panel))
    expect(container.textContent).not.toContain('Loading project files')
    expect(item('src/components/chat/AgentProgress.tsx')).toBeTruthy()
    expect(search().value).toBe('Progress')
    expect(tree().scrollTop).toBe(73)
    await enter(search(), '')
    expect(item('src/components')).toBeTruthy()
    expect(item('src/components/chat')).toBeNull()
    expect(listFiles).toHaveBeenCalledTimes(1)
  })

  it('keeps a stale tree visible until the background refresh completes', async () => {
    const { listFiles, entries } = install()
    const panel = <FilesPanel {...props} viewStateCache={new Map()} />
    await act(async () => root.render(panel))
    await act(async () => root.render(null))
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + 15_001)
    let finish!: () => void
    listFiles.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ entries: [...entries, { path: 'added.ts', type: 'file' }], skipped: 0 })
    }))
    await act(async () => root.render(panel))
    expect(listFiles).toHaveBeenCalledTimes(2)
    expect(item('README.md')).toBeTruthy()
    expect(item('added.ts')).toBeNull()
    await act(async () => finish())
    expect(item('added.ts')).toBeTruthy()
  })

  it('watches project roots, refreshes in place and releases the watcher on unmount', async () => {
    const unsubscribe = vi.fn()
    const watchFiles = vi.fn(async () => true)
    const unwatchFiles = vi.fn(async () => true)
    const onFilesChanged = vi.fn((_listener: (event: { root: string }) => void) => unsubscribe)
    const { listFiles, entries } = install({ watchFiles, unwatchFiles, onFilesChanged })
    await act(async () => root.render(<FilesPanel {...props} />))
    expect(watchFiles).toHaveBeenCalledExactlyOnceWith([folder], 'pi')
    await act(async () => item('src').click())
    tree().scrollTop = 41
    const changed = onFilesChanged.mock.calls[0][0]
    await act(async () => changed({ root: '/unrelated' }))
    expect(listFiles).toHaveBeenCalledTimes(1)
    entries.push({ path: 'src/live.ts', type: 'file' })
    await act(async () => changed({ root: folder }))
    expect(item('src/live.ts')).toBeTruthy()
    expect(tree().scrollTop).toBe(41)
    expect(listFiles).toHaveBeenCalledTimes(2)
    expect(getCachedProjectFiles(folder, 'pi')?.entries).toEqual(entries)
    await act(async () => root.render(null))
    expect(unsubscribe).toHaveBeenCalledOnce()
    expect(unwatchFiles).toHaveBeenCalledOnce()
  })

  it('mentions, copies both paths, duplicates and reports duplicate errors', async () => {
    const onNotify = vi.fn()
    const onMentionInChat = vi.fn()
    const onRefreshGit = vi.fn()
    const writeText = vi.fn(async () => undefined)
    const duplicatePath = vi.fn(async () => {
      entries.push({ path: 'README copy.md', type: 'file' })
      return { path: 'README copy.md' }
    })
    const { entries } = install({ duplicatePath })
    const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    try {
      await act(async () => root.render(<FilesPanel {...props} onNotify={onNotify} onMentionInChat={onMentionInChat} onRefreshGit={onRefreshGit} />))
      await action('src', 'Mention in chat')
      expect(onMentionInChat).toHaveBeenCalledWith('src')
      await action('README.md', 'Copy relative path')
      expect(writeText).toHaveBeenCalledWith('README.md')
      expect(onNotify).toHaveBeenCalledWith('Copied relative path')
      await action('README.md', 'Copy full path')
      expect(writeText).toHaveBeenCalledWith(`${folder}/README.md`)
      expect(onNotify).toHaveBeenCalledWith('Copied full path')
      await action('README.md', 'Duplicate')
      expect(duplicatePath).toHaveBeenCalledExactlyOnceWith(folder, 'README.md', 'pi')
      expect(item('README copy.md')).toBeTruthy()
      expect(onRefreshGit).toHaveBeenCalledOnce()
      expect(onNotify).toHaveBeenLastCalledWith(expect.stringContaining('README copy.md'))
      duplicatePath.mockRejectedValueOnce(new Error('Permission denied'))
      await action('src', 'Duplicate')
      expect(container.querySelector('[role="alert"]')?.textContent).toContain('Permission denied')
      await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Dismiss duplicate error"]')!.click())
      expect(container.querySelector('[role="alert"]')).toBeNull()
    } finally {
      if (previous) Object.defineProperty(navigator, 'clipboard', previous)
      else Reflect.deleteProperty(navigator, 'clipboard')
    }
  })

  it('tracks the editor selection and reveals nested files through a filter', async () => {
    install({ readTextFile: vi.fn(async () => ({ text: '', truncated: false })) })
    const editor = createActor(editorPanelMachine).start()
    const path = 'src/components/chat/AgentProgress.tsx'
    const reveal = () => container.querySelector<HTMLButtonElement>('[aria-label="Reveal active editor file"]')
    try {
      await act(async () => root.render(<FilesPanel {...props} editorActor={editor} />))
      expect(reveal()).toBeNull()
      await act(async () => editor.send({ type: 'OPEN_FILE', file: { root: folder, path, fullPath: `${folder}/${path}`, harness: 'pi' } }))
      await enter(search(), 'README')
      expect(item(path)).toBeNull()
      await act(async () => reveal()!.click())
      expect(search().value).toBe('')
      expect(item('src/components/chat').getAttribute('aria-expanded')).toBe('true')
      expect(item(path).getAttribute('aria-current')).toBe('true')
      expect(document.activeElement).toBe(item(path))
      await act(async () => editor.send({ type: 'SYNC_PROJECT', projectKey: 'another' }))
      expect(reveal()).toBeNull()
      expect(item(path).hasAttribute('aria-current')).toBe(false)
    } finally {
      editor.stop()
    }
  })

  it('moves keyboard focus through visible tree items and expands and collapses directories', async () => {
    install()
    await act(async () => root.render(<FilesPanel {...props} />))
    const key = (key: string) => act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    })
    act(() => item('src').focus())
    expect(item('src').getAttribute('aria-level')).toBe('1')
    key('ArrowRight')
    expect(item('src/components').getAttribute('aria-level')).toBe('2')
    key('ArrowRight')
    expect(document.activeElement).toBe(item('src/components'))
    key('ArrowDown')
    expect(document.activeElement).toBe(item('package.json'))
    key('ArrowUp')
    key('ArrowLeft')
    expect(document.activeElement).toBe(item('src'))
    key('ArrowLeft')
    expect(item('src/components')).toBeNull()
    key('End')
    expect(document.activeElement).toBe(item('README.md'))
    key('Home')
    expect(document.activeElement).toBe(item('src'))
  })
})

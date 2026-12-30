// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createActor } from 'xstate'
import { extractThinkingHeading } from '../../apps/desktop/src/components/transcript/thinking-heading'
import { ChangesPanel } from '../../apps/desktop/src/components/inspector/ChangesPanel'
import { changesPanelMachine, diffFingerprint, isFileViewed } from '../../apps/desktop/src/components/inspector/changesPanelMachine'
import type { GitFileChange, GitStatus } from '../../apps/desktop/src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

describe('extractThinkingHeading', () => {
  it('extracts markdown ATX headings and strips inline formatting', () => {
    expect(extractThinkingHeading('## Checking `auth` **middleware**:')).toBe('Checking auth middleware')
    expect(extractThinkingHeading('### Verify token refresh ###')).toBe('Verify token refresh')
  })

  it('extracts standalone bold headings and bold prefixes', () => {
    expect(extractThinkingHeading('**Inspecting router state**')).toBe('Inspecting router state')
    expect(extractThinkingHeading('**Inspecting router state:**')).toBe('Inspecting router state')
    expect(extractThinkingHeading('**Updating IPC schema** so validation catches bad payloads.')).toBe('Updating IPC schema')
  })

  it('extracts short title-like lines ending with a colon within bounds', () => {
    expect(extractThinkingHeading('Checking auth middleware:')).toBe('Checking auth middleware')
    expect(extractThinkingHeading('Short:')).toBe('Short')
    expect(extractThinkingHeading('abc:')).toBeUndefined()
    expect(extractThinkingHeading('This line is far too long to ever be treated as a compact phase title heading:')).toBeUndefined()
  })

  it('returns the latest meaningful heading across multi-step thoughts', () => {
    const thought = [
      '## Reading existing tests',
      'The suite uses vitest with jsdom.',
      '',
      '**Tracing diff fingerprint logic**',
      'Looking at how git file metadata updates.',
      '',
      'Checking edge cases for scope changes:',
      'Need to reset viewed state on commit too.',
    ].join('\n')

    expect(extractThinkingHeading(thought)).toBe('Checking edge cases for scope changes')
  })

  it('rejects generic filler headings and falls back to earlier headings or undefined', () => {
    expect(extractThinkingHeading('## Thinking\n\n**Plan:**\n\n**Summary**')).toBeUndefined()
    expect(extractThinkingHeading('Note:\nThoughts:')).toBeUndefined()
    expect(extractThinkingHeading('## Auditing IPC handlers\n\n**Summary:**\nAll good.')).toBe('Auditing IPC handlers')
  })

  it('ignores comments inside fenced code blocks and incomplete streaming markers', () => {
    const withFence = [
      '## Validating parser',
      '```bash',
      '# not a markdown heading',
      'echo ok',
      '```',
      '**Incomplete streaming bold',
    ].join('\n')

    expect(extractThinkingHeading(withFence)).toBe('Validating parser')
  })

  it('truncates long headings cleanly with an ellipsis', () => {
    const heading = extractThinkingHeading('## Refactoring the entire authentication middleware and session renewal pipeline')
    expect(heading).toBeDefined()
    expect(heading!.length).toBeLessThanOrEqual(54)
    expect(heading!.endsWith('…')).toBe(true)
  })

  it('returns undefined when no heading is present', () => {
    expect(extractThinkingHeading('')).toBeUndefined()
    expect(extractThinkingHeading('   \n  ')).toBeUndefined()
    expect(extractThinkingHeading('Just plain reasoning prose without any headings.')).toBeUndefined()
  })
})

describe('changesPanelMachine viewed state', () => {
  const fileA: GitFileChange = { path: 'src/a.ts', status: 'M', staged: false, additions: 3, deletions: 1 }
  const fileB: GitFileChange = { path: 'src/b.ts', status: 'A', staged: false, additions: 10, deletions: 0 }

  it('toggles viewed state by fingerprint and clears on CLEAR_VIEWED', () => {
    const actor = createActor(changesPanelMachine, { input: { cwd: '/repo', initialSelectedPath: fileA.path } }).start()
    const fpA = diffFingerprint('unstaged', fileA, 'diff-a-v1')

    actor.send({ type: 'TOGGLE_VIEWED', path: fileA.path, fingerprint: fpA })
    expect(actor.getSnapshot().context.viewedByFile[fileA.path]).toBe(fpA)
    expect(isFileViewed(actor.getSnapshot().context.viewedByFile, 'unstaged', fileA, 'diff-a-v1')).toBe(true)

    // Toggling with the same fingerprint unmarks it.
    actor.send({ type: 'TOGGLE_VIEWED', path: fileA.path, fingerprint: fpA })
    expect(actor.getSnapshot().context.viewedByFile[fileA.path]).toBeUndefined()

    // Re-mark and clear all.
    actor.send({ type: 'TOGGLE_VIEWED', path: fileA.path, fingerprint: fpA })
    actor.send({ type: 'TOGGLE_VIEWED', path: fileB.path, fingerprint: diffFingerprint('unstaged', fileB, 'diff-b') })
    actor.send({ type: 'CLEAR_VIEWED' })
    expect(actor.getSnapshot().context.viewedByFile).toEqual({})
    actor.stop()
  })

  it('automatically removes stale viewed entry when DIFF_LOAD_SUCCESS returns changed diff content', () => {
    const actor = createActor(changesPanelMachine, { input: { cwd: '/repo', initialSelectedPath: fileA.path } }).start()
    const fpV1 = diffFingerprint('unstaged', fileA, 'diff-v1')

    actor.send({ type: 'TOGGLE_VIEWED', path: fileA.path, fingerprint: fpV1 })
    expect(actor.getSnapshot().context.viewedByFile[fileA.path]).toBe(fpV1)

    // Identical diff keeps viewed state intact.
    actor.send({ type: 'DIFF_LOAD_START', requestId: 1 })
    actor.send({ type: 'DIFF_LOAD_SUCCESS', requestId: 1, diff: 'diff-v1' })
    expect(actor.getSnapshot().context.viewedByFile[fileA.path]).toBe(fpV1)

    // Modified diff invalidates viewed state automatically.
    actor.send({ type: 'DIFF_LOAD_START', requestId: 2 })
    actor.send({ type: 'DIFF_LOAD_SUCCESS', requestId: 2, diff: 'diff-v2' })
    expect(actor.getSnapshot().context.viewedByFile[fileA.path]).toBeUndefined()
    actor.stop()
  })

  it('clears viewedByFile on SET_SCOPE and COMMIT_SUCCESS', () => {
    const actor = createActor(changesPanelMachine, { input: { cwd: '/repo', initialSelectedPath: fileA.path } }).start()
    const fpA = diffFingerprint('unstaged', fileA, 'diff-v1')

    actor.send({ type: 'TOGGLE_VIEWED', path: fileA.path, fingerprint: fpA })
    actor.send({ type: 'SET_SCOPE', scope: 'staged' })
    expect(actor.getSnapshot().context.viewedByFile).toEqual({})

    actor.send({ type: 'TOGGLE_VIEWED', path: fileA.path, fingerprint: diffFingerprint('staged', { ...fileA, staged: true }, 'diff-v1') })
    actor.send({ type: 'OPEN_COMMIT' })
    actor.send({ type: 'SET_COMMIT_MESSAGE', message: 'test commit' })
    actor.send({ type: 'COMMIT_SUBMIT' })
    actor.send({ type: 'COMMIT_SUCCESS' })
    expect(actor.getSnapshot().context.viewedByFile).toEqual({})
    actor.stop()
  })
})

describe('ChangesPanel viewed checkboxes', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn() }),
    })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    Object.defineProperty(window, 'apex', { configurable: true, writable: true, value: undefined })
    vi.restoreAllMocks()
  })

  const makeGit = (files: GitFileChange[]): GitStatus => ({
    isRepo: true,
    branch: 'feat/right-dock-xyz',
    files,
  })

  const viewedCheckbox = () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')

  it('toggles Viewed checkbox, updates X/Y counter, resets on diff change, and clears on scope change', async () => {
    let diffA = '@@ -1,1 +1,2 @@\n const a = 1\n+const b = 2'
    const diffMock = vi.fn(async (_cwd: string, path: string) => ({
      text: path === 'src/a.ts' ? diffA : '@@ -1,1 +1,2 @@\n const c = 3\n+const d = 4',
    }))
    Object.defineProperty(window, 'apex', {
      configurable: true,
      value: {
        git: {
          diff: diffMock,
          stage: vi.fn(async () => true),
          unstage: vi.fn(async () => true),
          restore: vi.fn(async () => true),
        },
      },
    })

    const files: GitFileChange[] = [
      { path: 'src/a.ts', status: 'M', staged: false, additions: 1, deletions: 0 },
      { path: 'src/b.ts', status: 'M', staged: false, additions: 1, deletions: 0 },
      { path: 'src/c.ts', status: 'M', staged: true, additions: 2, deletions: 0 },
    ]
    const onRefreshGit = vi.fn()

    await act(async () => {
      root.render(<ChangesPanel cwd="/repo" git={makeGit(files)} onRefreshGit={onRefreshGit} />)
    })

    // Preserves direct `.file-changes > button` rows for e2e selectors.
    const rows = [...container.querySelectorAll<HTMLButtonElement>('.file-changes > button')]
    expect(rows).toHaveLength(2)

    const checkbox = viewedCheckbox()
    expect(checkbox).not.toBeNull()
    expect(checkbox?.checked).toBe(false)
    expect(container.querySelector('.file-changes__header')?.textContent).not.toContain('viewed')

    // Mark src/a.ts as viewed.
    await act(async () => { checkbox?.click() })
    expect(viewedCheckbox()?.checked).toBe(true)
    expect(container.querySelector('.file-changes__header')?.textContent).toContain('1/2 viewed')
    expect(container.querySelectorAll<HTMLButtonElement>('.file-changes > button')[0].getAttribute('data-viewed')).toBe('true')

    // Switch to src/b.ts — src/a.ts stays viewed in sidebar, checkbox for src/b.ts is unchecked.
    await act(async () => { container.querySelectorAll<HTMLButtonElement>('.file-changes > button')[1].click() })
    expect(viewedCheckbox()?.checked).toBe(false)
    expect(container.querySelector('.file-changes__header')?.textContent).toContain('1/2 viewed')

    // Agent modifies src/a.ts (same additions/deletions, different diff text) -> returning to src/a.ts auto-resets Viewed!
    diffA = '@@ -1,1 +1,2 @@\n const a = 1\n+const b = 999'
    await act(async () => { container.querySelectorAll<HTMLButtonElement>('.file-changes > button')[0].click() })
    expect(viewedCheckbox()?.checked).toBe(false)
    expect(container.querySelector('.file-changes__header')?.textContent).not.toContain('viewed')

    // Re-mark viewed, then change file metadata (additions changed) -> automatically unviewed.
    await act(async () => { viewedCheckbox()?.click() })
    expect(viewedCheckbox()?.checked).toBe(true)
    const updatedFiles = [
      { ...files[0], additions: 5 },
      files[1],
      files[2],
    ]
    await act(async () => {
      root.render(<ChangesPanel cwd="/repo" git={makeGit(updatedFiles)} onRefreshGit={onRefreshGit} />)
    })
    expect(viewedCheckbox()?.checked).toBe(false)
    expect(container.querySelector('.file-changes__header')?.textContent).not.toContain('viewed')

    // Re-mark viewed, then switch scope to Staged -> clears viewed state.
    await act(async () => { viewedCheckbox()?.click() })
    expect(viewedCheckbox()?.checked).toBe(true)
    const stagedBtn = [...container.querySelectorAll<HTMLButtonElement>('[aria-label="Diff scope"] button')].find((b) => b.textContent === 'Staged')
    expect(stagedBtn).toBeDefined()
    await act(async () => { stagedBtn?.click() })
    expect(viewedCheckbox()?.checked).toBe(false)
    expect(container.querySelector('.file-changes__header')?.textContent).not.toContain('viewed')
  })
})

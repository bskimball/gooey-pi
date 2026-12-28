// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Composer } from '../../apps/desktop/src/components/Composer'
import { Sidebar } from '../../apps/desktop/src/components/Sidebar'
import { composerDraftStorageKey, hasComposerDraft, listComposerDraftScopes, readComposerDraft, saveComposerDraft } from '../../apps/desktop/src/lib/composer-draft'
import type { ProjectRecord, SessionRecord } from '../../apps/desktop/src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const scope = 'project:session'
let container: HTMLDivElement
let root: Root
const noop = () => undefined
const button = (name: string) => [...document.querySelectorAll('button')].find((el) => el.textContent?.trim() === name)!
const type = (input: HTMLInputElement | HTMLTextAreaElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const enter = (input: HTMLTextAreaElement) =>
  act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  sessionStorage.clear()
})

it('migrates previous scoped drafts and restores them after losing session storage', () => {
  const key = composerDraftStorageKey(scope)
  sessionStorage.setItem(key, JSON.stringify({ text: 'from yesterday', fast: true }))
  expect(hasComposerDraft(scope)).toBe(true)
  expect(sessionStorage.getItem(key)).toBeNull()
  expect(localStorage.getItem(key)).toContain('from yesterday')
  sessionStorage.clear()
  expect(readComposerDraft(scope)).toEqual({ text: 'from yesterday', fast: true })
  for (let i = 0; i < 51; i++) saveComposerDraft(String(i), { text: 'draft' }, true)
  expect(listComposerDraftScopes().size).toBe(50)
  expect(hasComposerDraft(scope)).toBe(false)
  saveComposerDraft('huge', { text: 'a'.repeat(65537) }, true)
  expect(hasComposerDraft('huge')).toBe(false)
})

it('omits inline secret arguments and chips from edited queue drafts', () => {
  saveComposerDraft(scope, { text: '/secret private-123' })
  expect(hasComposerDraft(scope)).toBe(false)
  saveComposerDraft(scope, { text: 'Go\nToken: [[apex-secret:opaque]]' })
  expect(readComposerDraft(scope)?.text).toBe('Go')
  expect(JSON.stringify([sessionStorage, localStorage])).not.toMatch(/private-123|opaque/)
})

it('uses session storage when persistent storage is unavailable', () => {
  vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
    throw new Error('storage disabled')
  })
  saveComposerDraft(scope, { text: 'fallback' }, true)
  expect(readComposerDraft(scope, true)?.text).toBe('fallback')
  expect(listComposerDraftScopes()).toContain(scope)
})

function composer(onSend = vi.fn()) {
  return (
    <Composer
      draftKey={scope}
      busy={false}
      model="codex/test"
      effort="medium"
      modelsByProvider={new Map()}
      providers={[]}
      reasoningLevels={['medium']}
      skills={[]}
      fast={false}
      fastSupported={false}
      fastAvailable={false}
      imageInputSupported
      onStop={noop}
      onModelChange={noop}
      onEffortChange={noop}
      onFastChange={noop}
      onSend={onSend}
    />
  )
}

it('updates the Draft badge, filters sessions and discards an active draft', async () => {
  const project: ProjectRecord = {
    id: 'project',
    harness: 'pi',
    name: 'Project',
    path: '/project',
    folders: ['/project'],
    primaryFolder: '/project',
    pinned: false,
    createdAt: '2026-01-01',
    lastOpenedAt: '2026-01-01',
    sessionCount: 2,
  }
  const session: SessionRecord = {
    id: 'session',
    harness: 'pi',
    filePath: '/sessions/session.jsonl',
    projectPath: '/project',
    title: 'Session',
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
    status: 'idle',
    depth: 0,
  }
  await act(async () =>
    root.render(
      <>
        <Sidebar
          projects={[project]}
          sessions={[session, { ...session, id: 'other', title: 'Other', filePath: '/other' }]}
          activeView="session"
          onSelectProject={noop}
          onSelectSession={noop}
          onNewSession={noop}
          onAddProject={noop}
          onRemoveProject={noop}
          onClose={noop}
          onRenameSession={async () => undefined}
          onArchiveSession={async () => undefined}
        />
        {composer()}
      </>,
    ),
  )
  act(() => container.querySelector<HTMLButtonElement>('[aria-label="Expand Project"]')!.click())
  const input = container.querySelector('textarea')!
  type(input, 'keep this')
  expect(container.querySelector('[title="Session"]')?.textContent).toContain('Draft')
  expect(container.querySelector('[title="Other"]')).toBeTruthy()
  await act(async () => button('Drafts').click())
  expect(container.querySelector('[title="Other"]')).toBeNull()
  act(() => container.querySelector<HTMLButtonElement>('[aria-label="Session options for Session"]')!.click())
  await act(async () => button('Discard draft').click())
  expect(hasComposerDraft(scope)).toBe(false)
  expect(input.value).toBe('')
})

it('verifies an op reference from Add context and releases the removed chip', async () => {
  const resolveOpReference = vi.fn(async () => ({ ok: true, id: 'ref-id', label: 'Token' }))
  const deleteEphemeral = vi.fn(async () => true)
  vi.stubGlobal('apex', { secrets: { check1Password: async () => true, resolveOpReference, deleteEphemeral } })
  await act(async () => root.render(composer()))
  act(() => container.querySelector<HTMLButtonElement>('[aria-label="Add context"]')!.click())
  await act(async () => button('Attach secret').click())
  await act(async () => button('1Password (op://)').click())
  const input = document.querySelector<HTMLInputElement>('input[placeholder="op://vault/item/field"]')!
  type(document.querySelector<HTMLInputElement>('dialog input[type="text"], [role="dialog"] input[type="text"]')!, 'Token')
  type(input, 'op://work/deploy/token')
  await act(async () => button('Verify & attach').click())
  expect(resolveOpReference).toHaveBeenCalledWith('op://work/deploy/token', 'Token')
  act(() => container.querySelector<HTMLButtonElement>('[aria-label="Remove secret Token"]')!.click())
  expect(deleteEphemeral).toHaveBeenCalledWith('ref-id')
  expect(JSON.stringify(localStorage)).not.toContain('op://')
})

it('attaches a masked /secret and sends only its placeholder without persisting the chip', async () => {
  const storeEphemeral = vi.fn(async () => ({ id: 'opaque-id', label: 'Deploy', preview: '••••••••' }))
  vi.stubGlobal('apex', { secrets: { storeEphemeral } })
  const send = vi.fn()
  await act(async () => root.render(composer(send)))
  const input = container.querySelector('textarea')!
  act(() => input.focus())
  type(input, '/secret')
  await enter(input)
  type(document.querySelector<HTMLInputElement>('.modal input[type="text"], [role="dialog"] input[type="text"], dialog input[type="text"]')!, 'Deploy')
  type(document.querySelector<HTMLInputElement>('input[type="password"]')!, 'private-123')
  await act(async () => button('Attach').click())
  expect(storeEphemeral).toHaveBeenCalledWith('Deploy', 'private-123')
  expect(container.querySelector('[aria-label="Remove secret Deploy"]')).toBeTruthy()
  type(input, 'Go')
  expect(localStorage.getItem(composerDraftStorageKey(scope))).toContain('Go')
  expect(JSON.stringify([localStorage, sessionStorage])).not.toMatch(/private-123|opaque-id|Deploy/)
  await enter(input)
  expect(send.mock.calls[0][0]).toContain('Deploy: [[apex-secret:opaque-id]]')
  expect(JSON.stringify(send.mock.calls)).not.toContain('private-123')
  expect(hasComposerDraft(scope)).toBe(false)
})

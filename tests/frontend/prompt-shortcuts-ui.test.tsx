// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Composer } from '../../apps/desktop/src/components/Composer'
import { Transcript } from '../../apps/desktop/src/components/Transcript'
import { useAppSettings } from '../../apps/desktop/src/hooks/useAppSettings'
import { DEFAULT_SETTINGS } from '../../apps/desktop/src/lib/data'
import { SESSION_ROUTING_BEGIN, SESSION_ROUTING_END } from '../../apps/desktop/src/lib/session-mentions'
import type { ApexApi, PromptShortcut } from '../../apps/desktop/src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

// jsdom has the dialog element but no native top layer.
HTMLDialogElement.prototype.showModal ??= function () { this.open = true }
HTMLDialogElement.prototype.close ??= function () { this.open = false }

const global: PromptShortcut = {
  id: 'global', name: 'ship', scope: 'global', prompt: 'Publish everywhere',
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
}
const local: PromptShortcut = { ...global, id: 'project', scope: 'project', projectPath: '/pi-desktop', prompt: 'Bump the version,\ncommit and push.' }
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

function edit(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function button(label: string) {
  const match = [...document.querySelectorAll('button')].find(element =>
    element.getAttribute('aria-label') === label || element.textContent?.trim() === label)
  if (!match) throw new Error(`Missing ${label} in ${document.body.textContent}`)
  return match
}

async function click(label: string) {
  await act(async () => { button(label).click() })
}

describe('Save as shortcut', () => {
  const open = async (shortcuts: PromptShortcut[] = [], projectPath: string | null = '/pi-desktop') => {
    const update = vi.fn(async (_next: PromptShortcut[]) => {})
    const context = '[Current Space context]\n{"name":"Release"}\n[End Space context]'
    const text = `${context}\n\nShip updates\n\n${SESSION_ROUTING_BEGIN}\nprivate\n${SESSION_ROUTING_END}`
    await act(async () => root.render(<Transcript
      messages={[
        { id: 'user', role: 'user', parts: [{ type: 'text', text }] },
        { id: 'assistant', role: 'assistant', parts: [{ type: 'text', text: 'Done' }] },
      ]}
      git={{ isRepo: false, files: [] }} onOpenChanges={vi.fn()} onSuggestion={vi.fn()}
      projectPath={projectPath ?? undefined} variant={projectPath ? 'thread' : 'chat'} promptShortcuts={shortcuts} onUpdatePromptShortcuts={update}
    />))
    const action = button('Save as shortcut')
    expect(action.previousElementSibling?.textContent).toContain('Copy')
    expect(action.closest('.message--user')).toBeTruthy()
    await click('Save as shortcut')
    return update
  }
  const name = () => document.querySelector<HTMLInputElement>('dialog input')!
  const prompt = () => document.querySelector<HTMLTextAreaElement>('dialog textarea')!

  it('uses visible user text, warns on reserved names, and saves an edited project prompt', async () => {
    const update = await open()
    expect(name().value).toBe('ship-updates')
    expect(prompt().value).toBe('Ship updates')
    edit(name(), '/MODEL')
    expect(document.body.textContent).toContain('built-in command')
    await click('Save shortcut')
    expect(update).not.toHaveBeenCalled()
    edit(name(), '/SHIP')
    edit(prompt(), local.prompt)
    await click('Save shortcut')
    expect(update).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({
      name: 'ship', prompt: local.prompt, scope: 'project', projectPath: '/pi-desktop',
    })])
    expect(document.querySelector('dialog[open]')).toBeNull()
  })

  it('warns before overwriting in the chosen scope and retains edits on failure', async () => {
    const update = await open([global, local])
    update.mockRejectedValueOnce(new Error('disk full'))
    edit(name(), 'ship')
    expect(document.body.textContent).toContain('Replaces existing /ship in this project')
    await click('All projects')
    expect(document.body.textContent).toContain('Replaces existing /ship in all projects')
    await click('Replace shortcut')
    expect(document.body.textContent).toContain('Could not save')
    expect(prompt().value).toBe('Ship updates')
    await click('Replace shortcut')
    expect(update).toHaveBeenLastCalledWith([{ ...global, prompt: 'Ship updates', updatedAt: expect.any(String) }, local])
  })

  it('only offers global shortcuts in a cross-project chat and allows editing the saved text', async () => {
    const update = await open([local, global], null)
    await click('Manage shortcuts')
    expect(document.body.textContent).not.toContain('This project')
    await click('Edit /ship in all projects')
    expect(prompt().value).toBe(global.prompt)
    edit(prompt(), 'Ship a patch')
    await click('Replace shortcut')
    expect(update).toHaveBeenCalledExactlyOnceWith([local, { ...global, prompt: 'Ship a patch', updatedAt: expect.any(String) }])
  })

  it('confirms deletion, keeps the shadowed global shortcut, and preserves the pending draft', async () => {
    const update = await open([global, local])
    await click('Manage shortcuts')
    await click('Delete /ship in this project')
    await click('Cancel')
    expect(update).not.toHaveBeenCalled()
    await click('Delete /ship in this project')
    await click('Delete shortcut')
    expect(update).toHaveBeenCalledExactlyOnceWith([global])
    await click('Back')
    expect(prompt().value).toBe('Ship updates')
    await click('Cancel')
    expect(document.querySelector('dialog[open]')).toBeNull()
  })
})

it('rolls back a rejected shortcut patch and makes the retry available in the composer', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  const update = vi.fn(async (patch: { promptShortcuts: PromptShortcut[] }) => ({ ...DEFAULT_SETTINGS, ...patch }))
    .mockRejectedValueOnce(new Error('disk full'))
  const bridge = { settings: { get: async () => DEFAULT_SETTINGS, update } } as unknown as ApexApi
  const reportError = vi.fn()
  const onSend = vi.fn()
  function Workspace() {
    const { settings, updatePromptShortcuts } = useAppSettings({ bridge, reportError })
    return <>
      <Transcript messages={[{ id: 'user', role: 'user', parts: [{ type: 'text', text: local.prompt }] }]}
        git={{ isRepo: false, files: [] }} onOpenChanges={vi.fn()} onSuggestion={vi.fn()}
        projectPath="/pi-desktop" promptShortcuts={settings.promptShortcuts} onUpdatePromptShortcuts={updatePromptShortcuts} />
      <Composer isolatedDraft busy={false} model="auto" effort="medium"
        modelsByProvider={new Map()} providers={[]} reasoningLevels={['medium']} skills={[]}
        fast={false} fastSupported={false} fastAvailable={false} imageInputSupported
        onStop={vi.fn()} onModelChange={vi.fn()} onEffortChange={vi.fn()} onFastChange={vi.fn()}
        onSend={onSend} projectPath="/pi-desktop" promptShortcuts={settings.promptShortcuts} />
    </>
  }
  await act(async () => root.render(<Workspace />))
  const input = container.querySelector<HTMLTextAreaElement>('textarea[role=combobox]')!
  await click('Save as shortcut')
  edit(document.querySelector<HTMLInputElement>('dialog input')!, 'ship')
  await click('Save shortcut')
  expect(document.body.textContent).toContain('Could not save')
  expect(reportError).not.toHaveBeenCalled()
  await click('Cancel')
  act(() => input.focus())
  edit(input, '/ship')
  expect(container.textContent).not.toContain('Project shortcut')
  await click('Save as shortcut')
  edit(document.querySelector<HTMLInputElement>('dialog input')!, 'ship')
  await click('Save shortcut')
  expect(update).toHaveBeenLastCalledWith({ promptShortcuts: [expect.objectContaining({ name: 'ship', prompt: local.prompt })] })
  act(() => input.focus())
  edit(input, '/sh')
  expect(container.textContent).toContain('Project shortcut')
  act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })) })
  expect(input.value).toBe(local.prompt)
  expect(onSend).not.toHaveBeenCalled()
})

describe('Composer shortcut suggestions', () => {
  function render(projectPath: string) {
    const onSend = vi.fn()
    act(() => root.render(<Composer isolatedDraft busy={false} model="auto" effort="medium"
      modelsByProvider={new Map()} providers={[]} reasoningLevels={['medium']} skills={[]}
      fast={false} fastSupported={false} fastAvailable={false} imageInputSupported
      onStop={vi.fn()} onModelChange={vi.fn()} onEffortChange={vi.fn()} onFastChange={vi.fn()}
      onSend={onSend} fileRoot="/other-folder" projectPath={projectPath}
      promptShortcuts={[global, local, { ...local, id: 'model', name: 'model' }, { ...local, id: 'test', name: 'test' }]}
      runtimeCommands={[{ name: 'skill:ship', source: 'skill' }]}
    />))
    const input = container.querySelector('textarea')!
    act(() => input.focus())
    function key(key: string) {
      act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
    }
    return { input, key, onSend }
  }

  it('expands an exact shortcut with Enter and only sends after editing and explicitly submitting', async () => {
    const { input, key, onSend } = render('/pi-desktop')
    edit(input, '/ship')
    expect(container.querySelector('[role=option]')?.textContent).toContain('Project shortcut')
    key('Enter')
    expect(input.value).toBe(local.prompt)
    expect(onSend).not.toHaveBeenCalled()
    edit(input, input.value + ' Please.')
    await act(async () => key('Enter'))
    expect(onSend).toHaveBeenCalledExactlyOnceWith(local.prompt + ' Please.', [], expect.any(String))
  })

  it('keeps project prompts out of Work and expands global shortcuts after Escape', () => {
    const { input, key, onSend } = render('/Work')
    edit(input, '/')
    expect(container.textContent).not.toContain('Project shortcut')
    edit(input, '/ship')
    expect(container.querySelector('[role=option]')?.textContent).toContain('Global shortcut')
    key('Escape')
    key('Enter')
    expect(input.value).toBe(global.prompt)
    expect(onSend).not.toHaveBeenCalled()
  })

  it('preserves text outside the caret range on click and gives built-ins their usual behavior', () => {
    const { input, key, onSend } = render('/pi-desktop')
    edit(input, '  /shi tomorrow')
    act(() => {
      input.setSelectionRange(6, 6)
      document.dispatchEvent(new Event('selectionchange'))
    })
    act(() => container.querySelector<HTMLButtonElement>('[role=option]')!.click())
    expect(input.value).toBe('  ' + local.prompt + ' tomorrow')
    edit(input, '/model')
    key('Enter')
    expect(input.value).toBe('/model ')
    expect(onSend).not.toHaveBeenCalled()
  })
})

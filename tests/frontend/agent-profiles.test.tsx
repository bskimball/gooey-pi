// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentProfile, AgentProfileInput, ApexModelCatalog, ApexModelDescriptor } from 'apex-core/types/api'
import { AgentProfilesSection } from '../../apps/desktop/src/pages/settings/AgentProfilesSection'
import { Composer } from '../../apps/desktop/src/components/Composer'
import { AgentProfilePicker, withProfileGuidance } from '../../apps/desktop/src/components/AgentProfilePicker'

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

const model = { key: 'codex/gpt-6.3-astra', provider: 'codex', fastModeSupported: true, availableThinkingLevels: ['low', 'high'], available: true } as ApexModelDescriptor
const providers = { catalog: async () => ({ models: [model], providers: [{ id: 'codex', enabled: true }] } as ApexModelCatalog) }
function store(initial: AgentProfile[] = []) {
  let rows = initial
  return {
    list: async () => rows,
    save: vi.fn(async (draft: AgentProfileInput) => {
      const row = { ...draft, updatedAt: new Date().toISOString() }
      rows = [row]
      return row
    }),
    remove: vi.fn(async () => { rows = [] }),
  }
}

async function click(label: string) {
  const button = [...document.querySelectorAll<HTMLElement>('button,[role="menuitem"],[role="option"]')]
    .find(item => item.textContent?.trim() === label || item.getAttribute('aria-label') === label
      || [...item.querySelectorAll('span')].some(span => span.textContent === label))
  if (!button) throw new Error('Missing ' + label + ' in ' + document.body.textContent)
  await act(async () => button.click())
}

it('creates a starter, edits the display name and confirms deletion', async () => {
  const api = store()
  await act(async () => root.render(<AgentProfilesSection api={api} providers={providers} harness="native" />))
  await click('New profile')
  await click('Deep Debug')
  expect(api.save).toHaveBeenCalledWith(expect.objectContaining({ name: 'Deep Debug', thinking: 'high' }))
  await click('Edit')
  const selector = document.querySelector<HTMLElement>('[aria-haspopup="listbox"]')!
  await act(async () => selector.click())
  await click(model.key)
  const input = [...document.querySelectorAll('input')].find(item => item.value === 'Deep Debug')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Investigate')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await click('Save profile')
  expect(await api.list()).toMatchObject([{ id: 'deep-debug', name: 'Investigate', modelKey: model.key }])
  await click('Delete')
  expect(api.remove).not.toHaveBeenCalled()
  await click('Delete profile')
  expect(api.remove).toHaveBeenCalledWith('deep-debug')
  expect(await api.list()).toEqual([])
})

it('applies all launch settings and clears guidance without resetting the model', async () => {
  const row: AgentProfile = { id: 'fix', name: 'Fix', modelKey: model.key, thinking: 'low', fast: false, permissionMode: 'supervised', systemPrompt: 'Keep scope small', updatedAt: new Date().toISOString() }
  const api = store([row])
  const actions = { onModelChange: vi.fn(), onEffortChange: vi.fn(), onFastChange: vi.fn(), onChangePermissionMode: vi.fn(), onManage: vi.fn() }
  function Picker() {
    const [active, select] = useState<AgentProfile>()
    return <><AgentProfilePicker {...actions} api={api} model="" models={[model]} native fastAvailable active={active} onSelect={select} />
      <output>{withProfileGuidance('Test', active)}</output></>
  }
  await act(async () => root.render(<Picker />))
  await click('Agent profiles')
  await click('Fix')
  expect(actions.onModelChange).toHaveBeenCalledWith(model.key)
  expect(actions.onEffortChange).toHaveBeenCalledWith('low')
  expect(actions.onFastChange).toHaveBeenCalledWith(false)
  expect(actions.onChangePermissionMode).toHaveBeenCalledWith('supervised', model.key)
  expect(container.querySelector('output')?.textContent).toContain('Keep scope small')
  await click('Agent profiles')
  await click('Clear profile guidance')
  expect(container.querySelector('output')?.textContent).toBe('Test')
  expect(actions.onModelChange).toHaveBeenCalledTimes(1)
  await click('Agent profiles')
  await click('Manage profiles in Settings')
  expect(actions.onManage).toHaveBeenCalledOnce()
})

it('includes guidance in ordinary composer submissions and leaves shell commands intact', async () => {
  const agentProfiles = store([{ id: 'fix', name: 'Fix', systemPrompt: 'Keep scope small', updatedAt: new Date().toISOString() }])
  vi.stubGlobal('apex', { agentProfiles })
  const onSend = vi.fn()
  await act(async () => root.render(<Composer isolatedDraft busy={false} model="test/model" effort="medium"
    modelsByProvider={new Map()} providers={[]} reasoningLevels={['medium']} skills={[]}
    fast={false} fastSupported={false} fastAvailable={false} imageInputSupported
    onStop={vi.fn()} onModelChange={vi.fn()} onEffortChange={vi.fn()} onFastChange={vi.fn()} onSend={onSend} />))
  await click('Agent profiles')
  await click('Fix')
  for (const text of ['Investigate', '!echo example']) {
    const textarea = container.querySelector('textarea')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, text)
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click('Send message')
  }
  expect(onSend.mock.calls[0][0]).toContain('Keep scope small')
  expect(onSend.mock.calls[1][0]).toBe('!echo example')
})

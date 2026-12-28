// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CustomAcpProvider } from 'apex-core/types/api'
import { CustomAcpSection } from '../../apps/desktop/src/pages/settings/CustomAcpSection'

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
})

async function click(label: string, scope: ParentNode = document) {
  const button = [...scope.querySelectorAll('button')].find(item => item.textContent?.trim() === label)
  if (!button) throw new Error('Missing button ' + label + ' in ' + document.body.textContent)
  await act(async () => button.click())
}

const row = { name: 'OpenCode', id: 'opencode', command: 'opencode', args: ['acp'], enabled: true }

async function render(initial: CustomAcpProvider[] = []) {
  let rows = initial
  const api = {
    list: async () => rows,
    save: vi.fn(async (provider: CustomAcpProvider) => { rows = [provider] }),
    remove: vi.fn(async () => { rows = [] }),
    test: vi.fn(async () => ({ ok: true, agentName: 'Agent', agentVersion: '1.2', models: ['alpha'] })),
  }
  const onRefresh = vi.fn(async () => {})
  await act(async () => root.render(<CustomAcpSection api={api} onRefresh={onRefresh} />))
  return { api, onRefresh }
}

it('prefills the preset, probes without saving and refreshes the catalog on save', async () => {
  const { api, onRefresh } = await render()
  await click('Add ACP provider')
  for (const name of ['Gemini CLI', 'Kiro', 'Goose', 'Custom', 'OpenCode']) await click(name)
  await click('Test connection')
  expect(api.test).toHaveBeenCalledWith(expect.objectContaining(row))
  expect(api.save).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('Agent · 1.2 · alpha')
  await click('Save provider')
  expect(api.save).toHaveBeenCalledWith(expect.objectContaining(row))
  expect(onRefresh).toHaveBeenCalledOnce()
  expect(container.textContent).toContain('acp-opencode')
})

it('reports test failures, toggles a saved provider and confirms removal', async () => {
  const { api } = await render([row])
  api.test.mockRejectedValueOnce(new Error('Agent missing'))
  await click('Test connection')
  expect(api.test).toHaveBeenCalledWith('opencode')
  expect(container.textContent).toContain('Agent missing')
  await act(async () => container.querySelector<HTMLElement>('[role="switch"]')!.click())
  expect(api.save).toHaveBeenCalledWith(expect.objectContaining({ ...row, enabled: false }))
  await click('Delete')
  expect(api.remove).not.toHaveBeenCalled()
  await click('Delete provider')
  expect(api.remove).toHaveBeenCalledWith('opencode')
  expect(container.textContent).not.toContain('acp-opencode')
})

it('keeps the editor open on validation failure', async () => {
  const { api } = await render([row])
  await click('Edit')
  api.save.mockRejectedValueOnce(new Error('Invalid executable'))
  await click('Save provider')
  expect(document.body.textContent).toContain('Invalid executable')
  await click('Cancel')
})

// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Composer } from '../../apps/desktop/src/components/Composer'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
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

function composer(onSend = vi.fn()) {
  return (
    <Composer
      draftKey="project:session"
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
  expect(JSON.stringify([localStorage, sessionStorage])).not.toMatch(/private-123|opaque-id|Deploy/)
  await enter(input)
  expect(send.mock.calls[0][0]).toContain('Deploy: [[apex-secret:opaque-id]]')
  expect(JSON.stringify(send.mock.calls)).not.toContain('private-123')
})

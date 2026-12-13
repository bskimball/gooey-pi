// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, assert, expect, it, vi } from 'vitest'
import { ProviderResets } from '../../apps/desktop/src/pages/quota/ProviderResets'

const mount = (card: ComponentProps<typeof ProviderResets>['card'], refreshing = false) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  const root = createRoot(container)
  const onOpenExternal = vi.fn()
  const useCodexReset = vi.fn(async () => 'reset' as const)
  act(() => root.render(<ProviderResets card={card} quota={{ useCodexReset }} refreshing={refreshing} onOpenExternal={onOpenExternal} />))
  return { container, onOpenExternal, useCodexReset, unmount: () => act(() => root.unmount()) }
}

afterEach(() => vi.unstubAllGlobals())

it('only requests redemption from a deliberate click and reports the result', async () => {
  const view = mount({ id: 'openai', probeState: 'live', availableResets: 1 })
  expect(view.container.textContent).toContain('1 banked reset available')
  expect(view.useCodexReset).not.toHaveBeenCalled()
  const redeem = [...view.container.querySelectorAll('button')].find((b) => b.textContent?.includes('Use reset'))
  await act(async () => redeem?.click())
  expect(view.useCodexReset).toHaveBeenCalledTimes(1)
  expect(view.container.querySelector('[role=status]')?.textContent).toContain('applied one banked reset')
  view.unmount()
})

it('blocks duplicate requests while pending and allows a fresh review after a rejected request', async () => {
  const view = mount({ id: 'openai', probeState: 'live', availableResets: 1 })
  view.useCodexReset.mockRejectedValueOnce(new Error('IPC failed'))
  const button = view.container.querySelector('button')
  assert(button)
  act(() => button.click())
  expect(button.disabled).toBe(true)
  await act(async () => button.click())
  expect(view.useCodexReset).toHaveBeenCalledTimes(1)
  expect(view.container.querySelector('[role=status]')?.textContent).toContain('Could not confirm the result')
  await act(async () => button.click())
  expect(view.useCodexReset).toHaveBeenCalledTimes(2)
  expect(view.container.querySelector('[role=status]')?.textContent).toContain('applied one banked reset')
  view.unmount()
})

it('does not offer to spend a cached balance or treat a timer as banked credit', () => {
  const cached = mount({ id: 'openai', probeState: 'cached', availableResets: 2 })
  expect(cached.container.textContent).not.toContain('Use reset')
  cached.unmount()
  const absent = mount({ id: 'google', probeState: 'live' })
  expect(absent.container.childElementCount).toBe(0)
  absent.unmount()
})

it('routes Claude users to the provider without spending any Codex credit', () => {
  const view = mount({ id: 'anthropic', probeState: 'live' })
  act(() => view.container.querySelector('button')?.click())
  expect(view.onOpenExternal).toHaveBeenCalledWith('https://claude.ai/settings/usage')
  expect(view.useCodexReset).not.toHaveBeenCalled()
  view.unmount()
})

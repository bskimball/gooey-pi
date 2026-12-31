// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import { SessionHistoryTransition } from '../../apps/desktop/src/components/SessionHistoryTransition'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

it('preserves outgoing session content, hands off input immediately, and skips the wait on keyboard navigation', async () => {
  const container = document.createElement('div')
  const root = createRoot(container)
  const show = (id: string, instant = false) => act(async () => {
    root.render(
      <SessionHistoryTransition sessionKey={id} instant={instant}>
        <article>{id}</article>
      </SessionHistoryTransition>,
    )
  })
  const layers = () => Array.from(container.querySelectorAll('article'), (item) =>
    [item.textContent, item.parentElement?.hasAttribute('inert')])
  try {
    await show('Alpha')
    await show('Beta')
    expect(layers()).toEqual([['Alpha', true], ['Beta', false]])
    await show('Alpha')
    expect(layers().filter(([, inert]) => !inert)).toEqual([['Alpha', false]])
    await show('Gamma', true)
    expect(layers()).toEqual([['Gamma', false]])
  } finally {
    await act(async () => root.unmount())
  }
})

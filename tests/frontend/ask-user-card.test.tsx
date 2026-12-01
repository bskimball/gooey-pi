// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AskUserCard, askUserExchange } from '../../apps/desktop/src/components/transcript/ask-user-card'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const call = {
  type: 'toolCall' as const, name: 'ask_user', args: { questions: [
    { question: 'Which release channel?', options: ['Stable', 'Beta', ' ', 42] },
    { question: 'Any notes?' },
  ] },
}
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
})

it('previews valid choices without adding interactive options and offers a jump to the live panel', () => {
  const exchange = askUserExchange(call)!
  expect(exchange.items[0].options).toEqual(['Stable', 'Beta'])
  act(() => root.render(<AskUserCard exchange={exchange} />))
  const region = container.querySelector('section.is-waiting[aria-label="Waiting for your answers to 2 questions"]')!
  expect(region.querySelector('ol > li')?.textContent).toBe('Which release channel?1Stable2Beta')
  expect(region.querySelector('[role="option"], [role="listbox"]')).toBeNull()
  const jump = region.querySelector('button')!
  expect(jump.textContent).toBe('Answer below')
  const focusPanel = vi.fn()
  window.addEventListener('apex:focus-extension-ui', focusPanel, { once: true })
  jump.click()
  expect(focusPanel).toHaveBeenCalledOnce()
})

it('keeps exact settled answers under their questions and does not label skipped answers as written', () => {
  const exchange = askUserExchange(call, { type: 'toolResult', name: 'ask_user', text: '', details: { answers: [
    { answer: 'Beta', answerSource: 'option' }, { answer: 'Skipped', answerSource: 'freeform' },
  ] } })!
  act(() => root.render(<AskUserCard exchange={exchange} />))
  const region = container.querySelector('section.is-answered[aria-label="You answered 2 questions"]')!
  const rows = region.querySelectorAll('ol > li')
  expect([...rows[0].querySelectorAll('p')].map((p) => p.textContent)).toEqual(['Which release channel?', 'Beta'])
  expect(rows[1].querySelector('p:last-child')?.textContent).toBe('Skipped')
  expect(region.querySelector('[aria-label="Written answer"], button')).toBeNull()
})

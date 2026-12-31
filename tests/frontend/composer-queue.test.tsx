// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as contentMotion from 'apex-ui/ContentMotion'
import { ComposerQueue } from '../../apps/desktop/src/components/ComposerQueue'
import { Composer } from '../../apps/desktop/src/components/Composer'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

describe('composer queue tray', () => {
  let root: Root
  let container: HTMLDivElement
  beforeEach(() => {
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.restoreAllMocks()
  })

  it('shows queued messages with immediate send, edit, and delete actions', () => {
    const onSend = vi.fn()
    const onEdit = vi.fn()
    const onDelete = vi.fn()
    const queued = { id: 'queue-1', text: 'run tests', intent: 'queue' as const }
    act(() => root.render(<Composer
      busy
      admitting={false}
      loading={false}
      disabled={false}
      model="auto"
      effort="medium"
      modelsByProvider={new Map()}
      providers={[]}
      reasoningLevels={['medium']}
      fast={false}
      fastSupported={false}
      fastAvailable={false}
      imageInputSupported={true}
      messageEnterAction="queue"
      skills={[]}
      queuedMessages={[queued]}
      onDeleteQueuedMessage={onDelete}
      onEditQueuedMessage={onEdit}
      onModelChange={vi.fn()}
      onEffortChange={vi.fn()}
      onFastChange={vi.fn()}
      onSend={onSend}
      onStop={vi.fn()}
    />))

    const tray = container.querySelector('.composer-queue')
    expect(tray?.querySelectorAll('.composer-queue__item')).toHaveLength(1)
    expect(tray?.textContent).toContain('run tests')
    expect(tray?.nextElementSibling?.classList.contains('composer')).toBe(true)
    const actions = [...(tray?.querySelectorAll<HTMLButtonElement>('.composer-queue__action') ?? [])]
    expect(actions.map((action) => action.title)).toEqual([
      'Send queued message immediately',
      'Edit queued message',
      'Delete queued message',
    ])

    act(() => container.querySelector<HTMLButtonElement>('[aria-label^="Send queued message immediately"]')?.click())
    expect(onDelete).toHaveBeenCalledWith(queued)
    expect(onSend).toHaveBeenCalledWith('run tests', [], 'steer')

    act(() => container.querySelector<HTMLButtonElement>('[aria-label^="Edit queued message"]')?.click())
    expect(onEdit).toHaveBeenCalledWith(queued)
    expect(container.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('run tests')

    act(() => container.querySelector<HTMLButtonElement>('[aria-label^="Delete queued message"]')?.click())
    expect(onDelete).toHaveBeenCalledWith(queued)
  })

  it('makes departing queue controls inert and reuses a row when removal reverses', () => {
    vi.spyOn(contentMotion, 'useInstantMotion').mockReturnValue(false)
    const first = { id: 'one', text: 'first', intent: 'queue' as const }
    const second = { id: 'two', text: 'second', intent: 'queue' as const }
    const render = (includeFirst: boolean) => act(() => {
      root.render(<ComposerQueue queuedMessages={includeFirst ? [first, second] : [second]} onSendNow={vi.fn()} onEdit={vi.fn()} />)
    })
    render(true)
    act(() => container.querySelector<HTMLButtonElement>('[aria-expanded="false"]')!.click())
    const selector = '[aria-label="Send queued message immediately: first"]'
    const action = container.querySelector(selector)!
    render(false)
    expect(action.closest('[inert][aria-hidden="true"]')).not.toBeNull()
    render(true)
    expect(container.querySelectorAll(selector)).toHaveLength(1)
    expect(container.querySelector(selector)).toBe(action)
    expect(action.closest('[inert]')).toBeNull()
  })

  it('ignores immediate queued send while the session is loading', () => {
    const onSend = vi.fn()
    const onDelete = vi.fn()
    const queued = { id: 'queue-loading', text: 'wait for history', intent: 'queue' as const }
    act(() => root.render(<Composer
      busy={false}
      admitting={false}
      loading
      disabled={false}
      model="auto"
      effort="medium"
      modelsByProvider={new Map()}
      providers={[]}
      reasoningLevels={['medium']}
      fast={false}
      fastSupported={false}
      fastAvailable={false}
      imageInputSupported={true}
      messageEnterAction="steer"
      skills={[]}
      queuedMessages={[queued]}
      onDeleteQueuedMessage={onDelete}
      onModelChange={vi.fn()}
      onEffortChange={vi.fn()}
      onFastChange={vi.fn()}
      onSend={onSend}
      onStop={vi.fn()}
    />))

    act(() => container.querySelector<HTMLButtonElement>('[aria-label^="Send queued message immediately"]')?.click())
    expect(onDelete).not.toHaveBeenCalled()
    expect(onSend).not.toHaveBeenCalled()
  })

})

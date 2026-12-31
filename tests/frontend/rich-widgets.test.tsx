// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseRichWidget, RichWidget, type RichWidgetProps } from '../../packages/ui/src/RichWidgets'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('apex-ui cards', () => {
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

  function render(spec: unknown, onAction?: RichWidgetProps['onAction']) {
    const widget = parseRichWidget(JSON.stringify(spec))
    if (!widget) throw new Error('Expected a valid card')
    act(() => root.render(<RichWidget widget={widget} onAction={onAction} />))
  }

  it.each([
    { type: 'metrics', items: [{ label: 'Latency', value: '12ms', delta: '-8ms', trend: 'down' }], labels: ['Latency', '12ms', '-8ms'] },
    { type: 'steps', steps: [{ title: 'Build', status: 'done' }, { title: 'Deploy', detail: 'Staging' }], labels: ['Build', 'Deploy', 'Staging'] },
    { type: 'kv', items: [{ key: 'Retries', value: 0 }, { key: 'Enabled', value: false }], labels: ['Retries', '0', 'Enabled', 'false'] },
  ])('renders $type values', ({ labels, ...spec }) => {
    render(spec)
    for (const label of labels) expect(container.textContent).toContain(label)
  })

  it('updates checklist completion locally', () => {
    render({ type: 'checklist', items: [{ label: 'Build', status: 'pass' }, { label: 'Deploy' }] })
    expect(container.textContent).toContain('1/2')
    const item = container.querySelectorAll<HTMLElement>('[role="checkbox"]')[1]
    act(() => item.click())
    expect(item.getAttribute('aria-checked')).toBe('true')
    expect(container.textContent).toContain('2/2')
  })

  it.each([
    {
      type: 'callout', title: 'Deploy?', body: 'Build passed.',
      actions: [{ label: 'Deploy', feedback: 'Deploy it' }, { label: 'Wait', feedback: 'Hold' }],
      label: 'Deploy', feedback: 'Deploy it', success: 'Sent: Deploy',
    },
    {
      type: 'comparison', options: [{ name: 'Blue' }, { name: 'Green' }],
      label: 'Choose Blue', feedback: "Let's go with Blue.", success: 'Selected',
    },
  ])('waits for $type delivery and allows retry after failure', async ({ label, feedback, success, ...spec }) => {
    let reject!: (error: Error) => void
    const pending = new Promise<void>((_, fail) => { reject = fail })
    const deliver = vi.fn(async (_text: string) => {}).mockReturnValueOnce(pending)
    render(spec, deliver)
    const buttons = () => Array.from(container.querySelectorAll('button'))
    expect(buttons()[0].textContent).toContain(label)
    act(() => buttons()[0].click())
    expect(buttons()[0].textContent).toContain('Sending…')
    expect(container.textContent).not.toContain(success)
    expect(buttons().map((button) => button.disabled)).toEqual([true, true])
    act(() => buttons()[1].click())
    expect(deliver.mock.calls).toEqual([[feedback]])

    await act(async () => reject(new Error('offline')))
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Try again')
    expect(buttons()[0].textContent).toContain(label)
    expect(buttons().map((button) => button.disabled)).toEqual([false, false])

    await act(async () => buttons()[0].click())
    expect(deliver.mock.calls).toEqual([[feedback], [feedback]])
    await vi.waitFor(async () => {
      await act(async () => {})
      expect(container.querySelector('[role="alert"]')).toBeNull()
    })
    expect(buttons()[0].textContent).toContain(success)
    expect(buttons().map((button) => button.disabled)).toEqual([true, true])
  })
})

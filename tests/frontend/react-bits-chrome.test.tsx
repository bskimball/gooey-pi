// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AppRail } from '../../apps/desktop/src/components/AppRail'
import { AppToast } from '../../apps/desktop/src/components/AppToast'
import { SessionPeekPanel } from '../../apps/desktop/src/components/right-dock/SessionPeekPanel'
import { SwipeToast } from '../../apps/desktop/src/components/react-bits/SwipeToast'
import { ControlTooltips, WarmTooltip, WarmTooltipGroup } from '../../apps/desktop/src/components/react-bits/WarmTooltip'
import { ContextUsageRing } from '../../apps/desktop/src/components/ContextUsageRing'
import { IconButton } from '../../apps/desktop/src/components/ui'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.useFakeTimers()
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.useRealTimers()
})

function pointer(target: Element, type: string) {
  act(() => {
    target.dispatchEvent(new MouseEvent(type, { bubbles: true }))
  })
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}

it('renders a status and runs an action once without a later timeout dismissal', async () => {
  const onDismiss = vi.fn()
  const onAction = vi.fn()
  await act(async () => root.render(<SwipeToast message="Archived" action={{ label: 'Undo', onAction }} onDismiss={onDismiss} durationMs={1000} />))
  expect(container.querySelector('.toast[role="status"]')?.textContent).toContain('Archived')
  const action = container.querySelector<HTMLButtonElement>('.toast__action')!
  expect(action.textContent).toContain('Undo')
  act(() => action.click())
  advance(1500)
  expect(onAction).toHaveBeenCalledTimes(1)
  expect(onDismiss).toHaveBeenCalledTimes(1)
})

it('pauses the AppToast timer while hovered and resumes its remaining duration', async () => {
  const onDismiss = vi.fn()
  await act(async () => root.render(<AppToast message="Saved" onDismiss={onDismiss} />))
  const toast = container.querySelector('.toast')!
  advance(2000)
  pointer(toast, 'pointerover')
  advance(4000)
  pointer(toast, 'pointerout')
  advance(499)
  expect(onDismiss).not.toHaveBeenCalled()
  advance(1)
  expect(onDismiss).toHaveBeenCalledTimes(1)
})

it('supports manual dismissal without a timer', async () => {
  const onDismiss = vi.fn()
  await act(async () => root.render(<SwipeToast message="Done" onDismiss={onDismiss} />))
  act(() => container.querySelector<HTMLButtonElement>('[aria-label="Dismiss"]')!.click())
  expect(onDismiss).toHaveBeenCalledTimes(1)
})

it('delays the first tooltip, opens a warm sibling immediately and cleans up the portal', async () => {
  await act(async () =>
    root.render(
      <WarmTooltipGroup>
        <WarmTooltip content="First">
          <IconButton label="First">
            1
          </IconButton>
        </WarmTooltip>
        <WarmTooltip content="Second">
          <IconButton label="Second" title="Second">
            2
          </IconButton>
        </WarmTooltip>
      </WarmTooltipGroup>,
    ),
  )
  const [first, second] = container.querySelectorAll('button')
  const tip = () => document.querySelector('[role="tooltip"]')
  pointer(first, 'pointerover')
  expect(first.title).toBe('')
  advance(399)
  expect(tip()).toBeNull()
  advance(1)
  expect(tip()?.textContent).toBe('First')
  pointer(first, 'pointerout')
  expect(first.title).toBe('First')
  pointer(second, 'pointerover')
  expect(tip()?.textContent).toBe('Second')
  pointer(second, 'pointerout')
  advance(500)
  act(() => first.focus())
  expect(tip()).toBeNull()
  advance(400)
  expect(tip()?.textContent).toBe('First')
  act(() => root.render(null))
  expect(tip()).toBeNull()
})

it('uses a single hint for titled controls and releases it on press or removal', async () => {
  await act(async () => root.render(<>
    <ControlTooltips />
    <IconButton label="Panel" title="Toggle panel (P)"><span>Icon</span></IconButton>
  </>))
  const button = container.querySelector('button')!
  const icon = button.querySelector('span')!
  const tip = () => document.querySelector('[role="tooltip"]')
  pointer(icon, 'pointerover')
  expect(button.title).toBe('')
  advance(400)
  expect(tip()?.textContent).toBe('Toggle panel (P)')
  expect(button.getAttribute('aria-describedby')).toBe(tip()?.id)
  pointer(icon, 'pointerdown')
  expect(tip()).toBeNull()
  expect(button.title).toBe('Toggle panel (P)')
  expect(button.hasAttribute('aria-describedby')).toBe(false)
  pointer(icon, 'pointerover')
  expect(tip()?.textContent).toBe('Toggle panel (P)')
  await act(async () => root.render(<ControlTooltips />))
  expect(tip()).toBeNull()
  expect(button.title).toBe('Toggle panel (P)')
})

it('preserves the meter and toggles session and context usage by click or keyboard', async () => {
  await act(async () =>
    root.render(
      <ContextUsageRing
        contextUsage={{ tokens: 12000, contextWindow: 100000, percent: 12 }}
        sessionUsage={{ cost: 0.42, tokens: { input: 15000, output: 200, cacheRead: 10, cacheWrite: 0, total: 15210 } }}
      />,
    ),
  )
  const ring = container.querySelector<HTMLElement>('.context-usage-dial[role="meter"]')!
  expect(ring.getAttribute('aria-label')).toBe('Context usage')
  expect(['min', 'max', 'now'].map((key) => ring.getAttribute('aria-value' + key))).toEqual(['0', '100', '12'])
  expect(ring.title).toContain('12,000 / 100,000 tokens')
  expect(ring.dataset.tooltip).toBe(ring.title)
  expect(ring.getAttribute('aria-valuetext')).toBe(ring.title)
  const panel = () => document.querySelector('[role="dialog"]')
  const press = (key: string) =>
    act(() => {
      ring.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    })
  act(() => ring.click())
  for (const value of ['12%', '12,000', '88,000', '100,000', '$0.42']) expect(panel()?.textContent).toContain(value)
  act(() => panel()!.querySelector('button')!.click())
  expect(panel()?.textContent).toContain('Cache read')
  press('Escape')
  expect(panel()).toBeNull()
  expect(document.activeElement).toBe(ring)
  press('Enter')
  expect(panel()).not.toBeNull()
  press(' ')
  expect(panel()).toBeNull()
  press(' ')
  pointer(document.body, 'pointerdown')
  expect(panel()).toBeNull()
})

it('keeps the active rail button focused and restores its native title on blur', async () => {
  await act(async () => root.render(<AppRail view="activity" activityAlertCount={2} platform="linux" onNavigate={vi.fn()} />))
  const button = container.querySelector<HTMLButtonElement>('.app-rail button.is-active')!
  const title = button.title
  expect(title).toContain('2 unread Chief of Staff alerts')
  act(() => button.focus())
  advance(400)
  expect(document.activeElement).toBe(button)
  expect(button.title).toBe('')
  expect(button.getAttribute('aria-current')).toBe('page')
  expect(button.getAttribute('aria-description')).toBe('2 unread Chief of Staff alerts')
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(title)
  act(() => button.blur())
  expect(button.title).toBe(title)
  expect(document.querySelector('[role="tooltip"]')).toBeNull()
})

it('consumes Escape when dismissing a visible WarmTooltip, pauses SwipeToast on focus, and supports SSR', () => {
  expect(renderToStaticMarkup(<WarmTooltip content="Settings"><button type="button">Settings</button></WarmTooltip>)).toContain('Settings')
  expect(renderToStaticMarkup(<ContextUsageRing contextUsage={{ tokens: 1000, contextWindow: 10000, percent: 10 }} />)).toContain('10')

  const onDismiss = vi.fn()
  const bubbleSpy = vi.fn()
  document.addEventListener('keydown', bubbleSpy)
  try {
    act(() => {
      root.render(
        <div>
          <WarmTooltipGroup>
            <WarmTooltip content="Quota tip">
              <button type="button">Quota</button>
            </WarmTooltip>
          </WarmTooltipGroup>
          <SwipeToast message="Saved" durationMs={1000} action={{ label: 'Undo', onAction: vi.fn() }} onDismiss={onDismiss} />
          <ContextUsageRing contextUsage={{ tokens: 2000, contextWindow: 10000, percent: 20 }} />
          <button type="button" id="outside-focus">Outside</button>
        </div>,
      )
    })

    const quotaBtn = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Quota')!
    pointer(quotaBtn, 'pointerover')
    advance(400)
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Quota tip')
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    act(() => { document.dispatchEvent(esc) })
    expect(document.querySelector('[role="tooltip"]')).toBeNull()
    expect(esc.defaultPrevented).toBe(true)
    expect(bubbleSpy).not.toHaveBeenCalled()

    const undoBtn = container.querySelector<HTMLButtonElement>('.toast__action')!
    act(() => { undoBtn.focus() })
    act(() => { vi.advanceTimersByTime(2000) })
    expect(onDismiss).not.toHaveBeenCalled()

    const ring = container.querySelector<HTMLElement>('[role="meter"]')!
    act(() => { ring.click() })
    expect(document.querySelector('[role="dialog"][aria-label="Context breakdown"]')).not.toBeNull()
    const outside = container.querySelector<HTMLButtonElement>('#outside-focus')!
    act(() => { outside.focus() })
    expect(document.querySelector('[role="dialog"][aria-label="Context breakdown"]')).toBeNull()
  } finally {
    document.removeEventListener('keydown', bubbleSpy)
  }
})

it('lets users pick a session directly inside an empty SessionPeekPanel', () => {
  const onSelectSession = vi.fn()
  const session = {
    id: 'sess-1',
    harness: 'pi' as const,
    filePath: '/tmp/sess-1.jsonl',
    projectPath: '/workspace/apex',
    title: 'Fix auth redirect',
    status: 'running' as const,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:05:00.000Z',
    depth: 0,
    archived: false,
  }
  act(() => {
    root.render(
      <SessionPeekPanel
        session={null}
        messages={[]}
        loading={false}
        sessions={[session]}
        onSelectSession={onSelectSession}
        onSwapToMain={vi.fn()}
        onClose={vi.fn()}
      />,
    )
  })
  const option = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('Fix auth redirect'))
  expect(option).toBeDefined()
  act(() => { option!.click() })
  expect(onSelectSession).toHaveBeenCalledWith(session)
})

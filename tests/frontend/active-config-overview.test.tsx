// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ActiveConfigOverview, type ActiveConfigOverviewProps } from '../../apps/desktop/src/components/ActiveConfigOverview'
import type { ApexModelDescriptor, ApexProviderDescriptor } from '../../apps/desktop/src/types/api'

const PROVIDERS: ApexProviderDescriptor[] = [
  { id: 'anthropic', name: 'Anthropic', enabled: true, configured: true, authMethod: 'oauth', modelCount: 2, availableModelCount: 2 },
  { id: 'openai', name: 'OpenAI', enabled: true, configured: true, authMethod: 'api_key', modelCount: 1, availableModelCount: 1 },
]

const MODELS_BY_PROVIDER = new Map<string, ApexModelDescriptor[]>([
  [
    'anthropic',
    [
      {
        key: 'anthropic/claude-opus-4-6',
        provider: 'anthropic',
        id: 'claude-opus-4-6',
        name: 'Claude Opus 4.6',
        enabled: true,
        available: true,
        fastModeSupported: false,
        input: ['text', 'image'],
        reasoning: true,
        availableThinkingLevels: ['off', 'low', 'medium', 'high'],
        contextWindow: 200_000,
        maxTokens: 16_384,
      },
      {
        key: 'anthropic/claude-sonnet-4-5',
        provider: 'anthropic',
        id: 'claude-sonnet-4-5',
        name: 'Claude Sonnet 4.5',
        enabled: true,
        available: true,
        fastModeSupported: false,
        input: ['text', 'image'],
        reasoning: true,
        availableThinkingLevels: ['off', 'low', 'medium', 'high'],
        contextWindow: 200_000,
        maxTokens: 16_384,
      },
    ],
  ],
  [
    'openai',
    [
      {
        key: 'openai/gpt-5.4',
        provider: 'openai',
        id: 'gpt-5.4',
        name: 'GPT-5.4',
        enabled: true,
        available: true,
        fastModeSupported: true,
        input: ['text', 'image'],
        reasoning: true,
        availableThinkingLevels: ['off', 'low', 'medium', 'high'],
        contextWindow: 200_000,
        maxTokens: 16_384,
      },
    ],
  ],
])

describe('ActiveConfigOverview', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  function renderOverview(overrides: Partial<ActiveConfigOverviewProps> = {}) {
    const onOpenSettings = vi.fn()
    const props: ActiveConfigOverviewProps = {
      harness: 'pi',
      conversationOnly: false,
      mode: 'apex',
      hydraTier: 'off',
      fusionPair: null,
      model: 'anthropic/claude-sonnet-4-5',
      effort: 'medium',
      modelsByProvider: MODELS_BY_PROVIDER,
      providers: PROVIDERS,
      onOpenSettings,
      ...overrides,
    }
    act(() => root.render(<ActiveConfigOverview {...props} />))
    return { onOpenSettings }
  }

  it('shows active mode and model inline and opens a detailed popover with Configure action', () => {
    const { onOpenSettings } = renderOverview()
    const trigger = container.querySelector<HTMLButtonElement>('[aria-label="Active mode and models"]')!
    expect(trigger.textContent).toContain('Apex')
    expect(trigger.textContent).toContain('Claude Sonnet 4.5 · Medium')

    act(() => trigger.click())
    const dialog = container.querySelector<HTMLElement>('[role="dialog"][aria-label="Active mode and models"]')!
    expect(dialog).toBeTruthy()
    expect(dialog.textContent).toContain('Active setup')
    expect(dialog.textContent).toContain('Apex')
    expect(dialog.textContent).toContain('Claude Sonnet 4.5')
    expect(dialog.textContent).toContain('Anthropic · Thinking: Medium')

    const configure = Array.from(dialog.querySelectorAll('button')).find((btn) => btn.textContent?.includes('Configure'))!
    act(() => configure.click())
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })

  it('shows Apex before the dock model and changes only effort from its own list', () => {
    const onModelChange = vi.fn()
    const onEffortChange = vi.fn()
    const { onOpenSettings } = renderOverview({
      dock: true, onModelChange, onEffortChange, reasoningLevels: ['off', 'medium', 'high'],
    })
    const triggers = [...container.querySelectorAll('button')]
    expect(triggers.map((trigger) => trigger.textContent)).toEqual(['Apex', 'Claude Sonnet 4.5', 'Medium'])
    const [mode, model, effort] = triggers
    act(() => mode.click())
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain('Active setup')
    act(() => effort.click())
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    const options = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(options.map((option) => option.textContent)).toEqual(['Off', 'Medium', 'High'])
    expect(options[1].getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(options[1])
    act(() => options[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
    expect(document.activeElement).toBe(options[2])
    expect(onEffortChange).not.toHaveBeenCalled()
    act(() => options[2].click())
    expect(onEffortChange).toHaveBeenCalledWith('high')
    expect(onModelChange).not.toHaveBeenCalled()
    expect(onOpenSettings).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(effort)
    expect(container.querySelector('[role="listbox"]')).toBeNull()
    act(() => effort.click())
    act(() => model.click())
    expect(effort.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('[aria-label="Search models"]')).not.toBeNull()
  })

  it('dismisses dock effort without changing it and disables it when no choice is available', () => {
    const config: Partial<ActiveConfigOverviewProps> = {
      dock: true, onModelChange: vi.fn(), onEffortChange: vi.fn(), reasoningLevels: ['medium', 'high'],
    }
    renderOverview(config)
    const effort = container.querySelector<HTMLButtonElement>('[aria-label="Reasoning effort: Medium"]')!
    act(() => effort.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })))
    expect(effort.getAttribute('aria-expanded')).toBe('true')
    act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(effort.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(effort)
    act(() => effort.click())
    act(() => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true })))
    expect(effort.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(effort)
    act(() => effort.click())
    act(() => document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
    expect(effort.getAttribute('aria-expanded')).toBe('false')
    expect(config.onEffortChange).not.toHaveBeenCalled()
    renderOverview({ ...config, disabled: true })
    expect(effort.disabled).toBe(true)
    renderOverview({ ...config, reasoningLevels: ['medium'] })
    expect(effort.disabled).toBe(true)
  })

  it('selects a model inside the nested picker without dismissing the overview', () => {
    const onModelChange = vi.fn()
    renderOverview({ onModelChange })
    act(() => container.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!.click())
    const picker = container.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!
    act(() => picker.click())
    const option = document.querySelector<HTMLButtonElement>('[role="option"]')!
    act(() => option.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
    act(() => option.click())
    expect(onModelChange).toHaveBeenCalledWith('anthropic/claude-opus-4-6')
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()
    act(() => picker.click())
    act(() => document.querySelector('[aria-label="Search models"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(document.querySelector('[role="listbox"]')).toBeNull()
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()
    act(() => document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })

  it('steps through supported effort levels, scrubs the track and disables edits while busy', () => {
    const config: Partial<ActiveConfigOverviewProps> = {
      reasoningLevels: ['off', 'medium', 'high'], onModelChange: vi.fn(), onEffortChange: vi.fn(),
    }
    renderOverview(config)
    act(() => container.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!.click())
    const track = container.querySelector<HTMLElement>('[role="radiogroup"][aria-label="Reasoning effort"]')!
    const stops = [...track.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
    expect(stops.map((stop) => stop.getAttribute('aria-label'))).toEqual(['Off', 'Medium', 'High'])
    expect(stops[1].getAttribute('aria-checked')).toBe('true')
    act(() => stops[0].click())
    expect(config.onEffortChange).toHaveBeenLastCalledWith('off')
    for (const [key, stop, expected] of [['ArrowRight', 1, 2], ['Home', 2, 0], ['ArrowLeft', 0, 2], ['End', 0, 2]] as const) {
      act(() => stops[stop].dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
      expect(config.onEffortChange).toHaveBeenLastCalledWith(expected === 0 ? 'off' : 'high')
      expect(document.activeElement).toBe(stops[expected])
    }
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 0, 300, 30))
    track.setPointerCapture = vi.fn()
    const pointer = (type: string, x: number) => {
      const event = new MouseEvent(type, { clientX: x, bubbles: true })
      Object.defineProperty(event, 'pointerId', { value: 1 })
      act(() => track.dispatchEvent(event))
    }
    pointer('pointerdown', 160)
    pointer('pointermove', 309)
    pointer('pointermove', -2)
    expect(vi.mocked(config.onEffortChange!).mock.calls.slice(-2)).toEqual([['high'], ['off']])
    renderOverview({ ...config, effort: 'off', disabled: true })
    expect(stops[0].getAttribute('aria-checked')).toBe('true')
    expect(stops.every((stop) => stop.disabled)).toBe(true)
    expect(container.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!.disabled).toBe(true)
  })

  it.each([false, true])('renders Fusion lead and sidekick models and closes on Escape (dock: %s)', (dock) => {
    renderOverview({
      dock, mode: 'fusion', onModelChange: vi.fn(), onEffortChange: vi.fn(), reasoningLevels: ['off', 'medium'],
      fusionPair: {
        lead: { provider: 'anthropic', modelId: 'claude-opus-4-6', thinking: 'high' },
        sidekick: { provider: 'openai', modelId: 'gpt-5.4', thinking: 'medium' },
      },
    })
    const trigger = container.querySelector<HTMLButtonElement>('[aria-label="Active mode and models"]')!
    expect(trigger.textContent).toMatch(/^Fusion.*Claude Opus 4.6 \+ GPT-5.4/)
    expect(container.querySelector('[aria-haspopup="listbox"]')).toBeNull()

    act(() => trigger.click())
    const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!
    expect(trigger.textContent).not.toContain('Medium')
    expect(dialog.querySelector('[role="radiogroup"], [aria-haspopup="listbox"]')).toBeNull()
    expect(dialog.textContent).toContain('Lead model')
    expect(dialog.textContent).toContain('Claude Opus 4.6')
    expect(dialog.textContent).toContain('Anthropic · Thinking: High')
    expect(dialog.textContent).toContain('Sidekick model')
    expect(dialog.textContent).toContain('GPT-5.4')
    expect(dialog.textContent).toContain('OpenAI · Thinking: Medium')

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })

  it('shows Hydra tier, fallback model, and Fast service tier when active', () => {
    renderOverview({
      mode: 'utopia',
      hydraTier: 'high',
      fast: true,
      executingModel: { provider: 'openai', id: 'gpt-5.4', label: 'GPT-5.4', isFallback: true },
    })
    const trigger = container.querySelector<HTMLButtonElement>('[aria-label="Active mode and models"]')!
    expect(trigger.textContent).toContain('Utopia · High')

    act(() => trigger.click())
    const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.textContent).toContain('Hydra: High')
    expect(dialog.textContent).toContain('Running on GPT-5.4')
    expect(dialog.textContent).toContain('Fast')
  })

  it('keeps VS Code webview --surface-user aligned with desktop surface-hover/surface-selected mix', () => {
    const vscodeCss = readFileSync(resolve(process.cwd(), 'packages/vscode/webview/apex.css'), 'utf8')
    const desktopCss = readFileSync(resolve(process.cwd(), 'apps/desktop/src/styles/base.css'), 'utf8')
    expect(desktopCss).toContain('--surface-user: color-mix(in srgb, var(--surface-hover) 70%, var(--surface-selected));')
    expect(desktopCss).toContain('--surface-user: color-mix(in srgb, var(--surface-hover) 82%, var(--surface-selected));')
    expect(vscodeCss).toContain('--surface-user: color-mix(in srgb, var(--surface-hover) 70%, var(--surface-selected));')
    expect(vscodeCss).toContain('--surface-user: color-mix(in srgb, var(--surface-hover) 82%, var(--surface-selected));')
  })
})

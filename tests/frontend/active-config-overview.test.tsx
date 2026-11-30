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
    expect(trigger.textContent).toContain('Claude Sonnet 4.5')

    act(() => trigger.click())
    const dialog = container.querySelector<HTMLElement>('[role="dialog"][aria-label="Active mode and models"]')!
    expect(dialog).toBeTruthy()
    expect(dialog.textContent).toContain('Active setup')
    expect(dialog.textContent).toContain('Apex')
    expect(dialog.textContent).toContain('Claude Sonnet 4.5')
    expect(dialog.textContent).toContain('Anthropic · Thinking: Standard')

    const configure = Array.from(dialog.querySelectorAll('button')).find((btn) => btn.textContent?.includes('Configure'))!
    act(() => configure.click())
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })

  it('renders Fusion lead and sidekick models and closes on Escape', () => {
    renderOverview({
      mode: 'fusion',
      fusionPair: {
        lead: { provider: 'anthropic', modelId: 'claude-opus-4-6', thinking: 'high' },
        sidekick: { provider: 'openai', modelId: 'gpt-5.4', thinking: 'medium' },
      },
    })
    const trigger = container.querySelector<HTMLButtonElement>('[aria-label="Active mode and models"]')!
    expect(trigger.textContent).toContain('Fusion')
    expect(trigger.textContent).toContain('Claude Opus 4.6 + GPT-5.4')

    act(() => trigger.click())
    const dialog = container.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.textContent).toContain('Lead model')
    expect(dialog.textContent).toContain('Claude Opus 4.6')
    expect(dialog.textContent).toContain('Anthropic · Thinking: High')
    expect(dialog.textContent).toContain('Sidekick model')
    expect(dialog.textContent).toContain('GPT-5.4')
    expect(dialog.textContent).toContain('OpenAI · Thinking: Standard')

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

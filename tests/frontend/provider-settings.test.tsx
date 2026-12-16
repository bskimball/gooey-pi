// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useProviderCatalog } from '../../apps/desktop/src/hooks/useProviderCatalog'
import { DEFAULT_SETTINGS } from '../../apps/desktop/src/lib/data'
import { ProviderSettings, ProvidersSettings } from '../../apps/desktop/src/pages/settings/ProviderSettings'
import type { HarnessId, ApexModelCatalog, ApexApi, RuntimeInfo } from '../../apps/desktop/src/types/api'

const model = {
  key: 'openai-codex/gpt-5.6', provider: 'openai-codex', id: 'gpt-5.6', name: 'GPT-5.6', reasoning: true,
  input: ['text'] as const, contextWindow: 400_000, maxTokens: 128_000,
  availableThinkingLevels: ['low', 'medium', 'high'] as const, fastModeSupported: true, available: true,
}
const catalog: ApexModelCatalog = {
  apexVersion: '0.7.0',
  refreshedAt: '2026-08-06T00:00:00.000Z',
  models: [
    { ...model, key: 'anthropic/claude-sonnet', provider: 'anthropic', id: 'claude-sonnet', name: 'Claude Sonnet', input: [...model.input], availableThinkingLevels: ['low', 'high'], enabled: false },
    { ...model, key: 'openai-codex/gpt-5.5', id: 'gpt-5.5', name: 'GPT-5.5', input: [...model.input], availableThinkingLevels: ['low', 'high'], enabled: false },
    { ...model, input: [...model.input], availableThinkingLevels: [...model.availableThinkingLevels], enabled: true },
  ],
  providers: [
    { id: 'anthropic', name: 'Anthropic', authMethod: 'external', configured: true, modelCount: 14, availableModelCount: 0, enabled: false },
    { id: 'openai-codex', name: 'ChatGPT Plus/Pro', authMethod: 'external', configured: true, modelCount: 8, availableModelCount: 8, enabled: true },
  ],
}
const runtime: RuntimeInfo = {
  runtimeId: 'runtime-1', harness: 'pi', cwd: '/tmp/project', isStreaming: false,
  model: { provider: model.provider, id: model.id, name: model.name },
  thinkingLevel: 'medium', serviceTier: 'default',
}
const noop = async () => undefined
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
  vi.restoreAllMocks()
})

async function render(node: ReactNode) {
  await act(async () => { root.render(node) })
}

function button(label: string): HTMLButtonElement {
  const match = [...container.querySelectorAll('button')].find((item) => item.textContent?.includes(label))
  if (!match) throw new Error(`Button not found: ${label}`)
  return match as HTMLButtonElement
}

async function click(element: HTMLElement) {
  await act(async () => { element.click() })
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((nextResolve, nextReject) => { resolve = nextResolve; reject = nextReject })
  return { promise, resolve, reject }
}

describe('provider settings behavior and accessibility', () => {
  it('gives each enable checkbox a provider-specific accessible name and reports toggle failure', async () => {
    const onSetEnabled = vi.fn().mockRejectedValue(new Error('Provider policy was not saved'))
    await render(<ProviderSettings harness="pi" catalog={catalog} onRefresh={noop} onSetEnabled={onSetEnabled} onSetAllEnabled={noop} onSetAllDisabled={noop} onSetModelEnabled={noop} onOpenDocs={() => undefined} />)

    const toggle = container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Show Anthropic provider"]')
    expect(toggle).not.toBeNull()
    await click(toggle!)

    expect(onSetEnabled).toHaveBeenCalledWith('anthropic', true)
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Provider policy was not saved')
  })

  it('uses one bulk mutation and exposes the provider and model catalogue UI', async () => {
    const onSetEnabled = vi.fn().mockResolvedValue(undefined)
    const onSetAllEnabled = vi.fn().mockResolvedValue(undefined)
    const onSetAllDisabled = vi.fn().mockResolvedValue(undefined)
    await render(<ProviderSettings harness="pi" catalog={catalog} onRefresh={noop} onSetEnabled={onSetEnabled} onSetAllEnabled={onSetAllEnabled} onSetAllDisabled={onSetAllDisabled} onSetModelEnabled={noop} onOpenDocs={() => undefined} />)

    expect(container.textContent).toContain('2 providers · 3 models')
    expect(container.textContent).toContain('ChatGPT Plus/Pro')
    expect(container.textContent).toContain('Anthropic')
    const providerRows = [...container.querySelectorAll('.provider-row')]
    expect(providerRows[0]?.textContent).toContain('ChatGPT Plus/Pro')
    expect(providerRows[1]?.textContent).toContain('Anthropic')
    expect(container.querySelector('input[type="password"]')).toBeNull()
    expect(container.textContent).toContain('Credentials managed by the pi CLI')
    await click(button('Show all'))
    expect(onSetAllEnabled).toHaveBeenCalledTimes(1)
    expect(onSetEnabled).not.toHaveBeenCalled()
    await click(button('Hide all'))
    expect(onSetAllDisabled).toHaveBeenCalledTimes(1)
    expect(onSetEnabled).not.toHaveBeenCalled()

    await click(button('Models'))
    expect(container.textContent).toContain('GPT-5.6')
    expect(container.textContent).toContain('GPT-5.5')
    expect(container.textContent).toContain('Claude Sonnet')
    expect(container.querySelector('input[aria-label="Search models"]')).not.toBeNull()
    const groups = [...container.querySelectorAll('.provider-model-group')]
    expect(groups).toHaveLength(2)
    expect(groups[0]?.querySelector('.provider-model-group__heading')?.textContent).toContain('ChatGPT Plus/Pro')
    expect(groups[0]?.querySelector('.provider-model-group__heading')?.textContent).toContain('1 of 2 on')
    expect(groups[1]?.querySelector('.provider-model-group__heading')?.textContent).toContain('Anthropic')
    expect(groups[1]?.querySelector('.provider-model-group__heading')?.textContent).toContain('0 of 1 on')
    const openAiModels = [...groups[0]!.querySelectorAll('.provider-model-row')]
    expect(openAiModels[0]?.textContent).toContain('GPT-5.6')
    expect(openAiModels[1]?.textContent).toContain('GPT-5.5')
    const openAiHeader = groups[0]!.querySelector<HTMLButtonElement>('.provider-model-group__heading')
    const openAiContent = groups[0]!.querySelector<HTMLElement>('.provider-model-group__models')
    expect(openAiHeader?.getAttribute('aria-expanded')).toBe('true')
    expect(openAiContent?.hidden).toBe(false)
    await click(openAiHeader!)
    expect(openAiHeader?.getAttribute('aria-expanded')).toBe('false')
    expect(openAiContent?.hidden).toBe(true)
    await click(openAiHeader!)
    expect(openAiHeader?.getAttribute('aria-expanded')).toBe('true')
    expect(openAiContent?.hidden).toBe(false)
  })

  it('puts each model switch at the far right and sends the model key', async () => {
    const onSetModelEnabled = vi.fn().mockResolvedValue(undefined)
    await render(<ProviderSettings harness="pi" catalog={catalog} onRefresh={noop} onSetEnabled={noop} onSetAllEnabled={noop} onSetAllDisabled={noop} onSetModelEnabled={onSetModelEnabled} onOpenDocs={() => undefined} />)

    await click(button('Models'))
    const row = container.querySelector('.provider-model-row')
    const toggle = row?.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Show GPT-5.6 model"]')
    expect(toggle).not.toBeNull()
    expect(row?.lastElementChild?.classList.contains('provider-model-row__toggle')).toBe(true)
    await click(toggle!)
    expect(onSetModelEnabled).toHaveBeenCalledWith('openai-codex/gpt-5.6', false)
  })

  it('enables Composer type-ahead by default and toggles it independently', async () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined)
    await render(
      <ProvidersSettings
        harness="pi"
        settings={{ ...DEFAULT_SETTINGS, editorAutocomplete: false }}
        onUpdate={onUpdate}
        catalog={catalog}
        onRefresh={noop}
        onSetEnabled={noop}
        onSetAllEnabled={noop}
        onSetAllDisabled={noop}
        onSetModelEnabled={noop}
        onOpenDocs={() => undefined}
      />,
    )
    const toggle = container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Composer type-ahead"]')
    expect(toggle?.getAttribute('aria-checked')).toBe('true')
    await click(toggle!)
    expect(onUpdate).toHaveBeenCalledWith({ composerAutocomplete: false })
  })

  it('defaults Format on save to enabled and updates settings.editorFormatOnSave when toggled', async () => {
    expect(DEFAULT_SETTINGS.editorFormatOnSave).toBe(true)
    const onUpdate = vi.fn().mockResolvedValue(undefined)
    await render(
      <ProvidersSettings
        harness="pi"
        settings={DEFAULT_SETTINGS}
        onUpdate={onUpdate}
        catalog={catalog}
        onRefresh={noop}
        onSetEnabled={noop}
        onSetAllEnabled={noop}
        onSetAllDisabled={noop}
        onSetModelEnabled={noop}
        onOpenDocs={() => undefined}
      />,
    )

    const toggle = container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Format on save"]')
    expect(toggle).not.toBeNull()
    expect(toggle?.getAttribute('aria-checked')).toBe('true')

    await click(toggle!)
    expect(onUpdate).toHaveBeenCalledWith({ editorFormatOnSave: false })

    await render(
      <ProvidersSettings
        harness="pi"
        settings={{ ...DEFAULT_SETTINGS, editorFormatOnSave: false }}
        onUpdate={onUpdate}
        catalog={catalog}
        onRefresh={noop}
        onSetEnabled={noop}
        onSetAllEnabled={noop}
        onSetAllDisabled={noop}
        onSetModelEnabled={noop}
        onOpenDocs={() => undefined}
      />,
    )
    const disabledToggle = container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Format on save"]')
    expect(disabledToggle?.getAttribute('aria-checked')).toBe('false')
    await click(disabledToggle!)
    expect(onUpdate).toHaveBeenLastCalledWith({ editorFormatOnSave: true })
  })

})

describe('provider runtime mutations', () => {
  function mountCatalogHook(options: {
    command: ApexApi['agent']['command']
    runtime?: typeof runtime | null
    syncRuntime?: (runtimeId: string) => Promise<void>
    setEnabled?: ApexApi['providers']['setEnabled']
    setDisabled?: ApexApi['providers']['setDisabled']
    harness?: HarnessId
    reportError?: (error: unknown) => void
  }) {
    let value: ReturnType<typeof useProviderCatalog> | undefined
    const catalogMock = vi.fn().mockResolvedValue(catalog)
    const bridge = {
      agent: { command: options.command },
      providers: {
        catalog: catalogMock,
        setEnabled: options.setEnabled ?? vi.fn().mockResolvedValue(catalog),
        setDisabled: options.setDisabled ?? vi.fn().mockResolvedValue(catalog),
      },
    } as unknown as ApexApi
    const syncRuntime = options.syncRuntime ?? vi.fn().mockResolvedValue(undefined)
    const reportError = options.reportError ?? vi.fn()
    function Harness() {
      value = useProviderCatalog({ bridge, harness: options.harness ?? 'pi', runtime: options.runtime === undefined ? runtime : options.runtime, syncRuntime, reportError })
      return null
    }
    return render(<Harness />).then(() => ({ get value() { return value! }, catalogMock, syncRuntime, setDisabled: bridge.providers.setDisabled, reportError }))
  }

  it('serializes rapid reasoning changes and rolls back/synchronizes the latest rejection', async () => {
    const first = deferred<Record<string, unknown>>()
    const second = deferred<Record<string, unknown>>()
    const command = vi.fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const hook = await mountCatalogHook({ command })

    act(() => { hook.value.changeEffort('low'); hook.value.changeEffort('high') })
    await act(async () => { await Promise.resolve() })
    expect(command).toHaveBeenCalledTimes(1)
    expect(hook.value.effort).toBe('high')

    await act(async () => { first.resolve({}); await first.promise; await Promise.resolve() })
    expect(command).toHaveBeenCalledTimes(2)
    expect(hook.syncRuntime).not.toHaveBeenCalled()

    await act(async () => { second.reject(new Error('thinking rejected')); try { await second.promise } catch { /* expected */ }; await Promise.resolve() })
    expect(hook.value.effort).toBe('low')
    expect(hook.syncRuntime).toHaveBeenCalledWith('runtime-1')
    expect(hook.reportError).toHaveBeenCalledWith(expect.objectContaining({ message: 'thinking rejected' }))
  })

  it('rolls model state back and synchronizes after a rejected model command', async () => {
    const rejected = deferred<Record<string, unknown>>()
    const command = vi.fn().mockReturnValueOnce(rejected.promise)
    const hook = await mountCatalogHook({ command })

    act(() => hook.value.changeModel('openai-codex/gpt-5.5'))
    expect(hook.value.model).toBe('openai-codex/gpt-5.5')
    await act(async () => { rejected.reject(new Error('model rejected')); try { await rejected.promise } catch { /* expected */ }; await Promise.resolve() })

    expect(hook.value.model).toBe('openai-codex/gpt-5.6')
    expect(hook.value.effort).toBe('medium')
    expect(hook.syncRuntime).toHaveBeenCalledWith('runtime-1')
    expect(command).toHaveBeenCalledTimes(1)
  })

  it('accepts main-owned provider enable persistence without writing settings again', async () => {
    const next = { ...catalog, providers: catalog.providers.map((provider) => provider.id === 'anthropic' ? { ...provider, enabled: true } : provider) }
    const setEnabled = vi.fn().mockResolvedValue(next)
    const hook = await mountCatalogHook({ command: vi.fn(), setEnabled })

    await act(async () => { await hook.value.setEnabled('anthropic', true) })
    expect(setEnabled).toHaveBeenCalledWith('anthropic', true, 'pi')
    expect(hook.value.catalog?.providers.find((provider) => provider.id === 'anthropic')?.enabled).toBe(true)
  })

  it('enables every provider with one atomic main-process mutation', async () => {
    const hook = await mountCatalogHook({ command: vi.fn() })

    await act(async () => { await hook.value.setAllEnabled() })
    expect(hook.setDisabled).toHaveBeenCalledWith([], 'pi')
  })

  it('applies fast mode chosen while a prewarmed runtime was still starting', async () => {
    const command = vi.fn().mockResolvedValue({})
    const hook = await mountCatalogHook({ command, runtime: null })
    act(() => hook.value.changeFast(true))
    expect(command).not.toHaveBeenCalled()
    await act(async () => { await hook.value.flushPendingMutations(runtime) })
    expect(command).toHaveBeenCalledWith(runtime.runtimeId, { type: 'set_service_tier', serviceTier: 'priority' })
    expect(hook.value.fast).toBe(true)
  })

  it('keeps an optimistic fast-mode toggle across a catalog refresh', async () => {
    const hook = await mountCatalogHook({ command: vi.fn().mockResolvedValue({}) })
    await act(async () => { await Promise.resolve() })

    act(() => hook.value.changeFast(true))
    expect(hook.value.fast).toBe(true)

    // A refresh returns a new catalog object; the runtime's stale serviceTier must not revert the toggle.
    hook.catalogMock.mockResolvedValue({ ...catalog })
    await act(async () => { await hook.value.refresh(true) })

    expect(hook.value.fast).toBe(true)
  })

  it('disables every provider and clears an explicitly selected model in one atomic mutation', async () => {
    const hook = await mountCatalogHook({ command: vi.fn() })
    await act(async () => { await Promise.resolve() })

    await act(async () => { await hook.value.setAllDisabled() })
    expect(hook.setDisabled).toHaveBeenCalledWith(['anthropic', 'openai-codex'], 'pi')
    expect(hook.value.model).toBe('')
    expect(hook.value.fast).toBe(false)
  })

  it('routes Pi provider visibility to the Pi desktop-settings bucket', async () => {
    const next = { ...catalog, providers: catalog.providers.map((provider) => provider.id === 'anthropic' ? { ...provider, enabled: true } : provider) }
    const setEnabled = vi.fn().mockResolvedValue(next)
    const setDisabled = vi.fn().mockResolvedValue(next)
    const hook = await mountCatalogHook({ command: vi.fn(), harness: 'pi', setEnabled, setDisabled })

    await act(async () => { await hook.value.setEnabled('anthropic', true) })
    expect(setEnabled).toHaveBeenCalledWith('anthropic', true, 'pi')
    await act(async () => { await hook.value.setAllEnabled() })
    expect(setDisabled).toHaveBeenCalledWith([], 'pi')
  })
})

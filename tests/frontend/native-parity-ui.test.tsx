// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CommandPalette } from '../../apps/desktop/src/components/CommandPalette'
import { Composer } from '../../apps/desktop/src/components/Composer'
import { RunConfigSection } from '../../apps/desktop/src/components/inspector/RunConfigSection'
import { NativePermissionToggle } from '../../apps/desktop/src/components/NativeEngineControl'
import { SpecialistsPanel } from '../../apps/desktop/src/components/inspector/SpecialistsPanel'
import { UserMessage } from '../../apps/desktop/src/components/transcript/messages'
import { appendCapabilityRouting } from '../../apps/desktop/src/lib/capability-mentions'
import { availableCommands } from '../../apps/desktop/src/lib/composer-commands'
import {
  buildModelMentionCandidates,
  buildModelMentionNote,
  filterModelMentionCandidates,
  findModelMentions,
  MODEL_ROUTING_BEGIN,
  MODEL_ROUTING_END,
  stripModelRoutingNote,
} from '../../apps/desktop/src/lib/model-mentions'
import type {
  ApexApi,
  ApexModelDescriptor,
  ApexProviderDescriptor,
  SkillRecord,
  TranscriptMessage,
} from '../../apps/desktop/src/types/api'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined
}

const PROVIDERS: ApexProviderDescriptor[] = [
  { id: 'anthropic', name: 'Anthropic', configured: true, authMethod: 'api_key', enabled: true, modelCount: 1, availableModelCount: 1 },
  { id: 'codex', name: 'Codex (Native)', configured: true, authMethod: 'oauth', enabled: true, modelCount: 2, availableModelCount: 2 },
  { id: 'antigravity', name: 'Antigravity (Native)', configured: true, authMethod: 'oauth', enabled: true, modelCount: 2, availableModelCount: 2 },
]

const MODELS: ApexModelDescriptor[] = [
  {
    key: 'anthropic/claude-opus-4-6',
    provider: 'anthropic',
    id: 'claude-opus-4-6',
    name: 'Claude Opus 4.6',
    reasoning: true,
    availableThinkingLevels: ['low', 'medium', 'high'],
    input: ['text', 'image'],
    contextWindow: 200_000,
    maxTokens: 16_384,
    available: true,
    enabled: true,
    fastModeSupported: false,
  },
  {
    key: 'codex/gpt-6.1-terra',
    provider: 'codex',
    id: 'gpt-6.1-terra',
    name: 'GPT-6.1 Terra',
    reasoning: true,
    availableThinkingLevels: ['low', 'medium', 'high'],
    input: ['text', 'image'],
    contextWindow: 400_000,
    maxTokens: 32_768,
    available: true,
    enabled: true,
    fastModeSupported: true,
  },
  {
    key: 'codex/gpt-6.3-astra',
    provider: 'codex',
    id: 'gpt-6.3-astra',
    name: 'GPT-6.3 Astra',
    reasoning: true,
    availableThinkingLevels: ['low', 'medium', 'high', 'xhigh'],
    input: ['text', 'image'],
    contextWindow: 400_000,
    maxTokens: 32_768,
    available: true,
    enabled: true,
    fastModeSupported: true,
  },
  {
    key: 'antigravity/gemini-4-neon',
    provider: 'antigravity',
    id: 'gemini-4-neon',
    name: 'Gemini 4 Neon',
    reasoning: true,
    availableThinkingLevels: ['low', 'medium', 'high'],
    input: ['text', 'image'],
    contextWindow: 1_000_000,
    maxTokens: 65_536,
    available: true,
    enabled: true,
    fastModeSupported: false,
  },
  {
    key: 'antigravity/gemini-4-carbon',
    provider: 'antigravity',
    id: 'gemini-4-carbon',
    name: 'Gemini 4 Carbon',
    reasoning: true,
    availableThinkingLevels: ['low', 'medium', 'high'],
    input: ['text', 'image'],
    contextWindow: 1_000_000,
    maxTokens: 65_536,
    available: true,
    enabled: true,
    fastModeSupported: false,
  },
]

const MODELS_BY_PROVIDER = new Map<string, ApexModelDescriptor[]>([
  ['anthropic', [MODELS[0]]],
  ['codex', [MODELS[1], MODELS[2]]],
  ['antigravity', [MODELS[3], MODELS[4]]],
])

function setNativeValue(element: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('model-mentions helper', () => {
  it('derives clean shorthand tokens for Native models and falls back on collisions', () => {
    const candidates = buildModelMentionCandidates(MODELS)
    expect(candidates.map((c) => [c.token, c.key])).toEqual([
      ['terra', 'codex/gpt-6.1-terra'],
      ['astra', 'codex/gpt-6.3-astra'],
      ['neon', 'antigravity/gemini-4-neon'],
      ['carbon', 'antigravity/gemini-4-carbon'],
    ])

    const colliding = buildModelMentionCandidates([
      { key: 'codex/gpt-5.4-mini', provider: 'codex', id: 'gpt-5.4-mini', name: 'GPT-5.4 Mini' },
      { key: 'antigravity/gemini-4-mini', provider: 'antigravity', id: 'gemini-4-mini', name: 'Gemini 4 Mini' },
    ])
    expect(colliding.map((c) => c.token)).toEqual(['gpt-5.4-mini', 'gemini-4-mini'])
  })

  it('filters and ranks shorthand prefix matches ahead of looser matches', () => {
    const matches = filterModelMentionCandidates('ter', MODELS)
    expect(matches[0]?.token).toBe('terra')

    const providerMatches = filterModelMentionCandidates('antigravity', MODELS)
    expect(providerMatches.map((c) => c.token)).toEqual(['neon', 'carbon'])
  })

  it('finds @token, @modelId, and @provider/modelId mentions while ignoring emails and file paths', () => {
    const found = findModelMentions(
      'Ask @terra and (@antigravity/gemini-4-neon) plus @gpt-6.1-terra, ignore foo@terra.com and @terra/file.ts',
      MODELS,
    )
    expect(found.map((c) => c.key)).toEqual([
      'codex/gpt-6.1-terra',
      'antigravity/gemini-4-neon',
    ])
  })

  it('formats concise delegation hints for single and multiple mentions', () => {
    expect(buildModelMentionNote([])).toBeUndefined()
    const [terra, neon] = findModelMentions('@terra @neon', MODELS)
    expect(buildModelMentionNote([terra])).toContain('@terra (codex/gpt-6.1-terra)')
    expect(buildModelMentionNote([terra])).toContain('apex_delegate_task')
    expect(buildModelMentionNote([terra, neon])).toContain('@terra (codex/gpt-6.1-terra), @neon (antigravity/gemini-4-neon)')
  })
})

describe('Native frontend parity UI', () => {
  let container: HTMLDivElement
  let root: Root
  const originalApex = window.apex

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    if (originalApex === undefined) {
      delete (window as { apex?: ApexApi }).apex
    } else {
      window.apex = originalApex
    }
    vi.restoreAllMocks()
  })

  it('surfaces Native models in the @ popover and appends delegation hint on send', async () => {
    const onSend = vi.fn<(prompt: string) => Promise<void>>(async () => undefined)
    await act(async () => {
      root.render(
        <Composer
          busy={false}
          harness="native"
          shortName="Apex"
          model="codex/gpt-6.3-astra"
          effort="high"
          modelsByProvider={MODELS_BY_PROVIDER}
          providers={PROVIDERS}
          reasoningLevels={['low', 'medium', 'high', 'xhigh']}
          fast={false}
          fastSupported={true}
          fastAvailable={true}
          imageInputSupported={true}
          skills={[]}
          onModelChange={vi.fn()}
          onEffortChange={vi.fn()}
          onFastChange={vi.fn()}
          onSend={onSend}
          onStop={vi.fn()}
        />,
      )
    })

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea')!
    expect(textarea.placeholder).toContain('@ files & models')
    expect(textarea.placeholder).toContain('$ skills')

    await act(async () => {
      setNativeValue(textarea, 'Review with @ter')
      textarea.setSelectionRange(16, 16)
      textarea.dispatchEvent(new Event('select', { bubbles: true }))
    })

    const listbox = container.querySelector('[role="listbox"]')
    expect(listbox).not.toBeNull()
    expect(listbox?.textContent).toContain('@terra')
    expect(listbox?.textContent).toContain('GPT-6.1 Terra')
    expect(listbox?.textContent).toContain('Codex')
    expect(listbox?.textContent).toContain('Model')

    const option = container.querySelector<HTMLButtonElement>('[role="option"]')!
    await act(async () => {
      option.click()
    })
    expect(textarea.value).toBe('Review with @terra ')

    await act(async () => {
      setNativeValue(textarea, 'Review with @terra and @neon please')
      textarea.setSelectionRange(35, 35)
      textarea.dispatchEvent(new Event('select', { bubbles: true }))
    })

    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })

    expect(onSend).toHaveBeenCalledTimes(1)
    const sentPrompt = onSend.mock.calls[0]?.[0] ?? ''
    expect(sentPrompt).toContain('Review with @terra and @neon please')
    expect(sentPrompt).toContain('[Delegation hint:')
    expect(sentPrompt).toContain('@terra (codex/gpt-6.1-terra)')
    expect(sentPrompt).toContain('@neon (antigravity/gemini-4-neon)')
  })

  it('toggles NativePermissionToggle via click and Ctrl+Shift+A and dispatches set_permission_mode', async () => {
    const command = vi.fn(async () => ({ ok: true }))
    window.apex = {
      agent: { command },
    } as unknown as ApexApi

    const onToggleStandalone = vi.fn()
    await act(async () => {
      root.render(<NativePermissionToggle mode="full" onToggle={onToggleStandalone} />)
    })
    const standaloneBtn = container.querySelector<HTMLButtonElement>('button')!
    expect(standaloneBtn.textContent).toContain('Full access')
    expect(standaloneBtn.getAttribute('aria-pressed')).toBe('false')
    await act(async () => standaloneBtn.click())
    expect(onToggleStandalone).toHaveBeenCalledWith('supervised')

    await act(async () => {
      root.render(
        <Composer
          busy={false}
          harness="native"
          runtimeId="rt-native-1"
          permissionMode="full"
          model="codex/gpt-6.3-astra"
          effort="high"
          modelsByProvider={MODELS_BY_PROVIDER}
          providers={PROVIDERS}
          reasoningLevels={['low', 'medium', 'high', 'xhigh']}
          fast={false}
          fastSupported={true}
          fastAvailable={true}
          imageInputSupported={true}
          skills={[]}
          onModelChange={vi.fn()}
          onEffortChange={vi.fn()}
          onFastChange={vi.fn()}
          onSend={vi.fn()}
          onStop={vi.fn()}
        />,
      )
    })

    const toggleBtn = container.querySelector<HTMLButtonElement>('[aria-label^="Permission mode:"]')!
    expect(toggleBtn.textContent).toContain('Full access')

    await act(async () => {
      toggleBtn.click()
    })

    expect(toggleBtn.textContent).toContain('Supervised')
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('true')
    expect(command).toHaveBeenCalledWith('rt-native-1', { type: 'set_permission_mode', mode: 'supervised' })

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea')!
    await act(async () => {
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'A', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }),
      )
    })

    expect(toggleBtn.textContent).toContain('Full access')
    expect(command).toHaveBeenLastCalledWith('rt-native-1', { type: 'set_permission_mode', mode: 'full' })
  })

  it('renders interactive follow-up composer only for delegated Native sub-agents in SpecialistsPanel', async () => {
    const readSession = vi.fn(async () => [] as TranscriptMessage[])
    const messageNativeTask = vi.fn<
      (taskId: string, message: string) => Promise<{ ok: boolean; status: string; error?: string }>
    >(async () => ({ ok: true, status: 'running' }))
    window.apex = {
      sessions: { read: readSession },
      specialists: { messageNativeTask },
    } as unknown as ApexApi

    const nativeMessages: TranscriptMessage[] = [
      {
        id: 'm-native-1',
        role: 'assistant',
        parts: [
          {
            type: 'toolCall',
            id: 'call-native-1',
            name: 'apex_delegate_task',
            args: {
              task: 'Audit parser edge cases',
              model: 'codex/gpt-6.1-terra',
              role: 'reviewer',
              wait: false,
            },
          },
          {
            type: 'toolResult',
            name: 'apex_delegate_task',
            text: JSON.stringify({
              taskId: 'task-native-1',
              status: 'running',
              engine: 'codex',
              model: 'codex/gpt-6.1-terra',
              role: 'reviewer',
              childThreadFile: 'native://codex/subagent/task-native-1',
            }),
          },
        ],
      },
    ]

    await act(async () => {
      root.render(
        <SpecialistsPanel
          messages={nativeMessages}
          selectedId="task-native-1"
          onSelect={vi.fn()}
          sessionKey="native-parent-1"
        />,
      )
    })

    const input = container.querySelector<HTMLInputElement>('input[placeholder^="Steer "]')
    expect(input).not.toBeNull()
    const initialReads = readSession.mock.calls.length

    await act(async () => {
      setNativeValue(input!, 'Focus on null bytes')
    })

    const sendBtn = container.querySelector<HTMLButtonElement>('button[type="submit"]')!
    await act(async () => {
      sendBtn.click()
    })

    expect(messageNativeTask).toHaveBeenCalledWith(
      'task-native-1',
      'Focus on null bytes',
      'native-parent-1',
      'native://codex/subagent/task-native-1',
    )
    expect(input!.value).toBe('')
    expect(readSession.mock.calls.length).toBeGreaterThan(initialReads)

    // Failure case shows inline error and keeps draft
    messageNativeTask.mockResolvedValueOnce({ ok: false, status: 'error', error: 'Sub-agent already closed' })
    await act(async () => {
      setNativeValue(input!, 'One more check')
    })
    await act(async () => {
      sendBtn.click()
    })
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Sub-agent already closed')
    expect(input!.value).toBe('One more check')

    // Hidden for Pi specialists
    const piMessages: TranscriptMessage[] = [
      {
        id: 'm-pi-1',
        role: 'assistant',
        parts: [
          {
            type: 'toolCall',
            id: 'call-pi-1',
            name: 'task_start',
            args: { agent: 'scout', task: 'Search repo' },
          },
          {
            type: 'toolResult',
            name: 'task_start',
            text: JSON.stringify({ task_id: 'task-pi-1', status: 'running', session_file: '/tmp/worker.jsonl' }),
          },
        ],
      },
    ]
    await act(async () => {
      root.render(
        <SpecialistsPanel
          messages={piMessages}
          selectedId="task-pi-1"
          onSelect={vi.fn()}
          sessionKey="pi-parent-1"
        />,
      )
    })
    expect(container.querySelector('form[aria-label^="Message "]')).toBeNull()
  })

  it('wraps @model delegation hints in sentinel markers and strips them from UserMessage', async () => {
    const [terra] = findModelMentions('@terra check this', MODELS)
    const note = buildModelMentionNote([terra])!
    expect(note).toContain(MODEL_ROUTING_BEGIN)
    expect(note).toContain(MODEL_ROUTING_END)

    const sent = `Ask @terra to review\n\n${note}`
    expect(stripModelRoutingNote(sent)).toBe('Ask @terra to review')

    const msg: TranscriptMessage = {
      id: 'u-model-hint',
      role: 'user',
      parts: [{ type: 'text', text: sent }],
    }
    await act(async () => {
      root.render(<UserMessage message={msg} />)
    })

    expect(container.textContent).toContain('Ask @terra to review')
    expect(container.textContent).not.toContain('Delegation hint')
    expect(container.textContent).not.toContain(MODEL_ROUTING_BEGIN)
  })

  it('gives project skills precedence over global skills and filters Pi-only @ capabilities in Native mode', async () => {
    const globalSkill: SkillRecord = {
      id: 'user:deploy',
      name: 'deploy',
      description: 'Global deploy',
      kind: 'skill',
      location: 'user',
      enabled: true,
      path: '/home/.pi/skills/deploy/SKILL.md',
    }
    const projectSkill: SkillRecord = {
      id: 'project:deploy',
      name: 'deploy',
      description: 'Project deploy',
      kind: 'skill',
      location: 'project',
      enabled: true,
      path: '/repo/.agents/skills/deploy/SKILL.md',
    }
    const piExtension: SkillRecord = {
      id: 'ext:pi-only',
      name: 'pi-ext',
      description: 'Pi extension',
      kind: 'extension',
      location: 'user',
      enabled: true,
    }

    const routed = appendCapabilityRouting('Run $deploy now', [globalSkill, projectSkill])
    expect(routed).toContain('/repo/.agents/skills/deploy/SKILL.md')
    expect(routed).not.toContain('/home/.pi/skills/deploy/SKILL.md')

    await act(async () => {
      root.render(
        <Composer
          busy={false}
          harness="native"
          shortName="Apex"
          model="codex/gpt-6.3-astra"
          effort="high"
          modelsByProvider={MODELS_BY_PROVIDER}
          providers={PROVIDERS}
          reasoningLevels={['low', 'medium', 'high']}
          fast={false}
          fastSupported={true}
          fastAvailable={true}
          imageInputSupported={true}
          skills={[globalSkill, projectSkill, piExtension]}
          onModelChange={vi.fn()}
          onEffortChange={vi.fn()}
          onFastChange={vi.fn()}
          onSend={vi.fn()}
          onStop={vi.fn()}
        />,
      )
    })

    const textarea = container.querySelector<HTMLTextAreaElement>('textarea')!
    await act(async () => {
      setNativeValue(textarea, '@pi-ext')
      textarea.setSelectionRange(7, 7)
      textarea.dispatchEvent(new Event('select', { bubbles: true }))
    })
    expect(container.querySelector('[role="listbox"]')).toBeNull()

    await act(async () => {
      setNativeValue(textarea, '$dep')
      textarea.setSelectionRange(4, 4)
      textarea.dispatchEvent(new Event('select', { bubbles: true }))
    })
    const listbox = container.querySelector('[role="listbox"]')
    expect(listbox?.textContent).toContain('$deploy')
    expect(listbox?.textContent).toContain('Project deploy')
  })

  it('returns Native fallback commands instead of Pi catalog commands, gates Scheduled in CommandPalette, and keeps RunConfigSection off Pi config', async () => {
    const piPrompt: SkillRecord = {
      id: 'p1',
      name: 'pi-template',
      description: 'Pi prompt',
      kind: 'prompt',
      location: 'user',
      enabled: true,
    }
    const codexCmds = availableCommands('native', undefined, [piPrompt], 'codex-app-server').map((c) => c.name)
    expect(codexCmds).toContain('compact')
    expect(codexCmds).toContain('plan')
    expect(codexCmds).toContain('clear')
    expect(codexCmds).not.toContain('goal')
    expect(codexCmds).not.toContain('pi-template')

    const agyCmds = availableCommands('native', undefined, [piPrompt], 'antigravity-acp').map((c) => c.name)
    expect(agyCmds).toContain('goal')

    await act(async () => {
      root.render(
        <CommandPalette
          open
          harness="native"
          projects={[]}
          sessions={[]}
          onClose={vi.fn()}
          onNavigate={vi.fn()}
          onNewSession={vi.fn()}
          onPreviousSession={vi.fn()}
          onToggleSidebar={vi.fn()}
          onToggleTerminal={vi.fn()}
          onOpenBrowser={vi.fn()}
          onOpenInspectorTab={vi.fn()}
          onSelectSession={vi.fn()}
          onSelectProject={vi.fn()}
        />,
      )
    })
    expect(document.body.textContent).not.toContain('Open Scheduled')
    expect(document.body.textContent).toContain('Open Capabilities')

    const effectiveConfig = vi.fn(async () => ({ instructionSources: [], skillDirs: [], injectedCapabilities: [] }))
    window.apex = { runtime: { effectiveConfig } } as unknown as ApexApi
    await act(async () => {
      root.render(<RunConfigSection harness="native" runtime={null} cwd="/repo" sessionKey="native://codex/thr-1" />)
    })
    expect(effectiveConfig).not.toHaveBeenCalled()
  })

  it('shows the live Codex runtime on a thread originally created with Claude', async () => {
    await act(async () => {
      root.render(
        <RunConfigSection
          harness="native"
          sessionKey="native://claude/thr-1"
          runtime={{ runtimeId: 'codex:thr-2', harness: 'native', engine: 'codex-app-server', cwd: '/repo', isStreaming: true }}
        />,
      )
    })
    expect(container.textContent).toContain('Codex App-Server')
    expect(container.textContent).not.toContain('Claude Agent SDK')
  })

  it('rolls back uncontrolled permissionMode toggle on command error and delegates cleanly when controlled', async () => {
    const command = vi.fn(async () => { throw new Error('Permission change failed') })
    window.apex = { agent: { command } } as unknown as ApexApi

    await act(async () => {
      root.render(
        <Composer
          busy={false}
          harness="native"
          runtimeId="rt-fail"
          permissionMode="full"
          model="codex/gpt-6.3-astra"
          effort="high"
          modelsByProvider={MODELS_BY_PROVIDER}
          providers={PROVIDERS}
          reasoningLevels={['low', 'medium', 'high']}
          fast={false}
          fastSupported={true}
          fastAvailable={true}
          imageInputSupported={true}
          skills={[]}
          onModelChange={vi.fn()}
          onEffortChange={vi.fn()}
          onFastChange={vi.fn()}
          onSend={vi.fn()}
          onStop={vi.fn()}
        />,
      )
    })

    const toggleBtn = container.querySelector<HTMLButtonElement>('[aria-label^="Permission mode:"]')!
    await act(async () => {
      toggleBtn.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(toggleBtn.textContent).toContain('Full access')
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Could not update permission mode')

    const onChangePermissionMode = vi.fn()
    await act(async () => {
      root.render(
        <Composer
          busy={false}
          harness="native"
          runtimeId="rt-ctrl"
          permissionMode="full"
          onChangePermissionMode={onChangePermissionMode}
          model="codex/gpt-6.3-astra"
          effort="high"
          modelsByProvider={MODELS_BY_PROVIDER}
          providers={PROVIDERS}
          reasoningLevels={['low', 'medium', 'high']}
          fast={false}
          fastSupported={true}
          fastAvailable={true}
          imageInputSupported={true}
          skills={[]}
          onModelChange={vi.fn()}
          onEffortChange={vi.fn()}
          onFastChange={vi.fn()}
          onSend={vi.fn()}
          onStop={vi.fn()}
        />,
      )
    })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label^="Permission mode:"]')!.click()
    })
    expect(onChangePermissionMode).toHaveBeenCalledWith('supervised')
    expect(container.querySelector<HTMLButtonElement>('[aria-label^="Permission mode:"]')?.textContent).toContain('Full access')
  })
})

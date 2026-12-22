import type { Options, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ClaudeAutocompleteClient } from '../../apps/desktop/electron/main/native-harnesses/claude-autocomplete'
import type { ClaudeSdk } from '../../apps/desktop/electron/main/native-harnesses/claude-session'
import { EditorAutocompleteService } from '../../apps/desktop/electron/main/native-harnesses/editor-autocomplete'

const services: EditorAutocompleteService[] = []
afterEach(async () => { vi.useRealTimers(); await Promise.all(services.splice(0).map((service) => service.dispose())) })

type Message = Record<string, unknown>
const text = (value: string): Message => ({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: value } } })
const result = (is_error = false): Message => ({ type: 'result', is_error })

/** Plays the CLI: `reply` answers each prompt, and returning nothing leaves the turn open. */
function fixture(reply: (prompt: string) => Message[] | undefined) {
  const processes: Array<{ options: Options; prompts: string[]; closed: boolean; interrupt: ReturnType<typeof vi.fn> }> = []
  const query = ({ prompt, options }: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => {
    const out: Message[] = []
    let wake: (() => void) | undefined
    const push = (...messages: Message[]) => { out.push(...messages); wake?.() }
    const process = { options, prompts: [] as string[], closed: false, interrupt: vi.fn(async () => push(text('stale'), result(true))) }
    processes.push(process)
    void (async () => {
      for await (const { message } of prompt) {
        process.prompts.push(String(message.content))
        push(...reply(String(message.content)) ?? [])
      }
    })()
    return {
      initializationResult: async () => ({}),
      interrupt: process.interrupt,
      close: () => { process.closed = true; wake?.() },
      async *[Symbol.asyncIterator]() {
        while (!process.closed) {
          const next = out.shift()
          if (next) yield next
          else await new Promise<void>((resolve) => { wake = resolve })
        }
      },
    }
  }
  const codex = vi.fn()
  const antigravity = vi.fn()
  const service = new EditorAutocompleteService({
    authorizeCwd: async (cwd) => cwd,
    getSettings: () => ({ editorAutocomplete: true, composerAutocomplete: true, editorAutocompleteModels: { codex: '', antigravity: '', claude: '' } }),
    getCodexClient: codex, getAntigravityClient: antigravity,
    getClaudeClient: (onEvent) => new ClaudeAutocompleteClient({ onEvent, resolve: () => '/bin/claude', loadSdk: async () => ({ query } as unknown as ClaudeSdk) }),
  })
  services.push(service)
  return { service, processes, codex, antigravity }
}

const base = { engine: 'claude-agent-sdk', cwd: '/repo' } as const
const code = (requestId: string, prefix = 'const x = ') => ({ ...base, requestId, path: 'a.ts', language: 'typescript', prefix, suffix: '' })
const draft = (requestId: string) => ({ ...base, requestId, draft: 'Please review' })

describe('Claude type-ahead', () => {
  it('suggests code and drafts with Haiku, without tools, settings, memory or another provider', async () => {
    const { service, processes, codex, antigravity } = fixture((prompt) => [text(prompt.startsWith('File:') ? '4' : ' the'), text(prompt.startsWith('File:') ? '2' : ' changes'), result()])
    expect(await service.complete(code('a'))).toEqual({ text: '42', engine: base.engine, model: 'claude/haiku' })
    expect(await service.completeComposer(draft('b'))).toEqual({ text: ' the changes', engine: base.engine, model: 'claude/haiku' })
    expect(await service.complete(code('c'))).toMatchObject({ text: '42' })
    expect(processes).toHaveLength(2)
    expect(processes[0].prompts).toHaveLength(2)
    expect(processes[0].options).toMatchObject({
      cwd: '/repo', model: 'haiku', tools: [], settingSources: [], strictMcpConfig: true, persistSession: false,
      thinking: { type: 'disabled' }, settings: { autoMemoryEnabled: false }, systemPrompt: expect.stringContaining('inline code autocomplete'),
    })
    expect(processes[1].options.systemPrompt).toContain('natural-language prompt type-ahead')
    expect(codex).not.toHaveBeenCalled()
    expect(antigravity).not.toHaveBeenCalled()
  })

  it('interrupts a superseded editor request and reuses the process', async () => {
    const { service, processes } = fixture((prompt) => prompt.includes('slow') ? undefined : [text('42'), result()])
    const first = service.complete(code('a', 'slow'))
    await vi.waitFor(() => expect(processes[0]?.prompts).toHaveLength(1))
    const second = service.complete(code('b'))
    expect(await first).toBeNull()
    expect(await second).toMatchObject({ text: '42' })
    expect(processes[0].interrupt).toHaveBeenCalledOnce()
    expect(processes).toHaveLength(1)
  })

  it('interrupts a cancelled composer draft and reuses the process without stale text', async () => {
    const { service, processes } = fixture((prompt) => prompt.includes('slow') ? [text('partial')] : [text(' the changes'), result()])
    const first = service.completeComposer({ ...draft('a'), draft: 'slow' })
    await vi.waitFor(() => expect(processes[0]?.prompts).toHaveLength(1))
    service.cancelComposer('a')
    expect(await first).toBeNull()
    expect(processes[0].interrupt).toHaveBeenCalledOnce()
    expect(await service.completeComposer(draft('b'))).toMatchObject({ text: ' the changes' })
    expect(processes).toHaveLength(1)
    expect(processes[0].prompts).toHaveLength(2)
    await service.dispose()
    expect(processes[0].closed).toBe(true)
  })

  it('drops a failed turn and starts a fresh process for the next one', async () => {
    let failed = false
    const { service, processes } = fixture(() => {
      if (failed) return [text('42'), result()]
      failed = true
      return [text('partial'), result(true)]
    })
    expect(await service.complete(code('a'))).toBeNull()
    expect(processes[0].closed).toBe(true)
    expect(await service.complete(code('b'))).toMatchObject({ text: '42' })
    expect(processes).toHaveLength(2)
  })

  it('lets an unused process go and closes the rest on dispose', async () => {
    vi.useFakeTimers()
    const { service, processes } = fixture(() => [text('42'), result()])
    await service.complete(code('a'))
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(processes[0].closed).toBe(true)
    expect(await service.complete(code('b'))).toMatchObject({ text: '42' })
    await service.dispose()
    expect(processes.every(({ closed }) => closed)).toBe(true)
  })
})

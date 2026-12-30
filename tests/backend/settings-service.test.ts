import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ session: { fromPartition: vi.fn(), defaultSession: {} } }))

import { SettingsService } from '../../apps/desktop/electron/main/settings-schedules'
import { JsonStateStore } from '../../apps/desktop/electron/main/store'

const dirs: string[] = []
function makeService(validateShell: (shell: unknown) => string = () => '/bin/zsh', onDidUpdate?: ConstructorParameters<typeof SettingsService>[3]) {
  const dir = mkdtempSync(join(tmpdir(), 'apex-settings-'))
  dirs.push(dir)
  return new SettingsService(new JsonStateStore(join(dir, 'state.json')), validateShell, undefined, onDidUpdate)
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

describe('SettingsService.update', () => {
  const shortcut = {
    id: 'one', name: 'ship', scope: 'project', projectPath: 'C:\\Dev\\pi-desktop\\', prompt: 'Ship it\n  now',
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  }

  it('round trips scoped shortcuts, recovers valid entries and defaults older profiles to empty', async () => {
    const service = makeService()
    const path = join(dirs.at(-1)!, 'state.json')
    expect(service.get().promptShortcuts).toEqual([])
    const global = { ...shortcut, scope: 'global', projectPath: undefined, id: 'two' }
    const expected = [{ ...shortcut, projectPath: 'c:/dev/pi-desktop' }, global]
    await service.update({ promptShortcuts: [shortcut, global] })
    expect(new JsonStateStore(path).getSettings().promptShortcuts).toEqual(expected)
    writeFileSync(path, JSON.stringify({ version: 4, settings: { promptShortcuts: [null, shortcut, shortcut, {}, global] } }))
    expect(new JsonStateStore(path).getSettings().promptShortcuts).toEqual(expected)
    writeFileSync(path, JSON.stringify({ version: 4, settings: {} }))
    expect(new JsonStateStore(path).getSettings().promptShortcuts).toEqual([])
  })

  it('rejects malformed or duplicate shortcut patches atomically at the settings IPC boundary', async () => {
    const service = makeService()
    await service.update({ promptShortcuts: [shortcut] })
    for (const field of [
      { name: '/ship' }, { name: '_ship' }, { name: 'A' }, { name: 'x'.repeat(41) },
      { id: '' }, { id: 'a\0b' }, { scope: 'other' }, { scope: 'global' },
      { projectPath: undefined }, { projectPath: ' ' }, { projectPath: '/work\0' },
      { prompt: '  ' }, { prompt: 'x\0' }, { prompt: 'x'.repeat(16_385) },
      { createdAt: 'unknown' }, { updatedAt: 2 },
    ]) {
      await expect(service.update({ promptShortcuts: [{ ...shortcut, ...field }] })).rejects.toThrow(/promptShortcuts/)
    }
    for (const value of [
      {}, null, [shortcut, null], [shortcut, { ...shortcut, id: 'new', projectPath: 'c:/dev/pi-desktop' }],
      [shortcut, { ...shortcut, name: 'another' }],
      Array.from({ length: 201 }, (_, i) => ({ ...shortcut, id: String(i), name: 'a' + i })),
    ]) {
      await expect(service.update({ promptShortcuts: value })).rejects.toThrow(/promptShortcuts/)
    }
    expect(service.get().promptShortcuts).toEqual([{ ...shortcut, projectPath: 'c:/dev/pi-desktop' }])
  })

  it('defaults format-on-save on for new and existing profiles and persists an explicit opt-out', async () => {
    const service = makeService()
    expect(service.get().editorFormatOnSave).toBe(true)
    await expect(service.update({ editorFormatOnSave: 'false' })).rejects.toThrow(/boolean/)
    await service.update({ editorFormatOnSave: false })
    const path = join(dirs.at(-1)!, 'state.json')
    expect(new JsonStateStore(path).getSettings().editorFormatOnSave).toBe(false)
    writeFileSync(path, JSON.stringify({ version: 4, settings: {} }))
    expect(new JsonStateStore(path).getSettings().editorFormatOnSave).toBe(true)
  })

  it('enables autocomplete by default and persists trimmed model overrides and opt-out', async () => {
    const service = makeService()
    expect(service.get()).toMatchObject({
      editorAutocomplete: true,
      composerAutocomplete: true,
      editorAutocompleteModels: { codex: 'codex/gpt-6.1-terra', antigravity: 'antigravity/gemini-helium', claude: 'claude/haiku' },
    })
    await service.update({
      editorAutocomplete: false,
      composerAutocomplete: false,
      editorAutocompleteModels: { codex: '  codex/custom ', antigravity: 'antigravity/custom ', claude: ' claude/sonnet' },
    })
    const path = join(dirs.at(-1)!, 'state.json')
    expect(new JsonStateStore(path).getSettings()).toMatchObject({
      editorAutocomplete: false,
      composerAutocomplete: false,
      editorAutocompleteModels: { codex: 'codex/custom', antigravity: 'antigravity/custom', claude: 'claude/sonnet' },
    })
    writeFileSync(path, JSON.stringify({ version: 4, settings: { editorAutocompleteModels: { codex: ' ', antigravity: ' custom ' } } }))
    expect(new JsonStateStore(path).getSettings()).toMatchObject({
      editorAutocomplete: true,
      composerAutocomplete: true,
      editorAutocompleteModels: { codex: 'codex/gpt-6.1-terra', antigravity: 'custom', claude: 'claude/haiku' },
    })
    for (const retired of ['antigravity/gemini-4-hydrogen', 'gemini-4-hydrogen']) {
      writeFileSync(path, JSON.stringify({ version: 4, settings: { editorAutocompleteModels: { codex: 'codex/gpt-6.1-terra', antigravity: retired, claude: 'claude/haiku' } } }))
      expect(new JsonStateStore(path).getSettings().editorAutocompleteModels.antigravity).toBe('antigravity/gemini-helium')
    }
  })

  it('rejects invalid autocomplete patches', async () => {
    const service = makeService()
    await expect(service.update({ composerAutocomplete: 'false' })).rejects.toThrow(/boolean/)
    await expect(service.update({ editorAutocomplete: 'false' })).rejects.toThrow(/boolean/)
    for (const models of [null, {}, { codex: 'x' }, { codex: 'x', antigravity: 'a' }, { codex: ' ', antigravity: 'a', claude: 'c' },
      { codex: 'x', antigravity: 'b'.repeat(257), claude: 'c' }, { codex: 'x', antigravity: 'b', claude: 'c', other: 'x' }]) {
      await expect(service.update({ editorAutocompleteModels: models })).rejects.toThrow()
    }
  })

  it('persists independent opt-ins for native prompt predictions', async () => {
    const service = makeService()
    expect(service.get().codexPromptPredictions).toBe(false)
    expect(service.get().antigravityPromptPredictions).toBe(false)
    await service.update({ codexPromptPredictions: true })
    expect(service.get().antigravityPromptPredictions).toBe(false)
    await service.update({ antigravityPromptPredictions: true })
    expect(new JsonStateStore(join(dirs.at(-1)!, 'state.json')).getSettings().codexPromptPredictions).toBe(true)
    expect(new JsonStateStore(join(dirs.at(-1)!, 'state.json')).getSettings().antigravityPromptPredictions).toBe(true)
  })

  it('applies every field of a full valid patch', async () => {
    const service = makeService()
    const next = await service.update({
      theme: 'dark',
      locale: 'zh-CN',
      interfaceFontScale: 105,
      projectSortMode: 'alphabetical',
      sidebarOpen: false,
      inspectorOpen: true,
      showFileChangesPopup: false,
      checkoutStrategy: 'branch',
      keepRunningInBackground: true,
      launchAtLogin: true,
      terminalOpen: true,
      defaultInspectorTab: 'changes',
      browserHome: 'https://example.test/',
      browserAskForDownloads: false,
      terminalShell: '/bin/zsh',
      reduceMotion: true,
      showReasoningSummaries: false,
      showToolCalls: false,
      messageEnterAction: 'steer',
      runtimePaths: { pi: '/opt/pi' },
      enabledHarnesses: ['pi'],
      telemetry: false,
      askUserEnabled: false,
      codexBackgroundCompaction: false,
      codexPromptPredictions: true,
      piDisabledProviders: ['openai', 'openai', 'google'],
      piDisabledModels: ['openai/gpt-5.6-codex'],
      lastSelectedModels: { pi: '' },
      activeHarness: 'pi',
      petEnabled: true,
      petId: 'codex/rocky',
      petSize: 65,
      voiceTranscriptionProvider: 'groq',
      voiceOpenAiLiveTranscriptionModel: 'gpt-realtime-whisper',
      voiceOpenAiTranscriptionModel: 'gpt-4o-mini-transcribe',
      voiceGroqTranscriptionModel: 'whisper-large-v3',
      voiceDeepgramTranscriptionModel: 'nova-3-general',
      voiceSelfHostedUrl: 'https://speech.example.test/v1',
      voiceSelfHostedModel: 'nvidia/parakeet-tdt-0.6b-v3',
      voiceLocalWhisperExecutable: '/opt/whisper-cli',
      voiceLocalWhisperModel: '/opt/ggml-model.bin',
      voiceRealtimeModel: 'gpt-realtime-2.1',
      voiceRealtimeVoice: 'cedar',
    })
    expect(next).toMatchObject({
      theme: 'dark', locale: 'zh-CN', interfaceFontScale: 105, projectSortMode: 'alphabetical', sidebarOpen: false, inspectorOpen: true, showFileChangesPopup: false, checkoutStrategy: 'branch', keepRunningInBackground: true, launchAtLogin: true, terminalOpen: true,
      defaultInspectorTab: 'changes', browserHome: 'https://example.test/',
      browserAskForDownloads: false, terminalShell: '/bin/zsh', reduceMotion: true,
      showReasoningSummaries: false, showToolCalls: false, messageEnterAction: 'steer',
      runtimePaths: { pi: '/opt/pi' }, enabledHarnesses: ['pi'],
      telemetry: false, askUserEnabled: false, codexBackgroundCompaction: false, codexPromptPredictions: true, piDisabledProviders: ['openai', 'google'],
      piDisabledModels: ['openai/gpt-5.6-codex'],
      lastSelectedModels: { pi: '' },
      activeHarness: 'pi', petEnabled: true, petId: 'codex/rocky', petSize: 65,
      voiceTranscriptionProvider: 'groq', voiceSelfHostedUrl: 'https://speech.example.test/v1', voiceSelfHostedModel: 'nvidia/parakeet-tdt-0.6b-v3', voiceRealtimeVoice: 'cedar',
    })
    expect(service.get()).toEqual(next)
  })

  it('persists namespaced model IDs for selection and disabling across restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'apex-settings-model-key-'))
    dirs.push(dir)
    const path = join(dir, 'state.json')
    const service = new SettingsService(new JsonStateStore(path), () => '/bin/zsh')
    const modelKey = 'cloudflare-workers-ai/@cf/deepseek-ai/deepseek-v4-flash-0731'
    const patch = { lastSelectedModels: { pi: modelKey }, piDisabledModels: [modelKey] }
    await expect(service.update(patch)).resolves.toMatchObject(patch)
    expect(new JsonStateStore(path).getSettings()).toMatchObject(patch)
  })

  it('merges concurrent partial harness settings and restores native selection on restart', async () => {
    const service = makeService()
    await Promise.all([
      service.update({ activeHarness: 'native', enabledHarnesses: ['native', 'native'], runtimePaths: { native: '/opt/agy' }, lastSelectedModels: { native: 'antigravity/neon' } }),
      service.update({ runtimePaths: { pi: '/opt/pi' }, lastSelectedModels: { pi: 'openai/gpt' } }),
    ])
    expect(new JsonStateStore(join(dirs.at(-1)!, 'state.json')).getSettings()).toMatchObject({
      activeHarness: 'native', enabledHarnesses: ['native'], runtimePaths: { pi: '/opt/pi', native: '/opt/agy' },
      lastSelectedModels: { pi: 'openai/gpt', native: 'antigravity/neon' },
    })
  })

  it('leaves unrelated settings untouched on a partial patch', async () => {
    const service = makeService()
    const before = service.get()
    const next = await service.update({ theme: 'light' })
    expect(next.theme).toBe('light')
    expect(next.sidebarOpen).toBe(before.sidebarOpen)
    expect(next.terminalShell).toBe(before.terminalShell)
  })

  it('rejects unknown keys, invalid enums, and malformed values without persisting', async () => {
    const service = makeService()
    const before = service.get()
    await expect(service.update({ nope: true })).rejects.toThrow(/not supported/)
    await expect(service.update('dark')).rejects.toThrow(/must be an object/)
    await expect(service.update({ theme: 'solarized' })).rejects.toThrow(/Invalid theme/)
    await expect(service.update({ locale: 'fr' })).rejects.toThrow(/Invalid locale/)
    await expect(service.update({ interfaceFontScale: 111 })).rejects.toThrow(/Invalid interface font scale/)
    await expect(service.update({ projectSortMode: 'invalid' })).rejects.toThrow(/Invalid project sort mode/)
    await expect(service.update({ defaultInspectorTab: 'tools' })).rejects.toThrow(/Invalid inspector tab/)
    await expect(service.update({ checkoutStrategy: 'folders' })).rejects.toThrow(/Invalid checkout strategy/)
    await expect(service.update({ messageEnterAction: 'send' })).rejects.toThrow(/Invalid message Enter action/)
    await expect(service.update({ runtimePaths: { pi: 'relative/pi' } })).rejects.toThrow(/must be absolute/)
    await expect(service.update({ runtimePaths: { pi: '/opt/pi', extra: '/tmp/evil' } })).rejects.toThrow(/not supported/)
    await expect(service.update({ enabledHarnesses: [] })).rejects.toThrow(/At least one harness/)
    await expect(service.update({ enabledHarnesses: ['codex'] })).rejects.toThrow(/is invalid/)
    await expect(service.update({ sidebarOpen: 'yes' })).rejects.toThrow(/must be a boolean/)
    await expect(service.update({ keepRunningInBackground: 'yes' })).rejects.toThrow(/must be a boolean/)
    await expect(service.update({ launchAtLogin: 1 })).rejects.toThrow(/must be a boolean/)
    await expect(service.update({ askUserEnabled: 'yes' })).rejects.toThrow(/must be a boolean/)
    await expect(service.update({ codexBackgroundCompaction: 'false' })).rejects.toThrow(/must be a boolean/)
    await expect(service.update({ codexPromptPredictions: 'true' })).rejects.toThrow(/must be a boolean/)
    await expect(service.update({ antigravityPromptPredictions: 'true' })).rejects.toThrow(/must be a boolean/)
    await expect(service.update({ browserHome: 'javascript:alert(1)' })).rejects.toThrow(/scheme/)
    await expect(service.update({ piDisabledModels: ['../evil'] })).rejects.toThrow(/model key/)
    await expect(service.update({ piDisabledModels: Array.from({ length: 5_001 }, () => 'openai/gpt') })).rejects.toThrow(/bounded/)
    await expect(service.update({ piDisabledModels: ['missing-slash'] })).rejects.toThrow(/model key/)
    await expect(service.update({ piDisabledProviders: ['../evil'] })).rejects.toThrow(/provider ID/)
    await expect(service.update({ piDisabledProviders: Array.from({ length: 257 }, () => 'p') })).rejects.toThrow(/bounded/)
    await expect(service.update({ piDisabledModels: ['provider/model with spaces'] })).rejects.toThrow(/model key/)
    await expect(service.update({ lastSelectedModels: { pi: 'missing-slash' } })).rejects.toThrow(/model key/)
    await expect(service.update({ lastSelectedModels: { pi: '', hostile: 'openai/gpt' } })).rejects.toThrow(/not supported/)
    await expect(service.update({ activeHarness: 'codex' })).rejects.toThrow(/Invalid harness/)
    await expect(service.update({ petId: '../escape' })).rejects.toThrow(/Invalid pet id/)
    await expect(service.update({ petSize: 49 })).rejects.toThrow(/integer from 50 to 125/)
    await expect(service.update({ voiceTranscriptionProvider: 'carrier-pigeon' })).rejects.toThrow(/Invalid voice transcription provider/)
    await expect(service.update({ voiceRealtimeModel: '../bad model' })).rejects.toThrow(/not valid/)
    await expect(service.update({ voiceSelfHostedUrl: 'ftp://speech.example.test' })).rejects.toThrow(/scheme/)
    await expect(service.update({ voiceSelfHostedUrl: 'http://8.8.8.8:9000' })).rejects.toThrow(/use HTTPS for public hosts/)
    await expect(service.update({ voiceSelfHostedUrl: 'https://user:secret@speech.example.test' })).rejects.toThrow(/credentials/)
    await expect(service.update({ voiceSelfHostedUrl: 'https://speech.example.test/#secret' })).rejects.toThrow(/query or fragment/)
    await expect(service.update({ voiceSelfHostedModel: '../bad model' })).rejects.toThrow(/not valid/)
    expect(service.get()).toEqual(before)
  })

  it('accepts project sort modes', async () => {
    const service = makeService()
    await expect(service.update({ projectSortMode: 'alphabetical' })).resolves.toMatchObject({ projectSortMode: 'alphabetical' })
  })

  it('accepts loopback HTTP and remote HTTPS self-hosted transcription servers', async () => {
    const service = makeService()
    await expect(service.update({ voiceTranscriptionProvider: 'self-hosted', voiceSelfHostedUrl: 'http://127.0.0.1:9000', voiceSelfHostedModel: 'mlx-community/whisper-large-v3' })).resolves.toMatchObject({
      voiceTranscriptionProvider: 'self-hosted',
      voiceSelfHostedUrl: 'http://127.0.0.1:9000/',
      voiceSelfHostedModel: 'mlx-community/whisper-large-v3',
    })
    await expect(service.update({ voiceSelfHostedUrl: 'https://speech.example.test/v1' })).resolves.toMatchObject({ voiceSelfHostedUrl: 'https://speech.example.test/v1' })
  })

  it('accepts the pi harness and dedupes piDisabledProviders', async () => {
    const service = makeService()
    const next = await service.update({ activeHarness: 'pi', piDisabledProviders: ['openai', 'openai', 'anthropic'] })
    expect(next.activeHarness).toBe('pi')
    expect(next.piDisabledProviders).toEqual(['openai', 'anthropic'])
  })

  it('routes terminalShell through the injected shell validator', async () => {
    const validateShell = vi.fn(() => '/bin/bash')
    const service = makeService(validateShell)
    const next = await service.update({ terminalShell: '/bin/bash' })
    expect(validateShell).toHaveBeenCalledWith('/bin/bash')
    expect(next.terminalShell).toBe('/bin/bash')
    validateShell.mockImplementation(() => { throw new TypeError('shell is not allowed') })
    await expect(service.update({ terminalShell: '/tmp/evil' })).rejects.toThrow(/not allowed/)
  })

  it('reports the persisted previous and next settings to lifecycle integrations', async () => {
    const onDidUpdate = vi.fn()
    const service = makeService(undefined, onDidUpdate)
    const before = service.get()
    const next = await service.update({ keepRunningInBackground: true })
    expect(onDidUpdate).toHaveBeenCalledWith(before, next)
    expect(next.keepRunningInBackground).toBe(true)
  })
})

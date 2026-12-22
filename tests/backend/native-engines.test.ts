import { describe, expect, it } from 'vitest'
import { engineStatus } from '../../apps/desktop/electron/main/native-harnesses/engine-driver'
import { parseNativeSessionFile, toNativeSessionFile } from '../../apps/desktop/electron/main/native-harnesses/session-store'
import {
  DEFAULT_NATIVE_ENGINE,
  NATIVE_ENGINES,
  NATIVE_PROVIDER_IDS,
  firstNativeEngine,
  nativeEngineForModelKey,
  nativeEngineForProvider,
  nativeEngineForRuntimeId,
  nativeEngineForSessionFile,
  reconcileNativeEngines,
  resolveEngineModel,
} from '../../packages/core/src/native-engines'
import { NATIVE_EXTERNAL_ENGINE_IDS } from '../../packages/core/src/types/api'

describe('native engine table', () => {
  it('gives every engine a distinct provider that round-trips through each ID format', () => {
    expect(new Set(NATIVE_PROVIDER_IDS).size).toBe(NATIVE_EXTERNAL_ENGINE_IDS.length)
    for (const engine of NATIVE_EXTERNAL_ENGINE_IDS) {
      const { provider } = NATIVE_ENGINES[engine]
      expect(nativeEngineForProvider(provider)).toBe(engine)
      expect(nativeEngineForModelKey(`${provider}/model`)).toBe(engine)
      expect(nativeEngineForRuntimeId(`${provider}:thread`)).toBe(engine)
      const file = toNativeSessionFile(engine, 'a/b')
      expect(nativeEngineForSessionFile(file)).toBe(engine)
      expect(parseNativeSessionFile(file)).toEqual({ engine, nativeSessionId: 'a/b' })
    }
  })

  it('keeps the persisted and public IDs of the shipped engines', () => {
    expect(NATIVE_EXTERNAL_ENGINE_IDS.map((engine) => [engine, NATIVE_ENGINES[engine].provider])).toEqual([
      ['codex-app-server', 'codex'],
      ['antigravity-acp', 'antigravity'],
      ['claude-agent-sdk', 'claude'],
    ])
    expect(DEFAULT_NATIVE_ENGINE).toBe('codex-app-server')
  })

  it('never guesses an engine for unknown IDs', () => {
    for (const value of [undefined, null, '', 'codex', 'openai/gpt-6.3-astra', 'cursor/auto', 'cursor:1', 'native://cursor/1', 'toString/x']) {
      expect(nativeEngineForModelKey(value)).toBeUndefined()
      expect(nativeEngineForRuntimeId(value)).toBeUndefined()
      expect(nativeEngineForSessionFile(value)).toBeUndefined()
      expect(parseNativeSessionFile(value)).toBeNull()
    }
    expect(nativeEngineForProvider('openai')).toBeUndefined()
    expect(nativeEngineForProvider(undefined)).toBeUndefined()
  })

  it('respects hint order even when Codex comes first and skips missing or Pi hints', () => {
    expect(firstNativeEngine('codex-app-server', 'claude-agent-sdk')).toBe('codex-app-server')
    expect(firstNativeEngine('claude-agent-sdk', 'codex-app-server')).toBe('claude-agent-sdk')
    expect(firstNativeEngine(undefined, 'pi', 'antigravity-acp')).toBe('antigravity-acp')
    expect(firstNativeEngine('pi', undefined)).toBeUndefined()
  })

  it('prefers a specific engine over the default when hints disagree', () => {
    expect(reconcileNativeEngines('codex-app-server', 'antigravity-acp')).toBe('antigravity-acp')
    expect(reconcileNativeEngines('antigravity-acp', 'codex-app-server')).toBe('antigravity-acp')
    expect(reconcileNativeEngines('pi', 'codex-app-server')).toBe('codex-app-server')
    expect(reconcileNativeEngines('pi', undefined)).toBeUndefined()
  })

  it.each([
    ['codex-app-server', undefined, 'gpt-6.3-astra'],
    ['codex-app-server', ' codex/custom ', 'custom'],
    ['codex-app-server', 'OpenAI/whatever', 'whatever'],
    ['codex-app-server', 'o3-pro', 'o3-pro'],
    ['codex-app-server', 'vendor/My-Codex', 'My-Codex'],
    ['codex-app-server', 'antigravity/gemini-helium', 'gpt-6.3-astra'],
    ['codex-app-server', '/gpt-6', 'gpt-6.3-astra'],
    ['antigravity-acp', '  ', 'gemini-4-neon'],
    ['antigravity-acp', 'google/other', 'other'],
    ['antigravity-acp', 'agy-acp/x', 'x'],
    ['antigravity-acp', 'vendor/Gemini-Helium', 'Gemini-Helium'],
    ['antigravity-acp', 'codex/gpt-6.1-terra', 'gemini-4-neon'],
  ] as const)('maps %s model %s to %s', (engine, model, expected) => {
    expect(resolveEngineModel(engine, model)).toBe(expected)
  })

  it('reports an engine without a driver as unavailable', () => {
    expect(engineStatus('antigravity-acp')).toEqual({
      id: 'antigravity-acp', label: 'Antigravity ACP', defaultModel: 'gemini-4-neon', available: false,
      executablePath: null, daemonState: 'idle', activeThreads: 0, lastError: null,
    })
  })
})

import { nativeEngineDescriptor, nativeEngineForModelKey, nativeEngineForSessionFile } from 'apex-core/native-engines'
import type { AppSettings, NativeEngineId, NativeExternalEngineId } from '@/types/api'

export type ResolvedEngineId = NativeEngineId

const normalize = (value?: string | null) => value?.trim().toLowerCase()

export function engineForModelKey(modelKey?: string | null): ResolvedEngineId {
  return nativeEngineForModelKey(normalize(modelKey)) ?? 'pi'
}

export function engineForSessionFile(sessionFile?: string | null): ResolvedEngineId | undefined {
  return nativeEngineForSessionFile(normalize(sessionFile))
}

export function isNativeModelKey(modelKey?: string | null): boolean {
  return engineForModelKey(modelKey) !== 'pi'
}

export function nativeEngineLabel(modelKey?: string | null) {
  const engine = engineForModelKey(modelKey)
  return engine === 'pi' ? null : nativeEngineDescriptor(engine).name
}

/** The setting that turns on prompt predictions for each engine. */
export const PROMPT_PREDICTION_SETTINGS = {
  'codex-app-server': 'codexPromptPredictions',
  'antigravity-acp': 'antigravityPromptPredictions',
  'claude-agent-sdk': 'claudePromptPredictions',
} as const satisfies Record<NativeExternalEngineId, keyof AppSettings>

export type ResolvedEngineId = 'pi' | 'codex-app-server' | 'antigravity-acp'

export function engineForModelKey(modelKey?: string | null): ResolvedEngineId {
  const normalized = modelKey?.trim().toLowerCase() ?? ''
  if (normalized.startsWith('codex/')) return 'codex-app-server'
  if (normalized.startsWith('antigravity/')) return 'antigravity-acp'
  return 'pi'
}

export function engineForSessionFile(sessionFile?: string | null): ResolvedEngineId | undefined {
  const normalized = sessionFile?.trim().toLowerCase() ?? ''
  if (normalized.startsWith('native://codex/')) return 'codex-app-server'
  if (normalized.startsWith('native://antigravity/')) return 'antigravity-acp'
  return undefined
}

export function isNativeModelKey(modelKey?: string | null): boolean {
  return engineForModelKey(modelKey) !== 'pi'
}

export function nativeEngineLabel(modelKey?: string | null): 'Codex' | 'Antigravity' | null {
  const engine = engineForModelKey(modelKey)
  if (engine === 'codex-app-server') return 'Codex'
  if (engine === 'antigravity-acp') return 'Antigravity'
  return null
}

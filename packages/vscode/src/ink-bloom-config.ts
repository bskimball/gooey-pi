import * as vscode from 'vscode'
import type { InkBloomConfig } from './protocol'

export const DEFAULT_INK_BLOOM: InkBloomConfig = {
  enabled: true,
  intensity: 80,
}

export function normalizeInkBloomConfig(raw?: Partial<InkBloomConfig>): InkBloomConfig {
  const enabled = typeof raw?.enabled === 'boolean' ? raw.enabled : DEFAULT_INK_BLOOM.enabled
  const rawIntensity = raw?.intensity
  const intensity = typeof rawIntensity === 'number' && Number.isFinite(rawIntensity)
    ? Math.max(0, Math.min(100, rawIntensity))
    : DEFAULT_INK_BLOOM.intensity
  return { enabled, intensity }
}

export function readInkBloomConfig(config = vscode.workspace.getConfiguration('apex')): InkBloomConfig {
  return normalizeInkBloomConfig({
    enabled: config.get<boolean>('inkBloom.enabled', DEFAULT_INK_BLOOM.enabled),
    intensity: config.get<number>('inkBloom.intensity', DEFAULT_INK_BLOOM.intensity),
  })
}

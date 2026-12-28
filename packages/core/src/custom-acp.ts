import type { CustomAcpProvider } from './types/api'

export const CUSTOM_ACP_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,31}$/
const reserved = new Set(['pi', 'codex', 'antigravity', 'claude', 'native'])

export function isCustomAcpId(id: string) {
  return CUSTOM_ACP_ID_PATTERN.test(id) && !reserved.has(id)
}

export const CUSTOM_ACP_PRESETS: readonly CustomAcpProvider[] = [
  { id: 'opencode', name: 'OpenCode', command: 'opencode', args: ['acp'], enabled: true },
  { id: 'gemini', name: 'Gemini CLI', command: 'gemini', args: ['--acp'], enabled: true },
  { id: 'kiro', name: 'Kiro', command: 'kiro-cli', args: ['acp'], enabled: true },
  { id: 'goose', name: 'Goose', command: 'goose', args: ['acp'], enabled: true },
  { id: '', name: 'Custom', command: '', args: [], enabled: true },
]

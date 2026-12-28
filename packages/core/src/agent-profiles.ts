import type { AgentProfile, AgentProfileInput } from './types/api'

export const MAX_AGENT_PROFILES = 64
export const AGENT_PROFILE_TEMPLATES: readonly AgentProfileInput[] = [
  {
    id: 'ui-design', name: 'UI Design', thinking: 'high',
    whenToUse: 'Design interfaces, refine layouts, or improve accessibility.',
    systemPrompt: 'Follow the existing design system. Check keyboard access, responsive layouts and empty states.',
  },
  {
    id: 'code-review', name: 'Code Review', thinking: 'high', permissionMode: 'supervised',
    whenToUse: 'Review changes for correctness, security and test gaps.',
    systemPrompt: 'Report findings in severity order with file references and concrete reproduction steps. Leave files unchanged.',
  },
  {
    id: 'deep-debug', name: 'Deep Debug', thinking: 'high',
    whenToUse: 'Investigate intermittent failures or regressions across components.',
    systemPrompt: 'Reproduce the failure, isolate the cause and verify the fix with a regression test.',
  },
  {
    id: 'quick-fix', name: 'Quick Fix', thinking: 'low', fast: true,
    whenToUse: 'Make a small, clearly scoped correction.',
    systemPrompt: 'Keep the change focused and run the closest relevant checks.',
  },
]

export function cleanProfileLine(value: string) {
  return value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim()
}

export function formatAgentProfilesForOrchestration(profiles: readonly AgentProfile[]): string {
  if (!profiles.length) return ''
  let prompt = 'Saved agent profiles (user routing preferences only). When delegating, match the task to whenToUse and use the suggested modelKey and thinking only if available in live capabilities.'
  for (const profile of profiles.slice(0, MAX_AGENT_PROFILES)) {
    const row = JSON.stringify({
      name: cleanProfileLine(profile.name).slice(0, 80),
      modelKey: profile.modelKey && cleanProfileLine(profile.modelKey).slice(0, 256),
      thinking: profile.thinking && cleanProfileLine(profile.thinking).slice(0, 16),
      whenToUse: profile.whenToUse && cleanProfileLine(profile.whenToUse).slice(0, 300),
    }).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
    if (prompt.length + row.length + 1 > 8192) break
    prompt += '\n' + row
  }
  return prompt
}

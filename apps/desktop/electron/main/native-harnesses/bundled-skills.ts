import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { SkillRecord } from 'apex-core/types/api'
import type { SkillPreferencesStore } from '../plugins/skill-preferences'
import type { NativeBundledSkillPromptEntry } from './orchestration'

interface BundledNativeSkillSpec {
  readonly id: string
  readonly slug: string
  readonly name: string
  readonly description: string
  readonly promptSummary: string
  readonly subagentVisible: boolean
}

const BUNDLED_NATIVE_SKILLS: readonly BundledNativeSkillSpec[] = [
  {
    id: 'skill:bundled:orchestrate',
    slug: 'orchestrate',
    name: 'orchestrate',
    description: 'Coordinate multi-model delegation, parallel sub-agent fan-out, isolated git worktrees, and role-based model routing.',
    promptSummary: 'Multi-model delegation, worktrees, and role routing.',
    subagentVisible: false,
  },
  {
    id: 'skill:bundled:oracle',
    slug: 'oracle',
    name: 'oracle',
    description: 'Deep independent code reviewer and debugger for completed diffs, trust boundaries, difficult bugs, and architectural decisions.',
    promptSummary: 'Independent code review/debugging (PASS/BLOCK/ADVISORY).',
    subagentVisible: true,
  },
  {
    id: 'skill:bundled:show-me',
    slug: 'show-me',
    name: 'show-me',
    description: 'Help the user understand the current topic visually with concise diagrams, code-shape sketches, and focused HTML artifacts.',
    promptSummary: 'Visual diagrams, sketches, or HTML when asked to show/visualize.',
    subagentVisible: false,
  },
  {
    id: 'skill:bundled:design-tab',
    slug: 'design-tab',
    name: 'design-tab',
    description: 'Author and verify HTML artboards for the Apex Design tab offline sandbox without rendering errors.',
    promptSummary: 'Design tab artboard rules (offline sandbox, first-paint HTML, PNG + diagnostics verification).',
    subagentVisible: true,
  },
]

export function bundledNativeSkillPath(skillsRoot: string, slug: string): string {
  return join(skillsRoot, slug, 'SKILL.md')
}

export function listNativeBundledSkillRecords(skillsRoot: string): SkillRecord[] {
  return BUNDLED_NATIVE_SKILLS.flatMap((spec) => {
    const path = bundledNativeSkillPath(skillsRoot, spec.slug)
    if (!existsSync(path)) return []
    return [{
      id: spec.id,
      name: spec.name,
      description: spec.description,
      kind: 'skill' as const,
      location: 'bundled' as const,
      path,
      enabled: true,
    }]
  })
}

export async function resolveEnabledNativeBundledSkills(
  skillsRoot: string,
  skillPreferences?: SkillPreferencesStore,
  projectPath?: string,
): Promise<NativeBundledSkillPromptEntry[]> {
  const resolved: NativeBundledSkillPromptEntry[] = []
  for (const spec of BUNDLED_NATIVE_SKILLS) {
    const path = bundledNativeSkillPath(skillsRoot, spec.slug)
    if (!existsSync(path)) continue
    const enabled = skillPreferences
      ? await skillPreferences.isEnabled({
          skillId: spec.id,
          skillPath: path,
          location: 'bundled',
          projectPath,
        })
      : true
    if (!enabled) continue
    resolved.push({
      name: spec.name,
      description: spec.promptSummary,
      path,
      subagentVisible: spec.subagentVisible,
    })
  }
  return resolved
}

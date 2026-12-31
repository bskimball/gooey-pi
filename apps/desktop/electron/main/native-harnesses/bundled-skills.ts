import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as Schema from 'effect/Schema'
import { load } from 'js-yaml'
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
    promptSummary: 'Multi-model delegation, worktrees, role routing.',
    subagentVisible: false,
  },
  {
    id: 'skill:bundled:oracle',
    slug: 'oracle',
    name: 'oracle',
    description: 'Deep independent code reviewer and debugger for completed diffs, trust boundaries, difficult bugs, and architectural decisions.',
    promptSummary: 'Code review/debugging (PASS/BLOCK/ADVISORY).',
    subagentVisible: true,
  },
  {
    id: 'skill:bundled:show-me',
    slug: 'show-me',
    name: 'show-me',
    description: 'Help the user understand the current topic visually with concise diagrams, code-shape sketches, and focused HTML artifacts.',
    promptSummary: 'Visual diagrams, sketches, or HTML.',
    subagentVisible: false,
  },
  {
    id: 'skill:bundled:design-tab',
    slug: 'design-tab',
    name: 'design-tab',
    description: 'Author and verify HTML artboards for the Apex Design tab offline sandbox without rendering errors.',
    promptSummary: 'Design tab artboards (offline HTML, PNG + diagnostics).',
    subagentVisible: true,
  },
  {
    id: 'skill:bundled:harness-doctor',
    slug: 'harness-doctor',
    name: 'harness-doctor',
    description: 'Audit recent Apex sessions, run receipts, and logs for recurring errors, latency bottlenecks, and harness rough edges, then propose small high-leverage fixes or skill updates.',
    promptSummary: 'Audit recent sessions/logs for harness friction.',
    subagentVisible: false,
  },
]

// Pi-only bundled skills stay out of native harness discovery because native harnesses
// already receive dedicated MCP tools for browser, schedules, and computer use.
const PI_ONLY_BUNDLED_SKILLS: ReadonlySet<string> = new Set([
  'apex-browser',
  'apex-schedules',
  'gooeypi-computer-use',
  'gui-automation',
])

export function bundledNativeSkillPath(skillsRoot: string, slug: string): string {
  return join(skillsRoot, slug, 'SKILL.md')
}

const decodeMetadata = Schema.decodeUnknownSync(Schema.Struct({
  name: Schema.NonEmptyString,
  description: Schema.NonEmptyString,
}))

function bundledSkillSpecs(skillsRoot: string): readonly BundledNativeSkillSpec[] {
  let slugs: string[]
  try {
    slugs = readdirSync(skillsRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
      .sort()
  } catch {
    return BUNDLED_NATIVE_SKILLS
  }
  const specs = [...BUNDLED_NATIVE_SKILLS]
  for (const slug of slugs) {
    if (PI_ONLY_BUNDLED_SKILLS.has(slug) || BUNDLED_NATIVE_SKILLS.some(spec => spec.slug === slug)) continue
    try {
      const content = readFileSync(bundledNativeSkillPath(skillsRoot, slug), 'utf8')
      const header = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(content)
      if (!header) continue
      const metadata = decodeMetadata(load(header[1]))
      const name = metadata.name.trim()
      const description = metadata.description.trim()
      if (!name || !description || specs.some(spec => spec.name === name)) continue
      specs.push({
        id: `skill:bundled:${slug}`,
        slug,
        name,
        description,
        promptSummary: description,
        subagentVisible: false,
      })
    } catch {
      // A skill may be malformed or still being written during a reload.
      continue
    }
  }
  return specs
}

export function listNativeBundledSkillRecords(skillsRoot: string): SkillRecord[] {
  return bundledSkillSpecs(skillsRoot).flatMap((spec) => {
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
  for (const spec of bundledSkillSpecs(skillsRoot)) {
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

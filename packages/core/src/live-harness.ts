import * as Schema from 'effect/Schema'

export const LiveHarnessChangeKind = Schema.Literals(['clean', 'assets', 'ui', 'main'])
export type LiveHarnessChangeKind = typeof LiveHarnessChangeKind.Type

export const LiveHarnessPhase = Schema.Literals(['idle', 'checking', 'applyingUi', 'rebuildingRestart', 'reloadingSkills', 'error'])
export type LiveHarnessPhase = typeof LiveHarnessPhase.Type

export const LiveHarnessRollbackNotice = Schema.Struct({
  rolledBack: Schema.Boolean,
  reason: Schema.Literals(['build-failed', 'early-crash']),
  at: Schema.String,
  exitCode: Schema.optional(Schema.Number),
  detail: Schema.optional(Schema.String),
})
export type LiveHarnessRollbackNotice = typeof LiveHarnessRollbackNotice.Type

const changedFiles = Schema.mutable(Schema.Array(Schema.String))

export const LiveHarnessStatus = Schema.Struct({
  enabled: Schema.Boolean,
  supervised: Schema.Boolean,
  isPreviewClone: Schema.Boolean,
  checkoutRoot: Schema.optional(Schema.String),
  buildId: Schema.optional(Schema.String),
  gitHead: Schema.optional(Schema.String),
  changeKind: LiveHarnessChangeKind,
  changedFiles,
  phase: LiveHarnessPhase,
  lastAppliedAt: Schema.optional(Schema.String),
  lastSkillsReloadedAt: Schema.optional(Schema.String),
  resumeSessionId: Schema.optional(Schema.String),
  lastError: Schema.optional(Schema.String),
  rollbackNotice: Schema.optional(LiveHarnessRollbackNotice),
  logPath: Schema.optional(Schema.String),
})
export type LiveHarnessStatus = typeof LiveHarnessStatus.Type

export const LiveHarnessApplyResult = Schema.Struct({
  ok: Schema.Boolean,
  action: Schema.Literals(['none', 'reloaded-skills', 'reloaded-ui', 'restarting', 'restart-required']),
  changedFiles,
  message: Schema.String,
  detail: Schema.optional(Schema.String),
})
export type LiveHarnessApplyResult = typeof LiveHarnessApplyResult.Type

export const LiveHarnessReloadSkillsResult = Schema.Struct({
  ok: Schema.Boolean,
  reloadedAt: Schema.String,
  skillCount: Schema.Number,
  message: Schema.String,
})
export type LiveHarnessReloadSkillsResult = typeof LiveHarnessReloadSkillsResult.Type

export {
  LiveHarnessChangeKind as LiveHarnessChangeKindSchema,
  LiveHarnessPhase as LiveHarnessPhaseSchema,
  LiveHarnessRollbackNotice as LiveHarnessRollbackNoticeSchema,
  LiveHarnessStatus as LiveHarnessStatusSchema,
  LiveHarnessApplyResult as LiveHarnessApplyResultSchema,
  LiveHarnessReloadSkillsResult as LiveHarnessReloadSkillsResultSchema,
}

export function classifyCheckoutChanges(files: readonly string[]): LiveHarnessChangeKind {
  let kind: LiveHarnessChangeKind = 'clean'
  for (const raw of files) {
    const file = raw
      .trim()
      .replaceAll('\\', '/')
      .replace(/^(?:\?\?\s+)?(?:\.\/)?/, '')
    if (!file || /^(?:\.apex|tmp|release|out|docs|tests)\//.test(file)) continue
    if (/\.md$/i.test(file) && !file.startsWith('apps/desktop/assets/skills/')) continue
    if (
      file.startsWith('apps/desktop/electron/') ||
      file.startsWith('packages/core/') ||
      file.startsWith('apps/desktop/assets/extensions/') ||
      file.startsWith('apps/desktop/assets/pets/') ||
      file === 'electron.vite.config.ts' ||
      file === 'package.json' ||
      file === 'scripts/build-browser-agent.mjs'
    )
      return 'main'
    if (file.startsWith('apps/desktop/src/') || file.startsWith('packages/ui/') || file === 'apps/desktop/index.html') {
      kind = 'ui'
    } else if (kind === 'clean' && file.startsWith('apps/desktop/assets/skills/')) {
      kind = 'assets'
    }
  }
  return kind
}

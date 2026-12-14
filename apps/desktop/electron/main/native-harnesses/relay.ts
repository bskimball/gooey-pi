import * as S from 'effect/Schema'
import type { GitDiff, GitStatus, NativeEngineId, NativeExternalEngineId, NativeRelayRequest } from 'apex-core/types/api'

const MAX_RELAY_DIFF_CHARS = 24_000
const MAX_RELAY_FILES = 32
const MAX_DIFF_FILES_TO_INLINE = 6
const MAX_PER_FILE_DIFF_CHARS = 4_000

export const NativeRelayRequestSchema = S.Struct({
  cwd: S.NonEmptyString,
  targetEngine: S.Literals(['codex-app-server', 'antigravity-acp']),
  model: S.optional(S.NonEmptyString),
  thinking: S.optional(S.NonEmptyString),
  fast: S.optional(S.Boolean),
  goal: S.NonEmptyString,
  summary: S.optional(S.String),
  sourceEngine: S.optional(S.Literals(['pi', 'codex-app-server', 'antigravity-acp'])),
  includeGitDiff: S.optional(S.Boolean),
})

export function decodeNativeRelayRequest(raw: unknown): NativeRelayRequest {
  return S.decodeUnknownSync(NativeRelayRequestSchema)(raw)
}

export interface RelayGitReader {
  status(cwd: string): Promise<GitStatus>
  diff(cwd: string, path: string, staged: boolean): Promise<GitDiff>
}

export interface BuiltRelayPacket {
  prompt: string
  packetBytes: number
  changedFiles: number
}

function engineLabel(engine?: NativeEngineId): string {
  if (engine === 'codex-app-server') return 'Codex App-Server (gpt-6.3-astra)'
  if (engine === 'antigravity-acp') return 'Antigravity ACP (gemini-4-neon)'
  return 'Pi'
}

function trimBounded(text: string, limit: number): string {
  if (text.length <= limit) return text
  return `${text.slice(0, Math.max(0, limit - 24))}\n... [truncated]`
}

/**
 * Builds a compact, high-signal cross-harness relay packet instead of replaying
 * incompatible tool transcripts across providers. Carries workspace branch,
 * changed file list, bounded unified diffs, and the user's goal.
 */
export async function buildRelayPacket(
  request: NativeRelayRequest,
  git?: RelayGitReader,
): Promise<BuiltRelayPacket> {
  const sections: string[] = [
    `# Cross-Harness Relay (${engineLabel(request.sourceEngine)} -> ${engineLabel(request.targetEngine)})`,
    '',
    '## Goal',
    request.goal.trim(),
  ]

  if (request.summary?.trim()) {
    sections.push('', '## Prior Progress Summary', trimBounded(request.summary.trim(), 8_000))
  }

  let changedFiles = 0
  if (git && request.includeGitDiff !== false) {
    try {
      const status = await git.status(request.cwd)
      if (status.error) sections.push('', '## Workspace Snapshot', `Git status unavailable: ${status.error.slice(0, 300)}`)
      else if (status.isRepo) {
        const files = status.files.slice(0, MAX_RELAY_FILES)
        changedFiles = status.files.length
        const branchLine = status.branch ? `Branch: \`${status.branch}\`` : 'Branch: (detached)'
        sections.push('', '## Workspace Snapshot', branchLine)
        if (files.length > 0) {
          sections.push(
            'Changed files:',
            ...files.map((file) => `- \`${file.path}\` (${file.status}${file.staged ? ', staged' : ''}, +${file.additions}/-${file.deletions})`),
          )
          if (status.files.length > files.length) {
            sections.push(`- ... and ${status.files.length - files.length} more files`)
          }

          let diffBudget = MAX_RELAY_DIFF_CHARS
          const diffSnippets: string[] = []
          for (const file of files.slice(0, MAX_DIFF_FILES_TO_INLINE)) {
            if (diffBudget <= 512) break
            try {
              const diff = await git.diff(request.cwd, file.path, file.staged)
              const patch = diff.text.trim()
              if (!patch) continue
              const bounded = trimBounded(patch, Math.min(MAX_PER_FILE_DIFF_CHARS, diffBudget))
              diffSnippets.push(`### ${file.path}\n\`\`\`diff\n${bounded}\n\`\`\``)
              diffBudget -= bounded.length
            } catch {
              /* Skip binary or unreadable diffs cleanly. */
            }
          }
          if (diffSnippets.length > 0) {
            sections.push('', '## Bounded Workspace Diff', ...diffSnippets)
          }
        } else {
          sections.push('Working tree is clean.')
        }
      }
    } catch {
      sections.push('', 'Git status unavailable.')
    }
  }

  sections.push(
    '',
    'Continue directly from this workspace state using your native tools. Verify any assumptions against the live files on disk.',
  )

  const prompt = sections.join('\n')
  return {
    prompt,
    packetBytes: Buffer.byteLength(prompt, 'utf8'),
    changedFiles,
  }
}

export function defaultModelForEngine(engine: NativeExternalEngineId): string {
  return engine === 'codex-app-server' ? 'gpt-6.3-astra' : 'gemini-4-neon'
}

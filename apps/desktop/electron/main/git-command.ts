import { restrictedGitEnvironment, runProcess, type ProcessResult } from './process-utils'
import { errorMessage, stripAnsi } from 'apex-core/validation'

export interface Numstat { additions: number; deletions: number }
export interface ParsedNumstat { values: Map<string, Numstat>; truncated: boolean }

export const GIT_STATUS_ENTRY_LIMIT = 1_000
export const GIT_DIFF_LINE_LIMIT = 5_000
export const GIT_STATUS_OUTPUT_LIMIT = 4 * 1024 * 1024
export const GIT_CONFIG_OUTPUT_LIMIT = 512 * 1024
export const GIT_DIFF_OUTPUT_LIMIT = 2 * 1024 * 1024
export const GIT_ERROR_LIMIT = 2_000
export const GIT_IDENTITY_VALUE_LIMIT = 320
export const GIT_WORKTREE_OUTPUT_LIMIT = 1024 * 1024
export const GIT_WORKTREE_LIMIT = 1_000
export const GIT_BRANCH_OUTPUT_LIMIT = 1024 * 1024
export const GIT_BRANCH_LIMIT = 1_000
const EMPTY_CONFIG_PATH = process.platform === 'win32' ? 'NUL' : '/dev/null'
const BASE_GIT_CONFIG = [
  'core.fsmonitor=false',
  `core.hooksPath=${EMPTY_CONFIG_PATH}`,
  'diff.external=',
  'commit.gpgSign=false',
  'tag.gpgSign=false',
  'status.submoduleSummary=false',
  'submodule.recurse=false',
] as const

export function hardenedGitArgs(args: readonly string[], extraConfig: readonly string[] = []): string[] {
  const result = ['--no-pager']
  for (const config of [...BASE_GIT_CONFIG, ...extraConfig]) result.push('-c', config)
  return [...result, ...args]
}

export function runGit(cwd: string, args: readonly string[], options: { timeoutMs: number; maxBytes: number; input?: string }, extraConfig: readonly string[] = []): Promise<ProcessResult> {
  return runProcess('git', hardenedGitArgs(args, extraConfig), { cwd, ...options, env: args[0] === 'push' ? { ...restrictedGitEnvironment(), GIT_ALLOW_PROTOCOL: 'https:ssh:file' } : restrictedGitEnvironment() })
}

function resultDetail(result: ProcessResult): string {
  return stripAnsi(result.stderr || result.stdout).trim().slice(0, GIT_ERROR_LIMIT)
}

export function processError(operation: string, result: ProcessResult): Error {
  if (result.outputExceeded) return new Error(`${operation} output exceeded the safety limit; the result is incomplete`)
  if (result.timedOut) return new Error(`${operation} timed out; the result is unknown`)
  const detail = resultDetail(result)
  const suffix = result.signal ? ` (signal ${result.signal})` : ` (exit ${result.code})`
  return new Error(detail ? `${operation} failed: ${detail}` : `${operation} failed${suffix}`)
}

export function requireProcessSuccess(operation: string, result: ProcessResult): void {
  if (result.code !== 0 || result.timedOut || result.outputExceeded) throw processError(operation, result)
}

export function isNotARepositoryFailure(error: unknown): boolean {
  return /not a git repository/i.test(errorMessage(error))
}

export function nextNulField(output: string, cursor: number): { value: string; cursor: number } {
  const end = output.indexOf('\0', cursor)
  if (end < 0) return { value: output.slice(cursor), cursor: output.length }
  return { value: output.slice(cursor, end), cursor: end + 1 }
}

export function parseNumstat(output: string, maxEntries = GIT_STATUS_ENTRY_LIMIT): ParsedNumstat {
  const values = new Map<string, Numstat>()
  let cursor = 0
  let truncated = false
  while (cursor < output.length) {
    const header = nextNulField(output, cursor)
    cursor = header.cursor
    if (!header.value) continue
    const firstTab = header.value.indexOf('\t')
    const secondTab = header.value.indexOf('\t', firstTab + 1)
    if (firstTab < 0 || secondTab < 0) continue
    const additions = Number.parseInt(header.value.slice(0, firstTab), 10)
    const deletions = Number.parseInt(header.value.slice(firstTab + 1, secondTab), 10)
    let path = header.value.slice(secondTab + 1)
    if (!path) {
      // With -z, renames are: numstat header, old path, new path.
      const oldPath = nextNulField(output, cursor)
      const newPath = nextNulField(output, oldPath.cursor)
      cursor = newPath.cursor
      path = newPath.value || oldPath.value
    }
    if (!path) continue
    if (values.size >= maxEntries) { truncated = true; break }
    values.set(path, {
      additions: Number.isFinite(additions) ? additions : 0,
      deletions: Number.isFinite(deletions) ? deletions : 0,
    })
  }
  return { values, truncated }
}

export function capDiffLines(text: string): { text: string; truncated: boolean } {
  let lines = 1
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) !== 10) continue
    lines += 1
    if (lines > GIT_DIFF_LINE_LIMIT) {
      return {
        text: `${text.slice(0, index)}
[Apex: diff truncated at ${GIT_DIFF_LINE_LIMIT.toLocaleString('en-US')} lines.]`,
        truncated: true,
      }
    }
  }
  return { text, truncated: false }
}

import { access, constants } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import * as S from 'effect/Schema'
import { errorMessage, requireGitPath, stripAnsi } from 'apex-core/validation'
import type { CreatePrInput, GitBranchDiff, GitCommit, GitCommitDiff, GitPrStatus } from '../../src/types/api'
import { capDiffLines, GIT_DIFF_OUTPUT_LIMIT, parseNumstat, requireProcessSuccess, runGit } from './git-command'
import { processOutcome, restrictedGitEnvironment, runProcess } from './process-utils'

interface Repository { cwd: string; overrides: string[]; config: Map<string, string> }
const limits = { timeoutMs: 15_000, maxBytes: GIT_DIFF_OUTPUT_LIMIT }
async function read(repo: Repository, args: string[]) {
  const result = await runGit(repo.cwd, args, limits, repo.overrides)
  requireProcessSuccess('Git ' + args[0], result)
  return result.stdout
}

export async function push(repo: Repository, validate: (cwd: string, branch: string) => Promise<string>, options?: { setUpstream?: boolean }) {
  const ref = (await read(repo, ['symbolic-ref', '--quiet', 'HEAD'])).trim()
  if (!ref.startsWith('refs/heads/')) throw new Error('Check out a branch before pushing')
  const branch = await validate(repo.cwd, ref.slice(11))
  const upstream = (await read(repo, ['for-each-ref', '--format=%(upstream:remotename)%00%(upstream:remoteref)', ref])).trim().split('\0')
  const setup = options?.setUpstream || !upstream[0] || !upstream[1]
  const remote = setup ? 'origin' : upstream[0]
  const target = setup ? ref : upstream[1]
  if (!/^[\w.][\w.-]*$/.test(remote) || !target.startsWith('refs/heads/') || !repo.config.has('remote.' + remote + '.url')) {
    throw new Error('A configured Git remote and branch are required')
  }
  if (repo.config.has('remote.' + remote + '.vcs')) throw new Error('Remote helpers are disabled for push')
  const args = ['push', '--no-follow-tags', '--no-recurse-submodules', ...(setup ? ['-u'] : []), '--', remote, setup ? branch : ref + ':' + target]
  const result = await runGit(repo.cwd, args, { timeoutMs: 90_000, maxBytes: 128 * 1024 }, [
    ...repo.overrides, 'core.sshCommand=ssh', 'credential.helper=', 'core.askPass=',
    'remote.' + remote + '.mirror=false', 'remote.' + remote + '.receivepack=git-receive-pack',
  ])
  return processOutcome(result, stripAnsi(result.stdout + result.stderr).trim() || 'Git push exited with code ' + result.code)
}

const flags = ['--no-ext-diff', '--no-textconv', '--no-color', '--no-renames']
async function patch(repo: Repository, range: string[], path?: string) {
  const paths = path === undefined ? [] : [requireGitPath(path)]
  const [stats, names, result] = await Promise.all([
    read(repo, [...range, ...flags, '--numstat', '-z', '--', ...paths]),
    read(repo, [...range, ...flags, '--name-status', '-z', '--', ...paths]),
    runGit(repo.cwd, [...range, ...flags, '-p', '--', ...paths], limits, repo.overrides),
  ])
  const parsed = parseNumstat(stats)
  const fields = names.split('\0')
  const files = [...parsed.values].map(([path, counts], index) => ({
    path, ...counts, staged: false, status: fields[index * 2],
  }))
  if (result.outputExceeded) return { files, truncated: true, text: 'Diff exceeds the 2 MiB display limit.' }
  requireProcessSuccess('Git diff', result)
  const capped = capDiffLines(result.stdout)
  return { files, text: capped.text, truncated: parsed.truncated || capped.truncated }
}

// Compare committed trees only, leaving index and worktree edits in their own scopes.
export async function branchDiff(repo: Repository, path?: string): Promise<GitBranchDiff> {
  const head = (await read(repo, ['rev-parse', '--verify', 'HEAD'])).trim()
  for (const [baseRef, ref] of [['origin/HEAD', 'refs/remotes/origin/HEAD'], ['main', 'refs/heads/main'], ['master', 'refs/heads/master'], ['@{upstream}', '@{upstream}']]) {
    const base = await runGit(repo.cwd, ['merge-base', ref, head], limits, repo.overrides)
    if (base.timedOut || base.outputExceeded) requireProcessSuccess('Git merge base', base)
    if (base.code !== 0) continue
    const { text, ...rest } = await patch(repo, ['diff', base.stdout.trim(), head], path)
    return { baseRef, diff: text, ...rest }
  }
  return { baseRef: '', files: [], error: 'No common base branch found.' }
}

export async function commits(repo: Repository, limit = 25): Promise<GitCommit[]> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid commit limit')
  const log = await read(repo, ['log', '-' + limit, ...flags, '--diff-merges=first-parent', '--numstat', '-z',
    '--format=%x00%H%x00%h%x00%s%x00%an%x00%aI%x00', '--'])
  const result: GitCommit[] = []
  const fields = log.split('\0')
  for (let i = 0; i < fields.length; i++) {
    if (/^[a-f0-9]{40,64}$/.test(fields[i])) {
      const [sha, shortSha, subject, author, date] = fields.slice(i, i + 5)
      result.push({ sha, shortSha, subject, author, date, filesChanged: 0 })
      i += 4
    } else if (fields[i] && result.length) result[result.length - 1].filesChanged++
  }
  return result
}

export async function commitDiff(repo: Repository, sha: string, path?: string): Promise<GitCommitDiff> {
  if (!/^[0-9a-f]{7,40}$/i.test(sha)) throw new Error('Invalid commit SHA')
  return { sha, ...await patch(repo, ['show', '--format=', '--diff-merges=first-parent', sha], path) }
}

const decodePr = S.decodeUnknownSync(S.fromJsonString(S.Struct({
  number: S.Int, title: S.String, url: S.String.check(S.isPattern(/^https:\/\//)), state: S.String,
  isDraft: S.Boolean, baseRefName: S.String, mergeStateStatus: S.String,
  statusCheckRollup: S.optional(S.NullOr(S.Array(S.Struct({
    conclusion: S.optional(S.NullOr(S.String)), state: S.optional(S.String),
  })))),
})))

async function findGh() {
  for (const rawDir of (process.env.PATH ?? '').split(delimiter)) {
    const dir = rawDir.trim().replace(/^"+|"+$/g, '')
    if (!isAbsolute(dir)) continue
    const file = join(dir, process.platform === 'win32' ? 'gh.exe' : 'gh')
    try { await access(file, constants.X_OK); return file } catch { continue }
  }
  return undefined
}

export async function pullRequest(cwd: string, input?: CreatePrInput, executable?: string): Promise<GitPrStatus> {
  const gh = executable ?? await findGh()
  if (!gh) return { available: false, authenticated: false, error: 'Install GitHub CLI (gh) to manage pull requests.' }
  const env = { ...restrictedGitEnvironment(), GIT_CONFIG_COUNT: '3', GIT_CONFIG_KEY_0: 'core.hooksPath',
    GIT_CONFIG_VALUE_0: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_CONFIG_KEY_1: 'core.fsmonitor', GIT_CONFIG_VALUE_1: 'false',
    GIT_CONFIG_KEY_2: 'diff.external', GIT_CONFIG_VALUE_2: '',
    GIT_ALLOW_PROTOCOL: 'https:ssh:file', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1',
    APPDATA: process.env.APPDATA, GH_CONFIG_DIR: process.env.GH_CONFIG_DIR, GH_TOKEN: process.env.GH_TOKEN, GITHUB_TOKEN: process.env.GITHUB_TOKEN }
  const run = (args: string[]) => runProcess(gh, args, { cwd, env, timeoutMs: 30_000, maxBytes: 256 * 1024 })
  let authenticated = false
  try {
    const auth = await run(['auth', 'status'])
    if (auth.code || auth.timedOut || auth.outputExceeded) return { available: true, authenticated, error: 'Sign in with gh auth login.' }
    authenticated = true
    let url = ''
    if (input) {
      if (!input.title.trim()) throw new Error('Enter a pull request title.')
      const created = await run(['pr', 'create', '--title', input.title, '--body', input.body ?? '',
        ...(input.base ? ['--base', input.base] : []), ...(input.draft ? ['--draft'] : [])])
      requireProcessSuccess('Create pull request', created)
      url = created.stdout.trim()
      if (!/^https:\/\/\S+$/.test(url)) throw new Error('PR created. Refresh to check its status.')
    }
    const result = await run(['pr', 'view', ...(url ? [url] : []), '--json', 'number,title,url,state,isDraft,baseRefName,mergeStateStatus,statusCheckRollup'])
    if (!input && result.code === 1 && /no pull requests? found/i.test(result.stderr)) return { available: true, authenticated }
    requireProcessSuccess('Read pull request', result)
    const { statusCheckRollup, ...pr } = decodePr(result.stdout)
    const passed = statusCheckRollup?.filter(check => (check.conclusion || check.state) === 'SUCCESS').length
    const checksSummary = statusCheckRollup?.length ? passed + '/' + statusCheckRollup.length + ' checks passed' : undefined
    return { available: true, authenticated, pr: { ...pr, checksSummary } }
  } catch (error) {
    return { available: true, authenticated, error: errorMessage(error).slice(0, 2000) }
  }
}

import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GitService, validateGitBranch } from '../../apps/desktop/electron/main/git'
import { pullRequest } from '../../apps/desktop/electron/main/git-pr'
import * as processes from '../../apps/desktop/electron/main/process-utils'
import { FinishTaskService } from '../../apps/desktop/electron/main/finish-task'
import { RepositoryUseGate } from '../../apps/desktop/electron/main/repository-use-gate'
import { WorktreeProvenance } from '../../apps/desktop/electron/main/worktree-provenance'
import type { AgentRpcManager } from '../../apps/desktop/electron/main/agent-rpc'

let dir: string
let root: string
const service = new GitService(async cwd => cwd)
function git(...args: string[]) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', env: processes.restrictedGitEnvironment() }).trim()
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'apex-review-'))
  root = dir
  git('init', '-q', '-b', 'main', 'primary')
  root = join(dir, 'primary')
  git('config', 'user.name', 'Reviewer')
  git('config', 'user.email', 'review@example.test')
  writeFileSync(join(root, 'one.txt'), 'initial\n')
  git('add', '.')
  git('commit', '-qm', 'Initial')
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

it('compares committed changes and supports root, recent and path-specific commit patches', async () => {
  git('switch', '-qc', 'feature')
  writeFileSync(join(root, 'one.txt'), 'updated\n')
  writeFileSync(join(root, 'two words.txt'), 'another\n')
  git('add', '.')
  git('commit', '-qm', 'Two files')
  writeFileSync(join(root, 'one.txt'), 'not committed\n')
  const branch = await service.branchDiff(root)
  expect(branch.baseRef).toBe('main')
  expect(branch.files.map(f => f.status)).toEqual(['M', 'A'])
  expect(branch.diff).toContain('+updated')
  expect(branch.diff).not.toContain('not committed')
  expect((await service.branchDiff(root, 'two words.txt')).files).toHaveLength(1)
  const commits = await service.commits(root)
  expect(commits).toMatchObject([{ subject: 'Two files', author: 'Reviewer', filesChanged: 2 }, { subject: 'Initial', filesChanged: 1 }])
  expect(await service.commits(root, 1)).toHaveLength(1)
  expect((await service.commitDiff(root, commits[1].sha)).text).toContain('+initial')
  const patch = await service.commitDiff(root, commits[0].shortSha, 'one.txt')
  expect(patch.files).toHaveLength(1)
  expect(patch.text).toContain('-initial')
  await expect(service.commitDiff(root, '--output=x')).rejects.toThrow('Invalid commit')
  await expect(service.commits(root, 500)).rejects.toThrow('Invalid commit limit')
}, 30000)

it('pushes only the active branch, sets tracking, then refuses detached HEAD', async () => {
  await expect(validateGitBranch(root, '--force')).rejects.toThrow('Invalid Git branch')
  await expect(validateGitBranch(root, '@{-1}')).rejects.toThrow('Invalid Git branch')
  git('init', '--bare', '-q', join(dir, 'remote.git'))
  git('remote', 'add', 'origin', join(dir, 'remote.git'))
  git('switch', '-qc', 'feature')
  expect(await service.push(root)).toMatchObject({ ok: true })
  expect(git('rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/feature')
  expect(await service.push(root)).toMatchObject({ ok: true })
  expect(git('ls-remote', '--heads', 'origin')).not.toContain('refs/heads/main')
  git('switch', '--detach', '-q')
  await expect(service.push(root)).rejects.toThrow()
}, 20000)

it('reads gh status and passes title, body and draft as literal argv', async () => {
  const pr = { title: 'Title', number: 1, url: 'https://github.com/example/test/pull/1', isDraft: true,
    state: 'OPEN', baseRefName: 'main', mergeStateStatus: 'CLEAN' }
  const run = vi.spyOn(processes, 'runProcess').mockImplementation(async (_file, args) => ({
    code: 0, signal: null, stdout: args[1] === 'create' ? pr.url : JSON.stringify(pr), stderr: '',
    stdoutBytes: 0, stderrBytes: 0, timedOut: false, outputExceeded: false,
  }))
  expect(await pullRequest(root, undefined, 'gh')).toMatchObject({ authenticated: true, available: true, pr })
  const input = { title: '--web', body: '$(echo unsafe) & "quoted"\n--repo', base: 'main', draft: true }
  expect(await pullRequest(root, input, 'gh')).toMatchObject({ pr })
  expect(run).toHaveBeenCalledWith('gh', ['pr', 'create', '--title', input.title, '--body', input.body, '--base', 'main', '--draft'], expect.objectContaining({ cwd: root }))
  run.mockImplementationOnce(async () => { throw new Error('unavailable') })
  expect(await pullRequest(root, undefined, 'gh')).toMatchObject({ authenticated: false, error: 'unavailable' })
})

async function fixture(cwd: string) {
  const gate = new RepositoryUseGate()
  const runtimeId = 'runtime'
  const session = join(dir, 'session.jsonl')
  await gate.beginWorkspaceUse(cwd, { kind: 'agent', harness: 'pi', runtimeId })
  const manager = {
    withRewind: (_id: string, _path: string, action: (runtime: unknown) => Promise<unknown>) => action({ snapshot: () => ({ cwd }) }),
  } as unknown as AgentRpcManager
  const provenance = new WorktreeProvenance(join(dir, 'provenance'))
  const finish = new FinishTaskService(join(dir, 'finished'), manager, service, gate, async () => session, async () => [], async () => [], provenance)
  const review = () => finish.review(runtimeId, session)
  const remove = (token: string, confirmation = 'remove-worktree') => finish.cleanupWorktree(runtimeId, session, token, confirmation, { deleteBranch: true })
  return { review, remove, provenance, gate }
}

it('refuses the primary checkout', async () => {
  const primary = await fixture(root)
  await expect(primary.remove((await primary.review()).token)).rejects.toThrow(/refused/)
  expect(existsSync(root)).toBe(true)
}, 20000)

it('rejects unowned, stale, dirty and busy trees before consuming a fresh eligible reservation once', async () => {
  const cwd = join(dir, 'linked')
  git('worktree', 'add', '-q', '-b', 'task', cwd, 'main')
  git('branch', '--set-upstream-to=main', 'task')
  const { remove, review, provenance, gate } = await fixture(cwd)
  await expect(remove((await review()).token)).rejects.toThrow(/refused/)
  provenance.recordCreated(cwd)
  const stale = await review()
  expect(stale.cleanup.eligible).toBe(true)
  writeFileSync(join(cwd, 'dirty'), 'keep me')
  await expect(remove(stale.token)).rejects.toThrow(/stale/)
  await expect(remove((await review()).token)).rejects.toThrow(/refused/)
  rmSync(join(cwd, 'dirty'))
  const lease = await gate.beginWorkspaceUse(cwd, { kind: 'terminal', terminalId: 'busy' })
  await expect(remove((await review()).token)).rejects.toThrow(/terminal/)
  lease.release()
  git('-C', cwd, 'commit', '--allow-empty', '-qm', 'Unmerged')
  await expect(remove((await review()).token)).rejects.toThrow(/refused/)
  git('merge', '--ff-only', 'task')
  const fresh = await review()
  await expect(remove(fresh.token, 'finish')).rejects.toThrow(/confirmation/)
  expect(existsSync(cwd)).toBe(true)
  await remove(fresh.token)
  expect(existsSync(cwd)).toBe(false)
  expect(git('branch', '--list', 'task')).toBe('')
  expect(existsSync(root)).toBe(true)
  await expect(remove(fresh.token)).rejects.toThrow(/invalid/)
}, 90000)

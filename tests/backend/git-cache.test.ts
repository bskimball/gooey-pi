import { resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GitService, switchGitBranch } from '../../apps/desktop/electron/main/git'
import { runProcess, type ProcessResult } from '../../apps/desktop/electron/main/process-utils'

vi.mock('../../apps/desktop/electron/main/process-utils', async (original) => ({
  ...(await original<typeof import('../../apps/desktop/electron/main/process-utils')>()),
  runProcess: vi.fn(),
}))

const root = resolve('repo')
const git = vi.mocked(runProcess)
const result = (stdout = ''): ProcessResult => ({ code: 0, stdout, stderr: '', signal: null, timedOut: false, outputExceeded: false, stdoutBytes: stdout.length, stderrBytes: 0 })
const count = (arg: string) => git.mock.calls.filter(([, args]) => args.includes(arg)).length
const service = () => new GitService(async (cwd) => cwd)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  git.mockReset().mockImplementation(async (_, args) => {
    if (args.includes('--show-toplevel')) return result(root)
    if (args.includes('symbolic-ref')) return result('main')
    if (args.includes('--branch') && args.includes('status')) return result('## main\0')
    if (args.includes('for-each-ref')) return result('main\0*\0\nother\0 \0')
    return result()
  })
})
afterEach(() => {
  vi.useRealTimers()
})

it('shares in-flight reads and cached results, then expires both', async () => {
  const repo = service()
  const read = () => Promise.all([repo.status(root), repo.branch(root)])
  await Promise.all([read(), read(), read()])
  expect(count('--show-toplevel')).toBe(1)
  expect(count('status')).toBe(1)
  expect(count('symbolic-ref')).toBe(1)
  const calls = git.mock.calls.length
  expect(await read()).toEqual([{ isRepo: true, branch: 'main', files: [] }, 'main'])
  expect(git).toHaveBeenCalledTimes(calls)
  vi.advanceTimersByTime(1_500)
  await read()
  expect(count('status')).toBe(2)
  expect(count('symbolic-ref')).toBe(2)
})

it('reauthorizes cached reads and retries failed lookups', async () => {
  const authorize = vi.fn(async (cwd: string) => cwd)
  const repo = new GitService(authorize)
  git.mockRejectedValueOnce(new Error('unavailable'))
  expect((await repo.status(root)).error).toContain('unavailable')
  expect((await repo.status(root)).error).toBeUndefined()
  authorize.mockRejectedValueOnce(new Error('revoked'))
  expect((await repo.status(root)).error).toContain('revoked')
})

it('invalidates nested reads on mutations, branch checkout and explicit invalidation', async () => {
  const repo = service()
  const read = () => repo.branch(resolve(root, 'nested'))
  await read()
  await repo.stage(root, ['file'])
  await read()
  await repo.unstage(root, ['file'])
  await read()
  await repo.commit(root, 'subject')
  await read()
  expect(await switchGitBranch(root, 'other')).toEqual({ kind: 'applied' })
  await read()
  repo.invalidate(root)
  await read()
  repo.invalidate()
  await read()
  expect(count('symbolic-ref')).toBe(7)
})

it('does not let an invalidated in-flight lookup replace a newer one', async () => {
  const repo = service()
  let fail!: (reason: Error) => void
  git.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = reject
      }),
  )
  const old = repo.branch(root)
  await vi.waitFor(() => expect(git).toHaveBeenCalledOnce())
  repo.invalidate(root)
  expect(await repo.branch(root)).toBe('main')
  fail(new Error('old lookup failed'))
  expect(await old).toBeUndefined()
  expect(await repo.branch(root)).toBe('main')
  expect(count('symbolic-ref')).toBe(1)
})

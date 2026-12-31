import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { appendTail, EARLY_CRASH_WINDOW_MS, MAX_QUICK_RESTARTS, RESTART_EXIT_CODE, runSupervisor, STARTUP_FAILURE_EXIT_CODE, supervisorPaths } from '../../scripts/apex-live.mjs'
import { buildPreviewEnv, clonePreviewProfile, pruneStalePreviewProfiles, resolveDefaultUserDataDir, sanitizePreviewState } from '../../scripts/dev-preview.mjs'

let root: string
beforeEach(() => {
  mkdirSync('tmp', { recursive: true })
  root = mkdtempSync(resolve('tmp/live-test-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function exit(code: number, durationMs = 100, stderr = '') {
  return { code, durationMs, tail: stderr, stderr }
}

function fixture() {
  const paths = supervisorPaths(root)
  const entry = join(paths.outDir, 'main/index.js')
  mkdirSync(join(paths.outDir, 'main'), { recursive: true })
  writeFileSync(entry, 'original')
  const build = vi.fn(async () => exit(0))
  const launch = vi.fn(async (_args: string[], _paths: typeof paths, _env: NodeJS.ProcessEnv) => exit(0))
  const run = () => runSupervisor({ root, noInitialBuild: true, launch, build, userDataDir: root, resumeSession: 'first' })
  const state = () => JSON.parse(readFileSync(paths.stateFile, 'utf8'))
  return { paths, entry, build, launch, run, state }
}

describe('Apex live supervisor', () => {
  test('snapshots before launching and stops on normal quit', async () => {
    const { launch, build, paths, run } = fixture()
    launch.mockImplementationOnce(async () => {
      expect(readFileSync(join(paths.lastGoodOutDir, 'main/index.js'), 'utf8')).toBe('original')
      return exit(0)
    })
    expect(await run()).toBe(0)
    expect(build).not.toHaveBeenCalled()
    expect(launch).toHaveBeenCalledExactlyOnceWith(
      [root, `--user-data-dir=${root}`, '--resume-session=first'],
      paths,
      expect.objectContaining({
        APEX_LIVE_SUPERVISOR: '1',
        APEX_LIVE_CHECKOUT_ROOT: root,
        APEX_LIVE_BUILD_ID: expect.any(String),
        APEX_LIVE_STATE_FILE: paths.stateFile,
        APEX_LIVE_LOG_FILE: paths.logFile,
        APEX_LIVE_RESTART_CODE: '75',
      }),
    )
  })

  test('builds missing output even with --no-initial-build', async () => {
    const { entry, build, run } = fixture()
    rmSync(entry)
    build.mockImplementationOnce(async () => {
      writeFileSync(entry, 'fresh')
      return exit(0)
    })
    expect(await run()).toBe(0)
    expect(build).toHaveBeenCalledOnce()
  })

  test('fails an initial build without starting Electron', async () => {
    const { build, launch } = fixture()
    build.mockResolvedValueOnce(exit(1, 20, 'initial build failed'))
    await expect(runSupervisor({ root, launch, build })).rejects.toThrow('initial build failed')
    expect(launch).not.toHaveBeenCalled()
  })

  test('stops on interruption during a rebuild without relaunching', async () => {
    const { build, launch, run } = fixture()
    launch.mockResolvedValueOnce(exit(75))
    build.mockImplementationOnce(async () => ({ ...exit(130), interrupted: 'SIGINT' }))
    expect(await run()).toBe(130)
    expect(launch).toHaveBeenCalledOnce()
  })

  test('exit 75 rebuilds, hands off the pending session and clears a prior rollback notice', async () => {
    const { paths, run, launch, build, state } = fixture()
    launch.mockImplementationOnce(async () => {
      writeFileSync(paths.stateFile, JSON.stringify({ rolledBack: true, reason: 'early-crash', pendingResumeSessionId: 'second' }))
      return exit(RESTART_EXIT_CODE)
    })
    expect(await run()).toBe(0)
    expect(build).toHaveBeenCalledOnce()
    expect(launch).toHaveBeenCalledTimes(2)
    expect(launch.mock.calls[1][0]).toContain('--resume-session=second')
    expect(state()).toEqual({ pendingResumeSessionId: 'second' })
  })

  test('failed rebuild restores the stable snapshot, removes partial output and reports the failure', async () => {
    const { paths, entry, run, launch, build, state } = fixture()
    const partial = join(paths.outDir, 'partial')
    launch.mockImplementationOnce(async () => {
      // Mid-session edits into out/ must not replace the proven bundle that actually booted.
      writeFileSync(entry, 'mid-session-unproven')
      return exit(75, EARLY_CRASH_WINDOW_MS)
    })
    build.mockImplementationOnce(async () => {
      writeFileSync(entry, 'broken')
      writeFileSync(partial, '')
      return exit(1, 50, 'bundle failure')
    })
    expect(await run()).toBe(0)
    expect(launch).toHaveBeenCalledTimes(2)
    expect(readFileSync(entry, 'utf8')).toBe('original')
    expect(existsSync(partial)).toBe(false)
    expect(state()).toEqual({ rolledBack: true, reason: 'build-failed', detail: 'bundle failure', at: expect.any(String) })
  })

  test('startup failure exit code rolls back even when shutdown exceeds the early-crash window', async () => {
    const { launch, build, entry, run, state } = fixture()
    launch
      .mockResolvedValueOnce(exit(RESTART_EXIT_CODE, EARLY_CRASH_WINDOW_MS))
      .mockResolvedValueOnce(exit(STARTUP_FAILURE_EXIT_CODE, EARLY_CRASH_WINDOW_MS + 5_000, 'bootstrap threw'))
      .mockResolvedValueOnce(exit(0))
    build.mockImplementationOnce(async () => {
      writeFileSync(entry, 'broken-candidate')
      return exit(0)
    })
    expect(await run()).toBe(0)
    expect(launch).toHaveBeenCalledTimes(3)
    expect(readFileSync(entry, 'utf8')).toBe('original')
    expect(state()).toMatchObject({ rolledBack: true, reason: 'early-crash', exitCode: STARTUP_FAILURE_EXIT_CODE, detail: 'bootstrap threw' })
  })

  test('mid-session builds into out/ cannot poison last-good-out before a restart rollback', async () => {
    const { paths, entry, launch, build, run } = fixture()
    launch
      .mockImplementationOnce(async () => {
        // Simulate running `npm run build` or `package:win:fast` while Apex is running.
        writeFileSync(entry, 'broken-mid-session')
        return exit(RESTART_EXIT_CODE, EARLY_CRASH_WINDOW_MS)
      })
      .mockResolvedValueOnce(exit(1, 50, 'crashed'))
      .mockResolvedValueOnce(exit(0))
    build.mockImplementationOnce(async () => {
      writeFileSync(entry, 'broken-candidate')
      return exit(0)
    })
    expect(await run()).toBe(0)
    expect(readFileSync(join(paths.lastGoodOutDir, 'main/index.js'), 'utf8')).toBe('original')
    expect(readFileSync(entry, 'utf8')).toBe('original')
  })

  test('an early crash after rebuilding rolls back once, then propagates another crash', async () => {
    const { launch, build, entry, run, state } = fixture()
    launch
      .mockResolvedValueOnce(exit(75))
      .mockResolvedValueOnce(exit(9, EARLY_CRASH_WINDOW_MS - 1, 'crashed'))
      .mockResolvedValueOnce(exit(10))
    build.mockImplementationOnce(async () => {
      writeFileSync(entry, 'bad upgrade')
      return exit(0)
    })
    expect(await run()).toBe(10)
    expect(launch).toHaveBeenCalledTimes(3)
    expect(readFileSync(entry, 'utf8')).toBe('original')
    expect(state()).toMatchObject({ rolledBack: true, reason: 'early-crash', exitCode: 9, detail: 'crashed' })
  })

  test('does not retry late crashes or a forwarded termination', async () => {
    const { launch, run } = fixture()
    launch.mockResolvedValueOnce(exit(12, EARLY_CRASH_WINDOW_MS))
    expect(await run()).toBe(12)
    launch.mockImplementationOnce(async () => ({ ...exit(143), interrupted: 'SIGTERM' }))
    expect(await run()).toBe(143)
    expect(launch).toHaveBeenCalledTimes(2)
  })

  test('preserves an existing known-good snapshot on startup and bounds rapid restart loops', async () => {
    const { paths, entry, launch, build } = fixture()
    mkdirSync(join(paths.lastGoodOutDir, 'main'), { recursive: true })
    writeFileSync(join(paths.lastGoodOutDir, 'main/index.js'), 'proven-good')
    writeFileSync(entry, 'unproven-candidate')
    launch.mockResolvedValue(exit(RESTART_EXIT_CODE, 50))
    expect(await runSupervisor({ root, noInitialBuild: true, launch, build })).toBe(1)
    expect(readFileSync(join(paths.lastGoodOutDir, 'main/index.js'), 'utf8')).toBe('proven-good')
    expect(launch).toHaveBeenCalledTimes(MAX_QUICK_RESTARTS + 1)
    expect(build).toHaveBeenCalledTimes(MAX_QUICK_RESTARTS)
  })

  test('bounds log tails even across split lines and very large chunks', () => {
    const tail = appendTail('split', ' line\n' + 'ok\n'.repeat(64))
    expect(tail).toBe('ok\n'.repeat(64))
    expect(appendTail(tail, 'x'.repeat(100000)).length).toBeLessThanOrEqual(65536)
  })
})

describe('side-by-side preview', () => {
  test('uses platform-specific profile locations', () => {
    expect(resolveDefaultUserDataDir('win32', 'C:\\home', 'D:\\Roaming')).toBe('D:\\Roaming\\gooeypi')
    expect(resolveDefaultUserDataDir('darwin', '/home')).toBe('/home/Library/Application Support/gooeypi')
    expect(resolveDefaultUserDataDir('linux', '/home')).toBe('/home/.config/gooeypi')
  })

  test('copies only sanitized profile state without MCP hub credentials or schedules', () => {
    const source = join(root, 'source')
    const destination = join(root, 'clone')
    mkdirSync(source)
    writeFileSync(join(source, 'Preferences'), '{"theme":"dark"}')
    writeFileSync(join(source, 'mcp-hub.json'), '{"servers":[{"env":{"API_KEY":"secret"}}]}')
    writeFileSync(
      join(source, 'prime-work-state-v4.json'),
      JSON.stringify({
        version: 4,
        projects: [{ id: 'p1', name: 'Apex', apiToken: 'leak' }],
        spaces: [{ id: 's1', name: 'Main' }],
        settings: { theme: 'dark', launchAtLogin: true, keepRunningInBackground: true, voiceApiKey: 'sk-123' },
        schedules: [{ id: 'sched-1', prompt: 'run nightly' }],
        sessionWatches: [{ id: 'watch-1' }],
      }),
    )
    for (const file of ['LOCK', 'signing.key', 'sessions.json']) writeFileSync(join(source, file), file)
    mkdirSync(join(source, 'Cache'))
    clonePreviewProfile(source, destination)
    expect(readdirSync(destination).sort()).toEqual(['Preferences', 'prime-work-state-v4.json'])
    const clonedState = JSON.parse(readFileSync(join(destination, 'prime-work-state-v4.json'), 'utf8'))
    expect(clonedState).toEqual({
      version: 4,
      projects: [{ id: 'p1', name: 'Apex' }],
      spaces: [{ id: 's1', name: 'Main' }],
      settings: { theme: 'dark', launchAtLogin: false, keepRunningInBackground: false },
      schedules: [],
      sessionWatches: [],
    })
    expect(sanitizePreviewState(null)).toBeUndefined()
    writeFileSync(join(destination, 'Preferences'), 'changed')
    expect(readFileSync(join(source, 'Preferences'), 'utf8')).toBe('{"theme":"dark"}')
  })

  test('strips inherited APEX_LIVE_* variables when launching a preview', () => {
    const env = buildPreviewEnv({
      PATH: '/usr/bin',
      APEX_LIVE_SUPERVISOR: '1',
      APEX_LIVE_CHECKOUT_ROOT: 'C:\\repo',
      APEX_LIVE_STATE_FILE: 'C:\\repo\\tmp\\state.json',
      APEX_LIVE_LOG_FILE: 'C:\\repo\\tmp\\supervisor.log',
      APEX_LIVE_BUILD_ID: '123',
    })
    expect(env.PATH).toBe('/usr/bin')
    expect(env.APEX_DEV_PREVIEW_CLONE).toBe('1')
    for (const key of Object.keys(env)) expect(key.startsWith('APEX_LIVE_')).toBe(false)
  })

  test('prunes only preview directories older than a day', () => {
    const old = new Date(Date.now() - 25 * 3600000)
    for (const name of ['dev-preview-20260101-000000', 'live-supervisor', 'other-dev-preview-1']) {
      mkdirSync(join(root, name))
      utimesSync(join(root, name), old, old)
    }
    mkdirSync(join(root, 'dev-preview-20260102-000000'))
    const file = join(root, 'dev-preview-file')
    writeFileSync(file, '')
    utimesSync(file, old, old)
    pruneStalePreviewProfiles(root)
    expect(readdirSync(root).sort()).toEqual(['dev-preview-20260102-000000', 'dev-preview-file', 'live-supervisor', 'other-dev-preview-1'])
  })
})

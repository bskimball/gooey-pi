#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { constants } from 'node:os'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import * as Schema from 'effect/Schema'
import { assign, createActor, fromPromise, setup, toPromise } from 'xstate'

export const RESTART_EXIT_CODE = 75
export const STARTUP_FAILURE_EXIT_CODE = 76
export const EARLY_CRASH_WINDOW_MS = 8_000
export const MAX_QUICK_RESTARTS = 3
const repoRoot = resolve(import.meta.dirname, '..')
const decodeHandoff = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ pendingResumeSessionId: Schema.optional(Schema.String) })))

export function supervisorPaths(root = repoRoot) {
  const stateDir = resolve(root, 'tmp/live-supervisor')
  return {
    repoRoot: root,
    outDir: resolve(root, 'out'),
    stateDir,
    activeOutDir: resolve(stateDir, 'active-out'),
    lastGoodOutDir: resolve(stateDir, 'last-good-out'),
    stateFile: resolve(stateDir, 'state.json'),
    logFile: resolve(stateDir, 'supervisor.log'),
  }
}

export function electronArgs(root, userDataDir, resumeSession) {
  return [root, ...(userDataDir ? [`--user-data-dir=${userDataDir}`] : []), ...(resumeSession ? [`--resume-session=${resumeSession}`] : [])]
}

function hasBundle(directory) {
  return existsSync(resolve(directory, 'main/index.js'))
}

function replaceBundle(source, destination, stateDir) {
  if (!hasBundle(source)) throw new Error(`Missing main/index.js in ${source}`)
  const staging = mkdtempSync(resolve(stateDir, 'bundle-'))
  try {
    cpSync(source, staging, { recursive: true, force: true })
    rmSync(destination, { recursive: true, force: true, maxRetries: 3 })
    renameSync(staging, destination)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

function readHandoff(stateFile) {
  if (!existsSync(stateFile)) return {}
  try {
    return decodeHandoff(readFileSync(stateFile, 'utf8'))
  } catch (error) {
    console.warn('Ignoring invalid Apex resume state', error)
    return {}
  }
}

export function appendTail(previous, chunk) {
  return (previous + chunk)
    .slice(-64 * 1024)
    .split(/\r?\n/)
    .slice(chunk.endsWith('\n') ? -65 : -64)
    .join('\n')
}

/** @returns {Promise<{code: number, interrupted?: NodeJS.Signals, durationMs: number, tail: string, stderr: string}>} */
function runChild(file, args, { repoRoot, logFile }, env = process.env) {
  return new Promise((done, reject) => {
    const started = performance.now()
    const child = spawn(file, args, { cwd: repoRoot, env, stdio: ['inherit', 'pipe', 'pipe'] })
    let tail = ''
    let stderr = ''
    let interrupted
    function forward(signal) {
      interrupted = signal
      child.kill(signal)
    }
    process.on('SIGINT', forward)
    process.on('SIGTERM', forward)
    for (const stream of [child.stdout, child.stderr]) {
      const destination = stream === child.stderr ? process.stderr : process.stdout
      stream.setEncoding('utf8').on('data', (chunk) => {
        tail = appendTail(tail, chunk)
        if (stream === child.stderr) stderr = appendTail(stderr, chunk)
        appendFileSync(logFile, chunk)
        destination.write(chunk)
      })
    }
    child.once('error', reject)
    child.once('close', (code, signal) => {
      process.off('SIGINT', forward)
      process.off('SIGTERM', forward)
      const termination = interrupted ?? signal
      done({ code: termination ? 128 + constants.signals[termination] : code, interrupted, durationMs: performance.now() - started, tail, stderr })
    })
  })
}

function buildBundle(paths) {
  return runChild(process.execPath, ['scripts/run-parallel.mjs', '--bundle-only'], paths)
}

function spawnElectron(args, paths, env) {
  return runChild(createRequire(import.meta.url)('electron'), args, paths, env)
}

/** @param {{ root?: string, userDataDir?: string, resumeSession?: string, noInitialBuild?: boolean, build?: typeof buildBundle, launch?: typeof spawnElectron }} options */
export async function runSupervisor({ root, userDataDir, resumeSession, noInitialBuild, build = buildBundle, launch = spawnElectron } = {}) {
  const paths = supervisorPaths(root)
  const { outDir, stateDir, activeOutDir, lastGoodOutDir, stateFile, logFile } = paths
  mkdirSync(stateDir, { recursive: true })
  const stageActive = () => replaceBundle(outDir, activeOutDir, stateDir)
  const promoteActiveToLastGood = () => {
    if (hasBundle(activeOutDir)) replaceBundle(activeOutDir, lastGoodOutDir, stateDir)
  }
  const save = (state) => writeFileSync(stateFile, JSON.stringify(state, null, 2) + '\n')
  function rollback(handoff, notice) {
    replaceBundle(lastGoodOutDir, outDir, stateDir)
    save({ ...handoff, rolledBack: true, at: new Date().toISOString(), ...notice })
  }

  const supervisor = setup({
    actors: {
      snapshot: fromPromise(async () => {
        // Stage the exact bundle about to launch; only seed last-good if none exists yet.
        stageActive()
        if (!hasBundle(lastGoodOutDir)) promoteActiveToLastGood()
      }),
      build: fromPromise(async () => {
        const result = await build(paths)
        if (result.interrupted) return result
        if (result.code !== 0) throw new Error(result.tail || `Bundle build exited with ${result.code}`)
        if (!hasBundle(outDir)) throw new Error('Build did not produce out/main/index.js')
        return result
      }),
      electron: fromPromise(({ input }) => {
        // Record the exact bundle being booted so mid-session builds into `out/` cannot poison rollback.
        stageActive()
        return launch(electronArgs(paths.repoRoot, userDataDir, input), paths, {
          ...process.env,
          APEX_LIVE_SUPERVISOR: '1',
          APEX_LIVE_CHECKOUT_ROOT: paths.repoRoot,
          APEX_LIVE_BUILD_ID: String(Date.now()),
          APEX_LIVE_STATE_FILE: stateFile,
          APEX_LIVE_LOG_FILE: logFile,
          APEX_LIVE_RESTART_CODE: String(RESTART_EXIT_CODE),
          APEX_LIVE_STARTUP_FAILURE_CODE: String(STARTUP_FAILURE_EXIT_CODE),
        })
      }),
    },
  }).createMachine({
    context: { resumeSession, handoff: {}, rolledBack: false, quickRestarts: 0, exitCode: 0 },
    initial: noInitialBuild && hasBundle(outDir) ? 'snapshot' : 'initialBuild',
    states: {
      initialBuild: {
        invoke: {
          src: 'build',
          onDone: [{ guard: ({ event }) => !!event.output.interrupted, target: 'stopped', actions: assign({ exitCode: ({ event }) => event.output.code }) }, { target: 'snapshot' }],
        },
      },
      snapshot: { invoke: { src: 'snapshot', onDone: 'running' } },
      running: {
        invoke: {
          src: 'electron',
          input: ({ context }) => context.resumeSession,
          onDone: [
            {
              guard: ({ context, event }) =>
                event.output.code === RESTART_EXIT_CODE &&
                (event.output.durationMs >= EARLY_CRASH_WINDOW_MS || context.quickRestarts < MAX_QUICK_RESTARTS),
              target: 'rebuilding',
              actions: [
                ({ event }) => {
                  if (event.output.durationMs >= EARLY_CRASH_WINDOW_MS) promoteActiveToLastGood()
                },
                assign(({ context, event }) => {
                  const handoff = readHandoff(stateFile)
                  const quickRestarts = event.output.durationMs >= EARLY_CRASH_WINDOW_MS ? 0 : context.quickRestarts + 1
                  return { handoff, quickRestarts, resumeSession: handoff.pendingResumeSessionId ?? resumeSession }
                }),
              ],
            },
            {
              guard: ({ event }) => event.output.code === RESTART_EXIT_CODE,
              target: 'stopped',
              actions: assign({ exitCode: () => 1 }),
            },
            {
              guard: ({ context, event: { output } }) =>
                !output.interrupted &&
                !context.rolledBack &&
                hasBundle(lastGoodOutDir) &&
                (output.code === STARTUP_FAILURE_EXIT_CODE || (output.code !== 0 && output.durationMs < EARLY_CRASH_WINDOW_MS)),
              target: 'running',
              reenter: true,
              actions: [
                ({ context, event: { output } }) => rollback(context.handoff, { reason: 'early-crash', exitCode: output.code, detail: output.stderr || output.tail }),
                assign({ rolledBack: true }),
              ],
            },
            {
              target: 'stopped',
              actions: [
                ({ event }) => {
                  if (event.output.code === 0 && event.output.durationMs >= EARLY_CRASH_WINDOW_MS) promoteActiveToLastGood()
                },
                assign({ exitCode: ({ event }) => event.output.code }),
              ],
            },
          ],
        },
      },
      rebuilding: {
        invoke: {
          src: 'build',
          onDone: [
            { guard: ({ event }) => !!event.output.interrupted, target: 'stopped', actions: assign({ exitCode: ({ event }) => event.output.code }) },
            { target: 'running', actions: [({ context }) => save(context.handoff), assign({ rolledBack: false })] },
          ],
          onError: {
            target: 'running',
            actions: [
              ({ context, event }) => rollback(context.handoff, { reason: 'build-failed', detail: event.error instanceof Error ? event.error.message : String(event.error) }),
              assign({ rolledBack: true }),
            ],
          },
        },
      },
      stopped: { type: 'final' },
    },
    output: ({ context }) => context.exitCode,
  })
  const actor = createActor(supervisor)
  const result = toPromise(actor)
  actor.start()
  return Number(await result)
}

async function main() {
  const { values } = parseArgs({
    options: {
      'no-initial-build': { type: 'boolean' },
      'user-data-dir': { type: 'string' },
      'resume-session': { type: 'string' },
      'dry-run': { type: 'boolean' },
      help: { type: 'boolean' },
    },
  })
  if (values.help) {
    console.log('Usage: npm run apex:live -- [--no-initial-build] [--user-data-dir <path>] [--resume-session <id>] [--dry-run] [--help]')
    return 0
  }
  const userDataDir = values['user-data-dir'] && resolve(values['user-data-dir'])
  const resumeSession = values['resume-session']
  const noInitialBuild = values['no-initial-build']
  if (values['dry-run']) {
    const paths = supervisorPaths()
    if (!noInitialBuild || !hasBundle(paths.outDir)) console.log('node scripts/run-parallel.mjs --bundle-only')
    console.log('Snapshot to', paths.lastGoodOutDir)
    console.log('electron', ...electronArgs(repoRoot, userDataDir, resumeSession))
    return 0
  }
  return runSupervisor({ userDataDir, resumeSession, noInitialBuild })
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = await main()
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  }
}

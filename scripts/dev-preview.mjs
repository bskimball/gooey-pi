#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, posix, relative, resolve, sep, win32 } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { CURRENT_DESKTOP_STATE_FILENAME, previousDesktopProfile } from '../apps/desktop/electron/main/desktop-profile.ts'

const repoRoot = resolve(import.meta.dirname, '..')
const dayMs = 24 * 60 * 60 * 1000
const sensitiveKeyPattern = /(?:api[_-]?key|token|secret|password|authorization|cookie|credential)/i

export function resolveDefaultUserDataDir(platform = process.platform, home = homedir(), appData = process.env.APPDATA) {
  if (platform === 'win32') return win32.join(appData || win32.join(home, 'AppData', 'Roaming'), 'apex')
  return posix.join(home, platform === 'darwin' ? 'Library/Application Support' : '.config', 'apex')
}

function stripSensitiveKeys(value) {
  if (Array.isArray(value)) return value.map(stripSensitiveKeys)
  if (!value || typeof value !== 'object') return value
  const out = {}
  for (const [key, entry] of Object.entries(value)) {
    if (sensitiveKeyPattern.test(key)) continue
    out[key] = stripSensitiveKeys(entry)
  }
  return out
}

export function sanitizePreviewState(rawState) {
  if (!rawState || typeof rawState !== 'object' || Array.isArray(rawState)) return undefined
  const clean = {}
  if (typeof rawState.version === 'number') clean.version = rawState.version
  if (Array.isArray(rawState.projects)) clean.projects = stripSensitiveKeys(rawState.projects)
  if (Array.isArray(rawState.spaces)) clean.spaces = stripSensitiveKeys(rawState.spaces)
  if (rawState.settings && typeof rawState.settings === 'object' && !Array.isArray(rawState.settings)) {
    const settings = stripSensitiveKeys(rawState.settings)
    // Never register preview profiles for background login/tray automation.
    settings.launchAtLogin = false
    settings.keepRunningInBackground = false
    clean.settings = settings
  }
  // Explicitly clear executable automation so preview clones never run schedules or session watches.
  clean.schedules = []
  clean.sessionWatches = []
  return clean
}

/** @param {Record<string, string | undefined>} [baseEnv] @returns {Record<string, string | undefined>} */
export function buildPreviewEnv(baseEnv = process.env) {
  /** @type {Record<string, string | undefined>} */
  const env = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    if (key.startsWith('APEX_LIVE_')) continue
    env[key] = value
  }
  env.APEX_DEV_PREVIEW_CLONE = '1'
  return env
}

export function clonePreviewProfile(source, destination) {
  mkdirSync(dirname(destination), { recursive: true })
  // Never reuse another preview's profile, even for launches in the same second.
  mkdirSync(destination, { mode: 0o700 })
  const preferencesFile = join(source, 'Preferences')
  if (lstatSync(preferencesFile, { throwIfNoEntry: false })?.isFile()) {
    copyFileSync(preferencesFile, join(destination, 'Preferences'), constants.COPYFILE_EXCL)
  }
  const stateFile = join(source, CURRENT_DESKTOP_STATE_FILENAME)
  if (lstatSync(stateFile, { throwIfNoEntry: false })?.isFile()) {
    try {
      const parsed = JSON.parse(readFileSync(stateFile, 'utf8'))
      const sanitized = sanitizePreviewState(parsed)
      if (sanitized) {
        writeFileSync(join(destination, CURRENT_DESKTOP_STATE_FILENAME), JSON.stringify(sanitized, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
      }
    } catch {
      // Skip malformed state files rather than failing preview launch.
    }
  }
  return destination
}

export function pruneStalePreviewProfiles(directory, now = Date.now(), source = '') {
  if (!existsSync(directory)) return
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('dev-preview-')) continue
    const path = resolve(directory, entry.name)
    if (source) {
      const fromPreview = relative(path, source)
      if (!isAbsolute(fromPreview) && fromPreview.split(sep)[0] !== '..') continue
    }
    if (lstatSync(path).mtimeMs < now - dayMs) rmSync(path, { recursive: true, force: true })
  }
}

function run(args, env = process.env) {
  const result = spawnSync(process.execPath, args, { cwd: repoRoot, stdio: 'inherit', env })
  if (result.error) throw result.error
  return result.status ?? 1
}

function main() {
  const { values } = parseArgs({ options: { 'source-user-data': { type: 'string' }, 'dry-run': { type: 'boolean' }, help: { type: 'boolean' } } })
  if (values.help) {
    console.log('Usage: npm run dev:preview -- [--source-user-data <dir>] [--dry-run]')
    return 0
  }
  const current = resolveDefaultUserDataDir()
  const source = resolve(values['source-user-data'] ?? previousDesktopProfile(dirname(current), current) ?? current)
  const tmp = resolve(repoRoot, 'tmp')
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
  const destination = join(tmp, `dev-preview-${stamp}`)
  const args = ['dev', '--', `--user-data-dir=${destination}`]
  console.log(`Preview profile: ${source} -> ${destination}`)
  if (values['dry-run']) {
    console.log('node scripts/build-browser-agent.mjs')
    console.log('electron-vite', ...args)
    return 0
  }
  pruneStalePreviewProfiles(tmp, Date.now(), source)
  clonePreviewProfile(source, destination)
  const code = run(['scripts/build-browser-agent.mjs'])
  if (code !== 0) return code
  const cli = fileURLToPath(new URL('bin/electron-vite.js', import.meta.resolve('electron-vite/package.json')))
  return run([cli, ...args], buildPreviewEnv(process.env))
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = main()
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  }
}

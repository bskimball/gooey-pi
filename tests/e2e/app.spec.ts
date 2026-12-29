import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { appendFileSync, chmodSync, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { CURRENT_DESKTOP_STATE_FILENAME, LEGACY_DESKTOP_STATE_FILENAME } from '../../apps/desktop/electron/main/store'

let app: ElectronApplication | undefined
let page: Page
let fixtureRoot = ''
let fixtureSessionFile = ''
let currentFixture: ReturnType<typeof createHermeticFixture> | undefined
let actionableErrors: string[] = []

const ISSUE_131_LONG_TOKEN = 'ReProductSkuController.getProductPoolDetail,ReProductSkuController.getProductPoolPriceWave'
const fixtureShell = process.platform === 'win32' ? process.env.ComSpec ?? 'cmd.exe' : '/bin/sh'

const instrumentedPages = new WeakSet<Page>()

const attachDiagnostics = (target: Page) => {
  if (instrumentedPages.has(target)) return
  instrumentedPages.add(target)
  target.on('pageerror', (error) => actionableErrors.push(error.message))
  target.on('console', (message) => {
    if (message.type() === 'error') actionableErrors.push(message.text())
  })
}

async function closeHermeticApp(target: ElectronApplication | undefined): Promise<void> {
  if (!target) return
  // Fixture agents may deliberately stay busy; release their cwd before
  // deleting the fixture on Windows, rather than leaving a quit dialog open.
  await target.windows()[0]?.evaluate(async () => {
    if (window.apex) await Promise.all((await window.apex.agent.list()).map((runtime) => window.apex.agent.stop(runtime.runtimeId)))
  }).catch(() => undefined)
  const child = target.process()
  const closeEvent = target.waitForEvent('close', { timeout: 15_000 }).then(() => undefined, () => undefined)
  const gracefulClose = target.close().then(() => true, () => false)
  const closedGracefully = await Promise.race([
    gracefulClose,
    new Promise<false>((resolve) => setTimeout(() => resolve(false), 10_000)),
  ])
  if (closedGracefully) return
  if (child.exitCode === null) child.kill('SIGKILL')
  await closeEvent
}

interface CapturedClosePrompt {
  message: string
  detail?: string
  buttons: string[]
}

/** Records the async close confirmations and answers Cancel until `__closeResponse` says otherwise. */
async function stubCloseDialog(target: ElectronApplication): Promise<void> {
  await target.evaluate(({ dialog }) => {
    const scope = globalThis as { __closePrompts?: unknown[]; __closeResponse?: number }
    scope.__closePrompts = []
    scope.__closeResponse = 0
    const closeDialog = dialog as unknown as { showMessageBox: (...args: unknown[]) => Promise<{ response: number }> }
    closeDialog.showMessageBox = (...args) => {
      const options = (args.length > 1 ? args[1] : args[0]) as { message: string; detail?: string; buttons?: string[] }
      scope.__closePrompts?.push({ message: options.message, detail: options.detail, buttons: options.buttons ?? [] })
      return Promise.resolve({ response: scope.__closeResponse ?? 0 })
    }
  })
}

function closePrompts(target: ElectronApplication): Promise<CapturedClosePrompt[]> {
  return target.evaluate(() => (globalThis as { __closePrompts?: unknown[] }).__closePrompts ?? []) as Promise<CapturedClosePrompt[]>
}

async function addInspectorTab(host: Page, name: string) {
  await host.getByRole('button', { name: 'Add inspector tab' }).click()
  await host.getByRole('menuitem', { name, exact: true }).click()
  await expect(host.locator('.inspector__tabs').getByRole('tab', { name, exact: true, selected: true })).toBeVisible()
}

async function detachInspector(buttonName = 'Detach inspector') {
  const [child] = await Promise.all([
    app!.waitForEvent('window', (candidate) => candidate.evaluate(() => window.name.startsWith('apex-inspector-')).catch(() => false)),
    page.getByRole('button', { name: buttonName, exact: true }).click(),
  ])
  return child
}

async function detachInspectorTab(tabName: string) {
  return detachInspector(`Detach ${tabName} tab`)
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function createHermeticFixture(withHandoffTarget = false): { userData: string; home: string; project: string; piExecutable: string; cuaExecutable: string; sessionFile: string } {
  fixtureRoot = mkdtempSync(join(tmpdir(), 'apex-e2e-'))
  const userData = join(fixtureRoot, 'user-data')
  const home = join(fixtureRoot, 'home')
  const project = join(fixtureRoot, 'project')
  const secondary = join(fixtureRoot, 'secondary-project')
  const sessions = join(home, '.pi', 'agent', 'sessions', '--shared-project--')
  mkdirSync(userData, { recursive: true })
  mkdirSync(project, { recursive: true })
  mkdirSync(secondary, { recursive: true })
  mkdirSync(sessions, { recursive: true })
  writeFileSync(join(home, '.pi', 'agent', 'models.json'), JSON.stringify({
    providers: {
      fixture: {
        name: 'Fixture',
        baseUrl: 'http://127.0.0.1:1/v1',
        api: 'openai-completions',
        apiKey: 'fixture-key',
        models: [{
          id: 'fixture-model',
          name: 'Fixture Model',
          reasoning: true,
          thinkingLevelMap: { medium: 'medium' },
          input: ['text', 'image'],
          contextWindow: 100000,
          maxTokens: 8192,
        }],
      },
    },
  }))
  const canonicalProject = realpathSync(project)
  const canonicalSecondary = realpathSync(secondary)
  const initializeRepository = (cwd: string, file: string) => {
    writeFileSync(join(cwd, file), 'base\n')
    for (const args of [
      ['init', '-q'],
      ['config', 'user.name', 'Prime Work E2E'],
      ['config', 'user.email', 'e2e@example.com'],
      ['add', file],
      ['commit', '-qm', 'base'],
      ['branch', 'feature/e2e'],
    ]) {
      const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
      if (result.status !== 0) throw new Error(result.stderr)
    }
  }
  initializeRepository(project, 'primary.txt')
  initializeRepository(secondary, 'secondary-change.txt')
  writeFileSync(join(secondary, 'secondary-change.txt'), 'base\nsecondary workspace change\n')
  writeFileSync(join(project, 'README.md'), '# Hermetic Prime Work fixture\n')
  const piSessions = join(home, '.pi', 'agent', 'sessions', '--pi-project--')
  mkdirSync(piSessions, { recursive: true })
  const piSessionFile = join(piSessions, '2023-03-01T00-00-00-000Z_019fdf24-bbbb-7000-8000-000000000002.jsonl')
  writeFileSync(piSessionFile, [
    JSON.stringify({ type: 'session', version: 3, id: '019fdf24-bbbb-7000-8000-000000000002', timestamp: '2023-03-01T00:00:00.000Z', cwd: canonicalProject }),
    JSON.stringify({ type: 'session_info', id: 'pi-info', parentId: null, timestamp: '2023-03-01T00:00:00.500Z', name: 'Pi hermetic fixture' }),
    JSON.stringify({ type: 'message', id: 'pi-user', parentId: 'pi-info', timestamp: '2023-03-01T00:00:01.000Z', message: { role: 'user', content: [{ type: 'text', text: `Pi hermetic fixture\n${ISSUE_131_LONG_TOKEN}` }], timestamp: 1677628801000 } }),
    JSON.stringify({ type: 'message', id: 'pi-assistant', parentId: 'pi-user', timestamp: '2023-03-01T00:00:02.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Pi fixture reply.' }] } }),
    '',
  ].join('\n'))
  const sessionFile = join(sessions, 'fixture.jsonl')
  writeFileSync(sessionFile, [
    JSON.stringify({ type: 'session', id: 'fixture-session', cwd: canonicalSecondary, timestamp: '2026-01-01T00:00:00.000Z' }),
    JSON.stringify({ type: 'message', id: 'fixture-message', parentId: null, message: { role: 'user', content: [
      { type: 'text', text: 'Hermetic desktop fixture' },
      { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' },
    ], timestamp: '2026-01-01T00:00:00.000Z' } }),
    JSON.stringify({
      type: 'custom_message', id: 'fixture-agent-message', parentId: 'fixture-message', customType: 'agent_message', display: true,
      content: '[from child:fixture-reviewer]\nAgent-to-agent message received.\n\nEnvelope metadata that should stay hidden.',
      details: { message: 'Fixture review complete. The readable agent response is available here.', from: { sessionName: 'fixture-reviewer', runtimeKind: 'subagent' } },
      timestamp: '2026-01-01T00:00:01.000Z',
    }),
    JSON.stringify({
      type: 'custom_message', id: 'fixture-goal-summary', parentId: 'fixture-agent-message', customType: 'goal_context', display: true,
      content: '<goal_context>Fixture control envelope that should stay hidden.</goal_context>',
      details: { kind: 'created', goalId: 'fixture-goal', objective: 'Verify the readable blue goal summary.', status: 'active', continuationsUsed: 0 },
      timestamp: '2026-01-01T00:00:02.000Z',
    }),
    '',
  ].join('\n'))
  writeFileSync(join(sessions, 'primary.jsonl'), [
    JSON.stringify({ type: 'session', id: 'primary-session', cwd: canonicalProject, timestamp: '2025-01-01T00:00:00.000Z' }),
    JSON.stringify({ type: 'message', id: 'primary-message', parentId: null, message: { role: 'user', content: 'Primary workspace fixture', timestamp: '2025-01-01T00:00:00.000Z' } }),
    '',
  ].join('\n'))
  writeFileSync(join(sessions, 'collaboration-peer.jsonl'), [
    JSON.stringify({ type: 'session', id: '019fdf24-cccc-7000-8000-000000000003', cwd: canonicalSecondary, timestamp: '2024-01-01T00:00:00.000Z' }),
    JSON.stringify({ type: 'message', id: 'collaboration-peer-message', parentId: null, message: { role: 'user', content: 'Ownership peer fixture', timestamp: '2024-01-01T00:00:00.000Z' } }),
    '',
  ].join('\n'))
  const identity = (path: string) => {
    const info = lstatSync(path, { bigint: true })
    return {
      dev: info.dev.toString(),
      ino: info.ino.toString(),
      birthtimeNs: info.birthtimeNs > 0n ? info.birthtimeNs.toString() : undefined,
    }
  }
  const handoffProjects = []
  if (withHandoffTarget) {
    const other = join(fixtureRoot, 'finance')
    mkdirSync(other)
    const cwd = realpathSync(other)
    handoffProjects.push({
      id: 'finance', harness: 'pi', name: 'Finance', path: cwd, folders: [cwd], primaryFolder: cwd,
      pinned: false, createdAt: '2023-01-01T00:00:00.000Z', lastOpenedAt: '2023-01-01T00:00:00.000Z', folderIdentities: { [cwd]: identity(cwd) },
    })
    writeFileSync(join(piSessions, 'finance.jsonl'), [
      JSON.stringify({ type: 'session', version: 3, id: '019fdf24-dddd-7000-8000-000000000004', timestamp: '2023-02-01T00:00:00.000Z', cwd }),
      JSON.stringify({ type: 'message', id: 'finance-message', parentId: null, message: { role: 'user', content: 'Forecast model', timestamp: '2023-02-01T00:00:01.000Z' } }),
      '',
    ].join('\n'))
  }
  writeFileSync(join(userData, process.platform === 'win32' ? CURRENT_DESKTOP_STATE_FILENAME : LEGACY_DESKTOP_STATE_FILENAME), JSON.stringify({
    version: process.platform === 'win32' ? 4 : 1,
    projects: [{
      id: 'multi-folder-project', harness: 'pi', name: 'Multi-folder fixture', path: canonicalProject,
      folders: [canonicalProject, canonicalSecondary], primaryFolder: canonicalProject,
      pinned: false, createdAt: '2025-01-01T00:00:00.000Z', lastOpenedAt: '2026-01-01T00:00:00.000Z',
      folderIdentities: { [canonicalProject]: identity(canonicalProject), [canonicalSecondary]: identity(canonicalSecondary) },
    }, ...handoffProjects],
    settings: { activeHarness: 'pi', browserHome: 'about:blank', telemetry: true, locale: 'en', inspectorOpen: true },
    archivedSessions: [],
    dismissedProjectPaths: [],
  }))

  let piExecutable = join(fixtureRoot, 'pi-fixture.cjs')
  writeFileSync(piExecutable, `#!/usr/bin/env node
const fs = require('node:fs')
const readline = require('node:readline')
const args = process.argv.slice(2)
if (args.includes('--version')) { process.stdout.write('0.84.1\\n'); process.exit(0) }
if (args[0] === 'install' || args[0] === 'remove') {
  const settingsPath = require('node:path').join(process.env.HOME, '.pi', 'agent', 'settings.json')
  fs.mkdirSync(require('node:path').dirname(settingsPath), { recursive: true })
  let settings = {}
  try { settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) } catch {}
  const packages = Array.isArray(settings.packages) ? settings.packages.filter((source) => source !== args[1]) : []
  if (args[0] === 'install') packages.push(args[1])
  fs.writeFileSync(settingsPath, JSON.stringify({ ...settings, packages }))
  process.stdout.write(args[0] === 'install' ? 'installed\\n' : 'removed\\n')
  process.exit(0)
}
const sessionIndex = args.indexOf('--session')
const sessionFile = sessionIndex >= 0 ? args[sessionIndex + 1] : ${JSON.stringify(realpathSync(sessionFile))}
if (!args.includes('--mode') || args[args.indexOf('--mode') + 1] !== 'rpc') process.exit(2)
if (!args.includes('--no-session')) {
  fs.writeFileSync(${JSON.stringify(join(fixtureRoot, 'pi-runtime.pid'))}, String(process.pid))
  fs.writeFileSync(${JSON.stringify(join(fixtureRoot, 'pi-runtime-args.json'))}, JSON.stringify(args))
}
const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n')
let pendingPrompt
let streaming = false
let selectedModel = { provider: 'fixture', id: 'fixture-model', name: 'Fixture Model' }
let thinkingLevel = 'medium'
let barrierWatcher
const barrierRelease = ${JSON.stringify(join(fixtureRoot, 'prompt-admission-barrier-release'))}
const barrierStarted = ${JSON.stringify(join(fixtureRoot, 'prompt-admission-barrier-started'))}
const barrierAccepted = ${JSON.stringify(join(fixtureRoot, 'prompt-admission-barrier-accepted'))}
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const command = JSON.parse(line)
  if (command.message?.includes('"reply_with":"gooeypi_handoff_update"')) {
    const metadata = JSON.parse(command.message.split('\\n')[1])
    setTimeout(async () => {
      const reply = await fetch(process.env.GOOEYPI_COLLABORATION_URL, {
        method: 'POST', headers: { Authorization: 'Bearer ' + process.env.GOOEYPI_COLLABORATION_TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'handoff_update', params: { handoff_id: metadata.handoff_id, status: 'ready', reply: 'Forecast verified in Finance.' } }),
      })
      fs.writeFileSync(${JSON.stringify(join(fixtureRoot, 'handoff-response.json'))}, await reply.text())
    }, 550)
  }
  if (['prompt', 'steer', 'follow_up'].includes(command.type) && command.message?.includes('fixture-intercepted-image')) {
    fs.writeFileSync(${JSON.stringify(join(fixtureRoot, 'intercepted-image-args.json'))}, JSON.stringify(command))
    send({ type: 'response', id: command.id, command: command.type, success: true, data: { disposition: 'handled' } })
    return
  }
  if (command.type === 'get_available_models') {
    send({ id: command.id, type: 'response', command: command.type, success: true, data: { models: [
      { provider: 'fixture', id: 'fixture-model', name: 'Fixture Model', api: 'openai-completions', reasoning: true, input: ['text', 'image'], contextWindow: 100000, maxTokens: 8192 },
      { provider: 'anthropic', id: 'claude-fixture', name: 'Claude Fixture', api: 'anthropic-messages', reasoning: true, input: ['text'], contextWindow: 200000, maxTokens: 8192 },
      { provider: 'openai-codex', id: 'gpt-fixture', name: 'GPT Fixture', api: 'openai-responses', reasoning: true, input: ['text'], contextWindow: 200000, maxTokens: 8192 },
    ] } })
  } else if (command.type === 'set_model' || command.type === 'set_thinking_level') {
    if (command.type === 'set_model') selectedModel = { provider: command.provider, id: command.modelId, name: command.modelId }
    else thinkingLevel = command.level
    send({ type: 'response', id: command.id, command: command.type, success: true, data: {} })
  } else if (command.type === 'get_state') {
    const reply = () => send({ type: 'response', id: command.id, command: command.type, success: true, data: { sessionId: 'fixture-session', sessionFile, isStreaming: streaming, thinkingLevel, model: selectedModel } })
    const hold = ${JSON.stringify(join(fixtureRoot, 'hold-chief-handshake'))}
    if (sessionFile && fs.existsSync(hold) && fs.readFileSync(hold, 'utf8') === sessionFile) {
      const timer = setInterval(() => {
        if (fs.existsSync(hold)) return
        clearInterval(timer)
        reply()
      }, 20)
    } else reply()
  } else if (command.type === 'get_session_stats') {
    send({ type: 'response', id: command.id, command: command.type, success: true, data: { contextUsage: { tokens: 12000, contextWindow: 100000, percent: 12 }, cost: 0.42, tokens: { input: 10000, output: 2000, cacheRead: 0, cacheWrite: 0, total: 12000 } } })
  } else if (command.type === 'list_schedules') {
    send({ type: 'response', id: command.id, command: command.type, success: true, data: { jobs: [] } })
  } else if (command.type === 'steer') {
    fs.writeFileSync(${JSON.stringify(join(fixtureRoot, 'steer-args.json'))}, JSON.stringify(command))
    if (streaming && typeof command.message === 'string' && command.message.includes('switch to lint')) {
      const steerAt = new Date().toISOString()
      fs.appendFileSync(sessionFile, [
        JSON.stringify({ type: 'message', id: 'bg-steer-user', parentId: 'primary-message', timestamp: steerAt, message: { role: 'user', content: command.message } }),
        JSON.stringify({ type: 'message', id: 'bg-steer-assistant', parentId: 'bg-steer-user', timestamp: steerAt, message: { role: 'assistant', content: [{ type: 'text', text: 'Switching to lint pass as requested.' }, { type: 'toolCall', id: 'bg-tool-2', name: 'bash', arguments: { command: 'npm run lint' } }] } }),
      ].join('\\n') + '\\n')
      send({ type: 'tool_execution_end', toolCallId: 'bg-tool-1', toolName: 'bash', result: { ok: true } })
      send({ type: 'tool_execution_start', toolCallId: 'bg-tool-2', toolName: 'bash', args: { command: 'npm run lint' } })
      send({ type: 'response', id: command.id, command: command.type, success: true, data: {} })
      return
    }
    setTimeout(() => send({ type: 'response', id: command.id, command: command.type, success: true, data: {} }), 500)
  } else if (command.type === 'prompt' || command.type === 'follow_up') {
    pendingPrompt = command
    if (command.message === '/deepen fixture draft') {
      send({ type: 'response', id: command.id, command: command.type, success: true, data: { disposition: 'handled' } })
      fs.watchFile(barrierRelease, { interval: 50 }, (current) => {
        if (!current.size) return
        fs.unwatchFile(barrierRelease)
        send({ type: 'extension_ui_request', id: 'deepen-editor', method: 'set_editor_text', text: 'Grounded fixture draft\\nSecond line' })
      })
      fs.writeFileSync(barrierStarted, 'ready')
      return
    }
    if (typeof command.message === 'string' && command.message.includes('activity confirm question')) {
      fs.writeFileSync(${JSON.stringify(join(fixtureRoot, 'prompt-args.json'))}, JSON.stringify(command))
      streaming = true
      send({ type: 'agent_start' })
      send({ type: 'extension_ui_request', id: 'activity-confirm-1', method: 'confirm', title: 'Approve background deployment?', message: 'Deploy release v2.4 to staging', timeout: 90000 })
      send({ type: 'response', id: command.id, command: command.type, success: true, data: {} })
      return
    }
    if (typeof command.message === 'string' && command.message.includes('barrier turn')) {
      fs.writeFileSync(${JSON.stringify(join(fixtureRoot, 'prompt-args.json'))}, JSON.stringify(command))
      fs.writeFileSync(barrierStarted, 'ready')
      streaming = true
      send({ type: 'agent_start' })
      send({ type: 'response', id: command.id, command: command.type, success: true, data: {} })
      barrierWatcher = fs.watch(${JSON.stringify(fixtureRoot)}, (_event, filename) => {
        if (filename?.toString() !== 'prompt-admission-barrier-release' || !fs.existsSync(barrierRelease)) return
        barrierWatcher?.close()
        barrierWatcher = undefined
        fs.appendFileSync(barrierAccepted, JSON.stringify({ message: 'finishing turn', model: selectedModel.id, thinkingLevel }) + '\\n')
        streaming = false
        send({ type: 'agent_end' })
      })
      return
    }
    if (typeof command.message === 'string' && command.message.includes('barrier follow-up')) {
      if (streaming || !fs.existsSync(barrierRelease)) {
        send({ id: command.id, type: 'response', command: command.type, success: false,
          error: 'Cannot send prompt before the terminal event' })
        return
      }
      fs.appendFileSync(barrierAccepted, JSON.stringify({ ...command, model: selectedModel.id, thinkingLevel }) + '\\n')
      const completedAt = new Date().toISOString()
      fs.appendFileSync(sessionFile, [
        JSON.stringify({ type: 'message', id: 'fixture-barrier-user', parentId: 'fixture-goal-summary',
          timestamp: completedAt, message: { role: 'user', content: command.message } }),
        JSON.stringify({ type: 'message', id: 'fixture-barrier-assistant', parentId: 'fixture-barrier-user',
          timestamp: completedAt, message: { role: 'assistant', content: 'The barrier follow-up was accepted.' } }),
      ].join('\\n') + '\\n')
      streaming = false
      send({ type: 'agent_start' })
      send({ type: 'response', id: command.id, command: command.type, success: true, data: {} })
      send({ type: 'agent_end' })
      pendingPrompt = undefined
      return
    }
    if (typeof command.message === 'string' && command.message.includes('stay busy')) {
      fs.writeFileSync(${JSON.stringify(join(fixtureRoot, 'prompt-args.json'))}, JSON.stringify(command))
      streaming = true
      send({ type: 'agent_start' })
      if (command.message.includes('stay busy tool')) {
        send({ type: 'tool_execution_start', toolCallId: 'busy-tool-1', toolName: 'bash', args: { command: 'npm test' } })
      }
      send({ type: 'response', id: command.id, command: command.type, success: true, data: {} })
      return
    }
    fs.writeFileSync(${JSON.stringify(join(fixtureRoot, 'prompt-args.json'))}, JSON.stringify(command))
    if (command.message?.includes('fixture-image-delivered')) {
      fs.appendFileSync(sessionFile, JSON.stringify({ type: 'message', id: 'fixture-image-user', parentId: null,
        timestamp: new Date().toISOString(), message: { role: 'user', content: [{ type: 'text', text: command.message }, ...(command.images ?? [])] } }) + '\\n')
    }
    send({ type: 'agent_start' })
    if (typeof command.message !== 'string' || !command.message.includes('two questions')) {
      send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Fixture response.' } })
      send({ type: 'agent_end' })
      send({ type: 'response', id: command.id, command: command.type, success: true, data: {} })
      pendingPrompt = undefined
      return
    }
    send({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: '**Reviewing the available release channels before asking for input.**' } })
    send({ type: 'tool_execution_start', toolCallId: 'ask-2', toolName: 'ask_user', args: { questions: [
      { question: 'Which release channel?', options: ['Stable', 'Beta'] },
      { question: 'What should I optimize for?', options: ['Speed', 'Safety'] },
    ] } })
    send({ type: 'extension_ui_request', id: 'fixture-question-1', method: 'select', title: 'Which release channel?', options: ['__apex_ask_user__fixture-group:0:2', 'Stable', 'Beta', 'Other (type your own answer)'] })
    send({ type: 'extension_ui_request', id: 'fixture-question-2', method: 'select', title: 'What should I optimize for?', options: ['__apex_ask_user__fixture-group:1:2', 'Speed', 'Safety', 'Other (type your own answer)'] })
  } else if (command.type === 'extension_ui_response' && command.id === 'activity-confirm-1') {
    fs.writeFileSync(${JSON.stringify(join(fixtureRoot, 'activity-confirm-response.json'))}, JSON.stringify(command))
    const confirmedAt = new Date().toISOString()
    fs.appendFileSync(sessionFile, [
      JSON.stringify({ type: 'message', id: 'bg-confirm-assistant', parentId: 'primary-message', timestamp: confirmedAt, message: { role: 'assistant', content: [{ type: 'text', text: 'Deployment approved. Running verification suite.' }, { type: 'toolCall', id: 'bg-tool-1', name: 'bash', arguments: { command: 'npm run verify' } }] } }),
    ].join('\\n') + '\\n')
    send({ type: 'tool_execution_start', toolCallId: 'bg-tool-1', toolName: 'bash', args: { command: 'npm run verify' } })
    send({ type: 'response', id: command.id, command: command.type, success: true, data: {} })
  } else if (command.type === 'extension_ui_response' && pendingPrompt) {
    pendingPrompt.values = { ...(pendingPrompt.values || {}), [command.id]: command.value }
    if (Object.keys(pendingPrompt.values).length < 2) return
    const prompt = pendingPrompt
    pendingPrompt = undefined
    fs.writeFileSync(${JSON.stringify(join(fixtureRoot, 'questionnaire-values.json'))}, JSON.stringify(prompt.values))
    const values = ['fixture-question-1', 'fixture-question-2'].map(id => prompt.values[id])
    const answers = values.every(value => typeof value === 'string') ? values.map(value => JSON.parse(value)) : []
    const result = {
      details: { answers, cancelled: answers.length === 0 },
      content: [{ type: 'text', text: 'The questionnaire answers are ready.' }],
    }
    send({ type: 'tool_execution_end', toolCallId: 'ask-2', toolName: 'ask_user', result })
    send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'The questionnaire answers are ready.' } })
    const completedAt = new Date().toISOString()
    fs.appendFileSync(sessionFile, [
      JSON.stringify({ type: 'message', id: 'fixture-live-assistant-multi', parentId: 'fixture-goal-summary', message: { role: 'assistant', timestamp: completedAt, content: [{ type: 'toolCall', id: 'ask-2', name: 'ask_user', arguments: { questions: [{ question: 'Which release channel?', options: ['Stable', 'Beta'] }, { question: 'What should I optimize for?', options: ['Speed', 'Safety'] }] } }] } }),
      JSON.stringify({ type: 'message', id: 'fixture-live-result-multi', parentId: 'fixture-live-assistant-multi', message: { role: 'toolResult', timestamp: completedAt, toolCallId: 'ask-2', toolName: 'ask_user', ...result } }),
      JSON.stringify({ type: 'message', id: 'fixture-live-final-multi', parentId: 'fixture-live-result-multi', message: { role: 'assistant', timestamp: completedAt, content: 'The questionnaire answers are ready.' } }),
    ].join('\\n') + '\\n')
    send({ type: 'agent_end' })
    send({ type: 'response', id: prompt.id, command: prompt.type, success: true, data: {} })
    setTimeout(() => {
      const refreshedAt = new Date().toISOString()
      fs.appendFileSync(sessionFile, JSON.stringify({
        type: 'session_info',
        id: 'fixture-post-completion-catalog-refresh',
        parentId: 'fixture-live-final-multi',
        timestamp: refreshedAt,
        name: 'Post-completion catalog refresh',
      }) + '\\n')
    }, 250)
  } else if (command.type === 'abort') {
    fs.writeFileSync(${JSON.stringify(join(fixtureRoot, 'abort-args.json'))}, JSON.stringify(command))
    const wasStreaming = streaming
    streaming = false
    send({ type: 'response', id: command.id, command: command.type, success: true, data: {} })
    if (wasStreaming) send({ type: 'agent_end' })
  } else if (command.id) {
    send({ type: 'response', id: command.id, command: command.type, success: true, data: {} })
  }
})
`)
  chmodSync(piExecutable, 0o755)
  if (process.platform === 'win32') {
    const dist = join(fixtureRoot, 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist')
    mkdirSync(dist, { recursive: true })
    writeFileSync(join(dist, 'cli.js'), readFileSync(piExecutable))
    piExecutable = join(fixtureRoot, 'pi.cmd')
    writeFileSync(piExecutable, '@echo off\r\n"%_prog%" "%dp0%\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\cli.js" %*\r\n')
  }
  // The driver is spawned without a shell, so Windows needs a real .exe; Node's own `--version` output satisfies the version probe.
  const cuaExecutable = join(fixtureRoot, process.platform === 'win32' ? 'cua-driver.exe' : 'cua-driver-fixture.cjs')
  if (process.platform === 'win32') {
    try { linkSync(process.execPath, cuaExecutable) } catch { copyFileSync(process.execPath, cuaExecutable) }
  } else {
    writeFileSync(cuaExecutable, `#!/usr/bin/env node
if (process.argv.includes('--version')) { process.stdout.write('cua-driver 0.19.0\\n'); process.exit(0) }
process.exit(2)
`)
    chmodSync(cuaExecutable, 0o755)
  }
  return { userData, home, project, piExecutable, cuaExecutable, sessionFile: realpathSync(sessionFile) }
}

function hermeticEnvironment(home: string, piExecutable: string, cuaExecutable: string, restrictPath = false): NodeJS.ProcessEnv {
  let path = process.env.PATH
  if (restrictPath) {
    const bin = join(fixtureRoot, 'bin')
    mkdirSync(bin, { recursive: true })
    if (process.platform === 'win32') {
      const executable = join(bin, 'node.exe')
      try { linkSync(process.execPath, executable) } catch { copyFileSync(process.execPath, executable) }
    } else {
      symlinkSync(process.execPath, join(bin, 'node'))
    }
    path = bin
  }
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    PATH: path,
    TMPDIR: fixtureRoot,
    TEMP: fixtureRoot,
    TMP: fixtureRoot,
    SHELL: fixtureShell,
    LANG: 'C',
    LC_ALL: 'C',
    NO_COLOR: '1',
    APEX_E2E_HIDE_WINDOWS: '1',
    PI_BINARY: piExecutable,
    CUA_DRIVER_PATH: cuaExecutable,
    APEX_CLAUDE_BIN: join(home, 'claude-is-not-installed'),
  }
  for (const key of ['USER', 'LOGNAME', '__CF_USER_TEXT_ENCODING', 'DISPLAY', 'XAUTHORITY', 'SystemRoot', 'ComSpec']) if (process.env[key]) env[key] = process.env[key]
  return env
}


test.describe('Prime Work desktop smoke', () => {
  // biome-ignore lint/correctness/noEmptyPattern: Playwright derives fixture usage from this destructuring pattern
  test.beforeEach(async ({}, testInfo) => {
    actionableErrors = []
    app = undefined
    const noHarnesses = testInfo.title === 'opens Harness settings from the no-harness recovery prompt'
    let startupError: unknown
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const fixture = createHermeticFixture(testInfo.title.startsWith('hands off a reviewed brief'))
      currentFixture = fixture
      fixtureSessionFile = fixture.sessionFile
      if (noHarnesses) {
        for (const executable of [fixture.piExecutable]) renameSync(executable, `${executable}.pending`)
      }
      try {
        const environment = hermeticEnvironment(fixture.home, fixture.piExecutable, fixture.cuaExecutable, noHarnesses)
        if (testInfo.title === 'Command-Q backgrounds the window and menu-bar Open restores it') environment.APEX_E2E_HIDE_WINDOWS = '0'
        app = await electron.launch({
          args: ['.', `--user-data-dir=${fixture.userData}`],
          cwd: process.cwd(),
          env: environment as Record<string, string>,
          timeout: 20_000,
        })
        app.context().on('page', attachDiagnostics)
        for (const target of app.windows()) attachDiagnostics(target)
        page = await app.firstWindow({ timeout: 15_000 })
        attachDiagnostics(page)
        await expect(page.locator('.app-shell')).toHaveAttribute('data-ready', 'true', { timeout: 20_000 })
        if (!noHarnesses) {
          const expandProject = page.getByRole('button', { name: 'Expand Multi-folder fixture', exact: true })
          await expect(expandProject).toBeVisible()
          await expect(page.locator('.session-row-wrap')).toHaveCount(0)
          await expandProject.click()
        }
        return
      } catch (error) {
        startupError = error
        await closeHermeticApp(app)
        app = undefined
        if (fixtureRoot) rmSync(fixtureRoot, { recursive: true, force: true })
        fixtureRoot = ''
        fixtureSessionFile = ''
      }
    }
    throw startupError ?? new Error('Prime Work did not create its initial window')
  })

  test.afterEach(async () => {
    await closeHermeticApp(app)
    app = undefined
    if (fixtureRoot) rmSync(fixtureRoot, { recursive: true, force: true })
    fixtureRoot = ''
    fixtureSessionFile = ''
    currentFixture = undefined
  })

  test('keeps session history focused and drafts scoped when switching chats', async () => {
    const first = page.locator('.session-row[title="Hermetic desktop fixture"]')
    const second = page.locator('.session-row[title="Ownership peer fixture"]')
    const history = page.getByRole('button', { name: 'Session history', exact: true })
    const composer = page.locator('.composer textarea')
    await first.click()
    await composer.fill('Draft for the desktop fixture')
    await history.click()
    // Reopen while the same top-layer popover is exiting.
    await history.dblclick()
    await page.getByRole('dialog', { name: 'Session history' }).getByRole('button', { name: /Ownership peer fixture/ }).press('Enter')
    await expect(history).toBeFocused()
    await expect(second).toHaveAttribute('aria-current', 'page')
    await expect(composer).toHaveValue('')
    await expect(page.locator('.transcript')).toHaveCount(1)
    await expect(page.locator('.transcript')).toContainText('Ownership peer fixture')
    await first.click()
    await expect(first).toHaveAttribute('aria-current', 'page')
    await expect(composer).toHaveValue('Draft for the desktop fixture')
  })

  test('searches across a project and session, then switches to a running session from history', async () => {
    const first = page.locator('.session-row[title="Hermetic desktop fixture"]')
    const second = page.locator('.session-row[title="Ownership peer fixture"]')
    const search = page.getByRole('textbox', { name: 'Search projects and sessions' })
    const composer = page.locator('.composer textarea')
    await first.click()
    await composer.fill('stay busy tool while I look at another project')
    await composer.press('Enter')
    await expect(page.getByRole('button', { name: 'Stop Pi' })).toBeVisible()
    await search.fill('multi-folder ownership')
    await search.press('ArrowDown')
    await expect(second).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(search).toHaveValue('')
    await expect(second).toHaveAttribute('aria-current', 'page')
    await composer.fill('Keep this other draft')

    const trigger = page.getByRole('button', { name: 'Session history', exact: true })
    await trigger.click()
    const dialog = page.getByRole('dialog', { name: 'Session history' })
    const field = dialog.getByRole('textbox', { name: 'Search session history' })
    await expect(field).toBeFocused()
    await dialog.getByRole('button', { name: 'Running', exact: true }).click()
    await expect(dialog.getByRole('button', { name: /Hermetic desktop fixture/ })).toBeVisible()
    await expect(dialog.getByRole('button', { name: /Ownership peer fixture/ })).toHaveCount(0)
    await field.fill('unrelated')
    await expect(dialog.getByRole('status')).toHaveText('No matching sessions')
    await field.press('Escape')
    await expect(field).toHaveValue('')
    await field.press('Enter')
    await expect(trigger).toBeFocused()
    await expect(first).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('button', { name: 'Stop Pi' })).toBeVisible()
    await page.keyboard.press('Control+Tab')
    await expect(composer).toHaveValue('Keep this other draft')
  })

  test('runs interactive chat previews without desktop or network access', async () => {
    let requests = 0
    const server = createServer((_request, response) => { requests += 1; response.end('unexpected') })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Fixture server did not bind')
    const remote = `http://127.0.0.1:${address.port}/preview-leak`
    try {
      const html = `<button id="choose">Try blue</button><p id="result">Choose a color</p><button id="navigate">Try navigation</button><script>
        document.getElementById('choose').onclick=()=>{document.getElementById('result').textContent='Blue selected';parent.postMessage({type:'apex:feedback',text:'Use the blue option'},'*')};
        document.getElementById('navigate').onclick=()=>{document.body.dataset.navigationAttempted='yes';location.href=${JSON.stringify(remote)}};
        </script>`
      appendFileSync(fixtureSessionFile, `${JSON.stringify({ type: 'message', id: 'interactive-preview-fixture', parentId: null, message: { role: 'assistant', content: [{ type: 'text', text: `\`\`\`html\n${html}\n\`\`\`` }] } })}\n`)
      await page.locator('.session-row-wrap').filter({ hasText: 'Hermetic desktop fixture' }).locator('.session-row').click()
      // Hidden windows draw about one frame a second, so the outgoing transcript copy takes seconds to leave.
      await expect(page.locator('iframe[title="Interactive HTML preview"]')).toHaveCount(1, { timeout: 20_000 })
      const preview = page.frameLocator('iframe[title="Interactive HTML preview"]')
      await expect.poll(() => preview.locator('#choose').evaluate((button) => typeof (button as HTMLButtonElement).onclick)).toBe('function')
      // Keyboard input reaches sandboxed child frames in hidden Electron windows.
      await preview.getByRole('button', { name: 'Try blue' }).press('Enter')
      await expect(preview.locator('#result'), JSON.stringify(actionableErrors)).toHaveText('Blue selected')
      await expect(page.getByRole('textbox', { name: 'Feedback', exact: true })).toHaveValue('Use the blue option')
      await expect(page.getByText('Preview choice prepared. Review it before sending.')).toBeVisible()
      const frame = page.frames().find((candidate) => candidate.url().startsWith('apex-preview:'))
      if (!frame) throw new Error('Preview frame was not loaded')
      expect(await frame.evaluate(() => {
        let canReadParent = false
        try { canReadParent = Boolean(parent.document.body) } catch { /* Opaque sandbox origin. */ }
        return { hasBridge: 'apex' in window, hasNode: 'require' in window, canReadParent }
      })).toEqual({ hasBridge: false, hasNode: false, canReadParent: false })
      // The blocked navigation replaces this frame, which can leave a real key press waiting forever for its acknowledgement.
      await frame.evaluate(() => { setTimeout(() => document.getElementById('navigate')?.click()) })
      await expect.poll(() => frame.url()).toMatch(/^(apex-preview:|chrome-error:)/)
      await page.getByRole('button', { name: 'Reset preview', exact: true }).click()
      await expect(preview.locator('#result')).toHaveText('Choose a color')
      expect(requests).toBe(0)
    } finally { await new Promise<void>((resolve) => server.close(() => resolve())) }
  })

  test('loads real project React components inline only after consent and keeps them isolated', async () => {
    const { createServer: createViteServer } = await import('vite')
    const { default: desktopConfig } = await import('../../electron.vite.config')
    const previewServer = await createViteServer({
      ...desktopConfig.renderer,
      configFile: false,
      cacheDir: join(fixtureRoot, 'vite-cache'),
      server: { host: '127.0.0.1', port: 0, watch: null },
      plugins: [
        ...(desktopConfig.renderer?.plugins ?? []),
        {
          name: 'inline-project-preview-verification',
          configureServer(server) {
            server.middlewares.use('/component-preview', async (_request, response) => {
              response.setHeader('Content-Type', 'text/html')
              response.end(await server.transformIndexHtml('/component-preview', '<!doctype html><html><body><div id="root"></div><script type="module" src="/@project-preview-entry"></script></body></html>'))
            })
          },
          resolveId(id) { if (id === '/@project-preview-entry') return '\0project-preview-entry' },
          load(id) {
            if (id !== '\0project-preview-entry') return
            return `import React, {useState} from 'react';
              import {createRoot} from 'react-dom/client';
              import {ApexButton} from 'apex-ui';
              import '/src/styles.css';
              function Preview() {
                const [expanded, setExpanded] = useState(false);
                return React.createElement('section', null,
                  React.createElement(ApexButton, {onClick:()=>setExpanded(v=>!v), 'aria-expanded':expanded}, 'Toggle real component'),
                  React.createElement('p', {id:'result'}, expanded ? 'Expanded' : 'Collapsed'));
              }
              createRoot(document.getElementById('root')).render(React.createElement(Preview));`
          },
        },
      ],
    })
    let requests = 0
    previewServer.middlewares.use((_request, _response, next) => { requests += 1; next() })
    await previewServer.listen()
    const address = previewServer.httpServer?.address()
    if (!address || typeof address === 'string') throw new Error('Preview server did not bind')
    const url = `http://127.0.0.1:${address.port}/component-preview`
    let leakedRequests = 0
    const otherServer = createServer((_request, response) => { leakedRequests += 1; response.setHeader('Access-Control-Allow-Origin', '*'); response.end('unexpected') })
    await new Promise<void>((resolve) => otherServer.listen(0, '127.0.0.1', resolve))
    const otherAddress = otherServer.address()
    if (!otherAddress || typeof otherAddress === 'string') throw new Error('Other server did not bind')
    const otherUrl = `http://127.0.0.1:${otherAddress.port}/blocked`
    try {
      const previewMessage = `${JSON.stringify({ type: 'message', id: 'project-preview-fixture', parentId: null, message: { role: 'assistant', content: [{ type: 'text', text: `\`\`\`apex-preview\n${JSON.stringify({ title: 'Actual project component', url })}\n\`\`\`` }] } })}\n`
      appendFileSync(fixtureSessionFile, previewMessage)
      appendFileSync(join(fixtureRoot, 'home', '.pi', 'agent', 'sessions', '--shared-project--', 'primary.jsonl'), previewMessage)
      await page.locator('.session-row-wrap').filter({ hasText: 'Hermetic desktop fixture' }).locator('.session-row').click()
      const card = page.getByRole('figure', { name: 'Project preview: Actual project component' })
      await expect(card.getByRole('button', { name: 'Load preview', exact: true })).toBeVisible()
      expect(requests).toBe(0)
      await expect(card.locator('webview')).toHaveCount(0)
      await card.getByRole('button', { name: 'Load preview', exact: true }).click()
      await expect.poll(() => app!.evaluate(({ webContents }, target) => webContents.getAllWebContents().some((contents) => contents.getURL() === target), url)).toBe(true)
      const guest = await app!.evaluateHandle(({ webContents }, target) => webContents.getAllWebContents().find((contents) => contents.getURL() === target), url)
      await expect.poll(() => guest.evaluate((contents) => contents!.executeJavaScript('document.querySelector("#result")?.textContent')), { timeout: 30_000 }).toBe('Collapsed')
      expect(await guest.evaluate((contents) => contents!.executeJavaScript('({apex:typeof window.apex, node:typeof require, opener:window.opener})'))).toEqual({ apex: 'undefined', node: 'undefined', opener: null })
      await guest.evaluate((contents) => contents!.executeJavaScript('document.querySelector("button").click()'))
      await expect.poll(() => guest.evaluate((contents) => contents!.executeJavaScript('document.querySelector("#result").textContent'))).toBe('Expanded')
      await card.getByRole('button', { name: 'Collapse', exact: true }).click()
      await card.getByRole('button', { name: 'Expand', exact: true }).click()
      expect(await guest.evaluate((contents) => contents!.executeJavaScript('document.querySelector("#result").textContent'))).toBe('Expanded')
      await card.getByRole('button', { name: 'Enlarge', exact: true }).click()
      expect(await card.locator('webview').evaluate((element) => element.getBoundingClientRect().height)).toBeCloseTo(640)
      expect(await guest.evaluate((contents, target) => contents!.executeJavaScript(`fetch(${JSON.stringify(target)}).then(()=>"allowed",()=>"blocked")`), otherUrl)).toBe('blocked')
      expect(leakedRequests).toBe(0)
      await page.screenshot({ path: 'tmp/project-preview-chat.png' })
      await page.locator('.session-row-wrap').filter({ hasText: 'Primary workspace fixture' }).locator('.session-row').click()
      await expect(card.getByRole('button', { name: 'Load preview', exact: true })).toBeVisible()
      await expect(card.locator('webview')).toHaveCount(0)
      await expect.poll(() => guest.evaluate((contents) => contents!.isDestroyed())).toBe(true)
      await guest.dispose()
      await card.getByRole('button', { name: 'Load preview', exact: true }).click()
      await expect.poll(() => app!.evaluate(({ webContents }, target) => webContents.getAllWebContents().some((contents) => contents.getURL() === target), url)).toBe(true)
      const secondGuest = await app!.evaluateHandle(({ webContents }, target) => webContents.getAllWebContents().find((contents) => contents.getURL() === target), url)
      await card.getByRole('button', { name: 'Stop preview', exact: true }).click()
      await expect(card.locator('webview')).toHaveCount(0)
      await expect.poll(() => secondGuest.evaluate((contents) => contents!.isDestroyed())).toBe(true)
      await secondGuest.dispose()
    } finally {
      await previewServer.close()
      await new Promise<void>((resolve) => otherServer.close(() => resolve()))
    }
  })

  test('creates and revisits conversation spaces', async () => {
    await page.getByRole('button', { name: 'Activity', exact: true }).click()
    await page.getByRole('button', { name: 'New space', exact: true }).click()
    await page.getByRole('textbox', { name: 'Name Required', exact: true }).fill('Conversation design')
    await page.getByRole('textbox', { name: 'Objective', exact: true }).fill('Make decisions in context')
    await page.getByRole('combobox', { name: 'Space project', exact: true }).click()
    await page.getByRole('option', { name: 'Multi-folder fixture', exact: true }).click()
    await page.getByRole('button', { name: 'Create space', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Conversation design', exact: true })).toBeVisible()
    await expect(page.getByText('Project: Multi-folder fixture', { exact: true })).toBeVisible()
    const inspector = page.getByRole('complementary', { name: 'Space details' })
    if (!await inspector.isVisible()) await page.getByRole('button', { name: 'Toggle inspector', exact: true }).click()
    await inspector.getByRole('button', { name: 'Edit objective', exact: true }).click()
    await inspector.getByRole('textbox', { name: 'Objective', exact: true }).fill('Keep decisions and results together')
    await inspector.getByRole('button', { name: 'Save', exact: true }).click()
    await expect.poll(() => page.evaluate(async () => (await window.apex.spaces.list())[0]?.objective)).toBe('Keep decisions and results together')
    await inspector.getByRole('button', { name: 'Manage linked threads', exact: true }).click()
    await inspector.getByRole('button', { name: 'Link Primary workspace fixture', exact: true }).click()
    await inspector.getByRole('button', { name: 'Done managing', exact: true }).click()
    await expect(inspector).toContainText('1 linked thread')
    await expect(inspector.getByText('Primary workspace fixture', { exact: true })).toHaveCount(0)
    await page.reload()
    await expect(page.locator('.app-shell')).toHaveAttribute('data-ready', 'true')
    await page.getByRole('button', { name: 'Activity', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Conversation design', exact: true })).toBeVisible()
    await expect(inspector.getByText('Keep decisions and results together')).toBeVisible()
    await expect(inspector).toContainText('1 linked thread')
    await expect(inspector.getByText('Primary workspace fixture', { exact: true })).toHaveCount(0)
    await inspector.getByRole('button', { name: 'Manage linked threads', exact: true }).click()
    await expect(inspector.getByRole('button', { name: 'Unlink Primary workspace fixture', exact: true })).toBeVisible()
    await inspector.getByRole('button', { name: 'Done managing', exact: true }).click()
    await page.getByRole('button', { name: 'Toggle inspector', exact: true }).click()
    await expect(inspector).toBeHidden()
    await expect(page.getByRole('combobox', { name: 'Message Chief of Staff' })).toBeVisible()
    await page.getByRole('button', { name: 'Toggle inspector', exact: true }).click()
    await expect(inspector).toBeVisible()
    const handle = page.getByRole('separator', { name: 'Resize inspector' })
    const before = Number(await handle.getAttribute('aria-valuenow'))
    await handle.focus()
    await page.keyboard.press('ArrowRight')
    await expect.poll(async () => Number(await handle.getAttribute('aria-valuenow'))).toBeLessThan(before)
    await page.getByRole('heading', { name: 'Conversation design', exact: true }).click()
    await app!.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(1) })
    await page.screenshot({ path: test.info().outputPath('conversation-spaces.png'), scale: 'css', fullPage: true })
    for (const panel of [page.getByRole('region', { name: 'Chief of Staff', exact: true }), inspector]) {
      const bounds = await panel.evaluate((element) => {
        const rect = element.getBoundingClientRect()
        return { right: rect.right, bottom: rect.bottom, viewportWidth: innerWidth, viewportHeight: innerHeight }
      })
      expect(bounds.right, JSON.stringify(bounds)).toBeLessThanOrEqual(bounds.viewportWidth + 1)
      expect(bounds.bottom, JSON.stringify(bounds)).toBeLessThanOrEqual(bounds.viewportHeight + 1)
    }
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
    await page.screenshot({ path: test.info().outputPath('conversation-spaces-dark.png'), scale: 'css', fullPage: true })
    await page.setViewportSize({ width: 900, height: 780 })
    await expect(inspector).toBeVisible()
    await expect(page.locator('.sidebar')).toHaveCount(0)
    await expect(page.locator('.activity-main')).not.toHaveAttribute('inert', '')
    await page.setViewportSize({ width: 800, height: 780 })
    await handle.press('Home')
    await expect(handle).toHaveAttribute('aria-valuenow', '280')
    await expect(page.locator('.activity-main')).toHaveAttribute('inert', '')
    await expect(inspector).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('conversation-spaces-compact.png'), scale: 'css', fullPage: true })
    await page.keyboard.press('Escape')
    await expect(inspector).toBeHidden()
    await expect(page.locator('.activity-main')).not.toHaveAttribute('inert', '')
  })

  test('restores a busy chat with activity received before and during a session switch', async () => {
    const first = page.locator('.session-row[title="Hermetic desktop fixture"]')
    const other = page.locator('.session-row[title="Ownership peer fixture"]')
    const chat = page.locator('.session-workspace .transcript')
    await first.click()
    const composer = page.getByRole('combobox', { name: 'Message Pi' })
    await composer.fill('stay busy tool until I return')
    await composer.press('Enter')
    await expect(chat).toContainText('npm test')
    const runtimeId = await page.evaluate(async () => (await window.apex!.agent.list()).find((runtime) => runtime.isStreaming)?.runtimeId)
    if (!runtimeId) throw new Error('Busy fixture runtime was not attached')
    appendFileSync(fixtureSessionFile, `${JSON.stringify({ type: 'message', id: 'switch-user', parentId: 'fixture-goal-summary',
      message: { role: 'user', content: 'stay busy tool until I return', timestamp: Date.now() } })}\n`)
    await other.click()
    await expect(chat).toHaveCount(1)
    await expect(chat).toContainText('Ownership peer fixture')
    await expect(chat).not.toContainText('stay busy tool until I return')
    await app!.evaluate(({ BrowserWindow }, runtimeId) => {
      BrowserWindow.getAllWindows()[0].webContents.send('agent:event', { runtimeId, event: {
        type: 'tool_execution_update', toolName: 'antigravity_acp_turn', toolCallId: 'switch-test',
        partialResult: { details: { acpReply: true }, content: [{ type: 'text', text: 'Partial reply while away' }] },
      } })
    }, runtimeId)
    await expect(chat).not.toContainText('Partial reply while away')
    await first.click()
    await expect(chat).toHaveCount(1)
    await expect(chat).toContainText('Partial reply while away')
    await expect(chat).toContainText('npm test')
    await expect(chat.getByText('stay busy tool until I return', { exact: true })).toHaveCount(1)
    await expect(page.getByRole('button', { name: 'Stop Pi' })).toBeVisible()

    await other.click()
    await expect(chat).toHaveCount(1)
    await expect(chat).toContainText('Ownership peer fixture')
    appendFileSync(fixtureSessionFile, `${JSON.stringify({ type: 'message', id: 'switch-final', parentId: 'switch-user',
      message: { role: 'assistant', content: 'Persisted final reply', timestamp: Date.now() } })}\n`)
    await page.evaluate((id) => window.apex!.agent.stop(id), runtimeId)
    await first.click()
    await expect(chat).toHaveCount(1)
    await expect(chat.getByText('Persisted final reply', { exact: true })).toHaveCount(1)
    await expect(chat.getByText('stay busy tool until I return', { exact: true })).toHaveCount(1)
    await expect(chat).not.toContainText('Partial reply while away')
  })

  test('holds a short scrollback through live output and follows the queue after jumping to latest', async () => {
    await page.locator('.session-row[title="Hermetic desktop fixture"]').click()
    const composer = page.getByRole('combobox', { name: 'Message Pi' })
    const chat = page.locator('.session-workspace .transcript')
    const gap = () => chat.evaluate((el) => Math.abs(el.scrollHeight - el.scrollTop - el.clientHeight))
    await composer.fill('stay busy tool until the review finishes')
    await composer.press('Enter')
    await expect(chat).toContainText('npm test')
    const runtimeId = await page.evaluate(async () => (await window.apex.agent.list()).find((runtime) => runtime.isStreaming)?.runtimeId)
    if (!runtimeId) throw new Error('Missing streaming fixture runtime')
    const append = (delta: string) => app!.evaluate(({ BrowserWindow }, update) => {
      BrowserWindow.getAllWindows()[0].webContents.send('agent:event', {
        runtimeId: update.runtimeId,
        event: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: update.delta } },
      })
    }, { runtimeId, delta })
    await append(Array.from({ length: 50 }, (_, i) => `${i + 1}. Review step ${i + 1}`).join('\n') + '\n\n')
    await expect(chat).toContainText('Review step 50')
    await expect.poll(gap).toBeLessThan(2)
    const status = page.locator('.session-workspace .transcript + * .work-disclosure__status')
    await expect(status).toHaveText('Writing reply')
    const rowHeight = () => status.evaluate((el) => el.parentElement!.getBoundingClientRect().height)
    const pinnedHeight = await rowHeight()
    // Chromium rounds CSS pixels at fractional zoom.
    expect(pinnedHeight).toBeCloseTo(38, 0)
    const bottomPadding = () => chat.evaluate((el) => parseFloat(getComputedStyle(el).paddingBottom))
    await expect.poll(bottomPadding).toBeCloseTo(12, 0)
    const jump = page.getByRole('button', { name: 'Jump to latest' })
    await expect(jump).toBeHidden()
    const checkJump = async () => {
      await expect(jump).toBeVisible()
      const pane = await chat.boundingBox()
      const button = await jump.boundingBox()
      const label = await status.boundingBox()
      expect(button!.x + button!.width / 2).toBeCloseTo(pane!.x + pane!.width / 2, 0)
      expect(label!.x + label!.width).toBeLessThanOrEqual(button!.x)
      expect(await rowHeight()).toBeCloseTo(pinnedHeight, 1)
    }
    const anchor = await chat.evaluate((el) => { el.scrollTop -= 60; return el.scrollTop })
    await checkJump()
    await append('More output while reading earlier steps.\n\n')
    await expect(chat).toContainText('More output while reading earlier steps.')
    expect(await chat.evaluate((el) => el.scrollTop)).toBeCloseTo(anchor, 0)
    await jump.press('Enter')
    await expect(jump).toBeHidden()
    expect(await rowHeight()).toBeCloseTo(pinnedHeight, 1)
    await expect.poll(gap).toBeLessThan(2)

    await composer.fill('Handle this later')
    await composer.press('Control+Enter')
    await expect(page.getByRole('region', { name: 'Queued messages' })).toContainText('Handle this later')
    await expect.poll(bottomPadding).toBeCloseTo(16, 0)
    await expect.poll(gap).toBeLessThan(2)
    await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(500, 700))
    await expect(page.locator('.sidebar')).toBeHidden()
    // At this width the inspector is a drawer over the chat.
    await page.getByRole('button', { name: 'Toggle inspector', exact: true }).click()
    await expect(page.locator('.inspector')).toBeHidden()
    await app!.evaluate(({ BrowserWindow }, id) => {
      BrowserWindow.getAllWindows()[0].webContents.send('agent:event', {
        runtimeId: id,
        event: { type: 'tool_execution_start', toolCallId: 'long-preview', toolName: 'bash', args: { command: 'npm test -- tests/frontend/transcript-live-status.test.tsx tests/frontend/transcript-rendering.test.ts' } },
      })
    }, runtimeId)
    await expect(status).toContainText('Running bash: npm test')
    await expect.poll(gap).toBeLessThan(2)
    await chat.evaluate((el) => { el.scrollTop -= 60 })
    await checkJump()
    await jump.press('Enter')
    await expect.poll(gap).toBeLessThan(2)
    await composer.fill('Change direction now')
    await page.getByRole('button', { name: 'Stop Pi' }).click({ trial: true })
    await page.getByRole('button', { name: 'Steer this run' }).click()
    const marker = join(fixtureRoot, 'steer-args.json')
    await expect.poll(() => existsSync(marker)).toBe(true)
    expect(JSON.parse(readFileSync(marker, 'utf8'))).toMatchObject({ type: 'steer', message: 'Change direction now' })
  })

  test('steers the active turn with Enter and queues with Ctrl+Enter', async () => {
    await page.locator('.session-row-wrap').filter({ hasText: 'Hermetic desktop fixture' }).locator('.session-row').click()
    const composer = page.getByRole('combobox', { name: 'Message Pi' })
    await composer.fill('stay busy while I steer')
    await composer.press('Enter')
    await expect(page.getByRole('button', { name: 'Stop Pi' })).toBeVisible()
    await expect(page.getByRole('region', { name: 'Running', exact: true }).locator('.sidebar-attention__row').filter({ hasText: 'Hermetic desktop fixture' })).toBeVisible()
    await expect(page.locator('.project-group').filter({ has: page.locator('.session-row-wrap').filter({ hasText: 'Hermetic desktop fixture' }) }).getByRole('img', { name: 'Agent working' })).toBeVisible()

    // The sidebar starts optimistically. Queue against a running fixture, not its launch.
    await expect.poll(() => existsSync(join(fixtureRoot, 'prompt-args.json'))).toBe(true)
    await expect(page.getByRole('button', { name: 'Steer this run' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Queue message', exact: true })).toHaveCount(0)
    await composer.fill('send this queued task now')
    await composer.press('Control+Enter')
    const queuedTray = page.getByRole('region', { name: 'Queued messages' })
    await queuedTray.locator('.composer-queue__item').hover()
    await expect(queuedTray.locator('.composer-queue__actions')).toHaveCSS('opacity', '1')
    await expect(queuedTray.locator('.composer-queue__item')).toHaveCount(1)
    const sendImmediately = queuedTray.getByRole('button', { name: /^Send queued message immediately:/ })
    await expect(sendImmediately).toHaveAttribute('title', 'Send queued message immediately')
    await sendImmediately.click()
    await expect(queuedTray.locator('.composer-queue__item')).toHaveCount(0)
    const queuedSteerMarker = join(fixtureRoot, 'steer-args.json')
    await expect.poll(() => existsSync(queuedSteerMarker)).toBe(true)
    expect(JSON.parse(readFileSync(queuedSteerMarker, 'utf8'))).toMatchObject({ type: 'steer', message: 'send this queued task now' })
    await composer.fill('change direction now')
    await composer.press('Enter')
    await expect(page.locator('.message--user').filter({ hasText: 'change direction now' })).toBeVisible()
    const marker = join(fixtureRoot, 'steer-args.json')
    await expect.poll(() => {
      if (!existsSync(marker)) return ''
      return JSON.parse(readFileSync(marker, 'utf8')).message
    }).toBe('change direction now')
    expect(JSON.parse(readFileSync(marker, 'utf8'))).toMatchObject({ type: 'steer', message: 'change direction now' })
    await expect(composer).toHaveValue('')
  })

  test('admits a queued prompt across the Pi terminal-event barrier', async () => {
    await page.locator('.session-row-wrap').filter({ hasText: 'Hermetic desktop fixture' }).locator('.session-row').click()
    const composer = page.getByRole('combobox', { name: 'Message Pi' })
    await composer.fill('barrier turn')
    await composer.press('Enter')
    await expect.poll(() => existsSync(join(fixtureRoot, 'prompt-admission-barrier-started'))).toBe(true)
    await expect(page.getByRole('button', { name: 'Stop Pi' })).toBeVisible()

    await composer.fill('barrier follow-up')
    await composer.press('Control+Enter')
    const queuedTray = page.getByRole('region', { name: 'Queued messages' })
    await expect(queuedTray.locator('.composer-queue__item')).toHaveCount(1)

    await page.getByRole('button', { name: 'Active mode and models' }).click()
    const overview = page.getByRole('dialog', { name: 'Active mode and models' })
    await overview.getByRole('button', { name: /^Model:/ }).click()
    await page.getByRole('option', { name: /GPT Fixture/ }).click()
    await overview.getByRole('radio', { name: 'High', exact: true }).click()
    await expect(overview.getByRole('radio', { name: 'High', exact: true })).toBeChecked()
    await expect(page.getByRole('button', { name: 'Stop Pi' })).toBeVisible()
    await page.keyboard.press('Escape')

    writeFileSync(join(fixtureRoot, 'prompt-admission-barrier-release'), 'release')
    const acceptedPath = join(fixtureRoot, 'prompt-admission-barrier-accepted')
    await expect.poll(() => existsSync(acceptedPath) ? readFileSync(acceptedPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []).toEqual([
      { message: 'finishing turn', model: 'fixture-model', thinkingLevel: 'medium' },
      expect.objectContaining({ type: 'prompt', message: 'barrier follow-up', model: 'gpt-fixture', thinkingLevel: 'high' }),
    ])
    await expect(queuedTray.locator('.composer-queue__item')).toHaveCount(0)
    await expect(page.locator('.message--user').filter({ hasText: 'barrier follow-up' })).toHaveCount(1)
    await expect(page.locator('.message--activity').filter({ hasText: 'Cannot send prompt' })).toHaveCount(0)

    await composer.fill('barrier follow-up sent manually')
    await composer.press('Enter')
    await expect.poll(() => JSON.parse(readFileSync(acceptedPath, 'utf8').trim().split('\n').at(-1)!)).toMatchObject({
      type: 'prompt', message: 'barrier follow-up sent manually', model: 'gpt-fixture', thinkingLevel: 'high',
    })
  })

  test('centers the compact context-usage dial', async () => {
    await page.locator('.session-row-wrap').filter({ hasText: 'Hermetic desktop fixture' }).locator('.session-row').click()
    const dial = page.getByRole('meter', { name: 'Context usage' })
    await expect(dial).toBeVisible()
    const composer = page.getByRole('combobox', { name: 'Message Pi' })
    await composer.fill('Refresh context usage')
    await composer.press('Enter')
    await expect(dial).toHaveText('12')
    await expect(dial).toHaveAttribute('title', '12,000 / 100,000 tokens \u00b7 $0.42 session cost')
    const offset = await dial.evaluate((node) => {
      const textNodes = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
      let textNode = textNodes.nextNode()
      while (textNode && textNode.textContent?.trim() !== '12') textNode = textNodes.nextNode()
      if (!textNode) throw new Error('Missing context dial text')
      const dialRect = node.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(textNode)
      const textRect = range.getBoundingClientRect()
      return {
        x: (textRect.left + textRect.right - dialRect.left - dialRect.right) / 2,
        y: (textRect.top + textRect.bottom - dialRect.top - dialRect.bottom) / 2,
      }
    })
    expect(Math.abs(offset.x)).toBeLessThanOrEqual(0.5)
    expect(Math.abs(offset.y)).toBeLessThanOrEqual(0.5)
  })

  test('picks, previews, and removes an image in the composer', async () => {
    await page.locator('.session-row-wrap').filter({ hasText: 'Hermetic desktop fixture' }).locator('.session-row').click()
    const imagePath = join(fixtureRoot, 'picker.png')
    writeFileSync(imagePath, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'))

    await page.getByRole('button', { name: 'Add context' }).click()
    const fileChooser = page.waitForEvent('filechooser')
    await page.getByRole('option', { name: /Add files/ }).click()
    await (await fileChooser).setFiles(imagePath)
    await expect(page.locator('.composer-attachment').filter({ hasText: 'picker.png' })).toBeVisible()
    await expect(page.locator('.composer p[role="status"]')).toHaveText('1 file attached.')
    await page.getByRole('button', { name: 'Remove picker.png' }).click()
    await expect(page.locator('.composer-attachment').filter({ hasText: 'picker.png' })).toHaveCount(0)

    const cwd = JSON.parse(readFileSync(fixtureSessionFile, 'utf8').split('\n')[0]).cwd as string
    writeFileSync(join(cwd, 'design.png'), readFileSync(imagePath))
    await expect(page.evaluate(async ({ cwd, path }) => window.apex.app.readWorkspaceImage(cwd, path), { cwd, path: imagePath })).rejects.toThrow(/outside/)
    const imageData = readFileSync(imagePath).toString('base64')
    appendFileSync(fixtureSessionFile, [
      JSON.stringify({ type: 'message', id: 'visual-assistant', parentId: 'fixture-goal-summary', message: { role: 'assistant', content: [{ type: 'text', text: 'Design preview\n\n![Workspace design](design.png)' }, { type: 'toolCall', id: 'visual-capture', name: 'browser_screenshot' }] } }),
      JSON.stringify({ type: 'message', id: 'visual-result', parentId: 'visual-assistant', message: { role: 'toolResult', toolCallId: 'visual-capture', toolName: 'browser_screenshot', content: [{ type: 'text', text: 'Captured page' }, { type: 'image', mimeType: 'image/png', data: imageData }] } }),
      '',
    ].join('\n'))
    await page.reload()
    await page.locator('.session-row-wrap').filter({ hasText: 'Hermetic desktop fixture' }).locator('.session-row').click()
    // Hidden windows draw about one frame a second, so the outgoing transcript copy takes seconds to leave.
    await expect(page.locator('.transcript')).toHaveCount(1, { timeout: 20_000 })
    const design = page.getByAltText('Workspace design')
    await expect(design).toBeVisible()
    await expect.poll(() => design.evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    await expect(page.locator('.message--assistant .image-part')).toHaveCount(2)
    await design.click()
    await expect(page.getByRole('dialog', { name: 'Expanded image' })).toBeVisible()
    await page.getByRole('button', { name: 'Close expanded image' }).click()
  })

  test('stages a /deepen result in the originating composer without sending or overwriting a draft', async () => {
    const session = (title: string) => page.locator('.session-row-wrap').filter({ hasText: title }).locator('.session-row')
    const textarea = page.locator('.composer textarea')
    await session('Hermetic desktop fixture').click()
    await textarea.fill('/deepen fixture draft')
    await page.locator('.composer').getByRole('button', { name: 'Send message', exact: true }).click()
    await expect.poll(() => existsSync(join(fixtureRoot, 'prompt-admission-barrier-started'))).toBe(true)
    await expect(textarea).toBeEnabled()
    await textarea.fill('Keep this draft')

    await session('Primary workspace fixture').click()
    await expect(textarea).toHaveValue('')
    await page.evaluate(() => {
      const unsubscribe = window.apex.agent.onEvent(({ event }) => {
        if (event.type !== 'extension_ui_request' || event.id !== 'deepen-editor') return
        unsubscribe()
        if (typeof event.sessionFile === 'string') sessionStorage.setItem('fixture-editor-session', event.sessionFile)
      })
    })
    writeFileSync(join(fixtureRoot, 'prompt-admission-barrier-release'), 'release')
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('fixture-editor-session'))).toBe(fixtureSessionFile)
    await expect(textarea).toHaveValue('')

    await session('Hermetic desktop fixture').click()
    await expect(textarea).toHaveValue('Grounded fixture draft\nSecond line\n\nKeep this draft')
    await session('Primary workspace fixture').click()
    await expect(textarea).toHaveValue('')
    await session('Hermetic desktop fixture').click()
    await expect(textarea).toHaveValue('Grounded fixture draft\nSecond line\n\nKeep this draft')
    expect(existsSync(join(fixtureRoot, 'prompt-args.json'))).toBe(false)
  })

  test('restores a pasted image and text when input is intercepted, then sends both on retry', async () => {
    await page.locator('.session-row-wrap').filter({ hasText: 'Hermetic desktop fixture' }).locator('.session-row').click()
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    const composer = page.locator('.composer')
    const textarea = composer.locator('textarea')
    await textarea.fill('fixture-intercepted-image: explain this screenshot')
    await textarea.evaluate((element, data) => {
      const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0))
      const clipboardData = new DataTransfer()
      clipboardData.items.add(new File([bytes], 'pasted.png', { type: 'image/png' }))
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
    }, png)
    await expect(composer.locator('.composer-attachment')).toContainText('pasted.png')
    await composer.getByRole('button', { name: 'Send message', exact: true }).click()
    await expect(composer.getByRole('alert')).toContainText('An extension handled this input')
    await expect(composer.getByRole('alert')).toContainText('Your draft and images were restored')
    await expect(textarea).toHaveValue('fixture-intercepted-image: explain this screenshot')
    await expect(composer.locator('.composer-attachment')).toContainText('pasted.png')
    const intercepted = JSON.parse(readFileSync(join(fixtureRoot, 'intercepted-image-args.json'), 'utf8'))
    expect(intercepted.images).toEqual([{ type: 'image', mimeType: 'image/png', data: png }])
    expect(readFileSync(fixtureSessionFile, 'utf8')).not.toContain('fixture-intercepted-image')

    await textarea.fill('fixture-image-delivered: explain this screenshot')
    await composer.getByRole('button', { name: 'Send message', exact: true }).click()
    await expect.poll(() => existsSync(join(fixtureRoot, 'prompt-args.json'))).toBe(true)
    const delivered = JSON.parse(readFileSync(join(fixtureRoot, 'prompt-args.json'), 'utf8'))
    expect(delivered.message).toBe('fixture-image-delivered: explain this screenshot')
    expect(delivered.images).toEqual([{ type: 'image', mimeType: 'image/png', data: png }])
    await expect(textarea).toHaveValue('')
    await expect(composer.locator('.composer-attachment')).toHaveCount(0)
    await expect.poll(() => readFileSync(fixtureSessionFile, 'utf8')).toContain('fixture-image-delivered')
  })

  test('keeps composer footer compact and renders Chat settings popovers unclipped in top layer', async () => {
    await page.locator('.session-row-wrap').filter({ hasText: 'Hermetic desktop fixture' }).locator('.session-row').click()
    await page.locator('.conversation-column').evaluate((node) => {
      node.style.flex = '0 0 300px'
      const pane = node.querySelector<HTMLElement>('.conversation-pane')
      if (pane) pane.style.minWidth = '0'
    })

    const controlBounds = await page.locator('.composer__footer').evaluate((footer) => {
      const controls = footer.querySelector<HTMLElement>('.composer__controls')!
      const actions = footer.querySelector<HTMLElement>('.composer__actions')!
      const controlsRect = controls.getBoundingClientRect()
      const actionsRect = actions.getBoundingClientRect()
      return { controlsRight: controlsRect.right, actionsLeft: actionsRect.left }
    })
    expect(controlBounds.controlsRight).toBeLessThanOrEqual(controlBounds.actionsLeft)

    await page.getByRole('button', { name: 'Chat settings' }).click()
    const dialog = page.getByRole('dialog', { name: 'Chat settings' })
    await expect(dialog).toBeVisible()

    const fieldMetrics = await dialog.evaluate((el) => {
      const triggers = [
        el.querySelector<HTMLElement>('.model-picker__trigger'),
        el.querySelector<HTMLElement>('.select-control[title="Reasoning effort"]'),
        el.querySelector<HTMLElement>('.select-control[title="Reasoning effort"] [role="combobox"]'),
        el.querySelector<HTMLElement>('.worktree-picker__trigger'),
      ]
      return {
        dialogWidth: el.getBoundingClientRect().width,
        widths: triggers.map((node) => Math.round(node?.getBoundingClientRect().width ?? 0)),
        heights: triggers.map((node) => Math.round(node?.getBoundingClientRect().height ?? 0)),
      }
    })
    // The combobox at index 2 sits inside the padded reasoning control.
    for (const width of fieldMetrics.widths.filter((_, index) => index !== 2)) expect(width).toBeGreaterThanOrEqual(260)
    expect(fieldMetrics.widths[2]).toBeGreaterThanOrEqual(240)
    expect(fieldMetrics.heights[0]).toBe(32)
    expect(fieldMetrics.heights[1]).toBe(32)
    expect(fieldMetrics.heights[3]).toBe(32)

    const modelTrigger = dialog.locator('.model-picker__trigger')
    await modelTrigger.click()
    const modelBounds = await dialog.locator('.model-picker__popover').evaluate((popover) => {
      const rect = popover.getBoundingClientRect()
      const dialogRect = popover.closest('dialog')!.getBoundingClientRect()
      const probeX = Math.round(rect.left + Math.min(rect.width / 2, 120))
      const probeY = Math.round(rect.bottom - 8)
      const hit = document.elementFromPoint(probeX, probeY)
      return {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        dialogBottom: dialogRect.bottom,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        inTopLayer: popover.closest('[popover]')?.matches(':popover-open') ?? false,
        hitInsidePopover: Boolean(hit && popover.contains(hit)),
      }
    })
    expect(modelBounds.inTopLayer).toBe(true)
    expect(modelBounds.hitInsidePopover).toBe(true)
    expect(modelBounds.left).toBeGreaterThanOrEqual(0)
    expect(modelBounds.right).toBeLessThanOrEqual(modelBounds.viewportWidth + 0.5)
    expect(modelBounds.top).toBeGreaterThanOrEqual(0)
    expect(modelBounds.bottom).toBeLessThanOrEqual(modelBounds.viewportHeight + 0.5)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeVisible()

    await dialog.getByRole('button', { name: /^Checkout:/ }).click()
    const menuBounds = await dialog.getByRole('menu', { name: 'Git worktrees' }).evaluate((menu) => {
      const menuRect = menu.getBoundingClientRect()
      const dialogRect = menu.closest('dialog')!.getBoundingClientRect()
      // In an anchored dock the menu may flip above checkout and escape through
      // the right edge instead. Hit-test the part outside the parent dialog.
      const probeX = Math.round(menuRect.right > dialogRect.right + 8 ? menuRect.right - 8 : menuRect.left + 8)
      const probeY = Math.round(menuRect.top < dialogRect.top - 8 ? menuRect.top + 8 : menuRect.bottom - 8)
      const hit = document.elementFromPoint(probeX, probeY)
      return {
        menuLeft: menuRect.left,
        menuRight: menuRect.right,
        menuTop: menuRect.top,
        menuBottom: menuRect.bottom,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        inTopLayer: menu.closest('[popover]')?.matches(':popover-open') ?? false,
        extendsPastDialog: probeX < dialogRect.left || probeX > dialogRect.right || probeY < dialogRect.top || probeY > dialogRect.bottom,
        hitInsideMenu: Boolean(hit && menu.contains(hit)),
      }
    })
    expect(menuBounds.inTopLayer).toBe(true)
    expect(menuBounds.extendsPastDialog).toBe(true)
    expect(menuBounds.hitInsideMenu).toBe(true)
    expect(menuBounds.menuTop).toBeGreaterThanOrEqual(0)
    expect(menuBounds.menuLeft).toBeGreaterThanOrEqual(0)
    expect(menuBounds.menuRight).toBeLessThanOrEqual(menuBounds.viewportWidth + 0.5)
    expect(menuBounds.menuBottom).toBeLessThanOrEqual(menuBounds.viewportHeight + 0.5)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeVisible()

    const reasoning = dialog.locator('.select-control').filter({ has: page.getByRole('combobox', { name: 'Reasoning effort' }) })
    await reasoning.getByRole('combobox', { name: 'Reasoning effort' }).click()
    const selectBounds = await page.getByRole('listbox', { name: 'Reasoning effort' }).evaluate(async (listbox) => {
      const popup = listbox.closest<HTMLElement>('.astryx-selector-popup') ?? listbox
      const layer = listbox.closest<HTMLElement>('[data-astryx-layer-root]') ?? popup
      await Promise.all([...popup.getAnimations(), ...layer.getAnimations()].map((anim) => anim.finished.catch(() => undefined)))
      const popupRect = popup.getBoundingClientRect()
      return {
        popupLeft: popupRect.left,
        popupRight: popupRect.right,
        popupWidth: popupRect.width,
        popupBottom: popupRect.bottom,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      }
    })
    expect(selectBounds.popupWidth).toBeLessThanOrEqual(320.5)
    expect(selectBounds.popupLeft).toBeGreaterThanOrEqual(0)
    expect(selectBounds.popupRight).toBeLessThanOrEqual(selectBounds.viewportWidth + 0.5)
    expect(selectBounds.popupBottom).toBeLessThanOrEqual(selectBounds.viewportHeight + 0.5)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
  })

  test('loads the sandboxed preload bridge and hermetic service data', async () => {
    const bridge = await page.evaluate(() => {
      const bridge = window.apex
      const voice = bridge.voice
      return { type: typeof bridge, groups: Object.keys(bridge).sort(), voiceMethods: Object.keys(voice).sort() }
    })
    expect(bridge.type).toBe('object')
    expect(bridge.groups).toEqual(['agent', 'app', 'backgroundJobs', 'browser', 'composerAutocomplete', 'coordinator', 'design', 'desktopUi', 'editorAutocomplete', 'editorBridge', 'editorTools', 'git', 'handoffs', 'mcpHub', 'nativeHarnesses', 'pets', 'plugins', 'projects', 'providers', 'quota', 'runtime', 'schedules', 'sessions', 'settings', 'spaces', 'specialists', 'terminal', 'updates', 'voice'])
    expect(bridge.voiceMethods).toContain('testSelfHosted')
    const updateMenu = await app!.evaluate(({ Menu }) => {
      const parents = Menu.getApplicationMenu()?.items ?? []
      const parent = parents.find((item) => item.submenu?.items.some((child) => child.label === 'Check for Updates…'))
      return { found: Boolean(parent), parent: parent?.label, platform: process.platform }
    })
    expect(updateMenu.found).toBe(true)
    expect(updateMenu.parent).toBe(updateMenu.platform === 'darwin' ? 'Apex' : 'Help')
    await expect(page.evaluate(() => window.apex.updates.getState())).resolves.toMatchObject({ phase: 'unsupported' })
    const credentialStatus = await page.evaluate(() => window.apex.voice.credentialStatus())
    expect(typeof credentialStatus.storage.available).toBe('boolean')
    if (!credentialStatus.storage.available) expect(credentialStatus.storage.message).toMatch(/secure|credential|keyring|kwallet/i)
    const invalidSelfHostedTest = await page.evaluate(async () => {
      try { await window.apex.voice.testSelfHosted({ url: '', model: '' }); return '' }
      catch (error) { return String(error) }
    })
    expect(invalidSelfHostedTest).toMatch(/too short|Invalid URL/)
    await expect.poll(() => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every((window) => !window.isVisible()))).toBe(true)
    await expect(page.locator('.sidebar__brand')).toHaveCount(0)
    await expect(page.locator('.sidebar-update')).toHaveCount(0)
    await expect(page.locator('.app-rail').getByRole('button', { name: /^Settings/ })).toBeVisible()
    await page.locator('.session-row-wrap', { hasText: 'Hermetic desktop fixture' }).click()
    await expect.poll(async () => (await page.evaluate(() => window.apex.agent.list()))
      .some((runtime) => runtime.sessionFile === fixtureSessionFile)).toBe(true)
    expect(existsSync(join(fixtureRoot, 'prompt-args.json'))).toBe(false)
    await page.screenshot({ path: test.info().outputPath('sidebar-ready.png') })
  })

  test('places the docked sidebar toggle before the toolbar identity', async () => {
    const sidebar = page.locator('.sidebar')
    const toolbar = page.locator('.title-toolbar')
    const trigger = toolbar.getByRole('button', { name: /Hide sidebar/ })
    await expect(trigger).toBeVisible()
    expect(await trigger.evaluate((node) => node.getBoundingClientRect().right <= node.closest('.title-toolbar')!.querySelector('.title-toolbar__identity')!.getBoundingClientRect().left)).toBe(true)
    await expect(sidebar.getByRole('button', { name: 'Session history' })).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('navigation-rail.png'), scale: 'css' })
    await trigger.click()
    await expect(toolbar.getByRole('button', { name: 'Session history' })).toBeVisible()
    await expect(toolbar.getByRole('button', { name: /^New session/ })).toBeVisible()
    await expect(page.locator('.app-rail').getByRole('button', { name: 'Projects' })).toBeVisible()
    await toolbar.getByRole('button', { name: /Show sidebar/ }).click()
    await expect(sidebar).toBeVisible()
    await expect(sidebar.locator('.sidebar__toggle')).toHaveCount(0)
  })

  test('returns to the same draft from workspace pages, the command palette and a compact sidebar', async () => {
    const composer = page.locator('.composer textarea')
    const back = page.getByRole('button', { name: 'Back to session', exact: true })
    const draft = 'Continue the current conversation'
    await page.locator('.session-row[title="Hermetic desktop fixture"]').click()
    await composer.fill(draft)
    await page.getByRole('button', { name: 'Projects', exact: true }).click()
    await expect(back).toBeVisible()
    await page.keyboard.press('Control+k')
    const palette = page.getByRole('dialog', { name: 'Command palette' })
    await expect(palette.getByRole('option', { selected: true })).toContainText('Hermetic desktop fixture')
    await page.keyboard.press('Escape')
    await expect(palette).toBeHidden()
    await expect(back).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(composer).toBeFocused()
    await expect(composer).toHaveValue(draft)

    await page.getByRole('button', { name: 'Scheduled', exact: true }).click()
    await expect(back).toBeVisible()
    await page.keyboard.press('Control+k')
    await expect(palette.getByRole('combobox')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(composer).toBeFocused()
    await expect(composer).toHaveValue(draft)

    await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(700, 660))
    await expect(page.locator('.sidebar')).toBeHidden()
    await expect(page.locator('.composer').getByRole('button', { name: 'Open realtime voice' })).toBeVisible()
    const tools = page.getByRole('button', { name: 'Project tools' })
    await tools.click()
    await expect(page.getByRole('menuitem', { name: /Toggle terminal/ })).toBeVisible()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Control+b')
    await expect(page.locator('.sidebar__toggle')).toBeVisible()
    await page.getByRole('button', { name: 'Quota', exact: true }).click()
    await expect(page.locator('.sidebar')).toBeHidden()
    await back.click()
    await expect(composer).toBeFocused()
    await expect(composer).toHaveValue(draft)
    await page.keyboard.type(' here')
    await expect(composer).toHaveValue(draft + ' here')

    await page.keyboard.press('Control+4')
    const inspector = page.getByRole('complementary', { name: 'Session inspector' })
    await expect(inspector.getByRole('tab', { name: 'Files', selected: true })).toBeVisible()
    const bounds = await inspector.evaluate((panel) => {
      const { left, right } = panel.getBoundingClientRect()
      return { left, right, railEdge: document.querySelector('.app-rail')?.getBoundingClientRect().right, viewport: innerWidth }
    })
    expect(bounds.left).toBeGreaterThan((bounds.railEdge ?? 0) + 40)
    expect(Math.abs(bounds.right - bounds.viewport)).toBeLessThan(1)
  })

  test('opens General settings when the main process requests Settings', async () => {
    await page.locator('.app-rail').getByRole('button', { name: /^Settings/ }).click()
    await page.getByRole('button', { name: 'Appearance', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Theme' })).toBeVisible()

    await app!.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send('app:open-settings')
    })

    await expect(page.getByRole('heading', { name: 'General', exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Session defaults', exact: true })).toBeVisible()
  })

  test('uses the branch checkout picker after changing the global checkout style', async () => {
    await page.locator('.app-rail').getByRole('button', { name: /^Settings/ }).click()
    const checkoutStyle = page.getByRole('combobox', { name: 'Git checkout style' })
    await checkoutStyle.click()
    await page.getByRole('option', { name: 'Branches', exact: true }).click()
    await page.getByRole('button', { name: 'Back to session' }).click()

    await page.getByRole('button', { name: 'Chat settings' }).click()
    await page.getByRole('button', { name: /^Checkout:/ }).click()
    const branchMenu = page.getByRole('menu', { name: 'Git branches' })
    await expect(branchMenu).toBeVisible()
    await expect(branchMenu.getByRole('menuitemradio').filter({ hasText: 'feature/e2e' })).toBeVisible()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
  })

  test('returns from settings with its back button, New session, Escape, and Ctrl+W', async () => {
    const openSettings = async () => {
      await page.locator('.app-rail').getByRole('button', { name: /^Settings/ }).click()
      await expect(page.getByRole('heading', { name: 'General' })).toBeVisible()
    }

    await openSettings()
    await page.getByRole('button', { name: 'Back to session' }).click()
    await expect(page.getByRole('combobox', { name: 'Message Pi' })).toBeVisible()

    await openSettings()
    await page.locator('.sidebar__title-actions').getByRole('button', { name: /^New session/ }).click()
    await expect(page.getByRole('combobox', { name: 'Message Pi' })).toBeVisible()

    await openSettings()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('combobox', { name: 'Message Pi' })).toBeVisible()

    await openSettings()
    await page.keyboard.press('Control+w')
    await expect(page.getByRole('combobox', { name: 'Message Pi' })).toBeVisible()
  })

  test('keeps the application shell fixed when focus reveals root overflow', async () => {
    const layout = await page.evaluate(() => {
      const root = document.getElementById('root')
      const shell = document.querySelector<HTMLElement>('.app-shell')
      if (!root || !shell) throw new Error('Application shell is missing')

      const probe = document.createElement('button')
      probe.type = 'button'
      probe.textContent = 'Root overflow focus probe'
      root.append(probe)

      try {
        const initialShellTop = shell.getBoundingClientRect().top
        probe.focus()
        probe.scrollIntoView({ block: 'end' })
        return {
          activeElement: document.activeElement === probe,
          clientHeight: root.clientHeight,
          overflow: getComputedStyle(root).overflow,
          scrollHeight: root.scrollHeight,
          scrollTop: root.scrollTop,
          initialShellTop,
          shellTop: shell.getBoundingClientRect().top,
        }
      } finally {
        probe.remove()
      }
    })

    expect(layout.activeElement).toBe(true)
    expect(layout.overflow).toBe('clip')
    expect(layout.scrollHeight).toBeGreaterThan(layout.clientHeight)
    expect(layout.scrollTop).toBe(0)
    expect(layout.shellTop).toBe(layout.initialShellTop)
  })

  test('uses the persisted selected pet for realtime voice after a full restart', async () => {
    const desktopPet = page.getByRole('button', { name: /Orb, draggable Apex pet/ })
    await expect(desktopPet).toBeVisible()
    await desktopPet.hover()
    await expect(desktopPet).not.toHaveAttribute('title')
    await expect(page.locator('.desktop-pet__name')).toHaveCount(0)
    const idlePetGap = await page.locator('.desktop-pet').evaluate((surface) => {
      const avatar = surface.querySelector<HTMLElement>('.desktop-pet__avatar')!.getBoundingClientRect()
      const waveform = surface.querySelector<HTMLButtonElement>('[aria-label="Open realtime voice"]')!.getBoundingClientRect()
      return waveform.top - avatar.bottom
    })
    expect(idlePetGap).toBeGreaterThanOrEqual(-8)
    expect(idlePetGap).toBeLessThanOrEqual(1)
    await page.locator('.composer__actions').getByRole('button', { name: 'Open realtime voice' }).click()
    await expect(page.getByRole('complementary', { name: 'Realtime voice session' })).toBeVisible()
    await expect(page.getByRole('button', { name: /Orb, draggable Apex pet/ })).toBeVisible()
    await expect(page.locator('.voice-orb')).toHaveCount(0)
    await page.getByRole('complementary', { name: 'Realtime voice session' }).getByRole('button', { name: 'Close realtime voice' }).click()

    await page.locator('.app-rail').getByRole('button', { name: /^Settings/ }).click()
    await page.getByRole('button', { name: 'Pets', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Pets', exact: true })).toBeVisible()
    await expect(page.getByRole('radio', { name: /^Orb Built/ })).toBeChecked()
    await page.getByRole('radio', { name: /^Apex Built/ }).click()
    await expect(page.getByRole('radio', { name: /^Apex Built/ })).toBeChecked()
    await expect(page.getByRole('heading', { name: 'Codex Pets' })).toBeVisible()
    const showPet = page.getByRole('switch', { name: 'Show desktop pet' })
    await showPet.focus()
    await showPet.press('Space')
    await expect(showPet).not.toBeChecked()
    await expect(page.locator('.desktop-pet')).toHaveCount(0)
    await expect.poll(() => JSON.parse(readFileSync(join(fixtureRoot, 'user-data', CURRENT_DESKTOP_STATE_FILENAME), 'utf8')).settings).toMatchObject({ petEnabled: false, petId: 'gooey-pi' })

    await closeHermeticApp(app)
    app = undefined
    if (!currentFixture) throw new Error('Missing hermetic fixture for relaunch')
    app = await electron.launch({
      args: ['.', `--user-data-dir=${currentFixture.userData}`],
      cwd: process.cwd(),
      env: hermeticEnvironment(currentFixture.home, currentFixture.piExecutable, currentFixture.cuaExecutable, false) as Record<string, string>,
      timeout: 20_000,
    })
    app.context().on('page', attachDiagnostics)
    for (const target of app.windows()) attachDiagnostics(target)
    page = await app.firstWindow({ timeout: 15_000 })
    attachDiagnostics(page)
    await expect(page.locator('.app-shell')).toHaveAttribute('data-ready', 'true', { timeout: 20_000 })

    await expect(page.locator('.desktop-pet')).toHaveCount(0)
    await page.locator('.session-row-wrap').filter({ hasText: 'Hermetic desktop fixture' }).locator('.session-row').click()
    await page.locator('.composer__actions').getByRole('button', { name: 'Open realtime voice' }).click()
    const realtimePet = page.getByRole('complementary', { name: 'Realtime voice session' })
    await expect(realtimePet.getByRole('button', { name: /Apex, draggable Apex pet/ })).toBeVisible()
    await expect(realtimePet.locator('.pet-sprite img')).toBeVisible()
    await expect(page.locator('.voice-orb')).toHaveCount(0)
  })


  test('wraps an unbroken user-message token inside its chat bubble', async () => {
    await page.locator('.session-row__title').filter({ hasText: 'Pi hermetic fixture' }).click()

    const bubble = page.locator('.user-bubble').filter({ hasText: ISSUE_131_LONG_TOKEN })
    await expect(bubble).toBeVisible()
    const dimensions = await bubble.evaluate((element) => ({
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
    }))
    expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth)
  })



  test('shows background Fusion settings only when returning to their session', async () => {
    const first = page.locator('.session-row[title="Hermetic desktop fixture"]')
    const settings = page.getByRole('button', { name: 'Chat settings' })
    const mode = page.getByRole('combobox', { name: 'Behavior mode' })
    await first.click()
    const runtimeId = () => page.evaluate(async (file) => (await window.apex.agent.list()).find((runtime) => runtime.sessionFile === file)?.runtimeId, fixtureSessionFile)
    await expect.poll(runtimeId).toBeTruthy()
    const id = await runtimeId()
    await page.locator('.session-row[title="Ownership peer fixture"]').click()
    await app!.evaluate(({ BrowserWindow }, runtimeId) => {
      const renderer = BrowserWindow.getAllWindows()[0].webContents
      const pair = { lead: { provider: 'openai-codex', modelId: 'gpt-fixture', thinking: 'high' }, sidekick: { provider: 'anthropic', modelId: 'claude-fixture', thinking: 'low' } }
      for (const [statusKey, statusText] of [['mode', 'Fusion'], ['fusion-pair', JSON.stringify(pair)]]) {
        renderer.send('agent:event', { runtimeId, event: { type: 'extension_ui_request', method: 'setStatus', id: statusKey, statusKey, statusText } })
      }
    }, id)
    await page.locator('.session-row[title="Primary workspace fixture"]').click()
    await settings.click()
    await expect(mode).toHaveText('Apex')
    await expect(page.getByRole('button', { name: /^Model:/ })).toBeVisible()
    await page.keyboard.press('Escape')
    await first.click()
    await settings.click()
    await expect(mode).toHaveText('Fusion')
    await expect(page.getByRole('button', { name: /Lead model: .*GPT[ -]Fixture/i })).toBeVisible()
    await expect(page.getByRole('button', { name: /Sidekick model: .*Claude[ -]Fixture/i })).toBeVisible()
  })

  test('searches and filters the custom model picker by provider', async () => {
    await page.locator('.session-row__title').filter({ hasText: 'Pi hermetic fixture' }).click()

    await page.getByRole('button', { name: 'Chat settings' }).click()
    const picker = page.locator('.model-picker')
    await picker.locator('.model-picker__trigger').click()
    const search = picker.getByRole('combobox', { name: 'Search models' })
    await expect(search).toBeFocused()
    await picker.locator('.model-picker__providers').getByRole('button', { name: 'anthropic', exact: true }).click()
    await expect(picker.getByRole('option', { name: /Claude Fixture/ })).toHaveCount(1)
    await expect(picker.getByRole('option', { name: /GPT Fixture/ })).toHaveCount(0)

    await search.fill('gpt')
    await expect(picker.getByText('No models match this search.')).toBeVisible()
    await picker.locator('.model-picker__providers').getByRole('button', { name: 'All', exact: true }).click()
    await expect(picker.getByRole('option', { name: /GPT Fixture/ })).toHaveCount(1)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
  })

  test('persists a desktop-only Pi provider toggle and removes its models from the picker', async () => {
    await page.locator('.app-rail').getByRole('button', { name: /^Settings/ }).click()
    await page.getByRole('button', { name: 'Providers', exact: true }).click()
    const voiceModelsBefore = await page.evaluate(async () => JSON.parse((await window.apex.voice.executeTool({ name: 'list_models', arguments: {} }, 'pi')).output) as { models: Array<{ name: string }> })
    expect(voiceModelsBefore.models.map((model) => model.name).sort()).toEqual(['Claude Fixture', 'Fixture Model', 'GPT Fixture'])
    const anthropic = page.getByRole('switch', { name: 'Show anthropic provider' })
    await expect(anthropic).toBeChecked()
    await anthropic.click()
    await expect(anthropic).not.toBeChecked()
    await expect.poll(() => JSON.parse(readFileSync(join(fixtureRoot, 'user-data', CURRENT_DESKTOP_STATE_FILENAME), 'utf8')).settings.piDisabledProviders).toEqual(['anthropic'])
    const voiceModelsAfter = await page.evaluate(async () => JSON.parse((await window.apex.voice.executeTool({ name: 'list_models', arguments: {} }, 'pi')).output) as { models: Array<{ name: string }> })
    expect(voiceModelsAfter.models.map((model) => model.name).sort()).toEqual(['Fixture Model', 'GPT Fixture'])

    await page.locator('.session-row__title').filter({ hasText: 'Pi hermetic fixture' }).click()
    await page.getByRole('button', { name: 'Chat settings' }).click()
    const modelPicker = page.locator('.model-picker')
    await modelPicker.locator('.model-picker__trigger').click()
    await expect(modelPicker.getByRole('option', { name: /GPT Fixture/ })).toHaveCount(1)
    await expect(modelPicker.getByRole('option', { name: /Claude Fixture/ })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
  })

  test('persists a Pi model toggle and removes only that model from every picker', async () => {
    await page.locator('.app-rail').getByRole('button', { name: /^Settings/ }).click()
    await page.getByRole('button', { name: 'Providers', exact: true }).click()
    await page.getByRole('tab', { name: /Models/ }).click()

    const toggle = page.getByRole('switch', { name: 'Show GPT Fixture model' })
    const groupHeader = page.locator('.provider-model-group__heading[aria-controls="provider-models-openai-codex"]')
    await expect(groupHeader).toHaveAttribute('aria-expanded', 'true')
    await groupHeader.click()
    await expect(groupHeader).toHaveAttribute('aria-expanded', 'false')
    await expect(toggle).toBeHidden()
    await groupHeader.click()
    await expect(groupHeader).toHaveAttribute('aria-expanded', 'true')
    await expect(toggle).toBeVisible()
    await expect(toggle).toBeChecked()
    const row = page.locator('.provider-model-row').filter({ has: toggle })
    await expect(row.locator('.provider-model-row__capabilities')).toBeVisible()
    await expect(row.locator('.provider-model-row__toggle')).toBeVisible()
    await row.locator('.provider-model-row__toggle').click()
    await expect(toggle).not.toBeChecked()
    await expect.poll(() => JSON.parse(readFileSync(join(fixtureRoot, 'user-data', CURRENT_DESKTOP_STATE_FILENAME), 'utf8')).settings.piDisabledModels).toEqual(['openai-codex/gpt-fixture'])
    await expect.poll(() => JSON.parse(readFileSync(join(fixtureRoot, 'user-data', CURRENT_DESKTOP_STATE_FILENAME), 'utf8')).settings.piDisabledProviders).toEqual(['openai-codex'])
    const groups = page.locator('.provider-model-group')
    for (const name of ['Claude Fixture', 'Fixture Model', 'GPT Fixture']) await expect(groups.filter({ hasText: name })).toHaveCount(1)

    const voiceModels = await page.evaluate(async () => JSON.parse((await window.apex.voice.executeTool({ name: 'list_models', arguments: {} }, 'pi')).output) as { models: Array<{ name: string }> })
    expect(voiceModels.models.map((model) => model.name).sort()).toEqual(['Claude Fixture', 'Fixture Model'])
    await page.locator('.session-row__title').filter({ hasText: 'Pi hermetic fixture' }).click()
    await page.getByRole('button', { name: 'Chat settings' }).click()
    const modelPicker = page.locator('.model-picker')
    await modelPicker.locator('.model-picker__trigger').click()
    await expect(modelPicker.getByRole('option', { name: /GPT Fixture/ })).toHaveCount(0)
    await expect(modelPicker.getByRole('option', { name: /Claude Fixture/ })).toHaveCount(1)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')

    await page.locator('.app-rail').getByRole('button', { name: /^Settings/ }).click()
    await page.getByRole('button', { name: 'Providers', exact: true }).click()
    await page.getByRole('tab', { name: /Models/ }).click()
    const hiddenToggle = page.getByRole('switch', { name: 'Show GPT Fixture model' })
    await page.locator('.provider-model-row').filter({ has: hiddenToggle }).locator('.provider-model-row__toggle').click()
    await expect(hiddenToggle).toBeChecked()
    await expect.poll(() => JSON.parse(readFileSync(join(fixtureRoot, 'user-data', CURRENT_DESKTOP_STATE_FILENAME), 'utf8')).settings.piDisabledModels).toEqual([])
    await expect.poll(() => JSON.parse(readFileSync(join(fixtureRoot, 'user-data', CURRENT_DESKTOP_STATE_FILENAME), 'utf8')).settings.piDisabledProviders).toEqual([])
    await page.getByRole('tab', { name: /Providers/ }).click()
    await expect(page.getByRole('switch', { name: 'Show openai-codex provider' })).toBeChecked()
  })


  test('refreshes harness discovery through the live settings and preload path', async () => {
    await page.locator('.app-rail').getByRole('button', { name: /^Settings/ }).click()
    await page.getByRole('button', { name: 'Harness', exact: true }).click()

    const refresh = page.getByRole('button', { name: 'Refresh harnesses' })
    await expect(refresh).toBeVisible()
    await refresh.click()
    await expect(refresh).toBeEnabled()
    await expect(page.getByText('Pi is ready', { exact: true })).toBeVisible()

    const result = await page.evaluate(() => window.apex.app.refreshHarnesses())
    expect(result.meta.harnesses.pi.path).toBeTruthy()

    expect(Object.keys(result.meta.harnesses)).toEqual(['pi', 'native'])
  })


  test('opens Harness settings from the no-harness recovery prompt', async () => {
    await expect(page.getByRole('heading', { name: 'Pi not detected' })).toBeVisible()
    await expect(page.getByText('Install Pi to get started.', { exact: false })).toBeVisible()
    await page.getByRole('button', { name: 'Take me there' }).click()
    await expect(page.getByRole('heading', { name: 'Harness', exact: true, level: 1 })).toBeVisible()
    const refresh = page.getByRole('button', { name: 'Refresh harnesses' })
    await expect(refresh).toBeVisible()
    await expect(page.getByLabel('Pi executable override')).toBeVisible()
    await refresh.click()
    await expect(refresh).toBeEnabled()
    await expect(page.getByRole('alert')).toHaveCount(0)
  })

  test('keeps thread order stable and mutes acknowledged failure indicators', async () => {
    const titles = page.locator('.session-row__title')
    await expect(titles.nth(0)).toHaveText('Hermetic desktop fixture')
    await expect(titles.nth(1)).toHaveText('Primary workspace fixture')
    const primaryFile = join(fixtureSessionFile, '..', 'primary.jsonl')
    appendFileSync(primaryFile, `${JSON.stringify({
      type: 'message', id: 'primary-background-assistant', parentId: 'primary-message', timestamp: '2027-01-01T00:00:00.000Z',
      message: { role: 'assistant', content: 'Background work failed.', stopReason: 'error' },
    })}\n`)

    const primaryRow = page.locator('.session-row-wrap').filter({ hasText: 'Primary workspace fixture' })
    await expect(primaryRow).toHaveClass(/has-attention/)
    const needsYou = page.getByRole('region', { name: 'Needs you', exact: true })
    const project = page.locator('.project-group').filter({ has: page.getByRole('button', { name: 'Multi-folder fixture', exact: true }) })
    await expect(needsYou.locator('.sidebar-attention__row').filter({ hasText: 'Primary workspace fixture' })).toBeVisible()
    await expect(project.getByRole('img', { name: '1 sessions need attention' })).toBeVisible()
    await expect(titles.nth(0)).toHaveText('Hermetic desktop fixture')
    await expect(primaryRow.locator('.session-row__trail .status-mark--failed')).toHaveCount(1)

    const failureRule = primaryRow.locator('.session-row')
    expect(await failureRule.evaluate((node) => getComputedStyle(node, '::before').boxShadow)).toBe('none')

    await primaryRow.locator('.session-row').click()
    await expect(primaryRow).not.toHaveClass(/has-attention/)
    await expect(primaryRow).toHaveClass(/session-row-wrap--failed/)
    await expect(primaryRow.locator('.session-row .sr-only')).toHaveText('Failed:')
    await expect(primaryRow.locator('.session-row__trail .status-mark--failed')).toHaveCount(0)
    await expect(needsYou.locator('.sidebar-attention__row').filter({ hasText: 'Primary workspace fixture' })).toHaveCount(0)
    await expect(project.getByRole('img', { name: '1 sessions need attention' })).toHaveCount(0)
    appendFileSync(primaryFile, `${JSON.stringify({
      type: 'message', id: 'primary-new-user', parentId: 'primary-background-assistant', timestamp: '2028-01-01T00:00:00.000Z',
      message: { role: 'user', content: 'Move this thread now.' },
    })}\n`)
    await expect(titles.nth(0)).toHaveText('Primary workspace fixture')
  })

  test('hands off a reviewed brief between two projects and returns the scoped result', async () => {
    await page.locator('.session-row[title="Hermetic desktop fixture"]').click()
    const composer = page.getByRole('combobox', { name: 'Message Pi' })
    const dialog = page.getByRole('dialog')
    await composer.fill('@Chief of Staff: Coordinate the forecast review.')
    await composer.press('Enter')
    await expect(dialog.getByRole('radio', { name: /Chief of Staff/ })).toBeChecked()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(composer).toHaveValue('@Chief of Staff: Coordinate the forecast review.')
    await composer.fill('@Finance / Forecast model: Check the revised forecast.')
    await composer.press('Enter')
    await expect(dialog.getByRole('radio', { name: /Forecast model/ })).toBeChecked()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await composer.fill('Check the revised forecast.')
    await page.getByRole('button', { name: 'Add context', exact: true }).click()
    await page.getByRole('option', { name: /Hand off to/ }).click()
    await dialog.getByRole('radio', { name: /Forecast model/ }).click()
    await dialog.getByRole('button', { name: 'Review handoff' }).click()
    await expect(dialog).toContainText('Check the revised forecast.')
    await expect(dialog).not.toContainText('Fixture review complete')
    expect(await page.evaluate(() => window.apex.handoffs!.list())).toEqual([])
    await dialog.getByRole('button', { name: 'Send to Forecast model' }).click()
    await expect(dialog).toBeHidden()
    await expect(composer).toHaveValue('')
    const card = page.getByRole('region', { name: 'Session handoffs' })
    await expect(card).toContainText('Check the revised forecast.')
    const sent = JSON.parse(readFileSync(join(fixtureRoot, 'prompt-args.json'), 'utf8'))
    expect(sent.message).toContain('Check the revised forecast.')
    expect(sent.message).not.toContain('Fixture review complete')
    await expect.poll(() => page.evaluate(async () => (await window.apex.handoffs!.list())[0]?.status)).toBe('ready')
    await card.getByRole('button', { name: 'Return reply' }).click()
    await expect(dialog).toContainText('Forecast verified in Finance.')
    await dialog.getByRole('button', { name: 'Return result' }).click()
    await expect.poll(() => page.evaluate(async () => (await window.apex.handoffs!.list())[0]?.returnedAt)).toBeTruthy()
    await page.getByRole('button', { name: 'Activity', exact: true }).click()
    await page.getByRole('button', { name: /^Handoffs/ }).click()
    await expect(page.getByRole('region', { name: 'Handoffs', exact: true })).toContainText('Check the revised forecast.')
  })

  test('coordinates authorized projects in Activity without exposing its session or answering human approvals', async () => {
    await page.getByRole('button', { name: 'Activity', exact: true }).click()
    const coordinator = page.getByRole('region', { name: 'Chief of Staff', exact: true })
    await expect(page.locator('.activity-main').getByText('All authorized projects', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: /Activity inbox/i })).toHaveCount(0)
    const input = coordinator.getByRole('combobox', { name: 'Message Chief of Staff' })
    await expect(input).toBeEnabled()
    const first = await page.evaluate(async () => {
      const sessions = await window.apex!.sessions.list()
      const owner = sessions.find((session) => session.role === 'coordinator')
      if (!owner) throw new Error('Coordinator session was not persisted')
      return { filePath: owner.filePath, runtimeId: (await window.apex!.agent.list()).find((runtime) => runtime.sessionFile === owner.filePath)?.runtimeId }
    })
    expect(first.runtimeId).toBeTruthy()
    await expect(page.locator('.session-row').filter({ hasText: 'Chief of Staff' })).toHaveCount(0)

    await input.fill('stay busy tool while monitoring implementors')
    await input.press('Enter')
    await expect(coordinator.getByRole('button', { name: 'Stop Pi' })).toBeVisible()
    await expect(coordinator).toContainText('bash')
    await page.locator('.session-row-wrap').filter({ hasText: 'Hermetic desktop fixture' }).locator('.session-row').click()
    await page.getByRole('button', { name: 'Activity', exact: true }).click()
    await expect(coordinator.getByRole('button', { name: 'Stop Pi' })).toBeVisible()
    expect(await page.evaluate(async (filePath) => (await window.apex!.agent.list()).find((runtime) => runtime.sessionFile === filePath)?.runtimeId, first.filePath)).toBe(first.runtimeId)
    await coordinator.getByRole('button', { name: 'Stop Pi' }).click()
    await expect(coordinator.getByRole('button', { name: 'Stop Pi' })).toHaveCount(0)

    await input.fill('activity confirm question')
    await input.press('Enter')
    await expect(coordinator.locator('.activity-question-card')).toContainText('Approve background deployment?')
    expect(existsSync(join(fixtureRoot, 'activity-confirm-response.json'))).toBe(false)
    await page.locator('.session-row-wrap').filter({ hasText: 'Hermetic desktop fixture' }).locator('.session-row').click()
    await page.getByRole('button', { name: 'Activity', exact: true }).click()
    await expect(coordinator.locator('.activity-question-card')).toContainText('Approve background deployment?')
    expect(existsSync(join(fixtureRoot, 'activity-confirm-response.json'))).toBe(false)
    expect(await coordinator.evaluate((element) => Math.round(element.getBoundingClientRect().right - innerWidth))).toBeLessThanOrEqual(1)
    await page.screenshot({ path: test.info().outputPath('chief-of-staff.png'), scale: 'css', fullPage: true })
    await coordinator.locator('.activity-question-card__yes').click()
    await expect.poll(() => existsSync(join(fixtureRoot, 'activity-confirm-response.json'))).toBe(true)
    expect(JSON.parse(readFileSync(join(fixtureRoot, 'activity-confirm-response.json'), 'utf8'))).toMatchObject({ confirmed: true })
    await coordinator.getByRole('button', { name: 'Stop Pi' }).click()
    await page.evaluate(async (runtimeId) => {
      if (!runtimeId || !await window.apex!.agent.stop(runtimeId)) throw new Error('Could not stop the fixture Chief runtime')
    }, first.runtimeId)
    await expect(coordinator.getByRole('button', { name: 'Reconnect' })).toBeVisible()
    appendFileSync(first.filePath, `${JSON.stringify({
      type: 'message', id: 'early-history', parentId: null, timestamp: new Date().toISOString(),
      message: { role: 'assistant', content: [{ type: 'text', text: 'Saved while the Chief was offline.' }] },
    })}\n`)
    const hold = join(fixtureRoot, 'hold-chief-handshake')
    writeFileSync(hold, first.filePath)
    try {
      await coordinator.getByRole('button', { name: 'Reconnect' }).click()
      await expect(coordinator.getByText('Saved while the Chief was offline.')).toBeVisible()
      await expect(coordinator.getByRole('status').filter({ hasText: 'Connecting to Chief of Staff' })).toBeVisible()
      await expect(input).toBeDisabled()
    } finally {
      rmSync(hold, { force: true })
    }
    await expect(input).toBeEnabled()
    await expect(coordinator.getByText('Saved while the Chief was offline.')).toHaveCount(1)
    expect(actionableErrors).toEqual([])
  })

  test('clears sidebar notifications when a chat is archived', async () => {
    const primaryFile = join(fixtureSessionFile, '..', 'primary.jsonl')
    appendFileSync(primaryFile, `${JSON.stringify({
      type: 'message', id: 'primary-archive-failure', parentId: 'primary-message', timestamp: '2027-01-01T00:00:00.000Z',
      message: { role: 'assistant', content: 'Archive this failed work.', stopReason: 'error' },
    })}\n`)

    const primaryRow = page.locator('.session-row-wrap').filter({ hasText: 'Primary workspace fixture' })
    await expect(primaryRow).toHaveClass(/has-attention/)
    const needsYou = page.getByRole('region', { name: 'Needs you', exact: true })
    const project = page.locator('.project-group').filter({ has: page.getByRole('button', { name: 'Multi-folder fixture', exact: true }) })
    await expect(needsYou.locator('.sidebar-attention__row').filter({ hasText: 'Primary workspace fixture' })).toBeVisible()
    await expect(project.getByRole('img', { name: '1 sessions need attention' })).toBeVisible()

    await primaryRow.hover()
    await primaryRow.getByTitle('Archive Primary workspace fixture').click()
    await primaryRow.getByTitle('Confirm archive Primary workspace fixture').click()
    await expect(primaryRow).toHaveCount(0)
    await expect(needsYou.locator('.sidebar-attention__row').filter({ hasText: 'Primary workspace fixture' })).toHaveCount(0)
    await expect(project.getByRole('img', { name: '1 sessions need attention' })).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => {
      const cleared = JSON.parse(window.localStorage.getItem('prime-work.cleared-session-attention') ?? '{}') as Record<string, string>
      return cleared['primary-session']
    })).toBeTruthy()

  })

  test('full-width browser keeps the guest, draft and split layout intact', async () => {
    await page.locator('.session-row__title').filter({ hasText: 'Pi hermetic fixture' }).click()
    if (!(await page.locator('.inspector').isVisible())) await page.getByRole('button', { name: 'Toggle inspector' }).click()
    await addInspectorTab(page, 'Browser')
    const preview = page.locator('.browser-preview webview')
    const composer = page.getByRole('combobox', { name: 'Message Pi' })
    const enter = page.getByRole('button', { name: 'Full width', exact: true })
    const exit = page.getByRole('button', { name: 'Exit full width', exact: true })
    await composer.fill('Move the route button above the fold')
    const guestId = () => preview.evaluate(node => (node as HTMLElement & { getWebContentsId(): number }).getWebContentsId())
    await expect.poll(guestId).toBeGreaterThan(0)
    const originalGuest = await guestId()
    const assertToolbarFits = () => expect.poll(() => enter.evaluate(node => node.getBoundingClientRect().right - window.innerWidth)).toBeLessThanOrEqual(1)
    await assertToolbarFits()
    const before = await preview.boundingBox()
    await enter.click()
    await expect(exit).toBeVisible()
    await expect(composer).toHaveValue('Move the route button above the fold')
    await expect.poll(() => preview.evaluate(el => Math.abs(window.innerWidth - el.getBoundingClientRect().width))).toBeLessThan(4)
    await expect(page.locator('.inspector__tabs')).toBeHidden()
    await expect(composer).toBeEditable()
    await page.getByRole('button', { name: 'Latest reply' }).click()
    await expect(page.getByRole('button', { name: 'Latest reply' })).toHaveAttribute('aria-expanded', 'true')
    const dock = page.locator('.browser-focus-pane .conversation-bottom-dock')
    await expect(dock.getByText('Pi fixture reply.', { exact: true })).toBeVisible()
    await expect(dock.getByText(/^Pi hermetic fixture/)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: 'Latest reply' })).toHaveAttribute('aria-expanded', 'false')
    await expect(exit).toBeVisible()
    await page.getByRole('button', { name: 'Minimize composer' }).click()
    await expect(composer).toBeHidden()
    await page.getByRole('button', { name: 'Show composer' }).click()
    await expect(composer).toBeFocused()
    await composer.press('Escape')
    await expect(enter).toBeVisible()
    await expect(composer).toHaveValue('Move the route button above the fold')
    await expect.poll(async () => (await preview.boundingBox())?.width).toBe(before?.width)
    await page.getByRole('separator', { name: 'Resize inspector' }).press('Home')
    await expect.poll(async () => (await preview.boundingBox())?.width).toBe(280)
    await assertToolbarFits()
    await enter.click()
    await exit.click()
    await expect.poll(async () => (await preview.boundingBox())?.width).toBe(280)
    await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(640, 680))
    await expect(page.locator('.panel-scrim--inspector')).toBeVisible()
    await assertToolbarFits()
    await enter.click()
    await expect(exit).toBeVisible()
    await expect.poll(() => preview.evaluate(el => Math.abs(window.innerWidth - el.getBoundingClientRect().width))).toBeLessThan(4)
    await page.getByRole('button', { name: 'Select element', exact: true }).click()
    await expect(composer).toBeHidden()
    await page.keyboard.press('Escape')
    await expect(composer).toBeVisible()
    await composer.press('Enter')
    const delivered = join(fixtureRoot, 'prompt-args.json')
    await expect.poll(() => existsSync(delivered) && readFileSync(delivered, 'utf8').includes('Move the route button above the fold')).toBe(true)
    await expect(composer).toHaveValue('')
    await expect(exit).toBeVisible()
    await preview.click({ position: { x: 40, y: 40 } })
    await expect.poll(() => preview.evaluate(el => el === document.activeElement)).toBe(true)
    await app!.evaluate(({ webContents }, id) => {
      const guest = webContents.fromId(id)!
      guest.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
      guest.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
    }, originalGuest)
    await expect(enter).toBeVisible()
    expect(await guestId()).toBe(originalGuest)
  })

  test('selects visual Preview references, preserves the guest across views, and destroys it on archive', async () => {
    const sessionRow = page.locator('.session-row-wrap').filter({ hasText: 'Hermetic desktop fixture' })
    await sessionRow.locator('.session-row').click()
    if (!(await page.locator('.inspector').isVisible())) await page.getByRole('button', { name: 'Toggle inspector' }).click()
    await addInspectorTab(page, 'Browser')
    const preview = page.locator('.browser-preview webview[partition="persist:apex-browser"]')
    await expect(preview).toHaveCount(1)
    await expect.poll(() => preview.evaluate(async (node) => {
      const webview = node as HTMLElement & {
        executeJavaScript(script: string): Promise<unknown>
        getWebContentsId(): number
      }
      await webview.executeJavaScript('window.__fixtureGameTimer = setInterval(() => {}, 10)')
      return webview.getWebContentsId()
    })).toBeGreaterThan(0)
    const guestId = await preview.evaluate((node) => (node as HTMLElement & { getWebContentsId(): number }).getWebContentsId())
    expect(await app!.evaluate(({ webContents }, id) => Boolean(webContents.fromId(id)), guestId)).toBe(true)

    const visualServer = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/html' })
      response.end('<html><body style="padding:40px;background:#f6f4ef"><button id="visual-cta" style="padding:24px;background:#254f46;color:white;border:0;font-size:20px">Design target</button><script>window.__errors=[]; window.addEventListener("error",event=>window.__errors.push(event.message)); </script></body></html>')
    })
    await new Promise<void>((resolve) => visualServer.listen(0, '127.0.0.1', resolve))
    try {
      const address = visualServer.address()
      if (!address || typeof address === 'string') throw new Error('Missing visual fixture address')
      const url = `http://127.0.0.1:${address.port}`
      await preview.evaluate(async (node, target) => (node as HTMLElement & { loadURL(url: string): Promise<void> }).loadURL(target), url)
      await expect.poll(() => preview.evaluate((node) => (node as HTMLElement & { getURL(): string }).getURL())).toBe(`${url}/`)
      await page.getByRole('button', { name: 'Select element', exact: true }).click()
      await expect(page.getByRole('button', { name: 'Stop selecting', exact: true })).toBeVisible()
      const point = await preview.evaluate(async (node) => (node as HTMLElement & { executeJavaScript(script: string): Promise<{ x: number; y: number }> }).executeJavaScript('(() => { const r = document.getElementById("visual-cta").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()'))
      await expect.poll(() => preview.evaluate(async (node) => (node as HTMLElement & { executeJavaScript(script: string): Promise<boolean> }).executeJavaScript('Array.from(document.querySelectorAll("div")).some(el => el.style.zIndex === "2147483646")'))).toBe(true)
      await app!.evaluate(({ webContents }, { id, point }) => {
        const guest = webContents.fromId(id)!
        guest.sendInputEvent({ type: 'mouseMove', x: point.x, y: point.y })
        guest.sendInputEvent({ type: 'mouseDown', x: point.x, y: point.y, button: 'left', clickCount: 1 })
        guest.sendInputEvent({ type: 'mouseUp', x: point.x, y: point.y, button: 'left', clickCount: 1 })
      }, { id: guestId, point })
      expect(await preview.evaluate(async (node) => (node as HTMLElement & { executeJavaScript(script: string): Promise<string[]> }).executeJavaScript('window.__errors'))).toEqual([])
      const selection = page.locator('.browser-selection-card')
      await expect(selection.locator('img')).toBeVisible()
      await expect.poll(() => selection.locator('img').evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
      const crop = await selection.locator('img').getAttribute('src')
      expect(await app!.evaluate(({ nativeImage }, data) => {
        const pixels = nativeImage.createFromDataURL(data!).toBitmap()
        let green = 0
        for (let index = 0; index < pixels.length; index += 4) {
          if (pixels[index + 1] > pixels[index + 2] + 20 && pixels[index + 1] > pixels[index] + 3) green += 1
        }
        return green / (pixels.length / 4)
      }, crop)).toBeGreaterThan(0.3)
      await expect(page.getByRole('combobox', { name: 'Message Pi' })).toBeFocused()
      await page.screenshot({ path: test.info().outputPath('visual-workbench.png') })
      expect(await page.getByRole('button', { name: 'Expand inspector', exact: true }).evaluate((node) => node.getBoundingClientRect().right - window.innerWidth)).toBeLessThanOrEqual(1)
      await selection.locator('.browser-selection-card__target').click()
      await expect.poll(() => preview.evaluate(async (node) => (node as HTMLElement & { executeJavaScript(script: string): Promise<boolean> }).executeJavaScript('Boolean(document.getElementById("__apexRevealOutline"))'))).toBe(true)
      await page.getByRole('button', { name: 'Remove annotation 1', exact: true }).click()
      await expect(selection).toHaveCount(0)
    } finally {
      visualServer.closeAllConnections()
      await new Promise<void>((resolve, reject) => visualServer.close((error) => error ? reject(error) : resolve()))
    }

    const browserWidth = await page.locator('.inspector').evaluate((node) => node.getBoundingClientRect().width)
    await page.getByRole('button', { name: 'Expand inspector', exact: true }).click()
    // Expanding the browser leaves the docked sidebar alone.
    await expect(page.locator('.sidebar')).toBeVisible()
    await expect.poll(() => page.locator('.inspector').evaluate((node) => node.getBoundingClientRect().width)).toBeGreaterThan(browserWidth)
    expect(await page.locator('.conversation-pane').evaluate((node) => node.getBoundingClientRect().width)).toBeGreaterThanOrEqual(359)
    await page.getByRole('button', { name: 'Restore inspector width', exact: true }).click()
    await expect.poll(async () => Math.abs(await page.locator('.inspector').evaluate((node) => node.getBoundingClientRect().width) - browserWidth)).toBeLessThanOrEqual(1)

    await addInspectorTab(page, 'Files')
    await expect(preview).toHaveCount(1)
    await page.getByRole('tab', { name: 'Browser', exact: true }).click()
    expect(await preview.evaluate((node) => (node as HTMLElement & { getWebContentsId(): number }).getWebContentsId())).toBe(guestId)
    await page.getByRole('button', { name: 'Toggle inspector', exact: true }).click()
    await expect(preview).toHaveCount(1)
    await page.getByRole('button', { name: 'Toggle inspector', exact: true }).click()
    expect(await preview.evaluate((node) => (node as HTMLElement & { getWebContentsId(): number }).getWebContentsId())).toBe(guestId)

    if (!await page.locator('.sidebar').isVisible()) await page.getByRole('button', { name: /^Show sidebar/ }).click()
    await sessionRow.getByRole('button', { name: 'Archive Hermetic desktop fixture', exact: true }).focus()
    await page.keyboard.press('Enter')
    await sessionRow.getByRole('button', { name: 'Confirm archive Hermetic desktop fixture', exact: true }).press('Enter')

    await expect(sessionRow).toHaveCount(0)
    await expect.poll(() => app!.evaluate(({ webContents }, id) => {
      const guest = webContents.fromId(id)
      return guest === undefined || guest.isDestroyed()
    }, guestId)).toBe(true)
    await expect.poll(() => preview.evaluate((node) => (node as HTMLElement & { getWebContentsId(): number }).getWebContentsId())).not.toBe(guestId)
  })

  test('keeps a dev server launched from the project terminal running when the session is archived', async () => {
    const sessionRow = page.locator('.session-row-wrap').filter({ hasText: 'Hermetic desktop fixture' })
    await sessionRow.locator('.session-row').click()
    await page.getByLabel(/Toggle terminal/).click()
    const terminal = page.locator('.terminal-drawer:not([hidden])')
    const input = terminal.locator('.xterm-helper-textarea')
    await expect(input).toBeVisible()
    const pidFile = join(fixtureRoot, 'archived-dev-server.pid')
    const serverScript = join(fixtureRoot, 'archived-dev-server.cjs')
    writeFileSync(serverScript, `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)\n`)
    await input.click()
    await page.keyboard.type(`node ${JSON.stringify(serverScript)}`)
    await page.keyboard.press('Enter')
    await expect.poll(() => existsSync(pidFile)).toBe(true)
    const serverPid = Number(readFileSync(pidFile, 'utf8').trim())
    expect(serverPid).toBeGreaterThan(0)

    try {
      await sessionRow.hover()
      await sessionRow.getByTitle('Archive Hermetic desktop fixture').click()
      await sessionRow.getByTitle('Confirm archive Hermetic desktop fixture').click()

      await expect(sessionRow).toHaveCount(0)
      await page.locator('.session-row-wrap').filter({ hasText: 'Ownership peer fixture' }).locator('.session-row').click()
      await expect(page.locator('.terminal-drawer:not([hidden])')).toHaveCount(1)
      expect(processIsAlive(serverPid)).toBe(true)
    } finally {
      try { process.kill(serverPid, 'SIGKILL') } catch { /* test cleanup */ }
    }
  })

  test('enforces the live preload and IPC frame boundaries', async () => {
    const initialMeta = await page.evaluate(() => window.apex.app.getMeta())
    expect(initialMeta.version).toBeTruthy()

    await page.evaluate(() => { window.location.hash = 'cfr-11-safe-fragment' })
    await expect(page).toHaveURL(/#cfr-11-safe-fragment$/)
    const fragmentMeta = await page.evaluate(() => window.apex.app.getMeta())
    expect(fragmentMeta).toEqual(initialMeta)

    await page.evaluate(() => {
      const iframe = document.createElement('iframe')
      iframe.name = 'untrusted-subframe'
      iframe.srcdoc = '<!doctype html><title>Untrusted subframe</title>'
      document.body.append(iframe)
    })
    await expect.poll(() => Boolean(page.frame({ name: 'untrusted-subframe' }))).toBe(true)
    const subframe = page.frame({ name: 'untrusted-subframe' })
    expect(subframe).not.toBeNull()
    await subframe!.waitForLoadState()
    expect(await subframe!.evaluate(() => typeof window.apex)).toBe('undefined')

    const deniedUrl = 'data:text/html,<title>Untrusted renderer</title><main>untrusted</main>'
    await app!.evaluate(async ({ BrowserWindow }, url) => {
      const window = BrowserWindow.getAllWindows()[0]
      if (!window) throw new Error('Expected the Prime Work window')
      await window.loadURL(url)
    }, deniedUrl)
    await expect(page).toHaveURL(/^data:text\/html,/)
    const deniedAccess = await page.evaluate(async () => {
      const bridge = window.apex
      if (!bridge) return { bridge: 'undefined', result: 'unavailable' }
      try {
        await bridge.app.getMeta()
        return { bridge: 'object', result: 'resolved' }
      } catch (error) {
        return { bridge: 'object', result: error instanceof Error ? error.message : String(error) }
      }
    })
    expect(deniedAccess.bridge).toBe('object')
    expect(deniedAccess.result).toMatch(/IPC sender is not authorized/i)
  })


  test('reflects an external JSONL append without reselecting the session or interrupting Composer typing', async () => {
    await expect(page.locator('.transcript').getByText('Hermetic desktop fixture', { exact: true })).toBeVisible()
    await expect.poll(async () => (await page.evaluate(() => window.apex.agent.list()))
      .some((runtime) => runtime.sessionFile === fixtureSessionFile)).toBe(true)
    await expect(page.locator('.context-usage-dial')).toHaveText('12')
    expect(existsSync(join(fixtureRoot, 'prompt-args.json'))).toBe(false)
    const selectedSession = page.locator('.session-row-wrap.is-selected')
    await expect(selectedSession).toHaveCount(1)

    const nonce = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    const composer = page.getByRole('combobox', { name: 'Message Pi' })
    await composer.fill('before refresh')
    await composer.evaluate((node) => (node as HTMLTextAreaElement).setSelectionRange(0, 0))
    const reasoning = `External live reasoning ${nonce}`
    const answer = `External live answer ${nonce}`
    const timestamp = new Date().toISOString()
    appendFileSync(fixtureSessionFile, `${JSON.stringify({
      type: 'message',
      id: `fixture-external-${nonce}`,
      parentId: 'fixture-goal-summary',
      timestamp,
      message: {
        role: 'assistant',
        timestamp,
        content: [
          { type: 'thinking', thinking: reasoning },
          { type: 'toolCall', id: `fixture-tool-${nonce}`, name: 'fixture_external_tool', arguments: { nonce } },
          { type: 'text', text: answer },
        ],
      },
    })}
`)

    await expect(page.locator('.transcript').getByText(answer, { exact: true })).toHaveCount(1)
    await expect(composer).toBeFocused()
    await page.keyboard.type('still typing ')
    await expect(composer).toHaveValue('still typing before refresh')
    const worked = page.locator('.work-group__summary').last()
    await expect(worked).toHaveAttribute('aria-expanded', 'false')
    await expect(worked).toContainText('Thought, used 1 tool')
    await expect(page.locator('.transcript').getByText(reasoning, { exact: true })).toHaveCount(0)
    await worked.click()
    await expect(page.locator('.transcript').getByText(reasoning, { exact: true })).toHaveCount(1)
    await expect(page.locator('.activity-line--tool')).toContainText('fixture_external_tool')
    await expect(selectedSession).toHaveCount(1)
  })

  test('reveals session options on focus and starts a new session from a hovered project', async () => {
    // Hidden Electron windows can suspend the compositor during an opacity transition.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    // The fixture expands the project with a click, leaving the pointer over its row.
    await page.getByRole('textbox', { name: 'Search projects and sessions' }).hover()
    const sessionOptions = page.locator('.session-row__more').first()
    await sessionOptions.focus()
    await expect(sessionOptions).toBeVisible()
    await expect.poll(() => sessionOptions.evaluate((node) => getComputedStyle(node).opacity)).toBe('1')

    const projectRow = page.locator('.project-row').first()
    const projectSession = projectRow.getByRole('button', { name: /^New session in / })
    await expect.poll(() => projectSession.evaluate((node) => getComputedStyle(node).opacity)).toBe('0')
    await expect.poll(async () => {
      await projectRow.hover()
      return projectSession.evaluate((node) => getComputedStyle(node).opacity)
    }).toBe('1')
    await projectSession.click()

    await expect(projectRow).toHaveClass(/is-selected/)
    await expect(page.locator('.session-row[aria-current="page"]')).toHaveAttribute('title', 'Untitled session')
    await expect(page.getByRole('heading', { name: 'What should we work on?' })).toBeVisible()
    await expect(page.getByRole('combobox', { name: 'Message Pi' })).toHaveValue('')
  })

  test('keeps wrapped editing native and aligned through classic scrollbar overflow', async () => {
    const composer = page.getByRole('combobox', { name: 'Message Pi' })
    await page.addStyleTag({ content: `
      .composer textarea { overflow-y: scroll !important; scrollbar-width: auto !important; }
      .composer textarea::-webkit-scrollbar { width: 28px; }
    ` })

    await composer.fill('@Ownership')
    const reference = page.getByRole('option', { name: /@Ownership peer fixture/ })
    await expect(reference).toBeVisible()
    await expect(composer).toHaveAttribute('aria-autocomplete', 'list')
    await reference.click()

    const longToken = 'unbroken-token-'.repeat(18)
    const draft = `@Ownership peer fixture\nFirst wrapped line ${'with words '.repeat(22)}\nEDITME ${longToken}\n${'final line '.repeat(30)}`
    await composer.fill(draft)
    const editStart = draft.indexOf('EDITME')
    await composer.evaluate((element, start) => {
      const textarea = element as HTMLTextAreaElement
      textarea.focus()
      textarea.setSelectionRange(start, start + 'EDITME'.length)
    }, editStart)
    await composer.pressSequentially('replacement')
    await expect(composer).toHaveValue(draft.replace('EDITME', 'replacement'))

    const layout = await composer.evaluate((element) => {
      const textarea = element as HTMLTextAreaElement
      textarea.scrollTop = textarea.scrollHeight
      textarea.dispatchEvent(new Event('scroll'))
      const style = getComputedStyle(textarea)
      return {
        hasVerticalOverflow: textarea.scrollHeight > textarea.clientHeight,
        scrollbarWidth: textarea.offsetWidth - textarea.clientWidth,
        scrollTop: textarea.scrollTop,
        color: style.color,
        textFillColor: style.webkitTextFillColor,
        selectionStart: textarea.selectionStart,
        selectionEnd: textarea.selectionEnd,
        // Only a type-ahead suggestion may add a text layer beside the native one.
        mirrorCount: (textarea.parentElement?.childElementCount ?? 0) - 1,
      }
    })
    expect(layout.hasVerticalOverflow).toBe(true)
    expect(layout.scrollbarWidth).toBeGreaterThanOrEqual(24)
    expect(layout.scrollTop).toBeGreaterThan(0)
    expect(layout.selectionStart).toBe(layout.selectionEnd)
    expect(layout.color).not.toBe('rgba(0, 0, 0, 0)')
    expect(layout.textFillColor).not.toBe('rgba(0, 0, 0, 0)')
    expect(layout.mirrorCount).toBe(0)

    await page.emulateMedia({ forcedColors: 'active' })
    const forcedColorText = await composer.evaluate((element) => {
      const style = getComputedStyle(element)
      return { color: style.color, textFillColor: style.webkitTextFillColor }
    })
    expect(forcedColorText.color).not.toBe('rgba(0, 0, 0, 0)')
    expect(forcedColorText.textFillColor).not.toBe('rgba(0, 0, 0, 0)')
  })

  test('copies a session id and routes an @session mention without exposing its UUID block', async () => {
    await page.evaluate(() => {
      const target = window as Window & { __copiedSessionId?: string }
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (text: string) => { target.__copiedSessionId = text } },
      })
    })
    const selected = page.locator('.session-row-wrap.is-selected .session-row')
    await selected.click({ button: 'right' })
    const sessionMenu = page.getByLabel('Session options')
    await sessionMenu.getByRole('button', { name: 'Copy session UUID' }).click()
    await expect.poll(() => page.evaluate(() => (window as Window & { __copiedSessionId?: string }).__copiedSessionId)).toBe('fixture-session')

    const composer = page.getByRole('combobox', { name: 'Message Pi' })
    await composer.fill('Coordinate with @Ownership')
    const reference = page.getByRole('option', { name: /@Ownership peer fixture/ })
    await expect(reference).toBeVisible()
    await reference.click()
    const caret = await composer.evaluate((element) => {
      const textarea = element as HTMLTextAreaElement
      return { start: textarea.selectionStart, end: textarea.selectionEnd, length: textarea.value.length }
    })
    expect(caret).toEqual({ start: caret.length, end: caret.length, length: caret.length })
    await expect(composer).toHaveAttribute('aria-expanded', 'false')
    await composer.pressSequentially('about ownership')
    await expect(composer).toHaveValue('Coordinate with @Ownership peer fixture about ownership')
    await composer.press('Enter')

    const marker = join(fixtureRoot, 'prompt-args.json')
    await expect.poll(() => existsSync(marker)).toBe(true)
    const sent = JSON.parse(readFileSync(marker, 'utf8')) as { message: string }
    expect(sent.message).toContain('Coordinate with @Ownership peer fixture about ownership')
    expect(sent.message).toContain('pi session UUID 019fdf24-cccc-7000-8000-000000000003')
    expect(sent.message).toContain('===== BEGIN GOOEYPI SESSION REFERENCES =====')
    appendFileSync(fixtureSessionFile, `${JSON.stringify({
      type: 'message', id: 'fixture-session-reference', parentId: 'fixture-goal-summary', timestamp: new Date().toISOString(),
      message: { role: 'user', content: sent.message, timestamp: new Date().toISOString() },
    })}\n`)
    await page.locator('.session-row-wrap').filter({ hasText: 'Ownership peer fixture' }).locator('.session-row').click()
    await page.locator('.session-row-wrap').filter({ hasText: 'Hermetic desktop fixture' }).locator('.session-row').click()
    // Hidden windows draw about one frame a second, so the outgoing transcript copy takes seconds to leave.
    await expect(page.locator('.transcript')).toHaveCount(1, { timeout: 20_000 })
    const userMessage = page.locator('.message--user').filter({ hasText: 'Coordinate with @Ownership peer fixture about ownership' })
    await expect(userMessage).toBeVisible()
    await expect(userMessage).not.toContainText('019fdf24-cccc-7000-8000-000000000003')
    await expect(userMessage).not.toContainText('GOOEYPI SESSION REFERENCES')
    const linkedMention = userMessage.getByRole('button', { name: 'Open session Ownership peer fixture' })
    await expect(linkedMention).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(linkedMention).toHaveCSS('border-top-width', '0px')
    await linkedMention.click()
    await expect(page.locator('.session-row-wrap').filter({ hasText: 'Ownership peer fixture' })).toHaveClass(/is-selected/)
  })

  test('removes a project from the sidebar through its context menu', async () => {
    const projectRow = page.locator('.project-row').first()
    await expect(projectRow).toBeVisible()
    await expect(page.locator('.sidebar__title-actions').getByRole('button', { name: /^New session/ }).locator('.ph-note-pencil')).toHaveCount(1)
    await expect(page.locator('.project-row__new-session .ph-note-pencil')).toHaveCount(1)
    await expect(page.locator('.sidebar__section-heading .ph-folder-plus')).toHaveCount(1)
    await expect(page.getByTitle(process.platform === 'darwin' ? 'New session (⌘N)' : 'New session (Ctrl+N)')).toHaveCount(1)
    await expect(page.getByTitle('Add project')).toHaveCount(1)
    await expect(projectRow.getByTitle('New session in Multi-folder fixture')).toHaveCount(1)
    await expect(page.getByTitle('Archive Hermetic desktop fixture')).toHaveCount(1)

    const manage = projectRow.getByRole('button', { name: 'Manage project Multi-folder fixture' })
    const menu = page.getByRole('menu', { name: 'Project options for Multi-folder fixture' })
    await manage.press('Enter')
    await expect(menu.getByRole('menuitem', { name: 'Pin project' })).toBeFocused()
    await page.keyboard.press('End')
    await expect(menu.getByRole('menuitem', { name: 'Remove project' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(manage).toBeFocused()
    await expect(menu).toBeHidden()

    await projectRow.click({ button: 'right' })
    await expect(menu).toBeVisible()
    await menu.getByRole('menuitem', { name: 'Remove project' }).click()

    const dialog = page.getByRole('dialog', { name: 'Remove project' })
    await expect(dialog).toContainText('The folder and saved sessions will not be deleted.')
    await dialog.getByRole('button', { name: 'Remove', exact: true }).click()
    await expect(page.locator('.project-row')).toHaveCount(0)
    expect(existsSync(join(fixtureRoot, 'project'))).toBe(true)
  })

  test('renders agent handoffs and goal summaries as collapsed readable disclosures', async () => {
    const agentDisclosure = page.getByRole('button', { name: 'Message from agent: fixture-reviewer' })
    const goalDisclosure = page.getByRole('button', { name: 'Goal summary' })
    await expect(agentDisclosure).toHaveAttribute('aria-expanded', 'false')
    await expect(goalDisclosure).toHaveAttribute('aria-expanded', 'false')

    await agentDisclosure.click()
    await goalDisclosure.click()
    await expect(page.locator('.agent-message__content')).toContainText('Fixture review complete.')
    await expect(page.locator('.goal-message__content')).toContainText('Verify the readable blue goal summary.')
    await expect(page.getByText(/Envelope metadata|Fixture control envelope/)).toHaveCount(0)
  })

  test('copies a specific user or agent message from the action directly below it', async () => {
    await page.evaluate(() => {
      const target = window as Window & { __copiedMessage?: string }
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (text: string) => { target.__copiedMessage = text } },
      })
    })

    const userMessage = page.locator('.message--user').filter({ hasText: 'Hermetic desktop fixture' })
    await userMessage.hover()
    const userCopy = userMessage.locator('.message-actions button').and(page.getByRole('button', { name: /^(Copy|Copied) user message$/ }))
    await expect(userCopy).toHaveAccessibleName('Copy user message')
    await expect(userCopy).toBeVisible()
    await userCopy.click()
    await expect(userCopy).toHaveAccessibleName('Copied user message')
    await expect.poll(() => page.evaluate(() => (window as Window & { __copiedMessage?: string }).__copiedMessage)).toBe('Hermetic desktop fixture')

    const agentMessage = page.locator('.message--agent')
    await expect(agentMessage.getByRole('button', { name: 'Copy agent message' })).toHaveCount(0)
    await agentMessage.getByRole('button', { name: 'Message from agent: fixture-reviewer' }).click()
    await agentMessage.hover()
    const agentCopy = agentMessage.locator('.message-actions button')
    await expect(agentCopy).toHaveAccessibleName('Copy agent message')
    await expect(agentCopy).toBeVisible()
    await agentCopy.click()
    await expect(agentCopy).toHaveAccessibleName('Copied agent message')
    await expect.poll(() => page.evaluate(() => (window as Window & { __copiedMessage?: string }).__copiedMessage)).toBe('Fixture review complete. The readable agent response is available here.')
  })

  test('navigates all primary workspace pages and command palette', async () => {
    for (const destination of ['Projects', 'Activity', 'Scheduled', 'Capabilities']) {
      await page.getByRole('button', { name: destination, exact: true }).click()
      await expect(page.locator('.page')).toBeVisible()
      if (destination === 'Capabilities') {
        await expect(page.locator('.feature-strip')).toHaveCount(0)
        await expect(page.locator('.directory-tools')).toBeVisible()
        await expect(page.getByRole('button', { name: 'Disable Ask user' })).toHaveAttribute('aria-pressed', 'true')
        await page.getByRole('button', { name: 'Disable Ask user' }).click()
        const askUserConfirmation = page.getByRole('dialog', { name: 'Disable Ask user?' })
        await expect(askUserConfirmation).toContainText('Are you sure?')
        await askUserConfirmation.getByRole('button', { name: 'Yes, disable' }).click()
        await expect(page.getByRole('button', { name: 'Enable Ask user' })).toHaveAttribute('aria-pressed', 'false')
        await page.getByRole('button', { name: 'Enable Ask user' }).click()
        await expect(page.getByRole('button', { name: 'Disable Ask user' })).toHaveAttribute('aria-pressed', 'true')
        const browserToggle = page.getByRole('button', { name: 'Disable Browser' })
        await browserToggle.click()
        const browserConfirmation = page.getByRole('dialog', { name: 'Disable Browser?' })
        await browserConfirmation.getByRole('button', { name: 'Cancel' }).click()
        await expect(page.getByRole('button', { name: 'Disable Browser' })).toHaveAttribute('aria-pressed', 'true')
        const computerUseToggle = page.getByRole('button', { name: 'Enable Computer Use | TryCUA' })
        await expect(computerUseToggle).toHaveAttribute('aria-pressed', 'false')
        await computerUseToggle.click()
        await expect(page.getByRole('button', { name: 'Disable Computer Use | TryCUA' })).toHaveAttribute('aria-pressed', 'true')
        await expect.poll(() => JSON.parse(readFileSync(join(fixtureRoot, 'user-data', CURRENT_DESKTOP_STATE_FILENAME), 'utf8')).settings.computerUseEnabled).toBe(true)
        await page.getByRole('button', { name: 'Enable Pi MCP Adapter' }).click()
        await expect(page.getByRole('button', { name: 'Disable Pi MCP Adapter' })).toHaveAttribute('aria-pressed', 'true')
        await page.getByRole('button', { name: 'Add', exact: true }).click()
        const addDialog = page.getByRole('dialog', { name: 'Add a Pi capability' })
        await expect(addDialog.getByText('Add MCP', { exact: true })).toBeVisible()
        await expect(addDialog.getByText('Add Package', { exact: true })).toBeVisible()
        await expect(addDialog.getByText('Add Extension', { exact: true })).toBeVisible()
        await expect(addDialog.getByText(/Not every third-party package, plugin, or extension will work in Apex/)).toBeVisible()
        const addMcp = addDialog.getByRole('button', { name: /Add MCP/ })
        await expect(addMcp).toBeEnabled()
        await expect(addDialog.getByText('Server URL', { exact: true })).toHaveCount(0)
        await expect(addDialog.getByText('Authentication', { exact: true })).toHaveCount(0)
        await addDialog.getByRole('button', { name: 'Close' }).click()
      }
    }
    await page.locator('.app-rail').getByRole('button', { name: /^Settings/ }).click()
    await expect(page.getByRole('heading', { name: 'General' })).toBeVisible()
    await page.getByRole('button', { name: 'Providers', exact: true }).click()
    await expect(page.getByLabel('Search providers')).toBeVisible()
    await expect(page.locator('.provider-row')).not.toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Hide all', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Hide all', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Show all', exact: true })).toBeVisible()
    await expect(page.locator('.provider-row [role="switch"][aria-checked="true"]')).toHaveCount(0)
    await page.getByRole('tab', { name: /Models/ }).click()
    await expect(page.getByLabel('Search models')).toBeVisible()
    await expect(page.locator('.provider-model-row')).not.toHaveCount(0)
    await page.getByRole('button', { name: 'Harness', exact: true }).click()
    await expect(page.getByRole('switch', { name: /Show reasoning summaries/ })).toBeChecked()
    await expect(page.getByRole('switch', { name: /Show tool calls/ })).toBeChecked()
    await page.keyboard.press('Meta+K')
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible()
    await page.keyboard.press('Escape')
  })

  test('installs, disables, and restores Pi MCP support from its directory toggle', async () => {
    await page.getByRole('button', { name: 'Capabilities', exact: true }).click()

    const enable = page.getByRole('button', { name: 'Enable Pi MCP Adapter' })
    await expect(enable).toHaveAttribute('aria-pressed', 'false')
    await enable.click()
    await expect(page.getByRole('button', { name: 'Disable Pi MCP Adapter' })).toHaveAttribute('aria-pressed', 'true')
    const settingsPath = join(fixtureRoot, 'home', '.pi', 'agent', 'settings.json')
    await expect.poll(() => JSON.parse(readFileSync(settingsPath, 'utf8')).packages).toContain('npm:pi-mcp-adapter')
    await expect(page.getByRole('status').filter({ hasText: 'Pi MCP Adapter installed.' })).toBeVisible()

    await expect(page.getByRole('heading', { name: 'Extend Pi' })).toBeVisible()

    await page.getByRole('button', { name: 'Add', exact: true }).click()
    const chooser = page.getByRole('dialog', { name: 'Add a Pi capability' })
    await chooser.getByRole('button', { name: /Add MCP/ }).click()
    const addDialog = page.getByRole('dialog', { name: 'Add MCP server' })
    await addDialog.getByLabel('Server name').fill('docs')
    await addDialog.getByLabel('Executable').fill('mcp-docs')
    await addDialog.getByLabel(/Arguments/).fill('--local')
    await addDialog.getByRole('button', { name: 'Save local server' }).click()
    const mcpPath = join(fixtureRoot, 'home', '.pi', 'agent', 'mcp.json')
    await expect.poll(() => existsSync(mcpPath) ? JSON.parse(readFileSync(mcpPath, 'utf8')).mcpServers.docs : null).toEqual({ command: 'mcp-docs', args: ['--local'], enabled: true })

    await addDialog.getByRole('button', { name: 'Close' }).click()

    await page.getByRole('button', { name: 'Disable Pi MCP Adapter' }).click()
    const confirmation = page.getByRole('dialog', { name: 'Disable Pi MCP Adapter?' })
    await expect(confirmation).toContainText('Are you sure?')
    await confirmation.getByRole('button', { name: 'Yes, disable' }).click()
    await expect(page.getByRole('button', { name: 'Enable Pi MCP Adapter' })).toHaveAttribute('aria-pressed', 'false')
    await expect.poll(() => JSON.parse(readFileSync(settingsPath, 'utf8')).packages).toEqual([
      { source: 'npm:pi-mcp-adapter', extensions: [], skills: [], prompts: [], themes: [] },
    ])

    await page.getByRole('button', { name: 'Enable Pi MCP Adapter' }).click()
    await expect(page.getByRole('button', { name: 'Disable Pi MCP Adapter' })).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => JSON.parse(readFileSync(settingsPath, 'utf8')).packages).toContain('npm:pi-mcp-adapter')
  })

  test('keeps transcript text from showing through the composer surface', async () => {
    if (await page.locator('.inspector').isVisible()) await page.getByRole('button', { name: 'Toggle inspector' }).click()
    await expect(page.locator('.composer')).toBeVisible()
    const colors = await page.locator('.composer').evaluate((node) => {
      const probe = document.createElement('div')
      probe.style.background = 'var(--surface-raised)'
      document.body.append(probe)
      const surface = getComputedStyle(probe).backgroundColor
      probe.remove()
      return { composer: getComputedStyle(node).backgroundColor, surface }
    })
    expect(colors.composer).toBe(colors.surface)
    expect(colors.composer).not.toContain('rgba')
  })

  test('applies themed native select colors and restores system appearance', async () => {
    await page.keyboard.press('Meta+,')
    await page.getByRole('button', { name: 'Appearance', exact: true }).click()
    const nativeSelectTheme = () => page.evaluate(() => {
      const select = document.createElement('select')
      const option = document.createElement('option')
      option.textContent = 'Theme probe'
      select.append(option)
      const themeSample = document.createElement('span')
      themeSample.style.color = 'var(--text)'
      themeSample.style.backgroundColor = 'var(--surface-raised)'
      document.body.append(select, themeSample)
      const selectStyle = getComputedStyle(select)
      const optionStyle = getComputedStyle(option)
      const themeStyle = getComputedStyle(themeSample)
      const result = {
        scheme: selectStyle.colorScheme,
        optionColor: optionStyle.color,
        optionBackground: optionStyle.backgroundColor,
        themeColor: themeStyle.color,
        themeBackground: themeStyle.backgroundColor,
      }
      select.remove()
      themeSample.remove()
      return result
    })
    for (const mode of ['Light', 'Dark']) {
      await page.getByRole('button', { name: mode, exact: true }).click()
      await expect(page.locator('html')).toHaveAttribute('data-theme', mode.toLowerCase())
      const colors = await nativeSelectTheme()
      expect(colors.scheme).toBe(mode.toLowerCase())
      expect(colors.optionColor).toBe(colors.themeColor)
      expect(colors.optionBackground).toBe(colors.themeBackground)
    }
    await page.getByRole('button', { name: /System/ }).click()
  })

  test('increases interface text within the bounded appearance choices', async () => {
    await page.keyboard.press('Meta+,')
    await page.getByRole('button', { name: 'Appearance', exact: true }).click()
    await page.getByRole('radio', { name: 'Larger', exact: true }).click()
    await expect(page.getByRole('radio', { name: 'Larger', exact: true })).toHaveAttribute('aria-checked', 'true')
    await expect.poll(async () => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.getZoomFactor())).toBeCloseTo(1.15, 2)

    await page.setViewportSize({ width: 480, height: 700 })
    // The docked sidebar folds away before the narrow layout settles.
    await expect(page.locator('.sidebar')).toHaveCount(0, { timeout: 20_000 })
    await expect.poll(() => page.locator('.settings-row--text-size').evaluate((row) => row.scrollWidth <= row.clientWidth)).toBe(true)
    await page.setViewportSize({ width: 1440, height: 920 })
    await page.getByRole('radio', { name: 'Default', exact: true }).click()
    await expect.poll(async () => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.getZoomFactor())).toBeCloseTo(1.1, 2)
  })

  test('traps modal focus, closes on Escape, and restores the trigger', async () => {
    await page.keyboard.press('Meta+,')
    await page.getByRole('button', { name: 'Browser', exact: true }).first().click()
    const trigger = page.getByRole('button', { name: 'Clear data' })
    await trigger.click()
    const dialog = page.getByRole('dialog', { name: 'Clear browser data?' })
    await expect(dialog).toBeVisible()
    await expect(page.getByRole('button', { name: 'Close' })).toBeFocused()
    await expect(page.locator('.app-shell')).toHaveAttribute('inert')
    await page.keyboard.press('Meta+K')
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toHaveCount(0)
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(trigger).toBeFocused()
    await expect(page.locator('.app-shell')).not.toHaveAttribute('inert')
  })

  test('supports keyboard navigation for composer suggestions', async () => {
    await page.getByRole('button', { name: /^New session/ }).first().click()
    const composer = page.getByRole('combobox', { name: 'Message Pi' })
    await composer.fill('/co')
    const options = page.locator('.composer-menu').getByRole('option')
    await expect(options.nth(1)).toBeVisible()
    await expect(composer).toHaveAttribute('aria-expanded', 'true')
    await page.keyboard.press('ArrowDown')
    await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true')
    const label = await options.nth(1).locator('strong').textContent()
    await page.keyboard.press('Enter')
    await expect(composer).toHaveValue(`${label} `)
    await expect(composer).toHaveAttribute('aria-expanded', 'false')
    await page.getByRole('button', { name: /^New session/ }).first().click()
    await expect(page.getByRole('combobox', { name: 'Message Pi' })).toHaveValue('')
  })



  test('round-trips a grouped Pi ask_user questionnaire', async () => {
    await page.evaluate(() => window.apex.settings.update({ askUserEnabled: true }))
    const composer = page.getByRole('combobox', { name: 'Message Pi' })
    await composer.fill('Ask me two questions')
    await composer.press('Enter')

    const dialog = page.getByRole('region', { name: 'Answer 2 questions' })
    await expect(dialog).toBeVisible()
    const context = dialog.getByRole('textbox', { name: 'Additional context' })
    const inputBox = await context.boundingBox()
    const controlBox = await dialog.locator('.astryx-text-input').boundingBox()
    expect(inputBox!.height).toBeLessThanOrEqual(controlBox!.height)
    await expect(page.getByRole('dialog', { name: 'Answer 2 questions' })).toHaveCount(0)
    await expect(page.locator('.conversation-bottom-dock')).toContainText('Question 1 of 2')
    await expect(page.locator('.work-disclosure.is-running')).toBeVisible()
    const workStatus = page.locator('.transcript + * .work-disclosure__status')
    await expect(workStatus).toBeVisible()
    await expect(page.locator('.transcript .work-disclosure__status')).toHaveCount(0)
    await expect(workStatus).toHaveAttribute('role', 'status')
    await expect(workStatus).toContainText('Waiting for your answer')
    const work = page.getByRole('region', { name: 'Agent work activity' })
    await expect(work.getByRole('button', { name: 'Thought', exact: true })).toBeVisible()
    const exchange = work.getByRole('region', { name: 'Waiting for your answers to 2 questions' })
    await expect(exchange.getByText('Which release channel?', { exact: true })).toBeVisible()
    await expect(page.locator('.thinking-dots')).toHaveCount(0)
    await expect(dialog).toContainText('Question 1 of 2')
    await context.fill('For the pilot')
    await dialog.getByRole('option', { name: 'Beta' }).click()
    await expect(dialog).toContainText('Question 2 of 2')

    await dialog.getByRole('option', { name: 'Safety' }).click()
    await expect(dialog).toContainText('Submit answers')
    const submitStep = dialog.locator('.extension-questionnaire__progress button').last()
    await expect(submitStep).toHaveAttribute('aria-current', 'step')
    await expect(submitStep).toBeFocused()
    await page.keyboard.press('Control+ArrowLeft')
    await expect(dialog).toContainText('Question 2 of 2')
    await expect(dialog.getByRole('option', { name: 'Safety' })).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Control+ArrowLeft')
    await expect(dialog).toContainText('Question 1 of 2')
    await expect(dialog.getByRole('textbox', { name: 'Additional context' })).toHaveValue('For the pilot')
    await page.keyboard.press('Control+ArrowRight')
    await expect(dialog).toContainText('Question 2 of 2')

    await dialog.getByRole('option', { name: 'Other (type your own answer)' }).click()
    await dialog.getByRole('textbox', { name: 'Your answer' }).fill('A custom priority')
    await page.keyboard.press('Enter')
    await expect(dialog).toContainText('Submit answers')
    await dialog.getByRole('button', { name: 'Submit answers', exact: true }).click()
    await expect(dialog).toHaveCount(0)

    expect(JSON.parse(readFileSync(join(fixtureRoot, 'prompt-args.json'), 'utf8'))).toMatchObject({
      type: 'prompt',
      message: 'Ask me two questions',
    })
    const runtimeArgs = JSON.parse(readFileSync(join(fixtureRoot, 'pi-runtime-args.json'), 'utf8')) as string[]
    expect(runtimeArgs).toContain(join(process.cwd(), 'apps', 'desktop', 'assets', 'extensions', 'apex-ask-user.ts'))
    const answered = page.getByRole('region', { name: 'You answered 2 questions' })
    const releaseAnswer = answered.getByRole('listitem').filter({ hasText: 'Which release channel?' })
    await expect(releaseAnswer.getByText('Beta', { exact: true })).toBeVisible()
    await expect(releaseAnswer.getByText('For the pilot', { exact: true })).toBeVisible()
    const priorityAnswer = answered.getByRole('listitem').filter({ hasText: 'What should I optimize for?' })
    await expect(priorityAnswer.getByText('A custom priority', { exact: true })).toBeVisible()
    await expect(page.locator('.activity-line--reasoning')).toHaveCount(0)

    const completedRow = page.locator('.session-row-wrap').filter({ hasText: 'Post-completion catalog refresh' })
    await expect(completedRow).toHaveCount(1)
    await expect(completedRow).toHaveClass(/session-row-wrap--complete/)
    await expect(completedRow).toHaveClass(/is-selected/)
    await expect(completedRow).not.toHaveClass(/has-attention/)
    await expect(page.getByRole('status', { name: 'A session turn ended or needs attention' })).toHaveCount(0)
    await completedRow.locator('.session-row').click()
  })



  test('preserves a rejected shell draft while rolling back the committed setting', async () => {
    await page.keyboard.press('Meta+,')
    await page.getByRole('button', { name: 'Terminal', exact: true }).first().click()
    const shell = page.getByLabel('Shell executable')
    const rejectedDraft = '/definitely/not-an-executable'
    await expect(shell).toHaveValue(fixtureShell)
    await shell.fill(rejectedDraft)
    await expect(shell).toHaveValue(rejectedDraft)
    await expect(page.getByRole('alert')).toHaveCount(0)

    await shell.press('Enter')

    const inlineError = page.getByRole('alert').filter({ hasText: /setting could not be saved/i })
    await expect(inlineError).toBeVisible()
    await expect(shell).toHaveAttribute('aria-invalid', 'true')
    await expect(shell).toHaveAccessibleDescription(/setting could not be saved/i)
    await expect(page.locator('.toast')).toContainText(/shell is not executable/i)
    await expect(shell).toHaveValue(rejectedDraft)
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled()
    await expect.poll(() => page.evaluate(() => window.apex.settings.get().then((settings) => settings.terminalShell))).toBe(fixtureShell)

    await page.getByRole('button', { name: 'General', exact: true }).click()
    await page.getByRole('button', { name: 'Terminal', exact: true }).first().click()
    await expect(shell).toHaveValue(fixtureShell)
  })

  test('folds the session list before switching to a resizable inspector drawer', async () => {
    const handle = page.getByRole('separator', { name: 'Resize inspector' })
    const inspector = page.locator('.inspector')
    const width = () => inspector.evaluate(node => Math.round(node.getBoundingClientRect().width))
    await expect(handle).toBeVisible()
    await handle.press('End')
    const preferred = Number(await handle.getAttribute('aria-valuenow'))
    for (const size of [1024, 981, 980, 900, 870]) {
      await page.setViewportSize({ width: size, height: 740 })
      await expect(page.locator('.sidebar')).toHaveCount(0)
      await expect(inspector).toHaveCSS('position', 'relative')
      await expect(handle).toBeVisible()
      await expect.poll(() => page.locator('.conversation-pane').evaluate(node => node.clientWidth)).toBeGreaterThanOrEqual(460)
    }
    await page.setViewportSize({ width: 800, height: 740 })
    await expect(inspector).toHaveCSS('position', 'fixed')
    await expect(page.locator('.panel-scrim--inspector')).toBeVisible()
    await expect(page.locator('.conversation-column')).toHaveAttribute('inert', '')
    await handle.press('Home')
    await expect.poll(width).toBe(280)
    const box = (await handle.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + 80)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 - 104, box.y + 80, { steps: 5 })
    await page.mouse.up()
    await expect.poll(width).toBe(384)
    await page.setViewportSize({ width: 420, height: 740 })
    await expect.poll(width).toBeLessThanOrEqual(314)
    expect(await width()).toBeGreaterThan(280)
    await page.screenshot({ path: test.info().outputPath('inspector-drawer.png'), scale: 'css' })
    await page.setViewportSize({ width: 800, height: 740 })
    await expect.poll(width).toBe(384)
    await page.setViewportSize({ width: 420, height: 740 })
    await expect.poll(width).toBeLessThanOrEqual(314)
    const limited = await width()
    await handle.press('ArrowRight')
    await expect.poll(width).toBe(limited - 12)
    await handle.dblclick()
    await expect.poll(width).toBe(280)
    await page.setViewportSize({ width: 800, height: 740 })
    await expect.poll(width).toBeGreaterThan(280)
    await page.setViewportSize({ width: 1440, height: 920 })
    await expect(page.locator('.sidebar')).toBeVisible()
    await expect.poll(width).toBe(preferred)
    await expect(page.locator('.conversation-column')).not.toHaveAttribute('inert')
  })

  test('grows the transcript column on a wide pane and keeps the docked surfaces aligned', async () => {
    await page.getByRole('button', { name: /^New session/ }).first().click()
    await page.setViewportSize({ width: 1800, height: 900 })
    if (await page.locator('.inspector').isVisible()) {
      await page.getByRole('button', { name: 'Toggle inspector', exact: true }).click()
      await expect(page.locator('.inspector')).toBeHidden()
    }
    const measure = () => page.evaluate(() => {
      const width = (selector: string) => document.querySelector(selector)?.getBoundingClientRect().width ?? 0
      return { pane: width('.conversation-pane'), column: width('.transcript__inner'), dock: width('.conversation-bottom-dock'), scroller: document.querySelector('.transcript')?.clientWidth ?? 0 }
    })

    // The window manager may hand back less than the requested viewport, so the
    // expected column is derived from the pane the app actually got.
    await expect.poll(async () => (await measure()).pane).toBeGreaterThan(894)
    const wide = await measure()
    expect(wide.column).toBeCloseTo(Math.min(860, Math.max(680, wide.pane * 0.85)), 0)
    expect(wide.column).toBeGreaterThan(680)
    expect(wide.column).toBeLessThanOrEqual(860)
    // The scrolled column and the absolutely positioned dock share one measure,
    // so they must stay the same width even when a scrollbar takes up space.
    expect(wide.column).toBeCloseTo(wide.dock, 1)

    await page.setViewportSize({ width: 720, height: 700 })
    await expect.poll(async () => (await measure()).pane).toBeLessThan(680)
    const compact = await measure()
    // Below the reading minimum the column fills the scroll area, which is the
    // pane minus whatever a non-overlay scrollbar takes.
    // clientWidth is integer rounded, so allow a pixel of slack.
    expect(Math.abs(compact.column - compact.scroller)).toBeLessThanOrEqual(1)
    expect(compact.column).toBeLessThanOrEqual(compact.pane)
  })

  test('keeps compact drawers mutually exclusive and restores the docked sidebar', async () => {
    await page.setViewportSize({ width: 720, height: 700 })
    await expect(page.locator('.sidebar')).toHaveCount(0)
    await expect(page.locator('.inspector')).toBeVisible()
    await page.getByRole('button', { name: /Show sidebar/ }).click()
    await expect(page.locator('.sidebar')).toHaveCSS('position', 'fixed')
    await expect(page.locator('.inspector')).toBeHidden()
    await expect(page.locator('.workbench')).toHaveAttribute('inert', '')
    await page.locator('.sidebar').getByRole('button', { name: /Hide sidebar/ }).click()
    await expect(page.locator('.sidebar')).toHaveCount(0)
    await expect(page.locator('.workbench')).not.toHaveAttribute('inert')
    await expect(page.locator('.inspector')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('.inspector')).toBeHidden()
    await page.setViewportSize({ width: 1440, height: 920 })
    await expect(page.locator('.sidebar')).toBeVisible()
    await expect(page.locator('.inspector')).toBeHidden()
  })

  test('attaches an isolated browser guest without navigation errors', async () => {
    await page.getByRole('button', { name: /^New session/ }).first().click()
    await addInspectorTab(page, 'Files')
    await addInspectorTab(page, 'Browser')
    const guest = page.locator('webview[partition="persist:apex-browser"]')
    await expect(guest).toHaveCount(1)
    await expect.poll(() => guest.evaluate(async (node) => {
      const webview = node as HTMLElement & { executeJavaScript(script: string): Promise<unknown> }
      return webview.executeJavaScript('typeof window.apex')
    })).toBe('undefined')
    await page.waitForTimeout(2_500)
    expect(actionableErrors.filter((error) => /ERR_ABORTED|GUEST_VIEW_MANAGER_CALL/i.test(error))).toEqual([])
    await addInspectorTab(page, 'Changes')
    const browserTab = page.getByRole('tab', { name: 'Browser' })
    await browserTab.click()
    await browserTab.press('ArrowRight')
    const changesTab = page.getByRole('tab', { name: 'Changes' })
    await expect(changesTab).toHaveAttribute('aria-selected', 'true')
    await changesTab.press('ArrowLeft')
    await expect(browserTab).toHaveAttribute('aria-selected', 'true')
    await browserTab.press('ArrowLeft')
    await expect(page.getByRole('tab', { name: 'Files' })).toHaveAttribute('aria-selected', 'true')
  })

  test('binds Git to a secondary workspace and clears stale paths during a folder switch', async () => {
    await addInspectorTab(page, 'Changes')
    await expect(page.locator('.file-changes')).toContainText('secondary-change.txt')
    await expect(page.getByRole('button', { name: /Stage$/ }).last()).toBeVisible()

    await page.locator('.session-row').filter({ hasText: 'Primary workspace fixture' }).click()
    await expect(page.locator('.file-changes')).not.toContainText('secondary-change.txt')
    await expect(page.locator('.file-changes')).toContainText('README.md')

    await page.locator('.session-row').filter({ hasText: 'Hermetic desktop fixture' }).click()
    await expect(page.locator('.file-changes')).toContainText('secondary-change.txt')
    await page.getByRole('button', { name: /Stage$/ }).last().click()
    await page.getByRole('button', { name: 'Staged', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Staged', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.file-changes')).toContainText('secondary-change.txt')
    await page.getByRole('button', { name: /Unstage$/ }).last().click()
  })
  test('undoes a file from the Changes tab', async () => {
    await page.locator('.session-row-wrap').filter({ hasText: 'Hermetic desktop fixture' }).locator('.session-row').click()
    await addInspectorTab(page, 'Changes')
    await page.locator('.file-changes > button').first().click()
    await page.getByRole('button', { name: 'Undo changes', exact: true }).click()
    const undoDialog = page.getByRole('dialog', { name: 'Undo file changes?' })
    await expect(undoDialog).toContainText('staged and unstaged changes')
    await undoDialog.getByRole('button', { name: 'Undo changes', exact: true }).click()
    await expect.poll(() => readFileSync(join(fixtureRoot, 'secondary-project', 'secondary-change.txt'), 'utf8')).toMatch(/^base\r?\n$/)
    await expect(page.locator('.file-changes')).toContainText('No unstaged changes.')
  })

  test('detaches individual tabs into separate windows and docks them back cleanly', async () => {
    await page.locator('.session-row[title="Hermetic desktop fixture"]').click()
    const chat = page.locator('.conversation-column')
    const dockedWidth = (await chat.boundingBox())!.width
    await addInspectorTab(page, 'Files')
    await addInspectorTab(page, 'Browser')

    // Detach Browser tab alone — Files and Overview remain docked in the right sidebar.
    const browserPopup = await detachInspectorTab('Browser')
    await expect(browserPopup).toHaveTitle(/Browser - Hermetic desktop fixture/)
    await expect(browserPopup.getByRole('complementary', { name: 'Browser inspector' })).toBeVisible()
    await expect(page.locator('.inspector')).toBeVisible()
    await expect(page.getByRole('tab', { name: 'Files', selected: true })).toBeVisible()
    await expect(page.getByRole('tab', { name: 'Browser' })).toHaveCount(0)

    const nativeBrowser = await app!.browserWindow(browserPopup)
    expect(await nativeBrowser.evaluate((win) => win.isMovable() && win.isResizable())).toBe(true)
    await nativeBrowser.evaluate((win) => win.setBounds({ x: 120, y: 120, width: 680, height: 600 }))
    await expect.poll(() => browserPopup.locator('.inspector').evaluate((node) => Math.abs(node.clientWidth - innerWidth))).toBeLessThanOrEqual(1)
    const guest = browserPopup.locator('.browser-webview')
    await expect.poll(() => guest.evaluate((node) => {
      try { return (node as Electron.WebviewTag).getWebContentsId() > 0 } catch { return false }
    })).toBe(true)

    // Detach Changes simultaneously in a second window and verify modals work inside it.
    await addInspectorTab(page, 'Changes')
    const changesPopup = await detachInspectorTab('Changes')
    await expect(changesPopup).toHaveTitle(/Changes - Hermetic desktop fixture/)
    await changesPopup.locator('.file-changes > button').first().click()
    await changesPopup.getByRole('button', { name: 'Undo changes', exact: true }).click()
    const dialog = changesPopup.getByRole('dialog', { name: 'Undo file changes?' })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()

    // Detach the remaining docked tabs (Files and Overview) — right sidebar collapses and chat widens.
    const filesPopup = await detachInspectorTab('Files')
    const overviewPopup = await detachInspectorTab('Overview')
    await expect(page.locator('.inspector')).toBeHidden()
    await expect.poll(async () => (await chat.boundingBox())!.width).toBeGreaterThan(dockedWidth + 200)
    await expect.poll(() => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(5)

    // Switching sessions updates every detached tab window title.
    await page.locator('.session-row[title="Pi hermetic fixture"]').click()
    await expect(browserPopup).toHaveTitle(/Browser - Pi hermetic fixture/)
    await expect(filesPopup).toHaveTitle(/Files - Pi hermetic fixture/)
    await browserPopup.screenshot({ path: test.info().outputPath('detached-inspector.png') })

    // Dock Files back from its own window header while the other windows remain open.
    await filesPopup.getByRole('button', { name: 'Dock Files tab' }).click()
    await expect(page.getByRole('tab', { name: 'Files', selected: true })).toBeVisible()
    await expect.poll(async () => (await chat.boundingBox())!.width).toBeCloseTo(dockedWidth, 0)

    // Dock the rest via their windows and OS close, including compact viewport behavior.
    await changesPopup.getByRole('button', { name: 'Dock Changes tab' }).click()
    await browserPopup.getByRole('button', { name: 'Dock Browser tab' }).click()
    await overviewPopup.getByRole('button', { name: 'Dock Overview tab' }).click()
    await expect(page.getByRole('tab', { name: 'Overview', selected: true })).toBeVisible()

    // Close all other tabs so Overview is the only docked tab, then detach and test compact overlay on OS close.
    await page.getByRole('button', { name: 'Close Files tab' }).click()
    await page.getByRole('button', { name: 'Close Browser tab' }).click()
    await page.getByRole('button', { name: 'Close Changes tab' }).click()
    const reopened = await detachInspectorTab('Overview')
    await expect(reopened.getByRole('button', { name: 'Dock Overview tab' })).toBeVisible()
    await page.setViewportSize({ width: 700, height: 700 })
    await expect(page.getByRole('button', { name: /Show sidebar/ })).toBeVisible()
    await expect(chat).not.toHaveAttribute('inert')
    await (await app!.browserWindow(reopened)).evaluate((win) => win.close())
    await expect(page.getByRole('button', { name: 'Detach Overview tab', exact: true })).toBeVisible()
    await expect(chat).toHaveAttribute('inert')
    await expect.poll(() => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
    expect(actionableErrors).toEqual([])
  })

  test('keeps the browser preview address when detaching the Browser tab and follows Activity', async () => {
    const server = createServer((request, response) => {
      response.setHeader('Content-Type', 'text/html')
      response.end(request.url === '/next' ? '<title>Next page</title>' : '<title>Inspector preview</title>')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Expected an HTTP port')
      const url = `http://127.0.0.1:${address.port}/preview`
      const guestUrl = (host: Page) => host.locator('.browser-webview').evaluate((node) => {
        try { return (node as Electron.WebviewTag).getURL() } catch { return '' }
      })
      await addInspectorTab(page, 'Browser')
      const child = await detachInspectorTab('Browser')
      await expect.poll(() => guestUrl(child)).toBe('about:blank')
      const addressField = child.getByRole('textbox', { name: 'Browser address' })
      await addressField.fill(url)
      await addressField.press('Enter')
      await expect.poll(() => guestUrl(child)).toBe(url)
      await child.getByRole('button', { name: 'Dock Browser tab' }).click()
      await expect.poll(() => guestUrl(page)).toBe(url)
      const reopened = await detachInspectorTab('Browser')
      await expect.poll(() => guestUrl(reopened)).toBe(url)
      // An adopted webview keeps its old window's prototype even when its ownerDocument changes.
      expect(await reopened.locator('.browser-webview').evaluate((node) => node instanceof HTMLElement)).toBe(true)
      const next = new URL('/next', url).href
      const detachedAddress = reopened.getByRole('textbox', { name: 'Browser address' })
      await detachedAddress.fill(next)
      await detachedAddress.press('Enter')
      await expect.poll(() => guestUrl(reopened)).toBe(next)
      await reopened.getByRole('button', { name: 'Dock Browser tab' }).click()
      await expect.poll(() => page.locator('.browser-webview').evaluate(async (node) => {
        try { return await (node as Electron.WebviewTag).executeJavaScript('document.title') } catch { return '' }
      })).toBe('Next page')
      await page.getByRole('button', { name: 'Activity', exact: true }).click()
      const activity = await detachInspector()
      await expect(activity.getByRole('complementary', { name: 'Space details' })).toContainText('Global Chief')
      await page.getByRole('button', { name: 'Projects', exact: true }).click()
      await expect.poll(() => activity.isClosed()).toBe(true)
      expect(actionableErrors).toEqual([])
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  test('keeps inspector tabs and window actions reachable at default, minimum and expanded widths', async () => {
    const strip = page.locator('.inspector__tabs')
    const tabs = strip.getByRole('tablist', { name: 'Inspector views' })
    const handle = page.getByRole('separator', { name: 'Resize inspector' })
    const add = strip.getByRole('button', { name: 'Add inspector tab' })
    await expect(tabs.getByRole('tab')).toHaveCount(1)
    await expect(tabs.locator('.inspector__tab-label')).toBeVisible()
    await expect.poll(() => add.evaluate((button) => {
      const { width, height, left } = button.getBoundingClientRect()
      const overview = button.closest('.inspector__tabs')!.querySelector('[role="tab"]')!.getBoundingClientRect()
      const style = getComputedStyle(button)
      const radii = [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomLeftRadius, style.borderBottomRightRadius]
      const icon = button.querySelector('svg')?.getBoundingClientRect()
      return width === 20 && height === 20 && radii.every((radius) => parseFloat(radius) >= 10) && icon?.width === 20 && icon.height === 20 && Math.abs(icon.left - left) < 0.01 && left >= overview.right && left - overview.right <= 10
    })).toBe(true)
    const assertFits = async () => {
      await expect(tabs.getByRole('tab', { selected: true })).toBeVisible()
      await expect(strip.getByRole('button', { name: /^Detach .+ tab$/ })).toBeVisible()
      await expect(strip.getByRole('button', { name: /Expand inspector|Restore inspector width/ })).toBeVisible()
      await expect.poll(() => strip.evaluate((element) => {
        const bounds = element.getBoundingClientRect()
        return [...element.querySelectorAll('button')].every((button) => {
          const rect = button.getBoundingClientRect()
          return rect.width > 0 && rect.left >= bounds.left && rect.right <= bounds.right
        })
      })).toBe(true)
    }
    for (const name of ['Changes', 'Agents', 'Files', 'Editor', 'Browser', 'Design']) await addInspectorTab(page, name)
    await tabs.getByRole('tab', { name: 'Overview' }).click()
    await assertFits()
    await handle.press('Home')
    await expect.poll(() => tabs.getByRole('tab').count()).toBeLessThan(7)
    await expect(add).toBeVisible()
    await assertFits()
    await tabs.getByRole('tab', { selected: true }).press('End')
    await expect(tabs.getByRole('tab', { name: 'Design' })).toBeFocused()
    await strip.getByRole('button', { name: 'Close Design tab' }).click()
    await expect(tabs.getByRole('tab', { name: 'Browser', selected: true })).toBeVisible()
    await expect(add).toBeVisible()
    await assertFits()
    await addInspectorTab(page, 'Design')
    await strip.getByRole('button', { name: 'Expand inspector' }).click()
    await expect(tabs.getByRole('tab')).toHaveCount(7)
    await assertFits()
  })

  test('widens the inspector range when maximized or full screen and restores the saved width', async () => {
    await page.getByRole('button', { name: /^New session/ }).first().click()
    await page.getByRole('tab', { name: 'Overview' }).click()
    const handle = page.getByRole('separator', { name: 'Resize inspector' })
    await expect(handle).toBeVisible()
    // Hidden test windows have no window manager. Keep the workspace identical across modes.
    const mode = (state: 'maximize' | 'unmaximize' | 'enter-full-screen' | 'leave-full-screen') =>
      app!.evaluate(({ BrowserWindow }, event) => {
        const win = BrowserWindow.getAllWindows()[0]
        win.isMaximized = () => event === 'maximize'
        win.isFullScreen = () => event === 'enter-full-screen'
        win.emit(event)
      }, state)
    const row = await page.locator('.session-workspace').evaluate((el) => el.clientWidth)
    const normal = Math.min(Math.floor(row / 2), row - 460)
    await expect(handle).toHaveAttribute('aria-valuemax', String(normal))
    await mode('maximize')
    await expect(handle).toHaveAttribute('aria-valuemax', String(row - 360))
    await handle.press('End')
    const width = () => page.locator('.inspector').evaluate((el) => el.clientWidth)
    await expect.poll(width).toBeGreaterThan(normal)
    await mode('unmaximize')
    await expect.poll(width).toBeLessThanOrEqual(normal)
    await mode('enter-full-screen')
    await expect.poll(width).toBeGreaterThan(normal)
    await mode('leave-full-screen')
    await expect(handle).toHaveAttribute('aria-valuemax', String(normal))
  })

  test('resizes the inspector horizontally and terminal vertically', async () => {
    await page.getByRole('button', { name: /^New session/ }).first().click()
    await page.getByRole('tab', { name: 'Overview' }).click()

    const inspector = page.locator('.inspector')
    const inspectorHandle = page.getByRole('separator', { name: 'Resize inspector' })
    await expect(inspectorHandle).toBeVisible()
    const inspectorBefore = await inspector.boundingBox()
    const inspectorHandleBox = await inspectorHandle.boundingBox()
    expect(inspectorBefore).not.toBeNull()
    expect(inspectorHandleBox).not.toBeNull()
    await page.mouse.move(inspectorHandleBox!.x + inspectorHandleBox!.width / 2, inspectorHandleBox!.y + 80)
    await page.mouse.down()
    await page.mouse.move(inspectorHandleBox!.x - 72, inspectorHandleBox!.y + 80, { steps: 5 })
    await page.mouse.up()
    const inspectorAfter = await inspector.boundingBox()
    expect(inspectorAfter!.width).toBeGreaterThan(inspectorBefore!.width + 50)
    await inspectorHandle.focus()
    await page.keyboard.press('ArrowRight')
    expect((await inspector.boundingBox())!.width).toBeLessThan(inspectorAfter!.width)

    await page.getByLabel(/Toggle terminal/).click()
    const drawer = page.locator('.terminal-drawer')
    const terminalHandle = page.getByRole('separator', { name: 'Resize terminal' })
    await expect(terminalHandle).toBeVisible()
    await drawer.evaluate(async (element) => { await Promise.all(element.getAnimations().map((animation) => animation.finished)) })
    const terminalBefore = await drawer.boundingBox()
    expect(terminalBefore).not.toBeNull()
    await expect.poll(async () => Number(await terminalHandle.getAttribute('aria-valuemax'))).toBeGreaterThan(terminalBefore!.height + 44)
    await terminalHandle.hover()
    const terminalHandleBox = await terminalHandle.boundingBox()
    expect(terminalHandleBox).not.toBeNull()
    const terminalHandleCenter = {
      x: terminalHandleBox!.x + terminalHandleBox!.width / 2,
      y: terminalHandleBox!.y + terminalHandleBox!.height / 2,
    }
    await page.mouse.move(terminalHandleCenter.x, terminalHandleCenter.y)
    await page.mouse.down()
    await expect(terminalHandle).toHaveAttribute('data-resizing', 'true')
    await page.mouse.move(terminalHandleCenter.x, terminalHandleCenter.y - 64, { steps: 5 })
    await page.mouse.up()
    const terminalAfter = await drawer.boundingBox()
    expect(terminalAfter!.height).toBeGreaterThan(terminalBefore!.height + 44)
    await terminalHandle.focus()
    await page.keyboard.press('ArrowDown')
    expect((await drawer.boundingBox())!.height).toBeLessThan(terminalAfter!.height)
    await page.getByLabel('Close terminal', { exact: true }).click()
  })

  test('keeps terminal tabs and shell output when navigating or hiding the drawer, but not on explicit close', async () => {
    const drawer = page.getByRole('region', { name: 'Integrated terminal' })
    const terminal = page.getByRole('button', { name: /Toggle terminal/ })
    const composer = page.locator('.composer textarea')
    await page.locator('.session-row[title="Hermetic desktop fixture"]').click()
    await page.getByRole('button', { name: 'Projects', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Projects', level: 1 })).toBeVisible()
    await page.keyboard.press('Control+j')
    await expect(drawer.locator('.xterm-helper-textarea')).toBeFocused()
    await page.keyboard.type('echo navigation-marker')
    await page.keyboard.press('Enter')
    await expect(drawer.locator('.xterm-rows')).toContainText('navigation-marker')
    await drawer.getByRole('button', { name: 'New terminal' }).click()
    await expect(drawer.locator('.xterm-helper-textarea').last()).toBeFocused()
    await page.keyboard.press('Control+j')
    await expect(drawer).toBeHidden()
    await expect(composer).toBeFocused()
    await terminal.click()
    await expect(drawer.getByRole('tab')).toHaveCount(2)

    await page.getByRole('button', { name: 'Scheduled', exact: true }).click()
    await expect(drawer).toBeHidden()
    // Project tools belong to the session view.
    await expect(terminal).toHaveCount(0)
    await page.getByRole('button', { name: 'Back to session', exact: true }).click()
    await expect(composer).toBeFocused()
    await expect(terminal).toHaveAttribute('aria-pressed', 'true')
    await expect(drawer.getByRole('tab')).toHaveCount(2)
    await drawer.getByRole('tab').first().click()
    await expect(drawer.locator('.xterm-rows').first()).toContainText('navigation-marker')
    await drawer.getByRole('button', { name: 'Close terminal', exact: true }).click()
    await expect(page.locator('.terminal-drawer')).toHaveCount(0)
  })

  test('shuts down cleanly with an active terminal', async () => {
    await page.getByLabel(/Toggle terminal/).click()
    const drawer = page.locator('.terminal-drawer:not([hidden])')
    const input = drawer.locator('.xterm-helper-textarea')
    await expect(input).toBeVisible()
    await input.click()
    await page.keyboard.type('while true; do sleep 1; done')
    await page.keyboard.press('Enter')
    // Intentionally leave the PTY open. The shared teardown closes the
    // Electron app and exercises the native node-pty shutdown path.
  })

  test('shares a terminal across sessions in one folder without leaking it into another folder', async () => {
    await page.getByLabel(/Toggle terminal/).click()
    const visibleDrawer = page.locator('.terminal-drawer:not([hidden])')
    const input = visibleDrawer.locator('.xterm-helper-textarea')
    await expect(input).toBeVisible()
    await input.click()
    await page.keyboard.type('echo secondary-session-state')
    await page.keyboard.press('Enter')
    await expect(visibleDrawer.locator('.xterm-rows')).toContainText('secondary-session-state', { timeout: 8_000 })

    await page.locator('.session-row').filter({ hasText: 'Primary workspace fixture' }).click()
    await expect(page.locator('.terminal-drawer:not([hidden])')).toHaveCount(0)
    await page.getByLabel(/Toggle terminal/).click()
    const primaryDrawer = page.locator('.terminal-drawer:not([hidden])')
    const primaryInput = primaryDrawer.locator('.xterm-helper-textarea')
    await expect(primaryInput).toBeVisible()
    await primaryInput.click()
    await page.keyboard.type(process.platform === 'win32' ? 'cd' : 'pwd')
    await page.keyboard.press('Enter')
    await expect(primaryDrawer.locator('.xterm-rows')).toContainText(/apex-e2e-[^/\\]+[/\\]project/, { timeout: 8_000 })
    await expect(primaryDrawer.locator('.xterm-rows')).not.toContainText('secondary-session-state')

    await page.locator('.session-row').filter({ hasText: 'Hermetic desktop fixture' }).click()
    await expect(page.locator('.terminal-drawer:not([hidden]) .xterm-rows')).toContainText('secondary-session-state')
    await page.locator('.session-row-wrap').filter({ hasText: 'Ownership peer fixture' }).locator('.session-row').click()
    await expect(page.locator('.terminal-drawer:not([hidden]) .xterm-rows')).toContainText('secondary-session-state')
    await page.locator('.session-row').filter({ hasText: 'Primary workspace fixture' }).click()
    await expect(page.locator('.terminal-drawer:not([hidden]) .xterm-rows')).toContainText(/apex-e2e-[^/\\]+[/\\]project/)
    await page.locator('.terminal-drawer:not([hidden])').getByLabel('Close terminal', { exact: true }).click()
    await page.locator('.session-row').filter({ hasText: 'Hermetic desktop fixture' }).click()
    await page.locator('.terminal-drawer:not([hidden])').getByLabel('Close terminal', { exact: true }).click()
  })

  test('opens independent terminal tabs inside the conversation column', async () => {
    const project = await page.evaluate(async () => {
      const projects = await window.apex.projects.list()
      const selected = projects[0]
      if (!selected) return null
      return selected.inferred ? window.apex.projects.grantInferred(selected.primaryFolder) : selected
    })
    expect(project).not.toBeNull()
    await page.getByRole('tab', { name: 'Overview' }).click()
    await page.getByLabel(/Toggle terminal/).click()
    await expect(page.locator('.terminal-drawer .xterm')).toBeVisible()
    await expect(page.locator('.terminal-live-dot.is-connected')).toBeVisible()
    const firstTerminalLine = () => page.locator('.terminal-surface:not([hidden]) .xterm-rows').evaluate((rows) =>
      [...rows.children].map((row) => row.textContent?.trim() ?? '').find(Boolean) ?? '',
    )
    await expect.poll(firstTerminalLine).toMatch(/\S/)
    expect(await firstTerminalLine()).not.toBe('%')
    await expect(page.getByRole('tablist', { name: 'Terminal tabs' }).getByRole('tab')).toHaveCount(1)
    const activeTerminal = page.locator('.terminal-surface:not([hidden]) .xterm-helper-textarea')
    await activeTerminal.click()
    await page.keyboard.type('echo first-terminal')
    await page.keyboard.press('Enter')
    await expect(page.locator('.terminal-surface:not([hidden]) .xterm-rows')).toContainText('first-terminal')

    await page.getByLabel('New terminal').click()
    await expect(page.getByRole('tablist', { name: 'Terminal tabs' }).getByRole('tab')).toHaveCount(2)
    await activeTerminal.click()
    await page.keyboard.type('echo second-terminal')
    await page.keyboard.press('Enter')
    await expect(page.locator('.terminal-surface:not([hidden]) .xterm-rows')).toContainText('second-terminal')

    await page.getByRole('tablist', { name: 'Terminal tabs' }).getByRole('tab').first().click()
    await expect(page.locator('.terminal-surface:not([hidden]) .xterm-rows')).toContainText('first-terminal')
    await expect(page.locator('.terminal-surface:not([hidden]) .xterm-rows')).not.toContainText('second-terminal')

    await page.locator('.session-row').filter({ hasText: 'Primary workspace fixture' }).click()
    await expect(page.locator('.terminal-drawer:not([hidden])')).toHaveCount(0)
    await page.getByLabel(/Toggle terminal/).click()
    await expect(page.getByRole('tablist', { name: 'Terminal tabs' }).getByRole('tab')).toHaveCount(1)
    await expect(page.locator('.terminal-surface:not([hidden]) .xterm-rows')).not.toContainText(/first-terminal|second-terminal/)
    await expect(page.getByLabel(/Split terminal/)).toHaveCount(0)

    await page.locator('.session-row').filter({ hasText: 'Hermetic desktop fixture' }).click()
    await expect(page.getByRole('tablist', { name: 'Terminal tabs' }).getByRole('tab')).toHaveCount(2)
    await page.getByRole('tablist', { name: 'Terminal tabs' }).getByRole('tab').first().click()
    await expect(page.locator('.terminal-surface:not([hidden]) .xterm-rows')).toContainText('first-terminal')

    const geometry = await page.evaluate(() => {
      const session = document.querySelector('.session-workspace')!.getBoundingClientRect()
      const conversation = document.querySelector('.conversation-column')!.getBoundingClientRect()
      const terminal = document.querySelector('.terminal-drawer')!.getBoundingClientRect()
      const inspector = document.querySelector('.inspector')!.getBoundingClientRect()
      return {
        terminalRight: terminal.right,
        conversationRight: conversation.right,
        sessionTop: session.top,
        sessionBottom: session.bottom,
        inspectorTop: inspector.top,
        inspectorBottom: inspector.bottom,
      }
    })
    expect(Math.abs(geometry.terminalRight - geometry.conversationRight)).toBeLessThanOrEqual(1)
    expect(Math.abs(geometry.inspectorTop - geometry.sessionTop)).toBeLessThanOrEqual(1)
    expect(Math.abs(geometry.inspectorBottom - geometry.sessionBottom)).toBeLessThanOrEqual(1)

    const drawer = page.locator('.terminal-drawer:not([hidden])')
    const before = await drawer.evaluate((node) => node.getBoundingClientRect().height)
    await drawer.getByLabel('Maximize terminal').click()
    await expect(drawer).toHaveClass(/is-maximized/)
    expect(await drawer.evaluate((node) => node.getBoundingClientRect().height)).toBeGreaterThan(before)
    await drawer.getByLabel('Restore terminal').click()
    await drawer.getByLabel('Close terminal', { exact: true }).click()
  })

  test('attaches and removes active terminal selection context', async () => {
    await page.getByRole('tab', { name: 'Overview' }).click()
    await page.getByLabel(/Toggle terminal/).click()
    const input = page.locator('.terminal-surface:not([hidden]) .xterm-helper-textarea')
    await input.click()
    await page.keyboard.type('echo terminal-selection-marker')
    await page.keyboard.press('Enter')
    const outputLine = page.locator('.terminal-surface:not([hidden]) .xterm-rows > div').filter({ hasText: 'terminal-selection-marker' }).last()
    await expect(outputLine).toBeVisible()
    await expect(page.locator('.composer-attachment--terminal')).toHaveCount(0)

    const selectOutput = async () => {
      const box = await outputLine.boundingBox()
      expect(box).not.toBeNull()
      await page.mouse.move(box!.x + 2, box!.y + box!.height / 2)
      await page.mouse.down()
      await page.mouse.move(Math.min(box!.x + box!.width - 2, box!.x + 190), box!.y + box!.height / 2, { steps: 5 })
      await page.mouse.up()
      await expect(page.getByLabel(/Inspect selected text from/)).toBeVisible()
    }

    await selectOutput()
    const clearBox = await outputLine.boundingBox()
    expect(clearBox).not.toBeNull()
    await page.mouse.click(clearBox!.x + 2, clearBox!.y + clearBox!.height / 2)
    await expect(page.getByLabel(/Inspect selected text from/)).toHaveCount(0)
    await selectOutput()

    const composer = page.getByRole('combobox', { name: 'Message Pi' })
    await composer.fill('Explain the terminal output')
    await composer.press('Enter')
    await expect.poll(() => existsSync(join(fixtureRoot, 'prompt-args.json'))).toBe(true)
    const prompt = JSON.parse(readFileSync(join(fixtureRoot, 'prompt-args.json'), 'utf8')) as { message: string }
    expect(prompt.message).toContain('Explain the terminal output\n\n===== BEGIN TERMINAL SELECTION CONTEXT =====')
    expect(prompt.message).toContain('--- Selected text ---')
    expect(prompt.message).toContain('terminal-selection-marker')
    expect(prompt.message).not.toContain('Terminal buffer')
  })

  test('closes immediately when no agent or schedule is active', async () => {
    const closed = app!.waitForEvent('close', { timeout: 45_000 })
    const dialogCalls = await app!.evaluate(({ BrowserWindow, dialog }) => {
      let calls = 0
      const closeDialog = dialog as unknown as { showMessageBox: (...args: unknown[]) => Promise<unknown> }
      closeDialog.showMessageBox = () => {
        calls += 1
        return Promise.resolve({ response: 0 })
      }
      BrowserWindow.getAllWindows()[0]?.close()
      return calls
    })
    expect(dialogCalls).toBe(0)
    await closed
    app = undefined
  })

  test('Command-Q backgrounds the window and menu-bar Open restores it', async () => {
    test.skip(process.platform !== 'darwin', 'macOS menu-bar lifecycle')
    await app!.evaluate(({ Menu }) => {
      const scope = globalThis as { __trayOpen?: () => void }
      const originalBuildFromTemplate = Menu.buildFromTemplate.bind(Menu)
      Menu.buildFromTemplate = ((template) => {
        const items = template as Array<{ label?: string; type?: string; click?: () => void }>
        if (items.map((item) => item.label ?? item.type).join('|') === 'Open Apex|separator|Settings...|Quit') {
          scope.__trayOpen = items.find((item) => item.label === 'Open Apex')?.click
        }
        return originalBuildFromTemplate(template)
      }) as typeof Menu.buildFromTemplate
    })
    await page.evaluate(() => window.apex.settings.update({ keepRunningInBackground: true }))
    await expect.poll(() => app!.evaluate(() => typeof (globalThis as { __trayOpen?: unknown }).__trayOpen)).toBe('function')
    await expect.poll(() => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible())).toBe(true)

    await app!.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]
      if (!window) throw new Error('Main window is missing')
      window.focus()
      window.webContents.focus()
      window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Q', modifiers: ['meta'] })
      window.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Q', modifiers: ['meta'] })
    })
    await expect.poll(() => app!.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]
      return { count: BrowserWindow.getAllWindows().length, visible: window?.isVisible(), destroyed: window?.isDestroyed() }
    })).toEqual({ count: 1, visible: false, destroyed: false })
    expect(app!.process().exitCode).toBeNull()

    await app!.evaluate(() => {
      const open = (globalThis as { __trayOpen?: () => void }).__trayOpen
      if (!open) throw new Error('Menu-bar Open was not captured')
      open()
    })
    await expect.poll(() => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible())).toBe(true)
    await expect(page.locator('.app-shell')).toBeVisible()
  })

  test('does not recreate the menu-bar item while Quit is shutting down', async () => {
    test.skip(process.platform !== 'darwin', 'macOS menu-bar lifecycle')
    const trayBuildsPath = join(fixtureRoot, 'tray-menu-builds.log')
    await app!.evaluate(({ Menu }, markerPath) => {
      const originalBuildFromTemplate = Menu.buildFromTemplate.bind(Menu)
      Menu.buildFromTemplate = ((template) => {
        const items = template as Array<{ label?: string; type?: string }>
        if (items.map((item) => item.label ?? item.type).join('|') === 'Open Apex|separator|Settings...|Quit') {
          process.getBuiltinModule('node:fs').appendFileSync(markerPath, 'tray\n')
        }
        return originalBuildFromTemplate(template)
      }) as typeof Menu.buildFromTemplate
    }, trayBuildsPath)
    await page.evaluate(() => window.apex.settings.update({ keepRunningInBackground: true }))
    await expect.poll(() => existsSync(trayBuildsPath) ? readFileSync(trayBuildsPath, 'utf8').trim().split('\n').length : 0).toBe(1)

    const closed = app!.waitForEvent('close', { timeout: 45_000 })
    await app!.evaluate(({ app: electronApp }) => { electronApp.quit() })
    await closed

    expect(readFileSync(trayBuildsPath, 'utf8').trim().split('\n')).toHaveLength(1)
    app = undefined
  })

  test('asks before closing and quits after confirmation while an agent runs', async () => {
    await page.locator('.session-row-wrap').filter({ hasText: 'Hermetic desktop fixture' }).locator('.session-row').click()
    const composer = page.getByRole('combobox', { name: 'Message Pi' })
    await composer.fill('stay busy while I close the window')
    await composer.press('Enter')
    await expect(page.getByRole('button', { name: 'Stop Pi' })).toBeVisible()
    await stubCloseDialog(app!)

    const runningPrompt = {
      message: 'Close Apex while an agent is running?',
      detail: 'An agent run is still in progress and will be stopped.',
      buttons: ['Cancel', 'Close Apex'],
    }
    await app!.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.close() })
    await expect.poll(() => closePrompts(app!)).toEqual([runningPrompt])
    await expect(page.locator('.app-shell')).toBeVisible()

    // Quit routes through the same confirmation instead of bypassing it.
    await app!.evaluate(({ app: electronApp }) => { electronApp.quit() })
    await expect.poll(() => closePrompts(app!)).toEqual([runningPrompt, runningPrompt])
    await expect(page.locator('.app-shell')).toBeVisible()

    const closed = app!.waitForEvent('close', { timeout: 45_000 })
    await app!.evaluate(({ app: electronApp }) => {
      (globalThis as { __closeResponse?: number }).__closeResponse = 1
      electronApp.quit()
    })
    await closed
    app = undefined
  })

  test('backgrounds active work and routes tray Quit through confirmation and cleanup', async () => {
    test.skip(process.platform !== 'darwin', 'macOS menu-bar lifecycle')

    // Capture the real Quit closure when enabling the setting creates the tray.
    await app!.evaluate(({ Menu }) => {
      const scope = globalThis as { __trayQuit?: () => void }
      const originalBuildFromTemplate = Menu.buildFromTemplate.bind(Menu)
      Menu.buildFromTemplate = ((template) => {
        const items = template as Array<{ label?: string; type?: string; click?: () => void }>
        if (items.map((item) => item.label ?? item.type).join('|') === 'Open Apex|separator|Settings...|Quit') {
          scope.__trayQuit = items.find((item) => item.label === 'Quit')?.click
        }
        return originalBuildFromTemplate(template)
      }) as typeof Menu.buildFromTemplate
    })
    await page.evaluate(() => window.apex.settings.update({ keepRunningInBackground: true }))
    await expect.poll(() => app!.evaluate(() => typeof (globalThis as { __trayQuit?: unknown }).__trayQuit)).toBe('function')

    await page.locator('.session-row-wrap').filter({ hasText: 'Hermetic desktop fixture' }).locator('.session-row').click()
    const composer = page.getByRole('combobox', { name: 'Message Pi' })
    await composer.fill('stay busy while I background the window')
    await composer.press('Enter')
    await expect(page.getByRole('button', { name: 'Stop Pi' })).toBeVisible()
    const runtimePidPath = join(fixtureRoot, 'pi-runtime.pid')
    await expect.poll(() => existsSync(runtimePidPath)).toBe(true)
    const runtimePid = Number(readFileSync(runtimePidPath, 'utf8'))
    expect(runtimePid).toBeGreaterThan(0)
    expect(processIsAlive(runtimePid)).toBe(true)
    await stubCloseDialog(app!)

    await app!.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.show() })
    await expect.poll(() => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible())).toBe(true)
    await app!.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.close() })
    await expect.poll(() => app!.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]
      return { count: BrowserWindow.getAllWindows().length, visible: window?.isVisible(), destroyed: window?.isDestroyed() }
    })).toEqual({ count: 1, visible: false, destroyed: false })
    expect(await closePrompts(app!)).toEqual([])
    expect(app!.process().exitCode).toBeNull()
    expect(processIsAlive(runtimePid)).toBe(true)

    const runningPrompt = {
      message: 'Close Apex while an agent is running?',
      detail: 'An agent run is still in progress and will be stopped.',
      buttons: ['Cancel', 'Close Apex'],
    }
    await app!.evaluate(() => {
      const quit = (globalThis as { __trayQuit?: () => void }).__trayQuit
      if (!quit) throw new Error('Tray Quit was not captured')
      quit()
    })
    await expect.poll(() => closePrompts(app!)).toEqual([runningPrompt])
    await expect.poll(() => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible())).toBe(false)
    expect(app!.process().exitCode).toBeNull()
    expect(processIsAlive(runtimePid)).toBe(true)

    const closed = app!.waitForEvent('close', { timeout: 45_000 })
    await app!.evaluate(() => {
      const scope = globalThis as { __closeResponse?: number; __trayQuit?: () => void }
      scope.__closeResponse = 1
      if (!scope.__trayQuit) throw new Error('Tray Quit was not captured')
      scope.__trayQuit()
    })
    await closed
    await expect.poll(() => processIsAlive(runtimePid)).toBe(false)
    app = undefined
  })
})

import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as Schema from 'effect/Schema'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { classifyCheckoutChanges } from 'apex-core/live-harness'
import { LiveHarnessService, type LiveHarnessServiceOptions } from '../../apps/desktop/electron/main/live-harness/service'
import { listNativeBundledSkillRecords, resolveEnabledNativeBundledSkills } from '../../apps/desktop/electron/main/native-harnesses/bundled-skills'
import { ApexNativeMcpBridge } from '../../apps/desktop/electron/main/native-harnesses/mcp-bridge'

const asset = 'apps/desktop/assets/skills/example/SKILL.md'
const ui = 'apps/desktop/src/app.tsx'
const main = 'apps/desktop/electron/main/service.ts'
let temp: string
let root: string
const services: LiveHarnessService[] = []
const decodeState = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'live-harness-'))
  root = join(temp, 'checkout')
  mkdirSync(root)
})

afterEach(() => {
  for (const service of services.splice(0)) service.dispose()
  rmSync(temp, { recursive: true, force: true })
})

function harness(overrides: Partial<LiveHarnessServiceOptions> = {}) {
  const service = new LiveHarnessService({
    checkoutRoot: root,
    isPackaged: false,
    gitStatus: async () => ({ files: [] }),
    runCommand: async () => ({ code: 0 }),
    ...overrides,
  })
  services.push(service)
  return service
}

function put(file: string, content = '') {
  const path = join(root, file)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
  return path
}

it('classifies by highest precedence with portable paths and markdown exceptions', () => {
  expect(classifyCheckoutChanges(['', 'tmp/a', 'docs/a', '.apex/b', 'tests/a', 'release/b', 'out/c', 'packages/core/readme.md', 'apps/desktop/assets/extensions/README.md'])).toBe('clean')
  expect(classifyCheckoutChanges([asset.replaceAll('/', '\\')])).toBe('assets')
  expect(classifyCheckoutChanges([asset, ui])).toBe('ui')
  for (const path of [main, 'packages/core/src/a.ts', 'apps/desktop/assets/extensions/apex-widgets.ts', 'apps/desktop/assets/pets/pet.png', 'package.json', 'electron.vite.config.ts', 'scripts/build-browser-agent.mjs']) {
    expect(classifyCheckoutChanges([asset, ui, path])).toBe('main')
    expect(classifyCheckoutChanges([path, ui])).toBe('main')
  }
})

it('fails closed in packaged builds including when given a valid checkout', async () => {
  const gitStatus = vi.fn(async () => ({ files: [main] }))
  const runCommand = vi.fn()
  const onSkillsReloaded = vi.fn()
  const service = harness({ isPackaged: true, gitStatus, runCommand, onSkillsReloaded })
  await service.start()
  expect(service.getStatus().enabled).toBe(false)
  expect(service.isTenantAuthorizedForSelfApply(root)).toBe(false)
  for (const result of await Promise.all([service.applyAuto(), service.applyUi(), service.rebuildAndRestart(), service.reloadSkills(), service.dismissRollback()])) {
    expect(result).toMatchObject({ ok: false, action: 'none', changedFiles: [], message: 'Live harness controls are only available in local checkout builds.' })
  }
  expect(gitStatus).not.toHaveBeenCalled()
  expect(runCommand).not.toHaveBeenCalled()
  expect(onSkillsReloaded).not.toHaveBeenCalled()
})

it('builds only the UI, reloads once, and publishes changes in phase', async () => {
  const runCommand = vi.fn(async () => ({ code: 0 }))
  const reloadRenderers = vi.fn()
  const service = harness({ runCommand, reloadRenderers })
  const phases: string[] = []
  service.setEventSink((status) => phases.push(status.phase))
  expect(await service.applyUi()).toMatchObject({ ok: true, action: 'reloaded-ui' })
  expect(runCommand).toHaveBeenCalledWith('node', ['scripts/run-parallel.mjs', '--electron-target=renderer'], root)
  expect(reloadRenderers).toHaveBeenCalledOnce()
  expect(phases).toEqual(['applyingUi', 'idle'])
  expect(service.getStatus().lastAppliedAt).toBeTruthy()
})

it('preserves windows on build failure, bounds diagnostics, and allows retry', async () => {
  const reloadRenderers = vi.fn()
  const runCommand = vi
    .fn()
    .mockResolvedValueOnce({ code: 1, stderr: 'x'.repeat(10000) + 'tail' })
    .mockResolvedValue({ code: 0 })
  const service = harness({ runCommand, reloadRenderers })
  const result = await service.applyUi()
  expect(result).toMatchObject({ ok: false, action: 'none' })
  expect(result.detail?.length).toBeLessThanOrEqual(4096)
  expect(result.detail).toMatch(/tail$/)
  expect(reloadRenderers).not.toHaveBeenCalled()
  expect(service.getStatus().phase).toBe('error')
  await service.applyUi()
  expect(service.getStatus().lastError).toBeUndefined()
})

it('refuses competing builds, checks and reloads and keeps edits made during a build', async () => {
  let finish!: () => void
  const gate = new Promise<void>((resolve) => {
    finish = resolve
  })
  const service = harness({ gitStatus: async () => ({ files: [ui] }), runCommand: () => gate, reloadRenderers: vi.fn() })
  const build = service.applyUi()
  expect((await service.reloadSkills()).ok).toBe(false)
  expect((await service.rebuildAndRestart()).ok).toBe(false)
  expect((await service.applyAuto()).ok).toBe(false)
  expect((await service.checkChanges()).phase).toBe('applyingUi')
  const future = new Date(Date.now() + 1000)
  utimesSync(put(ui), future, future)
  finish()
  await build
  expect((await service.checkChanges()).changeKind).toBe('ui')
})

it('refuses supervised restart on typecheck failure without overwriting out/', async () => {
  const requestSupervisorRestart = vi.fn()
  const service = harness({ supervised: true, requestSupervisorRestart, runCommand: async () => ({ code: 1, stderr: 'broken' }) })
  expect(await service.rebuildAndRestart()).toMatchObject({ ok: false, action: 'none', detail: 'broken' })
  expect(requestSupervisorRestart).not.toHaveBeenCalled()
})

it('checks types only (leaving bundle promotion to supervisor), keeps changes pending if restart is cancelled, and supports clearing pending resume state', async () => {
  const stateFilePath = put('state.json', '{"other":123}')
  const requestSupervisorRestart = vi.fn(() => {
    expect(decodeState(readFileSync(stateFilePath, 'utf8'))).toEqual({ other: 123, pendingResumeSessionId: 'session' })
  })
  const runCommand = vi.fn(async () => ({ code: 0 }))
  const future = new Date(Date.now() + 2000)
  utimesSync(put(main), future, future)
  const service = harness({
    supervised: true,
    stateFilePath,
    resumeSessionId: 'initial-session',
    gitStatus: async () => ({ files: [main] }),
    runCommand,
    requestSupervisorRestart,
  })
  await service.checkChanges()
  expect(service.getStatus().changeKind).toBe('main')
  expect(service.getStatus().resumeSessionId).toBe('initial-session')
  service.consumeResumeSession()
  expect(service.getStatus().resumeSessionId).toBeUndefined()

  expect(await service.rebuildAndRestart({ resumeSessionId: 'session' })).toMatchObject({ ok: true, action: 'restarting' })
  expect(runCommand.mock.calls).toEqual([['node', ['scripts/typecheck.mjs'], root]])
  expect(requestSupervisorRestart).toHaveBeenCalledWith({ resumeSessionId: 'session' })
  // If the close confirmation is cancelled and this process stays alive, main changes must still be reported as pending.
  expect(service.getStatus().changeKind).toBe('main')
  expect((await service.checkChanges()).changeKind).toBe('main')
  service.clearPendingResumeSession()
  expect(decodeState(readFileSync(stateFilePath, 'utf8'))).toEqual({ other: 123 })
})

it('builds bundle locally and requires a manual restart outside supervision', async () => {
  const requestSupervisorRestart = vi.fn()
  const runCommand = vi.fn(async () => ({ code: 0 }))
  expect(await harness({ requestSupervisorRestart, runCommand }).rebuildAndRestart()).toMatchObject({ ok: true, action: 'restart-required' })
  expect(runCommand.mock.calls).toEqual([
    ['node', ['scripts/typecheck.mjs'], root],
    ['node', ['scripts/run-parallel.mjs', '--bundle-only'], root],
  ])
  expect(requestSupervisorRestart).not.toHaveBeenCalled()
})

it('keeps higher-priority changes pending across a skill reload and a UI build', async () => {
  const service = harness({ gitStatus: async () => ({ files: [main, ui, asset] }), reloadRenderers: vi.fn(), onSkillsReloaded: () => 7 })
  await service.checkChanges()
  expect(await service.reloadSkills()).toMatchObject({ ok: true, skillCount: 7 })
  expect(service.getStatus().changedFiles).toEqual([main, ui])
  await service.applyUi()
  expect(await service.checkChanges()).toMatchObject({ changedFiles: [main], changeKind: 'main' })
})

it('does not apply stale changes when the git check fails', async () => {
  const runCommand = vi.fn()
  const service = harness({
    runCommand,
    gitStatus: async () => {
      throw new Error('git failed')
    },
  })
  expect(await service.applyAuto({ allowRestart: true })).toMatchObject({ ok: false, action: 'none' })
  expect(service.getStatus().phase).toBe('error')
  expect(runCommand).not.toHaveBeenCalled()
})

it('routes automatic actions including explicit restart opt-in', async () => {
  let files: string[] = []
  const requestSupervisorRestart = vi.fn()
  const onSkillsReloaded = vi.fn(() => 4)
  const service = harness({ gitStatus: async () => ({ files, head: 'abc' }), supervised: true, requestSupervisorRestart, onSkillsReloaded, reloadRenderers: vi.fn() })
  expect((await service.applyAuto()).action).toBe('none')
  files = [asset]
  expect((await service.applyAuto()).action).toBe('reloaded-skills')
  expect(onSkillsReloaded).toHaveBeenCalledOnce()
  files = [ui]
  expect((await service.applyAuto()).action).toBe('reloaded-ui')
  files = [main]
  expect(await service.applyAuto()).toMatchObject({ ok: false, action: 'restart-required', changedFiles: [main] })
  expect(requestSupervisorRestart).not.toHaveBeenCalled()
  expect((await service.applyAuto({ allowRestart: true, resumeSessionId: 'test' })).action).toBe('restarting')
  expect(requestSupervisorRestart).toHaveBeenCalledWith({ resumeSessionId: 'test' })
  expect(service.getStatus().gitHead).toBe('abc')
})

it('uses real git paths and watches new changes while excluding pre-boot edits', async () => {
  execFileSync('git', ['init', '-q'], { cwd: root })
  const old = new Date(Date.now() - 10000)
  utimesSync(put(ui), old, old)
  const service = harness({ gitStatus: undefined })
  await service.start()
  expect(service.getStatus().changeKind).toBe('clean')
  const file = 'apps/desktop/src/new file.ts'
  put(file, 'edit')
  await vi.waitFor(() => expect(service.getStatus().changedFiles).toEqual([file]), { timeout: 4000 })
  service.dispose()
  expect(service.getStatus().enabled).toBe(false)
})

it.each([true, false])('loads and dismisses rollback state (nested %s)', async (nested) => {
  const notice = { rolledBack: true, reason: 'early-crash', at: '2026-01-01', exitCode: 1 }
  const stateFilePath = put('state.json', JSON.stringify({ keep: 1, ...(nested ? { rollbackNotice: notice } : notice) }))
  const service = harness({ stateFilePath })
  await service.start()
  expect(service.getStatus().rollbackNotice).toEqual(notice)
  expect((await service.dismissRollback()).rollbackNotice).toBeUndefined()
  const saved = decodeState(readFileSync(stateFilePath, 'utf8'))
  expect(saved.keep).toBe(1)
  expect(saved.rolledBack).toBeUndefined()
  expect(saved.rollbackNotice).toBeUndefined()
})

it('confines tenants to real checkout paths including across directory links', () => {
  const service = harness()
  const sibling = root + '-other'
  mkdirSync(sibling)
  mkdirSync(join(root, 'sub'))
  symlinkSync(sibling, join(root, 'escape'), 'junction')
  expect(service.isTenantAuthorizedForSelfApply(root)).toBe(true)
  expect(service.isTenantAuthorizedForSelfApply(join(root, 'sub'))).toBe(true)
  for (const path of [sibling, temp, join(root, 'escape'), join(root, 'missing'), put('file')]) {
    expect(service.isTenantAuthorizedForSelfApply(path)).toBe(false)
  }
})

it('discovers new YAML skills on each read and keeps explicit prompt metadata authoritative', async () => {
  put('harness-doctor/SKILL.md', '---\nname: overridden\ndescription: wrong\n---')
  put('oracle/SKILL.md')
  put('broken/SKILL.md', '---\nname: [\n---')
  expect(listNativeBundledSkillRecords(root).map((record) => record.name)).toEqual(['oracle', 'harness-doctor'])
  const path = put('custom/SKILL.md', '---\r\nname: "Custom Skill"\r\ndescription: >-\r\n  A new\r\n  skill.\r\n---\r\nBody')
  expect(listNativeBundledSkillRecords(root).at(-1)).toMatchObject({ id: 'skill:bundled:custom', name: 'Custom Skill', description: 'A new skill.', path })
  const entries = await resolveEnabledNativeBundledSkills(root)
  expect(entries[0]).toMatchObject({ name: 'oracle', subagentVisible: true })
  expect(entries[1]).toMatchObject({ name: 'harness-doctor', subagentVisible: false })
  expect(entries[1].description).not.toBe('wrong')
  expect(entries[2]).toMatchObject({ name: 'Custom Skill', description: 'A new skill.', subagentVisible: false })
})

it('gates MCP self-apply tools to non-child tenants inside the checkout root', async () => {
  const outside = join(temp, 'outside-project')
  mkdirSync(outside, { recursive: true })
  const checkChanges = vi.fn(async () => ({ enabled: true, changeKind: 'ui', changedFiles: ['apps/desktop/src/App.tsx'] }))
  const reloadSkills = vi.fn(async () => ({ ok: true, reloadedAt: '2026-12-31T00:00:00.000Z', skillCount: 5, message: 'Reloaded.' }))
  const applyAuto = vi.fn(async () => ({ ok: true, action: 'reloaded-ui', changedFiles: [], message: 'Reloaded.' }))
  const service = harness()
  const bridge = new ApexNativeMcpBridge({
    liveHarness: {
      isTenantAuthorizedForSelfApply: (cwd) => service.isTenantAuthorizedForSelfApply(cwd),
      checkChanges,
      reloadSkills,
      applyAuto,
    },
  })
  try {
    await bridge.start()
    const rpc = async (tenant: { url: string; token: string }, method: string, params?: Record<string, unknown>) => {
      const response = await fetch(tenant.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${tenant.token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      })
      return response.json() as Promise<{ result?: { tools?: Array<{ name: string }>; content?: Array<{ text: string }> } }>
    }

    const parentTenant = await bridge.registerTenant({ cwd: root, engine: 'antigravity-acp', threadFile: 'native://antigravity/self-session' })
    const childTenant = await bridge.registerTenant({ cwd: root, engine: 'antigravity-acp', isChild: true, threadFile: 'native://antigravity/child-session' })
    const outsideTenant = await bridge.registerTenant({ cwd: outside, engine: 'antigravity-acp', threadFile: 'native://antigravity/outside-session' })

    const parentTools = (await rpc(parentTenant, 'tools/list')).result?.tools?.map((t) => t.name) ?? []
    const childTools = (await rpc(childTenant, 'tools/list')).result?.tools?.map((t) => t.name) ?? []
    const outsideTools = (await rpc(outsideTenant, 'tools/list')).result?.tools?.map((t) => t.name) ?? []

    expect(parentTools).toEqual(expect.arrayContaining(['apex_self_status', 'apex_self_reload_skills', 'apex_self_apply']))
    expect(childTools).not.toContain('apex_self_apply')
    expect(childTools).not.toContain('apex_self_status')
    expect(outsideTools).not.toContain('apex_self_apply')
    expect(outsideTools).not.toContain('apex_self_status')

    await rpc(parentTenant, 'tools/call', { name: 'apex_self_apply', arguments: { allowRestart: true } })
    expect(applyAuto).toHaveBeenCalledWith({ allowRestart: true, resumeSessionId: 'native://antigravity/self-session' })

    // Revalidate authorization at invocation time: if the tenant directory is redirected outside checkout later, calls must fail.
    const movedDir = join(root, 'movable')
    mkdirSync(movedDir, { recursive: true })
    const movableTenant = await bridge.registerTenant({ cwd: movedDir, engine: 'antigravity-acp', threadFile: 'native://antigravity/movable-session' })
    rmSync(movedDir, { recursive: true, force: true })
    symlinkSync(outside, movedDir, 'junction')
    applyAuto.mockClear()
    const revokedResponse = await rpc(movableTenant, 'tools/call', { name: 'apex_self_apply', arguments: { allowRestart: false } })
    expect(applyAuto).not.toHaveBeenCalled()
    expect(JSON.stringify(revokedResponse)).toContain('no longer authorized')
  } finally {
    await bridge.close()
  }
})

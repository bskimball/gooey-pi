import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, watch, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DesktopUiBridge } from '../../apps/desktop/electron/main/desktop-ui-bridge'
import { DesignBridge } from '../../apps/desktop/electron/main/design/agent-bridge'
import { captureApp } from '../../apps/desktop/electron/main/design/app-capture'
import { renderDesignExport } from '../../apps/desktop/electron/main/design/export'
import type { WebContents } from 'electron'
import { buildDesignFrameHtml } from '../../apps/desktop/electron/main/design/frame-protocol'
import { DesignConflictError, DesignStoreService, readImageDimensions } from '../../apps/desktop/electron/main/design/store'
import { applyDesignGuideline, DESIGN_GUIDELINE_SECTION } from '../../apps/desktop/assets/extensions/apex-design'
import type { DesignBridgeEvent } from '../../packages/core/src/design'

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, watch: vi.fn(actual.watch) }
})

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

describe('DesignStoreService & DesignBridge', () => {
  it.each([false, true])('watches a missing designs root, then both root and selected workspace (existing .apex: %s)', async existing => {
    const cwd = makeTempDir('apex-design-watch-')
    const root = join(cwd, '.apex', 'designs')
    if (existing) mkdirSync(join(cwd, '.apex'))
    const store = new DesignStoreService()
    const changed = vi.fn()
    store.onWorkspaceChanged(changed)
    const rootEvent = { cwd, workspace: '', reason: 'root-changed' }
    try {
      store.watchWorkspace(cwd, '')
      mkdirSync(join(root, 'first'), { recursive: true })
      await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(rootEvent))
      changed.mockClear()
      mkdirSync(join(root, 'second'))
      await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(rootEvent))
      store.watchWorkspace(cwd, 'first')
      changed.mockClear()
      mkdirSync(join(root, 'third'))
      writeFileSync(join(root, 'first', 'index.html'), 'hello')
      await vi.waitFor(() => {
        expect(changed).toHaveBeenCalledWith(rootEvent)
        expect(changed).toHaveBeenCalledWith({ cwd, workspace: 'first', reason: 'disk-changed' })
      })
      store.watchWorkspace(cwd, null)
      changed.mockClear()
      mkdirSync(join(root, 'fourth'))
      writeFileSync(join(root, 'first', 'index.html'), 'updated')
      await new Promise(resolve => setTimeout(resolve, 300))
      expect(changed).not.toHaveBeenCalled()
    } finally {
      store.dispose()
    }
  })

  it('watches asset edits and ignores temp files, exports and local frame mutation echoes', async () => {
    const cwd = makeTempDir('apex-design-assets-')
    const store = new DesignStoreService()
    const ws = store.createWorkspace(cwd, { slug: 'first' })
    const assets = join(ws.path, 'assets')
    mkdirSync(assets, { recursive: true })
    mkdirSync(join(ws.path, 'exports'), { recursive: true })
    const css = join(assets, 'theme.css')
    writeFileSync(css, 'body {}')
    const changed = vi.fn()
    store.onWorkspaceChanged(changed)
    try {
      store.watchWorkspace(cwd, ws.slug)
      writeFileSync(join(assets, 'theme.css.apex-temp'), 'tmp')
      writeFileSync(join(ws.path, 'exports', 'frame.html'), 'export')
      const { frame } = store.addFrame(cwd, ws.slug)
      store.updateFrame(cwd, ws.slug, frame.file, { x: 20 })
      expect(changed).toHaveBeenCalledWith({ cwd, workspace: 'first', reason: 'frame-updated' })
      changed.mockClear()
      await new Promise(resolve => setTimeout(resolve, 350))
      expect(changed).not.toHaveBeenCalled()

      const diskEvent = { cwd, workspace: 'first', reason: 'disk-changed' }
      writeFileSync(css, 'body { color: red }')
      await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(diskEvent))
      changed.mockClear()
      writeFileSync(join(ws.path, frame.file), 'external edit')
      await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(diskEvent))
    } finally {
      store.dispose()
    }
  })

  it('falls back to watching the workspace and assets when recursive watching is unsupported', async () => {
    const cwd = makeTempDir('apex-design-fallback-')
    const store = new DesignStoreService()
    const ws = store.createWorkspace(cwd, { slug: 'first' })
    const assets = join(ws.path, 'assets')
    mkdirSync(assets, { recursive: true })
    const css = join(assets, 'theme.css')
    writeFileSync(css, 'body {}')
    const changed = vi.fn()
    store.onWorkspaceChanged(changed)
    const actual = await vi.importActual<typeof import('node:fs')>('node:fs')
    const watcher = vi.mocked(watch).mockClear()
    watcher.mockImplementationOnce(actual.watch).mockImplementationOnce(() => {
      throw Object.assign(new Error('Recursive watch unsupported'), { code: 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM' })
    })
    try {
      store.watchWorkspace(cwd, ws.slug)
      expect(watcher).toHaveBeenCalledWith(ws.path, { persistent: false, recursive: true }, expect.any(Function))
      const diskEvent = { cwd, workspace: 'first', reason: 'disk-changed' }
      writeFileSync(css, 'body { color: red }')
      await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(diskEvent))
      changed.mockClear()
      writeFileSync(join(ws.path, 'new.html'), 'external')
      await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(diskEvent))
    } finally {
      store.dispose()
      watcher.mockReset()
    }
  })

  it('executes Design actions directly with session-scoped state and validated inputs', async () => {
    const cwd = makeTempDir('apex-design-direct-')
    const emitEvent = vi.fn()
    const bridge = new DesignBridge({ store: new DesignStoreService(), emitEvent })
    const scope = { cwd, sessionFile: 'native://codex/one' }
    await bridge.execute(scope, { action: 'open', workspace: 'demo' })
    expect(emitEvent).toHaveBeenCalledWith(expect.objectContaining({ ...scope, type: 'open', workspace: 'demo' }))
    await expect(bridge.execute(scope, { action: 'status' })).resolves.toMatchObject({ state: { open: true, workspace: 'demo' } })
    await expect(bridge.execute({ cwd }, { action: 'status' })).resolves.toMatchObject({ state: { open: false } })
    await expect(bridge.execute(scope, { action: 'unknown' })).rejects.toThrow(TypeError)
    await bridge.execute(scope, { action: 'close' })
    expect(bridge.stateFor(scope.sessionFile).open).toBe(false)
  })

  it('validates direct layout changes and matches renderer replies by request id', async () => {
    const sendCommand = vi.fn((_command: { requestId: string }) => true)
    const bridge = new DesktopUiBridge({ sendCommand })
    const scope = { sessionFile: 'native://codex/one' }
    try {
      await expect(bridge.execute(scope, 'set', { reason: 'nothing' })).rejects.toThrow(/layout field/)
      await expect(bridge.execute(scope, 'set', { view: 'unknown' })).rejects.toThrow(TypeError)
      expect(sendCommand).not.toHaveBeenCalled()
      for (const action of ['get', 'set'] as const) {
        const params = action === 'set' ? { inspectorTab: 'design', inspectorOpen: true } : {}
        const result = bridge.execute(scope, action, params)
        const [command] = sendCommand.mock.lastCall ?? []
        expect(command).toMatchObject({ ...scope, action, ...params })
        bridge.handleResult({ requestId: command?.requestId, applied: true })
        await expect(result).resolves.toEqual({ applied: true })
      }
      await expect(bridge.execute(scope, 'get', {}, AbortSignal.abort())).resolves.toEqual({ applied: false, reason: 'aborted' })
    } finally {
      await bridge.stop()
    }
  })

  it('resolves project-scoped .apex/designs when cwd exists and falls back to global root otherwise', () => {
    const globalRoot = makeTempDir('apex-design-global-')
    const projectDir = makeTempDir('apex-design-project-')
    const store = new DesignStoreService({ globalRoot })

    const projRes = store.resolveRoot(projectDir)
    expect(projRes.scope).toBe('project')
    expect(projRes.root).toBe(join(projectDir, '.apex', 'designs'))

    const globalRes = store.resolveRoot(undefined)
    expect(globalRes.scope).toBe('global')
    expect(globalRes.root).toBe(globalRoot)
  })

  it('creates workspaces, auto-discovers HTML frames, bundles local assets, and imports folders', () => {
    const globalRoot = makeTempDir('apex-design-global-')
    const projectDir = makeTempDir('apex-design-project-')
    const store = new DesignStoreService({ globalRoot })

    const ws = store.createWorkspace(projectDir, { name: 'Launch Campaign', preset: 'slide' })
    expect(ws.slug).toBe('launch-campaign')
    expect(ws.frames).toHaveLength(1)
    expect(ws.frames[0].width).toBe(1280)
    expect(ws.frames[0].height).toBe(720)

    // Writing another HTML file directly into workspace folder gets auto-discovered
    writeFileSync(
      join(ws.path, 'poster.html'),
      '<!doctype html><html><head><meta name="apex-artboard" content="794x1123" data-label="Poster"></head><body><img src="./logo.svg"></body></html>',
    )
    writeFileSync(join(ws.path, 'logo.svg'), '<svg viewBox="0 0 200 100"></svg>')

    const reloaded = store.readWorkspace(projectDir, ws.slug)!
    expect(reloaded.frames.map((f) => f.file)).toEqual(['index.html', 'poster.html'])
    expect(reloaded.frames[1].width).toBe(794)
    expect(reloaded.frames[1].label).toBe('Poster')

    const bundle = store.readBundle(projectDir, ws.slug, 'poster.html')
    expect(bundle.assets['logo.svg']?.mime).toBe('image/svg+xml')

    // Folder import requires root index.html
    const badFolder = makeTempDir('apex-bad-folder-')
    writeFileSync(join(badFolder, 'about.html'), '<h1>No index</h1>')
    expect(() => store.importFolder(projectDir, badFolder)).toThrow(/index\.html/)

    const goodFolder = makeTempDir('apex-good-folder-')
    writeFileSync(join(goodFolder, 'index.html'), '<!doctype html><html><body><h1>Imported</h1></body></html>')
    writeFileSync(join(goodFolder, 'extra.html'), '<h1>Sibling</h1>')
    const imported = store.importFolder(projectDir, goodFolder, 'Landing Site')
    expect(imported.indexed).toBe(true)
    expect(imported.frames.map((f) => f.file)).toEqual(['index.html'])
  })

  it('enforces exclusive creation, preserves corrupt manifests, checks write revisions, and rejects unregistered frame mutations', () => {
    const globalRoot = makeTempDir('apex-design-global-')
    const store = new DesignStoreService({ globalRoot })
    const ws = store.createWorkspace(undefined, { slug: 'unique-ws', name: 'Original' })

    // Explicit slug collision must fail instead of overwriting
    expect(() => store.createWorkspace(undefined, { slug: 'unique-ws', name: 'Overwrite' })).toThrow(/already exists/i)

    // Optimistic concurrency revision check prevents stale overwrite
    const bundle = store.readBundle(undefined, ws.slug, 'index.html')
    expect(bundle.revision).toMatch(/^[0-9a-f]{64}$/)
    const updated = store.writeHtml(undefined, ws.slug, 'index.html', '<h1>Agent Edit</h1>', bundle.revision)
    expect(updated.revision).not.toBe(bundle.revision)
    expect(() => store.writeHtml(undefined, ws.slug, 'index.html', '<h1>Stale UI Edit</h1>', bundle.revision)).toThrow(DesignConflictError)
    expect(store.readBundle(undefined, ws.slug, 'index.html').html).toBe('<h1>Agent Edit</h1>')

    // Unregistered file cannot be renamed or deleted via frame mutations
    writeFileSync(join(ws.path, 'notes.txt'), 'keep me')
    expect(() => store.deleteFrame(undefined, ws.slug, 'notes.txt')).toThrow(/not registered/i)
    expect(readFileSync(join(ws.path, 'notes.txt'), 'utf8')).toBe('keep me')

    // Corrupt manifest is never overwritten during readWorkspace/listWorkspaces
    const corruptContent = '{broken json'
    writeFileSync(join(ws.path, 'workspace.json'), corruptContent)
    store.readWorkspace(undefined, ws.slug)
    expect(readFileSync(join(ws.path, 'workspace.json'), 'utf8')).toBe(corruptContent)
  })

  it('rejects symlink escapes and parses PNG/SVG dimensions', () => {
    const globalRoot = makeTempDir('apex-design-global-')
    const outsideDir = makeTempDir('apex-design-outside-')
    const secretFile = join(outsideDir, 'secret.html')
    writeFileSync(secretFile, '<h1>secret</h1>')

    const store = new DesignStoreService({ globalRoot })
    const ws = store.createWorkspace(undefined, { name: 'Safe' })
    const linkPath = join(ws.path, 'escape.html')
    let symlinkCreated = false
    try {
      symlinkSync(secretFile, linkPath)
      symlinkCreated = true
    } catch {
      // On Windows without Developer Mode, symlinkSync throws EPERM.
    }
    if (symlinkCreated) {
      expect(() => store.readBundle(undefined, ws.slug, 'escape.html')).toThrow()
    }

    // Minimal valid PNG header (320x240)
    const png = Buffer.alloc(24)
    png[0] = 0x89; png[1] = 0x50; png[2] = 0x4e; png[3] = 0x47
    png.writeUInt32BE(320, 16)
    png.writeUInt32BE(240, 20)
    expect(readImageDimensions(png, '.png')).toEqual({ width: 320, height: 240 })
    expect(readImageDimensions(Buffer.from('<svg viewBox="0 0 640 360"></svg>'), '.svg')).toEqual({ width: 640, height: 360 })
  })

  it('isolates DesignBridge state across sessions and emits scoped renderer events', async () => {
    const globalRoot = makeTempDir('apex-design-global-')
    const projectDir = makeTempDir('apex-design-project-')
    mkdirSync(projectDir, { recursive: true })
    const store = new DesignStoreService({ globalRoot })
    const events: DesignBridgeEvent[] = []
    const bridge = new DesignBridge({
      store,
      emitEvent: (e) => events.push(e),
    })

    await bridge.start()
    try {
      const envA = bridge.environmentFor({ cwd: projectDir, sessionPath: '/sessions/s1.jsonl' })
      const envB = bridge.environmentFor({ cwd: projectDir, sessionPath: '/sessions/s2.jsonl' })

      const callAs = async (env: NodeJS.ProcessEnv, params: Record<string, unknown>) => {
        const res = await fetch(env.APEX_DESIGN_URL!, {
          method: 'POST',
          headers: { authorization: `Bearer ${env.APEX_DESIGN_TOKEN!}`, 'content-type': 'application/json' },
          body: JSON.stringify({ method: 'call', params }),
        })
        return (await res.json()) as { ok: boolean; result?: { text?: string; state?: { open: boolean; pins: unknown[] } }; error?: string }
      }

      const listed = await callAs(envA, { action: 'list' })
      expect(listed.ok).toBe(true)
      expect(listed.result?.text).toContain(join(projectDir, '.apex', 'designs'))
      expect(listed.result?.text).not.toContain('action: "open"')

      const opened = await callAs(envA, { action: 'open', workspace: 'pricing-cards', preset: 'desktop' })
      expect(opened.ok).toBe(true)
      expect(events.some((e) => e.type === 'open' && e.workspace === 'pricing-cards' && e.sessionFile === '/sessions/s1.jsonl')).toBe(true)

      // Session A sees its open workspace
      const statusA = await callAs(envA, { action: 'status' })
      expect(statusA.ok).toBe(true)
      expect(statusA.result?.text).toContain('pricing-cards')

      // Session B must NOT see Session A's open workspace or pins (fail closed!)
      const statusB = await callAs(envB, { action: 'status' })
      expect(statusB.ok).toBe(true)
      expect(statusB.result?.state?.open).toBe(false)
      expect(statusB.result?.text).not.toContain('pricing-cards')
      expect(statusB.result?.text).not.toContain('action: "open"')

      const cleared = await callAs(envA, { action: 'clear_pins' })
      expect(cleared.ok).toBe(true)
      expect(events.some((e) => e.type === 'clear-pins' && e.sessionFile === '/sessions/s1.jsonl')).toBe(true)

      const closed = await callAs(envA, { action: 'close' })
      expect(closed.ok).toBe(true)
      expect(events.some((e) => e.type === 'close' && e.sessionFile === '/sessions/s1.jsonl')).toBe(true)
    } finally {
      await bridge.stop()
    }
  })

  it('fails closed on missing project cwd and rejects empty clear_pins arrays', async () => {
    const globalRoot = makeTempDir('apex-design-global-')
    const projectDir = makeTempDir('apex-design-project-')
    const store = new DesignStoreService({ globalRoot })
    const missingProject = join(projectDir, 'deleted-project')
    expect(() => store.resolveRoot(missingProject)).toThrow(/unavailable/i)

    const events: DesignBridgeEvent[] = []
    const bridge = new DesignBridge({ store, emitEvent: (e) => events.push(e) })
    await expect(bridge.execute({ cwd: projectDir, sessionFile: 'native://codex/s1' }, { action: 'clear_pins', ids: [] })).rejects.toThrow(/non-empty array/i)
    expect(events).toEqual([])
  })

  it('appends apex-design guidelines once to custom prompts', () => {
    const event = { systemPromptOptions: { customPrompt: 'base', appendSystemPrompt: '' } }
    applyDesignGuideline(event)
    expect(event.systemPromptOptions.appendSystemPrompt).toContain(DESIGN_GUIDELINE_SECTION)
    expect(event.systemPromptOptions.appendSystemPrompt).toContain('only when the user explicitly asks')
    expect(event.systemPromptOptions.appendSystemPrompt).not.toContain('Call `design({ action: "open"')
    const afterFirst = event.systemPromptOptions.appendSystemPrompt
    applyDesignGuideline(event)
    expect(event.systemPromptOptions.appendSystemPrompt).toBe(afterFirst)
  })

  it('normalizes workspace-prefixed paths, reports missing files, and surfaces static and live diagnostics', async () => {
    const projectDir = makeTempDir('apex-design-diag-')
    const store = new DesignStoreService()
    const wsDir = join(projectDir, '.apex', 'designs', 'cards')
    mkdirSync(wsDir, { recursive: true })
    writeFileSync(
      join(wsDir, '01-option.html'),
      `<!doctype html><html><head><meta name="apex-artboard" content="880x788" data-label="Option A"><link rel="stylesheet" href="./missing.css"></head><body><section></section><script>const x = 1</script></body></html>`,
    )
    const emitEvent = vi.fn()
    const bridge = new DesignBridge({ store, emitEvent })
    const scope = { cwd: projectDir, sessionFile: 'native://codex/diag' }

    const opened = (await bridge.execute(scope, {
      action: 'open',
      workspace: 'cards',
      name: 'Card Options',
      files: ['.apex/designs/cards/01-option.html', 'does-not-exist.html'],
    })) as { text: string; workspace: { name: string; frames: Array<{ file: string }> }; missingFiles?: string[]; diagnostics?: Record<string, unknown> }

    expect(opened.workspace.name).toBe('Card Options')
    expect(opened.workspace.frames.map((f) => f.file)).toEqual(['01-option.html'])
    expect(opened.missingFiles).toEqual(['does-not-exist.html'])
    expect(opened.text).toContain('Missing relative asset(s): missing.css')
    expect(opened.text).toContain('no static HTML content')
    expect(opened.text).toContain('does-not-exist.html')

    // Resize frame in workspace.json away from <meta> dimensions -> preflight flags mismatch
    store.updateFrame(projectDir, 'cards', '01-option.html', { width: 390, height: 844 })
    bridge.reportState(scope.sessionFile, {
      open: true,
      workspace: 'cards',
      activeFile: '01-option.html',
      pins: [],
      frameDiagnostics: {
        '01-option.html': { errors: ['ReferenceError: render is not defined'], cspViolations: ["connect-src blocked https://api.example"] },
      },
      updatedAt: Date.now(),
    })
    const status = (await bridge.execute(scope, { action: 'status' })) as { text: string }
    expect(status.text).toContain('390×844 in workspace.json while <meta name="apex-artboard"> declares 880×788')
    expect(status.text).toContain('ReferenceError: render is not defined')
    expect(status.text).toContain('CSP blocked: connect-src blocked https://api.example')
  })

  it('captures PNG pixels, scales semantic targets and exports the original only while unchanged', async () => {
    const cwd = makeTempDir('apex-live-')
    const store = new DesignStoreService()
    const png = Buffer.alloc(24)
    png.writeUInt32BE(0x89504e47)
    png.writeUInt32BE(5000, 16)
    png.writeUInt32BE(1800, 20)
    const target = {
      tag: 'button', title: '', region: 'title', aria: 'Save"><script>oops</script>', text: 'Save & close',
      role: 'button', classes: 'save', selector: '#save', x: 20, y: 15, width: 72, height: 30,
    }
    const executeJavaScript = vi.fn(async () => ({ width: 2500, height: 900, targets: [target] }))
    const capturePage = vi.fn(async () => ({ isEmpty: () => false, toPNG: () => png, getScaleFactors: () => [2] }))
    const contents = { mainFrame: { executeJavaScript }, capturePage, isDestroyed: () => false } as unknown as WebContents
    const { frame, workspace } = await captureApp(store, contents, cwd, 'shots')
    expect(frame).toMatchObject({ width: 5000, height: 1800, kind: 'html' })
    expect(workspace.frames).toHaveLength(1)
    const bundle = store.readBundle(cwd, 'shots', frame.file)
    expect(bundle.snapshotFile).toBe(frame.file.replace('.html', '.png'))
    expect(bundle.assets[bundle.snapshotFile!].data).toBe(png.toString('base64'))
    expect(bundle.html).toContain('left:40px;top:30px;width:144px;height:60px')
    expect(bundle.html).toContain('data-source-selector="#save"')
    expect(bundle.html).toContain('aria-label="Save&quot;&gt;&lt;script&gt;')
    expect(bundle.html).not.toContain('<script>')
    expect(store.preflightWorkspace(cwd, 'shots')).toEqual({})
    const result = await renderDesignExport(store, { cwd, workspace: 'shots', file: frame.file, format: 'png', scale: 1 })
    expect(readFileSync(result.outputPath)).toEqual(png)
    store.writeHtml(cwd, 'shots', frame.file, bundle.html.replace('#save', '#other'))
    expect(store.readBundle(cwd, 'shots', frame.file).snapshotFile).toBeUndefined()
    await expect(captureApp(store, contents, cwd, 'shots', () => false)).rejects.toThrow('changed')
    expect(capturePage).toHaveBeenCalledTimes(1)
    const bridge = new DesignBridge({ store, emitEvent: vi.fn() })
    await expect(bridge.execute({ cwd, sessionFile: 'background' }, { action: 'capture' })).rejects.toThrow('requesting task')
  })

  it('builds a frame shell that preserves html attributes, json scripts, lifecycle events, and diagnostics', () => {
    const html = buildDesignFrameHtml()
    expect(html).toContain('document.documentElement.setAttribute')
    expect(html).toContain('isExecScript')
    expect(html).toContain("new Event('DOMContentLoaded'")
    expect(html).toContain("new Event('load')")
    expect(html).toContain("addEventListener('securitypolicyviolation'")
    expect(html).toContain('snapshotDiagnostics')
  })
})

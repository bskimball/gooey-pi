import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  cleanWidgetSlug,
  decodeWidgetPostMessage,
  isWidgetFrameUrl,
  MAX_WIDGET_HTML_BYTES,
  MAX_WIDGET_STATE_BYTES,
  MAX_WIDGETS_PER_SCOPE,
  serializeWidgetStateJson,
  slugifyWidgetTitle,
  WIDGET_POLICY,
  WIDGET_SCHEME,
  widgetFrameUrl,
} from 'apex-core/widgets'
import { installInteractivePreviews, isAllowedRendererFrameUrl } from '../../apps/desktop/electron/main/interactive-previews'
import { buildWidgetDocument, WidgetProtocolRegistry, widgetProtocolResponse } from '../../apps/desktop/electron/main/widgets/protocol'
import { MAX_WIDGET_SCAN_ENTRIES, WidgetsStoreService, type WidgetsStoreChangeEvent } from '../../apps/desktop/electron/main/widgets/store'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('core widgets schemas and bounds', () => {
  it('sanitizes slugs and rejects path traversal or invalid characters', () => {
    expect(cleanWidgetSlug('Timer-App_1.0')).toBe('timer-app_1.0')
    expect(cleanWidgetSlug('  my-widget  ')).toBe('my-widget')
    expect(cleanWidgetSlug('../escape')).toBeUndefined()
    expect(cleanWidgetSlug('a..b')).toBeUndefined()
    expect(cleanWidgetSlug('foo/bar')).toBeUndefined()
    expect(cleanWidgetSlug('')).toBeUndefined()
    expect(cleanWidgetSlug('a'.repeat(81))).toBeUndefined()
    expect(slugifyWidgetTitle('My Cool Timer!!')).toBe('my-cool-timer')
    expect(slugifyWidgetTitle('   ')).toBe('untitled-widget')
  })

  it('validates postMessage bridge payloads and enforces 256 KB state cap', () => {
    expect(decodeWidgetPostMessage({ type: 'apex:widget:feedback', text: 'Use blue theme' })).toEqual({
      type: 'apex:widget:feedback',
      text: 'Use blue theme',
    })
    expect(decodeWidgetPostMessage({ type: 'apex:widget:feedback', text: '   ' })).toBeUndefined()
    expect(decodeWidgetPostMessage({ type: 'apex:widget:feedback', text: 'x'.repeat(4_001) })).toBeUndefined()
    expect(decodeWidgetPostMessage({ type: 'apex:widget:save-state', state: { count: 3 } })).toEqual({
      type: 'apex:widget:save-state',
      state: { count: 3 },
    })
    expect(decodeWidgetPostMessage({
      type: 'apex:widget:save-state',
      state: { blob: 'a'.repeat(MAX_WIDGET_STATE_BYTES + 1) },
    })).toBeUndefined()
    expect(decodeWidgetPostMessage({ type: 'apex:widget:unknown', text: 'hi' })).toBeUndefined()
    expect(() => serializeWidgetStateJson({ big: 'x'.repeat(MAX_WIDGET_STATE_BYTES) })).toThrow(/exceeds/)
  })

  it('rejects non-JSON structured-clone objects (ArrayBuffer, Map, Set, Date, NaN) and returns a clean JSON copy', () => {
    const input = { nested: { list: [1, 'two', true, null] } }
    const decoded = decodeWidgetPostMessage({ type: 'apex:widget:save-state', state: input })
    expect(decoded).toEqual({ type: 'apex:widget:save-state', state: input })
    if (decoded?.type === 'apex:widget:save-state') {
      expect(decoded.state).not.toBe(input)
      expect((decoded.state as { nested: unknown }).nested).not.toBe(input.nested)
    }

    expect(decodeWidgetPostMessage({ type: 'apex:widget:save-state', state: new ArrayBuffer(8) })).toBeUndefined()
    expect(decodeWidgetPostMessage({ type: 'apex:widget:save-state', state: { buf: new ArrayBuffer(4) } })).toBeUndefined()
    expect(decodeWidgetPostMessage({ type: 'apex:widget:save-state', state: new Map([['a', 1]]) })).toBeUndefined()
    expect(decodeWidgetPostMessage({ type: 'apex:widget:save-state', state: new Set([1, 2]) })).toBeUndefined()
    expect(decodeWidgetPostMessage({ type: 'apex:widget:save-state', state: new Date() })).toBeUndefined()
    expect(decodeWidgetPostMessage({ type: 'apex:widget:save-state', state: { bad: Number.NaN } })).toBeUndefined()
    expect(decodeWidgetPostMessage({ type: 'apex:widget:save-state', state: { bad: Number.POSITIVE_INFINITY } })).toBeUndefined()
    expect(() => serializeWidgetStateJson(new Map([['k', 'v']]))).toThrow(/plain JSON/)
    expect(() => serializeWidgetStateJson(new Uint8Array([1, 2, 3]))).toThrow(/plain JSON/)
  })
})

describe('WidgetsStoreService confinement and persistence', () => {
  it('saves, reads, updates, persists state, and deletes widgets inside .apex/widgets/<slug>/', () => {
    const projectDir = makeTempDir('widgets-proj-')
    const store = new WidgetsStoreService({ globalRoot: makeTempDir('widgets-global-') })

    const saved = store.saveWidget(projectDir, {
      title: 'Sprint Counter',
      description: 'Tracks sprint days',
      html: '<h1>Sprint</h1>',
    })
    expect(saved.widget.slug).toBe('sprint-counter')
    expect(saved.widget.scope).toBe('project')
    expect(saved.widget.hasState).toBe(false)
    expect(existsSync(join(projectDir, '.apex', 'widgets', 'sprint-counter', 'index.html'))).toBe(true)

    const stateRes = store.writeState(projectDir, 'sprint-counter', { count: 7, items: ['a'] })
    expect(stateRes.bytes).toBeGreaterThan(0)
    expect(store.readState(projectDir, 'sprint-counter')).toEqual({ count: 7, items: ['a'] })

    const reloaded = store.readWidget(projectDir, 'sprint-counter')
    expect(reloaded?.widget.hasState).toBe(true)
    expect(reloaded?.state).toEqual({ count: 7, items: ['a'] })

    // Clear state with null
    const cleared = store.writeState(projectDir, 'sprint-counter', null)
    expect(cleared.bytes).toBe(0)
    expect(store.readState(projectDir, 'sprint-counter')).toBeNull()
    expect(store.readWidget(projectDir, 'sprint-counter')?.widget.hasState).toBe(false)

    // Delete widget
    expect(store.deleteWidget(projectDir, 'sprint-counter')).toBe(true)
    expect(store.readWidget(projectDir, 'sprint-counter')).toBeNull()
    expect(store.listWidgets(projectDir).widgets).toEqual([])
    store.dispose()
  })

  it('enforces HTML byte limit, state byte limit, and max widgets per scope', () => {
    const projectDir = makeTempDir('widgets-limits-')
    const store = new WidgetsStoreService({ globalRoot: makeTempDir('widgets-global-') })

    expect(() => store.saveWidget(projectDir, {
      slug: 'too-big',
      html: 'x'.repeat(MAX_WIDGET_HTML_BYTES + 1),
    })).toThrow(/exceeds/)

    store.saveWidget(projectDir, { slug: 'ok', html: '<p>ok</p>' })
    expect(() => store.writeState(projectDir, 'ok', { data: 'a'.repeat(MAX_WIDGET_STATE_BYTES + 1) })).toThrow(/exceeds/)

    for (let i = 1; i < MAX_WIDGETS_PER_SCOPE; i += 1) {
      store.saveWidget(projectDir, { slug: `w-${i}`, html: `<p>${i}</p>` })
    }
    expect(store.listWidgets(projectDir).widgets).toHaveLength(MAX_WIDGETS_PER_SCOPE)
    expect(() => store.saveWidget(projectDir, { slug: 'w-overflow', html: '<p>no</p>' })).toThrow(/Widget limit reached/)
    // Updating an existing widget still succeeds at the cap
    expect(store.saveWidget(projectDir, { slug: 'ok', html: '<p>updated</p>' }).html).toBe('<p>updated</p>')
    store.dispose()
  })

  it('rejects symlinked .apex/widgets or widget directories when symlinks are supported', () => {
    const projectDir = makeTempDir('widgets-symlink-proj-')
    const outsideDir = makeTempDir('widgets-symlink-outside-')
    writeFileSync(join(outsideDir, 'index.html'), '<p>secret</p>')
    mkdirSync(join(projectDir, '.apex', 'widgets'), { recursive: true })
    try {
      symlinkSync(outsideDir, join(projectDir, '.apex', 'widgets', 'evil-link'), 'dir')
    } catch {
      return // Symlink creation requires privileges on some Windows setups
    }
    const store = new WidgetsStoreService({ globalRoot: makeTempDir('widgets-global-') })
    expect(store.listWidgets(projectDir).widgets).toEqual([])
    expect(store.readWidget(projectDir, 'evil-link')).toBeNull()
    store.dispose()
  })

  it('does not treat empty/unrelated directories without index.html as widgets, cannot delete them, and bounds discovery', () => {
    const projectDir = makeTempDir('widgets-empty-dir-')
    const store = new WidgetsStoreService({ globalRoot: makeTempDir('widgets-global-') })
    const widgetsRoot = join(projectDir, '.apex', 'widgets')
    const unrelatedDir = join(widgetsRoot, 'unrelated-folder')
    mkdirSync(unrelatedDir, { recursive: true })
    writeFileSync(join(unrelatedDir, 'notes.txt'), 'keep me')

    // Empty/unrelated dir must not be deleted or accept state writes
    expect(store.deleteWidget(projectDir, 'unrelated-folder')).toBe(false)
    expect(existsSync(join(unrelatedDir, 'notes.txt'))).toBe(true)
    expect(() => store.writeState(projectDir, 'unrelated-folder', { a: 1 })).toThrow(/not found/)

    // Fill to MAX_WIDGETS_PER_SCOPE valid widgets; unrelated-folder must NOT bypass capacity limit
    for (let i = 0; i < MAX_WIDGETS_PER_SCOPE; i += 1) {
      store.saveWidget(projectDir, { slug: `cap-${i}`, html: `<p>${i}</p>` })
    }
    expect(() => store.saveWidget(projectDir, { slug: 'unrelated-folder', html: '<p>bypass</p>' })).toThrow(/Widget limit reached/)

    // Populate > MAX_WIDGET_SCAN_ENTRIES extra directories externally; listWidgets stays bounded
    for (let i = 0; i < MAX_WIDGET_SCAN_ENTRIES + 20; i += 1) {
      mkdirSync(join(widgetsRoot, `junk-${i}`), { recursive: true })
    }
    const listing = store.listWidgets(projectDir)
    expect(listing.widgets.length).toBeLessThanOrEqual(MAX_WIDGETS_PER_SCOPE)
    store.dispose()
  })

  it('separates self state-change notifications from widget HTML/manifest changes and cleans up temp files on failed writes', () => {
    const projectDir = makeTempDir('widgets-events-')
    const store = new WidgetsStoreService({ globalRoot: makeTempDir('widgets-global-') })
    const events: WidgetsStoreChangeEvent[] = []
    store.onWidgetsChanged((event) => events.push(event))

    store.saveWidget(projectDir, { slug: 'counter', html: '<p>v1</p>' })
    expect(events.at(-1)).toMatchObject({ kind: 'widget', slug: 'counter', reason: 'widget-created' })

    events.length = 0
    const res = store.writeState(projectDir, 'counter', { n: 1 }, { source: 'self' })
    expect(res.stateRevision).toBeTruthy()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      kind: 'state',
      slug: 'counter',
      reason: 'state-updated',
      source: 'self',
      stateRevision: res.stateRevision,
    })

    // Simulate rename collision by replacing state.json with a directory; temp file must be cleaned up
    const widgetDir = join(projectDir, '.apex', 'widgets', 'counter')
    rmSync(join(widgetDir, 'state.json'), { force: true })
    mkdirSync(join(widgetDir, 'state.json'))
    expect(() => store.writeState(projectDir, 'counter', { n: 2 })).toThrow(/Refusing to overwrite/)
    expect(readdirSync(widgetDir).some((name) => name.includes('.apex-'))).toBe(false)
    store.dispose()
  })
})

describe('apex-widget:// protocol and request blocking', () => {
  it('serves sandboxed HTML with locked-down CSP and safely escaped window.apexWidget bootstrap', async () => {
    const registry = new WidgetProtocolRegistry()
    const url = registry.register('<!doctype html><html><head><title>W</title></head><body><p>Hi</p></body></html>', {
      note: '</script><script>alert(1)</script>',
    })
    expect(isWidgetFrameUrl(url)).toBe(true)
    expect(isAllowedRendererFrameUrl(url)).toBe(true)

    const res = widgetProtocolResponse({ url, method: 'GET' }, registry)
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8')
    expect(res.headers.get('Content-Security-Policy')).toBe(WIDGET_POLICY)
    expect(res.headers.get('Content-Security-Policy')).toContain("connect-src 'none'")
    expect(res.headers.get('Content-Security-Policy')).toContain("worker-src 'none'")
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('Cache-Control')).toBe('no-store')

    const body = await res.text()
    expect(body).toContain('window')
    expect(body).toContain('apexWidget')
    expect(body).toContain('\\u003c/script\\u003e')
    expect(body).not.toContain('</script><script>alert(1)</script>')
  })

  it('rejects invalid methods, malformed URLs, and unknown tokens', () => {
    const registry = new WidgetProtocolRegistry()
    const validUrl = registry.register('<p>ok</p>', null)
    expect(widgetProtocolResponse({ url: validUrl, method: 'POST' }, registry).status).toBe(400)
    expect(widgetProtocolResponse({ url: `${WIDGET_SCHEME}://evil/render?token=abcdefghijklmnop`, method: 'GET' }, registry).status).toBe(400)
    expect(widgetProtocolResponse({ url: widgetFrameUrl('unknown_token_1234567890'), method: 'GET' }, registry).status).toBe(404)
    expect(isAllowedRendererFrameUrl(`${WIDGET_SCHEME}://widget/render?token=short`)).toBe(false)
    expect(buildWidgetDocument('<p>fragment</p>', { x: 1 })).toContain('<!doctype html>')
  })

  it('blocks outbound network requests from apex-widget frames while permitting data: and blob: URLs', () => {
    let beforeRequestHandler: ((details: Record<string, unknown>, cb: (res: { cancel: boolean }) => void) => void) | undefined
    const fakeSession = {
      protocol: { handle: vi.fn() },
      webRequest: {
        onBeforeRequest: (handler: (details: Record<string, unknown>, cb: (res: { cancel: boolean }) => void) => void) => {
          beforeRequestHandler = handler
        },
      },
    }
    installInteractivePreviews(fakeSession as never)
    expect(beforeRequestHandler).toBeDefined()

    const widgetUrl = widgetFrameUrl('valid_token_1234567890abcd')
    const check = (url: string, resourceType = 'xhr') => {
      let result: { cancel: boolean } | undefined
      beforeRequestHandler!(
        { resourceType, url, frame: { url: widgetUrl }, referrer: widgetUrl },
        (res) => { result = res },
      )
      return result?.cancel
    }

    expect(check('https://example.com/api')).toBe(true)
    expect(check('http://127.0.0.1:8080/')).toBe(true)
    expect(check('file:///etc/passwd')).toBe(true)
    expect(check('data:image/png;base64,AAAA', 'image')).toBe(false)
    expect(check('blob:null/123', 'image')).toBe(false)
    expect(check(widgetUrl, 'subFrame')).toBe(false)
  })
})

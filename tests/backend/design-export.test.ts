import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

type ConsoleMessageListener = (event: {
  level: 'info' | 'warning' | 'error' | 'debug'
  message: string
  lineNumber: number
  sourceId: string
}) => void

type NavigateListener = (event: { preventDefault: () => void; url: string }) => void

const mockState = vi.hoisted(() => ({
  consoleListeners: [] as ConsoleMessageListener[],
  onLoadUrl: null as null | ((url: string) => void | Promise<void>),
  handle: vi.fn<(scheme: string, handler: (request: Request) => Response) => void>(),
  unhandle: vi.fn(),
  onBeforeRequest: vi.fn<(handler: (details: { url: string }, callback: (result: { cancel: boolean }) => void) => void) => void>(),
  navigate: new Map<string, NavigateListener>(),
}))

vi.mock('electron', () => {
  class MockBrowserWindow {
    private destroyed = false
    loadURL = vi.fn(async (url: string) => {
      await mockState.onLoadUrl?.(url)
    })
    webContents = {
      setWindowOpenHandler: vi.fn(),
      on: vi.fn((eventName: string, listener: ConsoleMessageListener & NavigateListener) => {
        if (eventName.startsWith('will-')) mockState.navigate.set(eventName, listener)
        if (eventName === 'console-message') mockState.consoleListeners.push(listener)
      }),
      executeJavaScript: vi.fn(async (code: string) => {
        if (code.includes('emptyRender')) {
          return {
            emptyRender: false,
            scrollWidth: 800,
            scrollHeight: 600,
            viewportWidth: 800,
            viewportHeight: 600,
          }
        }
        return undefined
      }),
      enableDeviceEmulation: vi.fn(),
      capturePage: vi.fn(async () => ({ toPNG: () => Buffer.from([137, 80, 78, 71]) })),
      printToPDF: vi.fn(async () => Buffer.from('%PDF-1.4')),
    }
    isDestroyed = vi.fn(() => this.destroyed)
    destroy = vi.fn(() => {
      this.destroyed = true
    })
  }

  return {
    BrowserWindow: MockBrowserWindow,
    session: {
      fromPartition: vi.fn(() => ({
        setPermissionRequestHandler: vi.fn(),
        setPermissionCheckHandler: vi.fn(),
        setDevicePermissionHandler: vi.fn(),
        on: vi.fn(),
        protocol: { handle: mockState.handle, unhandle: mockState.unhandle },
        webRequest: { onBeforeRequest: mockState.onBeforeRequest },
        clearStorageData: vi.fn(async () => undefined),
      })),
    },
  }
})

import { renderDesignExport } from '../../apps/desktop/electron/main/design/export'
import { DesignStoreService } from '../../apps/desktop/electron/main/design/store'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  vi.clearAllMocks()
  mockState.navigate.clear()
  mockState.consoleListeners = []
  mockState.onLoadUrl = null
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
})

it('serves a 3 MiB standalone document at one short private URL and unregisters on success and failure', async () => {
  const cwd = makeTempDir('apex-design-export-')
  const store = new DesignStoreService()
  const ws = store.createWorkspace(cwd, { slug: 'large' })
  const { frame } = store.addFrame(cwd, ws.slug, { html: '<p>Large</p>' })
  const html = `<img src="data:image/png;base64,${'A'.repeat(3 * 1024 * 1024)}">`
  vi.spyOn(store, 'buildStandaloneHtml').mockReturnValue(html)
  const urls = new Set<string>()
  mockState.onLoadUrl = async url => {
    expect(url).toMatch(/^apex-design:\/\/export\/[^/]+\/index\.html$/)
    expect(url.length).toBeLessThan(128)
    urls.add(url)
    const [scheme, serve] = mockState.handle.mock.calls.at(-1)!
    expect(scheme).toBe('apex-design')
    const response = serve(new Request(url))
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(response.headers.get('content-security-policy')).toBe(
      "default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'; sandbox allow-scripts",
    )
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('referrer-policy')).toBe('no-referrer')
    expect(serve(new Request(url, { method: 'POST' })).status).toBe(405)
    expect(await response.text()).toBe(html)
    const [filter] = mockState.onBeforeRequest.mock.calls.at(-1)!
    for (const target of [url, url + '?other', 'https://example.org/', 'http://localhost/', 'file:///secret']) {
      const callback = vi.fn()
      filter({ url: target }, callback)
      expect(callback).toHaveBeenCalledWith({ cancel: target !== url })
      for (const event of ['will-navigate', 'will-frame-navigate', 'will-redirect']) {
        const preventDefault = vi.fn()
        mockState.navigate.get(event)!({ preventDefault, url: target })
        expect(preventDefault).toHaveBeenCalledTimes(target === url ? 0 : 1)
      }
      if (target !== url) expect(serve(new Request(target)).status).toBe(404)
    }
    if (urls.size === 2) throw new Error('load failed')
  }
  const opts = { cwd, workspace: ws.slug, file: frame.file }
  await renderDesignExport(store, { ...opts, format: 'png' })
  expect(mockState.onBeforeRequest).toHaveBeenLastCalledWith(null)
  expect(mockState.unhandle).toHaveBeenCalledWith('apex-design')
  await expect(renderDesignExport(store, { ...opts, format: 'pdf' })).rejects.toThrow('load failed')
  expect(mockState.onBeforeRequest).toHaveBeenLastCalledWith(null)
  expect(mockState.unhandle).toHaveBeenCalledTimes(2)
})

describe('renderDesignExport console-message handling', () => {
  it('uses single-argument Event<WebContentsConsoleMessageEventParams> and captures only error messages up to 10 entries (240 chars)', async () => {
    const cwd = makeTempDir('apex-design-export-')
    const store = new DesignStoreService()
    const ws = store.createWorkspace(cwd, { slug: 'demo' })
    const { frame } = store.addFrame(cwd, ws.slug, {
      html: '<!doctype html><html><body><div>Hello</div></body></html>',
    })

    const longError = `E:${'x'.repeat(300)}`
    mockState.onLoadUrl = () => {
      expect(mockState.consoleListeners).toHaveLength(1)
      const [listener] = mockState.consoleListeners
      // Single-arg listener avoids Electron's deprecated multi-arg 'console-message' warning.
      expect(listener.length).toBe(1)

      listener({ level: 'debug', message: 'debug noise', lineNumber: 1, sourceId: 'data:text/html' })
      listener({ level: 'info', message: 'info noise', lineNumber: 2, sourceId: 'data:text/html' })
      listener({ level: 'warning', message: 'warn noise', lineNumber: 3, sourceId: 'data:text/html' })
      listener({ level: 'error', message: longError, lineNumber: 4, sourceId: 'data:text/html' })
      for (let i = 1; i <= 11; i += 1) {
        listener({ level: 'error', message: `err-${i}`, lineNumber: 4 + i, sourceId: 'data:text/html' })
      }
    }

    const result = await renderDesignExport(store, {
      cwd,
      workspace: ws.slug,
      file: frame.file,
      format: 'png',
      scale: 1,
    })

    expect(result.diagnostics?.errors).toHaveLength(10)
    expect(result.diagnostics?.errors?.[0]).toBe(longError.slice(0, 240))
    expect(result.diagnostics?.errors?.slice(1)).toEqual([
      'err-1',
      'err-2',
      'err-3',
      'err-4',
      'err-5',
      'err-6',
      'err-7',
      'err-8',
      'err-9',
    ])
  })
})

import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { BrowserWindow, session } from 'electron'
import {
  DESIGN_FRAME_SCHEME,
  hasDiagnosticIssues,
  inspectDesignHtml,
  mergeFrameDiagnostics,
  type DesignExportFormat,
  type DesignExportResult,
  type DesignFrameDiagnostics,
} from 'apex-core/design'
import { readImageDimensions, type DesignStoreService } from './store'

const EXPORT_TIMEOUT_MS = 15_000
// Standalone exports embed local scripts and styles as data URLs.
const EXPORT_POLICY =
  "default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; object-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'; sandbox allow-scripts"

function withDeadline<T>(promise: Promise<T>, timeoutMs: number, onTimeout: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout()
      reject(new Error(`Design export timed out after ${Math.round(timeoutMs / 1000)}s`))
    }, timeoutMs)
    promise.then(
      (value) => { clearTimeout(timer); resolve(value) },
      (error) => { clearTimeout(timer); reject(error) },
    )
  })
}

export async function renderDesignExport(
  store: DesignStoreService,
  opts: {
    cwd?: string
    workspace: string
    file: string
    format: DesignExportFormat
    scale?: number
    targetPath?: string
  },
): Promise<DesignExportResult> {
  const ws = store.readWorkspace(opts.cwd, opts.workspace)
  if (!ws) throw new Error(`Design workspace "${opts.workspace}" not found`)
  const frame = ws.frames.find((f) => f.file === opts.file)
  if (!frame) throw new Error(`Frame "${opts.file}" not found in workspace "${opts.workspace}"`)
  if (frame.kind !== 'html') {
    throw new Error(`Exporting "${opts.file}" is only supported for HTML artboards.`)
  }

  const bundle = store.readBundle(opts.cwd, opts.workspace, opts.file)
  const staticDiag = inspectDesignHtml(bundle.html, bundle.file, bundle.assets)
  const stem = basename(opts.file, extname(opts.file))
  // Re-rasterizing a native snapshot on a high-DPI monitor can scale or clip it.
  if (opts.format === 'png' && opts.scale === 1 && bundle.snapshotFile) {
    const bytes = Buffer.from(bundle.assets[bundle.snapshotFile].data, 'base64')
    const size = readImageDimensions(bytes, '.png')
    if (size?.width === frame.width && size.height === frame.height) {
      const outputPath = opts.targetPath ?? store.writeExportBytes(opts.cwd, opts.workspace, `${stem}.png`, bytes)
      if (opts.targetPath) writeFileSync(outputPath, bytes)
      return { format: 'png', file: opts.file, outputPath, bytes: bytes.length, ...(hasDiagnosticIssues(staticDiag) ? { diagnostics: staticDiag } : {}) }
    }
  }
  const standalone = store.buildStandaloneHtml(opts.cwd, opts.workspace, opts.file)

  if (opts.format === 'html') {
    const bytes = Buffer.from(standalone, 'utf8')
    const outputPath = opts.targetPath
      ? (writeFileSync(opts.targetPath, bytes), opts.targetPath)
      : store.writeExportBytes(opts.cwd, opts.workspace, `${stem}-standalone.html`, bytes)
    return {
      format: 'html',
      file: opts.file,
      outputPath,
      bytes: bytes.length,
      ...(hasDiagnosticIssues(staticDiag) ? { diagnostics: staticDiag } : {}),
    }
  }

  const width = Math.max(200, Math.min(4096, Math.round(frame.width)))
  const height = Math.max(200, Math.min(4096, Math.round(frame.height)))
  const scale = opts.scale === 1 ? 1 : 2
  const blockedUrls: string[] = []
  const consoleErrors: string[] = []

  // Ephemeral isolated partition with all external network traffic, downloads, and permissions blocked.
  const partition = `apex-design-export-${randomUUID()}`
  // Reuse the standard, secure frame scheme in this partition only. Embedded
  // assets stay in the response body, outside Chromium's navigation URL limit.
  const documentUrl = `${DESIGN_FRAME_SCHEME}://export/${partition}/index.html`
  const exportSession = session.fromPartition(partition, { cache: false })
  exportSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  exportSession.setPermissionCheckHandler(() => false)
  exportSession.setDevicePermissionHandler(() => false)
  exportSession.on('will-download', (event) => event.preventDefault())
  exportSession.webRequest.onBeforeRequest((details, callback) => {
    const allowed = details.url === documentUrl
    if (!allowed && blockedUrls.length < 12) blockedUrls.push(details.url.slice(0, 200))
    callback({ cancel: !allowed })
  })

  const win = new BrowserWindow({
    show: false,
    width,
    height,
    useContentSize: true,
    backgroundColor: '#ffffff',
    webPreferences: {
      partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: true,
      offscreen: false,
    },
  })

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const restrictNavigation = (event: { url: string; preventDefault(): void }) => {
    if (event.url !== documentUrl) event.preventDefault()
  }
  win.webContents.on('will-navigate', restrictNavigation)
  win.webContents.on('will-frame-navigate', restrictNavigation)
  win.webContents.on('will-redirect', restrictNavigation)
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error' && consoleErrors.length < 10) consoleErrors.push(event.message.slice(0, 240))
  })

  const renderTask = async (): Promise<{ bytes: Buffer; runtimeDiag: DesignFrameDiagnostics }> => {
    await win.loadURL(documentUrl)
    await win.webContents.executeJavaScript(
      'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))',
      true,
    )
    const probe = await win.webContents.executeJavaScript(
      `(() => {
        const text = (document.body?.innerText || document.body?.textContent || '').trim();
        const hasVisual = Boolean(document.body?.querySelector('svg, canvas, img, video, audio, input, textarea, select, hr, table'));
        return {
          emptyRender: text.length === 0 && !hasVisual,
          scrollWidth: document.documentElement?.scrollWidth ?? 0,
          scrollHeight: document.documentElement?.scrollHeight ?? 0,
          viewportWidth: window.innerWidth,
          viewportHeight: window.innerHeight,
        };
      })()`,
      true,
    ) as { emptyRender?: boolean; scrollWidth?: number; scrollHeight?: number; viewportWidth?: number; viewportHeight?: number }

    const runtimeDiag: DesignFrameDiagnostics = {
      ...(consoleErrors.length ? { errors: consoleErrors } : {}),
      ...(blockedUrls.length ? { externalResources: blockedUrls.map((u) => `blocked: ${u}`) } : {}),
      ...(probe.emptyRender ? { emptyRender: true } : {}),
      scrollWidth: probe.scrollWidth,
      scrollHeight: probe.scrollHeight,
      viewportWidth: probe.viewportWidth,
      viewportHeight: probe.viewportHeight,
    }

    if (opts.format === 'png') {
      if (scale !== 1) {
        win.webContents.enableDeviceEmulation({
          screenPosition: 'desktop',
          screenSize: { width, height },
          viewPosition: { x: 0, y: 0 },
          deviceScaleFactor: scale,
          viewSize: { width, height },
          scale: 1,
        })
        await win.webContents.executeJavaScript(
          'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))',
          true,
        )
      }
      const image = await win.webContents.capturePage({ x: 0, y: 0, width, height })
      return { bytes: image.toPNG(), runtimeDiag }
    }
    const pdf = await win.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: false,
      pageSize: { width: width / 96, height: height / 96 },
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
    })
    return { bytes: pdf, runtimeDiag }
  }

  try {
    exportSession.protocol.handle(DESIGN_FRAME_SCHEME, (request) => {
      if (request.method !== 'GET') return new Response(null, { status: 405 })
      if (request.url !== documentUrl) return new Response(null, { status: 404 })
      return new Response(standalone, {
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'content-security-policy': EXPORT_POLICY,
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
        },
      })
    })
    const { bytes, runtimeDiag } = await withDeadline(renderTask(), EXPORT_TIMEOUT_MS, () => {
      if (!win.isDestroyed()) win.destroy()
    })
    const diagnostics = mergeFrameDiagnostics(staticDiag, runtimeDiag)
    const ext = opts.format === 'png' ? 'png' : 'pdf'
    const outputPath = opts.targetPath
      ? (writeFileSync(opts.targetPath, bytes), opts.targetPath)
      : store.writeExportBytes(opts.cwd, opts.workspace, `${stem}.${ext}`, bytes)
    return {
      format: opts.format,
      file: opts.file,
      outputPath,
      bytes: bytes.length,
      ...(diagnostics && hasDiagnosticIssues(diagnostics) ? { diagnostics } : {}),
    }
  } finally {
    if (!win.isDestroyed()) win.destroy()
    exportSession.webRequest.onBeforeRequest(null)
    exportSession.protocol.unhandle(DESIGN_FRAME_SCHEME)
    try {
      await exportSession.clearStorageData()
    } catch {
      // ignore cleanup error
    }
  }
}

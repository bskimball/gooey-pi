import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { BrowserWindow, session } from 'electron'
import type { DesignExportFormat, DesignExportResult } from 'apex-core/design'
import type { DesignStoreService } from './store'

const EXPORT_TIMEOUT_MS = 15_000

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

  const standalone = store.buildStandaloneHtml(opts.cwd, opts.workspace, opts.file)
  const stem = basename(opts.file, extname(opts.file))

  if (opts.format === 'html') {
    const bytes = Buffer.from(standalone, 'utf8')
    const outputPath = opts.targetPath
      ? (writeFileSync(opts.targetPath, bytes), opts.targetPath)
      : store.writeExportBytes(opts.cwd, opts.workspace, `${stem}-standalone.html`, bytes)
    return { format: 'html', file: opts.file, outputPath, bytes: bytes.length }
  }

  const width = Math.max(200, Math.min(4096, Math.round(frame.width)))
  const height = Math.max(200, Math.min(4096, Math.round(frame.height)))
  const scale = opts.scale === 1 ? 1 : 2

  // Ephemeral isolated partition with all external network traffic, downloads, and permissions blocked.
  const partition = `apex-design-export-${randomUUID()}`
  const exportSession = session.fromPartition(partition, { cache: false })
  exportSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false))
  exportSession.setPermissionCheckHandler(() => false)
  exportSession.setDevicePermissionHandler(() => false)
  exportSession.on('will-download', (event) => event.preventDefault())
  exportSession.webRequest.onBeforeRequest((details, callback) => {
    const allowed =
      details.url.startsWith('data:')
      || details.url.startsWith('blob:')
      || details.url === 'about:blank'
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

  const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(standalone)}`
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event, url) => {
    if (url !== dataUrl) event.preventDefault()
  })

  const renderTask = async (): Promise<Buffer> => {
    await win.loadURL(dataUrl)
    await win.webContents.executeJavaScript(
      'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))',
      true,
    )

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
      return image.toPNG()
    }
    return win.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: false,
      pageSize: { width: width / 96, height: height / 96 },
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
    })
  }

  try {
    const bytes = await withDeadline(renderTask(), EXPORT_TIMEOUT_MS, () => {
      if (!win.isDestroyed()) win.destroy()
    })
    const ext = opts.format === 'png' ? 'png' : 'pdf'
    const outputPath = opts.targetPath
      ? (writeFileSync(opts.targetPath, bytes), opts.targetPath)
      : store.writeExportBytes(opts.cwd, opts.workspace, `${stem}.${ext}`, bytes)
    return { format: opts.format, file: opts.file, outputPath, bytes: bytes.length }
  } finally {
    if (!win.isDestroyed()) win.destroy()
    try {
      await exportSession.clearStorageData()
    } catch {
      // ignore cleanup error
    }
  }
}

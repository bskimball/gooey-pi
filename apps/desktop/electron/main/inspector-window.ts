import { randomUUID } from 'node:crypto'
import type { BrowserWindow, WebContents } from 'electron'

const MAX_INSPECTOR_WINDOWS = 12
// Only the verified main-frame IPC caller receives these single-use window names.
const requests = new WeakMap<WebContents, Set<string>>()

export function prepareInspectorWindow(owner: WebContents): string {
  const name = `apex-inspector-${randomUUID()}`
  const pending = requests.get(owner) ?? new Set<string>()
  if (pending.size >= MAX_INSPECTOR_WINDOWS) {
    const oldest = pending.values().next()
    if (!oldest.done) pending.delete(oldest.value)
  }
  pending.add(name)
  requests.set(owner, pending)
  return name
}

export function enableInspectorWindow(owner: BrowserWindow, harden: (child: BrowserWindow) => void, hidden: boolean): void {
  const contents = owner.webContents
  const children = new Set<BrowserWindow>()
  contents.setWindowOpenHandler(({ url, frameName, features }) => {
    const pending = requests.get(contents)
    if (children.size >= MAX_INSPECTOR_WINDOWS || url !== 'about:blank' || features || !pending?.has(frameName)) {
      return { action: 'deny' }
    }
    pending.delete(frameName)
    if (!pending.size) requests.delete(contents)
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        title: 'Inspector',
        width: 600,
        height: Math.min(820, owner.getBounds().height),
        minWidth: 400,
        minHeight: 320,
        frame: true,
        titleBarStyle: 'default',
        titleBarOverlay: false,
        autoHideMenuBar: true,
        show: !hidden,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: true },
      },
    }
  })
  contents.on('did-create-window', (window) => {
    children.add(window)
    harden(window)
    window.setMenu(null)
    window.webContents.setZoomFactor(contents.getZoomFactor())
    window.once('closed', () => {
      children.delete(window)
    })
  })
  const dispose = () => {
    requests.delete(contents)
    for (const child of [...children]) {
      if (!child.isDestroyed()) child.destroy()
    }
    children.clear()
  }
  owner.on('closed', dispose)
  owner.on('hide', () => {
    requests.delete(contents)
    for (const child of [...children]) {
      if (!child.isDestroyed()) child.close()
    }
  })
  contents.on('render-process-gone', dispose)
  contents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
    if (mainFrame && !inPlace) dispose()
  })
}

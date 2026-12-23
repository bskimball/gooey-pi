import { EventEmitter } from 'node:events'
import type { BrowserWindow, WindowOpenHandlerResponse } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { enableInspectorWindow, prepareInspectorWindow } from '../../apps/desktop/electron/main/inspector-window'

const limit = 12
type OpenHandler = (details: { frameName: string; url: string; features: string }) => WindowOpenHandlerResponse

function createChild() {
  const events = new EventEmitter()
  const finish = () => {
    events.emit('closed')
  }
  return Object.assign(events, {
    webContents: { setZoomFactor: vi.fn() },
    setMenu: vi.fn(),
    close: vi.fn(finish),
    destroy: vi.fn(finish),
    isDestroyed: vi.fn(() => false),
  })
}

function setup(hidden = false, height = 900) {
  let handleOpen: OpenHandler
  const contents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler(handler: OpenHandler) {
      handleOpen = handler
    },
    getZoomFactor: vi.fn(() => 1.25),
  })
  const owner = Object.assign(new EventEmitter(), { webContents: contents, getBounds: () => ({ height }) })
  const browserWindow = owner as unknown as BrowserWindow
  const harden = vi.fn()
  enableInspectorWindow(browserWindow, harden, hidden)
  const prepare = () => prepareInspectorWindow(browserWindow.webContents)
  const request = (frameName: string, url = 'about:blank', features = '') => handleOpen({ frameName, url, features })
  function open(token = prepare()) {
    expect(request(token).action).toBe('allow')
    const child = createChild()
    contents.emit('did-create-window', child)
    return child
  }
  return { owner, contents, harden, prepare, request, open }
}

describe('detached inspector windows', () => {
  it('accepts concurrent requests out of order and hardens each child at the current zoom', () => {
    const { prepare, request, open, contents, harden } = setup()
    const first = prepare()
    const second = prepare()
    const a = open(second)
    expect(request(second).action).toBe('deny')
    contents.getZoomFactor.mockReturnValue(1.5)
    const b = open(first)
    expect(request(first).action).toBe('deny')
    expect(harden).toHaveBeenCalledTimes(2)
    expect(harden).toHaveBeenNthCalledWith(1, a)
    expect(harden).toHaveBeenNthCalledWith(2, b)
    expect(a.setMenu).toHaveBeenCalledWith(null)
    expect(b.setMenu).toHaveBeenCalledWith(null)
    expect(a.webContents.setZoomFactor).toHaveBeenCalledWith(1.25)
    expect(b.webContents.setZoomFactor).toHaveBeenCalledWith(1.5)
  })

  it.each([false, true])('preserves hardened window options when hidden is %s', (hidden) => {
    const { prepare, request } = setup(hidden, hidden ? 650 : 900)
    expect(request(prepare())).toEqual({
      action: 'allow',
      overrideBrowserWindowOptions: {
        title: 'Inspector',
        width: 600,
        height: hidden ? 650 : 820,
        minWidth: 400,
        minHeight: 320,
        frame: true,
        titleBarStyle: 'default',
        titleBarOverlay: false,
        autoHideMenuBar: true,
        show: !hidden,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: true },
      },
    })
  })

  it('rejects unknown and foreign tokens, other URLs and supplied features', () => {
    const { prepare, request, open } = setup()
    const token = prepare()
    expect(request('unknown').action).toBe('deny')
    expect(setup().request(token).action).toBe('deny')
    expect(request(token, 'https://example.com').action).toBe('deny')
    expect(request(token, 'about:blank', 'width=500').action).toBe('deny')
    open(token)
  })

  it('evicts only the oldest pending token at the limit', () => {
    const { prepare, request, open } = setup()
    const oldest = prepare()
    const remaining = Array.from({ length: limit }, prepare)
    expect(request(oldest).action).toBe('deny')
    for (const token of remaining) open(token)
  })

  it('frees one slot on closed and keeps siblings and other owners independent', () => {
    const { prepare, request, open } = setup()
    const first = open()
    const siblings = Array.from({ length: limit - 1 }, () => open())
    const token = prepare()
    expect(request(token).action).toBe('deny')
    setup().open()
    first.close()
    open(token)
    expect(request(prepare()).action).toBe('deny')
    for (const sibling of siblings) {
      expect(sibling.close).not.toHaveBeenCalled()
      expect(sibling.destroy).not.toHaveBeenCalled()
    }
  })

  it('closes live children, clears pending tokens on hide, and forgets closed windows', () => {
    const { owner, open, prepare, request } = setup()
    const children = [open(), open()]
    const pending = prepare()
    const gone = open()
    gone.isDestroyed.mockReturnValue(true)
    owner.emit('hide')
    expect(request(pending).action).toBe('deny')
    owner.emit('closed')
    expect(gone.close).not.toHaveBeenCalled()
    expect(gone.destroy).not.toHaveBeenCalled()
    for (const child of children) {
      expect(child.close).toHaveBeenCalledTimes(1)
      expect(child.destroy).not.toHaveBeenCalled()
    }
  })

  it.each(['closed', 'render-process-gone', 'did-start-navigation'])('destroys children and clears tokens on %s', (event) => {
    const { owner, contents, prepare, request, open } = setup()
    const children = [open(), open()]
    const pending = [prepare(), prepare()]
    if (event === 'closed') owner.emit(event)
    else if (event === 'render-process-gone') contents.emit(event)
    else contents.emit(event, {}, 'about:blank', false, true)
    for (const token of pending) expect(request(token).action).toBe('deny')
    for (const child of children) expect(child.destroy).toHaveBeenCalledTimes(1)
  })

  it('preserves children and pending tokens across in-place and subframe navigation', () => {
    const { contents, prepare, open } = setup()
    const children = [open(), open()]
    const token = prepare()
    contents.emit('did-start-navigation', {}, 'about:blank#anchor', true, true)
    contents.emit('did-start-navigation', {}, 'about:blank', false, false)
    for (const child of children) {
      expect(child.close).not.toHaveBeenCalled()
      expect(child.destroy).not.toHaveBeenCalled()
    }
    open(token)
  })
})

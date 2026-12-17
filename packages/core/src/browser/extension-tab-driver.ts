import { EventEmitter } from 'node:events'
import type { ExtensionBrowserBridge } from './extension-bridge'
import { isAllowedTabUrl, type TabState } from './service-support'
import type { NativeImageLike, WebContentsLike } from './web-contents'

/** Returns true when opening the Chrome tab already fulfilled this navigation. */
export async function routeExtensionNavigation(bridge: ExtensionBrowserBridge | undefined, tab: TabState, url: string, push: () => void): Promise<boolean> {
  if (!isAllowedTabUrl(url)) throw new Error('Only credential-free http(s) URLs can be opened in the Apex browser')
  if (isLocalPreviewUrl(url) && !tab.pairedByUser) {
    const chromeTabId = tab.chromeTabId
    // onRemoved may reach the bridge before close_tab's result. Retain the registry record.
    tab.chromeTabId = undefined
    try {
      if (chromeTabId !== undefined) await bridge?.call('close_tab', { chromeTabId })
    } catch (error) {
      tab.chromeTabId = chromeTabId
      throw error
    }
    tab.backend = 'webview'
    tab.url = url
    push()
  } else if (tab.chromeTabId === undefined) {
    const id = await openChromeTab(bridge, tab, url)
    if (!Number.isSafeInteger(id)) throw new Error('Invalid Chrome tab id')
    const snapshot = bridge?.getTabSnapshot?.(id)
    const locallyPaused = tab.paused === true
    tab.chromeTabId = id
    tab.url = typeof snapshot?.url === 'string' && snapshot.url ? snapshot.url : url
    if (typeof snapshot?.title === 'string' && snapshot.title) tab.title = snapshot.title
    tab.paused = locallyPaused || snapshot?.paused === true
    if (locallyPaused && snapshot?.paused !== true) {
      await bridge?.call('sync_tab_state', { chromeTabId: id, paused: true }).catch(() => undefined)
    }
    push()
    return true
  }
  return false
}

/** Per-tab create_tab in flight. Concurrent navigations share it instead of creating a second Chrome tab. */
const opening = new WeakMap<TabState, { url: string; id: Promise<number> }>()

function openChromeTab(bridge: ExtensionBrowserBridge | undefined, tab: TabState, url: string): Promise<number> {
  const inFlight = opening.get(tab)
  if (inFlight) {
    return inFlight.id.then(async (id) => {
      if (inFlight.url !== url) await bridge?.call('navigate', { url, chromeTabId: id })
      return id
    })
  }
  const create = Promise.resolve(bridge?.call('create_tab', { url }, tab.sessionKey)) as Promise<number>
  const record = { url, id: create }
  opening.set(tab, record)
  const settle = () => {
    if (opening.get(tab) === record) opening.delete(tab)
  }
  create.then(settle, settle)
  return create
}

export const PAUSED_MESSAGE = 'Tab is paused by the user. Ask the user to resume agent control or wait until they finish.'
export function isLocalPreviewUrl(raw: string): boolean {
  try {
    const host = new URL(raw).hostname.toLowerCase()
    return host === 'localhost' || host.endsWith('.localhost') || ['127.0.0.1', '[::1]', '0.0.0.0'].includes(host)
  } catch {
    return false
  }
}

export interface ExtensionTab {
  chromeTabId?: number
  paused?: boolean
  url: string
  title: string
}

/** Adapts the existing guest action pipeline to background CDP without changing page scripts. */
export function extensionGuest(bridge: ExtensionBrowserBridge, tab: ExtensionTab, imageFromDataURL: (url: string) => NativeImageLike): WebContentsLike {
  const events = new EventEmitter()
  const call = (method: string, params: Record<string, unknown> = {}) => {
    if (tab.paused) throw new Error(PAUSED_MESSAGE)
    return bridge.call(method, { ...params, chromeTabId: tab.chromeTabId })
  }
  const guest = Object.assign(events, {
    id: -(tab.chromeTabId ?? 1),
    isDestroyed: () => !bridge.isConnected(),
    getURL: () => tab.url,
    getTitle: () => tab.title,
    isLoading: () => false,
    canGoBack: () => true,
    canGoForward: () => true,
    focus: () => undefined,
    loadURL: async (url: string) => {
      await call('navigate', { url })
      tab.url = url
    },
    goBack: () => {
      void call('navigate', { action: 'back' }).catch(() => undefined)
    },
    goForward: () => {
      void call('navigate', { action: 'forward' }).catch(() => undefined)
    },
    reload: () => {
      void call('navigate', { action: 'reload' }).catch(() => undefined)
    },
    executeJavaScript: async (script: string) => {
      if (tab.paused) throw new Error(PAUSED_MESSAGE)
      const result = await bridge.call('evaluate', {
        chromeTabId: tab.chromeTabId,
        script,
      })
      return result
    },
    insertText: async (text: string) => {
      await call('cdp', { method: 'Input.insertText', params: { text } })
    },
    capturePage: async () => {
      const result = await bridge.call('screenshot', {
        chromeTabId: tab.chromeTabId,
      })
      if (typeof result !== 'string') throw new Error('Invalid extension screenshot')
      return imageFromDataURL(`data:image/jpeg;base64,${result}`)
    },
    debugger: {
      isAttached: () => true,
      attach: () => undefined,
      sendCommand: (method: string, params?: Record<string, unknown>) => call('cdp', { method, params }),
    },
  })
  return guest
}

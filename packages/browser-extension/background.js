const DEFAULT_BRIDGE = 'http://127.0.0.1:29301'
let base = DEFAULT_BRIDGE
let cachedBridgeUrl
let token = null
let activeSessionKey = null
let activeSessionLabel = null
let connected = false
let connecting = false
let retryMs = 1000
let retryTimer = null
const tabs = new Map()
const attached = new Set()
const syntheticAllowances = new Map()
const commandTails = new Map()
const lastReportedTabs = new Map()
const loadWaiters = new Map()
const pendingCreations = new Set()

function clearTimer(timer) {
  if (timer != null && typeof clearTimeout === 'function') clearTimeout(timer)
}

function notifyTabState(tabId, extra) {
  const message = extra ? { type: 'APEX_TAB_STATE_CHANGED', ...extra } : { type: 'APEX_TAB_STATE_CHANGED' }
  return chrome.tabs.sendMessage?.(tabId, message)?.catch(() => undefined)
}

function tabPresentation(tab) {
  if (!tab) return null
  return {
    paused: tab.paused === true,
    picking: tab.picking === true,
    selectedLabel: typeof tab.selectedLabel === 'string' ? tab.selectedLabel : undefined,
  }
}

function presentationChanged(before, after) {
  if (!before && !after) return false
  if (!before || !after) return true
  return before.paused !== after.paused || before.picking !== after.picking || before.selectedLabel !== after.selectedLabel
}

async function getBridgeUrl() {
  if (cachedBridgeUrl === undefined) {
    const settings = await chrome.storage.local.get('bridgeUrl')
    // Optional override also permits connecting when the preferred desktop port was busy.
    cachedBridgeUrl = /^http:\/\/127\.0\.0\.1:\d+$/.test(settings?.bridgeUrl || '') ? settings.bridgeUrl : DEFAULT_BRIDGE
  }
  return cachedBridgeUrl
}

chrome.storage?.onChanged?.addListener?.((changes, area) => {
  if (area === 'local' && changes && 'bridgeUrl' in changes) cachedBridgeUrl = undefined
})

function sameDocument(left, right) {
  if (left === right) return true
  try {
    const a = new URL(left)
    const b = new URL(right)
    return a.origin === b.origin && a.pathname === b.pathname && a.search === b.search
  } catch {
    return false
  }
}

function allowSyntheticInput(id, method, params) {
  if (method !== 'cdp') return null
  const input = params.params || {}
  let kind
  if (params.method === 'Input.dispatchMouseEvent' && input.type === 'mousePressed') kind = 'pointer'
  else if (params.method === 'Input.dispatchMouseEvent' && input.type === 'mouseWheel') kind = 'wheel'
  else if (params.method === 'Input.dispatchKeyEvent' && ['keyDown', 'rawKeyDown'].includes(input.type)) kind = 'key'
  if (!kind) return null
  const allowance = { kind, x: input.x, y: input.y, count: 1, expiresAt: Date.now() + 1000 }
  const pending = (syntheticAllowances.get(id) || []).filter((item) => item.expiresAt > Date.now() && item.count > 0)
  pending.push(allowance)
  syntheticAllowances.set(id, pending)
  return allowance
}
function consumeSyntheticInput(id, message) {
  const pending = (syntheticAllowances.get(id) || []).filter((item) => item.expiresAt > Date.now() && item.count > 0)
  const match = pending.find((item) => item.kind === message.kind && ((item.kind !== 'pointer' && item.kind !== 'wheel')
    || (Number.isFinite(message.x) && Number.isFinite(message.y) && Math.hypot(message.x - item.x, message.y - item.y) <= 4)))
  if (match) match.count -= 1
  if (match) syntheticAllowances.set(id, pending.filter((item) => item.count > 0))
  else syntheticAllowances.delete(id)
  return !!match
}
const PAUSED = 'Tab is paused by the user. Ask the user to resume agent control or wait until they finish.'

async function post(path, payload) {
  const response = await fetch(`${base}/v1/extension/${path}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || `Bridge returned ${response.status}`)
  return result
}
async function event(type, payload) { return post('event', { type, ...payload }) }
async function groupTab(tabId) {
  const tab = await chrome.tabs.get(tabId)
  const groups = await chrome.tabGroups.query({ title: 'Apex', windowId: tab.windowId })
  const groupId = await chrome.tabs.group({ tabIds: [tabId], ...(groups[0] ? { groupId: groups[0].id } : {}) })
  await chrome.tabGroups.update(groupId, { title: 'Apex', color: 'blue', collapsed: false })
}
function prepareLoadWait(tabId) {
  let seenLoading = false
  let completed = false
  let closedError = null
  let done = false
  let resolveWait = null
  let rejectWait = null
  const waiter = {
    onUpdate(change) {
      if (change?.status === 'loading') seenLoading = true
      if (change?.status === 'complete') {
        completed = true
        finish()
      }
    },
    onRemoved() {
      closedError = new Error('Browser tab was closed')
      finish(closedError)
    },
  }
  const finish = (error) => {
    if (done) return
    done = true
    const set = loadWaiters.get(tabId)
    if (set) {
      set.delete(waiter)
      if (set.size === 0) loadWaiters.delete(tabId)
    }
    if (error) rejectWait?.(error)
    else resolveWait?.()
  }
  let set = loadWaiters.get(tabId)
  if (!set) {
    set = new Set()
    loadWaiters.set(tabId, set)
  }
  set.add(waiter)
  return {
    cancel() { finish() },
    wait(expectTransition) {
      if (closedError) {
        finish(closedError)
        return Promise.reject(closedError)
      }
      if (completed || done) {
        finish()
        return Promise.resolve()
      }
      return new Promise((resolve, reject) => {
        let fallbackTimer = null
        const deadlineTimer = setTimeout(() => {
          clearTimer(fallbackTimer)
          finish()
        }, 15000)
        resolveWait = () => {
          clearTimer(fallbackTimer)
          clearTimer(deadlineTimer)
          resolve()
        }
        rejectWait = (error) => {
          clearTimer(fallbackTimer)
          clearTimer(deadlineTimer)
          reject(error)
        }
        const checkStatus = () => {
          void chrome.tabs.get(tabId).then((tab) => {
            if (tab?.status !== 'loading') finish()
          }, () => {
            finish(new Error('Browser tab was closed'))
          })
        }
        if (!expectTransition) {
          checkStatus()
        } else {
          // If navigation was same-document or instant-cached and never emitted 'loading', settle promptly.
          fallbackTimer = setTimeout(() => {
            if (!done && !seenLoading) checkStatus()
          }, 150)
        }
      })
    },
  }
}

async function waitForLoad(tabId) {
  return prepareLoadWait(tabId).wait(false)
}

async function enrichElement(tabId, element) {
  if (!element || typeof element !== 'object' || typeof element.selector !== 'string') return element
  if (element.component && element.sourceHint) return element
  if (!chrome.scripting?.executeScript) return element
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      args: [element.selector],
      func: (selector) => {
        const el = document.querySelector(selector)
        if (!el) return null
        let component = el.getAttribute('data-source-component') || ''
        if (!component) {
          const key = Object.getOwnPropertyNames(el).find((name) => name.startsWith('__reactFiber$'))
          let owner = key ? el[key] : undefined
          owner = owner && owner._debugOwner
          for (let depth = 0; owner && depth < 32; depth += 1) {
            const type = owner.type
            const name = type && (type.displayName || type.name)
            if (typeof name === 'string' && name) {
              component = name
              break
            }
            owner = owner._debugOwner
          }
        }
        return {
          component: component.slice(0, 120),
          file: (el.getAttribute('data-source-file') || '').slice(0, 4096),
          line: el.getAttribute('data-source-line') || '',
        }
      },
    })
    const value = result?.result
    if (!value) return element
    if (value.component && !element.component) element.component = value.component
    if (value.file && !element.sourceHint) {
      const line = /^\d+$/.test(value.line) ? Number(value.line) : undefined
      element.sourceHint = { kind: 'explicit', path: value.file, ...(line ? { line } : {}) }
    }
    return element
  } catch {
    return element
  }
}
async function ensureAttached(tabId) {
  if (!attached.has(tabId)) {
    await chrome.debugger.attach({ tabId }, '1.3')
    attached.add(tabId)
  }
}
async function cdp(tabId, method, params = {}) {
  await ensureAttached(tabId)
  return chrome.debugger.sendCommand({ tabId }, method, params)
}
function execute(command) {
  const id = command.params.chromeTabId
  if (!Number.isInteger(id) || command.method === 'sync_tab_state') return executeNow(command)
  const run = (commandTails.get(id) || Promise.resolve()).then(() => executeNow(command))
  const tail = run.catch(() => undefined)
  commandTails.set(id, tail)
  void tail.then(() => { if (commandTails.get(id) === tail) commandTails.delete(id) })
  return run
}
async function executeNow({ method, params }) {
  const id = params.chromeTabId
  if (method === 'sync_tab_state') {
    const beforeStates = new Map()
    for (const [tabId, tab] of tabs) beforeStates.set(tabId, tabPresentation(tab))
    if ('activeSessionKey' in params) {
      activeSessionKey = params.activeSessionKey
      activeSessionLabel = typeof params.activeSessionLabel === 'string' ? params.activeSessionLabel : null
    }
    if (Array.isArray(params.tabs)) {
      const previousTabs = new Map(tabs)
      const preservedPending = new Map()
      for (const tabId of pendingCreations) {
        if (tabs.has(tabId)) preservedPending.set(tabId, tabs.get(tabId))
      }
      tabs.clear()
      for (const tab of params.tabs) {
        if (Number.isInteger(tab.chromeTabId)) {
          const prev = previousTabs.get(tab.chromeTabId)
          const unacknowledgedPause = prev?.paused === true && prev.pauseSynced !== true
          tabs.set(tab.chromeTabId, {
            ...tab,
            paused: unacknowledgedPause || tab.paused === true,
            pauseSynced: tab.paused === true,
          })
        }
      }
      for (const [tabId, entry] of preservedPending) {
        if (!tabs.has(tabId)) tabs.set(tabId, entry)
      }
      for (const tabId of lastReportedTabs.keys()) {
        if (!tabs.has(tabId)) lastReportedTabs.delete(tabId)
      }
    }
    if (Number.isInteger(id) && tabs.has(id) && typeof params.paused === 'boolean') {
      const tab = tabs.get(id)
      tab.paused = params.paused
      tab.pauseSynced = params.paused
    }
    const affectedIds = new Set([...beforeStates.keys(), ...tabs.keys()])
    for (const tabId of affectedIds) {
      if (presentationChanged(beforeStates.get(tabId) || null, tabPresentation(tabs.get(tabId)))) {
        void notifyTabState(tabId)
      }
    }
    return true
  }
  if (method === 'create_tab') {
    const tab = await chrome.tabs.create({ url: params.url, active: false })
    await groupTab(tab.id)
    tabs.set(tab.id, { chromeTabId: tab.id, paused: false, pauseSynced: false })
    pendingCreations.add(tab.id)
    try {
      await waitForLoad(tab.id)
    } catch (error) {
      pendingCreations.delete(tab.id)
      throw error
    }
    const stillValid = pendingCreations.delete(tab.id)
    if (!stillValid) throw new Error('This browser tab is not shared with Apex')
    return tab.id
  }
  if (!tabs.has(id)) throw new Error('This browser tab is not shared with Apex')
  if (method === 'focus_tab') {
    const tab = await chrome.tabs.update(id, { active: true })
    await chrome.windows.update(tab.windowId, { focused: true })
    return true
  }
  if (method === 'close_tab') {
    if (tabs.get(id)?.paused) throw new Error(PAUSED)
    pendingCreations.delete(id)
    tabs.delete(id)
    lastReportedTabs.delete(id)
    await chrome.tabs.remove(id)
    return true
  }
  if (tabs.get(id).paused && !['screenshot', 'read_page', 'set_picking'].includes(method)) throw new Error(PAUSED)
  const allowance = allowSyntheticInput(id, method, params)
  try {
    if (method === 'navigate') {
      if (params.url) {
        await ensureAttached(id)
        const load = prepareLoadWait(id)
        try {
          const result = await chrome.debugger.sendCommand({ tabId: id }, 'Page.navigate', { url: params.url })
          if (result.errorText) throw new Error(`Navigation failed: ${result.errorText}`)
          await load.wait(true)
          return result
        } catch (error) {
          load.cancel()
          throw error
        }
      }
      if (params.action === 'reload') {
        await ensureAttached(id)
        const load = prepareLoadWait(id)
        try {
          await chrome.debugger.sendCommand({ tabId: id }, 'Page.reload', {})
          await load.wait(true)
          return true
        } catch (error) {
          load.cancel()
          throw error
        }
      }
      const history = await cdp(id, 'Page.getNavigationHistory')
      const entry = history.entries[history.currentIndex + (params.action === 'back' ? -1 : 1)]
      if (!entry) throw new Error('There is no page in that direction')
      const load = prepareLoadWait(id)
      try {
        await chrome.debugger.sendCommand({ tabId: id }, 'Page.navigateToHistoryEntry', { entryId: entry.id })
        await load.wait(true)
        return true
      } catch (error) {
        load.cancel()
        throw error
      }
    }
    if (method === 'evaluate' || method === 'read_page') {
      const response = await cdp(id, 'Runtime.evaluate', { expression: params.script, returnByValue: true, awaitPromise: true })
      if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text)
      return response.result.value
    }
    if (method === 'screenshot') {
      const result = await cdp(id, 'Page.captureScreenshot', { format: 'jpeg', quality: 70, captureBeyondViewport: false })
      return result.data
    }
    if (method === 'cdp') return await cdp(id, params.method, params.params)
    if (method === 'set_picking') {
      if (typeof params.picking !== 'boolean') throw new Error('picking must be a boolean')
      const tab = tabs.get(id)
      if (params.clearSelection === true && params.captureId && tab.captureId !== params.captureId) return false
      tab.picking = params.picking
      if (params.clearSelection === true) {
        delete tab.captureId
        delete tab.selectedLabel
        await event('element_selected', { chromeTabId: id, cleared: true })
      }
      await event('tab_picking_changed', { chromeTabId: id, picking: params.picking })
      chrome.tabs.sendMessage(id, { type: 'APEX_TAB_STATE_CHANGED' }).catch(() => undefined)
      return true
    }
    throw new Error(`Unknown extension command: ${method}`)
  } catch (error) {
    if (allowance) syntheticAllowances.set(id, (syntheticAllowances.get(id) || []).filter((item) => item !== allowance))
    throw error
  }
}

async function reconcileTabs(handshakeTabs, previous) {
  const validTabs = (handshakeTabs || []).filter((tab) => Number.isInteger(tab.chromeTabId))
  for (const tab of validTabs) {
    const paused = previous.get(tab.chromeTabId)?.paused || tab.paused || false
    tabs.set(tab.chromeTabId, { ...tab, paused, pauseSynced: paused === (tab.paused === true) && paused })
  }
  const concurrency = Math.min(4, validTabs.length)
  let index = 0
  const workers = Array.from({ length: concurrency }, async () => {
    while (index < validTabs.length) {
      const tab = validTabs[index++]
      const entry = tabs.get(tab.chromeTabId)
      let current
      try {
        current = await chrome.tabs.get(tab.chromeTabId)
      } catch {
        tabs.delete(tab.chromeTabId)
        lastReportedTabs.delete(tab.chromeTabId)
        try {
          await event('tab_closed', { chromeTabId: tab.chromeTabId })
        } catch { /* Handshake/network failure will retry via reconnect. */ }
        continue
      }
      const loading = current.status === 'loading'
      lastReportedTabs.set(current.id, { url: current.url, title: current.title, loading })
      try {
        if (current.url !== tab.url || current.title !== tab.title || loading !== (tab.loading === true)) {
          await event('tab_updated', { chromeTabId: current.id, url: current.url, title: current.title, loading })
        }
        if (entry && entry.paused !== (tab.paused === true)) {
          await event('tab_pause_changed', { chromeTabId: current.id, paused: entry.paused, reason: 'user_input' })
          entry.pauseSynced = entry.paused === true
        }
      } catch { /* Preserve the open tab; next event or reconnect will reconcile. */ }
      if (presentationChanged(tabPresentation(previous.get(tab.chromeTabId)), tabPresentation(entry))) {
        void notifyTabState(tab.chromeTabId)
      }
    }
  })
  await Promise.all(workers)
  for (const tabId of previous.keys()) {
    if (!tabs.has(tabId)) {
      lastReportedTabs.delete(tabId)
      void notifyTabState(tabId)
    }
  }
}

async function connect() {
  if (connecting) return
  clearTimer(retryTimer)
  retryTimer = null
  connecting = true
  try {
    base = await getBridgeUrl()
    const hello = await fetch(`${base}/v1/extension/hello`)
    if (!hello.ok) throw new Error('Apex bridge is unavailable')
    const state = await hello.json()
    token = state.token
    activeSessionKey = state.activeSessionKey
    activeSessionLabel = typeof state.activeSessionLabel === 'string' ? state.activeSessionLabel : null
    const previous = new Map(tabs)
    tabs.clear()
    lastReportedTabs.clear()
    await reconcileTabs(state.tabs, previous)
    const response = await fetch(`${base}/v1/extension/events`, { headers: { Authorization: `Bearer ${token}` } })
    if (!response.ok || !response.body) throw new Error('Cannot open extension event stream')
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let boundary = buffer.indexOf('\n\n')
      while (boundary >= 0) {
        const block = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        boundary = buffer.indexOf('\n\n')
        const ready = ': connected'
        if (block === ready || block.startsWith(`${ready} `)) {
          if (block !== ready) {
            const destination = JSON.parse(block.slice(ready.length + 1))
            activeSessionKey = destination.activeSessionKey
            activeSessionLabel = destination.activeSessionLabel
          }
          connected = true
          retryMs = 1000
          continue
        }
        if (!block.startsWith('data: ')) continue
        const command = JSON.parse(block.slice(6))
        void execute(command).then(
          (result) => post('result', { id: command.id, result }),
          (error) => post('result', { id: command.id, error: error.message }),
        ).catch(() => undefined)
      }
    }
  } catch { /* Desktop may not be running; retry below. */ }
  finally {
    connected = false
    connecting = false
    clearTimer(retryTimer)
    retryTimer = setTimeout(() => { retryTimer = null; void connect() }, retryMs)
    retryMs = Math.min(retryMs * 2, 30000)
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  void (async () => {
    if (message.type === 'GET_TAB_STATE') {
      const senderId = sender.tab?.id
      return tabPresentation(Number.isInteger(senderId) ? tabs.get(senderId) : null)
    }
    if (message.type === 'GET_STATE') return { connected, activeSessionKey, activeSessionLabel, tabs: [...tabs.values()], senderTabId: sender.tab?.id }
    const explicitId = message.chromeTabId ?? sender.tab?.id
    const id = Number.isInteger(explicitId)
      ? explicitId
      : (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id
    if (!Number.isInteger(id)) throw new Error('No browser tab selected')
    if (message.type === 'PAIR_CURRENT_TAB') {
      const current = await chrome.tabs.get(id)
      pendingCreations.delete(id)
      await event('tab_paired', { chromeTabId: id, url: current.url, title: current.title })
      tabs.set(id, { chromeTabId: id, paused: false, pauseSynced: false })
      lastReportedTabs.set(id, { url: current.url, title: current.title, loading: current.status === 'loading' })
      void notifyTabState(id)
      return true
    }
    if (!tabs.has(id)) return false
    if (message.type === 'UNPAIR_TAB') {
      pendingCreations.delete(id)
      await event('tab_unpaired', { chromeTabId: id })
      tabs.delete(id)
      lastReportedTabs.delete(id)
      if (attached.has(id)) await chrome.debugger.detach({ tabId: id })
      void notifyTabState(id)
      return true
    }
    if (message.type === 'SET_TAB_PICKING') {
      if (typeof message.picking !== 'boolean') throw new Error('picking must be a boolean')
      tabs.get(id).picking = message.picking
      await event('tab_picking_changed', { chromeTabId: id, picking: message.picking })
      void notifyTabState(id)
      return true
    }
    if (message.type === 'ELEMENT_SELECTED') {
      const tab = tabs.get(id)
      if (tab.picking !== true) return false
      const capturedUrl = typeof message.capturedUrl === 'string' ? message.capturedUrl : ''
      const pageUrl = (await chrome.tabs.get(id)).url
      // The click recorded the document URL. If the tab has already navigated, that capture is stale.
      if (capturedUrl && pageUrl && !sameDocument(capturedUrl, pageUrl)) return false
      const generation = (tab.pickGeneration || 0) + 1
      tab.pickGeneration = generation
      const element = await enrichElement(id, message.element)
      const current = tabs.get(id)
      if (!current || current.picking !== true || current.pickGeneration !== generation) return false
      if (!sameDocument((await chrome.tabs.get(id)).url, pageUrl)) return false
      element.captureId = `${Date.now()}-${generation}`
      current.captureId = element.captureId
      current.picking = false
      current.selectedLabel = element.component || (element.id ? `#${element.id}` : element.tagName)
      await notifyTabState(id, { picking: false })
      await event('tab_picking_changed', { chromeTabId: id, picking: false })
      await event('element_selected', { chromeTabId: id, element, pageUrl })
      return true
    }
    if (message.type === 'SET_TAB_PAUSED' || message.type === 'USER_INTERACTION_DETECTED') {
      if (message.type === 'USER_INTERACTION_DETECTED' && consumeSyntheticInput(id, message)) return false
      const tab = tabs.get(id)
      const paused = message.type === 'USER_INTERACTION_DETECTED' ? true : message.paused
      if (typeof paused !== 'boolean') throw new Error('paused must be a boolean')
      if (message.type === 'USER_INTERACTION_DETECTED' && tab.paused === true && tab.pauseSynced === true) {
        return true
      }
      const wasPaused = tab.paused === true
      tab.paused = paused
      tab.pauseSynced = false
      await event('tab_pause_changed', { chromeTabId: id, paused, reason: message.type === 'USER_INTERACTION_DETECTED' ? 'user_input' : 'pill_toggle' })
      if (tabs.get(id) === tab && tab.paused === paused) tab.pauseSynced = paused === true
      if (wasPaused !== paused) void notifyTabState(id)
      return true
    }
    return false
  })().then((result) => reply({ result }), (error) => reply({ error: error.message }))
  return true
})
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  if (change && 'status' in change) {
    const waiters = loadWaiters.get(id)
    if (waiters) {
      for (const waiter of [...waiters]) waiter.onUpdate(change)
    }
  }
  if (!tabs.has(id)) return
  if (!change || (!('url' in change) && !('title' in change) && !('status' in change))) return
  const loading = 'status' in change ? change.status === 'loading' : tab?.status === 'loading'
  const prev = lastReportedTabs.get(id)
  if (prev && prev.url === tab?.url && prev.title === tab?.title && prev.loading === loading) return
  lastReportedTabs.set(id, { url: tab?.url, title: tab?.title, loading })
  void event('tab_updated', { chromeTabId: id, url: tab?.url, title: tab?.title, loading }).catch(() => undefined)
})
chrome.tabs.onRemoved.addListener((id) => {
  pendingCreations.delete(id)
  const waiters = loadWaiters.get(id)
  if (waiters) {
    for (const waiter of [...waiters]) waiter.onRemoved()
  }
  syntheticAllowances.delete(id)
  attached.delete(id)
  lastReportedTabs.delete(id)
  if (tabs.delete(id)) void event('tab_closed', { chromeTabId: id }).catch(() => undefined)
})
chrome.debugger.onDetach.addListener(({ tabId }) => {
  attached.delete(tabId)
  if (tabs.has(tabId)) {
    const tab = tabs.get(tabId)
    tab.paused = true
    tab.pauseSynced = false
    void event('tab_pause_changed', { chromeTabId: tabId, paused: true, reason: 'user_input' })
      .then(() => {
        if (tabs.get(tabId) === tab && tab.paused === true) tab.pauseSynced = true
      })
      .catch(() => undefined)
    void notifyTabState(tabId)
  }
})
chrome.alarms.create('apex-reconnect', { periodInMinutes: 0.5 })
chrome.alarms.onAlarm.addListener((alarm) => {
  if (!alarm || alarm.name === 'apex-reconnect') void connect()
})
void connect()

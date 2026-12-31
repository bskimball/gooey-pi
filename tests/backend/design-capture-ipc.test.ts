import type { IpcMainInvokeEvent } from 'electron'
import { dialog } from 'electron'
import { expect, it, vi } from 'vitest'
import { DesignBridge } from '../../apps/desktop/electron/main/design/agent-bridge'
import { registerDesignIpc, type DesignIpcDeps } from '../../apps/desktop/electron/main/design/ipc'
import { DesignStoreService } from '../../apps/desktop/electron/main/design/store'

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => ({ isVisible: () => true, isMinimized: () => false }) },
  dialog: { showMessageBox: vi.fn(async () => ({ response: 0 })) },
}))

it('preserves geometry over IPC and requires an active, consenting session for agent captures', async () => {
  const store = new DesignStoreService()
  const bridge = new DesignBridge({ store, emitEvent: vi.fn() })
  const handlers = new Map<string, Parameters<DesignIpcDeps['handle']>[1]>()
  const authorizeProjectPath = vi.fn(async (path: string) => path)
  registerDesignIpc({ store, bridge, authorizeProjectPath, handle: (channel, listener) => handlers.set(channel, listener) })
  const capturePage = vi.fn()
  const sender = { capturePage, getURL: () => 'app://main', mainFrame: { url: 'app://main' }, isDestroyed: () => false }
  const event = { sender } as unknown as IpcMainInvokeEvent
  const rect = { x: 10, y: 15, width: 80, height: 60 }
  const pin = {
    id: '1', workspace: 'demo', file: 'app.png', tag: 'img', selector: 'img', note: 'Fix',
    x: 50, y: 45, frameWidth: 900, frameHeight: 600, rect,
  }
  const report = handlers.get('design:report-state')!
  report(event, 'active', { open: true, selection: pin, pins: [pin, { ...pin, rect: { ...rect, width: -1 }, frameWidth: Infinity }] })
  const state = bridge.stateFor('active')
  expect(state.pins[0]).toMatchObject(pin)
  expect(state.pins[1].rect).toBeUndefined()
  expect(state.pins[1].frameWidth).toBeUndefined()
  expect(state.selection?.rect).toEqual(rect)
  await expect(bridge.execute({ sessionFile: 'other' }, { action: 'capture' })).rejects.toThrow('requesting task')
  expect(dialog.showMessageBox).not.toHaveBeenCalled()
  await expect(bridge.execute({ sessionFile: 'active' }, { action: 'capture' })).rejects.toThrow('cancelled')
  expect(dialog.showMessageBox).toHaveBeenCalledOnce()
  report(event, undefined, { open: false, pins: [] })
  await expect(bridge.execute({ sessionFile: 'active' }, { action: 'capture' })).rejects.toThrow('requesting task')
  await expect(handlers.get('design:capture-app')!(event, '/project', '../escape')).rejects.toThrow('Invalid workspace')
  expect(authorizeProjectPath).toHaveBeenCalledWith('/project')
  expect(capturePage).not.toHaveBeenCalled()
})

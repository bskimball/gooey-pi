import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { beforeEach, expect, it, vi } from 'vitest'
import { BackgroundController, MacBackgroundController, shouldStartInBackground } from '../../apps/desktop/electron/main/background'

const mocks = vi.hoisted(() => ({
  app: {
    getLoginItemSettings: vi.fn(() => ({ openAtLogin: false })),
    setLoginItemSettings: vi.fn(),
    setActivationPolicy: vi.fn(),
    show: vi.fn(),
  },
  template: vi.fn(),
  tooltip: vi.fn(),
  menu: vi.fn(),
  destroy: vi.fn(),
}))
vi.mock('electron', () => ({
  app: mocks.app,
  nativeImage: {
    createFromPath: () => ({ resize: () => ({ setTemplateImage: mocks.template }) }),
    createFromDataURL: () => ({ setTemplateImage: mocks.template }),
  },
  Menu: { buildFromTemplate: mocks.menu },
  Tray: class extends EventEmitter {
    setToolTip = mocks.tooltip
    setContextMenu = vi.fn()
    destroy = mocks.destroy
  },
}))

beforeEach(() => vi.clearAllMocks())

it.each(['darwin', 'win32', 'linux'] as const)('handles background launches and close on %s', (platform) => {
  expect(BackgroundController).toBe(MacBackgroundController)
  expect(shouldStartInBackground(['Apex', '--background'], false, platform)).toBe(true)
  expect(shouldStartInBackground([], true, platform)).toBe(platform !== 'linux')
  expect(shouldStartInBackground([], false, platform)).toBe(false)
  const onOpen = vi.fn()
  const controller = new BackgroundController({
    platform, packaged: true, startInBackground: true, iconPath: 'icon.png',
    getSettings: () => ({ keepRunningInBackground: true, launchAtLogin: true }),
    onOpen, onSettings: vi.fn(), onQuit: vi.fn(),
  })
  controller.start()
  expect(controller.isBackgrounded()).toBe(true)
  expect(mocks.tooltip).toHaveBeenCalledWith('Apex')
  expect(mocks.menu.mock.calls[0][0].map((item: { label?: string }) => item.label).filter(Boolean)).toEqual(['Open Apex', 'Settings...', 'Quit'])
  const hide = vi.fn()
  expect(controller.handleWindowClose({ hide } as unknown as BrowserWindow)).toBe(true)
  expect(hide).toHaveBeenCalledOnce()
  expect(controller.handleAllWindowsClosed()).toBe(true)
  expect(mocks.tooltip).toHaveBeenCalledOnce()
  if (platform === 'darwin') {
    expect(mocks.template).toHaveBeenCalledWith(true)
    expect(mocks.app.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: true })
    controller.open()
  } else {
    const tray = mocks.tooltip.mock.contexts[0] as EventEmitter
    tray.emit('click')
    tray.emit('double-click')
    expect(onOpen).toHaveBeenCalledTimes(2)
    expect(mocks.template).not.toHaveBeenCalled()
    expect(mocks.app.show).not.toHaveBeenCalled()
    expect(mocks.app.setActivationPolicy).not.toHaveBeenCalled()
    if (platform === 'win32') {
      expect(mocks.app.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: true, args: ['--background'] })
    } else {
      expect(mocks.app.getLoginItemSettings).not.toHaveBeenCalled()
      expect(mocks.app.setLoginItemSettings).not.toHaveBeenCalled()
    }
  }
  expect(controller.isBackgrounded()).toBe(false)
  controller.dispose()
  expect(mocks.destroy).toHaveBeenCalledOnce()
})

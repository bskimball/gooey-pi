import { describe, it, expect, vi } from 'vitest'

// Mock electron
vi.mock('electron', () => ({
  contextBridge: { 
    exposeInMainWorld: vi.fn((_key, api) => {
        // @ts-ignore
        globalThis.apex = api;
    }) 
  },
  ipcRenderer: {
    on: vi.fn(),
    invoke: vi.fn(() => Promise.resolve({})),
    removeListener: vi.fn(),
  },
  webUtils: { getPathForFile: vi.fn() }
}))

// Import the preload script (it executes immediately)
import '../../apps/desktop/electron/preload/index'

describe('preload API', () => {
  it('should expose apex on window', () => {
    // @ts-ignore
    expect(globalThis.apex).toBeDefined()
  })

  it('should call quota.getOverview', async () => {
    // @ts-ignore
    await globalThis.apex.quota.getOverview()
  })
})

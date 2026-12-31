import { describe, expect, it, vi } from 'vitest'
import { onMainBundleWarning } from '../../electron.vite.config'

const sdk = '/repo/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs'
const unused = { code: 'UNUSED_EXTERNAL_IMPORT', exporter: 'fs', message: 'unused' }

describe('main bundle warning filter', () => {
  it.each([sdk, 'C:\\repo\\node_modules\\@anthropic-ai\\claude-agent-sdk\\sdk.mjs'])('drops unused external imports from %s', (id) => {
    const warn = vi.fn()
    onMainBundleWarning({ ...unused, ids: [id] }, warn)
    expect(warn).not.toHaveBeenCalled()
  })

  it.each([
    ['another module', { ...unused, ids: ['/repo/apps/desktop/electron/main/index.ts'] }],
    ['the SDK alongside another module', { ...unused, ids: [sdk, '/repo/apps/desktop/electron/main/index.ts'] }],
    ['no known importer', unused],
    ['an empty importer list', { ...unused, ids: [] }],
    ['a different warning code from the SDK', { code: 'EVAL', message: 'eval', id: sdk, ids: [sdk] }],
  ])('still reports warnings from %s', (_label, warning) => {
    const warn = vi.fn()
    onMainBundleWarning(warning, warn)
    expect(warn).toHaveBeenCalledExactlyOnceWith(warning)
  })
})

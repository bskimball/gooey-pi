import stylex from '@stylexjs/unplugin'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import { createCoverageInventory, familyCoverageThresholds } from './scripts/release/coverage-inventory'

const projectRoot = fileURLToPath(new URL('.', import.meta.url))
const coverageInventory = createCoverageInventory(projectRoot)

export default defineConfig({
  root: projectRoot,
  plugins: [stylex.vite({ runtimeInjection: false, devMode: 'css-only' })],
  resolve: { alias: { '@': fileURLToPath(new URL('./apps/desktop/src', import.meta.url)) } },
  esbuild: { jsx: 'automatic' },
  test: {
    environment: 'node',
    // Windows fixtures can perform two serial tree kills (5s taskkill + 2s exit observation each).
    ...(process.platform === 'win32' ? { maxWorkers: 2, testTimeout: 15_000 } : {}),
    include: ['tests/**/*.test.{ts,tsx}'],
    // Vitest 5 defaults clearMocks to true; suites assert on import-time mock calls.
    clearMocks: false,
    // Unit tests must not find the developer's own Claude Code, or list its conversations.
    env: { APEX_CLAUDE_BIN: 'claude-is-not-installed-in-tests' },
    coverage: {
      provider: 'v8',
      include: coverageInventory.includePatterns,
      reporter: ['text', 'html', 'json-summary'],
      reportOnFailure: true,
      thresholds: {
        statements: 65,
        branches: 50,
        functions: 70,
        lines: 75,
        ...familyCoverageThresholds(),
      },
    },
  },
})

// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentSettings } from '../../apps/desktop/src/pages/settings/AgentSettings'
import { buildMcpHubServerInput, EMPTY_DRAFT } from '../../apps/desktop/src/pages/settings/mcpHubMachine'
import { McpHubSection } from '../../apps/desktop/src/pages/settings/McpHubSection'
import type {
  ApexApi,
  AppMeta,
  AppSettings,
  McpHubServerInput,
  McpHubServerSummary,
  McpHubTestResult,
  McpIntegrationInput,
} from '../../apps/desktop/src/types/api'

function setFieldValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
  element.dispatchEvent(new Event('change', { bubbles: true }))
}

function findFieldByLabel<T extends HTMLInputElement | HTMLTextAreaElement>(container: HTMLElement, labelText: string): T {
  const labels = Array.from(container.querySelectorAll('label'))
  const match = labels.find((label) => label.textContent?.trim().startsWith(labelText))
  if (match?.htmlFor) {
    const byFor = container.querySelector<T>(`[id="${CSS.escape(match.htmlFor)}"]`)
    if (byFor) return byFor
  }
  const nested = match?.querySelector<T>('input, textarea')
  if (nested) return nested
  throw new Error(`Could not find input/textarea for label "${labelText}"`)
}

function findButton(container: HTMLElement, text: string): HTMLButtonElement {
  const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
  const match = buttons.find((button) => button.textContent?.trim() === text || button.textContent?.includes(text))
  if (!match) {
    throw new Error(`Could not find button matching "${text}". Found: ${buttons.map((b) => b.textContent?.trim()).join(', ')}`)
  }
  return match
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function integrationRow(container: HTMLElement, id: McpIntegrationInput['id']): HTMLElement {
  const row = container.querySelector<HTMLElement>(`[data-mcp-integration="${id}"]`)
  if (!row) throw new Error(`Missing integration row for ${id}`)
  return row
}

function createMockMcpHub(initialServers: McpHubServerSummary[] = []) {
  let servers = [...initialServers]
  const listeners = new Set<() => void>()

  const keyOf = (id: string, scope?: string, projectPath?: string) =>
    scope === 'project' ? `project:${projectPath ?? ''}:${id}` : `global:${id}`

  const api: NonNullable<ApexApi['mcpHub']> = {
    list: vi.fn(async () => [...servers]),
    connectIntegration: vi.fn(async (input: McpIntegrationInput): Promise<McpHubTestResult> => {
      const server: McpHubServerSummary = {
        id: input.id,
        integration: input.id,
        scope: 'global',
        transport: 'http',
        enabled: true,
        status: 'connected',
        toolCount: 3,
        updatedAt: '2026-04-20T00:00:00.000Z',
        ...(input.id === 'github' ? { readOnly: !input.allowWrites } : {}),
      }
      servers = [...servers.filter((item) => item.scope === 'project' || item.id !== input.id), server]
      return { ok: true, server, tools: [] }
    }),
    upsert: vi.fn(async (input: McpHubServerInput): Promise<McpHubTestResult> => {
      const scope = input.scope ?? 'global'
      const summary: McpHubServerSummary = {
        id: input.id,
        scope,
        ...(input.projectPath ? { projectPath: input.projectPath } : {}),
        transport: input.transport,
        enabled: input.enabled ?? true,
        description: input.description,
        command: input.command,
        args: input.args,
        envKeys: input.env ? Object.keys(input.env) : undefined,
        cwd: input.cwd,
        url: input.url,
        headerKeys: input.headers ? Object.keys(input.headers) : undefined,
        status: 'connected',
        toolCount: 6,
        updatedAt: '2026-04-20T00:00:00.000Z',
      }
      const key = keyOf(summary.id, summary.scope, summary.projectPath)
      const idx = servers.findIndex((item) => keyOf(item.id, item.scope, item.projectPath) === key)
      if (idx === -1) servers = [...servers, summary]
      else servers = servers.map((item, i) => (i === idx ? summary : item))
      return { ok: true, server: summary, tools: [] }
    }),
    remove: vi.fn(async (id: string, target?: { scope?: 'global' | 'project'; projectPath?: string }) => {
      const key = keyOf(id, target?.scope, target?.projectPath)
      servers = servers.filter((item) => keyOf(item.id, item.scope, item.projectPath) !== key)
      return true
    }),
    setEnabled: vi.fn(async (id: string, enabled: boolean, target?: { scope?: 'global' | 'project'; projectPath?: string }) => {
      const key = keyOf(id, target?.scope, target?.projectPath)
      const targetItem = servers.find((item) => keyOf(item.id, item.scope, item.projectPath) === key)!
      const updated: McpHubServerSummary = {
        ...targetItem,
        enabled,
        status: enabled ? 'idle' : 'disabled',
      }
      servers = servers.map((item) => (keyOf(item.id, item.scope, item.projectPath) === key ? updated : item))
      return updated
    }),
    test: vi.fn(async (id: string, target?: { scope?: 'global' | 'project'; projectPath?: string }): Promise<McpHubTestResult> => {
      const key = keyOf(id, target?.scope, target?.projectPath)
      const targetItem = servers.find((item) => keyOf(item.id, item.scope, item.projectPath) === key)!
      const updated: McpHubServerSummary = {
        ...targetItem,
        status: 'connected',
        toolCount: 14,
        lastError: undefined,
      }
      servers = servers.map((item) => (keyOf(item.id, item.scope, item.projectPath) === key ? updated : item))
      return { ok: true, server: updated, tools: [] }
    }),
    search: vi.fn(async () => []),
    onChanged: vi.fn((callback: () => void) => {
      listeners.add(callback)
      return () => {
        listeners.delete(callback)
      }
    }),
  }

  return {
    api,
    setServers(next: McpHubServerSummary[]) {
      servers = [...next]
    },
    emitChanged() {
      for (const listener of listeners) listener()
    },
  }
}

describe('McpHubSection', () => {
  let container: HTMLDivElement
  let root: Root
  const originalApex = (window as unknown as { apex?: ApexApi }).apex

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    if (originalApex === undefined) {
      delete (window as unknown as { apex?: ApexApi }).apex
    } else {
      ;(window as unknown as { apex?: ApexApi }).apex = originalApex
    }
    vi.restoreAllMocks()
  })

  it('renders stdio and http servers with tool count badges, redacted keys, and error state', async () => {
    const mock = createMockMcpHub([
      {
        id: 'github',
        scope: 'global',
        transport: 'stdio',
        enabled: true,
        description: 'GitHub repositories and issues',
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-github'],
        envKeys: ['GITHUB_TOKEN'],
        status: 'connected',
        toolCount: 12,
        updatedAt: '2026-04-20T00:00:00.000Z',
      },
      {
        id: 'linear',
        scope: 'project',
        projectPath: '/workspace/my-repo',
        transport: 'http',
        enabled: true,
        url: 'https://mcp.linear.app/mcp',
        headerKeys: ['Authorization'],
        status: 'error',
        toolCount: 0,
        lastError: 'HTTP 401 Unauthorized',
        updatedAt: '2026-04-20T00:00:00.000Z',
      },
    ])
    ;(window as unknown as { apex?: Partial<ApexApi> }).apex = { mcpHub: mock.api }

    act(() => root.render(<McpHubSection />))
    await flush()

    expect(container.textContent).toContain('MCP Hub')
    const conflict = integrationRow(container, 'github')
    expect(conflict.textContent).toContain('A custom global server uses')
    expect(conflict.textContent).toContain('different ID')
    expect(conflict.querySelector('button')).toBeNull()

    const githubCard = container.querySelector<HTMLElement>('[data-mcp-server-id="github"]')!
    expect(githubCard).toBeTruthy()
    expect(githubCard.textContent).toContain('Global')
    expect(githubCard.textContent).toContain('Stdio')
    expect(githubCard.textContent).toContain('12 tools')
    expect(githubCard.textContent).toContain('npx -y @modelcontextprotocol/server-github')
    expect(githubCard.textContent).toContain('GITHUB_TOKEN')

    const linearCard = container.querySelector<HTMLElement>('[data-mcp-server-id="linear"]')!
    expect(linearCard).toBeTruthy()
    expect(linearCard.textContent).toContain('Project · my-repo')
    expect(linearCard.textContent).toContain('HTTP')
    expect(linearCard.textContent).toContain('0 tools')
    expect(linearCard.textContent).toContain('https://mcp.linear.app/mcp')
    expect(linearCard.textContent).toContain('Authorization')
    expect(linearCard.textContent).toContain('Connection failed')
    expect(linearCard.textContent).not.toContain('HTTP 401 Unauthorized')
  })

  it('adds a stdio server and an http server via the collapsible form', async () => {
    const mock = createMockMcpHub([])
    ;(window as unknown as { apex?: Partial<ApexApi> }).apex = { mcpHub: mock.api }

    act(() => root.render(<McpHubSection />))
    await flush()

    expect(container.textContent).toContain('No custom servers configured')

    // Open form and add a stdio server
    act(() => findButton(container, 'Add server').click())

    act(() => {
      setFieldValue(findFieldByLabel<HTMLInputElement>(container, 'Server ID'), 'filesystem')
      setFieldValue(findFieldByLabel<HTMLInputElement>(container, 'Description'), 'Local project files')
      setFieldValue(findFieldByLabel<HTMLInputElement>(container, 'Command'), 'npx')
      setFieldValue(
        findFieldByLabel<HTMLTextAreaElement>(container, 'Arguments'),
        '-y\n@modelcontextprotocol/server-filesystem\n/workspace',
      )
      setFieldValue(
        findFieldByLabel<HTMLTextAreaElement>(container, 'Environment variables'),
        'NODE_ENV=production\nDEBUG=mcp:*',
      )
      setFieldValue(findFieldByLabel<HTMLInputElement>(container, 'Working directory'), '/workspace')
    })

    act(() => findButton(container, 'Save & test').click())
    await flush()

    expect(mock.api.upsert).toHaveBeenCalledWith({
      id: 'filesystem',
      scope: 'global',
      transport: 'stdio',
      enabled: true,
      description: 'Local project files',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', '/workspace'],
      env: { NODE_ENV: 'production', DEBUG: 'mcp:*' },
      cwd: '/workspace',
    })
    expect(container.textContent).toContain('Connected — 6 tools ready via apex_mcp_search')
    expect(container.querySelector('[data-mcp-server-id="filesystem"]')).toBeTruthy()

    // Open form again and add an HTTP server
    act(() => findButton(container, 'Add server').click())

    // Switch transport segmented control to HTTP
    const httpRadio = Array.from(container.querySelectorAll<HTMLElement>('[role="radio"], button')).find(
      (el) => el.textContent?.trim() === 'HTTP',
    )!
    act(() => httpRadio.click())

    act(() => {
      setFieldValue(findFieldByLabel<HTMLInputElement>(container, 'Server ID'), 'linear')
      setFieldValue(findFieldByLabel<HTMLInputElement>(container, 'Server URL'), 'https://mcp.linear.app/mcp')
      setFieldValue(
        findFieldByLabel<HTMLTextAreaElement>(container, 'Headers'),
        'Authorization: Bearer lin_secret\nX-Workspace: apex',
      )
    })

    act(() => findButton(container, 'Save & test').click())
    await flush()

    expect(mock.api.upsert).toHaveBeenLastCalledWith({
      id: 'linear',
      scope: 'global',
      transport: 'http',
      enabled: true,
      url: 'https://mcp.linear.app/mcp',
      headers: { Authorization: 'Bearer lin_secret', 'X-Workspace': 'apex' },
    })
    expect(container.querySelector('[data-mcp-server-id="linear"]')).toBeTruthy()
  })

  it('prefills the Executor (executor.sh) 1-click preset and saves cleanly', async () => {
    const mock = createMockMcpHub([])
    ;(window as unknown as { apex?: Partial<ApexApi> }).apex = { mcpHub: mock.api }

    act(() => root.render(<McpHubSection />))
    await flush()

    act(() => findButton(container, 'Add Executor (executor.sh)').click())

    expect(findFieldByLabel<HTMLInputElement>(container, 'Server ID').value).toBe('executor')
    expect(findFieldByLabel<HTMLInputElement>(container, 'Server URL').value).toBe('http://localhost:4788/mcp')
    expect(findFieldByLabel<HTMLInputElement>(container, 'Description').value).toBe('Executor code-mode MCP gateway')

    act(() => findButton(container, 'Save & test').click())
    await flush()

    expect(mock.api.upsert).toHaveBeenCalledWith({
      id: 'executor',
      scope: 'global',
      transport: 'http',
      enabled: true,
      description: 'Executor code-mode MCP gateway',
      url: 'http://localhost:4788/mcp',
    })
    expect(container.querySelector('[data-mcp-server-id="executor"]')).toBeTruthy()
  })

  it('keeps project servers separate from global integrations and enables Computer Use', async () => {
    const mock = createMockMcpHub([])
    const enableCua = vi.fn(async () => {})
    ;(window as unknown as { apex?: Partial<ApexApi> }).apex = { mcpHub: mock.api }

    act(() =>
      root.render(
        <McpHubSection
          activeProjectPath="/workspace/pi-desktop"
          computerUseEnabled={false}
          onEnableComputerUse={enableCua}
        />,
      ),
    )
    await flush()

    act(() => findButton(container, 'Enable Computer Use').click())
    await flush()
    expect(enableCua).toHaveBeenCalledOnce()

    expect(container.textContent).toContain('Codex uses native tools first')
    expect(container.textContent).toContain('Antigravity, Claude and Pi use MCP when enabled')
    act(() => findButton(container, 'Add server').click())
    act(() => {
      setFieldValue(findFieldByLabel<HTMLInputElement>(container, 'Server ID'), 'exa')
      setFieldValue(findFieldByLabel<HTMLInputElement>(container, 'Command'), 'npx')
    })

    const projectRadio = Array.from(container.querySelectorAll<HTMLElement>('[role="radio"], button')).find(
      (el) => el.textContent?.trim() === 'Project only',
    )!
    act(() => projectRadio.click())

    act(() => findButton(container, 'Save & test').click())
    await flush()

    expect(mock.api.upsert).toHaveBeenCalledWith({
      id: 'exa',
      scope: 'project',
      projectPath: '/workspace/pi-desktop',
      transport: 'stdio',
      enabled: true,
      command: 'npx',
    })
    const card = container.querySelector<HTMLElement>('[data-mcp-server-id="exa"]')!
    expect(card.textContent).toContain('Project · pi-desktop')
    expect(findButton(integrationRow(container, 'exa'), 'Connect')).toBeTruthy()
  })

  it('keeps a legacy custom computer-use server removable and blocks accidental replacement', async () => {
    const mock = createMockMcpHub([{ id: 'computer-use', scope: 'global', transport: 'stdio', command: 'custom', enabled: true, status: 'idle', toolCount: 0, updatedAt: '2026-04-20T00:00:00.000Z' }])
    ;(window as unknown as { apex?: Partial<ApexApi> }).apex = { mcpHub: mock.api }
    act(() => root.render(<McpHubSection onEnableComputerUse={vi.fn()} />))
    await flush()
    expect(container.textContent).toContain('A custom server uses')
    expect(container.textContent).not.toContain('Enable Computer Use')
    const custom = container.querySelector<HTMLElement>('[data-mcp-server-id="computer-use"]')!
    expect(findButton(custom, 'Disable')).toBeTruthy()
    act(() => findButton(custom, 'Remove').click())
    await flush()
    expect(container.textContent).toContain('Enable Computer Use')
  })

  it('requires a masked Exa key, then manages the integration in one global row', async () => {
    const mock = createMockMcpHub()
    ;(window as unknown as { apex?: Partial<ApexApi> }).apex = { mcpHub: mock.api }
    act(() => root.render(<McpHubSection activeProjectPath="/workspace/repo" />))
    await flush()

    const row = integrationRow(container, 'exa')
    act(() => findButton(row, 'Connect').click())
    const key = findFieldByLabel<HTMLInputElement>(row, 'Exa API key')
    expect(key.type).toBe('password')
    expect(row.querySelectorAll('input, textarea')).toHaveLength(1)
    act(() => setFieldValue(key, '   '))
    act(() => findButton(row, 'Connect & test').click())
    expect(mock.api.connectIntegration).not.toHaveBeenCalled()
    act(() => setFieldValue(key, '  test-exa-secret  '))
    act(() => findButton(row, 'Connect & test').click())
    await flush()
    expect(mock.api.connectIntegration).toHaveBeenCalledWith({ id: 'exa', apiKey: 'test-exa-secret' })
    expect(mock.api.upsert).not.toHaveBeenCalled()
    expect(container.textContent).not.toContain('test-exa-secret')
    expect(container.querySelector('[data-mcp-server-id="exa"]')).toBeNull()
    expect(row.textContent).toContain('3 tools')

    act(() => findButton(row, 'Test').click())
    await flush()
    expect(mock.api.test).toHaveBeenCalledWith('exa', { scope: 'global', projectPath: undefined })
    expect(row.textContent).toContain('14 tools')
    act(() => findButton(row, 'Disable').click())
    await flush()
    expect(row.textContent).toContain('Disabled')
    act(() => findButton(row, 'Enable').click())
    await flush()
    expect(mock.api.setEnabled).toHaveBeenLastCalledWith('exa', true, { scope: 'global', projectPath: undefined })
    act(() => findButton(row, 'Replace').click())
    const replacement = findFieldByLabel<HTMLInputElement>(row, 'Exa API key')
    expect(replacement.value).toBe('')
    act(() => setFieldValue(replacement, 'replacement-key'))
    act(() => findButton(row, 'Replace & test').click())
    await flush()
    expect(mock.api.connectIntegration).toHaveBeenLastCalledWith({ id: 'exa', apiKey: 'replacement-key' })
    act(() => findButton(row, 'Disconnect').click())
    await flush()
    expect(mock.api.remove).toHaveBeenCalledWith('exa', { scope: 'global', projectPath: undefined })
    expect(findButton(row, 'Connect')).toBeTruthy()
  })

  it('allows keyless Context7 and keeps IPC failures and invalid headers out of feedback', async () => {
    const mock = createMockMcpHub()
    ;(window as unknown as { apex?: Partial<ApexApi> }).apex = { mcpHub: mock.api }
    act(() => root.render(<McpHubSection />))
    await flush()
    const row = integrationRow(container, 'context7')
    act(() => findButton(row, 'Connect').click())
    expect(findFieldByLabel<HTMLInputElement>(row, 'Context7 API key').type).toBe('password')
    act(() => findButton(row, 'Connect & test').click())
    await flush()
    expect(mock.api.connectIntegration).toHaveBeenCalledWith({ id: 'context7' })
    vi.mocked(mock.api.connectIntegration!).mockRejectedValueOnce(new Error('Forbidden: test-context7-secret'))
    act(() => findButton(row, 'Replace').click())
    act(() => setFieldValue(findFieldByLabel<HTMLInputElement>(row, 'Context7 API key'), 'test-context7-secret'))
    act(() => findButton(row, 'Replace & test').click())
    await flush()
    expect(mock.api.connectIntegration).toHaveBeenLastCalledWith({ id: 'context7', apiKey: 'test-context7-secret' })
    expect(container.textContent).toContain('Could not connect')
    expect(container.textContent).not.toContain('test-context7-secret')
    expect(buildMcpHubServerInput({ ...EMPTY_DRAFT, id: 'other', transport: 'http', url: 'https://example.com', headersText: 'private-header' }).error).not.toContain('private-header')
  })

  it('starts GitHub device sign-in without a token and requires explicit write access for a masked PAT', async () => {
    const mock = createMockMcpHub()
    ;(window as unknown as { apex?: Partial<ApexApi> }).apex = { mcpHub: mock.api }
    act(() => root.render(<McpHubSection />))
    await flush()
    const row = integrationRow(container, 'github')
    act(() => findButton(row, 'Connect').click())
    expect(row.querySelector('input[type="password"]')).toBeNull()
    expect(row.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(false)
    act(() => findButton(row, 'Sign in with GitHub').click())
    await flush()
    expect(mock.api.connectIntegration).toHaveBeenCalledWith({ id: 'github', allowWrites: false })
    expect(row.textContent).toContain('Read-only')
    act(() => findButton(row, 'Replace').click())
    act(() => findButton(row, 'Use a personal access token').click())
    const token = findFieldByLabel<HTMLInputElement>(row, 'Personal access token')
    expect(token.type).toBe('password')
    act(() => findButton(row, 'Replace & test').click())
    expect(mock.api.connectIntegration).toHaveBeenCalledTimes(1)
    act(() => setFieldValue(token, 'github-test-pat'))
    act(() => row.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
    act(() => findButton(row, 'Replace & test').click())
    await flush()
    expect(mock.api.connectIntegration).toHaveBeenLastCalledWith({ id: 'github', token: 'github-test-pat', allowWrites: true })
    expect(row.textContent).toContain('Writes allowed')
    expect(container.textContent).not.toContain('github-test-pat')
    act(() => findButton(row, 'Replace').click())
    expect(row.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(false)
    expect(row.querySelector('input[type="password"]')).toBeNull()
  })

  it('offers the PAT fallback when device sign-in is unavailable without echoing IPC details', async () => {
    const mock = createMockMcpHub()
    vi.mocked(mock.api.connectIntegration!).mockRejectedValueOnce(new Error('No OAuth client ID. Use a personal access token. private-debug-data'))
    ;(window as unknown as { apex?: Partial<ApexApi> }).apex = { mcpHub: mock.api }
    act(() => root.render(<McpHubSection />))
    await flush()
    const row = integrationRow(container, 'github')
    act(() => findButton(row, 'Connect').click())
    act(() => findButton(row, 'Sign in with GitHub').click())
    await flush()
    expect(container.textContent).toContain('Use a personal access token instead')
    expect(container.textContent).not.toContain('private-debug-data')
  })

  it('supports Test, Enable/Disable, Remove, and live updates via onChanged', async () => {
    const mock = createMockMcpHub([
      {
        id: 'github',
        scope: 'global',
        transport: 'stdio',
        enabled: true,
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-github'],
        status: 'idle',
        toolCount: 0,
        cachedToolCount: 9,
        updatedAt: '2026-04-20T00:00:00.000Z',
      },
    ])
    ;(window as unknown as { apex?: Partial<ApexApi> }).apex = { mcpHub: mock.api }

    act(() => root.render(<McpHubSection />))
    await flush()

    // Test server
    const card = container.querySelector<HTMLElement>('[data-mcp-server-id="github"]')!
    expect(card.textContent).toContain('On demand')
    expect(card.textContent).toContain('9 tools cached')
    act(() => findButton(card, 'Test').click())
    await flush()
    expect(mock.api.test).toHaveBeenCalledWith('github', { scope: 'global', projectPath: undefined })
    expect(container.textContent).toContain('Connected — 14 tools ready via apex_mcp_search')

    // Disable then enable
    act(() => findButton(card, 'Disable').click())
    await flush()
    expect(mock.api.setEnabled).toHaveBeenCalledWith('github', false, { scope: 'global', projectPath: undefined })
    expect(findButton(card, 'Enable')).toBeTruthy()

    act(() => findButton(card, 'Enable').click())
    await flush()
    expect(mock.api.setEnabled).toHaveBeenCalledWith('github', true, { scope: 'global', projectPath: undefined })

    // Simulate live addition from chat ("add mcp server ...") via onChanged
    mock.setServers([
      ...(await mock.api.list()),
      {
        id: 'notion',
        scope: 'global',
        transport: 'http',
        enabled: true,
        url: 'https://mcp.notion.com/mcp',
        status: 'connected',
        toolCount: 8,
        updatedAt: '2026-04-20T00:01:00.000Z',
      },
    ])
    act(() => mock.emitChanged())
    await flush()
    expect(container.querySelector('[data-mcp-server-id="notion"]')).toBeTruthy()
    expect(container.textContent).toContain('8 tools')

    // Remove server
    const githubCard = container.querySelector<HTMLElement>('[data-mcp-server-id="github"]')!
    act(() => findButton(githubCard, 'Remove').click())
    await flush()
    expect(mock.api.remove).toHaveBeenCalledWith('github', { scope: 'global', projectPath: undefined })
    expect(container.querySelector('[data-mcp-server-id="github"]')).toBeNull()
  })

  it('mounts cleanly inside AgentSettings with and without window.apex.mcpHub', async () => {
    const settings = {
      runtimePaths: { pi: '', native: '' },
      showReasoningSummaries: true,
      showToolCalls: true,
      messageEnterAction: 'queue',
    } as unknown as AppSettings
    const meta = {
      platform: 'darwin',
      harnesses: {
        pi: { path: '/usr/local/bin/pi', version: '1.0.0' },
        native: { path: '/usr/local/bin/codex', version: '1.0.0' },
      },
    } as unknown as AppMeta

    // Without window.apex.mcpHub: renders cleanly with no errors
    delete (window as unknown as { apex?: ApexApi }).apex
    act(() =>
      root.render(
        <AgentSettings settings={settings} meta={meta} onUpdate={vi.fn()} onRefreshHarnesses={vi.fn(async () => {})} />,
      ),
    )
    expect(container.textContent).toContain('Runtime')
    expect(container.querySelector('[aria-label="MCP Hub"]')).toBeNull()

    // A generic MCP toggle would leave the persisted setting enabled across restarts.
    const mock = createMockMcpHub([{
      id: 'computer-use', managedComputerUse: true, scope: 'global', enabled: true, transport: 'stdio', status: 'connected', toolCount: 5, updatedAt: '2026-04-20T00:00:00.000Z',
    }])
    const onUpdate = vi.fn(async () => { mock.setServers([]) })
    ;(window as unknown as { apex?: Partial<ApexApi> }).apex = { mcpHub: mock.api }
    act(() =>
      root.render(
        <AgentSettings settings={{ ...settings, computerUseEnabled: true }} meta={meta} onUpdate={onUpdate} onRefreshHarnesses={vi.fn(async () => {})} />,
      ),
    )
    await flush()
    expect(container.querySelector('[aria-label="MCP Hub"]')).toBeTruthy()
    expect(container.querySelectorAll('[data-mcp-server-id="computer-use"]')).toHaveLength(1)
    expect(container.textContent).not.toContain('Enable Computer Use')
    act(() => findButton(container, 'Disable Computer Use').click())
    await flush()
    expect(onUpdate).toHaveBeenCalledWith({ computerUseEnabled: false })
    expect(mock.api.setEnabled).not.toHaveBeenCalled()
    expect(mock.api.remove).not.toHaveBeenCalled()
  })

  it('rejects reserved and invalid server IDs in buildMcpHubServerInput', () => {
    expect(buildMcpHubServerInput({ ...EMPTY_DRAFT, id: '__proto__', command: 'npx' }).error).toBeTruthy()
    expect(buildMcpHubServerInput({ ...EMPTY_DRAFT, id: 'constructor', command: 'npx' }).error).toBeTruthy()
    expect(buildMcpHubServerInput({ ...EMPTY_DRAFT, id: 'prototype', command: 'npx' }).error).toBeTruthy()
    expect(buildMcpHubServerInput({ ...EMPTY_DRAFT, id: '-bad', command: 'npx' }).error).toBeTruthy()
    expect(buildMcpHubServerInput({ ...EMPTY_DRAFT, id: 'a'.repeat(65), command: 'npx' }).error).toBeTruthy()
    expect(buildMcpHubServerInput({ ...EMPTY_DRAFT, id: 'valid_1.0-mcp', command: 'npx' }).input?.id).toBe('valid_1.0-mcp')
  })

  it('clears list error on background recovery, resets scope filter when last project server is removed, and calls syncComputerUse', async () => {
    const mock = createMockMcpHub([
      {
        id: 'global-one',
        scope: 'global',
        transport: 'http',
        enabled: true,
        url: 'https://example.com/mcp',
        status: 'connected',
        toolCount: 2,
        updatedAt: '2026-04-20T00:00:00.000Z',
      },
      {
        id: 'proj-one',
        scope: 'project',
        projectPath: '/workspace/alpha',
        transport: 'http',
        enabled: true,
        url: 'https://example.com/proj',
        status: 'connected',
        toolCount: 1,
        updatedAt: '2026-04-20T00:00:00.000Z',
      },
    ])
    const listMock = mock.api.list as ReturnType<typeof vi.fn>
    listMock.mockRejectedValueOnce(new Error('Temporary IPC failure'))
    const syncComputerUse = vi.fn(async (): Promise<McpHubTestResult> => ({
      ok: true,
      server: {
        id: 'computer-use',
        managedComputerUse: true,
        scope: 'global',
        transport: 'stdio',
        enabled: true,
        command: 'npx',
        status: 'connected',
        toolCount: 5,
        updatedAt: '2026-04-20T00:00:00.000Z',
      },
      tools: [],
    }))
    ;(window as unknown as { apex?: Partial<ApexApi> }).apex = {
      mcpHub: { ...mock.api, syncComputerUse } as ApexApi['mcpHub'],
    }

    const enableCua = vi.fn(async () => undefined)
    act(() =>
      root.render(
        <McpHubSection
          computerUseEnabled={true}
          onEnableComputerUse={enableCua}
        />,
      ),
    )
    await flush()

    expect(container.textContent).toContain('Could not load MCP Hub servers')
    expect(container.textContent).not.toContain('Temporary IPC failure')

    // Background recovery via onChanged clears the error banner
    act(() => mock.emitChanged())
    await flush()
    expect(container.textContent).not.toContain('Could not load MCP Hub servers')

    // Project scope badge has full projectPath tooltip
    const projCard = container.querySelector<HTMLElement>('[data-mcp-server-id="proj-one"]')!
    expect(projCard.querySelector('[title="/workspace/alpha"]')).not.toBeNull()

    // Filter to Project, then remove the last project server -> scopeFilter resets to 'all' and global server stays visible
    const projectTab = Array.from(container.querySelectorAll<HTMLElement>('[role="radio"], button')).find((el) =>
      el.textContent?.startsWith('Project ('),
    )!
    act(() => projectTab.click())
    expect(container.querySelector('[data-mcp-server-id="global-one"]')).toBeNull()

    act(() => findButton(container.querySelector<HTMLElement>('[data-mcp-server-id="proj-one"]')!, 'Remove').click())
    await flush()
    expect(container.querySelector('[data-mcp-server-id="global-one"]')).not.toBeNull()

    // Repair the registration without toggling the persisted setting.
    act(() => findButton(container, 'Repair MCP').click())
    await flush()
    expect(syncComputerUse).toHaveBeenCalledOnce()
    expect(container.querySelector('[data-mcp-server-id="computer-use"]')).not.toBeNull()
  })
})

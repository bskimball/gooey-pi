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

function createMockMcpHub(initialServers: McpHubServerSummary[] = []) {
  let servers = [...initialServers]
  const listeners = new Set<() => void>()

  const keyOf = (id: string, scope?: string, projectPath?: string) =>
    scope === 'project' ? `project:${projectPath ?? ''}:${id}` : `global:${id}`

  const api: NonNullable<ApexApi['mcpHub']> = {
    list: vi.fn(async () => [...servers]),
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
    expect(container.textContent).toContain('add mcp server')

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
    expect(linearCard.textContent).toContain('HTTP 401 Unauthorized')
  })

  it('adds a stdio server and an http server via the collapsible form', async () => {
    const mock = createMockMcpHub([])
    ;(window as unknown as { apex?: Partial<ApexApi> }).apex = { mcpHub: mock.api }

    act(() => root.render(<McpHubSection />))
    await flush()

    expect(container.textContent).toContain('No MCP servers configured')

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

  it('prefills Exa Search preset, supports project-only scope, and enables Computer Use', async () => {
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

    act(() => findButton(container, 'Add Exa Search').click())
    expect(findFieldByLabel<HTMLInputElement>(container, 'Server ID').value).toBe('exa')
    expect(findFieldByLabel<HTMLInputElement>(container, 'Server URL').value).toBe('https://mcp.exa.ai/mcp')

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
      transport: 'http',
      enabled: true,
      description: 'Exa AI web search & code context',
      url: 'https://mcp.exa.ai/mcp',
    })
    const card = container.querySelector<HTMLElement>('[data-mcp-server-id="exa"]')!
    expect(card.textContent).toContain('Project · pi-desktop')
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
        updatedAt: '2026-04-20T00:00:00.000Z',
      },
    ])
    ;(window as unknown as { apex?: Partial<ApexApi> }).apex = { mcpHub: mock.api }

    act(() => root.render(<McpHubSection />))
    await flush()

    // Test server
    const card = container.querySelector<HTMLElement>('[data-mcp-server-id="github"]')!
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

    // With window.apex.mcpHub: renders McpHubSection
    const mock = createMockMcpHub([])
    ;(window as unknown as { apex?: Partial<ApexApi> }).apex = { mcpHub: mock.api }
    act(() =>
      root.render(
        <AgentSettings settings={settings} meta={meta} onUpdate={vi.fn()} onRefreshHarnesses={vi.fn(async () => {})} />,
      ),
    )
    await flush()
    expect(container.querySelector('[aria-label="MCP Hub"]')).toBeTruthy()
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

    expect(container.textContent).toContain('Temporary IPC failure')

    // Background recovery via onChanged clears the error banner
    act(() => mock.emitChanged())
    await flush()
    expect(container.textContent).not.toContain('Temporary IPC failure')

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

    // Enable Computer Use calls syncComputerUse even when computerUseEnabled was already true
    act(() => findButton(container, 'Enable Computer Use').click())
    await flush()
    expect(syncComputerUse).toHaveBeenCalledOnce()
    expect(container.querySelector('[data-mcp-server-id="computer-use"]')).not.toBeNull()
  })
})

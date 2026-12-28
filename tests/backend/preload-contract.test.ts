import { beforeEach, describe, expect, it, vi } from 'vitest'

const electronMocks = vi.hoisted(() => ({
  api: undefined as unknown,
  webUtils: { getPathForFile: vi.fn(() => '/repo/file.ts') },
  contextBridge: {
    exposeInMainWorld: vi.fn((_name: string, api: unknown) => {
      electronMocks.api = api
    }),
  },
  ipcRenderer: {
    invoke: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn(),
    send: vi.fn(),
  },
}))

vi.mock('electron', () => ({
  webUtils: electronMocks.webUtils,
  contextBridge: electronMocks.contextBridge,
  ipcRenderer: electronMocks.ipcRenderer,
}))

await import('../../apps/desktop/electron/preload/index')

type BridgeApi = Record<string, Record<string, (...args: unknown[]) => unknown>>

const INVOKE_CASES: Array<[domain: string, method: string, channel: string, args: unknown[]]> = [
  ['secrets', 'check1Password', 'secrets:check-1password', []],
  ['secrets', 'storeEphemeral', 'secrets:store-ephemeral', ['test', 'value']],
  ['secrets', 'resolveOpReference', 'secrets:resolve-op-reference', ['op://vault/item/field']],
  ['secrets', 'deleteEphemeral', 'secrets:delete-ephemeral', ['id']],
  ['agentProfiles', 'list', 'agent-profiles:list', []],
  ['agentProfiles', 'save', 'agent-profiles:save', [{ id: 'demo', name: 'Demo' }]],
  ['agentProfiles', 'remove', 'agent-profiles:remove', ['demo']],
  ['customAcp', 'list', 'custom-acp:list', []],
  ['customAcp', 'save', 'custom-acp:save', [{ id: 'demo' }]],
  ['customAcp', 'remove', 'custom-acp:remove', ['demo']],
  ['customAcp', 'test', 'custom-acp:test', ['demo']],
  ['app', 'getMeta', 'app:get-meta', []],
  ['app', 'refreshHarnesses', 'app:refresh-harnesses', []],
  ['app', 'openExternal', 'app:open-external', ['https://example.com']],
  ['app', 'revealPath', 'app:reveal-path', ['/repo/file']],
  ['app', 'openInVsCode', 'app:open-in-vscode', ['/repo']],
  ['app', 'openInVsCode', 'app:open-in-vscode', ['/repo/file.ts', 42]],
  ['app', 'resolveBrowserSource', 'app:resolve-browser-source', ['/repo', { kind: 'explicit', path: 'src/Button.tsx', line: 2 }]],
  ['app', 'readWorkspaceImage', 'app:read-workspace-image', ['/repo', 'design.png']],
  ['app', 'popupMenu', 'app:popup-menu', ['file', 10, 20]],
  ['app', 'setTitleBarTheme', 'app:set-title-bar-theme', ['dark']],
  ['app', 'prepareInspectorWindow', 'app:prepare-inspector-window', []],
  ['updates', 'getState', 'updates:get-state', []],
  ['updates', 'check', 'updates:check', []],
  ['updates', 'downloadAndInstall', 'updates:download-and-install', []],
  ['projects', 'list', 'projects:list', ['omp']],
  ['projects', 'watchFiles', 'projects:watch-files', [['/repo'], 'pi']],
  ['projects', 'unwatchFiles', 'projects:unwatch-files', []],
  ['projects', 'duplicatePath', 'projects:duplicate-path', ['/repo', 'file.ts', 'native']],
  ['projects', 'listFiles', 'projects:list-files', ['/repo', 'omp']],
  ['app', 'openInVsCode', 'app:open-in-vscode', ['/repo/file.ts', 42, 7]],
  ['editorTools', 'format', 'editor-tools:format', ['/repo', 'file.ts', 'const x=1', 'native']],
  ['editorTools', 'diagnostics', 'editor-tools:diagnostics', ['/repo', 'file.ts', 'pi']],
  ['editorBridge', 'getState', 'editor-bridge:state', ['/repo']],
  ['composerAutocomplete', 'warm', 'composer-autocomplete:warm', [{ cwd: '/repo', engine: 'codex-app-server' }]],
  ['composerAutocomplete', 'complete', 'composer-autocomplete:complete', [{
    requestId: 'a', cwd: '/repo', draft: 'Please check', engine: 'antigravity-acp',
  }]],
  ['composerAutocomplete', 'cancel', 'composer-autocomplete:cancel', ['a']],
  ['editorAutocomplete', 'warm', 'editor-autocomplete:warm', [{ cwd: '/repo', engine: 'codex-app-server' }]],
  ['editorAutocomplete', 'complete', 'editor-autocomplete:complete', [{
    requestId: 'a', cwd: '/repo', path: 'file.ts', language: 'typescript', prefix: 'let ', suffix: '', engine: 'codex-app-server',
  }]],
  ['editorAutocomplete', 'cancel', 'editor-autocomplete:cancel', ['a']],
  ['projects', 'writeTextFile', 'projects:write-text-file', ['/repo', 'src/file.ts', 'updated', 'revision', 'omp']],
  ['projects', 'createFile', 'projects:create-file', ['/repo', 'src/new.ts', 'content', 'omp']],
  ['projects', 'createDirectory', 'projects:create-directory', ['/repo', 'src/utils', 'omp']],
  ['projects', 'renamePath', 'projects:rename-path', ['/repo', 'src/old.ts', 'src/new.ts', 'omp']],
  ['projects', 'deletePath', 'projects:delete-path', ['/repo', 'src/old.ts', 'omp']],
  ['projects', 'readTextFile', 'projects:read-text-file', ['/repo', 'src/file.ts', 'omp']],
  ['projects', 'readTextFile', 'projects:read-text-file', ['/repo', 'src/file.ts', 'omp', { maxBytes: 2097152 }]],
  ['projects', 'listCheckouts', 'projects:list-checkouts', ['project-id', 'omp']],
  ['projects', 'executeCheckout', 'projects:execute-checkout', ['project-id', { strategy: 'branch', operation: 'switch', branch: 'feature' }, 'omp']],
  ['projects', 'addFolder', 'projects:add-folder', ['project-id', 'pi']],
  ['projects', 'removeFolder', 'projects:remove-folder', ['project-id', '/repo', 'native']],
  ['projects', 'importCodeWorkspace', 'projects:import-code-workspace', ['pi']],
  ['projects', 'listRepositories', 'projects:list-repositories', ['project-id', 'pi']],
  ['projects', 'add', 'projects:add', ['omp']],
  ['projects', 'grantInferred', 'projects:grant-inferred', ['/repo', 'omp']],
  ['projects', 'remove', 'projects:remove', ['project-id', 'omp']],
  ['projects', 'touch', 'projects:touch', ['project-id', 'omp']],
  ['projects', 'setPinned', 'projects:pin', ['project-id', true, 'omp']],
  ['projects', 'updateScripts', 'projects:update-scripts', ['project-id', { setup: 'npm install', run: 'npm run dev' }, 'omp']],
  ['projects', 'markSetupStarted', 'projects:mark-setup-started', ['project-id', 'npm install', 'omp']],
  ['projects', 'finishSetup', 'projects:finish-setup', ['project-id', 'npm install', 0, 'omp']],
  ['coordinator', 'open', 'coordinator:open', []],
  ['coordinator', 'open', 'coordinator:open', ['space-id']],
  ['spaces', 'list', 'spaces:list', []],
  ['spaces', 'create', 'spaces:create', [{ name: 'Design', objective: 'Improve chat', projectId: 'project' }]],
  ['spaces', 'update', 'spaces:update', ['space-id', { objective: 'Updated brief' }]],
  ['coordinator', 'close', 'coordinator:close', ['attachment-id']],
  ['coordinator', 'reset', 'coordinator:reset', []],
  ['coordinator', 'reset', 'coordinator:reset', ['space-id']],
  ['specialists', 'cancelNativeTask', 'specialists:cancel-native-task', [{ taskId: 'ntask_1', parentSessionFile: 'native://codex/1' }]],
  ['specialists', 'refreshNativeTask', 'specialists:refresh-native-task', [{ taskId: 'ntask_1', parentSessionFile: 'native://codex/1' }]],
  ['specialists', 'retryNativeTask', 'specialists:retry-native-task', [{ taskId: 'ntask_1', parentSessionFile: 'native://codex/1', modelOverride: 'codex/model' }]],
  ['boards', 'list', 'boards:list', [{ scope: 'global' }]],
  ['boards', 'get', 'boards:get', ['board']],
  ['boards', 'ensure', 'boards:ensure', [{ scope: 'session', scopeKey: 'thread' }]],
  ['boards', 'post', 'boards:post', [{ boardId: 'board', kind: 'task', title: 'Review' }]],
  ['boards', 'update', 'boards:update', [{ itemId: 'item', status: 'done' }]],
  ['boards', 'removeItem', 'boards:remove-item', ['item']],
  ['specialists', 'list', 'specialists:list', ['/session.jsonl']],
  ['specialists', 'track', 'specialists:track', [['/a.jsonl', '/b.jsonl']]],
  ['specialists', 'watchWorkers', 'specialists:watch-workers', [['/worker.jsonl']]],
  ['sessions', 'create', 'sessions:create', ['/repo', 'pi']],
  ['sessions', 'list', 'sessions:list', ['/repo', true, 'omp', true]],
  ['sessions', 'read', 'sessions:read', ['/session.jsonl']],
  ['sessions', 'reviewFinish', 'sessions:finish-review', ['runtime', '/session.jsonl']],
  ['sessions', 'finishTask', 'sessions:finish-confirm', ['runtime', '/session.jsonl', 'token', 'finish']],
  ['sessions', 'listFinishedTasks', 'sessions:finished-list', []],
  ['sessions', 'createSideConversation', 'sessions:side-create', ['/parent.jsonl', { excerpt: 'context' }]],
  ['sessions', 'listSideConversations', 'sessions:side-list', ['/parent.jsonl']],
  ['sessions', 'getSideConversation', 'sessions:side-get', ['/side.jsonl']],
  ['sessions', 'prepareSideReturn', 'sessions:side-prepare-return', ['runtime', '/side.jsonl', 'selected']],
  ['sessions', 'previewRewind', 'sessions:preview-rewind', ['runtime', '/session.jsonl', 'entry']],
  ['sessions', 'rewind', 'sessions:rewind', ['runtime', '/session.jsonl', 'token', { restoreFiles: false }]],
  ['sessions', 'listRunReceipts', 'sessions:run-receipts', ['/session.jsonl']],
  ['sessions', 'readRunFile', 'sessions:run-file', ['/session.jsonl', 'user-entry', 'src/file.ts']],
  ['sessions', 'followUp', 'sessions:follow-up', ['/session.jsonl', 'next', 'queue']],
  ['sessions', 'rename', 'sessions:rename', ['/session.jsonl', 'Title']],
  ['sessions', 'archive', 'sessions:archive', ['/session.jsonl', true]],
  ['sessions', 'runtimeOwners', 'sessions:runtime-owners', []],
  ['runtime', 'effectiveConfig', 'runtime:effective-config', ['/repo']],
  ['agent', 'start', 'agent:start', [{ cwd: '/repo' }]],
  ['agent', 'command', 'agent:command', ['runtime', { type: 'abort' }]],
  ['agent', 'stop', 'agent:stop', ['runtime']],
  ['agent', 'list', 'agent:list', []],
  ['providers', 'catalog', 'providers:catalog', [true, 'pi']],
  ['providers', 'setEnabled', 'providers:set-enabled', ['openai', false, 'pi']],
  ['providers', 'setDisabled', 'providers:set-disabled', [['openai'], 'pi']],
  ['providers', 'setModelEnabled', 'providers:set-model-enabled', ['openai/model', true, 'pi']],
  ['voice', 'credentialStatus', 'voice:credential-status', []],
  ['voice', 'saveApiKey', 'voice:save-api-key', ['openai', 'secret']],
  ['voice', 'deleteApiKey', 'voice:delete-api-key', ['openai']],
  ['voice', 'createRealtimeCall', 'voice:create-realtime-call', [{ mode: 'transcription', sdp: 'sdp' }]],
  ['voice', 'transcribe', 'voice:transcribe', [{ provider: 'openai', audioBase64: 'audio' }]],
  ['voice', 'testSelfHosted', 'voice:test-self-hosted', [{ url: 'https://voice.example' }]],
  ['voice', 'executeTool', 'voice:execute-tool', [{ name: 'list_projects', arguments: {} }, 'omp']],
  ['pets', 'list', 'pets:list', []],
  ['pets', 'sprite', 'pets:sprite', ['gooey-pi']],
  ['terminal', 'create', 'terminal:create', [{ cwd: '/repo' }]],
  ['terminal', 'bindSession', 'terminal:bind-session', ['terminal', '/session.jsonl']],
  ['terminal', 'kill', 'terminal:kill', ['terminal']],
  ['backgroundJobs', 'list', 'background-jobs:list', []],
  ['backgroundJobs', 'stop', 'background-jobs:stop', ['job:key']],
  ['backgroundJobs', 'dismiss', 'background-jobs:dismiss', ['job:key']],
  ['taskWorkflow', 'cleanupWorktree', 'taskWorkflow:cleanup-worktree', ['runtime', '/session.jsonl', 'token', 'remove-worktree', { deleteBranch: true }]],
  ['git', 'push', 'git:push', ['/repo', { setUpstream: true }]],
  ['git', 'commits', 'git:commits', ['/repo', 25]],
  ['git', 'branchDiff', 'git:branch-diff', ['/repo', 'file.ts']],
  ['git', 'commitDiff', 'git:commit-diff', ['/repo', '1234567', 'file.ts']],
  ['git', 'prStatus', 'git:pr-status', ['/repo']],
  ['git', 'createPr', 'git:create-pr', ['/repo', { title: 'Review' }]],
  ['git', 'status', 'git:status', ['/repo']],
  ['git', 'diff', 'git:diff', ['/repo', 'file.ts', true]],
  ['git', 'stage', 'git:stage', ['/repo', ['file.ts']]],
  ['git', 'unstage', 'git:unstage', ['/repo', ['file.ts']]],
  ['git', 'restore', 'git:restore', ['/repo', ['file.ts']]],
  ['git', 'commit', 'git:commit', ['/repo', 'message']],
  ['plugins', 'list', 'plugins:list', ['/repo', 'omp']],
  ['plugins', 'install', 'plugins:install', ['npm:example', 'omp']],
  ['plugins', 'installExtension', 'plugins:install-extension', [{ source: '/extension.ts', scope: 'user' }, 'omp']],
  ['plugins', 'setMcpSupport', 'plugins:set-mcp-support', [true, 'pi']],
  ['plugins', 'connectMcp', 'plugins:connect-mcp', [{ name: 'docs' }, 'omp']],
  ['plugins', 'setMcpEnabled', 'plugins:set-mcp-enabled', [{ name: 'docs', enabled: true }, 'omp']],
  ['plugins', 'mutateCapability', 'plugins:mutate-capability', [{ kind: 'mcp', action: 'remove' }, 'omp']],
  ['settings', 'get', 'settings:get', []],
  ['settings', 'update', 'settings:update', [{ theme: 'dark' }]],
  ['settings', 'resetBrowserData', 'settings:reset-browser-data', []],
  ['browser', 'getExtensionStatus', 'browser:extension-status', []],
  ['browser', 'setActiveSession', 'browser:set-active-session', ['/session.jsonl']],
  ['browser', 'setTabPaused', 'browser:set-tab-paused', ['/session.jsonl', 'tab', true]],
  ['browser', 'setTabPicking', 'browser:set-tab-picking', ['/session.jsonl', 'tab', true]],
  ['browser', 'popOutTab', 'browser:pop-out-tab', ['/session.jsonl', 'tab']],
  ['browser', 'focusExtensionTab', 'browser:focus-extension-tab', ['/session.jsonl', 'tab']],
  ['browser', 'captureSelection', 'browser:capture-selection', ['/session.jsonl', 'tab', 'https://example.com', '#selected']],
  ['browser', 'revealSelection', 'browser:reveal-selection', ['/session.jsonl', 'tab', 'https://example.com', '#selected']],
  ['browser', 'clearSelection', 'browser:clear-selection', ['/session.jsonl', 'tab']],
  ['browser', 'clearSelection', 'browser:clear-selection', ['/session.jsonl', 'tab', 'capture-1']],
  ['browser', 'state', 'browser:state', []],
  ['browser', 'attachTab', 'browser:attach-tab', ['tab', 7]],
  ['browser', 'selectTab', 'browser:select-tab', ['tab']],
  ['browser', 'closeTab', 'browser:close-tab', ['tab']],
  ['browser', 'setPreviewContext', 'browser:set-preview-context', [7, '/session.jsonl']],
  ['browser', 'navigateTab', 'browser:navigate-tab', ['tab', 'navigate', 'https://example.com']],
  ['schedules', 'list', 'schedules:list', ['omp']],
  ['schedules', 'preview', 'schedules:preview', [{ kind: 'once', at: '2026-08-26T00:00:00Z' }, 3]],
  ['schedules', 'create', 'schedules:create', [{ prompt: 'work' }, 'omp']],
  ['schedules', 'update', 'schedules:update', ['schedule', { title: 'Updated' }]],
  ['schedules', 'pause', 'schedules:pause', ['schedule']],
  ['schedules', 'resume', 'schedules:resume', ['schedule']],
  ['schedules', 'delete', 'schedules:delete', ['schedule']],
  ['schedules', 'runNow', 'schedules:run-now', ['schedule']],
]

const SUBSCRIPTION_CASES: Array<[domain: string, method: string, channel: string]> = [
  ['updates', 'onChanged', 'updates:changed'],
  ['projects', 'onFilesChanged', 'projects:files-changed'],
  ['sessions', 'onChanged', 'sessions:changed'],
  ['editorBridge', 'onStateChanged', 'editor-bridge:state'],
  ['editorBridge', 'onAsk', 'editor-bridge:ask'],
  ['agent', 'onEvent', 'agent:event'],
  ['terminal', 'onData', 'terminal:data'],
  ['terminal', 'onExit', 'terminal:exit'],
  ['backgroundJobs', 'onEvent', 'background-jobs:event'],
  ['browser', 'onExtensionStatusChanged', 'browser:extension-status-changed'],
  ['browser', 'onChanged', 'browser:changed'],
  ['browser', 'onPointer', 'browser:pointer'],
  ['browser', 'onActivity', 'browser:activity'],
  ['schedules', 'onChanged', 'schedules:changed'],
  ['specialists', 'onChanged', 'specialists:changed'],
  ['specialists', 'onWorkerChanged', 'specialists:worker-changed'],
]

describe('preload bridge contract', () => {
  it('resolves native file paths and rejects non-File input', () => {
    const api = electronMocks.api as BridgeApi
    const file = new File(['content'], 'file.ts')
    expect(api.app.pathForFile(file)).toBe('/repo/file.ts')
    expect(electronMocks.webUtils.getPathForFile).toHaveBeenCalledWith(file)
    expect(() => api.app.pathForFile({ name: 'fake.ts' })).toThrow('file must be a File')
    expect(electronMocks.webUtils.getPathForFile).toHaveBeenCalledTimes(1)
  })

  beforeEach(() => {
    electronMocks.ipcRenderer.invoke.mockReset()
    electronMocks.ipcRenderer.invoke.mockResolvedValue(undefined)
    electronMocks.ipcRenderer.on.mockReset()
    electronMocks.ipcRenderer.removeListener.mockReset()
    electronMocks.ipcRenderer.send.mockReset()
  })

  it('exposes the main-process Settings signal with a removable listener', () => {
    const api = electronMocks.api as {
      app: { onOpenSettings(callback: () => void): () => void }
    }
    expect(() => (api.app.onOpenSettings as unknown as (callback: unknown) => unknown)(undefined)).toThrow('callback must be a function')
    const callback = vi.fn()
    const unsubscribe = api.app.onOpenSettings(callback)
    const listener = electronMocks.ipcRenderer.on.mock.calls[0]?.[1] as (() => void) | undefined

    expect(electronMocks.ipcRenderer.on).toHaveBeenCalledWith('app:open-settings', expect.any(Function))
    listener?.()
    expect(callback).toHaveBeenCalledOnce()
    unsubscribe()
    expect(electronMocks.ipcRenderer.removeListener).toHaveBeenCalledWith('app:open-settings', listener)
  })

  it('routes early coordinator history only to the matching open and removes its listener on settlement', async () => {
    const api = electronMocks.api as BridgeApi
    expect(() => api.coordinator.open(undefined, 'invalid')).toThrow('onHistory must be a function')
    await api.coordinator.open('space-only')
    expect(electronMocks.ipcRenderer.invoke).toHaveBeenCalledWith('coordinator:open', 'space-only')
    electronMocks.ipcRenderer.invoke.mockClear()
    const firstHistory = vi.fn()
    const secondHistory = vi.fn()
    const first = api.coordinator.open(undefined, firstHistory)
    const options = { harness: 'native', model: 'antigravity/gemini-4-neon', thinking: 'high', fast: false, permissionMode: 'supervised' }
    const second = api.coordinator.open('space-id', secondHistory, options)
    expect(electronMocks.ipcRenderer.invoke).toHaveBeenLastCalledWith('coordinator:open', 'space-id', expect.any(String), options)
    const requestId = electronMocks.ipcRenderer.invoke.mock.calls[1][2]
    const history = { session: { id: 'space-chief' }, messages: [] }
    const listeners = electronMocks.ipcRenderer.on.mock.calls.map(([, listener]) => listener)
    for (const listener of listeners) listener(undefined, { requestId, history })
    expect(firstHistory).not.toHaveBeenCalled()
    expect(secondHistory).toHaveBeenCalledExactlyOnceWith(history)
    await Promise.all([first, second])
    for (const listener of listeners) {
      expect(electronMocks.ipcRenderer.removeListener).toHaveBeenCalledWith('coordinator:history', listener)
    }
  })

  it('passes Native coordinator options without a history listener and resets only the selected harness', async () => {
    const api = electronMocks.api as BridgeApi
    await api.coordinator.open(undefined, undefined, { harness: 'native' })
    expect(electronMocks.ipcRenderer.invoke).toHaveBeenLastCalledWith('coordinator:open', undefined, undefined, { harness: 'native' })
    await api.coordinator.reset('space-id', 'native')
    expect(electronMocks.ipcRenderer.invoke).toHaveBeenLastCalledWith('coordinator:reset', 'space-id', 'native')
  })

  it('freezes the exposed API and every domain', () => {
    const api = electronMocks.api as BridgeApi
    expect(electronMocks.contextBridge.exposeInMainWorld).toHaveBeenCalledWith('apex', api)
    expect(Object.isFrozen(api)).toBe(true)
    for (const domain of Object.values(api)) expect(Object.isFrozen(domain)).toBe(true)
  })

  it.each(INVOKE_CASES)('routes %s.%s through fixed channel %s', async (domain, method, channel, args) => {
    const api = electronMocks.api as BridgeApi
    await api[domain][method](...args)
    expect(electronMocks.ipcRenderer.invoke).toHaveBeenCalledWith(channel, ...args)
  })

  it.each([
    ['input', 'terminal:input', ['terminal', 'text']],
    ['resize', 'terminal:resize', ['terminal', 120, 40]],
    ['setActiveContext', 'terminal:set-active-context', ['terminal', { label: 'shell', content: 'output' }]],
    ['clearActiveContext', 'terminal:clear-active-context', ['terminal']],
  ] as const)('sends terminal.%s through fixed channel %s', (method, channel, args) => {
    const api = electronMocks.api as BridgeApi
    api.terminal[method](...args)
    expect(electronMocks.ipcRenderer.send).toHaveBeenCalledWith(channel, ...args)
  })

  it('subscribes to board changes without exposing the IPC event', () => {
    const callback = vi.fn()
    const unsubscribe = (electronMocks.api as BridgeApi).boards.onChanged(callback) as () => void
    const listener = electronMocks.ipcRenderer.on.mock.calls.at(-1)?.[1] as () => void
    expect(electronMocks.ipcRenderer.on).toHaveBeenLastCalledWith('boards:changed', listener)
    listener()
    expect(callback).toHaveBeenCalledWith()
    unsubscribe()
    expect(electronMocks.ipcRenderer.removeListener).toHaveBeenCalledWith('boards:changed', listener)
  })

  it.each(SUBSCRIPTION_CASES)('validates and filters %s.%s payloads', (domain, method, channel) => {
    const api = electronMocks.api as BridgeApi
    const callback = vi.fn()
    expect(() => api[domain][method](undefined)).toThrow('callback must be a function')
    const unsubscribe = api[domain][method](callback) as () => void
    const listener = electronMocks.ipcRenderer.on.mock.calls.at(-1)?.[1] as (event: unknown, payload: unknown) => void
    const payload = { ok: true }

    expect(electronMocks.ipcRenderer.on).toHaveBeenLastCalledWith(channel, listener)
    listener({}, payload)
    listener({}, 'ignored')
    listener({}, null)
    expect(callback).toHaveBeenCalledOnce()
    expect(callback).toHaveBeenCalledWith(payload)
    unsubscribe()
    expect(electronMocks.ipcRenderer.removeListener).toHaveBeenCalledWith(channel, listener)
  })

  it('unwraps recognized Electron invoke errors while retaining diagnostics and error type', async () => {
    const original = new TypeError("Error invoking remote method 'voice:transcribe': TypeError: Invalid voice URL")
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    electronMocks.ipcRenderer.invoke.mockRejectedValueOnce(original)
    const api = electronMocks.api as {
      voice: { transcribe(request: unknown): Promise<unknown> }
    }

    const rejection = api.voice.transcribe({})
    await expect(rejection).rejects.toMatchObject({
      message: 'Invalid voice URL',
    })
    await rejection.catch((error: unknown) => {
      expect(error).toBeInstanceOf(TypeError)
      expect(error).not.toBe(original)
      expect((error as Error).cause).toBe(original)
    })
    expect(errorSpy).toHaveBeenCalledWith('Electron IPC invocation failed:', original)
    errorSpy.mockRestore()
  })

  it('leaves unrecognized Error messages untouched', async () => {
    const original = new Error("Error invoking remote method 'settings:update': malformed")
    electronMocks.ipcRenderer.invoke.mockRejectedValueOnce(original)
    const api = electronMocks.api as {
      settings: { update(patch: unknown): Promise<unknown> }
    }

    await expect(api.settings.update({})).rejects.toBe(original)
  })

  it('leaves non-Error rejections untouched', async () => {
    const original = { reason: 'raw rejection' }
    electronMocks.ipcRenderer.invoke.mockRejectedValueOnce(original)
    const api = electronMocks.api as {
      settings: { update(patch: unknown): Promise<unknown> }
    }

    await expect(api.settings.update({})).rejects.toBe(original)
  })
})

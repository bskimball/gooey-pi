import * as stylex from '@stylexjs/stylex'
import { styles as settingsStyles } from 'apex-ui/styles/settings.stylex'
import { styles as activityStyles } from 'apex-ui/styles/activity.stylex'
import { Badge, type BadgeVariant } from '@astryxdesign/core/Badge'
import { Banner } from '@astryxdesign/core/Banner'
import { Selector } from '@astryxdesign/core/Selector'
import { TextArea } from '@astryxdesign/core/TextArea'
import { TextInput } from '@astryxdesign/core/TextInput'
import { useMachine } from '@xstate/react'
import { mcpIntegrations, type McpIntegrationId } from 'apex-core/mcp-integrations'
import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from 'react'
import { collapseMotionProps, useInstantMotion } from '@/components/ContentMotion'
import { ArrowsClockwise, Laptop, Lightning, Plus, Trash } from '@/components/icons'
import { ApexButton, Segmented } from '@/components/ui'
import { errorMessage } from '@/lib/errors'
import type { McpHubScope, McpHubServerSummary, McpHubTransport, McpIntegrationInput, ProjectRecord } from '@/types/api'
import { McpIntegrationForm } from './McpIntegrationForm'
import { buildMcpHubServerInput, mcpHubMachine, mcpServerKey } from './mcpHubMachine'

const styles = stylex.create({
  headerActions: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  scopeBar: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBlockEnd: 10 },
  catalog: { marginBlockEnd: 18 },
  catalogRow: { paddingBlock: 12, borderBottomWidth: 1, borderBottomStyle: 'solid', borderBottomColor: 'var(--border)' },
  identity: { display: 'grid', gap: 4, flex: '1 1 230px', minWidth: 0 },
  empty: { margin: 0, fontSize: 'var(--fs-meta)', color: 'var(--text-secondary)' },
  feedbackWrap: { marginBlockEnd: 12 },
  formCard: {
    display: 'grid',
    gap: 12,
    marginBlockEnd: 14,
    padding: 14,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'var(--border)',
    borderRadius: 'var(--radius-lg)',
    backgroundColor: 'var(--surface-subtle)',
  },
  formHeader: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  formTitle: { margin: 0, fontSize: 'var(--fs-body)', fontWeight: 600, color: 'var(--text)' },
  formRow: {
    display: 'grid',
    gridTemplateColumns: { default: 'repeat(2, minmax(0, 1fr))', '@media (max-width: 640px)': 'minmax(0, 1fr)' },
    gap: 10,
  },
  formActions: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingTop: 2 },
  list: { display: 'grid', gap: 8 },
  card: {
    display: 'grid',
    gap: 8,
    padding: 12,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'var(--border)',
    borderRadius: 'var(--radius-lg)',
    backgroundColor: 'var(--surface-subtle)',
  },
  cardDisabled: { opacity: 0.72 },
  cardTop: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  cardIdentity: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, minWidth: 0 },
  statusDot: { width: 8, height: 8, borderRadius: 999, flexShrink: 0 },
  statusConnected: { backgroundColor: 'var(--success, #22c55e)' },
  statusIdle: { backgroundColor: 'var(--text-tertiary)' },
  statusDisabled: { backgroundColor: 'var(--border-strong)' },
  statusError: { backgroundColor: 'var(--danger, #ef4444)' },
  serverId: { fontSize: 'var(--fs-body)', fontWeight: 600, color: 'var(--text)' },
  cardActions: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  description: { margin: 0, color: 'var(--text-secondary)', fontSize: 'var(--fs-meta)', lineHeight: 1.45 },
  endpoint: {
    display: 'block',
    paddingBlock: 4,
    paddingInline: 8,
    borderRadius: 'var(--radius-sm)',
    backgroundColor: 'var(--surface-raised)',
    color: 'var(--text-secondary)',
    fontSize: 'var(--fs-micro)',
    fontFamily: '"SFMono-Regular", Menlo, monospace',
    overflowWrap: 'anywhere',
  },
  metaLine: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, color: 'var(--text-tertiary)', fontSize: 'var(--fs-micro)' },
  metaKey: {
    paddingBlock: 1,
    paddingInline: 6,
    borderRadius: 'var(--radius-xs)',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'var(--border)',
    backgroundColor: 'var(--surface-raised)',
    color: 'var(--text-secondary)',
    fontFamily: '"SFMono-Regular", Menlo, monospace',
  },
  loadingRow: { paddingBlock: 14, color: 'var(--text-tertiary)', fontSize: 'var(--fs-meta)' },
})

const STATUS_META: Record<McpHubServerSummary['status'], { label: string; variant: BadgeVariant }> = {
  connected: { label: 'Connected', variant: 'success' },
  idle: { label: 'Idle', variant: 'neutral' },
  disabled: { label: 'Disabled', variant: 'neutral' },
  error: { label: 'Error', variant: 'error' },
}

const formatEndpoint = (server: McpHubServerSummary): string =>
  server.transport === 'http'
    ? (server.url ?? '(no URL)')
    : [server.command, ...(server.args ?? [])].filter((item): item is string => Boolean(item)).join(' ') || '(no command)'

const formatToolCount = (count: number): string => (count === 1 ? '1 tool' : `${count} tools`)

const folderLabel = (projectPath?: string): string => {
  if (!projectPath) return 'Project'
  const parts = projectPath.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? projectPath
}

const integrationIds: McpIntegrationId[] = ['exa', 'context7', 'github']

// Provider errors can include request credentials. Only show known recovery steps.
function connectionFailure(id: McpIntegrationId, deviceFlow: boolean, message: string): string {
  if (/custom server already uses/i.test(message)) {
    return `A custom global server uses “${id}”. Rename or remove it before connecting.`
  }
  if (/secure OS credential store|secure integration storage/i.test(message)) return 'Unlock your OS credential store, then try again.'
  if (deviceFlow) {
    return /personal access token|\bPAT\b|client[_ -]?id/i.test(message)
      ? 'GitHub sign-in is not configured. Use a personal access token instead.'
      : 'GitHub sign-in failed. Try again or use a personal access token.'
  }
  return 'Could not connect. Check your credentials and try again.'
}

type ScopeFilter = 'all' | 'global' | 'project'

export interface McpHubSectionProps {
  projects?: ProjectRecord[]
  activeProjectPath?: string
  computerUseEnabled?: boolean
  onEnableComputerUse?: () => Promise<void>
  onDisableComputerUse?: () => Promise<void>
}

export function McpHubSection({
  projects = [],
  activeProjectPath,
  computerUseEnabled = false,
  onEnableComputerUse,
  onDisableComputerUse,
}: McpHubSectionProps = {}) {
  const mcpHub = typeof window !== 'undefined' ? window.apex?.mcpHub : undefined
  const instant = useInstantMotion()
  const formId = useId()
  const [editingIntegration, setEditingIntegration] = useState<McpIntegrationId | null>(null)
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>('all')
  const [snapshot, send, actor] = useMachine(mcpHubMachine)
  const { servers, listError, draft, validationError, activeServerKey, feedback } = snapshot.context

  const loading = snapshot.matches({ list: 'loading' })
  const formOpen = snapshot.matches({ form: 'open' })
  const saving = snapshot.matches({ operation: 'saving' })
  const testing = snapshot.matches({ operation: 'testing' })
  const toggling = snapshot.matches({ operation: 'toggling' })
  const removing = snapshot.matches({ operation: 'removing' })
  const updatingCua = snapshot.matches({ operation: 'updatingCua' })
  const connecting = snapshot.matches({ operation: 'connecting' })
  const busy = !snapshot.matches({ operation: 'idle' })

  const projectOptions = useMemo(() => {
    const seen = new Set<string>()
    const items: Array<{ value: string; label: string }> = []
    if (activeProjectPath?.trim()) {
      seen.add(activeProjectPath.trim().toLowerCase())
      items.push({ value: activeProjectPath.trim(), label: `${folderLabel(activeProjectPath)} (active)` })
    }
    for (const project of projects) {
      const folder = project.primaryFolder?.trim()
      if (!folder || seen.has(folder.toLowerCase())) continue
      seen.add(folder.toLowerCase())
      items.push({ value: folder, label: project.name || folderLabel(folder) })
    }
    return items
  }, [activeProjectPath, projects])

  const defaultProjectPath = activeProjectPath?.trim() || projectOptions[0]?.value || ''
  const preferredNewScope: McpHubScope = scopeFilter === 'project' && defaultProjectPath ? 'project' : 'global'

  const computerUse = servers.find((server) => server.managedComputerUse)
  const computerUseConflict = servers.some((server) => server.scope === 'global' && server.id === 'computer-use' && !server.managedComputerUse)
  const showComputerUse = Boolean(onEnableComputerUse || computerUse)
  const customServers = servers.filter((server) => server.scope === 'project' || (!server.integration && server !== computerUse))
  const projectCount = customServers.filter((server) => server.scope === 'project').length
  const visibleServers = customServers.filter((server) => scopeFilter === 'all' || (server.scope ?? 'global') === scopeFilter)
  const showScopeBar = Boolean(defaultProjectPath || projectCount)

  useEffect(() => {
    if (!showScopeBar && scopeFilter !== 'all') setScopeFilter('all')
  }, [scopeFilter, showScopeBar])

  useEffect(() => {
    if (formOpen && draft.scope === 'project' && !draft.projectPath && defaultProjectPath) {
      send({ type: 'UPDATE_DRAFT', fields: { projectPath: defaultProjectPath } })
    }
  }, [defaultProjectPath, draft.projectPath, draft.scope, formOpen, send])

  const refreshServers = useCallback(
    async (silent = false) => {
      if (!mcpHub) return
      if (!silent) send({ type: 'LOAD' })
      try {
        send({ type: 'LOAD_SUCCEEDED', servers: await mcpHub.list() })
      } catch {
        if (!silent) send({ type: 'LOAD_FAILED', error: 'Please retry.' })
      }
    },
    [mcpHub, send],
  )

  useEffect(() => {
    if (!mcpHub) return
    let active = true
    send({ type: 'LOAD' })
    void mcpHub
      .list()
      .then((list) => { if (active) send({ type: 'LOAD_SUCCEEDED', servers: list }) })
      .catch(() => { if (active) send({ type: 'LOAD_FAILED', error: 'Please retry.' }) })

    const unsubscribe = mcpHub.onChanged(() => {
      if (!active) return
      void mcpHub
        .list()
        .then((list) => { if (active) send({ type: 'LOAD_SUCCEEDED', servers: list }) })
        .catch(() => { /* keep existing server list on transient refresh failure */ })
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [mcpHub, send])

  if (!mcpHub) return null

  const handleConnect = async (input: McpIntegrationInput) => {
    if (!mcpHub.connectIntegration || !actor.getSnapshot().matches({ operation: 'idle' })) return
    setEditingIntegration(null)
    send({ type: 'CONNECT_START', key: mcpServerKey(input) })
    const deviceFlow = input.id === 'github' && !input.token
    try {
      const result = await mcpHub.connectIntegration(input)
      if (result.ok) send({ type: 'CONNECT_DONE', result })
      else send({ type: 'CONNECT_FAILED', error: connectionFailure(input.id, deviceFlow, result.error ?? result.server.lastError ?? '') })
    } catch (error) {
      send({ type: 'CONNECT_FAILED', error: connectionFailure(input.id, deviceFlow, errorMessage(error)) })
    }
  }

  const handleSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!actor.getSnapshot().matches({ operation: 'idle' })) return
    const built = buildMcpHubServerInput(draft)
    if (built.error || !built.input) {
      send({ type: 'SET_VALIDATION_ERROR', error: built.error ?? 'Invalid server configuration.' })
      return
    }
    const key = mcpServerKey(built.input)
    if (built.input.id === 'computer-use') {
      send({ type: 'SET_VALIDATION_ERROR', error: 'Computer Use has a dedicated toggle. Choose a different custom server ID.' })
      return
    }
    if (servers.some((server) => server.integration && mcpServerKey(server) === key)) {
      send({ type: 'SET_VALIDATION_ERROR', error: 'This ID belongs to a global integration. Choose a different server ID.' })
      return
    }
    send({ type: 'SAVE_START' })
    try {
      send({ type: 'SAVE_DONE', result: await mcpHub.upsert(built.input) })
    } catch {
      send({ type: 'SAVE_FAILED', error: 'Could not save the server. Check the configuration and try again.' })
    }
  }

  const handleTest = async (server: McpHubServerSummary) => {
    if (!actor.getSnapshot().matches({ operation: 'idle' })) return
    const key = mcpServerKey(server)
    send({ type: 'TEST_START', key })
    try {
      send({
        type: 'TEST_DONE',
        result: await mcpHub.test(server.id, { scope: server.scope, projectPath: server.projectPath }),
      })
    } catch {
      send({ type: 'TEST_FAILED', error: 'Connection test failed. Check the configuration and credentials, then try again.' })
    }
  }

  const handleToggle = async (server: McpHubServerSummary) => {
    if (!actor.getSnapshot().matches({ operation: 'idle' })) return
    const key = mcpServerKey(server)
    send({ type: 'TOGGLE_START', key })
    try {
      send({
        type: 'TOGGLE_DONE',
        server: await mcpHub.setEnabled(server.id, !server.enabled, { scope: server.scope, projectPath: server.projectPath }),
      })
    } catch {
      send({ type: 'TOGGLE_FAILED', error: 'Could not update the server. Try again.' })
    }
  }

  const handleRemove = async (server: McpHubServerSummary) => {
    if (!actor.getSnapshot().matches({ operation: 'idle' })) return
    const key = mcpServerKey(server)
    send({ type: 'REMOVE_START', key })
    try {
      await mcpHub.remove(server.id, { scope: server.scope, projectPath: server.projectPath })
      send({ type: 'REMOVE_DONE', key })
    } catch {
      send({ type: 'REMOVE_FAILED', error: 'Could not remove the server. Try again.' })
    }
  }

  const handleComputerUse = async (enable: boolean) => {
    const update = enable ? onEnableComputerUse : onDisableComputerUse
    if (!update || !actor.getSnapshot().matches({ operation: 'idle' })) return
    send({ type: 'UPDATE_CUA_START' })
    try {
      // Changing the setting also syncs the server. Only repair it directly if already enabled.
      if (enable && computerUseEnabled && mcpHub.syncComputerUse) {
        const result = await mcpHub.syncComputerUse()
        if (result) {
          send({
            type: 'UPDATE_CUA_DONE',
            server: result.server,
            feedback: result.ok && result.server.enabled
              ? { kind: 'success', message: 'Computer Use enabled.' }
              : { kind: 'error', message: 'Could not enable Computer Use in MCP Hub.' },
          })
          return
        }
      } else {
        await update()
      }
      const refreshed = await mcpHub.list()
      send({ type: 'LOAD_SUCCEEDED', servers: refreshed })
      const registered = refreshed.find((server) => server.managedComputerUse)
      const failed = enable ? !registered?.enabled || registered.status === 'error' : registered?.enabled
      send({
        type: 'UPDATE_CUA_DONE',
        feedback: failed
          ? { kind: 'error', message: enable ? 'Could not connect to Computer Use. Check that Cua Driver is installed and try again.' : 'Could not disable Computer Use.' }
          : { kind: 'success', message: enable ? 'Computer Use enabled.' : 'Computer Use disabled.' },
      })
    } catch {
      send({ type: 'UPDATE_CUA_FAILED', error: 'Could not update Computer Use in MCP Hub.' })
    }
  }

  const testAction = (server: McpHubServerSummary) => {
    const isTesting = testing && activeServerKey === mcpServerKey(server)
    return (
      <ApexButton
        compact
        variant="quiet"
        icon={<ArrowsClockwise size={13} className={isTesting ? stylex.props(activityStyles.spin).className : undefined} />}
        disabled={busy || !server.enabled}
        onClick={() => void handleTest(server)}
      >
        {isTesting ? 'Testing…' : 'Test'}
      </ApexButton>
    )
  }

  const serverActions = (server: McpHubServerSummary) => {
    const active = activeServerKey === mcpServerKey(server)
    return (
      <>
        {testAction(server)}
        <ApexButton compact variant="quiet" disabled={busy} onClick={() => void handleToggle(server)}>
          {toggling && active ? 'Updating…' : server.enabled ? 'Disable' : 'Enable'}
        </ApexButton>
        <ApexButton compact variant="quiet" icon={<Trash size={13} />} disabled={busy} onClick={() => void handleRemove(server)}>
          {removing && active ? 'Removing…' : server.integration ? 'Disconnect' : 'Remove'}
        </ApexButton>
      </>
    )
  }

  return (
    <section aria-label="MCP Hub" className={`settings-group ${stylex.props(settingsStyles.settingsGroup).className ?? ''}`}>
      <div className={`settings-group__heading ${stylex.props(settingsStyles.settingsGroupHeading).className ?? ''}`}>
        <h2>MCP Hub</h2>
        <div {...stylex.props(styles.headerActions)}>
          <ApexButton
            compact
            variant="quiet"
            icon={<Lightning size={13} />}
            disabled={busy}
            onClick={() => send({ type: 'OPEN_EXECUTOR_PRESET', scope: preferredNewScope, projectPath: defaultProjectPath })}
          >
            Add Executor (executor.sh)
          </ApexButton>
          <ApexButton
            compact
            icon={<Plus size={13} />}
            disabled={busy}
            aria-expanded={formOpen}
            aria-controls={formOpen ? formId : undefined}
            onClick={() => send(formOpen ? { type: 'CLOSE_FORM' } : { type: 'OPEN_FORM', scope: preferredNewScope, projectPath: defaultProjectPath })}
          >
            Add server
          </ApexButton>
        </div>
      </div>

      <p className={`settings-group__description ${stylex.props(settingsStyles.settingsGroupDescription).className ?? ''}`}>
        Global integrations work across all workspaces. Custom servers can also be limited to one project.
      </p>

      {listError ? (
        <div {...stylex.props(styles.feedbackWrap)}>
          <Banner
            status="error"
            role="alert"
            title={`Could not load MCP Hub servers: ${listError}`}
            endContent={<ApexButton compact onClick={() => void refreshServers(false)}>Retry</ApexButton>}
          />
        </div>
      ) : null}

      {feedback ? (
        <div {...stylex.props(styles.feedbackWrap)}>
          <Banner status={feedback.kind === 'success' ? 'success' : 'error'} role={feedback.kind === 'error' ? 'alert' : 'status'} title={feedback.message} />
        </div>
      ) : null}

      <AnimatePresence initial={false}>
        {formOpen ? (
          <motion.div id={formId} {...collapseMotionProps(instant)}>
            <form {...stylex.props(styles.formCard)} onSubmit={(event) => void handleSave(event)}>
              <div {...stylex.props(styles.formHeader)}>
                <h3 {...stylex.props(styles.formTitle)}>Add MCP server</h3>
                <div {...stylex.props(styles.headerActions)}>
                  <Segmented<McpHubScope>
                    label="MCP scope"
                    value={draft.scope}
                    options={[
                      { value: 'global', label: 'Global' },
                      { value: 'project', label: 'Project only' },
                    ]}
                    onChange={(scope) =>
                      send({
                        type: 'UPDATE_DRAFT',
                        fields: {
                          scope,
                          projectPath: scope === 'project' ? (draft.projectPath || defaultProjectPath) : '',
                        },
                      })
                    }
                  />
                  <Segmented<McpHubTransport>
                    label="MCP transport"
                    value={draft.transport}
                    options={[{ value: 'stdio', label: 'Stdio' }, { value: 'http', label: 'HTTP' }]}
                    onChange={(transport) => send({ type: 'UPDATE_DRAFT', fields: { transport } })}
                  />
                </div>
              </div>

              {draft.scope === 'project' ? (
                projectOptions.length > 0 ? (
                  <Selector
                    label="Project"
                    value={draft.projectPath || defaultProjectPath}
                    onChange={(projectPath) => send({ type: 'UPDATE_DRAFT', fields: { projectPath } })}
                    options={projectOptions}
                    isDisabled={saving}
                  />
                ) : (
                  <TextInput
                    label="Project path"
                    value={draft.projectPath}
                    onChange={(projectPath) => send({ type: 'UPDATE_DRAFT', fields: { projectPath } })}
                    placeholder="Absolute path to repository"
                    isRequired
                    isDisabled={saving}
                  />
                )
              ) : null}

              <div {...stylex.props(styles.formRow)}>
                <TextInput label="Server ID" value={draft.id} onChange={(id) => send({ type: 'UPDATE_DRAFT', fields: { id } })} placeholder="e.g. linear, filesystem, executor" isRequired isDisabled={saving} />
                <TextInput label="Description" value={draft.description} onChange={(description) => send({ type: 'UPDATE_DRAFT', fields: { description } })} placeholder="Optional summary" isOptional isDisabled={saving} />
              </div>

              {draft.transport === 'stdio' ? (
                <>
                  <div {...stylex.props(styles.formRow)}>
                    <TextInput label="Command" value={draft.command} onChange={(command) => send({ type: 'UPDATE_DRAFT', fields: { command } })} placeholder="e.g. npx" isRequired isDisabled={saving} />
                    <TextInput label="Working directory" value={draft.cwd} onChange={(cwd) => send({ type: 'UPDATE_DRAFT', fields: { cwd } })} placeholder="Optional path" isOptional isDisabled={saving} />
                  </div>
                  <TextArea label="Arguments" value={draft.argsText} onChange={(argsText) => send({ type: 'UPDATE_DRAFT', fields: { argsText } })} placeholder="One argument per line" rows={3} isOptional isDisabled={saving} />
                  <TextArea label="Environment variables" value={draft.envText} onChange={(envText) => send({ type: 'UPDATE_DRAFT', fields: { envText } })} placeholder="KEY=value (one per line)" rows={3} isOptional isDisabled={saving} />
                </>
              ) : (
                <>
                  <TextInput label="Server URL" type="url" value={draft.url} onChange={(url) => send({ type: 'UPDATE_DRAFT', fields: { url } })} placeholder="https://... or http://localhost:4788/mcp" isRequired isDisabled={saving} />
                  <TextArea label="Headers" value={draft.headersText} onChange={(headersText) => send({ type: 'UPDATE_DRAFT', fields: { headersText } })} placeholder="Authorization: Bearer ... (one per line)" rows={3} isOptional isDisabled={saving} />
                </>
              )}

              {validationError ? <Banner status="error" role="alert" title={validationError} /> : null}

              <div {...stylex.props(styles.formActions)}>
                <ApexButton variant="primary" type="submit" disabled={busy}>
                  {saving ? 'Saving & testing…' : 'Save & test'}
                </ApexButton>
                <ApexButton variant="quiet" type="button" disabled={saving} onClick={() => send({ type: 'CLOSE_FORM' })}>
                  Cancel
                </ApexButton>
              </div>
            </form>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {loading && servers.length === 0 ? (
        <div role="status" {...stylex.props(styles.loadingRow)}>Loading MCP servers…</div>
      ) : null}

      {showComputerUse || mcpHub.connectIntegration || servers.some((server) => server.integration) ? (
        <section aria-label="Global integrations" {...stylex.props(styles.catalog)}>
          <h3 {...stylex.props(styles.formTitle)}>Global integrations</h3>
          {integrationIds.map((id) => {
            const { name, description } = mcpIntegrations[id]
            const existing = servers.find((server) => server.scope !== 'project' && server.id === id)
            const server = existing?.integration === id ? existing : undefined
            if (!mcpHub.connectIntegration && !server) return null
            const conflict = existing && !server
            const editing = editingIntegration === id && !conflict
            const pending = connecting && activeServerKey === mcpServerKey({ id })
            const status = server && STATUS_META[server.status]
            return (
              <div key={id} role="group" aria-label={name} data-mcp-integration={id} {...stylex.props(styles.catalogRow)}>
                <div {...stylex.props(styles.cardTop)}>
                  <div {...stylex.props(styles.identity)}>
                    <div {...stylex.props(styles.cardIdentity)}>
                      <strong {...stylex.props(styles.serverId)}>{name}</strong>
                      {status ? <Badge variant={status.variant} label={status.label} /> : null}
                      {server && id === 'github' ? <Badge variant="neutral" label={server.readOnly === false ? 'Writes allowed' : 'Read-only'} /> : null}
                      {server?.status === 'connected' ? <span {...stylex.props(styles.metaLine)}>{formatToolCount(server.toolCount)}</span> : null}
                    </div>
                    <p {...stylex.props(styles.description)}>
                      {conflict ? `A custom global server uses “${id}”. Save it under a different ID and remove the original before connecting.` : description}
                    </p>
                  </div>
                  <div {...stylex.props(styles.cardActions)}>
                    {pending ? <span role="status" {...stylex.props(styles.description)}>Connecting…</span> : null}
                    {!editing && !pending && !conflict && mcpHub.connectIntegration ? (
                      <ApexButton
                        compact
                        variant={server ? 'quiet' : 'secondary'}
                        aria-label={`${server ? 'Replace' : 'Connect'} ${name}`}
                        disabled={busy || !snapshot.matches({ list: 'ready' })}
                        onClick={() => {
                          send({ type: 'DISMISS_FEEDBACK' })
                          setEditingIntegration(id)
                        }}
                      >
                        {server ? 'Replace' : 'Connect'}
                      </ApexButton>
                    ) : null}
                    {server && !editing && !pending ? serverActions(server) : null}
                  </div>
                </div>
                <AnimatePresence initial={false}>
                  {editing ? (
                    <motion.div {...collapseMotionProps(instant)}>
                      <McpIntegrationForm id={id} replacing={Boolean(server)} busy={busy} onConnect={handleConnect} onCancel={() => setEditingIntegration(null)} />
                    </motion.div>
                  ) : null}
                </AnimatePresence>
              </div>
            )
          })}
          {showComputerUse ? (
            <div data-mcp-server-id={computerUse?.id} data-mcp-scope="global" {...stylex.props(styles.catalogRow, styles.cardTop)}>
              <div {...stylex.props(styles.identity)}>
                <div {...stylex.props(styles.cardIdentity)}>
                  <Laptop size={14} />
                  <strong {...stylex.props(styles.serverId)}>Computer Use</strong>
                  {computerUse?.enabled ? <Badge variant="neutral" label="On demand" /> : null}
                  {computerUse ? <Badge variant={STATUS_META[computerUse.status].variant} label={STATUS_META[computerUse.status].label} /> : null}
                </div>
                <p {...stylex.props(styles.description)}>
                  {computerUseConflict ? 'A custom server uses “computer-use”. Save it under a different ID and remove the original before connecting.' : 'Codex uses native tools first. Antigravity, Claude and Pi use MCP when enabled.'}
                </p>
              </div>
              <div {...stylex.props(styles.cardActions)}>
                {computerUse?.enabled ? testAction(computerUse) : null}
                {!computerUseConflict && onEnableComputerUse && !(computerUseEnabled && computerUse?.enabled && computerUse.status !== 'error') ? (
                  <ApexButton compact disabled={busy || loading} onClick={() => void handleComputerUse(true)}>
                    {updatingCua ? 'Updating…' : computerUseEnabled ? 'Repair MCP' : 'Enable Computer Use'}
                  </ApexButton>
                ) : null}
                {onDisableComputerUse && computerUseEnabled ? (
                  <ApexButton compact variant="quiet" disabled={busy || loading} onClick={() => void handleComputerUse(false)}>
                    {updatingCua ? 'Updating…' : 'Disable Computer Use'}
                  </ApexButton>
                ) : null}
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      <div {...stylex.props(styles.scopeBar)}>
        <h3 {...stylex.props(styles.formTitle)}>Custom servers</h3>
        {showScopeBar ? (
          <Segmented<ScopeFilter>
            label="Filter custom MCP servers by scope"
            value={scopeFilter}
            options={[
              { value: 'all', label: `All (${customServers.length})` },
              { value: 'global', label: `Global (${customServers.length - projectCount})` },
              { value: 'project', label: `Project (${projectCount})` },
            ]}
            onChange={setScopeFilter}
          />
        ) : null}
      </div>
      {visibleServers.length === 0 ? (
        !loading && !listError ? <p {...stylex.props(styles.empty)}>{scopeFilter === 'all' ? 'No custom servers configured.' : `No ${scopeFilter} servers configured.`}</p> : null
      ) : (
        <div {...stylex.props(styles.list)}>
          {visibleServers.map((server) => {
            const key = mcpServerKey(server)
            const statusMeta = STATUS_META[server.status]
            const redactedKeys = server.transport === 'stdio' ? server.envKeys : server.headerKeys
            const redactedLabel = server.transport === 'stdio' ? 'Env' : 'Headers'
            const isProject = server.scope === 'project'
            return (
              <div key={key} data-mcp-server-id={server.id} data-mcp-scope={server.scope ?? 'global'} {...stylex.props(styles.card, !server.enabled && styles.cardDisabled)}>
                <div {...stylex.props(styles.cardTop)}>
                  <div {...stylex.props(styles.cardIdentity)}>
                    <span
                      aria-hidden="true"
                      {...stylex.props(
                        styles.statusDot,
                        server.status === 'connected' && styles.statusConnected,
                        server.status === 'idle' && styles.statusIdle,
                        server.status === 'disabled' && styles.statusDisabled,
                        server.status === 'error' && styles.statusError,
                      )}
                    />
                    <strong {...stylex.props(styles.serverId)}>{server.id}</strong>
                    <span title={isProject ? server.projectPath : undefined}>
                      <Badge
                        variant={isProject ? 'info' : 'neutral'}
                        label={isProject ? `Project · ${folderLabel(server.projectPath)}` : 'Global'}
                      />
                    </span>
                    <Badge variant={statusMeta.variant} label={statusMeta.label} />
                    <Badge variant="neutral" label={server.transport === 'stdio' ? 'Stdio' : 'HTTP'} />
                    {server.enabled && server.transport === 'stdio' ? <Badge variant="neutral" label="On demand" /> : null}
                    <Badge variant="info" label={server.status !== 'connected' && server.cachedToolCount !== undefined
                      ? `${formatToolCount(server.cachedToolCount)} cached`
                      : formatToolCount(server.toolCount)} />
                  </div>
                  <div {...stylex.props(styles.cardActions)}>
                    {serverActions(server)}
                  </div>
                </div>

                {server.description ? <p {...stylex.props(styles.description)}>{server.description}</p> : null}
                <code {...stylex.props(styles.endpoint)}>{formatEndpoint(server)}</code>

                {redactedKeys && redactedKeys.length > 0 ? (
                  <div {...stylex.props(styles.metaLine)}>
                    <span>{redactedLabel}:</span>
                    {redactedKeys.map((key) => (
                      <span key={key} {...stylex.props(styles.metaKey)}>{key}</span>
                    ))}
                  </div>
                ) : null}

                {server.status === 'error' ? <Banner status="error" role="alert" title="Connection failed. Check the server configuration and test again." /> : null}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

import * as stylex from '@stylexjs/stylex'
import { styles as settingsStyles } from 'apex-ui/styles/settings.stylex'
import { styles as activityStyles } from 'apex-ui/styles/activity.stylex'
import { Badge, type BadgeVariant } from '@astryxdesign/core/Badge'
import { Banner } from '@astryxdesign/core/Banner'
import { Selector } from '@astryxdesign/core/Selector'
import { TextArea } from '@astryxdesign/core/TextArea'
import { TextInput } from '@astryxdesign/core/TextInput'
import { useMachine } from '@xstate/react'
import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useId, useMemo, useState, type FormEvent } from 'react'
import { collapseMotionProps, useInstantMotion } from '@/components/ContentMotion'
import { ArrowsClockwise, Globe, HardDrives, Laptop, Lightning, Plus, Trash } from '@/components/icons'
import { ApexButton, EmptyState, Segmented } from '@/components/ui'
import { errorMessage } from '@/lib/errors'
import type { McpHubScope, McpHubServerSummary, McpHubTestResult, McpHubTransport, ProjectRecord } from '@/types/api'
import { buildMcpHubServerInput, mcpHubMachine, mcpServerKey } from './mcpHubMachine'

const styles = stylex.create({
  headerActions: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  scopeBar: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBlockEnd: 10 },
  tip: { marginBlock: '0 10px', color: 'var(--text-tertiary)', fontSize: 'var(--fs-meta)', lineHeight: 1.45 },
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

type ScopeFilter = 'all' | 'global' | 'project'

export interface McpHubSectionProps {
  projects?: ProjectRecord[]
  activeProjectPath?: string
  computerUseEnabled?: boolean
  onEnableComputerUse?: () => Promise<void>
}

export function McpHubSection({
  projects = [],
  activeProjectPath,
  computerUseEnabled = false,
  onEnableComputerUse,
}: McpHubSectionProps = {}) {
  const mcpHub = typeof window !== 'undefined' ? window.apex?.mcpHub : undefined
  const instant = useInstantMotion()
  const formId = useId()
  const [scopeFilter, setScopeFilter] = useState<ScopeFilter>('all')
  const [snapshot, send, actor] = useMachine(mcpHubMachine)
  const { servers, listError, draft, validationError, activeServerKey, feedback } = snapshot.context

  const loading = snapshot.matches({ list: 'loading' })
  const formOpen = snapshot.matches({ form: 'open' })
  const saving = snapshot.matches({ operation: 'saving' })
  const testing = snapshot.matches({ operation: 'testing' })
  const toggling = snapshot.matches({ operation: 'toggling' })
  const removing = snapshot.matches({ operation: 'removing' })
  const enablingCua = snapshot.matches({ operation: 'enablingCua' })
  const busy = saving || testing || toggling || removing || enablingCua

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

  const visibleServers = useMemo(() => {
    if (scopeFilter === 'global') return servers.filter((server) => (server.scope ?? 'global') === 'global')
    if (scopeFilter === 'project') return servers.filter((server) => server.scope === 'project')
    return servers
  }, [scopeFilter, servers])

  const hasComputerUseServer = servers.some((server) => server.id === 'computer-use' && server.enabled)
  const showScopeBar = Boolean(defaultProjectPath || servers.some((server) => server.scope === 'project'))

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
      } catch (error) {
        if (!silent) send({ type: 'LOAD_FAILED', error: errorMessage(error) })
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
      .catch((error: unknown) => { if (active) send({ type: 'LOAD_FAILED', error: errorMessage(error) }) })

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

  const handleSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!actor.getSnapshot().matches({ operation: 'idle' })) return
    const built = buildMcpHubServerInput(draft)
    if (built.error || !built.input) {
      send({ type: 'SET_VALIDATION_ERROR', error: built.error ?? 'Invalid server configuration.' })
      return
    }
    send({ type: 'SAVE_START' })
    try {
      send({ type: 'SAVE_DONE', result: await mcpHub.upsert(built.input) })
    } catch (error) {
      send({ type: 'SAVE_FAILED', error: errorMessage(error) })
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
    } catch (error) {
      send({ type: 'TEST_FAILED', error: errorMessage(error) })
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
    } catch (error) {
      send({ type: 'TOGGLE_FAILED', error: errorMessage(error) })
    }
  }

  const handleRemove = async (server: McpHubServerSummary) => {
    if (!actor.getSnapshot().matches({ operation: 'idle' })) return
    const key = mcpServerKey(server)
    send({ type: 'REMOVE_START', key })
    try {
      await mcpHub.remove(server.id, { scope: server.scope, projectPath: server.projectPath })
      send({ type: 'REMOVE_DONE', key })
    } catch (error) {
      send({ type: 'REMOVE_FAILED', error: errorMessage(error) })
    }
  }

  const handleEnableComputerUse = async () => {
    if (!onEnableComputerUse || !actor.getSnapshot().matches({ operation: 'idle' })) return
    send({ type: 'ENABLE_CUA_START' })
    try {
      const syncComputerUse = (
        mcpHub as typeof mcpHub & { syncComputerUse?: () => Promise<McpHubTestResult | null> }
      ).syncComputerUse
      if (typeof syncComputerUse === 'function') {
        const result = await syncComputerUse()
        if (result?.ok && result.server.enabled) {
          send({
            type: 'ENABLE_CUA_DONE',
            server: result.server,
            feedback: { kind: 'success', message: 'Computer Use enabled and registered in Global MCP Hub.' },
          })
          return
        }
        if (result && !result.ok) {
          send({
            type: 'ENABLE_CUA_DONE',
            server: result.server,
            feedback: {
              kind: 'error',
              message: result.error || result.server.lastError || 'Could not enable Computer Use in MCP Hub.',
            },
          })
          return
        }
        const refreshed = await mcpHub.list()
        send({ type: 'LOAD_SUCCEEDED', servers: refreshed })
        const enabledServer = refreshed.find((server) => server.id === 'computer-use' && server.enabled)
        send({
          type: 'ENABLE_CUA_DONE',
          feedback: enabledServer
            ? { kind: 'success', message: 'Computer Use enabled and registered in Global MCP Hub.' }
            : { kind: 'error', message: 'Computer Use could not be registered in MCP Hub.' },
        })
        return
      }
      await onEnableComputerUse()
      const refreshed = await mcpHub.list()
      send({ type: 'LOAD_SUCCEEDED', servers: refreshed })
      send({
        type: 'ENABLE_CUA_DONE',
        feedback: { kind: 'success', message: 'Computer Use enabled and registered in Global MCP Hub.' },
      })
    } catch (error) {
      send({ type: 'ENABLE_CUA_FAILED', error: errorMessage(error) })
    }
  }

  return (
    <section aria-label="MCP Hub" className={`settings-group ${stylex.props(settingsStyles.settingsGroup).className ?? ''}`}>
      <div className={`settings-group__heading ${stylex.props(settingsStyles.settingsGroupHeading).className ?? ''}`}>
        <h2>MCP Hub</h2>
        <div {...stylex.props(styles.headerActions)}>
          <ApexButton
            compact
            variant="quiet"
            icon={<Globe size={13} />}
            disabled={busy}
            onClick={() => send({ type: 'OPEN_EXA_PRESET', scope: preferredNewScope, projectPath: defaultProjectPath })}
          >
            Add Exa Search
          </ApexButton>
          {onEnableComputerUse && !(computerUseEnabled && hasComputerUseServer) ? (
            <ApexButton
              compact
              variant="quiet"
              icon={<Laptop size={13} />}
              disabled={busy}
              onClick={() => void handleEnableComputerUse()}
            >
              {enablingCua ? 'Enabling…' : 'Enable Computer Use'}
            </ApexButton>
          ) : null}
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
        Shared across Pi, Codex, and Antigravity with progressive tool discovery (keeps Antigravity under its 50-tool cap). Configure Global servers for all workspaces or Project-only servers for a specific repository.
      </p>
      <p {...stylex.props(styles.tip)}>
        You can also manage servers from any chat — e.g. &quot;add mcp server exa at https://mcp.exa.ai/mcp&quot; or &quot;add project-only mcp server ...&quot;.
      </p>

      {showScopeBar ? (
        <div {...stylex.props(styles.scopeBar)}>
          <Segmented<ScopeFilter>
            label="Filter MCP servers by scope"
            value={scopeFilter}
            options={[
              { value: 'all', label: `All (${servers.length})` },
              { value: 'global', label: `Global (${servers.filter((s) => (s.scope ?? 'global') === 'global').length})` },
              { value: 'project', label: `Project (${servers.filter((s) => s.scope === 'project').length})` },
            ]}
            onChange={setScopeFilter}
          />
        </div>
      ) : null}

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
                <TextInput label="Server ID" value={draft.id} onChange={(id) => send({ type: 'UPDATE_DRAFT', fields: { id } })} placeholder="e.g. github, linear, executor" isRequired isDisabled={saving} />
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
                <ApexButton variant="primary" type="submit" disabled={saving}>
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
      ) : visibleServers.length === 0 ? (
        <EmptyState icon={<HardDrives size={18} />} title={scopeFilter === 'all' ? 'No MCP servers configured' : `No ${scopeFilter} MCP servers configured`}>
          {scopeFilter === 'project'
            ? 'Add a project-only MCP server above so its tools are only exposed inside that repository.'
            : 'Add a Stdio or HTTP MCP server above, or try the Exa Search, Computer Use, or Executor presets.'}
        </EmptyState>
      ) : (
        <div {...stylex.props(styles.list)}>
          {visibleServers.map((server) => {
            const key = mcpServerKey(server)
            const statusMeta = STATUS_META[server.status]
            const isTestingThis = testing && activeServerKey === key
            const isTogglingThis = toggling && activeServerKey === key
            const isRemovingThis = removing && activeServerKey === key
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
                    <Badge variant="info" label={formatToolCount(server.toolCount)} />
                  </div>
                  <div {...stylex.props(styles.cardActions)}>
                    <ApexButton
                      compact
                      variant="quiet"
                      icon={<ArrowsClockwise size={13} className={isTestingThis ? stylex.props(activityStyles.spin).className : undefined} />}
                      disabled={busy || !server.enabled}
                      onClick={() => void handleTest(server)}
                    >
                      {isTestingThis ? 'Testing…' : 'Test'}
                    </ApexButton>
                    <ApexButton compact variant="quiet" disabled={busy} onClick={() => void handleToggle(server)}>
                      {isTogglingThis ? 'Updating…' : server.enabled ? 'Disable' : 'Enable'}
                    </ApexButton>
                    <ApexButton compact variant="quiet" icon={<Trash size={13} />} disabled={busy} onClick={() => void handleRemove(server)}>
                      {isRemovingThis ? 'Removing…' : 'Remove'}
                    </ApexButton>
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

                {server.status === 'error' && server.lastError ? <Banner status="error" role="alert" title={server.lastError} /> : null}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

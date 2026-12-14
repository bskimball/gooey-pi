import { assign, setup } from 'xstate'
import type { McpHubScope, McpHubServerInput, McpHubServerSummary, McpHubTestResult, McpHubTransport } from '@/types/api'

export interface McpHubFormDraft {
  scope: McpHubScope
  projectPath: string
  transport: McpHubTransport
  id: string
  description: string
  command: string
  argsText: string
  envText: string
  cwd: string
  url: string
  headersText: string
}

export interface McpHubFeedback {
  kind: 'success' | 'error'
  message: string
}

export interface McpHubMachineContext {
  servers: McpHubServerSummary[]
  listError: string
  draft: McpHubFormDraft
  validationError: string
  activeServerKey: string | null
  feedback: McpHubFeedback | null
}

export function mcpServerKey(server: Pick<McpHubServerInput, 'id' | 'scope' | 'projectPath'>): string {
  return server.scope === 'project' ? `project:${server.projectPath ?? ''}:${server.id}` : `global:${server.id}`
}

export const EMPTY_DRAFT: McpHubFormDraft = {
  scope: 'global',
  projectPath: '',
  transport: 'stdio',
  id: '',
  description: '',
  command: '',
  argsText: '',
  envText: '',
  cwd: '',
  url: '',
  headersText: '',
}

export const EXECUTOR_PRESET_DRAFT: McpHubFormDraft = {
  scope: 'global',
  projectPath: '',
  transport: 'http',
  id: 'executor',
  description: 'Executor code-mode MCP gateway',
  command: '',
  argsText: '',
  envText: '',
  cwd: '',
  url: 'http://localhost:4788/mcp',
  headersText: '',
}

export type McpHubMachineEvent =
  | { type: 'LOAD' }
  | { type: 'LOAD_SUCCEEDED'; servers: McpHubServerSummary[] }
  | { type: 'LOAD_FAILED'; error: string }
  | { type: 'OPEN_FORM'; scope?: McpHubScope; projectPath?: string }
  | { type: 'OPEN_EXECUTOR_PRESET'; scope?: McpHubScope; projectPath?: string }
  | { type: 'CLOSE_FORM' }
  | { type: 'UPDATE_DRAFT'; fields: Partial<McpHubFormDraft> }
  | { type: 'SET_VALIDATION_ERROR'; error: string }
  | { type: 'SET_FEEDBACK'; feedback: McpHubFeedback }
  | { type: 'CONNECT_START'; key: string }
  | { type: 'CONNECT_DONE'; result: McpHubTestResult }
  | { type: 'CONNECT_FAILED'; error: string }
  | { type: 'SAVE_START' }
  | { type: 'SAVE_DONE'; result: McpHubTestResult }
  | { type: 'SAVE_FAILED'; error: string }
  | { type: 'TEST_START'; key: string }
  | { type: 'TEST_DONE'; result: McpHubTestResult }
  | { type: 'TEST_FAILED'; error: string }
  | { type: 'TOGGLE_START'; key: string }
  | { type: 'TOGGLE_DONE'; server: McpHubServerSummary }
  | { type: 'TOGGLE_FAILED'; error: string }
  | { type: 'REMOVE_START'; key: string }
  | { type: 'REMOVE_DONE'; key: string }
  | { type: 'REMOVE_FAILED'; error: string }
  | { type: 'UPDATE_CUA_START' }
  | { type: 'UPDATE_CUA_DONE'; server?: McpHubServerSummary; feedback: McpHubFeedback }
  | { type: 'UPDATE_CUA_FAILED'; error: string }
  | { type: 'DISMISS_FEEDBACK' }

export function formatTestFeedback(result: McpHubTestResult): McpHubFeedback {
  if (result.ok) {
    const count = result.server.toolCount
    const noun = count === 1 ? 'tool' : 'tools'
    return {
      kind: 'success',
      message: `Connected — ${count} ${noun} ready via apex_mcp_search`,
    }
  }
  return {
    kind: 'error',
    message: `Could not connect to "${result.server.id}". Check the configuration and credentials, then test again.`,
  }
}

function upsertServer(servers: McpHubServerSummary[], next: McpHubServerSummary): McpHubServerSummary[] {
  const nextKey = mcpServerKey(next)
  const index = servers.findIndex((item) => mcpServerKey(item) === nextKey)
  if (index === -1) return [...servers, next]
  return servers.map((item, idx) => (idx === index ? next : item))
}

function parseLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

function parseKeyValueLines(
  text: string,
  delimiter: '=' | ':',
  label: string,
): { map?: Record<string, string>; error?: string } {
  const lines = parseLines(text)
  if (lines.length === 0) return {}
  const map: Record<string, string> = {}
  for (const line of lines) {
    const index = line.indexOf(delimiter)
    if (index <= 0) {
      return {
        error:
          delimiter === '='
            ? `${label} must use KEY=value format.`
            : `${label} must use Header: value format.`,
      }
    }
    const key = line.slice(0, index).trim()
    const value = line.slice(index + 1).trim()
    if (!key) {
      return { error: `${label} contains an empty key.` }
    }
    map[key] = value
  }
  return { map }
}

const RESERVED_SERVER_IDS = new Set(['__proto__', 'constructor', 'prototype'])

export function buildMcpHubServerInput(draft: McpHubFormDraft): { input?: McpHubServerInput; error?: string } {
  const id = draft.id.trim()
  if (!id) return { error: 'Server ID is required.' }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(id) || RESERVED_SERVER_IDS.has(id)) {
    return { error: 'Server ID must start with a letter or number, be at most 64 characters, and use only letters, numbers, dots, underscores, or hyphens.' }
  }
  const scope: McpHubScope = draft.scope === 'project' ? 'project' : 'global'
  const projectPath = scope === 'project' ? draft.projectPath.trim() : undefined
  if (scope === 'project' && !projectPath) {
    return { error: 'Project path is required for project-only MCP servers.' }
  }
  const description = draft.description.trim() || undefined

  if (draft.transport === 'stdio') {
    const command = draft.command.trim()
    if (!command) return { error: 'Command is required for Stdio servers.' }
    const args = parseLines(draft.argsText)
    const parsedEnv = parseKeyValueLines(draft.envText, '=', 'Environment variables')
    if (parsedEnv.error) return { error: parsedEnv.error }
    const cwd = draft.cwd.trim() || undefined
    return {
      input: {
        id,
        scope,
        ...(projectPath ? { projectPath } : {}),
        transport: 'stdio',
        enabled: true,
        ...(description ? { description } : {}),
        command,
        ...(args.length > 0 ? { args } : {}),
        ...(parsedEnv.map ? { env: parsedEnv.map } : {}),
        ...(cwd ? { cwd } : {}),
      },
    }
  }

  const url = draft.url.trim()
  if (!url) return { error: 'Server URL is required for HTTP servers.' }
  if (!/^https?:\/\/\S+$/i.test(url)) {
    return { error: 'Server URL must start with http:// or https://.' }
  }
  const parsedHeaders = parseKeyValueLines(draft.headersText, ':', 'Headers')
  if (parsedHeaders.error) return { error: parsedHeaders.error }
  return {
    input: {
      id,
      scope,
      ...(projectPath ? { projectPath } : {}),
      transport: 'http',
      enabled: true,
      ...(description ? { description } : {}),
      url,
      ...(parsedHeaders.map ? { headers: parsedHeaders.map } : {}),
    },
  }
}

function scopedDraft(base: McpHubFormDraft, scope?: McpHubScope, projectPath?: string): McpHubFormDraft {
  const nextScope: McpHubScope = scope === 'project' && projectPath?.trim() ? 'project' : 'global'
  return {
    ...base,
    scope: nextScope,
    projectPath: nextScope === 'project' ? (projectPath ?? '') : '',
  }
}

export const mcpHubMachine = setup({
  types: {
    context: {} as McpHubMachineContext,
    events: {} as McpHubMachineEvent,
  },
}).createMachine({
  id: 'mcpHub',
  type: 'parallel',
  context: {
    servers: [],
    listError: '',
    draft: EMPTY_DRAFT,
    validationError: '',
    activeServerKey: null,
    feedback: null,
  },
  states: {
    list: {
      initial: 'idle',
      states: {
        idle: {
          on: {
            LOAD: { target: 'loading', actions: assign({ listError: '' }) },
          },
        },
        loading: {
          on: {
            LOAD_SUCCEEDED: {
              target: 'ready',
              actions: assign({
                servers: ({ event }) => event.servers,
                listError: '',
              }),
            },
            LOAD_FAILED: {
              target: 'error',
              actions: assign({ listError: ({ event }) => event.error }),
            },
          },
        },
        ready: {
          on: {
            LOAD: { target: 'loading', actions: assign({ listError: '' }) },
            LOAD_SUCCEEDED: {
              actions: assign({
                servers: ({ event }) => event.servers,
                listError: '',
              }),
            },
          },
        },
        error: {
          on: {
            LOAD: { target: 'loading', actions: assign({ listError: '' }) },
            LOAD_SUCCEEDED: {
              target: 'ready',
              actions: assign({
                servers: ({ event }) => event.servers,
                listError: '',
              }),
            },
          },
        },
      },
    },
    form: {
      initial: 'closed',
      states: {
        closed: {
          on: {
            OPEN_FORM: {
              target: 'open',
              actions: assign({
                draft: ({ event }) => scopedDraft(EMPTY_DRAFT, event.scope, event.projectPath),
                validationError: '',
              }),
            },
            OPEN_EXECUTOR_PRESET: {
              target: 'open',
              actions: assign({
                draft: ({ event }) => scopedDraft(EXECUTOR_PRESET_DRAFT, event.scope, event.projectPath),
                validationError: '',
              }),
            },
          },
        },
        open: {
          on: {
            CLOSE_FORM: {
              target: 'closed',
              actions: assign({
                draft: EMPTY_DRAFT,
                validationError: '',
              }),
            },
            OPEN_EXECUTOR_PRESET: {
              actions: assign({
                draft: ({ event }) => scopedDraft(EXECUTOR_PRESET_DRAFT, event.scope, event.projectPath),
                validationError: '',
              }),
            },
            UPDATE_DRAFT: {
              actions: assign({
                draft: ({ context, event }) => ({ ...context.draft, ...event.fields }),
                validationError: '',
              }),
            },
            SET_VALIDATION_ERROR: {
              actions: assign({
                validationError: ({ event }) => event.error,
              }),
            },
            SAVE_DONE: {
              target: 'closed',
              actions: assign({
                draft: EMPTY_DRAFT,
                validationError: '',
              }),
            },
          },
        },
      },
    },
    operation: {
      initial: 'idle',
      on: {
        DISMISS_FEEDBACK: {
          actions: assign({ feedback: null }),
        },
        SET_FEEDBACK: {
          actions: assign({ feedback: ({ event }) => event.feedback }),
        },
      },
      states: {
        idle: {
          on: {
            CONNECT_START: {
              target: 'connecting',
              actions: assign({ activeServerKey: ({ event }) => event.key, feedback: null }),
            },
            SAVE_START: {
              target: 'saving',
              actions: assign({ activeServerKey: null, feedback: null, validationError: '' }),
            },
            TEST_START: {
              target: 'testing',
              actions: assign({ activeServerKey: ({ event }) => event.key, feedback: null }),
            },
            TOGGLE_START: {
              target: 'toggling',
              actions: assign({ activeServerKey: ({ event }) => event.key, feedback: null }),
            },
            REMOVE_START: {
              target: 'removing',
              actions: assign({ activeServerKey: ({ event }) => event.key, feedback: null }),
            },
            UPDATE_CUA_START: {
              target: 'updatingCua',
              actions: assign({ activeServerKey: null, feedback: null }),
            },
          },
        },
        connecting: {
          on: {
            CONNECT_DONE: {
              target: 'idle',
              actions: assign({
                servers: ({ context, event }) => upsertServer(context.servers, event.result.server),
                activeServerKey: null,
                feedback: ({ event }) => formatTestFeedback(event.result),
              }),
            },
            CONNECT_FAILED: {
              target: 'idle',
              actions: assign({
                activeServerKey: null,
                feedback: ({ event }) => ({ kind: 'error', message: event.error }),
              }),
            },
          },
        },
        saving: {
          on: {
            SAVE_DONE: {
              target: 'idle',
              actions: assign({
                servers: ({ context, event }) => upsertServer(context.servers, event.result.server),
                activeServerKey: null,
                feedback: ({ event }) => formatTestFeedback(event.result),
              }),
            },
            SAVE_FAILED: {
              target: 'idle',
              actions: assign({
                activeServerKey: null,
                feedback: ({ event }) => ({ kind: 'error', message: event.error }),
              }),
            },
          },
        },
        testing: {
          on: {
            TEST_DONE: {
              target: 'idle',
              actions: assign({
                servers: ({ context, event }) => upsertServer(context.servers, event.result.server),
                activeServerKey: null,
                feedback: ({ event }) => formatTestFeedback(event.result),
              }),
            },
            TEST_FAILED: {
              target: 'idle',
              actions: assign({
                activeServerKey: null,
                feedback: ({ event }) => ({ kind: 'error', message: event.error }),
              }),
            },
          },
        },
        toggling: {
          on: {
            TOGGLE_DONE: {
              target: 'idle',
              actions: assign({
                servers: ({ context, event }) => upsertServer(context.servers, event.server),
                activeServerKey: null,
              }),
            },
            TOGGLE_FAILED: {
              target: 'idle',
              actions: assign({
                activeServerKey: null,
                feedback: ({ event }) => ({ kind: 'error', message: event.error }),
              }),
            },
          },
        },
        removing: {
          on: {
            REMOVE_DONE: {
              target: 'idle',
              actions: assign({
                servers: ({ context, event }) => context.servers.filter((item) => mcpServerKey(item) !== event.key),
                activeServerKey: null,
              }),
            },
            REMOVE_FAILED: {
              target: 'idle',
              actions: assign({
                activeServerKey: null,
                feedback: ({ event }) => ({ kind: 'error', message: event.error }),
              }),
            },
          },
        },
        updatingCua: {
          on: {
            UPDATE_CUA_DONE: {
              target: 'idle',
              actions: assign({
                servers: ({ context, event }) => (event.server ? upsertServer(context.servers, event.server) : context.servers),
                activeServerKey: null,
                feedback: ({ event }) => event.feedback,
              }),
            },
            UPDATE_CUA_FAILED: {
              target: 'idle',
              actions: assign({
                activeServerKey: null,
                feedback: ({ event }) => ({ kind: 'error', message: event.error }),
              }),
            },
          },
        },
      },
    },
  },
})

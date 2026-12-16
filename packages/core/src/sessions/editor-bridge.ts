import { once } from 'node:events'
import { readdir, readFile, stat } from 'node:fs/promises'
import { connect } from 'node:net'
import { join } from 'node:path'
import * as Schema from 'effect/Schema'
import { assign, createActor, fromPromise, setup, toPromise } from 'xstate'
import { DesktopLinkPeer, desktopCanonicalPath, desktopLinksDir } from './desktop-link'

export const EDITOR_BRIDGE_PROTOCOL_VERSION = 2
export const EDITOR_BRIDGE_FILE_PREFIX = 'editor-bridge-'

export function editorBridgeRecordName(pid: number): string {
  return `${EDITOR_BRIDGE_FILE_PREFIX}${pid}.json`
}

const version = Schema.Literal(EDITOR_BRIDGE_PROTOCOL_VERSION)
const token = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/))
const positiveInt = Schema.Int.check(Schema.isGreaterThan(0))
const endpoint = Schema.Struct({
  version,
  pid: positiveInt,
  port: positiveInt.check(Schema.isLessThanOrEqualTo(65535)),
  token,
})
const folder = Schema.Struct({ name: Schema.String, path: Schema.String, uri: Schema.String })
const workspaceFolders = Schema.mutable(Schema.Array(folder))
const position = Schema.Struct({ line: positiveInt, column: positiveInt })
const range = Schema.Struct({ start: position, end: position })
const selection = Schema.Struct({ ...range.fields, text: Schema.String, truncated: Schema.Boolean })
const activeDocument = Schema.Struct({
  uri: Schema.String,
  path: Schema.String,
  relativePath: Schema.optional(Schema.String),
  languageId: Schema.String,
  dirty: Schema.Boolean,
  version: Schema.Finite,
  cursor: position,
  selections: Schema.mutable(Schema.Array(selection)),
})
const tab = Schema.Struct({
  uri: Schema.String,
  path: Schema.optional(Schema.String),
  relativePath: Schema.optional(Schema.String),
  active: Schema.Boolean,
  dirty: Schema.Boolean,
  preview: Schema.Boolean,
})
const context = Schema.Struct({
  capturedAt: Schema.String,
  workspaceFolders,
  active: Schema.NullOr(activeDocument),
  tabs: Schema.mutable(Schema.Array(tab)),
})
const hello = Schema.Struct({ version, token, windowId: Schema.String, appName: Schema.optional(Schema.String), workspaceFolders })
const ask = Schema.Struct({
  path: Schema.String,
  relativePath: Schema.String,
  root: Schema.String,
  languageId: Schema.String,
  startLine: positiveInt,
  endLine: positiveInt,
  selection: Schema.String,
  prompt: Schema.optional(Schema.String),
})
const diagnostics = Schema.Struct({ cwd: Schema.String, path: Schema.optional(Schema.String), uri: Schema.optional(Schema.String) })
const open = Schema.Struct({
  ...diagnostics.fields,
  line: Schema.optional(positiveInt),
  column: Schema.optional(positiveInt),
  endLine: Schema.optional(positiveInt),
  endColumn: Schema.optional(positiveInt),
  preserveFocus: Schema.optional(Schema.Boolean),
})
const read = Schema.Struct({ ...diagnostics.fields, line: Schema.optional(positiveInt), limit: Schema.optional(positiveInt) })

export type EditorBridgeEndpointRecord = typeof endpoint.Type
export type EditorWorkspaceFolder = typeof folder.Type
export type EditorPosition = typeof position.Type
export type EditorRange = typeof range.Type
export type EditorSelection = typeof selection.Type
export type EditorActiveDocument = typeof activeDocument.Type
export type EditorTabInfo = typeof tab.Type
export type EditorBridgeContext = typeof context.Type
export type EditorBridgeHello = typeof hello.Type
export type EditorAskPayload = typeof ask.Type
export type EditorBridgeOpenParams = typeof open.Type
export type EditorBridgeReadParams = typeof read.Type
export type EditorBridgeDiagnosticsParams = typeof diagnostics.Type

export const decodeEditorBridgeEndpoint = Schema.decodeUnknownSync(endpoint)
export const decodeEditorBridgeHello = Schema.decodeUnknownSync(hello)
export const decodeEditorBridgeContext = Schema.decodeUnknownSync(context)
export const decodeEditorAskPayload = Schema.decodeUnknownSync(ask)
export const decodeEditorBridgeOpenParams = Schema.decodeUnknownSync(open)
export const decodeEditorBridgeReadParams = Schema.decodeUnknownSync(read)
export const decodeEditorBridgeDiagnosticsParams = Schema.decodeUnknownSync(diagnostics)

export async function discoverEditorBridgeEndpoints(directory = desktopLinksDir()): Promise<EditorBridgeEndpointRecord[]> {
  const endpoints: EditorBridgeEndpointRecord[] = []
  const root = await desktopCanonicalPath(directory).catch(() => null)
  if (!root) return endpoints
  for (const name of await readdir(root).catch(() => [])) {
    if (!/^editor-bridge-\d+\.json$/.test(name)) continue
    try {
      const file = join(root, name)
      const info = await stat(file)
      if (!info.isFile() || info.size > 4096) continue
      const record = decodeEditorBridgeEndpoint(JSON.parse(await readFile(file, 'utf8')))
      if (name !== editorBridgeRecordName(record.pid)) continue
      process.kill(record.pid, 0)
      endpoints.push(record)
    } catch {
      // A stale, incomplete or inaccessible record must not hide other desktops.
    }
  }
  return endpoints
}

export interface EditorBridgeClient {
  readonly desktopPid: number
  updateWorkspaces(workspaceFolders: EditorWorkspaceFolder[]): void
  pushContext(context: EditorBridgeContext): void
  ask(payload: EditorAskPayload): Promise<void>
  close(): void
}

interface ConnectOptions {
  windowId: string
  appName?: string
  workspaceFolders: EditorWorkspaceFolder[]
  onRequest(method: string, params: Record<string, unknown>): Promise<unknown>
  onDisconnect(reason: string): void
  directory?: string
}

const CONNECT_TIMEOUT_MS = 2000

async function connectEndpoint(record: EditorBridgeEndpointRecord, options: ConnectOptions): Promise<EditorBridgeClient> {
  const socket = connect(record.port, '127.0.0.1')
  const peer = new DesktopLinkPeer(socket)
  try {
    await once(socket, 'connect', { signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS) })
    peer.onRequest = async (method, params) => {
      if (!method.startsWith('editor.')) throw new Error('Unsupported reverse editor method')
      return options.onRequest(method, params)
    }
    const { windowId, appName, workspaceFolders } = options
    const params: EditorBridgeHello = { version: EDITOR_BRIDGE_PROTOCOL_VERSION, token: record.token, windowId, appName, workspaceFolders }
    await peer.request('hello', params, CONNECT_TIMEOUT_MS)
    if (socket.destroyed) throw new Error('Desktop disconnected during hello')
    peer.onClose = (reason) => options.onDisconnect(reason)
    return {
      desktopPid: record.pid,
      updateWorkspaces: (workspaceFolders) => peer.send({ kind: 'event', event: { type: 'workspaces_changed', workspaceFolders } }),
      pushContext: (context) => peer.send({ kind: 'event', event: { type: 'context_changed', context } }),
      async ask(payload) {
        await peer.request('ask', payload)
      },
      close() {
        peer.onClose = () => undefined
        peer.close()
      },
    }
  } catch (error) {
    peer.close()
    throw error
  }
}

interface ConnectionAttempt {
  options: ConnectOptions
  endpoints: EditorBridgeEndpointRecord[]
}

const connection = setup({
  types: {} as {
    input: ConnectionAttempt
    context: ConnectionAttempt & { client: EditorBridgeClient | null }
    output: EditorBridgeClient | null
  },
  actors: {
    connect: fromPromise(({ input }: { input: ConnectionAttempt }) => connectEndpoint(input.endpoints[0], input.options)),
  },
}).createMachine({
  context: ({ input }) => ({ ...input, client: null }),
  initial: 'next',
  states: {
    next: { always: [{ guard: ({ context }) => context.endpoints.length > 0, target: 'connecting' }, { target: 'done' }] },
    connecting: {
      invoke: {
        src: 'connect',
        input: ({ context }) => context,
        onDone: { target: 'done', actions: assign({ client: ({ event }) => event.output }) },
        onError: { target: 'next', actions: assign({ endpoints: ({ context }) => context.endpoints.slice(1) }) },
      },
    },
    done: { type: 'final' },
  },
  output: ({ context }) => context.client,
})

export async function connectEditorBridge(options: ConnectOptions): Promise<EditorBridgeClient | null> {
  const endpoints = await discoverEditorBridgeEndpoints(options.directory)
  const actor = createActor(connection, { input: { options, endpoints } })
  return toPromise(actor.start())
}

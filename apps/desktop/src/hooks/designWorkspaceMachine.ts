import { assign, setup } from 'xstate'
import type { DesignAssetPayload, DesignBoardBundle, DesignBundle, DesignFrameDiagnostics, DesignPin, DesignSelection, DesignWorkspaceInfo } from '@/types/api'

interface HistoryStack {
  past: string[]
  future: string[]
}

const MAX_HISTORY = 50

interface WorkspaceList {
  workspaces: DesignWorkspaceInfo[]
  root: string
  scope: 'project' | 'global'
}

interface WorkspaceContext extends WorkspaceList {
  activeWorkspace: DesignWorkspaceInfo | null
  activeFile: string | null
  boards: Record<string, DesignBoardBundle>
  bundles: Record<string, DesignBundle>
  imageAssets: Record<string, DesignAssetPayload>
  selection: DesignSelection | null
  pins: DesignPin[]
  frameDiagnostics: Record<string, DesignFrameDiagnostics>
  history: Record<string, HistoryStack>
  error: string | null
  sendSignal: number
  focusSignal: number
}

type WorkspaceEvent =
  | { type: 'LOAD_STARTED' }
  | { type: 'WORKSPACES_LOADED'; list: WorkspaceList }
  | { type: 'WORKSPACE_OPENED'; workspace: DesignWorkspaceInfo; preferredFile?: string }
  | { type: 'WORKSPACE_UPDATED'; workspace: DesignWorkspaceInfo }
  | { type: 'WORKSPACE_REMOVED' }
  | { type: 'FRAME_DELETED'; workspace: DesignWorkspaceInfo; file: string }
  | { type: 'FRAME_RENAMED'; workspace: DesignWorkspaceInfo; oldFile: string; newFile: string }
  | { type: 'LOAD_FAILED'; error: string }
  | { type: 'SELECT_FILE'; file: string | null }
  | { type: 'SET_SELECTION'; selection: DesignSelection | null }
  | { type: 'SET_PINS'; pins: DesignPin[] }
  | { type: 'SET_FRAME_DIAGNOSTICS'; file: string; diagnostics: DesignFrameDiagnostics }
  | { type: 'BUNDLE_UPDATED'; file: string; bundle: DesignBundle }
  | { type: 'BOARD_UPDATED'; file: string; board: DesignBoardBundle }
  | { type: 'FRAME_CONTENTS_LOADED'; boards?: WorkspaceContext['boards']; bundles: WorkspaceContext['bundles']; imageAssets: WorkspaceContext['imageAssets'] }
  | { type: 'IMAGE_ASSET_UPDATED'; file: string; asset: DesignAssetPayload }
  | { type: 'PUSH_HISTORY'; file: string; html: string; direction: 'past' | 'future' }
  | { type: 'UNDO' | 'REDO' }
  | { type: 'TRIGGER_SEND' | 'TRIGGER_FOCUS' }
  | { type: 'RESET'; sessionOnly?: boolean }

function initialContext(): WorkspaceContext {
  return {
    workspaces: [],
    root: '',
    scope: 'global',
    activeWorkspace: null,
    activeFile: null,
    boards: {},
    bundles: {},
    imageAssets: {},
    selection: null,
    pins: [],
    frameDiagnostics: {},
    history: {},
    error: null,
    sendSignal: 0,
    focusSignal: 0,
  }
}

function updateWorkspace(context: WorkspaceContext, workspace: DesignWorkspaceInfo) {
  return {
    activeWorkspace: workspace,
    workspaces: context.workspaces.map((ws) => ws.slug === workspace.slug ? workspace : ws),
  }
}

function moveFile<T>(entries: Record<string, T>, file: string, to?: string, transform?: (entry: T) => T) {
  if (!Object.hasOwn(entries, file)) return entries
  const { [file]: entry, ...rest } = entries
  if (to) rest[to] = transform ? transform(entry) : entry
  return rest
}

function pushPast(stack: HistoryStack, html: string) {
  return [...stack.past.slice(-(MAX_HISTORY - 1)), html]
}

function pushFuture(stack: HistoryStack, html: string) {
  return [html, ...stack.future.slice(0, MAX_HISTORY - 1)]
}

function moveHistory(context: WorkspaceContext, undo: boolean) {
  const file = context.activeFile
  if (!file) return {}
  const stack = context.history[file]
  const current = context.bundles[file]
  if (!current || !stack || !(undo ? stack.past : stack.future).length) return {}
  const next = undo ? { past: stack.past.slice(0, -1), future: pushFuture(stack, current.html) } : { past: pushPast(stack, current.html), future: stack.future.slice(1) }
  return { history: { ...context.history, [file]: next } }
}

export const designWorkspaceMachine = setup<WorkspaceContext, WorkspaceEvent>({}).createMachine({
  id: 'designWorkspace',
  context: initialContext,
  initial: 'idle',
  states: {
    idle: {},
    loading: {},
    ready: {},
    error: {},
  },
  on: {
    LOAD_STARTED: { target: '.loading', actions: assign({ error: null }) },
    // A concurrent list refresh can finish before readWorkspace. Keep loading through frame reads.
    WORKSPACE_OPENED: {
      target: '.loading',
      actions: assign(({ context, event: { workspace, preferredFile } }) => ({
        boards: workspace.path === context.activeWorkspace?.path ? context.boards : {},
        activeWorkspace: workspace,
        activeFile: preferredFile && workspace.frames.some((frame) => frame.file === preferredFile) ? preferredFile : (workspace.frames[0]?.file ?? null),
        selection: null,
        frameDiagnostics: {},
        history: {},
        error: null,
      })),
    },
    WORKSPACES_LOADED: {
      target: '.ready',
      actions: assign(({ event: { list } }) => ({ root: list.root, scope: list.scope, workspaces: list.workspaces, error: null })),
    },
    LOAD_FAILED: { target: '.error', actions: assign(({ event }) => ({ error: event.error })) },
    WORKSPACE_UPDATED: { actions: assign(({ context, event }) => updateWorkspace(context, event.workspace)) },
    WORKSPACE_REMOVED: {
      actions: assign({ activeWorkspace: null, activeFile: null, boards: {}, bundles: {}, imageAssets: {}, selection: null, frameDiagnostics: {} }),
    },
    FRAME_DELETED: {
      actions: assign(({ context, event }) => ({
        ...updateWorkspace(context, event.workspace),
        boards: moveFile(context.boards, event.file),
        bundles: moveFile(context.bundles, event.file),
        imageAssets: moveFile(context.imageAssets, event.file),
        frameDiagnostics: moveFile(context.frameDiagnostics, event.file),
        history: moveFile(context.history, event.file),
        activeFile: context.activeFile === event.file ? (event.workspace.frames[0]?.file ?? null) : context.activeFile,
        selection: context.selection?.file === event.file ? null : context.selection,
        pins: context.pins.filter((pin) => pin.workspace !== event.workspace.slug || pin.file !== event.file),
      })),
    },
    FRAME_RENAMED: {
      actions: assign(({ context, event: { workspace, oldFile, newFile } }) => ({
        ...updateWorkspace(context, workspace),
        activeFile: context.activeFile === oldFile ? newFile : context.activeFile,
        selection: context.selection?.file === oldFile ? { ...context.selection, file: newFile } : context.selection,
        pins: context.pins.map((pin) => (pin.workspace === workspace.slug && pin.file === oldFile ? { ...pin, file: newFile } : pin)),
        boards: moveFile(context.boards, oldFile, newFile, (b) => ({ ...b, file: newFile })),
        bundles: moveFile(context.bundles, oldFile, newFile, (bundle) => ({ ...bundle, file: newFile })),
        imageAssets: moveFile(context.imageAssets, oldFile, newFile),
        frameDiagnostics: moveFile(context.frameDiagnostics, oldFile, newFile),
        history: moveFile(context.history, oldFile, newFile),
      })),
    },
    SELECT_FILE: { actions: assign(({ event }) => ({ activeFile: event.file })) },
    SET_SELECTION: { actions: assign(({ event }) => ({ selection: event.selection })) },
    SET_PINS: { actions: assign(({ event }) => ({ pins: event.pins })) },
    SET_FRAME_DIAGNOSTICS: {
      actions: assign(({ context, event }) => ({
        frameDiagnostics: { ...context.frameDiagnostics, [event.file]: event.diagnostics },
      })),
    },
    BUNDLE_UPDATED: {
      actions: assign(({ context, event }) => ({ bundles: { ...context.bundles, [event.file]: event.bundle } })),
    },
    BOARD_UPDATED: { actions: assign(({ context, event }) => ({ boards: { ...context.boards, [event.file]: event.board } })) },
    FRAME_CONTENTS_LOADED: { actions: assign(({ event }) => ({ boards: event.boards ?? {}, bundles: event.bundles, imageAssets: event.imageAssets })) },
    IMAGE_ASSET_UPDATED: {
      actions: assign(({ context, event }) => ({ imageAssets: { ...context.imageAssets, [event.file]: event.asset } })),
    },
    PUSH_HISTORY: {
      actions: assign(({ context, event }) => {
        const stack = context.history[event.file] ?? { past: [], future: [] }
        const next = event.direction === 'past' ? { past: pushPast(stack, event.html), future: [] } : { past: stack.past, future: pushFuture(stack, event.html) }
        return { history: { ...context.history, [event.file]: next } }
      }),
    },
    UNDO: { actions: assign(({ context }) => moveHistory(context, true)) },
    REDO: { actions: assign(({ context }) => moveHistory(context, false)) },
    TRIGGER_SEND: { actions: assign(({ context }) => ({ sendSignal: context.sendSignal + 1 })) },
    TRIGGER_FOCUS: { actions: assign(({ context }) => ({ focusSignal: context.focusSignal + 1 })) },
    RESET: [
      { guard: ({ event }) => Boolean(event.sessionOnly), actions: assign({ selection: null, pins: [] }) },
      {
        target: '.idle',
        actions: assign(({ context }) => ({ ...initialContext(), sendSignal: context.sendSignal, focusSignal: context.focusSignal })),
      },
    ],
  },
})

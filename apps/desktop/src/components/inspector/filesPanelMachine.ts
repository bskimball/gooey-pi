import { assign, fromPromise, setup } from 'xstate'
import { invalidateProjectFileIndex } from '@/hooks/useProjectFileIndex'
import { errorMessage } from '@/lib/errors'
import type { ApexApi, HarnessId } from '@/types/api'
import type { DropTargetInfo, FileTreeNode } from './fileTree'

export const DRAG_EXPAND_DELAY_MS = 550

export type FileMutationKind = 'file' | 'directory'

export interface ExpandedRemap {
  root: string
  oldPath: string
  newPath: string
}

export type FilesPanelViewState = { expandedIds: Set<string>; query: string; scrollTop: number }

interface TreeContext {
  loadToken: number
  query: string
  treeRoots: FileTreeNode[]
  expandedIds: Set<string>
  error: string
  skipped: number
  visibleLimit: number
  selectedFile: FileTreeNode | null
  createKind: FileMutationKind
  targetRoot: string
  parentPath: string
  targetNode: FileTreeNode | null
  nameInput: string
  mutationError: string
  dragSource: FileTreeNode | null
  dropTarget: DropTargetInfo | null
  hoverExpandId: string | null
  actionError: { operation: 'move' | 'duplicate' | 'copy'; message: string } | null
}

type TreeEvent =
  | { type: 'LOAD' }
  | { type: 'REFRESH' }
  | { type: 'CLEAR' }
  | {
      type: 'LOADED'
      token: number
      treeRoots: FileTreeNode[]
      skipped: number
      ensureExpandedIds?: readonly string[]
      remapExpanded?: ExpandedRemap
    }
  | { type: 'FAILED'; token: number; error: string }
  | { type: 'QUERY'; query: string }
  | { type: 'SELECT'; file: FileTreeNode | null }
  | { type: 'TOGGLE'; id: string }
  | { type: 'EXPAND'; ids: Set<string> }
  | { type: 'MORE'; count: number }
  | { type: 'OPEN_CREATE'; kind: FileMutationKind; root: string; parentPath: string }
  | ({ type: 'DUPLICATE' } & DuplicateInput)
  | { type: 'COPY_ERROR'; error: string }
  | { type: 'REVEAL'; ids: string[]; limit: number }
  | { type: 'OPEN_RENAME'; node: FileTreeNode }
  | { type: 'OPEN_DELETE'; node: FileTreeNode }
  | { type: 'SET_TARGET_ROOT'; root: string }
  | { type: 'SET_NAME_INPUT'; value: string }
  | { type: 'SUBMIT_MUTATION' }
  | { type: 'MUTATION_SUCCESS' }
  | { type: 'MUTATION_ERROR'; error: string }
  | { type: 'CLOSE_MUTATION' }
  | { type: 'DRAG_START'; node: FileTreeNode }
  | { type: 'DRAG_OVER'; target: DropTargetInfo | null; hoverExpandId: string | null }
  | { type: 'DRAG_CLEAR_TARGET' }
  | { type: 'DRAG_DROP' }
  | { type: 'DRAG_END' }
  | { type: 'MOVE_SUCCESS' }
  | { type: 'MOVE_ERROR'; error: string }
  | { type: 'DISMISS_ACTION_ERROR' }

function emptyMutation() {
  return {
    createKind: 'file' as FileMutationKind,
    targetRoot: '',
    parentPath: '',
    targetNode: null as FileTreeNode | null,
    nameInput: '',
    mutationError: '',
  }
}

function emptyDrag() {
  return {
    dragSource: null as FileTreeNode | null,
    dropTarget: null as DropTargetInfo | null,
    hoverExpandId: null as string | null,
    actionError: null,
  }
}

function emptyTree(loadToken: number) {
  return {
    loadToken,
    treeRoots: [] as FileTreeNode[],
    expandedIds: new Set<string>(),
    error: '',
    skipped: 0,
    visibleLimit: 1_000,
    selectedFile: null as FileTreeNode | null,
    ...emptyMutation(),
    ...emptyDrag(),
  }
}

function sameDropTarget(a: DropTargetInfo | null, b: DropTargetInfo | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.root === b.root && a.dirPath === b.dirPath && a.nextPath === b.nextPath && a.highlightId === b.highlightId
}

function collectValidDirectoryIds(nodes: readonly FileTreeNode[]): Set<string> {
  const ids = new Set<string>()
  const visit = (list: readonly FileTreeNode[]) => {
    for (const node of list) {
      if (node.type === 'directory') {
        ids.add(node.id)
        visit(node.children)
      }
    }
  }
  visit(nodes)
  return ids
}

function reconcileExpandedIds(
  current: ReadonlySet<string>,
  treeRoots: readonly FileTreeNode[],
  ensureExpandedIds?: readonly string[],
  remap?: ExpandedRemap,
): Set<string> {
  const validIds = collectValidDirectoryIds(treeRoots)
  const next = new Set<string>()
  const oldExact = remap ? `${remap.root}\0${remap.oldPath}` : null
  const oldPrefix = remap ? `${remap.root}\0${remap.oldPath}/` : null

  for (const id of current) {
    let mapped = id
    if (remap && oldExact && oldPrefix) {
      if (id === oldExact) {
        mapped = `${remap.root}\0${remap.newPath}`
      } else if (id.startsWith(oldPrefix)) {
        mapped = `${remap.root}\0${remap.newPath}${id.slice(oldExact.length)}`
      }
    }
    if (validIds.has(mapped)) next.add(mapped)
  }

  if (ensureExpandedIds) {
    for (const id of ensureExpandedIds) {
      if (validIds.has(id)) next.add(id)
    }
  }

  return next
}

type TreeInput = Partial<Pick<TreeContext, 'expandedIds' | 'query' | 'treeRoots' | 'skipped' | 'visibleLimit'>>
type DuplicateInput = { node: FileTreeNode; harness: HarnessId; onSuccess(path: string): void }
const treeTypes: { input?: TreeInput; context?: TreeContext; events?: TreeEvent } = {}
export const filesPanelMachine = setup({
  types: treeTypes,
  actors: {
    duplicate: fromPromise<void, DuplicateInput>(async ({ input: { node, harness, onSuccess }, signal }) => {
      const copy = await window.apex!.projects.duplicatePath(node.root, node.path, harness)
      invalidateProjectFileIndex(node.root, harness)
      if (!signal.aborted) onSuccess(copy.path)
    }),
  },
  actions: {
    resetTree: assign(({ context }) => emptyTree(context.loadToken + 1)),
    beginRefresh: assign(({ context }) => ({ loadToken: context.loadToken + 1, error: '' })),
    applyLoaded: assign(({ context, event }) => {
      if (event.type !== 'LOADED') return {}
      return {
        treeRoots: event.treeRoots,
        skipped: event.skipped,
        error: '',
        expandedIds: reconcileExpandedIds(
          context.expandedIds,
          event.treeRoots,
          event.ensureExpandedIds,
          event.remapExpanded,
        ),
      }
    }),
    clearMutation: assign(() => emptyMutation()),
    clearDrag: assign(() => ({
      dragSource: null,
      dropTarget: null,
      hoverExpandId: null,
    })),
    expandHoveredDir: assign(({ context }) => {
      if (!context.hoverExpandId) return { hoverExpandId: null }
      const expandedIds = new Set(context.expandedIds)
      expandedIds.add(context.hoverExpandId)
      return { expandedIds, hoverExpandId: null }
    }),
  },
  guards: {
    current: ({ context, event }) => 'token' in event && event.token === context.loadToken,
    dragHoverChanged: ({ context, event }) =>
      event.type === 'DRAG_OVER' &&
      (!sameDropTarget(context.dropTarget, event.target) || context.hoverExpandId !== event.hoverExpandId),
    needsExpandTimer: ({ context, event }) =>
      event.type === 'DRAG_OVER' &&
      event.hoverExpandId !== null &&
      event.hoverExpandId !== context.hoverExpandId,
    keepsExpandTimer: ({ context, event }) =>
      event.type === 'DRAG_OVER' &&
      event.hoverExpandId !== null &&
      event.hoverExpandId === context.hoverExpandId,
  },
}).createMachine({
  id: 'filesPanel',
  type: 'parallel',
  context: ({ input }) => ({ ...emptyTree(0), query: '', ...input }),
  on: {
    LOAD: {
      target: ['#filesPanel.tree.loading', '#filesPanel.mutation.none', '#filesPanel.drag.idle'],
      actions: 'beginRefresh',
    },
    CLEAR: {
      target: ['#filesPanel.tree.idle', '#filesPanel.mutation.none', '#filesPanel.drag.idle'],
      actions: 'resetTree',
    },
    REFRESH: { target: '#filesPanel.tree.refreshing', actions: 'beginRefresh' },
    COPY_ERROR: { actions: assign({ actionError: ({ event }) => ({ operation: 'copy' as const, message: event.error }) }) },
    REVEAL: {
      actions: assign(({ context, event }) => ({
        query: '',
        expandedIds: new Set([...context.expandedIds, ...event.ids]),
        visibleLimit: Math.max(context.visibleLimit, event.limit),
      })),
    },
    QUERY: { actions: assign({ query: ({ event }) => event.query }) },
    SELECT: { actions: assign({ selectedFile: ({ event }) => event.file }) },
    EXPAND: { actions: assign({ expandedIds: ({ event }) => new Set(event.ids) }) },
    TOGGLE: {
      actions: assign(({ context, event }) => {
        const expandedIds = new Set(context.expandedIds)
        if (expandedIds.has(event.id)) expandedIds.delete(event.id)
        else expandedIds.add(event.id)
        return { expandedIds }
      }),
    },
    MORE: { actions: assign({ visibleLimit: ({ context, event }) => Math.min(event.count, context.visibleLimit + 1_000) }) },
    DISMISS_ACTION_ERROR: { actions: assign({ actionError: null }) },
  },
  states: {
    tree: {
      initial: 'idle',
      states: {
        idle: {},
        loading: {
          on: {
            LOADED: { guard: 'current', target: 'loaded', actions: 'applyLoaded' },
            FAILED: { guard: 'current', target: 'error', actions: assign({ error: ({ event }) => event.error }) },
          },
        },
        refreshing: {
          on: {
            LOADED: { guard: 'current', target: 'loaded', actions: 'applyLoaded' },
            FAILED: { guard: 'current', target: 'error', actions: assign({ error: ({ event }) => event.error }) },
          },
        },
        loaded: {},
        error: {},
      },
    },
    mutation: {
      initial: 'none',
      states: {
        none: {
          on: {
            DUPLICATE: { target: 'duplicating', actions: assign({ actionError: null }) },
            OPEN_CREATE: {
              target: 'create',
              actions: assign(({ event }) => ({
                createKind: event.kind,
                targetRoot: event.root,
                parentPath: event.parentPath,
                targetNode: null,
                nameInput: '',
                mutationError: '',
                actionError: null,
              })),
            },
            OPEN_RENAME: {
              target: 'rename',
              actions: assign(({ event }) => ({
                targetNode: event.node,
                targetRoot: event.node.root,
                nameInput: event.node.name,
                mutationError: '',
                actionError: null,
              })),
            },
            OPEN_DELETE: {
              target: 'delete',
              actions: assign(({ event }) => ({
                targetNode: event.node,
                targetRoot: event.node.root,
                mutationError: '',
                actionError: null,
              })),
            },
          },
        },
        duplicating: {
          invoke: {
            src: 'duplicate',
            input: ({ event }) => {
              if (event.type !== 'DUPLICATE') throw new Error('Missing duplicate source')
              return event
            },
            onDone: 'none',
            onError: {
              target: 'none',
              actions: assign({ actionError: ({ event }) => ({ operation: 'duplicate' as const, message: `Unable to duplicate item: ${errorMessage(event.error)}` }) }),
            },
          },
        },
        create: {
          initial: 'editing',
          states: {
            editing: {
              on: {
                SET_TARGET_ROOT: { actions: assign(({ event }) => ({ targetRoot: event.root, mutationError: '' })) },
                SET_NAME_INPUT: { actions: assign(({ event }) => ({ nameInput: event.value, mutationError: '' })) },
                SUBMIT_MUTATION: { target: 'submitting', actions: assign({ mutationError: '' }) },
                CLOSE_MUTATION: { target: '#filesPanel.mutation.none', actions: 'clearMutation' },
              },
            },
            submitting: {
              on: {
                MUTATION_SUCCESS: { target: '#filesPanel.mutation.none', actions: 'clearMutation' },
                MUTATION_ERROR: { target: 'editing', actions: assign(({ event }) => ({ mutationError: event.error })) },
              },
            },
          },
        },
        rename: {
          initial: 'editing',
          states: {
            editing: {
              on: {
                SET_NAME_INPUT: { actions: assign(({ event }) => ({ nameInput: event.value, mutationError: '' })) },
                SUBMIT_MUTATION: { target: 'submitting', actions: assign({ mutationError: '' }) },
                CLOSE_MUTATION: { target: '#filesPanel.mutation.none', actions: 'clearMutation' },
              },
            },
            submitting: {
              on: {
                MUTATION_SUCCESS: { target: '#filesPanel.mutation.none', actions: 'clearMutation' },
                MUTATION_ERROR: { target: 'editing', actions: assign(({ event }) => ({ mutationError: event.error })) },
              },
            },
          },
        },
        delete: {
          initial: 'confirming',
          states: {
            confirming: {
              on: {
                SUBMIT_MUTATION: { target: 'submitting', actions: assign({ mutationError: '' }) },
                CLOSE_MUTATION: { target: '#filesPanel.mutation.none', actions: 'clearMutation' },
              },
            },
            submitting: {
              on: {
                MUTATION_SUCCESS: { target: '#filesPanel.mutation.none', actions: 'clearMutation' },
                MUTATION_ERROR: { target: 'confirming', actions: assign(({ event }) => ({ mutationError: event.error })) },
              },
            },
          },
        },
      },
    },
    drag: {
      initial: 'idle',
      states: {
        idle: {
          on: {
            DRAG_START: {
              target: 'dragging',
              actions: assign(({ event }) => ({
                dragSource: event.node,
                dropTarget: null,
                hoverExpandId: null,
                actionError: null,
              })),
            },
          },
        },
        dragging: {
          initial: 'active',
          on: {
            DRAG_OVER: [
              {
                guard: 'needsExpandTimer',
                target: '.expanding',
                reenter: true,
                actions: assign(({ event }) => ({
                  dropTarget: event.target,
                  hoverExpandId: event.hoverExpandId,
                })),
              },
              {
                guard: 'keepsExpandTimer',
                actions: assign(({ event }) => ({
                  dropTarget: event.target,
                })),
              },
              {
                guard: 'dragHoverChanged',
                target: '.active',
                actions: assign(({ event }) => ({
                  dropTarget: event.target,
                  hoverExpandId: null,
                })),
              },
            ],
            DRAG_CLEAR_TARGET: {
              target: '.active',
              actions: assign({ dropTarget: null, hoverExpandId: null }),
            },
            DRAG_DROP: {
              target: 'moving',
              actions: assign({ dropTarget: null, hoverExpandId: null, actionError: null }),
            },
            DRAG_END: {
              target: 'idle',
              actions: 'clearDrag',
            },
          },
          states: {
            active: {},
            expanding: {
              after: {
                [DRAG_EXPAND_DELAY_MS]: {
                  target: 'active',
                  actions: 'expandHoveredDir',
                },
              },
            },
          },
        },
        moving: {
          on: {
            MOVE_SUCCESS: {
              target: 'idle',
              actions: assign({ dragSource: null, dropTarget: null, hoverExpandId: null, actionError: null }),
            },
            MOVE_ERROR: {
              target: 'idle',
              actions: assign(({ event }) => ({
                dragSource: null,
                dropTarget: null,
                hoverExpandId: null,
                actionError: { operation: 'move' as const, message: `Unable to move item: ${event.error}` },
              })),
            },
          },
        },
      },
    },
  },
})

type FileInput = { root: string; path: string; harness: HarnessId }
type Content = Awaited<ReturnType<ApexApi['projects']['readTextFile']>>
interface FileContext extends FileInput {
  revision: number
  content: Content | undefined
  error: string
}
const types: { input?: FileInput; context?: FileContext; events?: { type: 'RETRY' } } = {}

export const currentFilePreviewMachine = setup({
  types,
  actors: {
    read: fromPromise<Content, FileInput>(async ({ input }) => {
      if (!window.apex) throw new Error('File preview is available in the desktop app.')
      return window.apex.projects.readTextFile(input.root, input.path, input.harness)
    }),
  },
}).createMachine({
  id: 'currentFilePreview',
  initial: 'loading',
  context: ({ input }) => ({ ...input, revision: 0, content: undefined, error: '' }),
  states: {
    loading: {
      invoke: {
        src: 'read',
        input: ({ context }) => context,
        onDone: { target: 'loaded', actions: assign({ content: ({ event }) => event.output }) },
        onError: { target: 'error', actions: assign({ error: ({ event }) => errorMessage(event.error) }) },
      },
    },
    loaded: {},
    error: {
      on: { RETRY: { target: 'loading', actions: assign({ revision: ({ context }) => context.revision + 1, error: '' }) } },
    },
  },
})

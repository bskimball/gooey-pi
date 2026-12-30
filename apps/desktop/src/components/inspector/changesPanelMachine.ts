import type { CreatePrInput, GitCommit, GitFileChange, GitPrStatus } from '@/types/api'
import { errorMessage } from '@/lib/errors'
import { assign, fromPromise, setup, type SnapshotFrom } from 'xstate'

export type DiffScope = 'unstaged' | 'staged' | 'branch' | 'commits'

function fnv1a(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36)
}

export function diffFingerprintPrefix(scope: DiffScope, file: GitFileChange | undefined): string {
  if (!file) return `${scope}|missing`
  return `${scope}|${file.status}|${file.staged ? '1' : '0'}|${file.additions}|${file.deletions}`
}

export function diffFingerprint(scope: DiffScope, file: GitFileChange | undefined, diffText?: string): string {
  const prefix = diffFingerprintPrefix(scope, file)
  return diffText !== undefined ? `${prefix}|${fnv1a(diffText)}` : prefix
}

export function isFileViewed(
  viewedByFile: Record<string, string>,
  scope: DiffScope,
  file: GitFileChange | undefined,
  diffText?: string,
): boolean {
  if (!file) return false
  const stored = viewedByFile[file.path]
  if (!stored) return false
  if (diffText !== undefined) return stored === diffFingerprint(scope, file, diffText)
  const prefix = diffFingerprintPrefix(scope, file)
  return stored === prefix || stored.startsWith(`${prefix}|`)
}

function isStoredDiffStale(stored: string, diffText: string, nextFingerprint?: string): boolean {
  if (nextFingerprint !== undefined) return stored !== nextFingerprint
  const parts = stored.split('|')
  if (parts.length < 6) return false
  return parts[parts.length - 1] !== fnv1a(diffText)
}

function invalidateStaleViewed(
  viewedByFile: Record<string, string>,
  path: string | undefined,
  diffText: string,
  nextFingerprint?: string,
): Record<string, string> {
  if (!path) return viewedByFile
  const stored = viewedByFile[path]
  if (!stored || !isStoredDiffStale(stored, diffText, nextFingerprint)) return viewedByFile
  const next = { ...viewedByFile }
  delete next[path]
  return next
}

interface History {
  files: GitFileChange[]
  commits: GitCommit[]
  sha?: string
  baseRef?: string
  truncated?: boolean
}
const emptyHistory: History = { files: [], commits: [] }
export type PanelState = SnapshotFrom<typeof changesPanelMachine>
export type PanelSend = (event: ChangesPanelEvent) => void
export type Anchor = { path: string; scope: string; location: string; snippet: string }
export type ReviewComment = Anchor & { message: string }


export interface ChangesPanelInput {
  cwd?: string
  initialSelectedPath?: string
}

export interface ChangesPanelContext {
  cwd: string
  history: History
  pr?: GitPrStatus['pr']
  comments: ReviewComment[]
  anchor?: Anchor
  query: string
  match: number
  scope: DiffScope
  selectedPath: string | undefined
  diff: string
  requestId: number
  commitMessage: string
  confirmUndoTarget: string | null
  actionError: string
  viewedByFile: Record<string, string>
}

export type ChangesPanelEvent =
  | { type: 'SET_SCOPE'; scope: DiffScope }
  | { type: 'SELECT_COMMIT'; sha: string }
  | { type: 'REFRESH_HISTORY' }
  | { type: 'PUSH' } | { type: 'PR' } | { type: 'CREATE_PR'; input: CreatePrInput }
  | { type: 'CLOSE_PR' }
  | { type: 'FIND' } | { type: 'CLOSE_FIND' } | { type: 'QUERY'; query: string }
  | { type: 'MATCH'; match: number }
  | { type: 'COMMENT'; anchor: Anchor } | { type: 'CANCEL_COMMENT' }
  | { type: 'ADD_COMMENT'; comment: ReviewComment } | { type: 'CLEAR_COMMENTS' }
  | { type: 'SELECT_PATH'; path: string | undefined }
  | { type: 'DIFF_LOAD_START'; requestId: number }
  | { type: 'DIFF_LOAD_SUCCESS'; requestId: number; diff: string; fingerprint?: string }
  | { type: 'DIFF_LOAD_ERROR'; requestId: number }
  | { type: 'DIFF_SET_STATIC'; diff: string; fingerprint?: string }
  | { type: 'TOGGLE_VIEWED'; path: string; fingerprint: string }
  | { type: 'CLEAR_VIEWED' }
  | { type: 'OPEN_COMMIT' }
  | { type: 'SET_COMMIT_MESSAGE'; message: string }
  | { type: 'FILL_COMMIT_SUMMARY'; summary: string }
  | { type: 'COMMIT_SUBMIT' }
  | { type: 'COMMIT_SUCCESS' }
  | { type: 'COMMIT_ERROR'; error: string }
  | { type: 'OPEN_CONFIRM_UNDO'; path: string }
  | { type: 'CONFIRM_UNDO_SUBMIT' }
  | { type: 'CONFIRM_UNDO_SUCCESS' }
  | { type: 'CONFIRM_UNDO_ERROR'; error: string }
  | { type: 'CLOSE_MODAL' }
  | { type: 'MUTATE_START' }
  | { type: 'MUTATE_ERROR'; error: string }

export const changesPanelMachine = setup({
  types: {
    input: {} as ChangesPanelInput | undefined,
    context: {} as ChangesPanelContext,
    events: {} as ChangesPanelEvent,
  },
  actions: { refreshGit: () => undefined as void },
  actors: {
    history: fromPromise<History, ChangesPanelContext>(async ({ input: { cwd, scope, history } }) => {
      if (scope === 'branch') {
        const result = await window.apex.git.branchDiff(cwd)
        if (result.error) throw new Error(result.error)
        return { files: result.files, commits: [], baseRef: result.baseRef, truncated: result.truncated }
      }
      const commits = history.commits.length ? history.commits : await window.apex.git.commits(cwd)
      const sha = history.sha ?? commits[0]?.sha
      if (!sha) return emptyHistory
      const result = await window.apex.git.commitDiff(cwd, sha)
      if (result.error) throw new Error(result.error)
      return { commits, sha, files: result.files, truncated: result.truncated }
    }),
    push: fromPromise<void, string>(async ({ input }) => {
      const result = await window.apex.git.push(input)
      if (!result.ok) throw new Error(result.output || 'Push failed.')
    }),
    pr: fromPromise<GitPrStatus['pr'], { cwd: string; create?: CreatePrInput }>(async ({ input }) => {
      const result = input.create ? await window.apex.git.createPr(input.cwd, input.create) : await window.apex.git.prStatus(input.cwd)
      if (result.error || !result.available || !result.authenticated) throw new Error(result.error || 'Sign in with GitHub CLI.')
      if (result.pr && await window.apex.app.openExternal(result.pr.url) === false) {
        throw new Error('Could not open pull request ' + result.pr.url)
      }
      return result.pr
    }),
  },
  guards: {
    isCurrentRequest: ({ context, event }) =>
      (event.type === 'DIFF_LOAD_SUCCESS' || event.type === 'DIFF_LOAD_ERROR') &&
      event.requestId === context.requestId,
    hasStaticDiff: ({ event }) =>
      event.type === 'DIFF_SET_STATIC' && event.diff.length > 0,
  },
}).createMachine({
  id: 'changesPanel',
  context: ({ input }) => ({
    cwd: input?.cwd ?? '',
    history: emptyHistory, comments: [], query: '', match: 0,
    scope: 'unstaged',
    selectedPath: input?.initialSelectedPath,
    diff: '',
    requestId: 0,
    commitMessage: '',
    confirmUndoTarget: null,
    actionError: '',
    viewedByFile: {},
  }),
  type: 'parallel',
  on: {
    CLEAR_COMMENTS: { actions: assign({ comments: [] }) },
    TOGGLE_VIEWED: {
      actions: assign({
        viewedByFile: ({ context, event }) => {
          const next = { ...context.viewedByFile }
          if (next[event.path] === event.fingerprint) {
            delete next[event.path]
          } else {
            next[event.path] = event.fingerprint
          }
          return next
        },
      }),
    },
    CLEAR_VIEWED: { actions: assign({ viewedByFile: {} }) },
    SELECT_PATH: {
      guard: ({ context, event }) => context.selectedPath !== event.path,
      actions: assign(({ event }) => ({
        selectedPath: event.path, match: 0, diff: '',
      })),
    },
    MUTATE_START: {
      actions: assign({ actionError: '' }),
    },
    MUTATE_ERROR: {
      actions: assign(({ event }) => ({ actionError: event.error })),
    },
  },
  states: {
    catalog: {
      initial: 'local',
      on: {
        SET_SCOPE: {
          guard: ({ context, event }) => context.scope !== event.scope,
          target: '.route',
          actions: assign(({ event }) => ({ scope: event.scope, history: emptyHistory, actionError: '', diff: '', match: 0, viewedByFile: {} })),
        },
        REFRESH_HISTORY: { target: '.route', actions: assign({ history: emptyHistory, actionError: '' }) },
        SELECT_COMMIT: {
          target: '.reading',
          actions: assign(({ context, event }) => ({ history: { ...context.history, sha: event.sha, files: [] }, diff: '', actionError: '', viewedByFile: {} })),
        },
      },
      states: {
        route: { always: [
          { guard: ({ context }) => Boolean(context.cwd && ['branch', 'commits'].includes(context.scope)), target: 'reading' },
          { target: 'local' },
        ] },
        local: {},
        reading: {
          invoke: {
            src: 'history', input: ({ context }) => context,
            onDone: { target: 'ready', actions: assign({ history: ({ event }) => event.output }) },
            onError: { target: 'failed', actions: assign({ actionError: ({ event }) => errorMessage(event.error) }) },
          },
        },
        ready: {}, failed: {},
      },
    },
    remote: {
      initial: 'idle',
      states: {
        idle: { on: {
          PUSH: { target: 'pushing', actions: assign({ actionError: '' }) },
          PR: { target: 'checking', actions: assign({ actionError: '', pr: undefined }) },
        } },
        pushing: { invoke: {
          src: 'push', input: ({ context }) => context.cwd,
          onDone: { target: 'idle', actions: 'refreshGit' },
          onError: { target: 'idle', actions: assign({ actionError: ({ event }) => errorMessage(event.error) }) },
        } },
        checking: { invoke: {
          src: 'pr', input: ({ context }) => ({ cwd: context.cwd }),
          onDone: [
            { guard: ({ event }) => !!event.output, target: 'idle', actions: assign({ pr: ({ event }) => event.output }) },
            { target: 'editing' },
          ],
          onError: { target: 'idle', actions: assign({ actionError: ({ event }) => errorMessage(event.error) }) },
        } },
        editing: { on: {
          CREATE_PR: { target: 'creating', actions: assign({ actionError: '' }) },
          CLOSE_PR: { target: 'idle', actions: assign({ actionError: '' }) },
        } },
        creating: { invoke: {
          src: 'pr', input: ({ context, event }) => ({ cwd: context.cwd, create: event.type === 'CREATE_PR' ? event.input : undefined }),
          onDone: { target: 'idle', actions: assign({ pr: ({ event }) => event.output }) },
          onError: { target: 'editing', actions: assign({ actionError: ({ event }) => errorMessage(event.error) }) },
        } },
      },
    },
    find: {
      initial: 'closed',
      states: {
        closed: { on: { FIND: 'open' } },
        open: { on: {
          QUERY: { actions: assign({ query: ({ event }) => event.query, match: 0 }) },
          MATCH: { actions: assign({ match: ({ event }) => event.match }) },
          CLOSE_FIND: { target: 'closed', actions: assign({ query: '', match: 0 }) },
        } },
      },
    },
    review: {
      initial: 'idle',
      states: {
        idle: { on: { COMMENT: { target: 'editing', actions: assign({ anchor: ({ event }) => event.anchor }) } } },
        editing: { on: {
          CANCEL_COMMENT: { target: 'idle', actions: assign({ anchor: undefined }) },
          ADD_COMMENT: { target: 'idle', actions: assign({ anchor: undefined, comments: ({ context, event }) => [...context.comments, event.comment] }) },
        } },
      },
    },
    diffView: {
      initial: 'idle',
      on: {
        DIFF_LOAD_START: {
          target: '.loading',
          reenter: true,
          actions: assign(({ event }) => ({
            requestId: event.requestId,
          })),
        },
        DIFF_SET_STATIC: [
          {
            guard: 'hasStaticDiff',
            target: '.loaded',
            actions: assign(({ context, event }) => ({
              requestId: context.requestId + 1,
              diff: event.diff,
              viewedByFile: invalidateStaleViewed(context.viewedByFile, context.selectedPath, event.diff, event.fingerprint),
            })),
          },
          {
            target: '.idle',
            actions: assign(({ context, event }) => ({
              requestId: context.requestId + 1,
              diff: event.diff,
              viewedByFile: invalidateStaleViewed(context.viewedByFile, context.selectedPath, event.diff, event.fingerprint),
            })),
          },
        ],
      },
      states: {
        idle: {},
        loading: {
          on: {
            DIFF_LOAD_SUCCESS: {
              guard: 'isCurrentRequest',
              target: 'loaded',
              actions: assign(({ context, event }) => ({
                diff: event.diff,
                viewedByFile: invalidateStaleViewed(context.viewedByFile, context.selectedPath, event.diff, event.fingerprint),
              })),
            },
            DIFF_LOAD_ERROR: {
              guard: 'isCurrentRequest',
              target: 'loaded',
              actions: assign({
                diff: 'Unable to load this diff.',
              }),
            },
          },
        },
        loaded: {},
      },
    },
    modal: {
      initial: 'none',
      states: {
        none: {
          on: {
            OPEN_COMMIT: {
              target: 'commit',
              actions: assign({ actionError: '' }),
            },
            OPEN_CONFIRM_UNDO: {
              target: 'confirmUndo',
              actions: assign(({ event }) => ({
                confirmUndoTarget: event.path,
              })),
            },
          },
        },
        commit: {
          initial: 'editing',
          states: {
            editing: {
              on: {
                SET_COMMIT_MESSAGE: {
                  actions: assign(({ event }) => ({
                    commitMessage: event.message,
                  })),
                },
                FILL_COMMIT_SUMMARY: {
                  actions: assign(({ event }) => ({
                    actionError: '',
                    commitMessage: event.summary,
                  })),
                },
                COMMIT_SUBMIT: {
                  target: 'submitting',
                  actions: assign({ actionError: '' }),
                },
                CLOSE_MODAL: {
                  target: '#changesPanel.modal.none',
                },
              },
            },
            submitting: {
              on: {
                COMMIT_SUCCESS: {
                  target: '#changesPanel.modal.none',
                  actions: assign({
                    commitMessage: '',
                    actionError: '',
                    viewedByFile: {},
                  }),
                },
                COMMIT_ERROR: {
                  target: 'editing',
                  actions: assign(({ event }) => ({
                    actionError: event.error,
                  })),
                },
              },
            },
          },
        },
        confirmUndo: {
          initial: 'idle',
          states: {
            idle: {
              on: {
                CONFIRM_UNDO_SUBMIT: {
                  target: 'restoring',
                  actions: assign({ actionError: '' }),
                },
                CLOSE_MODAL: {
                  target: '#changesPanel.modal.none',
                  actions: assign({ confirmUndoTarget: null }),
                },
              },
            },
            restoring: {
              on: {
                CONFIRM_UNDO_SUCCESS: {
                  target: '#changesPanel.modal.none',
                  actions: assign({
                    confirmUndoTarget: null,
                    actionError: '',
                  }),
                },
                CONFIRM_UNDO_ERROR: {
                  target: 'idle',
                  actions: assign(({ event }) => ({
                    actionError: event.error,
                  })),
                },
              },
            },
          },
        },
      },
    },
  },
})

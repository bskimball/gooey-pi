import type { CreatePrInput, GitCommit, GitFileChange, GitPrStatus } from '@/types/api'
import { errorMessage } from '@/lib/errors'
import { assign, fromPromise, setup, type SnapshotFrom } from 'xstate'

export type DiffScope = 'unstaged' | 'staged' | 'branch' | 'commits'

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
  | { type: 'DIFF_LOAD_SUCCESS'; requestId: number; diff: string }
  | { type: 'DIFF_LOAD_ERROR'; requestId: number }
  | { type: 'DIFF_SET_STATIC'; diff: string }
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
  }),
  type: 'parallel',
  on: {
    CLEAR_COMMENTS: { actions: assign({ comments: [] }) },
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
          actions: assign(({ event }) => ({ scope: event.scope, history: emptyHistory, actionError: '', diff: '', match: 0 })),
        },
        REFRESH_HISTORY: { target: '.route', actions: assign({ history: emptyHistory, actionError: '' }) },
        SELECT_COMMIT: {
          target: '.reading',
          actions: assign(({ context, event }) => ({ history: { ...context.history, sha: event.sha, files: [] }, diff: '', actionError: '' })),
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
            })),
          },
          {
            target: '.idle',
            actions: assign(({ context, event }) => ({
              requestId: context.requestId + 1,
              diff: event.diff,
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
              actions: assign(({ event }) => ({
                diff: event.diff,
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

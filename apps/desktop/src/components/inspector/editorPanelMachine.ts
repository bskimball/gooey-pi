import { assign, enqueueActions, fromPromise, setup, type ActorRefFrom, type SnapshotFrom } from 'xstate'
import { errorMessage } from '@/lib/errors'
import type { EditorDiagnostic, EditorDiagnosticsResult, HarnessId } from '@/types/api'

export interface EditorTarget {
  root: string
  path: string
  fullPath: string
  harness: HarnessId
  line?: number
}

export interface EditorActions {
  onOpenInEditor?(file: EditorTarget): void
  onOpenInVsCode?(path: string, line?: number, column?: number): void
}

export type EditorRequest = EditorTarget & { id: number }
type FileTab = EditorTarget & { id: string }

interface FileContext {
  file: FileTab
  diskText: string
  draftText: string
  revision: string | null
  truncated: boolean
  error: string | null
  staleConflict: boolean
  savedNoticeAt?: number
  saveCount: number
}

type FileEvent =
  | { type: 'EDIT'; text: string }
  | { type: 'SAVE'; formatOnSave?: boolean }
  | { type: 'FORMAT' }
  | { type: 'DISCARD' | 'RELOAD' }
  | { type: 'RETARGET'; file: FileTab }
export const isDirty = (buffer: FileContext) => buffer.draftText !== buffer.diskText

function initialFile(file: FileTab): FileContext {
  return { file, diskText: '', draftText: '', revision: null, truncated: false, error: null, staleConflict: false, saveCount: 0 }
}

// Each file owns its pending IPC so switching tabs cannot redirect a completion.
const fileMachine = setup({
  types: { input: {} as FileTab, context: {} as FileContext, events: {} as FileEvent },
  actors: {
    read: fromPromise(({ input: { root, path, harness } }: { input: FileTab }) => window.apex.projects.readTextFile(root, path, harness)),
    write: fromPromise(async ({ input }: { input: { context: FileContext; formatOnSave: boolean } }) => {
      const {
        file: { root, path, harness },
        draftText,
        revision,
      } = input.context
      if (!revision) throw new Error('Reload the file to obtain its revision.')
      let textToWrite = draftText
      if (input.formatOnSave && window.apex?.editorTools?.format) {
        try {
          const formatted = await window.apex.editorTools.format(root, path, draftText, harness)
          if (formatted?.changed && typeof formatted.text === 'string') {
            textToWrite = formatted.text
          }
        } catch {
          // Never block saving when the formatter fails.
        }
      }
      const result = await window.apex.projects.writeTextFile(root, path, textToWrite, revision, harness)
      return { diskText: textToWrite, originalDraftText: draftText, revision: result.revision }
    }),
    format: fromPromise(async ({ input }: { input: FileContext }) => {
      const {
        file: { root, path, harness },
        draftText,
      } = input
      const formatApi = window.apex?.editorTools?.format
      if (!formatApi) return { changed: false, text: draftText, originalDraftText: draftText }
      const result = await formatApi(root, path, draftText, harness)
      if (result?.changed && typeof result.text === 'string') {
        return { changed: true, text: result.text, originalDraftText: draftText }
      }
      return { changed: false, text: draftText, originalDraftText: draftText }
    }),
  },
  guards: {
    writable: ({ context }) => Boolean(context.revision) && !context.truncated,
    canSave: ({ context }) => Boolean(context.revision) && !context.truncated && !context.staleConflict && isDirty(context),
  },
  actions: {
    edit: assign(({ event }) => (event.type === 'EDIT' ? { draftText: event.text, savedNoticeAt: undefined } : {})),
  },
}).createMachine({
  context: ({ input }) => initialFile(input),
  initial: 'loading',
  states: {
    loading: {
      entry: assign({ error: null }),
      on: { EDIT: {}, SAVE: {}, FORMAT: {}, DISCARD: {}, RELOAD: {} },
      invoke: {
        src: 'read',
        input: ({ context }) => context.file,
        onDone: {
          target: 'ready',
          actions: assign(({ event: { output } }) => ({
            diskText: output.text,
            draftText: output.text,
            revision: output.revision,
            truncated: output.truncated,
            staleConflict: false,
            savedNoticeAt: undefined,
          })),
        },
        onError: { target: 'error', actions: assign({ error: ({ event }) => errorMessage(event.error) }) },
      },
    },
    ready: {},
    saving: {
      entry: assign({ error: null }),
      invoke: {
        src: 'write',
        input: ({ context, event }) => ({
          context,
          formatOnSave: event.type === 'SAVE' ? (event.formatOnSave ?? true) : true,
        }),
        onDone: {
          target: 'ready',
          actions: assign(({ context, event }) => ({
            diskText: event.output.diskText,
            draftText: context.draftText === event.output.originalDraftText ? event.output.diskText : context.draftText,
            revision: event.output.revision,
            staleConflict: false,
            savedNoticeAt: Date.now(),
            saveCount: context.saveCount + 1,
          })),
        },
        onError: {
          target: 'error',
          actions: assign(({ event }) => {
            const error = errorMessage(event.error)
            return { error, staleConflict: /stale|conflict|changed on disk|modified|revision|has changed/i.test(error) }
          }),
        },
      },
      on: { SAVE: {}, FORMAT: {}, DISCARD: {}, RELOAD: {} },
    },
    formatting: {
      invoke: {
        src: 'format',
        input: ({ context }) => context,
        onDone: {
          target: 'ready',
          actions: assign(({ context, event }) => {
            if (!event.output.changed || context.draftText !== event.output.originalDraftText) {
              return {}
            }
            return {
              draftText: event.output.text,
              savedNoticeAt: undefined,
            }
          }),
        },
        onError: {
          target: 'ready',
        },
      },
      on: { FORMAT: {}, SAVE: {}, DISCARD: {}, RELOAD: {} },
    },
    error: {},
  },
  on: {
    EDIT: { guard: 'writable', actions: 'edit' },
    RELOAD: { target: '.loading' },
    SAVE: { guard: 'canSave', target: '.saving' },
    FORMAT: { guard: 'writable', target: '.formatting' },
    RETARGET: { actions: assign({ file: ({ event }) => event.file }) },
    DISCARD: [
      { guard: ({ context }) => context.staleConflict, target: '.loading' },
      {
        guard: 'writable',
        target: '.ready',
        actions: assign({
          draftText: ({ context }) => context.diskText,
          error: null,
          savedNoticeAt: undefined,
        }),
      },
    ],
  },
})

type FileSnapshot = SnapshotFrom<typeof fileMachine>
export type BufferState = FileContext & { status: FileSnapshot['value'] }
interface PanelContext {
  projectKey: string
  openFiles: FileTab[]
  activeId: string | null
  buffers: Record<string, BufferState>
  actors: Record<string, ActorRefFrom<typeof fileMachine>>
  notice: string | null
}

type PanelEvent =
  | { type: 'OPEN_FILE'; file: EditorTarget }
  | { type: 'SELECT_TAB' | 'CLOSE_TAB'; id: string }
  | { type: 'SYNC_PROJECT'; projectKey: string }
  | { type: 'PATH_RENAMED'; root: string; oldPath: string; newPath: string }
  | { type: 'PATH_DELETED'; root: string; path: string }
  | { type: `xstate.snapshot.${string}`; snapshot: FileSnapshot }
  | (FileEvent & { id: string })

function emptyPanel(projectKey: string): PanelContext {
  return { projectKey, openFiles: [], activeId: null, buffers: {}, actors: {}, notice: null }
}

function canClose(buffer: BufferState) {
  return !isDirty(buffer) && buffer.status !== 'saving' && buffer.status !== 'formatting'
}

function withoutFile(context: PanelContext, id: string) {
  const actors = { ...context.actors }
  const buffers = { ...context.buffers }
  delete actors[id]
  delete buffers[id]
  const index = context.openFiles.findIndex((file) => file.id === id)
  const openFiles = context.openFiles.filter((file) => file.id !== id)
  const activeId = context.activeId === id ? ((openFiles[index] ?? openFiles[index - 1])?.id ?? null) : context.activeId
  return { actors, buffers, openFiles, activeId, notice: null }
}

export const editorPanelMachine = setup({
  types: { context: {} as PanelContext, events: {} as PanelEvent },
  actors: { file: fileMachine },
  actions: {
    forward: enqueueActions(({ context, event, enqueue }) => {
      if (event.type === 'EDIT' || event.type === 'SAVE' || event.type === 'FORMAT' || event.type === 'DISCARD' || event.type === 'RELOAD') {
        const actor = context.actors[event.id]
        if (actor) enqueue.sendTo(actor, event)
      }
    }),
  },
}).createMachine({
  context: () => emptyPanel(''),
  on: {
    SYNC_PROJECT: {
      guard: ({ context, event }) => context.projectKey !== event.projectKey,
      actions: enqueueActions(({ context, event, enqueue }) => {
        for (const actor of Object.values(context.actors)) enqueue.stopChild(actor)
        enqueue.assign(emptyPanel(event.projectKey))
      }),
    },
    OPEN_FILE: {
      actions: enqueueActions(({ context, event, enqueue }) => {
        const id = `${event.file.root}\0${event.file.path}`
        const file = { ...event.file, id }
        if (context.actors[id]) {
          enqueue.assign({ activeId: id, openFiles: context.openFiles.map((tab) => (tab.id === id ? file : tab)), notice: null })
          return
        }
        if (context.openFiles.length >= 12) {
          const firstClean = context.openFiles.find((tab) => canClose(context.buffers[tab.id]))
          if (!firstClean) {
            enqueue.assign({ notice: 'Save or discard changes and close a tab to open another file.' })
            return
          }
          enqueue.stopChild(context.actors[firstClean.id])
          enqueue.assign(withoutFile(context, firstClean.id))
        }
        enqueue.assign(({ context: current, spawn }) => ({
          activeId: id,
          openFiles: [...current.openFiles, file],
          notice: null,
          actors: { ...current.actors, [id]: spawn('file', { input: file, syncSnapshot: true }) },
          buffers: { ...current.buffers, [id]: { ...initialFile(file), status: 'loading' as const } },
        }))
      }),
    },
    'xstate.snapshot.*': {
      actions: assign(({ context, event }) => {
        const { context: buffer, value: status } = event.snapshot
        const id = buffer.file.id
        if (context.actors[id]?.id !== event.type.slice('xstate.snapshot.'.length)) return {}
        return { buffers: { ...context.buffers, [id]: { ...buffer, status } } }
      }),
    },
    SELECT_TAB: {
      guard: ({ context, event }) => Boolean(context.actors[event.id]),
      actions: assign({ activeId: ({ event }) => event.id, notice: null }),
    },
    CLOSE_TAB: {
      guard: ({ context, event }) => Boolean(context.actors[event.id]) && canClose(context.buffers[event.id]),
      actions: enqueueActions(({ context, event, enqueue }) => {
        enqueue.stopChild(context.actors[event.id])
        enqueue.assign(withoutFile(context, event.id))
      }),
    },
    PATH_RENAMED: {
      actions: enqueueActions(({ context, event, enqueue }) => {
        const prefix = `${event.oldPath}/`
        let changed = false
        const actors = { ...context.actors }
        const buffers = { ...context.buffers }
        let activeId = context.activeId
        const openFiles = context.openFiles.map((tab) => {
          if (tab.root !== event.root) return tab
          if (tab.path !== event.oldPath && !tab.path.startsWith(prefix)) return tab
          const nextPath = tab.path === event.oldPath ? event.newPath : `${event.newPath}${tab.path.slice(event.oldPath.length)}`
          const nextId = `${tab.root}\0${nextPath}`
          const nextFullPath = `${tab.root.replace(/[\\/]$/, '')}/${nextPath}`
          const nextFile: FileTab = { ...tab, id: nextId, path: nextPath, fullPath: nextFullPath }
          const actor = actors[tab.id]
          const buffer = buffers[tab.id]
          delete actors[tab.id]
          delete buffers[tab.id]
          if (actor) {
            actors[nextId] = actor
            enqueue.sendTo(actor, { type: 'RETARGET', file: nextFile })
          }
          if (buffer) {
            buffers[nextId] = { ...buffer, file: nextFile }
          }
          if (activeId === tab.id) activeId = nextId
          changed = true
          return nextFile
        })
        if (changed) {
          enqueue.assign({ openFiles, actors, buffers, activeId })
        }
      }),
    },
    PATH_DELETED: {
      actions: enqueueActions(({ context, event, enqueue }) => {
        const prefix = `${event.path}/`
        const matching = context.openFiles.filter(
          (tab) => tab.root === event.root && (tab.path === event.path || tab.path.startsWith(prefix)),
        )
        if (!matching.length) return
        const deletedIds = new Set(matching.map((tab) => tab.id))
        const actors = { ...context.actors }
        const buffers = { ...context.buffers }
        for (const tab of matching) {
          if (actors[tab.id]) enqueue.stopChild(actors[tab.id])
          delete actors[tab.id]
          delete buffers[tab.id]
        }
        const openFiles = context.openFiles.filter((tab) => !deletedIds.has(tab.id))
        let activeId = context.activeId
        if (activeId && deletedIds.has(activeId)) {
          const oldIndex = context.openFiles.findIndex((tab) => tab.id === activeId)
          activeId = (openFiles[oldIndex] ?? openFiles[oldIndex - 1])?.id ?? null
        }
        enqueue.assign({ openFiles, actors, buffers, activeId, notice: null })
      }),
    },
    EDIT: { actions: 'forward' },
    SAVE: { actions: 'forward' },
    FORMAT: { actions: 'forward' },
    DISCARD: { actions: 'forward' },
    RELOAD: { actions: 'forward' },
  },
})

export type EditorActor = ActorRefFrom<typeof editorPanelMachine>

export const EDITOR_DIAGNOSTICS_DEBOUNCE_MS = 300

interface DiagnosticsTarget {
  root: string
  path: string
  harness: HarnessId
}

interface DiagnosticsContext {
  target: DiagnosticsTarget | null
  source: EditorDiagnosticsResult['source']
  diagnostics: readonly EditorDiagnostic[]
}

type DiagnosticsEvent =
  | ({ type: 'SCHEDULE' } & DiagnosticsTarget)
  | { type: 'CLEAR' }

export const editorDiagnosticsMachine = setup({
  types: {
    context: {} as DiagnosticsContext,
    events: {} as DiagnosticsEvent,
  },
  actors: {
    fetchDiagnostics: fromPromise(async ({ input }: { input: DiagnosticsTarget }): Promise<EditorDiagnosticsResult> => {
      const api = window.apex?.editorTools?.diagnostics
      if (!api) return { source: 'none', diagnostics: [] }
      return api(input.root, input.path, input.harness)
    }),
  },
}).createMachine({
  id: 'editorDiagnostics',
  initial: 'idle',
  context: {
    target: null,
    source: 'none',
    diagnostics: [],
  },
  states: {
    idle: {
      on: {
        SCHEDULE: {
          target: 'debouncing',
          actions: assign({
            target: ({ event }) => ({ root: event.root, path: event.path, harness: event.harness }),
          }),
        },
        CLEAR: {
          actions: assign({ target: null, source: 'none', diagnostics: [] }),
        },
      },
    },
    debouncing: {
      after: {
        [EDITOR_DIAGNOSTICS_DEBOUNCE_MS]: {
          guard: ({ context }) => context.target !== null,
          target: 'fetching',
        },
      },
      on: {
        SCHEDULE: {
          target: 'debouncing',
          reenter: true,
          actions: assign({
            target: ({ event }) => ({ root: event.root, path: event.path, harness: event.harness }),
          }),
        },
        CLEAR: {
          target: 'idle',
          actions: assign({ target: null, source: 'none', diagnostics: [] }),
        },
      },
    },
    fetching: {
      invoke: {
        src: 'fetchDiagnostics',
        input: ({ context }) => context.target!,
        onDone: {
          target: 'idle',
          actions: assign(({ event }) => ({
            source: event.output?.source ?? 'none',
            diagnostics: event.output?.diagnostics ?? [],
          })),
        },
        onError: {
          target: 'idle',
        },
      },
      on: {
        SCHEDULE: {
          target: 'debouncing',
          actions: assign({
            target: ({ event }) => ({ root: event.root, path: event.path, harness: event.harness }),
          }),
        },
        CLEAR: {
          target: 'idle',
          actions: assign({ target: null, source: 'none', diagnostics: [] }),
        },
      },
    },
  },
})

import { assign, setup, type SnapshotFrom } from 'xstate'
import { parseExtensionUiRequest } from '@/lib/extension-ui'
import { replayApexEvents } from '@/lib/events/reduce'
import type { ApexEventEnvelope, CoordinatorAttachment, CoordinatorHistory, TranscriptMessage } from '@/types/api'

interface Session {
  attachment: CoordinatorAttachment
  messages: TranscriptMessage[]
  dialogs: Record<string, unknown>[]
  disconnected: boolean
}

export type CoordinatorState =
  | { phase: 'closed' }
  | { phase: 'opening'; projectId: string; history?: CoordinatorHistory }
  | { phase: 'error'; projectId: string; error: string }
  | ({ phase: 'ready'; projectId: string } & Session)

interface Context {
  history?: CoordinatorHistory
  session?: Session
  error: string
  actionError: string | null
}

type Event =
  | { type: 'HISTORY'; history: CoordinatorHistory }
  | { type: 'OPENED'; attachment: CoordinatorAttachment }
  | { type: 'FAILED'; error: string }
  | { type: 'RECEIVE'; event: ApexEventEnvelope['event'] }
  | { type: 'SYNC'; runtime: CoordinatorAttachment['runtime'] }
  | { type: 'RESPONDED'; attachmentId: string; id: string }
  | { type: 'ACTION_ERROR'; error: string | null }
  | { type: 'CLOSE' }

function receive(current: Session, event: ApexEventEnvelope['event']): Session {
  const runtime = { ...current.attachment.runtime }
  const type = event.type
  if (type === 'agent_start' || type === 'auto_retry_start') runtime.isStreaming = true
  if (type === 'agent_end' || type === 'error' || type === 'transport_error' || type === 'runtime_exit') {
    runtime.isStreaming = false
    runtime.isCompacting = false
  }
  if (type === 'compaction_start') runtime.isCompacting = true
  if (type === 'compaction_end') runtime.isCompacting = false
  let dialogs = current.dialogs
  if (parseExtensionUiRequest(event)) {
    dialogs = [...dialogs.filter((dialog) => dialog.id !== event.id), { ...event, receivedAt: typeof event.receivedAt === 'number' ? event.receivedAt : Date.now() }]
  } else if (type === 'extension_ui_resolved') {
    dialogs = dialogs.filter((dialog) => dialog.id !== event.id)
  } else if (type === 'runtime_exit') dialogs = []
  return {
    attachment: { ...current.attachment, runtime },
    messages: replayApexEvents(current.messages, [event], undefined, Date.now()),
    dialogs,
    disconnected: current.disconnected || type === 'runtime_exit',
  }
}

export const coordinatorRuntimeMachine = setup<Context, Event>({}).createMachine({
  id: 'coordinatorRuntime',
  initial: 'opening',
  context: { error: '', actionError: null },
  on: {
    CLOSE: { target: '.closed' },
    FAILED: { target: '.error', actions: assign(({ event }) => ({ error: event.error, session: undefined, history: undefined })) },
    ACTION_ERROR: {
      guard: ({ context, event }) => context.actionError !== event.error,
      actions: assign(({ event }) => ({ actionError: event.error })),
    },
  },
  states: {
    opening: {
      on: {
        HISTORY: { actions: assign(({ event }) => ({ history: event.history })) },
        OPENED: {
          target: 'ready',
          actions: assign(({ event: { attachment } }) => ({
            history: undefined,
            session: { attachment, messages: attachment.messages, dialogs: attachment.pendingDialogs, disconnected: false },
          })),
        },
      },
    },
    ready: {
      on: {
        RECEIVE: { actions: assign(({ context, event }) => ({ session: context.session && receive(context.session, event.event) })) },
        SYNC: {
          guard: ({ context, event }) => context.session?.attachment.runtime.runtimeId === event.runtime.runtimeId,
          actions: assign(({ context: { session }, event }) => ({ session: session && { ...session, attachment: { ...session.attachment, runtime: event.runtime } } })),
        },
        RESPONDED: {
          guard: ({ context, event }) => context.session?.attachment.attachmentId === event.attachmentId,
          actions: assign(({ context: { session }, event }) => ({ session: session && { ...session, dialogs: session.dialogs.filter((dialog) => dialog.id !== event.id) } })),
        },
      },
    },
    error: {},
    closed: { type: 'final' },
  },
})

export function coordinatorState(snapshot: SnapshotFrom<typeof coordinatorRuntimeMachine>, projectId: string): CoordinatorState {
  const { history, error, session } = snapshot.context
  if (snapshot.matches('opening')) return { phase: 'opening', projectId, ...(history && { history }) }
  if (snapshot.matches('error')) return { phase: 'error', projectId, error }
  if (snapshot.matches('ready') && session) return { phase: 'ready', projectId, ...session }
  return { phase: 'closed' }
}

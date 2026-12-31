import * as stylex from '@stylexjs/stylex'
import { type FormEvent, useEffect } from 'react'
import { useMachine } from '@xstate/react'
import { assign, fromPromise, setup } from 'xstate'
import { TextInput } from '@astryxdesign/core/TextInput'
import { MorphInline, Reveal, useInstantMotion } from '../ContentMotion'
import { ApexButton } from '../ui'
import { ArrowUp, CircleNotch, WarningCircle } from '../icons'

const subAgentComposerStyles = stylex.create({
  bar: {
    flexShrink: 0,
    display: 'flex',
    flexDirection: 'column',
    paddingBlock: 8,
    paddingInline: 10,
    borderTopWidth: 1,
    borderTopStyle: 'solid',
    borderTopColor: 'var(--border)',
    backgroundColor: 'var(--surface)',
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
  },
  field: {
    flex: '1 1 auto',
    minWidth: 0,
  },
  sendButton: {
    flexShrink: 0,
    minHeight: 28,
    paddingInline: 10,
  },
  error: {
    paddingBottom: 6,
    overflowWrap: 'anywhere',
    display: 'flex',
    alignItems: 'center',
    gap: 5,
    fontSize: 'var(--fs-meta)',
    color: 'var(--danger)',
    lineHeight: 1.35,
  },
})

type MessageNativeTaskFn = (
  taskId: string,
  message: string,
) => Promise<{ ok: boolean; status: string; error?: string }>

type NativeSubAgentComposerEvent =
  | { type: 'CHANGE'; draft: string }
  | { type: 'RESET' }
  | {
      type: 'SUBMIT'
      taskId: string
      message: string
      dispatch: MessageNativeTaskFn
      onSent: () => void
    }

const nativeSubAgentComposerMachine = setup({
  types: {
    context: {} as { draft: string; error: string | null },
    events: {} as NativeSubAgentComposerEvent,
  },
  actors: {
    sendToNativeTask: fromPromise(
      async ({
        input, signal,
      }: {
        signal: AbortSignal
        input: {
          taskId: string
          message: string
          dispatch: MessageNativeTaskFn
          onSent: () => void
        }
      }) => {
        const res = await input.dispatch(input.taskId, input.message)
        if (!res.ok) {
          throw new Error(res.error || 'Failed to send message.')
        }
        if (!signal.aborted) input.onSent()
        return res
      },
    ),
  },
}).createMachine({
  id: 'nativeSubAgentComposer',
  initial: 'idle',
  context: { draft: '', error: null },
  on: {
    RESET: {
      target: '.idle',
      actions: assign({ draft: '', error: null }),
    },
  },
  states: {
    idle: {
      on: {
        CHANGE: {
          actions: assign({
            draft: ({ event }) => event.draft,
            error: null,
          }),
        },
        SUBMIT: {
          target: 'sending',
          actions: assign({ error: null }),
        },
      },
    },
    sending: {
      invoke: {
        src: 'sendToNativeTask',
        input: ({ event }) => {
          if (event.type !== 'SUBMIT') {
            throw new Error('Unexpected nativeSubAgentComposer event')
          }
          return {
            taskId: event.taskId,
            message: event.message,
            dispatch: event.dispatch,
            onSent: event.onSent,
          }
        },
        onDone: {
          target: 'idle',
          actions: assign({ draft: '', error: null }),
        },
        onError: {
          target: 'idle',
          actions: assign({
            error: ({ event }) =>
              event.error instanceof Error ? event.error.message : 'Failed to send message.',
          }),
        },
      },
    },
  },
})

export function NativeSubAgentComposer({
  taskId,
  agent,
  live,
  dispatch,
  onSent,
  onSendingChange,
}: {
  taskId: string
  agent: string
  live: boolean
  dispatch: MessageNativeTaskFn
  onSent: () => void
  onSendingChange?: (sending: boolean) => void
}) {
  const [snapshot, send] = useMachine(nativeSubAgentComposerMachine)
  const instant = useInstantMotion()
  const sending = snapshot.matches('sending')
  const { draft, error } = snapshot.context
  const placeholder = live ? `Steer ${agent}…` : `Message ${agent}…`

  useEffect(() => {
    onSendingChange?.(sending)
    return () => { onSendingChange?.(false) }
  }, [sending, onSendingChange])

  useEffect(() => {
    send({ type: 'RESET' })
  }, [send, taskId])

  const submitMessage = () => {
    const trimmed = draft.trim()
    if (!trimmed || sending) return
    send({ type: 'SUBMIT', taskId, message: trimmed, dispatch, onSent })
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    submitMessage()
  }

  return (
    <form
      aria-label={`Message ${agent}`}
      {...stylex.props(subAgentComposerStyles.bar)}
      onSubmit={handleSubmit}
    >
      <Reveal instant={instant}>
        {error ? (
          <div role="alert" {...stylex.props(subAgentComposerStyles.error)}>
            <WarningCircle size={12} aria-hidden="true" />
            <span>{error}</span>
          </div>
        ) : null}
      </Reveal>
      <div {...stylex.props(subAgentComposerStyles.row)}>
        <TextInput
          size="sm"
          label={placeholder}
          isLabelHidden
          aria-label={placeholder}
          placeholder={placeholder}
          value={draft}
          isDisabled={sending}
          containerXstyle={subAgentComposerStyles.field}
          onChange={(nextValue) => send({ type: 'CHANGE', draft: nextValue })}
          onKeyDown={(event) => {
            if (
              event.key === 'Enter' &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault()
              submitMessage()
            }
          }}
        />
        <ApexButton
          type="submit"
          variant="primary"
          compact
          disabled={sending || !draft.trim()}
          label={sending ? `Sending to ${agent}` : `Send to ${agent}`}
          icon={<MorphInline morphKey={sending ? 'sending' : 'ready'} instant={instant}>
            {sending ? <CircleNotch size={13} aria-hidden="true" /> : <ArrowUp size={13} aria-hidden="true" />}
          </MorphInline>}
          xstyle={subAgentComposerStyles.sendButton}
        >
          Send
        </ApexButton>
      </div>
    </form>
  )
}

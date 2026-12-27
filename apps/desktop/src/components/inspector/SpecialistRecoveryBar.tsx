import { DropdownMenu } from '@astryxdesign/core/DropdownMenu'
import * as stylex from '@stylexjs/stylex'
import { useMachine } from '@xstate/react'
import { AnimatePresence, motion } from 'motion/react'
import { assign, fromPromise, setup } from 'xstate'
import { formatRelative } from '@/lib/data'
import { isLiveSpecialist } from '@/lib/specialist-status'
import type { ApexModelDescriptor, NativeTaskRequest, SpecialistRosterEntry, TranscriptMessage } from '@/types/api'
import { collapseMotionProps, useInstantMotion } from '../ContentMotion'
import { ApexButton } from '../ui'
import { SpecialistEngineMark } from './SpecialistEngineMark'

type Command = NativeTaskRequest & (
  | { type: 'STOP' }
  | { type: 'REFRESH' }
  | { type: 'RETRY'; modelOverride?: string; onRetry?(id: string): void }
)

const recovery = setup({
  types: {
    events: {} as Command,
    context: {} as { error?: string; confirmed?: boolean },
  },
  actors: {
    execute: fromPromise(async ({ input }: { input: Command }) => {
      const api = window.apex.specialists
      const request = { taskId: input.taskId, parentSessionFile: input.parentSessionFile }
      switch (input.type) {
        case 'STOP':
          await api.cancelNativeTask(request)
          return {}
        case 'REFRESH':
          return api.refreshNativeTask(request)
        case 'RETRY': {
          const { taskId } = await api.retryNativeTask(input.modelOverride ? { ...request, modelOverride: input.modelOverride } : request)
          return { select: () => input.onRetry?.(taskId) }
        }
      }
    }),
  },
}).createMachine({
  initial: 'idle',
  context: {},
  states: {
    idle: { on: { STOP: 'pending', RETRY: 'pending', REFRESH: 'pending' } },
    pending: {
      entry: assign({ error: undefined }),
      invoke: {
        src: 'execute',
        input: ({ event }) => event,
        onDone: {
          target: 'idle',
          actions: [
            assign({ confirmed: ({ event }) => 'confirmed' in event.output ? event.output.confirmed : undefined }),
            ({ event }) => { if ('select' in event.output) event.output.select?.() },
          ],
        },
        onError: {
          target: 'idle',
          actions: assign({ error: ({ event }) => event.error instanceof Error ? event.error.message : 'Could not update this agent.' }),
        },
      },
    },
  },
})

const styles = stylex.create({
  row: { display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', minWidth: 0, paddingBlock: 3 },
  details: { display: 'flex', alignItems: 'center', gap: 5, flex: '1 1 120px', minWidth: 0, minHeight: 38, height: 'auto', justifyContent: 'flex-start' },
  label: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', minWidth: 0, maxWidth: '100%' },
  line: { maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  meta: { fontSize: 'var(--fs-meta)', color: 'var(--text-secondary)' },
  error: { color: 'var(--danger)', fontSize: 'var(--fs-meta)', overflowWrap: 'anywhere' },
  message: { flexBasis: '100%' },
  age: { marginInlineEnd: 'auto' },
})

interface Props {
  specialist: SpecialistRosterEntry
  parentSessionFile?: string
  models?: readonly ApexModelDescriptor[]
  transcript?: readonly TranscriptMessage[] | null
  onRetry?(id: string): void
  overview?: { open(): void; dismiss(): void }
}

function lastActivity(recorded: number | undefined, transcript: Props['transcript']) {
  let at = recorded ?? 0
  if (transcript) {
    for (let i = transcript.length - 1; i >= 0; i--) {
      const message = transcript[i]!
      const value = message.completedAt ?? message.timestamp ?? message.startedAt
      const time = typeof value === 'string' ? Date.parse(value) : value
      if (time && Number.isFinite(new Date(time).getTime())) {
        at = Math.max(at, time)
        break
      }
    }
  }
  return at && Number.isFinite(new Date(at).getTime()) ? at : 0
}

export function SpecialistRecoveryBar({ specialist, parentSessionFile, models, transcript, onRetry, overview }: Props) {
  const [state, send] = useMachine(recovery)
  const instant = useInstantMotion()
  const api = typeof window !== 'undefined' ? window.apex?.specialists : undefined
  const pending = state.matches('pending')
  const { taskId, nativeConfirmed, status, agent, activity, mission } = specialist
  const request = taskId && parentSessionFile?.startsWith('native://') &&
    (nativeConfirmed !== undefined || taskId.startsWith('ntask_') || specialist.sessionFile?.startsWith('native://'))
    ? { taskId, parentSessionFile } : undefined
  const running = request && isLiveSpecialist(status)
  const retryable = request && !specialist.retriedBy && (status === 'error' || status === 'stopped' || status === 'closed')
  const alternatives = models?.filter((model) => model.available && model.enabled !== false && model.key !== specialist.model)
  const timestamp = lastActivity(specialist.lastActivityAt, transcript)
  const unconfirmed = running && !(state.context.confirmed ?? nativeConfirmed)
  const retry = (modelOverride?: string) => {
    if (request) send({ type: 'RETRY', ...request, modelOverride, onRetry })
  }
  if (!overview && !timestamp && !running && !retryable && !specialist.retriedBy && !specialist.retryOf) return null
  return (
    <div {...stylex.props(styles.row)} aria-busy={pending}>
      {overview ? (
        <ApexButton compact variant="quiet" xstyle={styles.details} onClick={overview.open}
          icon={<SpecialistEngineMark specialist={specialist} />} label={[agent, activity || mission].filter(Boolean).join(' · ')} title={activity || mission}>
          <span {...stylex.props(styles.label)}>
            <strong {...stylex.props(styles.line)}>{agent}</strong>
            <span {...stylex.props(styles.line, styles.meta)}>{activity || mission || 'Task failed'}</span>
          </span>
        </ApexButton>
      ) : null}
      {timestamp ? (
        <time {...stylex.props(styles.meta, styles.age)} dateTime={new Date(timestamp).toISOString()} title={new Date(timestamp).toLocaleString()}>
          {overview ? '' : 'Last activity '}{formatRelative(timestamp, overview ? 'narrow' : 'long')}
        </time>
      ) : null}
      {unconfirmed ? <span role="status" {...stylex.props(styles.error)}>Status unconfirmed</span> : null}
      {running && !unconfirmed && state.context.confirmed ? <span role="status" {...stylex.props(styles.meta)}>Status confirmed</span> : null}
      {running && api?.cancelNativeTask ? (
        <ApexButton compact disabled={pending} onClick={() => send({ type: 'STOP', ...request })}>Stop</ApexButton>
      ) : null}
      {running && api?.refreshNativeTask ? (
        <ApexButton compact variant="quiet" disabled={pending} onClick={() => send({ type: 'REFRESH', ...request })}>Refresh status</ApexButton>
      ) : null}
      {retryable && nativeConfirmed !== false && api?.retryNativeTask ? (
        <>
          <ApexButton compact disabled={pending} onClick={() => retry()}>Retry</ApexButton>
          {!overview && !alternatives?.length ? (
            <ApexButton compact variant="quiet" disabled title="No alternate models are available">Retry with…</ApexButton>
          ) : null}
          {!overview && alternatives?.length ? (
            <DropdownMenu
              presentation="popover" placement="below" alignment="end" menuWidth={250}
              renderTrigger={(trigger) => <ApexButton {...trigger} compact variant="quiet" disabled={pending}>Retry with…</ApexButton>}
              items={alternatives.map(({ key, name }) => ({ id: key, label: name, description: key, onClick: () => retry(key) }))}
            />
          ) : null}
        </>
      ) : null}
      {!overview && retryable && nativeConfirmed === false ? <span {...stylex.props(styles.meta)}>Original assignment unavailable for retry.</span> : null}
      {specialist.retryOf ? <span {...stylex.props(styles.meta)}>Retry of {specialist.retryOf}</span> : null}
      {specialist.retriedBy ? <ApexButton compact variant="quiet" onClick={() => onRetry?.(specialist.retriedBy!)}>View retry</ApexButton> : null}
      {overview ? <ApexButton compact variant="quiet" disabled={pending} onClick={overview.dismiss}>Dismiss</ApexButton> : null}
      <AnimatePresence initial={false}>
        {state.context.error ? (
          <motion.div role="alert" {...stylex.props(styles.error, styles.message)} {...collapseMotionProps(instant)}>{state.context.error}</motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}

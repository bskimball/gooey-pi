import { useMachine } from '@xstate/react'
import { assign, fromPromise, setup } from 'xstate'
import * as S from 'effect/Schema'
import * as stylex from '@stylexjs/stylex'
import { AnimatePresence } from 'motion/react'
import { TextInput } from '@astryxdesign/core/TextInput'
import { TextArea } from '@astryxdesign/core/TextArea'
import { Badge } from '@astryxdesign/core/Badge'
import { styles as settings } from 'apex-ui/styles/settings.stylex'
import { CUSTOM_ACP_ID_PATTERN, CUSTOM_ACP_PRESETS, isCustomAcpId } from 'apex-core/custom-acp'
import type { ApexApi, CustomAcpProvider } from '@/types/api'
import { ApexButton, Modal } from '@/components/ui'
import { errorMessage } from '@/lib/errors'
import { SettingsToggle } from './SettingsToggle'

const styles = stylex.create({
  actions: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' },
  stack: { display: 'grid', gap: 12, minWidth: 0, overflowWrap: 'anywhere' },
  pair: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 },
  note: { color: 'var(--text-secondary)', fontSize: 'var(--fs-meta)', overflowWrap: 'anywhere' },
})

function draftOf(row?: CustomAcpProvider) {
  return {
    id: row?.id ?? '', name: row?.id ? row.name : '', command: row?.command ?? '',
    args: JSON.stringify(row?.args ?? []), env: JSON.stringify(row?.env ?? {}),
    defaultModel: row?.defaultModel ?? '', enabled: row?.enabled ?? true,
  }
}

type Draft = ReturnType<typeof draftOf>
type Input = { api: NonNullable<ApexApi['customAcp']>; onRefresh(): Promise<void> }
type Context = Input & {
  rows: CustomAcpProvider[]
  draft: Draft
  original?: string
  result: string
  error: string
}
type Event =
  | { type: 'edit'; row?: CustomAcpProvider }
  | { type: 'change'; values: Partial<Draft> }
  | { type: 'test' | 'toggle' | 'delete'; row: CustomAcpProvider }
  | { type: 'cancel' | 'save' | 'confirm' | 'preview' | 'retry' }

function provider({ draft, original, rows }: Context): CustomAcpProvider {
  if (!original && rows.some(row => row.id === draft.id)) throw new Error('This provider ID is already in use.')
  if (!CUSTOM_ACP_ID_PATTERN.test(draft.id)) throw new Error('Use 2–32 lowercase letters, numbers or hyphens. Start with a letter or number.')
  if (!isCustomAcpId(draft.id)) throw new Error('This provider ID is reserved for Apex.')
  const args = S.decodeUnknownOption(S.fromJsonString(S.Array(S.String)))(draft.args || '[]')
  const env = S.decodeUnknownOption(S.fromJsonString(S.Record(S.String, S.String)))(draft.env || '{}')
  if (args._tag === 'None') throw new Error('Enter arguments as a JSON array of strings.')
  if (env._tag === 'None') throw new Error('Enter environment variables as a JSON object with string values.')
  return { ...draft, name: draft.name.trim(), command: draft.command.trim(), defaultModel: draft.defaultModel.trim() || undefined, args: args.value, env: env.value }
}

const machine = setup({
  types: { context: {} as Context, input: {} as Input, events: {} as Event },
  actors: {
    list: fromPromise(({ input }: { input: Context }) => input.api.list()),
    save: fromPromise(async ({ input }: { input: Context }) => input.api.save(provider(input))),
    remove: fromPromise(async ({ input }: { input: Context }) => input.api.remove(input.draft.id)),
    test: fromPromise(async ({ input }: { input: { context: Context; preview: boolean } }) => {
      const { context, preview } = input
      const result = await context.api.test(preview ? provider(context) : context.draft.id)
      if (!result.ok) throw new Error(result.error ?? 'Connection failed')
      return ['Connected', result.agentName, result.agentVersion, result.models?.join(', ')].filter(Boolean).join(' · ')
    }),
  },
  actions: {
    clear: assign({ error: '', result: '' }),
    refresh: ({ context }) => { void context.onRefresh() },
    select: assign(({ event }) => {
      if (!('row' in event) && event.type !== 'edit') return {}
      const draft = draftOf(event.row)
      if (event.type === 'toggle') draft.enabled = !draft.enabled
      return { original: event.row?.id, draft, result: '', error: '' }
    }),
  },
}).createMachine({
  context: ({ input }) => ({ ...input, rows: [], draft: draftOf(), result: '', error: '' }),
  initial: 'loading',
  states: {
    loading: {
      invoke: {
        src: 'list', input: ({ context }) => context,
        onDone: { target: 'ready', actions: assign({ rows: ({ event }) => event.output }) },
        onError: { target: 'failed', actions: assign({ error: ({ event }) => errorMessage(event.error) }) },
      },
    },
    failed: { on: { retry: { target: 'loading', actions: 'clear' } } },
    ready: {
      on: {
        edit: { target: 'editing', actions: 'select' },
        toggle: { target: 'toggling', actions: 'select' },
        test: { target: 'testing', actions: 'select' },
        delete: { target: 'confirming', actions: 'select' },
      },
    },
    testing: {
      invoke: {
        src: 'test', input: ({ context }) => ({ context, preview: false }),
        onDone: { target: 'ready', actions: [assign({ result: ({ event }) => event.output }), 'refresh'] },
        onError: { target: 'ready', actions: assign({ error: ({ event }) => errorMessage(event.error) }) },
      },
    },
    confirming: { on: { cancel: 'ready', confirm: 'removing' } },
    removing: {
      invoke: {
        src: 'remove', input: ({ context }) => context,
        onDone: { target: 'loading', actions: 'refresh' },
        onError: { target: 'ready', actions: assign({ error: ({ event }) => errorMessage(event.error) }) },
      },
    },
    editing: {
      on: {
        cancel: { target: 'ready', actions: 'clear' },
        change: { actions: ['clear', assign({ draft: ({ context, event }) => ({ ...context.draft, ...event.values }) })] },
        save: { target: 'saving', actions: 'clear' },
        preview: { target: 'previewing', actions: 'clear' },
      },
    },
    previewing: {
      invoke: {
        src: 'test', input: ({ context }) => ({ context, preview: true }),
        onDone: { target: 'editing', actions: assign({ result: ({ event }) => event.output }) },
        onError: { target: 'editing', actions: assign({ error: ({ event }) => errorMessage(event.error) }) },
      },
    },
    toggling: {
      invoke: {
        src: 'save', input: ({ context }) => context,
        onDone: { target: 'loading', actions: 'refresh' },
        onError: { target: 'ready', actions: assign({ error: ({ event }) => errorMessage(event.error) }) },
      },
    },
    saving: {
      invoke: {
        src: 'save', input: ({ context }) => context,
        onDone: { target: 'loading', actions: 'refresh' },
        onError: { target: 'editing', actions: assign({ error: ({ event }) => errorMessage(event.error) }) },
      },
    },
  },
})

export function CustomAcpSection(props: Input) {
  const [state, send] = useMachine(machine, { input: props })
  const { draft, rows, original, error, result } = state.context
  const ready = state.matches('ready')
  const editor = state.matches('editing') || state.matches('previewing') || state.matches('saving')
  const busy = !state.matches('editing')
  const change = (values: Partial<Draft>) => send({ type: 'change', values })
  const cancel = () => send({ type: 'cancel' })
  const feedback = error ? <div role="alert">{error}</div> : result ? <div role="status">{result}</div> : null
  const incomplete = busy || !draft.id || !draft.command.trim() || !draft.name.trim()

  return (
    <section {...stylex.props(settings.settingsGroup, styles.stack)}>
      <div {...stylex.props(settings.settingsGroupHeading)}>
        <h2>Custom ACP providers</h2>
        <ApexButton disabled={!ready} onClick={() => send({ type: 'edit' })}>Add ACP provider</ApexButton>
      </div>
      <small {...stylex.props(styles.note)}>Connect a local coding agent over stdio for the Native model picker. Only add commands you trust to access your workspace.</small>
      {rows.map(row => (
        <div key={row.id}>
          <SettingsToggle label={row.name} description={'acp-' + row.id + ' / ' + (row.defaultModel ?? 'default')} checked={row.enabled} disabled={!ready} onChange={() => send({ type: 'toggle', row })} />
          <div {...stylex.props(styles.actions)}>
            <Badge variant="neutral" label={row.command} />
            <ApexButton compact disabled={!ready} onClick={() => send({ type: 'test', row })}>{state.matches('testing') && original === row.id ? 'Testing…' : 'Test connection'}</ApexButton>
            <ApexButton compact disabled={!ready} onClick={() => send({ type: 'edit', row })}>Edit</ApexButton>
            <ApexButton compact variant="quiet" disabled={!ready} onClick={() => send({ type: 'delete', row })}>Delete</ApexButton>
          </div>
          {!editor && original === row.id ? feedback : null}
        </div>
      ))}
      {state.matches('failed') ? <>{feedback}<ApexButton onClick={() => send({ type: 'retry' })}>Retry</ApexButton></> : null}
      <AnimatePresence initial={false}>
        {state.matches('confirming') ? (
          <Modal key="remove" title={'Delete ' + draft.name + '?'} onClose={cancel} footer={<>
            <ApexButton onClick={cancel}>Cancel</ApexButton>
            <ApexButton variant="primary" onClick={() => send({ type: 'confirm' })}>Delete provider</ApexButton>
          </>}>Saved conversations will remain in Apex.</Modal>
        ) : null}
        {editor ? (
          <Modal key="edit" title={original ? 'Edit ACP provider' : 'Add ACP provider'} onClose={cancel} footer={<>
            <ApexButton variant="quiet" disabled={busy} onClick={cancel}>Cancel</ApexButton>
            <ApexButton disabled={incomplete} onClick={() => send({ type: 'preview' })}>{state.matches('previewing') ? 'Testing…' : 'Test connection'}</ApexButton>
            <ApexButton variant="primary" disabled={incomplete} onClick={() => send({ type: 'save' })}>Save provider</ApexButton>
          </>}>
            <div {...stylex.props(styles.stack)}>
              {!original ? <div {...stylex.props(styles.actions)}>{CUSTOM_ACP_PRESETS.map(row =>
                <ApexButton key={row.id} compact disabled={busy} onClick={() => change(draftOf(row))}>{row.name}</ApexButton>
              )}</div> : null}
              <div {...stylex.props(styles.pair)}>
                <TextInput label="Display name" value={draft.name} isDisabled={busy} onChange={name => change({ name })} />
                <TextInput label="Provider ID" value={draft.id} isDisabled={busy || !!original} onChange={id => change({ id })} />
              </div>
              <TextInput label="Command" placeholder="Executable name or absolute path" value={draft.command} isDisabled={busy} onChange={command => change({ command })} />
              <TextInput label="Arguments (JSON array)" value={draft.args} isDisabled={busy} onChange={args => change({ args })} />
              <TextInput label="Default model" placeholder="default" value={draft.defaultModel} isDisabled={busy} onChange={defaultModel => change({ defaultModel })} />
              <TextArea label="Environment variables (JSON object)" rows={2} value={draft.env} isDisabled={busy} onChange={env => change({ env })} />
              <small {...stylex.props(styles.note)}>Variables are stored in plain text on this device. Testing runs the command and may create an empty agent session.</small>
              {feedback}
            </div>
          </Modal>
        ) : null}
      </AnimatePresence>
    </section>
  )
}

import * as stylex from '@stylexjs/stylex'
import { useMachine } from '@xstate/react'
import { assign, fromPromise, setup } from 'xstate'
import { AnimatePresence, motion } from 'motion/react'
import { TextInput } from '@astryxdesign/core/TextInput'
import { TextArea } from '@astryxdesign/core/TextArea'
import { Selector } from '@astryxdesign/core/Selector'
import { Badge } from '@astryxdesign/core/Badge'
import { styles as settings } from 'apex-ui/styles/settings.stylex'
import { AGENT_PROFILE_TEMPLATES, MAX_AGENT_PROFILES } from 'apex-core/agent-profiles'
import { APEX_THINKING_LEVELS, APEX_THINKING_LABELS, type AgentProfile, type AgentProfileInput, type ApexApi, type ApexModelDescriptor, type HarnessId } from '@/types/api'
import { ApexButton, Modal } from '@/components/ui'
import { collapseMotionProps, useInstantMotion } from '@/components/ContentMotion'
import { errorMessage } from '@/lib/errors'

const styles = stylex.create({
  stack: { display: 'grid', gap: 12, minWidth: 0, overflowWrap: 'anywhere' },
  row: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  details: { flexGrow: 1, flexBasis: 200, minWidth: 0 },
  note: { color: 'var(--text-secondary)', fontSize: 'var(--fs-meta)', display: 'block', marginTop: 4 },
  pair: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 },
})

interface Props {
  api: NonNullable<ApexApi['agentProfiles']>
  providers: Pick<ApexApi['providers'], 'catalog'>
  harness: HarnessId
}
interface Context extends Props {
  rows: AgentProfile[]
  models: ApexModelDescriptor[]
  draft: AgentProfileInput
  error: string
  catalogError: string
}
type Event =
  | { type: 'edit', row?: AgentProfile }
  | { type: 'remove', row: AgentProfile }
  | { type: 'template', template: AgentProfileInput }
  | { type: 'change', values: Partial<AgentProfileInput> }
  | { type: 'save' | 'confirm' | 'cancel' | 'retry' }

function newId(name: string, rows: AgentProfile[]) {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 44).replace(/^-|-$/g, '') || 'profile'
  let id = base
  for (let i = 2; rows.some(row => row.id === id); i++) id = base + '-' + i
  return id
}

const machine = setup({
  types: { input: {} as Props, context: {} as Context, events: {} as Event },
  actors: {
    catalog: fromPromise(async ({ input }: { input: Props }) => {
      const { models, providers } = await input.providers.catalog(false, input.harness)
      return models.filter(model => model.available && model.enabled !== false && providers.some(provider => provider.enabled && provider.id === model.provider))
    }),
    list: fromPromise(({ input }: { input: Props }) => input.api.list()),
    save: fromPromise(({ input }: { input: Context }) => {
      const { draft, rows } = input
      return input.api.save({ ...draft, name: draft.name.trim(), id: draft.id || newId(draft.name, rows) })
    }),
    remove: fromPromise(({ input }: { input: Context }) => input.api.remove(input.draft.id)),
  },
}).createMachine({
  context: ({ input }) => ({ ...input, rows: [], models: [], draft: { name: '', id: '' }, error: '', catalogError: '' }),
  invoke: {
    src: 'catalog', input: ({ context }) => context,
    onDone: { actions: assign({ models: ({ event }) => event.output }) },
    onError: { actions: assign({ catalogError: 'Model catalog unavailable. You can still use the current model.' }) },
  },
  initial: 'loading',
  states: {
    loading: {
      entry: assign({ error: '' }),
      invoke: {
        src: 'list', input: ({ context }) => context,
        onDone: { target: 'ready', actions: assign({ rows: ({ event }) => event.output }) },
        onError: { target: 'failed', actions: assign({ error: ({ event }) => errorMessage(event.error) }) },
      },
    },
    failed: { on: { retry: 'loading' } },
    ready: {
      on: {
        edit: { target: 'editing', actions: assign({ draft: ({ event }) => event.row ?? { name: '', id: '' }, error: '' }) },
        remove: { target: 'confirming', actions: assign({ draft: ({ event }) => event.row, error: '' }) },
      },
    },
    editing: {
      on: {
        change: { actions: assign({ draft: ({ context, event }) => ({ ...context.draft, ...event.values }), error: '' }) },
        template: { target: 'saving', actions: assign({ draft: ({ event }) => ({ ...event.template, id: '' }), error: '' }) },
        save: 'saving', cancel: 'ready',
      },
    },
    saving: {
      invoke: {
        src: 'save', input: ({ context }) => context, onDone: 'loading',
        onError: { target: 'editing', actions: assign({ error: ({ event }) => errorMessage(event.error) }) },
      },
    },
    confirming: { on: { confirm: 'deleting', cancel: 'ready' } },
    deleting: {
      invoke: {
        src: 'remove', input: ({ context }) => context, onDone: 'loading',
        onError: { target: 'confirming', actions: assign({ error: ({ event }) => errorMessage(event.error) }) },
      },
    },
  },
})

const inherit = { value: '', label: 'Keep current' }
export function AgentProfilesSection(props: Props) {
  const [state, send] = useMachine(machine, { input: props })
  const instant = useInstantMotion()
  const { rows, models, draft, error, catalogError } = state.context
  const ready = state.matches('ready')
  const saving = state.matches('saving')
  const deleting = state.matches('deleting')
  const cancel = () => send({ type: 'cancel' })
  const change = (values: Partial<AgentProfileInput>) => send({ type: 'change', values })
  const feedback = error ? <div role="alert">{error}</div> : null
  const model = models.find(item => item.key === draft.modelKey)
  const levels = model?.availableThinkingLevels ?? APEX_THINKING_LEVELS
  const full = rows.length >= MAX_AGENT_PROFILES
  return (
    <section {...stylex.props(settings.settingsGroup, styles.stack)}>
      <div {...stylex.props(settings.settingsGroupHeading)}>
        <h2>Agent profiles</h2>
        <ApexButton compact disabled={!ready || full} onClick={() => send({ type: 'edit' })}>New profile</ApexButton>
      </div>
      <small {...stylex.props(styles.note)}>Apply a preset in the composer. Native orchestrators can use the name, model, thinking level and routing hint when delegating.{full && ' All 64 profiles are in use.'}</small>
      <AnimatePresence initial={false}>
        {rows.map(row => (
          <motion.div key={row.id} {...collapseMotionProps(instant)} {...stylex.props(styles.row)}>
            <div {...stylex.props(styles.details)}>
              <div {...stylex.props(styles.row)}>
                <strong>{row.name}</strong>
                <Badge variant="neutral" label={row.modelKey || 'Current model'} />
                <Badge variant="neutral" label={row.thinking ? APEX_THINKING_LABELS[row.thinking] : 'Current thinking'} />
              </div>
              {row.description && <small {...stylex.props(styles.note)}>{row.description}</small>}
              {row.whenToUse && <small {...stylex.props(styles.note)}>{row.whenToUse}</small>}
            </div>
            <ApexButton compact disabled={!ready} onClick={() => send({ type: 'edit', row })}>Edit</ApexButton>
            <ApexButton compact variant="quiet" disabled={!ready} onClick={() => send({ type: 'remove', row })}>Delete</ApexButton>
          </motion.div>
        ))}
      </AnimatePresence>
      {state.matches('failed') && <>{feedback}<ApexButton onClick={() => send({ type: 'retry' })}>Retry</ApexButton></>}
      <AnimatePresence initial={false}>
        {(state.matches('confirming') || deleting) && (
          <Modal key="delete" title={'Delete ' + draft.name + '?'} onClose={cancel} footer={<>
            <ApexButton disabled={deleting} onClick={cancel}>Cancel</ApexButton>
            <ApexButton disabled={deleting} variant="primary" onClick={() => send({ type: 'confirm' })}>Delete profile</ApexButton>
          </>}>Existing conversations will be preserved.{feedback}</Modal>
        )}
        {(state.matches('editing') || saving) && (
          <Modal key="editor" title={draft.id ? 'Edit profile' : 'New profile'} onClose={cancel} footer={<>
            <ApexButton disabled={saving} onClick={cancel}>Cancel</ApexButton>
            <ApexButton variant="primary" disabled={saving || !draft.name.trim()} onClick={() => send({ type: 'save' })}>Save profile</ApexButton>
          </>}>
            <div {...stylex.props(styles.stack)}>
              {!draft.id && <div {...stylex.props(styles.row)}>
                <small>Save a starter</small>
                {AGENT_PROFILE_TEMPLATES.map(template => <ApexButton key={template.id} compact disabled={saving} onClick={() => send({ type: 'template', template })}>{template.name}</ApexButton>)}
              </div>}
              <TextInput label="Name" isRequired value={draft.name} onChange={name => change({ name: name.slice(0, 80) })} />
              <TextInput label="Description" value={draft.description ?? ''} onChange={description => change({ description: description.slice(0, 200) })} />
              {catalogError && <small>{catalogError}</small>}
              <Selector label="Model" value={draft.modelKey ?? ''} options={[inherit,
                ...(!model && draft.modelKey ? [{ value: draft.modelKey, label: draft.modelKey + ' (unavailable)' }] : []),
                ...models.map(item => ({ value: item.key, label: item.key }))]}
                onChange={key => {
                  const next = models.find(item => item.key === key)
                  change({ modelKey: key || undefined, thinking: next && draft.thinking && !next.availableThinkingLevels.includes(draft.thinking) ? undefined : draft.thinking,
                    fast: next && !next.fastModeSupported ? undefined : draft.fast })
                }} />
              <div {...stylex.props(styles.pair)}>
                <Selector label="Thinking" value={draft.thinking ?? ''} options={[inherit, ...levels.map(value => ({ value, label: APEX_THINKING_LABELS[value] }))]}
                  onChange={value => change({ thinking: levels.find(level => level === value) })} />
                <Selector label="Fast mode" isDisabled={model && !model.fastModeSupported} value={draft.fast === undefined ? '' : String(draft.fast)}
                  options={[inherit, { value: 'true', label: 'On' }, { value: 'false', label: 'Off' }]}
                  onChange={value => change({ fast: value ? value === 'true' : undefined })} />
              </div>
              <Selector label="Native permissions" value={draft.permissionMode ?? ''} options={[inherit, { value: 'supervised', label: 'Supervised' }, { value: 'full', label: 'Full access' }]}
                onChange={value => change({ permissionMode: value === 'full' || value === 'supervised' ? value : undefined })} />
              <TextArea label="When to use" rows={2} maxLength={300} value={draft.whenToUse ?? ''} onChange={whenToUse => change({ whenToUse })} />
              <TextArea label="Session guidance" placeholder="Included with messages while this profile is active" rows={3} maxLength={4000} value={draft.systemPrompt ?? ''} onChange={systemPrompt => change({ systemPrompt })} />
              {feedback}
            </div>
          </Modal>
        )}
      </AnimatePresence>
    </section>
  )
}

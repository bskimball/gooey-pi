import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import { TextInput } from '@astryxdesign/core/TextInput'
import * as stylex from '@stylexjs/stylex'
import { useMachine } from '@xstate/react'
import { AnimatePresence, motion } from 'motion/react'
import { assign, fromPromise, setup } from 'xstate'
import type { SecretAttachment } from '@/types/api'
import { forgetSecret, type useComposerSecrets } from '@/lib/composer-secrets'
import { arrivalMotionProps, collapseMotionProps, SurfaceSwap, useInstantMotion } from './ContentMotion'
import { ApexButton, IconButton, Modal } from './ui'
import { LockKey, X } from './icons'

const styles = stylex.create({
  fields: { display: 'grid', gap: 14 },
  note: { fontSize: 12, lineHeight: 1.5, color: 'var(--text-muted)' },
  chips: { display: 'flex', flexWrap: 'wrap', gap: 6 },
  chip: { display: 'inline-flex', alignItems: 'center', gap: 5, paddingLeft: 8, backgroundColor: 'var(--surface-raised)', borderRadius: 8, fontSize: 12, overflowWrap: 'anywhere' },
})

type Fields = { op: boolean; label: string; value: string }
type Events = { type: 'EDIT'; fields: Partial<Fields> } | { type: 'SUBMIT' } | { type: 'CANCEL' }

const machine = setup({
  types: {} as {
    context: Fields & { error: string; attach: (item: SecretAttachment) => void }
    input: { attach: (item: SecretAttachment) => void }
    events: Events
  },
  actors: {
    save: fromPromise(async ({ input, signal }: { input: Fields; signal: AbortSignal }) => {
      const api = window.apex.secrets
      const { op, label, value } = input
      if (op && !(await api.check1Password())) throw new Error('1Password CLI unavailable')
      if (signal.aborted) return
      const result = op ? await api.resolveOpReference(value, label) : await api.storeEphemeral(label, value)
      if ('ok' in result && !result.ok) throw new Error('Verification failed')
      const item = { id: result.id, label: result.label }
      if (signal.aborted) forgetSecret(item)
      else return item
    }),
  },
}).createMachine({
  initial: 'editing',
  on: { CANCEL: { target: '.cancelled', actions: assign({ value: '' }) } },
  context: ({ input }) => ({ ...input, op: false, label: '', value: '', error: '' }),
  states: {
    editing: {
      on: {
        EDIT: { actions: assign(({ event }) => ({ ...event.fields, error: '' })) },
        SUBMIT: { target: 'saving', guard: ({ context }) => !!context.label.trim() && !!context.value },
      },
    },
    saving: {
      invoke: {
        src: 'save',
        input: ({ context }) => context,
        onDone: {
          target: 'attached',
          actions: [
            assign({ value: '' }),
            ({ context, event }) => {
              if (event.output) context.attach(event.output)
            },
          ],
        },
        onError: {
          target: 'editing',
          actions: assign({
            error: ({ context }) =>
              context.op ? 'Could not verify. Check the 1Password CLI, sign-in and reference.' : 'Could not attach. Use a distinct public label (up to 80 characters) and a non-empty value.',
          }),
        },
      },
    },
    attached: { type: 'final' },
    cancelled: { type: 'final' },
  },
})

function SecretInputModal({ attach, close }: { attach(item: SecretAttachment): void; close(): void }) {
  const [state, send] = useMachine(machine, { input: { attach } })
  const { op, label, value, error } = state.context
  const busy = !state.matches('editing')
  const instant = useInstantMotion()
  const edit = (fields: Partial<Fields>) => send({ type: 'EDIT', fields })
  const cancel = () => {
    send({ type: 'CANCEL' })
    close()
  }
  return (
    <Modal
      title="Attach secret"
      onClose={cancel}
      footer={
        <>
          <ApexButton onClick={cancel}>Cancel</ApexButton>
          <ApexButton variant="primary" disabled={busy || !value || !label.trim()} onClick={() => send({ type: 'SUBMIT' })}>
            {op ? (busy ? 'Verifying…' : 'Verify & attach') : 'Attach'}
          </ApexButton>
        </>
      }
    >
      <div {...stylex.props(styles.fields)}>
        <SegmentedControl label="Secret source" layout="fill" value={op ? 'op' : 'masked'} isDisabled={busy} onChange={(mode) => edit({ op: mode === 'op', value: '' })}>
          <SegmentedControlItem value="masked" label="Masked value" />
          <SegmentedControlItem value="op" label="1Password (op://)" />
        </SegmentedControl>
        <TextInput label="Public label" hasAutoFocus value={label} isDisabled={busy} onChange={(label) => edit({ label })} />
        <SurfaceSwap contentKey={String(op)} instant={instant}>
          <TextInput
            label={op ? '1Password reference' : 'Secret value'}
            type={op ? 'text' : 'password'}
            autoComplete="off"
            placeholder={op ? 'op://vault/item/field' : undefined}
            value={value}
            isDisabled={busy}
            onChange={(value) => edit({ value })}
          />
        </SurfaceSwap>
        <div {...stylex.props(styles.note)}>Attachments expire in 30 minutes. Sending shares the value with the agent. The agent and provider may save it in their history.</div>
        {error && <div role="alert">{error}</div>}
      </div>
    </Modal>
  )
}

export function ComposerSecrets({ secrets }: { secrets: ReturnType<typeof useComposerSecrets> }) {
  const instant = useInstantMotion()
  return (
    <>
      <AnimatePresence initial={false}>{secrets.open && <SecretInputModal key="secret" attach={secrets.attach} close={() => secrets.setOpen(false)} />}</AnimatePresence>
      <AnimatePresence initial={false}>
        {!!secrets.attachments.length && (
          <motion.div key="secrets" {...stylex.props(styles.chips)} {...collapseMotionProps(instant)}>
            <AnimatePresence initial={false}>
              {secrets.attachments.map((item) => (
                <motion.span key={item.id} {...stylex.props(styles.chip)} {...arrivalMotionProps(instant, true)} exit={instant ? undefined : { opacity: 0, transition: { duration: 0.1 } }}>
                  <LockKey size={14} />
                  {item.label}
                  <IconButton size="small" label={`Remove secret ${item.label}`} onClick={() => secrets.remove(item)}>
                    <X size={12} />
                  </IconButton>
                </motion.span>
              ))}
            </AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  )
}

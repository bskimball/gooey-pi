import { createContext, useCallback, useMemo, type ReactNode } from 'react'
import * as stylex from '@stylexjs/stylex'
import { Dialog } from '@astryxdesign/core/Dialog'
import { TextInput } from '@astryxdesign/core/TextInput'
import { TextArea } from '@astryxdesign/core/TextArea'
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import { useMachine } from '@xstate/react'
import { assign, fromPromise, setup } from 'xstate'
import { AnimatePresence, motion } from 'motion/react'
import {
  checkShortcut, deletePromptShortcut, matchesShortcutScope, suggestShortcutName, upsertPromptShortcut,
  type ShortcutDraft,
} from '@/lib/prompt-shortcuts'
import type { PromptShortcut } from '@/types/api'
import { collapseMotionProps, SurfaceSwap, useInstantMotion } from './ContentMotion'
import { ApexButton, IconButton } from './ui'
import { PencilSimple, Trash } from './icons'

const ShortcutDialog = motion.create(Dialog)

const styles = stylex.create({
  body: { display: 'flex', flexDirection: 'column', gap: 16, overflowY: 'auto', maxHeight: '70dvh', padding: 4 },
  title: { fontSize: 18, fontWeight: 600, margin: 0, color: 'var(--text)' },
  hint: { fontSize: 13, lineHeight: 1.45, color: 'var(--text-secondary)', overflowWrap: 'anywhere' },
  error: { color: 'var(--danger)' },
  actions: { display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' },
  manage: { marginInlineEnd: 'auto' },
  row: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingBlock: 6, gap: 8 },
  name: { fontSize: 14, fontWeight: 600, overflowWrap: 'anywhere' },
  list: { maxHeight: '40dvh', overflowY: 'auto' },
})

export const SaveShortcutContext = createContext<((text: string) => void) | undefined>(undefined)

type Update = (shortcuts: PromptShortcut[]) => Promise<void>
interface Context {
  draft: ShortcutDraft
  shortcuts: readonly PromptShortcut[]
  removal?: PromptShortcut
  failure?: string
}

type Event =
  | { type: 'OPEN'; text: string; projectPath?: string; shortcuts: readonly PromptShortcut[] }
  | { type: 'CHANGE'; patch: Partial<ShortcutDraft> }
  | { type: 'EDIT' | 'REMOVE'; shortcut: PromptShortcut }
  | { type: 'SAVE' | 'MANAGE' | 'BACK' | 'DELETE' | 'CLOSE' }

const empty: Context = { draft: { name: '', prompt: '', scope: 'global' }, shortcuts: [] }

function shortcutMachine(update: Update) {
  return setup({
    types: { context: {} as Context, events: {} as Event },
    actors: {
      persist: fromPromise(async ({ input }: { input: Context }) => {
        const now = new Date().toISOString()
        const next = input.removal
          ? deletePromptShortcut(input.shortcuts, input.removal.id)
          : upsertPromptShortcut(input.shortcuts, { ...input.draft, id: crypto.randomUUID(), createdAt: now, updatedAt: now })
        await update(next)
        return next
      }),
    },
  }).createMachine({
    initial: 'closed',
    context: empty,
    states: {
      closed: {
        entry: assign(() => ({ ...empty, failure: undefined, removal: undefined })),
        on: {
          OPEN: {
            target: 'editing',
            actions: assign(({ event }) => ({
              draft: {
                name: suggestShortcutName(event.text), prompt: event.text, projectPath: event.projectPath,
                scope: event.projectPath ? 'project' as const : 'global' as const,
              },
              shortcuts: event.shortcuts,
            })),
          },
        },
      },
      editing: {
        on: {
          CHANGE: { actions: assign(({ context, event }) => ({ draft: { ...context.draft, ...event.patch }, failure: undefined })) },
          SAVE: { target: 'saving', guard: ({ context }) => !checkShortcut(context.shortcuts, context.draft).error },
          MANAGE: { target: 'managing', actions: assign({ failure: undefined }) },
          CLOSE: 'closed',
        },
      },
      saving: {
        invoke: {
          src: 'persist', input: ({ context }) => context,
          onDone: 'closed',
          onError: { target: 'editing', actions: assign({ failure: 'Could not save the shortcut. Try again.' }) },
        },
      },
      managing: {
        entry: assign({ removal: undefined, failure: undefined }),
        on: {
          EDIT: {
            target: 'editing',
            actions: assign(({ context, event }) => {
              const { name, prompt, scope } = event.shortcut
              return { draft: { ...context.draft, name, prompt, scope } }
            }),
          },
          REMOVE: { target: 'confirming', actions: assign({ removal: ({ event }) => event.shortcut }) },
          BACK: 'editing',
          CLOSE: 'closed',
        },
      },
      confirming: { on: { DELETE: 'deleting', BACK: 'managing', CLOSE: 'closed' } },
      deleting: {
        invoke: {
          src: 'persist', input: ({ context }) => context,
          onDone: { target: 'managing', actions: assign({ shortcuts: ({ event }) => event.output }) },
          onError: { target: 'confirming', actions: assign({ failure: 'Could not delete the shortcut. Try again.' }) },
        },
      },
    },
  })
}

interface Props {
  children: ReactNode
  projectPath?: string
  shortcuts?: readonly PromptShortcut[]
  onUpdate?: Update
}

export function PromptShortcutDialog({ children, projectPath, shortcuts, onUpdate }: Props) {
  const machine = useMemo(() => shortcutMachine(async next => {
    if (!onUpdate) throw new Error('Shortcut settings unavailable')
    await onUpdate(next)
  }), [onUpdate])
  const [state, send] = useMachine(machine)
  const instant = useInstantMotion()
  const open = useCallback((text: string) => {
    send({ type: 'OPEN', text, projectPath, shortcuts: shortcuts ?? [] })
  }, [projectPath, send, shortcuts])
  const { draft, failure, removal } = state.context
  const { name, existing, error } = checkShortcut(state.context.shortcuts, draft)
  const saved = state.context.shortcuts.filter(entry => entry.scope === 'global' || matchesShortcutScope(entry, 'project', draft.projectPath))
  const saving = state.matches('saving')
  const deleting = state.matches('deleting')
  const scopeLabel = (scope: PromptShortcut['scope']) => scope === 'project' ? 'in this project' : 'in all projects'
  const title = removal ? 'Delete shortcut?' : state.matches('managing') ? 'Manage shortcuts' : 'Save as shortcut'
  const close = () => send({ type: 'CLOSE' })
  const change = (patch: Partial<ShortcutDraft>) => send({ type: 'CHANGE', patch })
  return (
    <SaveShortcutContext.Provider value={onUpdate ? open : undefined}>
      {children}
      <AnimatePresence initial={false}>
        {!state.matches('closed') && <ShortcutDialog key="shortcuts" isOpen aria-label={title} purpose={saving || deleting ? 'required' : 'form'}
          exit={instant ? undefined : { opacity: 0, transition: { duration: 0.1, ease: [0.2, 0, 0, 1] } }}
          onOpenChange={next => { if (!next) close() }} width={500} padding={5}>
          <SurfaceSwap contentKey={title} instant={instant}>
            <div {...stylex.props(styles.body)}>
              <h2 {...stylex.props(styles.title)}>{title}</h2>
              {removal ? <>
                <div {...stylex.props(styles.hint)}>Remove /{removal.name} {scopeLabel(removal.scope)}?</div>
                <div {...stylex.props(styles.actions)}>
                  <ApexButton disabled={deleting} onClick={() => send({ type: 'BACK' })}>Cancel</ApexButton>
                  <ApexButton variant="danger" disabled={deleting} onClick={() => send({ type: 'DELETE' })}>Delete shortcut</ApexButton>
                </div>
              </> : state.matches('managing') ? <>
                <div {...stylex.props(styles.list)}>
                  {!saved.length && <div {...stylex.props(styles.hint)}>No shortcuts available in this project.</div>}
                  {saved.map(entry => (
                    <div key={entry.id} {...stylex.props(styles.row)}>
                      <div>
                        <div {...stylex.props(styles.name)}>/{entry.name}</div>
                        <div {...stylex.props(styles.hint)}>{entry.scope === 'project' ? 'This project' : 'All projects'}</div>
                      </div>
                      <div {...stylex.props(styles.actions)}>
                        <IconButton label={`Edit /${entry.name} ${scopeLabel(entry.scope)}`} onClick={() => send({ type: 'EDIT', shortcut: entry })}><PencilSimple size={16} /></IconButton>
                        <IconButton label={`Delete /${entry.name} ${scopeLabel(entry.scope)}`} onClick={() => send({ type: 'REMOVE', shortcut: entry })}><Trash size={16} /></IconButton>
                      </div>
                    </div>
                  ))}
                </div>
                <div {...stylex.props(styles.actions)}>
                  <ApexButton onClick={() => send({ type: 'BACK' })}>Back</ApexButton>
                  <ApexButton variant="primary" onClick={close}>Done</ApexButton>
                </div>
              </> : <>
                <SegmentedControl label="Shortcut scope" layout="fill" value={draft.scope} isDisabled={saving}
                  onChange={value => change({ scope: value === 'global' ? 'global' : 'project' })}>
                  <SegmentedControlItem value="project" label="This project" isDisabled={!draft.projectPath} />
                  <SegmentedControlItem value="global" label="All projects" />
                </SegmentedControl>
                <TextInput label="Shortcut name" hasAutoFocus placeholder="ship" value={draft.name} isDisabled={saving}
                  onChange={name => change({ name })} />
                <div aria-live="polite" {...stylex.props(styles.hint, !!error && styles.error)}>
                  {error ?? (existing ? `Replaces existing /${name} ${scopeLabel(draft.scope)}.` : `Type /${name} to insert this prompt and edit it before sending.`)}
                </div>
                <TextArea label="Prompt" rows={6} value={draft.prompt} isDisabled={saving} onChange={prompt => change({ prompt })} />
                <div {...stylex.props(styles.actions)}>
                  {saved.length > 0 && <ApexButton variant="quiet" xstyle={styles.manage} disabled={saving} onClick={() => send({ type: 'MANAGE' })}>Manage shortcuts</ApexButton>}
                  <ApexButton disabled={saving} onClick={close}>Cancel</ApexButton>
                  <ApexButton variant="primary" disabled={saving || !!error} onClick={() => send({ type: 'SAVE' })}>{existing ? 'Replace shortcut' : 'Save shortcut'}</ApexButton>
                </div>
              </>}
              <AnimatePresence initial={false}>
                {failure && <motion.div role="alert" {...stylex.props(styles.hint, styles.error)} {...collapseMotionProps(instant)}>{failure}</motion.div>}
              </AnimatePresence>
            </div>
          </SurfaceSwap>
        </ShortcutDialog>}
      </AnimatePresence>
    </SaveShortcutContext.Provider>
  )
}

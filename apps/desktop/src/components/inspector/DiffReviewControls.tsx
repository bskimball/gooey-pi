import * as stylex from '@stylexjs/stylex'
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput'
import { TextArea } from '@astryxdesign/core/TextArea'
import { TextInput } from '@astryxdesign/core/TextInput'
import { Banner } from '@astryxdesign/core/Banner'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import { useLayoutEffect, useRef, useState } from 'react'
import { EXCERPT_LIMIT, useTaskWorkflowContext } from '@/lib/task-context'
import { Collapse, collapseMotionProps, Reveal, useInstantMotion } from '../ContentMotion'
import { ArrowDown, ArrowUp, X } from '../icons'
import { ApexButton, IconButton, Modal } from '../ui'
import type { Anchor, PanelSend, PanelState, ReviewComment } from './changesPanelMachine'

const styles = stylex.create({
  row: { display: 'flex', gap: 6, padding: 6, alignItems: 'center', flexWrap: 'wrap', backgroundColor: 'var(--sidebar)', fontSize: 'var(--fs-meta)' },
  fields: { display: 'grid', gap: 12, minWidth: 0 },
  snippet: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 120, overflow: 'auto' },
  sticky: { position: 'sticky', top: 0, left: 0, zIndex: 3 },
  search: { flex: 1, minWidth: 80 },
})

export function FindBar({ send, query, match, count }: { send: PanelSend; query: string; match: number; count: number }) {
  const instant = useInstantMotion()
  const present = useIsPresent()
  const field = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    if (present) field.current?.focus({ preventScroll: true })
  }, [present])
  const move = (step: number) => { if (count) send({ type: 'MATCH', match: (match + count + step) % count }) }
  return (
    <motion.div {...stylex.props(styles.sticky)} inert={!present} aria-hidden={!present || undefined} {...collapseMotionProps(instant)}>
      <div role="search" {...stylex.props(styles.row)} onKeyDown={event => {
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
          event.preventDefault()
          move(event.shiftKey ? -1 : 1)
        }
      }}>
        <div {...stylex.props(styles.search)}>
          <TextInput ref={field} label="Find in diff" isLabelHidden placeholder="Find in diff" value={query} onChange={query => send({ type: 'QUERY', query })} />
        </div>
        <output>{count ? match + 1 : 0} of {count}{count === 5000 ? '+' : ''}</output>
        <IconButton size="small" label="Previous match" disabled={!count} onClick={() => move(-1)}><ArrowUp /></IconButton>
        <IconButton size="small" label="Next match" disabled={!count} onClick={() => move(1)}><ArrowDown /></IconButton>
        <IconButton size="small" label="Close find" onClick={() => send({ type: 'CLOSE_FIND' })}><X /></IconButton>
      </div>
    </motion.div>
  )
}

function bundle(comments: ReviewComment[]) {
  return comments.map(c => `${c.path} · ${c.scope} · ${c.location}\n${c.snippet}\n${c.message}`).join('\n\n')
}

function CommentModal({ anchor, comments, send }: { anchor: Anchor; comments: ReviewComment[]; send: PanelSend }) {
  const instant = useInstantMotion()
  const [message, setMessage] = useState('')
  const comment = { ...anchor, message: message.trim() }
  const tooLong = bundle([...comments, comment]).length > EXCERPT_LIMIT
  const close = () => send({ type: 'CANCEL_COMMENT' })
  return <Modal title="Add review comment" onClose={close} footer={<>
    <ApexButton variant="quiet" onClick={close}>Cancel</ApexButton>
    <ApexButton variant="primary" disabled={!comment.message || tooLong} onClick={() => send({ type: 'ADD_COMMENT', comment })}>Add comment</ApexButton>
  </>}>
    <p>{anchor.path} · {anchor.location}</p>
    <pre {...stylex.props(styles.snippet)}>{anchor.snippet}</pre>
    <TextArea label="Review comment" hasAutoFocus value={message} onChange={setMessage} />
    <Reveal instant={instant}>{tooLong && <Banner status="error" title="Shorten the comment or send your current review first." />}</Reveal>
  </Modal>
}

function PrModal({ send, pending, error }: { send: PanelSend; pending: boolean; error: string }) {
  const instant = useInstantMotion()
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [base, setBase] = useState('')
  const [draft, setDraft] = useState(false)
  const close = () => send({ type: 'CLOSE_PR' })
  return <Modal title="Create pull request" onClose={close} footer={<>
    <ApexButton variant="quiet" disabled={pending} onClick={close}>Cancel</ApexButton>
    <ApexButton variant="primary" disabled={!title.trim() || pending} onClick={() => send({
      type: 'CREATE_PR', input: { title: title.trim(), body, draft, ...(base.trim() && { base: base.trim() }) },
    })}>{pending ? 'Creating…' : 'Create PR'}</ApexButton>
  </>}>
    <div {...stylex.props(styles.fields)}>
      <Reveal instant={instant}>{error && <Banner role="alert" status="error" title={error} />}</Reveal>
      <TextInput label="Title" hasAutoFocus value={title} onChange={value => setTitle(value.slice(0, 256))} />
      <TextArea label="Description" value={body} onChange={setBody} maxLength={20000} />
      <TextInput label="Base branch" placeholder="Repository default" value={base} onChange={setBase} />
      <CheckboxInput label="Create as draft" value={draft} onChange={setDraft} />
    </div>
  </Modal>
}

export function DiffReviewControls({ state, send }: { state: PanelState; send: PanelSend }) {
  const workflow = useTaskWorkflowContext()
  const instant = useInstantMotion()
  const { anchor, comments, actionError } = state.context
  const creating = state.matches({ remote: 'creating' })
  const submit = () => {
    if (!workflow?.sessionFile) return
    workflow.attach({ source: 'Diff review', sessionFile: workflow.sessionFile, text: bundle(comments) })
    send({ type: 'CLEAR_COMMENTS' })
  }
  return <AnimatePresence initial={false}>
    {anchor && <CommentModal key="comment" anchor={anchor} comments={comments} send={send} />}
    {(creating || state.matches({ remote: 'editing' })) && <PrModal key="pr" send={send} pending={creating} error={actionError} />}
    {!!comments.length && <Collapse key="tray" instant={instant}>
      <div {...stylex.props(styles.row)}>
        <span>{comments.length} {comments.length === 1 ? 'comment' : 'comments'}</span>
        <ApexButton compact variant="primary" disabled={!workflow?.sessionFile} onClick={submit}>Send review to agent</ApexButton>
        <ApexButton compact variant="quiet" onClick={() => send({ type: 'CLEAR_COMMENTS' })}>Clear</ApexButton>
      </div>
    </Collapse>}
  </AnimatePresence>
}

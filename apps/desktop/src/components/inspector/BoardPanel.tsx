import { Badge } from '@astryxdesign/core/Badge'
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl'
import { TextArea } from '@astryxdesign/core/TextArea'
import { TextInput } from '@astryxdesign/core/TextInput'
import * as stylex from '@stylexjs/stylex'
import { useMachine } from '@xstate/react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useState, type ReactNode } from 'react'
import type { BoardItem, BoardPost } from '@/types/api'
import { arrivalMotionProps, useInstantMotion } from '../ContentMotion'
import { Trash } from '../icons'
import { ApexButton, EmptyState, IconButton } from '../ui'
import { boardPanelMachine } from './boardPanelMachine'

const styles = stylex.create({
  panel: { height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 },
  switcher: { padding: '10px 12px', borderBottom: '1px solid var(--border)' },
  content: { flex: 1, minHeight: 0 },
  scroll: { height: '100%', overflowY: 'auto', padding: '12px', boxSizing: 'border-box' },
  stack: { display: 'flex', flexDirection: 'column', gap: '10px' },
  row: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
  end: { marginLeft: 'auto' },
  item: { borderTop: '1px solid var(--border)', paddingBlock: '12px', overflowWrap: 'anywhere', fontSize: '13px' },
  details: { whiteSpace: 'pre-wrap', lineHeight: 1.5, color: 'var(--text-secondary)' },
})

function Composer({ busy, post }: { busy: boolean; post: (draft: Omit<BoardPost, 'boardId'>) => void }) {
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [kind, setKind] = useState<BoardItem['kind']>('task')
  return (
    <form
      {...stylex.props(styles.stack)}
      onSubmit={(event) => {
        event.preventDefault()
        if (!busy && title.trim()) post({ title: title.trim(), body, kind })
      }}
    >
      <TextInput label="Title" isLabelHidden placeholder={kind === 'task' ? 'What needs doing?' : 'Note title'} value={title} onChange={(value) => setTitle(value.slice(0, 240))} isDisabled={busy} />
      <TextArea label="Details" isLabelHidden placeholder="Details (optional)" rows={2} maxLength={8000} value={body} onChange={setBody} isDisabled={busy} />
      <div {...stylex.props(styles.row)}>
        <SegmentedControl size="sm" label="Item type" value={kind} isDisabled={busy} onChange={(value) => setKind(value === 'note' ? 'note' : 'task')}>
          <SegmentedControlItem label="Task" value="task" />
          <SegmentedControlItem label="Note" value="note" />
        </SegmentedControl>
        <ApexButton xstyle={styles.end} compact type="submit" variant="primary" disabled={busy || !title.trim()}>
          Add {kind}
        </ApexButton>
      </div>
    </form>
  )
}

function Status({ item }: { item: BoardItem }) {
  if (item.kind === 'note') return <Badge variant="purple" label="Note" />
  switch (item.status) {
    case 'done':
      return <Badge variant="success" label="Done" />
    case 'blocked':
      return <Badge variant="warning" label="Blocked" />
    case 'claimed':
      return <Badge variant="info" label={`Claimed by ${item.claimedByRole || item.claimedByRuntime}`} />
    case 'open':
      return <Badge label="Open" />
  }
}

type Props = { sessionKey?: string; cwd?: string; children?: ReactNode }

export function BoardPanel(props: Props) {
  return <BoardWorkspace key={JSON.stringify([props.sessionKey, props.cwd])} {...props} />
}

function BoardWorkspace({ sessionKey, cwd, children }: Props) {
  const api = window.apex?.boards
  const instant = useInstantMotion()
  const [view, setView] = useState(children ? 'workers' : 'board')
  const [state, send] = useMachine(boardPanelMachine, { input: { api, sessionKey, cwd } })
  useEffect(() => api?.onChanged(() => send({ type: 'refresh' })), [api, send])
  const { snapshots, target, error, posted } = state.context
  const items = snapshots.flatMap(({ board, items }) => items.map((item) => ({ item, name: board.name })))
  const count = items.filter(({ item }) => item.kind === 'task' && (item.status === 'open' || item.status === 'claimed')).length
  const busy = !state.matches('ready')
  const exit = instant ? undefined : { opacity: 0, transition: { duration: 0.1, ease: [0.2, 0, 0, 1] as const } }
  return (
    <div {...stylex.props(styles.panel)}>
      {children && (
        <div {...stylex.props(styles.switcher)}>
          <SegmentedControl label="Specialists view" layout="fill" size="sm" value={view} onChange={setView}>
            <SegmentedControlItem value="workers" label="Workers" />
            <SegmentedControlItem value="board" label="Board" icon={items.length ? <Badge label={String(count)} variant={count ? 'info' : 'neutral'} /> : undefined} />
          </SegmentedControl>
        </div>
      )}
      <AnimatePresence initial={false} mode="wait">
        <motion.div key={view} {...stylex.props(styles.content)} {...arrivalMotionProps(instant, true)} exit={exit}>
          {view === 'workers' ? (
            children
          ) : (
            <section aria-label="Task board" {...stylex.props(styles.scroll)}>
              <div {...stylex.props(styles.stack)}>
                <SegmentedControl
                  label="Board scope"
                  layout="fill"
                  size="sm"
                  value={target.scope}
                  isDisabled={state.matches('saving')}
                  onChange={(scope) => {
                    if (scope === 'session' && sessionKey) send({ type: 'scope', target: { scope, scopeKey: sessionKey } })
                    if (scope === 'project' && cwd) send({ type: 'scope', target: { scope, scopeKey: cwd } })
                    if (scope === 'global') send({ type: 'scope', target: { scope, scopeKey: 'global' } })
                  }}
                >
                  <SegmentedControlItem label="Session" value="session" isDisabled={!sessionKey} />
                  <SegmentedControlItem label="Project" value="project" isDisabled={!cwd} />
                  <SegmentedControlItem label="Global" value="global" />
                </SegmentedControl>
                <Composer key={target.scope + posted} busy={state.matches('saving') || state.matches('failed')} post={(draft) => send({ type: 'post', draft })} />
                {error && (
                  <div role="alert">
                    {error}{' '}
                    <ApexButton compact onClick={() => send({ type: 'refresh' })}>
                      Refresh
                    </ApexButton>
                  </div>
                )}
                {!items.length && !busy && <EmptyState title="No items yet">Add a task for a worker or share a note.</EmptyState>}
                <AnimatePresence initial={false}>
                  {items.map(({ item, name }) => {
                    const change = (status: 'open' | 'done') => send({ type: 'update', update: { itemId: item.id, status } })
                    return (
                      <motion.article key={item.id} {...stylex.props(styles.stack, styles.item)} {...arrivalMotionProps(instant, true)} exit={exit}>
                        <div {...stylex.props(styles.row)}>
                          <Status item={item} />
                          {name !== 'default' && <Badge label={name} />}
                          <IconButton xstyle={styles.end} label={`Delete ${item.title}`} disabled={busy} onClick={() => send({ type: 'remove', itemId: item.id })}>
                            <Trash size={14} />
                          </IconButton>
                        </div>
                        <strong>{item.title}</strong>
                        {item.body && <div {...stylex.props(styles.details)}>{item.body}</div>}
                        {item.kind === 'task' && (
                          <div {...stylex.props(styles.row)}>
                            {item.status !== 'done' && (
                              <ApexButton compact disabled={busy} onClick={() => change('done')}>
                                Mark done
                              </ApexButton>
                            )}
                            {item.status !== 'open' && (
                              <ApexButton compact variant="quiet" disabled={busy} onClick={() => change('open')}>
                                {item.status === 'claimed' ? 'Release' : 'Reopen'}
                              </ApexButton>
                            )}
                          </div>
                        )}
                      </motion.article>
                    )
                  })}
                </AnimatePresence>
              </div>
            </section>
          )}
        </motion.div>
      </AnimatePresence>
    </div>
  )
}

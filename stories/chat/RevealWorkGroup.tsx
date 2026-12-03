import { CaretDown, CaretRight, Check, Files, GitDiff, TerminalWindow, UserCircle, WarningCircle } from '@phosphor-icons/react'
import * as stylex from '@stylexjs/stylex'
import { useId, useState } from 'react'

const s = stylex.create({
  stack: { minWidth: 0, display: 'grid', gap: '10px', fontSize: 'var(--chat-ui)' },
  row: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: '6px', rowGap: '2px' },
  disclosure: {
    justifySelf: 'start', minHeight: '28px', padding: 0, borderWidth: 0, backgroundColor: 'transparent', cursor: 'pointer',
    textAlign: 'start', fontFamily: 'inherit', fontSize: 'inherit', color: { default: 'var(--text-secondary)', ':hover': 'var(--text)' },
    ':focus-visible': { outline: '2px solid var(--focus)', outlineOffset: '2px' },
  },
  history: { position: 'relative', minWidth: 0 },
  // Keep the rail in the gutter. A border on the scroller would shift every tool row.
  rail: { '::before': { content: '""', position: 'absolute', insetBlock: 0, left: '-8px', borderLeftWidth: '1px', borderLeftStyle: 'solid', borderLeftColor: 'var(--border)' } },
  list: {
    display: 'grid', gap: '12px', paddingBlock: '8px', paddingInline: 0, margin: 0, listStyle: 'none',
    backgroundColor: 'var(--surface)', overflowY: 'auto', maxHeight: '65vh', boxSizing: 'border-box',
  },
  cramped: { maxHeight: 'min(18rem, 50dvh)' },
  faded: { maskImage: 'linear-gradient(180deg, transparent 0, #000 1.4em)' },
  detail: { marginBlock: '3px 0', marginInline: 0, color: 'var(--text-secondary)', lineHeight: 1.5 },
  mono: { fontFamily: 'var(--chat-mono)', overflowWrap: 'anywhere', fontSize: 'var(--chat-ui)' },
  output: { marginBlock: '3px 0', marginInline: 0, fontFamily: 'var(--chat-mono)', fontSize: 'var(--chat-meta)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: 1.5, color: 'var(--text-secondary)' },
  muted: { color: 'var(--text-tertiary)', fontSize: 'var(--chat-meta)' },
  removed: { color: 'var(--danger)' },
  added: { color: 'var(--success)' },
  reviewer: { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'var(--border-subtle)', paddingTop: '5px', paddingBottom: '6px' },
})

function TestRun({ passed, after }: { passed: boolean; after: boolean }) {
  return (
    <li>
      <div {...stylex.props(s.row)}>
        <code {...stylex.props(s.mono)}>$ npm test</code>
        <span {...stylex.props(s.row, s.muted, passed ? s.added : s.removed)}>
          {passed ? <Check size={13} /> : <WarningCircle size={13} />}
          {passed ? '18 passed' : '1 failed'}
        </span>
      </div>
      <pre {...stylex.props(s.output, !after && s.faded)}>{passed
        ? 'PASS  Composer.test.tsx\n18 tests passed · 1.8s'
        : 'FAIL  Composer.test.tsx › restores draft on checkout\nExpected "release notes", received ""'}</pre>
    </li>
  )
}

function ReviewerLane() {
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  return (
    <section aria-label="Subagent review" {...stylex.props(s.reviewer)}>
      <button type="button" aria-expanded={expanded} aria-controls={expanded ? id : undefined} onClick={() => setExpanded(!expanded)} {...stylex.props(s.row, s.disclosure)}>
        <UserCircle size={14} /> <strong>Reviewer</strong>
        <span {...stylex.props(s.muted)}>Draft restoration · Complete · 12s</span>
        {expanded ? <CaretDown size={13} /> : <CaretRight size={13} />}
      </button>
      {expanded && <p id={id} {...stylex.props(s.detail)}>Checked that two branches can hold different drafts and that clearing one leaves the other intact.</p>}
    </section>
  )
}

export function RevealWorkGroup({ after }: { after: boolean }) {
  const [expanded, setExpanded] = useState(true)
  const id = useId()
  return (
    <div {...stylex.props(s.stack)}>
      <button type="button" aria-expanded={expanded} aria-controls={expanded ? id : undefined} onClick={() => setExpanded(!expanded)} {...stylex.props(s.row, s.disclosure)}>
        <TerminalWindow size={14} /> Read 2 files, edited a file and ran 2 commands
        {expanded ? <CaretDown size={13} /> : <CaretRight size={13} />}
      </button>
      {expanded && (
        <div id={id} {...stylex.props(s.history, after && s.rail)}>
          <ol aria-label="Tool activity history" tabIndex={0} {...stylex.props(s.list, !after && s.cramped)}>
            <li>
              <strong>Thought</strong>
              <p {...stylex.props(s.detail)}>The draft should belong to the branch, not the mounted composer. I’ll check where the text is stored and test a round trip between two branches.</p>
            </li>
            <li>
              <div {...stylex.props(s.row)}><Files size={14} /> Read 2 files</div>
              <p {...stylex.props(s.output)}>src/components/Composer.tsx · src/components/Composer.test.tsx</p>
            </li>
            <li>
              <div {...stylex.props(s.row)}>
                <GitDiff size={14} /><code {...stylex.props(s.mono)}>edit src/components/Composer.tsx</code>
                <span {...stylex.props(s.added)}>+12</span><span {...stylex.props(s.removed)}>-4</span>
              </div>
              <pre aria-label="Draft lookup diff" {...stylex.props(s.output)}><span {...stylex.props(s.removed)}>- const draft = session.draft</span>{'\n'}<span {...stylex.props(s.added)}>+ const draft = drafts.get(branch) ?? ''</span></pre>
            </li>
            <TestRun passed={false} after={after} />
            <TestRun passed after={after} />
          </ol>
        </div>
      )}
      <ReviewerLane />
    </div>
  )
}

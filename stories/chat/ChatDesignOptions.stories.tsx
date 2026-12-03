import type { Meta, StoryObj } from '@storybook/react-vite'
import * as stylex from '@stylexjs/stylex'
import { ArrowUp, CaretDown, CaretRight, Check, Copy, GitBranch, Paperclip, TerminalWindow, WarningCircle } from '@phosphor-icons/react'
import { useId, useState, type ReactNode } from 'react'
import { styles as transcript } from '../../packages/ui/src/styles/transcript.stylex'

import { RevealWorkGroup } from './RevealWorkGroup'

const meta = {
  title: 'Chat/Design Options',
  parameters: { layout: 'fullscreen' },
  globals: { theme: 'dark', viewport: { value: 'wide', isRotated: false } },
} satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

const designs = [
  { id: 'current', label: 'Current', name: 'Full-width slab' },
  { id: 'right-bubble', label: 'Option 1', name: 'Soft Right Bubble' },
  { id: 'recessed', label: 'Option 2', name: 'Matte Recessed Block' },
  { id: 'left-rule', label: 'Option 3', name: 'Left Hairline Rule' },
  { id: 'open-turn', label: 'Option 4', name: 'Quiet Turn Header' },
] as const
type Design = (typeof designs)[number]['id']
const prompt = 'Keep the draft when I switch branches.\nAdd a regression test and rerun the suite before you hand it back.'
const shortPrompt = 'Why does switching branches clear my draft?'
const s = stylex.create({
  page: { backgroundColor: 'var(--canvas)', color: 'var(--text)', height: '100dvh', width: '100%', display: 'flex', flexDirection: 'column', minWidth: 0 },
  toolbar: { paddingBlock: '12px', paddingInline: 'clamp(16px, 3vw, 40px)', borderBottomWidth: '1px', borderBottomStyle: 'solid', borderBottomColor: 'var(--border)', display: 'grid', gap: '10px', backgroundColor: 'var(--surface)' },
  line: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' },
  controlLine: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: '20px', rowGap: '6px' },
  heading: { margin: 0, fontSize: 'var(--fs-body)', fontWeight: 650 },
  meta: { color: 'var(--text-tertiary)', fontSize: 'var(--chat-meta)' },
  segment: { display: 'inline-flex', flexWrap: 'wrap', gap: '2px', padding: '2px', borderRadius: '8px', borderWidth: '1px', borderStyle: 'solid', borderColor: 'var(--border)', backgroundColor: 'var(--canvas)' },
  button: {
    fontFamily: 'inherit',
    cursor: 'pointer',
    borderWidth: 0,
    backgroundColor: { default: 'transparent', ':hover': 'var(--surface-hover)' },
    color: { default: 'var(--text-tertiary)', ':hover': 'var(--text)' },
    ':focus-visible': { outline: '2px solid var(--focus)', outlineOffset: '2px' },
  },
  segmentButton: { borderRadius: '6px', fontSize: 'var(--chat-ui)', padding: '5px 9px', minHeight: '28px' },
  selected: { backgroundColor: 'var(--surface-selected)', color: 'var(--text)', fontWeight: 600 },
  pane: { containerType: 'inline-size', display: 'flex', flexDirection: 'column', minHeight: 0, flexGrow: 1 },
  column: { width: 'min(calc(100% - 48px), var(--transcript-measure))', marginInline: 'auto' },
  header: { position: 'relative', zIndex: 1, backgroundColor: 'var(--canvas)' },
  headerInner: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', paddingBlock: '12px', borderBottomWidth: '1px', borderBottomStyle: 'solid', borderBottomColor: 'var(--border-subtle)' },
  fade: {
    '::after': { content: '""', pointerEvents: 'none', position: 'absolute', top: '100%', insetInline: 0, height: '16px', backgroundImage: 'linear-gradient(to bottom, var(--canvas), transparent)' },
  },
  scroll: { flex: 1, minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain' },
  conversation: { paddingBlock: '26px', display: 'grid', gap: '34px' },
  turn: { display: 'grid', gap: '8px', minWidth: 0 },
  prompt: { position: 'relative', minWidth: 0, paddingBottom: '22px' },
  card: { color: 'var(--text)', fontSize: 'var(--chat-body)', lineHeight: 1.6, whiteSpace: 'pre-line', overflowWrap: 'anywhere' },
  bubble: {
    marginInlineStart: 'auto', width: 'fit-content', maxWidth: '76%', boxSizing: 'border-box',
    backgroundColor: 'color-mix(in srgb, var(--apex) 10%, var(--surface))',
    borderRadius: '16px 16px 4px 16px', padding: '10px 14px',
  },
  recessed: { backgroundColor: 'var(--surface)', borderWidth: '1px', borderStyle: 'solid', borderColor: 'var(--border-subtle)', borderRadius: '8px', padding: '11px 14px' },
  editorial: { fontSize: '14.5px', fontWeight: 500 },
  rule: { borderLeftWidth: '2px', borderLeftStyle: 'solid', borderLeftColor: 'color-mix(in srgb, var(--apex) 62%, var(--border-strong))', paddingLeft: '14px', paddingBlock: '2px' },
  openTurn: { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'var(--border-subtle)', paddingTop: '14px' },
  eyebrow: { display: 'block', marginBottom: '4px', fontSize: '11px', fontWeight: 500, color: 'var(--text-tertiary)', textTransform: 'uppercase', letterSpacing: '0.08em' },
  apexText: { color: 'var(--apex)' },
  iceText: { color: 'color-mix(in srgb, var(--apex) 34%, var(--text))' },
  amberLabel: { color: 'color-mix(in srgb, var(--warning) 75%, var(--text-tertiary))' },
  amberText: { color: 'color-mix(in srgb, var(--warning) 24%, var(--text))' },
  crispText: { color: 'var(--text)', fontSize: '15px', fontWeight: 550 },
  softProse: { color: 'color-mix(in srgb, var(--text) 86%, var(--text-secondary))' },
  previewColumn: { position: 'relative', minHeight: '100%', display: 'flex', flexDirection: 'column' },
  axis: { '::after': { content: '""', position: 'absolute', insetBlock: 0, left: 0, borderLeftWidth: '1px', borderLeftStyle: 'dashed', borderLeftColor: 'color-mix(in srgb, var(--apex) 50%, transparent)', pointerEvents: 'none', zIndex: 2 } },
  stickyDock: { position: 'sticky', bottom: 0, marginTop: 'auto', backgroundColor: 'var(--canvas)', zIndex: 1 },
  previewControls: { display: 'grid', gap: '6px' },
  copy: {
    position: 'absolute',
    bottom: 0,
    padding: '2px 4px',
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    fontSize: 'var(--chat-meta)',
    borderRadius: '4px',
    opacity: { default: 0, [stylex.when.ancestor(':hover')]: 1, ':focus-visible': 1, '@media (hover: none)': 1 },
  },
  copyRight: { right: 0 },
  duplicate: {
    position: 'absolute',
    bottom: '2px',
    display: 'inline-flex',
    gap: '4px',
    alignItems: 'center',
    pointerEvents: 'none',
    opacity: { default: 1, [stylex.when.ancestor(':hover')]: 0, [stylex.when.ancestor(':focus-within')]: 0 },
  },
  touchOffset: { left: { default: 0, '@media (hover: none)': '80px' } },
  summary: { display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', minHeight: '26px', padding: 0, fontSize: 'var(--chat-ui)', borderRadius: '4px' },
  bright: { color: 'var(--text)', fontWeight: 550 },
  failed: { display: 'inline-flex', alignItems: 'center', gap: '4px', color: 'var(--danger)' },
  history: { listStyle: 'none', marginBlock: '4px 8px', marginInline: '6px 0', paddingInlineStart: '12px', display: 'grid', gap: '5px', fontSize: 'var(--chat-ui)' },
  guide: { borderLeftWidth: '1px', borderLeftStyle: 'solid', borderLeftColor: 'var(--border)' },
  code: { fontFamily: 'var(--chat-mono)', fontSize: '0.92em', backgroundColor: 'var(--surface)', padding: '1px 4px', borderRadius: '3px' },
  prose: { fontSize: 'var(--chat-body)', lineHeight: 1.65, margin: 0 },
  bullets: { margin: 0, paddingLeft: '20px' },
  receipt: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '5px', color: 'var(--text-tertiary)', fontSize: 'var(--chat-meta)', fontVariantNumeric: 'tabular-nums' },
  added: { color: 'var(--success)' },
  removed: { color: 'var(--danger)' },
  review: { padding: '3px 2px', borderRadius: '3px', fontSize: 'inherit' },
  file: { paddingInlineStart: '12px', borderLeftWidth: '1px', borderLeftStyle: 'solid', borderLeftColor: 'var(--border)', fontSize: 'var(--chat-ui)', color: 'var(--text-secondary)' },
  dock: { paddingBlock: '8px 16px' },
  composer: {
    padding: '12px 14px 9px',
    borderRadius: '14px',
    borderWidth: '1px', borderStyle: 'solid', borderColor: 'var(--border-strong)',
    backgroundColor: 'var(--surface-raised)',
    boxShadow: 'var(--shadow-elevation-low)',
    color: 'var(--text-tertiary)',
  },
  composerFoot: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: '12px', fontSize: 'var(--chat-ui)' },
  send: { display: 'grid', placeItems: 'center', width: '26px', height: '26px', backgroundColor: 'var(--surface-selected)', borderRadius: '8px' },
  sheet: { overflowY: 'auto', display: 'block' },
  sheetInner: { maxWidth: '1280px', padding: 'clamp(14px, 2.5vw, 32px)', marginInline: 'auto', display: 'grid', gap: '16px' },
  grid: { display: 'grid', gap: '12px', gridTemplateColumns: { default: 'repeat(2, minmax(0, 1fr))', '@media (max-width: 760px)': 'minmax(0, 1fr)' } },
  sample: { padding: '14px 20px', borderWidth: '1px', borderStyle: 'solid', borderColor: 'var(--border)', borderRadius: '10px', overflow: 'hidden' },
  sampleHeader: { paddingBottom: '10px', marginBottom: '14px', borderBottomWidth: '1px', borderBottomStyle: 'solid', borderBottomColor: 'var(--border-subtle)' },
  strip: { display: 'grid', gap: '12px', gridTemplateColumns: { default: 'repeat(3, minmax(0, 1fr))', '@media (max-width: 760px)': 'minmax(0, 1fr)' } },
  treatment: { display: 'grid', gap: '6px', alignContent: 'start', borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'var(--border)', paddingTop: '8px', fontSize: 'var(--chat-ui)' },
})

function Choice({ children, active, onClick }: { children: ReactNode; active: boolean; onClick: () => void }) {
  return (
    <button type="button" {...stylex.props(s.button, s.segmentButton, active && s.selected)} aria-pressed={active} onClick={onClick}>
      {children}
    </button>
  )
}

const promptColors = ['Ice-Blue Tint', 'Apex Blue', 'Warm Amber Tint', 'Crisp Heading + Softer Prose'] as const
type PromptColor = (typeof promptColors)[number]

function Prompt({ design, text, status, color }: { design: Design; text: string; status: string; color?: PromptColor }) {
  const [feedback, setFeedback] = useState('Copy')
  const current = design === 'current'
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setFeedback('Copied')
    } catch {
      setFeedback('Copy unavailable')
    }
  }
  return (
    <div {...stylex.props(stylex.defaultMarker(), s.prompt)} onMouseLeave={() => setFeedback('Copy')} onBlur={() => setFeedback('Copy')}>
      <div {...stylex.props(
        s.card, current && transcript.userBubble,
        design === 'right-bubble' && s.bubble, design === 'recessed' && s.recessed,
        (design === 'left-rule' || design === 'open-turn') && s.editorial,
        design === 'left-rule' && s.rule, design === 'open-turn' && s.openTurn,
        color === 'Ice-Blue Tint' && s.iceText, color === 'Apex Blue' && s.apexText,
        color === 'Warm Amber Tint' && s.amberText, color === 'Crisp Heading + Softer Prose' && s.crispText,
      )}>
        {design === 'open-turn' && <span {...stylex.props(s.eyebrow,
          (color === 'Ice-Blue Tint' || color === 'Crisp Heading + Softer Prose') && s.apexText,
          color === 'Warm Amber Tint' && s.amberLabel,
        )}>You</span>}
        {text}
      </div>
      {current && (
        <span {...stylex.props(s.meta, s.duplicate, status === 'Failed' && s.failed)}>
          {status === 'Failed' ? <WarningCircle size={13} /> : <Check size={13} />} {status}
        </span>
      )}
      <button type="button" {...stylex.props(s.button, s.copy, current && s.touchOffset, design === 'right-bubble' && s.copyRight)} onClick={copy} aria-label="Copy prompt">
        <Copy size={13} />
        <span aria-live="polite">{feedback}</span>
      </button>
    </div>
  )
}

type Disclosure = { expanded: boolean; toggle: () => void }
function WorkGroup({ design, failed, expanded, toggle }: Disclosure & { design: Design; failed: boolean }) {
  const id = useId()
  const current = design === 'current'
  const steps = [
    ['npm test', '1 failed · draft lost after checkout', true],
    ['read draft-store.ts', 'Found session-only lookup', false],
    ['edit draft-store.ts', 'Scoped drafts by branch', false],
    ['npm test', failed ? '1 failed · empty draft restored' : '18 tests passed', failed],
  ] as const
  return (
    <div>
      <button type="button" {...stylex.props(s.button, s.summary, current && s.bright)} onClick={toggle} aria-expanded={expanded} aria-controls={expanded ? id : undefined}>
        <TerminalWindow size={14} /> Ran 2 commands, read and edited a file
        {current && (
          <span {...stylex.props(s.failed)}>
            <WarningCircle size={13} />
            {failed ? 2 : 1} failed
          </span>
        )}
        {!current && failed && <span>· Test still failing</span>}
        {expanded ? <CaretDown size={13} /> : <CaretRight size={13} />}
      </button>
      {expanded && (
        <ol id={id} aria-label="Tool activity history" {...stylex.props(s.history, !current && s.guide)}>
          {steps.map(([command, result, error], i) => (
            <li key={`${command}-${i}`} {...stylex.props(s.line)}>
              <code {...stylex.props(s.code)}>{command}</code>
              <span {...stylex.props(s.meta, error && s.failed)}>
                {error ? <WarningCircle size={13} /> : <Check size={13} />} {result}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

const draftStoreReceipt = { tools: 4, added: 42, removed: 11, files: ['draft-store.ts (+18 -11)', 'draft-store.test.ts (+24)'] }
const composerReceipt = { tools: 5, added: 12, removed: 4, files: ['src/components/Composer.tsx (+12 -4)'] }

function Receipt({ design, failed, result = draftStoreReceipt }: { design: Design; failed: boolean; result?: typeof draftStoreReceipt }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  return (
    <div>
      <div {...stylex.props(s.receipt)}>
        {failed ? (
          <span {...stylex.props(s.failed)}>
            <WarningCircle size={13} /> Turn failed
          </span>
        ) : (
          <Check size={13} />
        )}{' '}
        1m12s · {result.tools} tools ·<span {...stylex.props(s.added)}>+{result.added}</span>
        <span {...stylex.props(s.removed)}>-{result.removed}</span>
        {design === 'current' ? <CaretRight size={13} /> : '·'}
        <button type="button" {...stylex.props(s.button, s.review)} aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
          Review
        </button>
      </div>
      {open && (
        <div id={id} {...stylex.props(result === draftStoreReceipt ? s.file : s.meta)}>
          {result.files.map(file => <div key={file}>{file}</div>)}
        </div>
      )}
    </div>
  )
}

function FixTurn({ design, failed, compact = false, ...disclosure }: Disclosure & { design: Design; failed: boolean; compact?: boolean }) {
  return (
    <article aria-label="Draft persistence fix" {...stylex.props(s.turn)}>
      <Prompt design={design} text={compact ? 'Keep my draft when I switch branches.' : prompt} status={failed ? 'Failed' : '1m12s'} />
      <WorkGroup design={design} failed={failed} {...disclosure} />
      <p {...stylex.props(s.prose)}>
        {failed ? (
          'The checkout test still fails. The draft is saved, but switching back restores an empty string.'
        ) : (
          <>
            Drafts now survive a branch switch. <code {...stylex.props(s.code)}>restoreDraft</code> reads from the active branch.
          </>
        )}
      </p>
      {!compact && (
        <ul {...stylex.props(s.prose, s.bullets)}>
          <li>The regression test switches away and back before checking the draft.</li>
          <li>
            {failed ? (
              'The failing assertion is in draft-store.test.ts, line 48.'
            ) : (
              <>
                All 18 tests pass with <code {...stylex.props(s.code)}>npm test</code>.
              </>
            )}
          </li>
        </ul>
      )}
      <Receipt design={design} failed={failed} />
    </article>
  )
}

function ComposerFrame({ dockedInScroll = false }: { dockedInScroll?: boolean }) {
  return (
    <footer aria-label="Composer preview (read only)" {...stylex.props(s.dock, dockedInScroll ? s.stickyDock : s.column)}>
      <div {...stylex.props(s.composer)}>
        Message Apex…
        <div {...stylex.props(s.composerFoot)}>
          <span {...stylex.props(s.line)}><Paperclip size={14} /> Reasoner · Medium</span>
          <span {...stylex.props(s.send)}><ArrowUp size={14} /></span>
        </div>
      </div>
    </footer>
  )
}

function Playground() {
  const [design, setDesign] = useState<Design>('current')
  const [expanded, setExpanded] = useState(false)
  const [failed, setFailed] = useState(false)
  return (
    <main {...stylex.props(s.page)}>
      <header {...stylex.props(s.toolbar)}>
        <div {...stylex.props(s.line)}>
          <h1 {...stylex.props(s.heading)}>Chat design options</h1>
        </div>
        <div role="group" aria-label="Prompt design" {...stylex.props(s.line)}>
          <div {...stylex.props(s.segment)}>
            {designs.map(({ id, label, name }) => (
              <Choice key={id} active={design === id} onClick={() => setDesign(id)}>
                {label}
                {id !== 'current' && ` · ${name}`}
              </Choice>
            ))}
          </div>
        </div>
        <div {...stylex.props(s.controlLine)}>
          <div role="group" aria-label="Work group" {...stylex.props(s.line)}>
            <span {...stylex.props(s.meta)}>Work group</span>
            <div {...stylex.props(s.segment)}>
              <Choice active={!expanded} onClick={() => setExpanded(false)}>
                Collapsed
              </Choice>
              <Choice active={expanded} onClick={() => setExpanded(true)}>
                Expanded
              </Choice>
            </div>
          </div>
          <div role="group" aria-label="Show turn outcome" {...stylex.props(s.line)}>
            <span {...stylex.props(s.meta)}>Show</span>
            <div {...stylex.props(s.segment)}>
              <Choice active={!failed} onClick={() => setFailed(false)}>
                Settled + recovered tool error
              </Choice>
              <Choice active={failed} onClick={() => setFailed(true)}>
                Actual turn failure
              </Choice>
            </div>
          </div>
        </div>
      </header>
      <section aria-label="Conversation preview" {...stylex.props(s.pane)}>
        <header {...stylex.props(s.header, design !== 'current' && s.fade)}>
          <div {...stylex.props(s.column, s.headerInner)}>
            <strong>Draft persistence on checkout</strong>
            <span {...stylex.props(s.line, s.meta)}>
              <GitBranch size={13} />
              fix/draft-restore
            </span>
          </div>
        </header>
        <div {...stylex.props(s.scroll)}>
          <div {...stylex.props(s.column, s.conversation)}>
            <article aria-label="Draft diagnosis" {...stylex.props(s.turn)}>
              <Prompt design={design} text={shortPrompt} status="8s" />
              <p {...stylex.props(s.prose)}>The composer remounts on checkout. It saves the text under the old session key, so the new session starts with an empty draft.</p>
              <div {...stylex.props(s.receipt)}>
                <Check size={13} />
                8s
              </div>
            </article>
            <FixTurn design={design} failed={failed} expanded={expanded} toggle={() => setExpanded(!expanded)} />
          </div>
        </div>
        <ComposerFrame />
      </section>
    </main>
  )
}
export const ChatPlayground: Story = { render: () => <Playground /> }

function Sample({ design }: { design: (typeof designs)[number] }) {
  const [expanded, setExpanded] = useState(false)
  return (
    <section {...stylex.props(s.sample)}>
      <header {...stylex.props(s.line, s.sampleHeader)}>
        <h2 {...stylex.props(s.heading)}>{design.label}</h2>
        <span {...stylex.props(s.meta)}>{design.name}</span>
      </header>
      <FixTurn design={design.id} failed={false} expanded={expanded} toggle={() => setExpanded(!expanded)} compact />
    </section>
  )
}
function Comparison() {
  return (
    <main {...stylex.props(s.page, s.sheet)}>
      <div {...stylex.props(s.sheetInner)}>
        <h1 {...stylex.props(s.heading)}>Compare prompt treatments</h1>
        <div {...stylex.props(s.grid)}>
          {designs.filter(({ id }) => id !== 'current').map((design) => (
            <Sample key={design.id} design={design} />
          ))}
        </div>
        <h2 {...stylex.props(s.heading)}>Tool-call summary failure treatments</h2>
        <div {...stylex.props(s.strip)}>
          <section {...stylex.props(s.treatment)}>
            <strong>Current · Every tool error</strong>
            <div {...stylex.props(s.line)}>
              <TerminalWindow size={14} />
              Ran 2 commands{' '}
              <span {...stylex.props(s.failed)}>
                <WarningCircle size={13} />1 failed
              </span>
              <CaretRight size={13} />
            </div>
            <span {...stylex.props(s.meta)}>The first test failed. The rerun passed.</span>
          </section>
          <section {...stylex.props(s.treatment)}>
            <strong>Option 1 · Errors inside history</strong>
            <div {...stylex.props(s.line, s.meta)}>
              <TerminalWindow size={14} />
              Ran 2 commands <CaretRight size={13} />
            </div>
            <span {...stylex.props(s.meta)}>Expand to see the failed test and its passing rerun.</span>
          </section>
          <section {...stylex.props(s.treatment)}>
            <strong>Option 2 · Unrecovered errors only</strong>
            <div {...stylex.props(s.line, s.meta)}>
              <TerminalWindow size={14} />
              Ran 2 commands · Test still failing <CaretRight size={13} />
            </div>
            <span {...stylex.props(s.meta)}>No note after recovery. Shown here after a failed rerun.</span>
          </section>
        </div>
      </div>
    </main>
  )
}
export const SideBySideComparison: Story = { render: () => <Comparison /> }

function QuietTurnPreview() {
  const [color, setColor] = useState<PromptColor>('Ice-Blue Tint')
  const [guide, setGuide] = useState(false)
  const [after, setAfter] = useState(true)
  const softer = color === 'Crisp Heading + Softer Prose'
  return (
    <main {...stylex.props(s.page)}>
      <header {...stylex.props(s.toolbar)}>
        <div {...stylex.props(s.column, s.previewControls)}>
          <div {...stylex.props(s.line)}>
            <h1 {...stylex.props(s.heading)}>Quiet Turn Header</h1>
            <span {...stylex.props(s.meta)}>Option 4 · Draft persistence on checkout</span>
          </div>
          <div {...stylex.props(s.line)} role="group" aria-label="Prompt color">
            <span {...stylex.props(s.meta)}>Prompt color</span>
            <div {...stylex.props(s.segment)}>
              {promptColors.map(tint => <Choice key={tint} active={tint === color} onClick={() => setColor(tint)}>{tint}</Choice>)}
            </div>
          </div>
          <div {...stylex.props(s.controlLine)}>
            <div role="group" aria-label="Tool-call reveal panel" {...stylex.props(s.line)}>
              <span {...stylex.props(s.meta)}>Reveal panel</span>
              <div {...stylex.props(s.segment)}>
                <Choice active={!after} onClick={() => setAfter(false)}>Before · 288px + fade</Choice>
                <Choice active={after} onClick={() => setAfter(true)}>After · 65vh, no fade</Choice>
              </div>
            </div>
            <label {...stylex.props(s.line, s.meta)}>
              <input type="checkbox" checked={guide} onChange={e => setGuide(e.currentTarget.checked)} /> Show left-axis guide
            </label>
          </div>
        </div>
      </header>
      <section aria-label="Conversation preview" {...stylex.props(s.scroll)}>
        <div {...stylex.props(s.column, s.previewColumn, guide && s.axis)}>
          <div {...stylex.props(s.conversation)}>
            <article aria-label="Draft diagnosis" {...stylex.props(s.turn)}>
              <Prompt design="open-turn" color={color} text={shortPrompt} status="8s" />
              <p {...stylex.props(s.prose, softer && s.softProse)}>The composer remounts on checkout. Its local state resets, so switching back opens an empty draft.</p>
              <div {...stylex.props(s.receipt)}><Check size={13} />8s</div>
            </article>
            <article aria-label="Draft persistence fix" {...stylex.props(s.turn)}>
              <Prompt design="open-turn" color={color} text={prompt} status="1m12s" />
              <RevealWorkGroup after={after} />
              <p {...stylex.props(s.prose, softer && s.softProse)}>Switching back to a branch now restores its draft. <code {...stylex.props(s.code)}>Composer.tsx</code> saves edits under the active branch instead of keeping them only in component state.</p>
              <p {...stylex.props(s.prose, softer && s.softProse)}><strong>Tests:</strong> All 18 pass, including the checkout regression.</p>
              <Receipt design="open-turn" failed={false} result={composerReceipt} />
            </article>
          </div>
          <ComposerFrame dockedInScroll />
        </div>
      </section>
    </main>
  )
}

export const Option4AndRevealPanel: Story = { render: () => <QuietTurnPreview /> }

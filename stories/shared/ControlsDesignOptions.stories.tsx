import type { Meta, StoryObj } from '@storybook/react-vite'
import * as stylex from '@stylexjs/stylex'
import { useId, useState, type ReactNode } from 'react'
import { ArrowClockwise, GitBranch, Play, Plus, Trash } from '../../packages/ui/src/icons'
import { OptionButton, OptionSwitch, SettingRow, options, tone, type OptionId, type Variant } from './controls-design-kits'

const meta = {
  title: 'Shared/Controls Design Options',
  parameters: { layout: 'fullscreen' },
  globals: { theme: 'dark', viewport: { value: 'wide', isRotated: false } },
} satisfies Meta
export default meta
type Story = StoryObj<typeof meta>
type Theme = 'light' | 'dark'

const s = stylex.create({
  // html/body clip overflow in Apex, so the story owns its scroll. Capture at the content height for one-shot screenshots.
  page: { height: '100dvh', overflowY: 'auto', width: '100%', minWidth: 0, backgroundColor: 'var(--canvas)', color: 'var(--text)', fontSize: 'var(--fs-ui)' },
  board: { maxWidth: 1280, marginInline: 'auto', paddingBlock: '24px 32px', paddingInline: 28, boxSizing: 'border-box' },
  boardHead: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 16, paddingBottom: 14 },
  title: { margin: 0, fontSize: 15, fontWeight: 650, letterSpacing: '-0.01em' },
  lede: { margin: 0, color: 'var(--text-tertiary)', fontSize: 'var(--fs-meta)' },
  grid: {
    display: 'grid',
    gridTemplateColumns: '176px minmax(0, 1fr) 132px 318px',
    columnGap: 28,
  },
  colHead: {
    paddingBlock: 8,
    borderBottomWidth: 1,
    borderBottomStyle: 'solid',
    borderBottomColor: 'var(--border)',
    color: 'var(--text-tertiary)',
    fontSize: 'var(--fs-micro)',
    fontWeight: 600,
    letterSpacing: '0.06em',
    textTransform: 'uppercase',
  },
  row: { display: 'contents' },
  cell: { paddingBlock: 18, borderBottomWidth: 1, borderBottomStyle: 'solid', borderBottomColor: 'var(--border-subtle)', minWidth: 0 },
  baselineCell: { backgroundColor: 'color-mix(in srgb, var(--surface) 55%, transparent)' },
  eyebrow: { display: 'block', color: 'var(--text-tertiary)', fontSize: 'var(--fs-micro)', fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase' },
  name: { display: 'block', marginTop: 3, fontSize: 14, fontWeight: 650, color: 'var(--text)' },
  note: { margin: 0, marginTop: 6, color: 'var(--text-secondary)', fontSize: 'var(--fs-meta)', lineHeight: 1.5 },
  stack: { display: 'grid', gap: 12, alignContent: 'start' },
  line: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  pairs: { display: 'grid', gridTemplateColumns: 'auto auto', justifyContent: 'start', columnGap: 16, rowGap: 10, alignItems: 'center' },
  caption: { color: 'var(--text-tertiary)', fontSize: 'var(--fs-micro)' },
  labelled: { display: 'grid', justifyItems: 'start', gap: 5 },
  card: {
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'var(--border)',
    borderRadius: 'var(--radius-lg)',
    backgroundColor: 'var(--surface-raised)',
    overflow: 'hidden',
  },
  cardBody: { paddingInline: 14 },
  compactRows: { fontSize: 'var(--fs-meta)' },
  footer: {
    display: 'flex',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 8,
    paddingBlock: 10,
    paddingInline: 14,
    borderTopWidth: 1,
    borderTopStyle: 'solid',
    borderTopColor: 'var(--border)',
    backgroundColor: 'var(--surface)',
  },
  footerSpread: { justifyContent: 'space-between' },
  // Interactive playground
  toolbar: {
    display: 'grid',
    gap: 10,
    paddingBlock: 12,
    paddingInline: 28,
    borderBottomWidth: 1,
    borderBottomStyle: 'solid',
    borderBottomColor: 'var(--border)',
    backgroundColor: 'var(--surface)',
  },
  segment: {
    display: 'inline-flex',
    flexWrap: 'wrap',
    gap: 2,
    padding: 2,
    borderRadius: 8,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'var(--border)',
    backgroundColor: 'var(--canvas)',
    justifySelf: 'start',
  },
  segmentButton: {
    fontFamily: 'inherit',
    fontSize: 'var(--fs-ui)',
    minHeight: 28,
    paddingBlock: 5,
    paddingInline: 10,
    borderRadius: 6,
    borderWidth: 0,
    cursor: 'pointer',
    backgroundColor: { default: 'transparent', ':hover': 'var(--surface-hover)' },
    color: { default: 'var(--text-tertiary)', ':hover': 'var(--text)' },
    outline: { default: 'none', ':focus-visible': '2px solid var(--focus)' },
    outlineOffset: 2,
  },
  segmentSelected: { backgroundColor: 'var(--surface-selected)', color: 'var(--text)', fontWeight: 600 },
  playground: {
    maxWidth: 1280,
    marginInline: 'auto',
    paddingBlock: 24,
    paddingInline: 28,
    boxSizing: 'border-box',
    display: 'grid',
    gridTemplateColumns: { default: 'minmax(0, 1.1fr) minmax(0, 1fr)', '@media (max-width: 900px)': 'minmax(0, 1fr)' },
    gap: 28,
    alignItems: 'start',
  },
  section: { display: 'grid', gap: 12, alignContent: 'start' },
  // Groups inside a section are separated by the heading's top margin, not wrappers.
  sectionTitle: { margin: 0, marginTop: { default: 14, ':first-child': 0 }, fontSize: 'var(--fs-ui)', fontWeight: 650 },
  matrix: { display: 'grid', gridTemplateColumns: '84px repeat(3, max-content)', columnGap: 18, rowGap: 12, alignItems: 'center' },
  matrixHead: { color: 'var(--text-tertiary)', fontSize: 'var(--fs-micro)', fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase' },
  matrixLabel: { color: 'var(--text-secondary)', fontSize: 'var(--fs-meta)' },
  appToolbar: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    paddingBlock: 6,
    paddingInline: 8,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'var(--border)',
    borderRadius: 'var(--radius-lg)',
    backgroundColor: 'var(--surface)',
  },
  spacer: { flexGrow: 1 },
  divider: { width: 1, height: 18, backgroundColor: 'var(--border)', marginInline: 4 },
  inlineSwitch: { display: 'inline-flex', alignItems: 'center', gap: 8, color: 'var(--text-secondary)', fontSize: 'var(--fs-meta)' },
  dialog: { boxShadow: 'var(--shadow-elevation-low)' },
  dialogBody: { display: 'grid', gap: 6, paddingBlock: 16, paddingInline: 18 },
  dialogTitle: { margin: 0, fontSize: 14, fontWeight: 650 },
  dialogText: { margin: 0, color: 'var(--text-secondary)', fontSize: 'var(--fs-ui)', lineHeight: 1.5 },
})

function themeOf(globals: Record<string, unknown>): Theme {
  return globals.theme === 'light' ? 'light' : 'dark'
}

const settingsCopy = [
  { key: 'reasoning', label: 'Show reasoning summaries', description: 'Condensed thinking between tool calls.' },
  { key: 'background', label: 'Keep running in background', description: 'Agents continue after the window closes.' },
] as const

function Labelled({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <span {...stylex.props(s.labelled)}>
      {children}
      <span {...stylex.props(s.caption)}>{caption}</span>
    </span>
  )
}

function SwitchShowcase({ option }: { option: OptionId }) {
  const [off, setOff] = useState(false)
  const [on, setOn] = useState(true)
  return (
    <div {...stylex.props(s.pairs)}>
      <Labelled caption={off ? 'on' : 'off'}>
        <OptionSwitch option={option} checked={off} onChange={setOff} label="Sample switch, initially off" />
      </Labelled>
      <Labelled caption={on ? 'on' : 'off'}>
        <OptionSwitch option={option} checked={on} onChange={setOn} label="Sample switch, initially on" />
      </Labelled>
      <Labelled caption="disabled">
        <OptionSwitch option={option} checked={false} disabled label="Disabled switch, off" />
      </Labelled>
      <Labelled caption="disabled">
        <OptionSwitch option={option} checked disabled label="Disabled switch, on" />
      </Labelled>
    </div>
  )
}

function SettingsCard({ option, footer, extraRows = false }: { option: OptionId; footer?: ReactNode; extraRows?: boolean }) {
  const [values, setValues] = useState<Record<string, boolean>>({ reasoning: true, background: false, updates: true })
  const set = (key: string) => (next: boolean) => setValues((prev) => ({ ...prev, [key]: next }))
  return (
    <div {...stylex.props(s.card)}>
      <div {...stylex.props(s.cardBody, !extraRows && s.compactRows)}>
        {settingsCopy.map((row) => (
          <SettingRow key={row.key} option={option} label={row.label} description={row.description} checked={values[row.key] ?? false} onChange={set(row.key)} />
        ))}
        {extraRows ? (
          <>
            <SettingRow option={option} label="Auto-update extensions" description="Install compatible extension updates on launch." checked={values.updates ?? false} onChange={set('updates')} />
            <SettingRow option={option} label="Share usage diagnostics" description="Managed by your organization." checked={false} onChange={() => {}} disabled />
          </>
        ) : null}
      </div>
      {footer}
    </div>
  )
}

function ModalFooter({ option, compact = false }: { option: OptionId; compact?: boolean }) {
  return (
    <div {...stylex.props(s.footer)}>
      <OptionButton option={option} variant="quiet" compact={compact}>
        Reset
      </OptionButton>
      <OptionButton option={option} compact={compact}>
        Cancel
      </OptionButton>
      <OptionButton option={option} variant="primary" compact={compact}>
        Save
      </OptionButton>
    </div>
  )
}

function OptionRow({ option }: { option: (typeof options)[number] }) {
  const id = option.id
  const baseline = id === 'current' && s.baselineCell
  return (
    <div {...stylex.props(s.row)}>
      <div {...stylex.props(s.cell, baseline)}>
        <span {...stylex.props(s.eyebrow)}>{option.label}</span>
        <strong {...stylex.props(s.name)}>{option.name}</strong>
        <p {...stylex.props(s.note)}>{option.note}</p>
      </div>
      <div {...stylex.props(s.cell, s.stack, baseline)}>
        <div {...stylex.props(s.line)}>
          <OptionButton option={id} variant="primary">
            Save changes
          </OptionButton>
          <OptionButton option={id}>Cancel</OptionButton>
          <OptionButton option={id} variant="quiet">
            Skip
          </OptionButton>
          <OptionButton option={id} variant="danger">
            Delete
          </OptionButton>
        </div>
        <div {...stylex.props(s.line)}>
          <OptionButton option={id} compact icon={<Plus size={14} />}>
            New chat
          </OptionButton>
          <OptionButton option={id} variant="quiet" compact icon={<GitBranch size={14} />}>
            main
          </OptionButton>
          <Labelled caption="hover">
            <OptionButton option={id} hover>
              Cancel
            </OptionButton>
          </Labelled>
          <Labelled caption="hover">
            <OptionButton option={id} variant="primary" hover>
              Save
            </OptionButton>
          </Labelled>
          <Labelled caption="disabled">
            <OptionButton option={id} variant="primary" disabled>
              Save
            </OptionButton>
          </Labelled>
          <Labelled caption="disabled">
            <OptionButton option={id} disabled>
              Cancel
            </OptionButton>
          </Labelled>
        </div>
      </div>
      <div {...stylex.props(s.cell, baseline)}>
        <SwitchShowcase option={id} />
      </div>
      <div {...stylex.props(s.cell, baseline)}>
        <SettingsCard option={id} footer={<ModalFooter option={id} compact />} />
      </div>
    </div>
  )
}

function ComparisonBoard({ theme }: { theme: Theme }) {
  return (
    <main {...stylex.props(s.page, tone[theme])}>
      <div {...stylex.props(s.board)}>
        <header {...stylex.props(s.boardHead)}>
          <h1 {...stylex.props(s.title)}>Buttons + switches · {theme === 'dark' ? 'Dark' : 'Light'}</h1>
          <p {...stylex.props(s.lede)}>Current is the shipping ApexButton and SettingsToggle. Each option pairs one button style with one switch.</p>
        </header>
        <div {...stylex.props(s.grid)}>
          <span {...stylex.props(s.colHead)}>Direction</span>
          <span {...stylex.props(s.colHead)}>Buttons · primary, secondary, quiet, danger / compact, states</span>
          <span {...stylex.props(s.colHead)}>Switch</span>
          <span {...stylex.props(s.colHead)}>Settings + footer</span>
          {options.map((option) => (
            <OptionRow key={option.id} option={option} />
          ))}
        </div>
      </div>
    </main>
  )
}

const variants: { variant: Variant; label: string; text: string }[] = [
  { variant: 'primary', label: 'Primary', text: 'Save changes' },
  { variant: 'secondary', label: 'Secondary', text: 'Cancel' },
  { variant: 'quiet', label: 'Quiet', text: 'Skip' },
  { variant: 'danger', label: 'Danger', text: 'Delete' },
]

function Playground({ theme }: { theme: Theme }) {
  const [selected, setSelected] = useState<OptionId>('sheen')
  const [autoRun, setAutoRun] = useState(true)
  const [dontAsk, setDontAsk] = useState(false)
  const [clicks, setClicks] = useState(0)
  const dontAskId = useId()
  const option = options.find((item) => item.id === selected) ?? options[0]
  const bump = () => setClicks((count) => count + 1)
  return (
    <main {...stylex.props(s.page, tone[theme])}>
      <div {...stylex.props(s.toolbar)}>
        <div role="group" aria-label="Design option" {...stylex.props(s.segment)}>
          {options.map((item) => (
            <button key={item.id} type="button" aria-pressed={item.id === selected} onClick={() => setSelected(item.id)} {...stylex.props(s.segmentButton, item.id === selected && s.segmentSelected)}>
              {item.label} · {item.name}
            </button>
          ))}
        </div>
        <p {...stylex.props(s.lede)}>
          {option.note} Pressed {clicks} times; hover, press and Tab through the controls.
        </p>
      </div>
      <div key={selected} {...stylex.props(s.playground)}>
        <section aria-label="Buttons" {...stylex.props(s.section)}>
          <h2 {...stylex.props(s.sectionTitle)}>Buttons</h2>
          <div {...stylex.props(s.matrix)}>
            <span />
            <span {...stylex.props(s.matrixHead)}>Live</span>
            <span {...stylex.props(s.matrixHead)}>Compact</span>
            <span {...stylex.props(s.matrixHead)}>Disabled</span>
            {variants.map(({ variant, label, text }) => (
              <div key={variant} {...stylex.props(s.row)}>
                <span {...stylex.props(s.matrixLabel)}>{label}</span>
                <span>
                  <OptionButton option={selected} variant={variant} onClick={bump}>
                    {text}
                  </OptionButton>
                </span>
                <span>
                  <OptionButton option={selected} variant={variant} compact icon={variant === 'danger' ? <Trash size={14} /> : <Plus size={14} />} onClick={bump}>
                    {variant === 'danger' ? 'Remove' : 'Add'}
                  </OptionButton>
                </span>
                <span>
                  <OptionButton option={selected} variant={variant} disabled>
                    {text}
                  </OptionButton>
                </span>
              </div>
            ))}
          </div>
          <h2 {...stylex.props(s.sectionTitle)}>Toolbar</h2>
          <div {...stylex.props(s.appToolbar)}>
            <OptionButton option={selected} variant="quiet" compact icon={<GitBranch size={14} />} onClick={bump}>
              feature/drafts
            </OptionButton>
            <span {...stylex.props(s.divider)} />
            <OptionButton option={selected} compact icon={<ArrowClockwise size={14} />} onClick={bump}>
              Rerun
            </OptionButton>
            <span {...stylex.props(s.spacer)} />
            <label {...stylex.props(s.inlineSwitch)}>
              <OptionSwitch option={selected} checked={autoRun} onChange={setAutoRun} label="Auto-run tests" />
              Auto-run tests
            </label>
            <OptionButton option={selected} variant="primary" compact icon={<Play size={14} />} onClick={bump}>
              Run
            </OptionButton>
          </div>
          <h2 {...stylex.props(s.sectionTitle)}>Switch states</h2>
          <SwitchShowcase option={selected} />
        </section>
        <section aria-label="In context" {...stylex.props(s.section)}>
          <h2 {...stylex.props(s.sectionTitle)}>Settings panel</h2>
          <SettingsCard option={selected} extraRows />
          <h2 {...stylex.props(s.sectionTitle)}>Modal</h2>
          <div role="dialog" aria-labelledby={`${dontAskId}-title`} {...stylex.props(s.card, s.dialog)}>
            <div {...stylex.props(s.dialogBody)}>
              <h3 id={`${dontAskId}-title`} {...stylex.props(s.dialogTitle)}>
                Discard unsent draft?
              </h3>
              <p {...stylex.props(s.dialogText)}>The composer text for this branch will be removed. Attachments stay in the workspace.</p>
            </div>
            <div {...stylex.props(s.footer, s.footerSpread)}>
              <label {...stylex.props(s.inlineSwitch)}>
                <OptionSwitch option={selected} checked={dontAsk} onChange={setDontAsk} label="Don't ask again" />
                Don't ask again
              </label>
              <span {...stylex.props(s.line)}>
                <OptionButton option={selected} onClick={bump}>
                  Keep draft
                </OptionButton>
                <OptionButton option={selected} variant="danger" onClick={bump}>
                  Discard
                </OptionButton>
              </span>
            </div>
          </div>
        </section>
      </div>
    </main>
  )
}

export const ComparisonDark: Story = {
  name: 'Comparison · Dark',
  globals: { theme: 'dark' },
  render: (_args, { globals }) => <ComparisonBoard theme={themeOf(globals)} />,
}

export const ComparisonLight: Story = {
  name: 'Comparison · Light',
  globals: { theme: 'light' },
  render: (_args, { globals }) => <ComparisonBoard theme={themeOf(globals)} />,
}

export const InteractiveDark: Story = {
  name: 'Interactive · Dark',
  globals: { theme: 'dark' },
  render: (_args, { globals }) => <Playground theme={themeOf(globals)} />,
}

export const InteractiveLight: Story = {
  name: 'Interactive · Light',
  globals: { theme: 'light' },
  render: (_args, { globals }) => <Playground theme={themeOf(globals)} />,
}

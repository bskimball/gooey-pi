import type { Meta, StoryObj } from '@storybook/react-vite'
import * as stylex from '@stylexjs/stylex'
import { AnimatePresence, LayoutGroup, motion, useReducedMotion, type TargetAndTransition, type Transition } from 'motion/react'
import { useEffect, useId, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ContextUsageRing } from '../../apps/desktop/src/components/ContextUsageRing'
import { ArrowUp, Microphone, Square } from '../../apps/desktop/src/components/icons'

/* ------------------------------------------------------------------------------------------------
 * ComposerActionCluster — copy-ready. Everything between this banner and the "Story playground"
 * banner is meant to move into apps/desktop/src/components/ (Composer.tsx + composer.stylex.ts).
 * ---------------------------------------------------------------------------------------------- */

export type ComposerClusterPreset = 'unfurl' | 'launch' | 'mechanical'
export type ComposerSubmitIntent = 'queue' | 'steer'

export type ComposerActionClusterProps = {
  /** A run is in flight: Submit becomes Steer and Stop mounts on the right edge. */
  busy: boolean
  submitDisabled: boolean
  onSubmit: (intent: ComposerSubmitIntent) => void
  onStop: () => void
  /** Context ring / cancel-dictation + dictation button. Glides with Submit as one unit. */
  leading?: ReactNode
  /** Overrides the Send/Steer label, e.g. "Transcribe and send message" while recording. */
  submitLabel?: string
  preset?: ComposerClusterPreset
  /** Opacity-only motion (Storybook preview or `html.reduce-motion`); OS preference is read automatically. */
  reducedMotion?: boolean
  /** No animation at all (Composer's IS_REACT_ACT_ENVIRONMENT path), so tests see synchronous unmounts. */
  instant?: boolean
  /** Playback speed; 1 in production. 0.3 = slow-mo inspection. */
  timeScale?: number
}

const EASE_OUT = [0.23, 1, 0.32, 1] as const // --ease-out
const EASE_EXIT = [0.2, 0, 0, 1] as const
const COLOR_MS = 120 // --duration-fast
const GAP = 7 // styles.actions gap
const STOP_SIZE = 30

type Choreography = {
  /** Leading + Submit glide (layout projection, or the slot reveal in `mechanical`). */
  slide: Transition
  stopInitial: TargetAndTransition
  stopEnter: Transition
  stopExit: TargetAndTransition
  colorMs: number
  press: number | undefined
  launch: boolean
}

function scale(transition: Transition, time: number): Transition {
  const next = { ...transition } as Record<string, unknown>
  for (const key of ['duration', 'delay', 'visualDuration'] as const) {
    if (typeof next[key] === 'number') next[key] = (next[key] as number) / time
  }
  return next as Transition
}

/** One source of truth per preset. Exits are faster and subtler than entrances. */
function choreography(preset: ComposerClusterPreset, reduced: boolean, instant: boolean, time: number): Choreography {
  const t = (transition: Transition) => scale(transition, time)
  if (instant) {
    const none = { duration: 0 }
    return { slide: none, stopInitial: { opacity: 0 }, stopEnter: none, stopExit: { opacity: 0, transition: none }, colorMs: 0, press: undefined, launch: false }
  }
  if (reduced) {
    // Positions snap; the state change still reads through a short opacity/color fade.
    return {
      slide: { duration: 0 },
      stopInitial: { opacity: 0 },
      stopEnter: t({ duration: 0.14, ease: EASE_OUT }),
      stopExit: { opacity: 0, transition: t({ duration: 0.1, ease: EASE_EXIT }) },
      colorMs: COLOR_MS / time,
      press: undefined,
      launch: false,
    }
  }
  const fadeOut = (x = 0, s = 0.72): TargetAndTransition => ({ opacity: 0, scale: s, x, pointerEvents: 'none', transition: t({ duration: 0.12, ease: EASE_EXIT }) })
  switch (preset) {
    case 'launch':
      return {
        slide: t({ type: 'spring', duration: 0.3, bounce: 0 }),
        // Starts tucked under Submit and drifts right while Submit drifts left: a clean split.
        stopInitial: { opacity: 0, scale: 0.6, x: -8 },
        stopEnter: t({ type: 'spring', duration: 0.34, bounce: 0.12, delay: 0.06 }),
        stopExit: fadeOut(-8, 0.6),
        colorMs: COLOR_MS / time,
        press: 0.96,
        launch: true,
      }
    case 'mechanical':
      return {
        slide: t({ duration: 0.2, ease: EASE_OUT }),
        stopInitial: { opacity: 0, scale: 0.9 },
        stopEnter: t({ duration: 0.2, ease: EASE_OUT }),
        stopExit: { opacity: 0, scale: 0.9, pointerEvents: 'none', transition: t({ duration: 0.14, ease: EASE_OUT }) },
        colorMs: COLOR_MS / time,
        press: 0.96,
        launch: false,
      }
    default:
      return {
        slide: t({ type: 'spring', duration: 0.26, bounce: 0 }),
        // Trails Submit by ~40ms so Submit visibly makes room before Stop arrives.
        stopInitial: { opacity: 0, scale: 0.72, x: 6 },
        stopEnter: t({ type: 'spring', duration: 0.26, bounce: 0, delay: 0.04 }),
        stopExit: fadeOut(),
        colorMs: COLOR_MS / time,
        press: 0.96,
        launch: false,
      }
  }
}

const cluster = stylex.create({
  // position: relative anchors popLayout exits; right-anchored by the footer's `auto` column.
  root: { position: 'relative', display: 'flex', alignItems: 'center', minWidth: 0, gap: GAP },
  leading: { display: 'flex', alignItems: 'center', gap: GAP, flex: '0 0 auto' },
  submit: {
    position: 'relative',
    zIndex: 1, // Stop emerges from *behind* Submit while they overlap.
    width: 30,
    height: 30,
    flex: '0 0 auto',
    padding: 0,
    borderWidth: 0,
    borderRadius: '50%',
    overflow: 'hidden',
    cursor: { default: 'pointer', ':disabled': 'default' },
    color: { default: 'var(--primary-ink)', ':disabled': 'var(--text-tertiary)' },
    backgroundColor: { default: 'var(--primary-fill)', ':disabled': 'var(--surface-selected)' },
    opacity: { default: 1, ':hover:not(:disabled)': 0.88 },
    // No `transform` here: Motion owns transform (layout + press). A CSS transform transition would
    // smooth every per-frame write and make the glide lag/jitter.
    transitionProperty: 'background-color, color, opacity',
    transitionDuration: '120ms',
    transitionTimingFunction: 'ease-out',
    ':focus-visible': { outline: '2px solid var(--focus)', outlineOffset: 2 },
  },
  steer: { ':not(:disabled)': { color: 'var(--canvas)', backgroundColor: 'var(--apex)' } },
  // Dead-centre glyph layer: both icons of a swap share one box, so nothing reflows mid-transition.
  glyph: { position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' },
  stop: {
    position: 'relative',
    width: STOP_SIZE,
    height: STOP_SIZE,
    flex: '0 0 auto',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 0,
    borderWidth: 0,
    borderRadius: '50%',
    cursor: 'pointer',
    color: 'white',
    backgroundColor: 'var(--danger)',
    opacity: { default: 1, ':hover': 0.88 },
    transitionProperty: 'opacity',
    transitionDuration: '120ms',
    transitionTimingFunction: 'ease-out',
    ':focus-visible': { outline: '2px solid var(--focus)', outlineOffset: 2 },
  },
  stopIcon: { width: 10, height: 10, fill: 'currentColor', stroke: 'none' },
  // `mechanical` reveals a real slot; the button is pinned to the slot's right edge (= row edge).
  stopSlot: { position: 'relative', height: STOP_SIZE, flex: '0 0 auto' },
  stopPinned: { position: 'absolute', top: 0, right: 0 },
})

function SubmitGlyph({ busy, launch, enter, exit }: { busy: boolean; launch: boolean; enter: Transition; exit: Transition }) {
  const icon = <ArrowUp size={16} aria-hidden="true" />
  if (!launch) return <span {...stylex.props(cluster.glyph)}>{icon}</span>
  // `custom` reaches the exiting glyph too, so only Send → Steer launches; Steer → Send settles quietly.
  return (
    <AnimatePresence initial={false} custom={busy}>
      <motion.span
        key={busy ? 'steer' : 'send'}
        {...stylex.props(cluster.glyph)}
        custom={busy}
        variants={{
          from: (launching: boolean) => (launching ? { y: 11, opacity: 0, scale: 1 } : { y: 0, opacity: 0, scale: 0.8 }),
          at: { y: 0, opacity: 1, scale: 1, transition: enter },
          away: (launching: boolean) => (launching ? { y: -15, opacity: 0, transition: exit } : { scale: 0.8, opacity: 0, transition: exit }),
        }}
        initial="from"
        animate="at"
        exit="away"
      >
        {icon}
      </motion.span>
    </AnimatePresence>
  )
}

function ComposerActionCluster({ busy, submitDisabled, onSubmit, onStop, leading, submitLabel, preset = 'unfurl', reducedMotion = false, instant = false, timeScale = 1 }: ComposerActionClusterProps) {
  const groupId = useId()
  const reduced = Boolean(useReducedMotion()) || reducedMotion
  const c = useMemo(() => choreography(preset, reduced, instant, timeScale), [preset, reduced, instant, timeScale])
  const projected = preset !== 'mechanical' && !instant
  const layout = projected ? 'position' : false
  const label = submitLabel ?? (busy ? 'Steer this run' : 'Send message')
  const press = c.press && !submitDisabled ? { scale: c.press } : undefined
  const pressTransition = { scale: scale({ duration: 0.11, ease: 'easeOut' }, timeScale) }
  const glyphEnter = scale({ type: 'spring', duration: 0.28, bounce: 0, delay: 0.04 }, timeScale)
  const glyphExit = scale({ duration: 0.16, ease: EASE_OUT }, timeScale)

  const stopButton = (pinned: boolean) => (
    <motion.button
      key="stop-run"
      type="button"
      {...stylex.props(cluster.stop, pinned && cluster.stopPinned)}
      aria-label="Stop Pi"
      title="Stop this run"
      initial={c.stopInitial}
      animate={{ opacity: 1, scale: 1, x: 0, pointerEvents: 'auto', transition: c.stopEnter }}
      exit={c.stopExit}
      whileTap={c.press ? { scale: c.press } : undefined}
      onClick={onStop}
    >
      <Square {...stylex.props(cluster.stopIcon)} size={10} fill="currentColor" aria-hidden="true" />
    </motion.button>
  )

  return (
    // LayoutGroup lets `leading` children (separate components) trigger a shared re-measure;
    // the per-instance id keeps sibling clusters from cross-linking.
    <LayoutGroup id={groupId}>
      <div {...stylex.props(cluster.root)}>
        {leading ? (
          <motion.div layout={layout} transition={{ layout: c.slide }} {...stylex.props(cluster.leading)}>
            {leading}
          </motion.div>
        ) : null}
        <motion.button
          type="button"
          layout={layout}
          {...stylex.props(cluster.submit, busy && cluster.steer)}
          style={{ transitionDuration: `${c.colorMs}ms` }}
          aria-label={label}
          title={busy ? label : undefined}
          disabled={submitDisabled}
          whileTap={press}
          transition={{ layout: c.slide, ...pressTransition }}
          onClick={() => onSubmit(busy ? 'steer' : 'queue')}
        >
          <SubmitGlyph busy={busy} launch={c.launch} enter={glyphEnter} exit={glyphExit} />
        </motion.button>
        {projected ? (
          // popLayout pops the exiting Stop out of flow at once so Submit glides back immediately;
          // anchorX="right" keeps the popped Stop pinned to the row's (fixed) right edge.
          <AnimatePresence initial={false} mode="popLayout" anchorX="right">
            {busy ? stopButton(false) : null}
          </AnimatePresence>
        ) : (
          <AnimatePresence initial={false}>
            {busy ? (
              <motion.div
                key="stop-slot"
                {...stylex.props(cluster.stopSlot)}
                // Width + negative margin cancel the flex gap, so the slot opens from exactly 0px.
                initial={{ width: 0, marginLeft: -GAP }}
                animate={{ width: STOP_SIZE, marginLeft: 0, transition: c.slide }}
                exit={{ width: 0, marginLeft: -GAP, transition: c.slide }}
              >
                {stopButton(true)}
              </motion.div>
            ) : null}
          </AnimatePresence>
        )}
      </div>
    </LayoutGroup>
  )
}

/* ------------------------------------------------------------------------------------------------
 * Story playground
 * ---------------------------------------------------------------------------------------------- */

const presets: ReadonlyArray<{ id: ComposerClusterPreset; label: string; name: string; note: string }> = [
  {
    id: 'unfurl',
    label: 'A',
    name: 'Smooth Slide + Unfurl',
    note: 'Critically damped 260ms spring glide; Stop trails by 40ms from scale 0.72 so Submit makes room first. Recommended.',
  },
  {
    id: 'launch',
    label: 'B',
    name: 'Launch & Split',
    note: 'The arrow launches out the top and a fresh one settles in as the button turns Steer; Stop splits out from underneath with a faint 0.12 bounce.',
  },
  {
    id: 'mechanical',
    label: 'C',
    name: 'Tight Mechanical Shift',
    note: 'No springs. A real 30px slot opens over 200ms on --ease-out and everything to its left moves with layout. Calmest of the three.',
  },
]

const contextUsage = { tokens: 84000, contextWindow: 200000, percent: 42 }
const sessionUsage = { cost: 0.62, tokens: { input: 52000, output: 9800, cacheRead: 22000, cacheWrite: 0, total: 83800 } }
const RUN_MS = 3000

const s = stylex.create({
  page: { minHeight: '100dvh', boxSizing: 'border-box', paddingBlock: 32, paddingInline: 24, backgroundColor: 'var(--canvas)', color: 'var(--text)' },
  column: { width: 'min(100%, 720px)', marginInline: 'auto', display: 'grid', gap: 22 },
  header: { display: 'grid', gap: 4 },
  title: { margin: 0, fontSize: 'var(--fs-body)', fontWeight: 650 },
  meta: { margin: 0, color: 'var(--text-tertiary)', fontSize: 'var(--fs-meta)', lineHeight: 1.5, textWrap: 'pretty' },
  toolbar: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 16, rowGap: 8 },
  segment: { display: 'inline-flex', gap: 2, padding: 2, borderRadius: 8, borderWidth: 1, borderStyle: 'solid', borderColor: 'var(--border)', backgroundColor: 'var(--surface)' },
  chip: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    minHeight: 28,
    paddingBlock: 0,
    paddingInline: 10,
    borderWidth: 0,
    borderRadius: 6,
    fontFamily: 'inherit',
    fontSize: 'var(--fs-ui)',
    cursor: 'pointer',
    color: { default: 'var(--text-tertiary)', ':hover': 'var(--text)' },
    backgroundColor: { default: 'transparent', ':hover': 'var(--surface-hover)' },
    transitionProperty: 'background-color, color',
    transitionDuration: '120ms',
    transitionTimingFunction: 'ease-out',
    ':focus-visible': { outline: '2px solid var(--focus)', outlineOffset: 1 },
  },
  chipOn: { color: 'var(--text)', fontWeight: 600, backgroundColor: { default: 'var(--surface-selected)', ':hover': 'var(--surface-selected)' } },
  badge: { fontSize: 'var(--fs-micro)', fontWeight: 600, color: 'var(--apex)' },
  composer: {
    position: 'relative',
    minHeight: 106,
    display: 'flex',
    flexDirection: 'column',
    paddingBlock: 11,
    paddingInline: 12,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: { default: 'var(--border)', ':focus-within': 'color-mix(in srgb, var(--border-strong) 55%, var(--focus))' },
    borderRadius: 16,
    backgroundColor: 'var(--surface-raised)',
    boxShadow: '0 6px 22px rgba(2, 8, 18, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.03)',
  },
  textarea: {
    flexGrow: 1,
    minHeight: 48,
    marginBottom: 8,
    padding: 0,
    borderWidth: 0,
    resize: 'none',
    outline: 'none',
    backgroundColor: 'transparent',
    color: 'var(--text)',
    fontFamily: 'inherit',
    fontSize: 'var(--fs-body)',
    lineHeight: 1.5,
    '::placeholder': { color: 'var(--text-tertiary)' },
  },
  footer: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', alignItems: 'center', gap: 10, minWidth: 0 },
  controls: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, color: 'var(--text-tertiary)', fontSize: 'var(--fs-meta)' },
  fakeChip: { paddingBlock: 3, paddingInline: 8, borderRadius: 6, backgroundColor: 'var(--surface-hover)', whiteSpace: 'nowrap' },
  dictation: {
    width: 28,
    height: 28,
    display: 'grid',
    placeItems: 'center',
    padding: 0,
    borderWidth: 0,
    borderRadius: '50%',
    cursor: 'pointer',
    color: { default: 'var(--text-secondary)', ':hover': 'var(--text)' },
    backgroundColor: { default: 'transparent', ':hover': 'var(--surface-hover)' },
    ':focus-visible': { outline: '2px solid var(--focus)', outlineOffset: 2 },
  },
  status: { margin: 0, minHeight: 18, color: 'var(--text-secondary)', fontSize: 'var(--fs-meta)', fontVariantNumeric: 'tabular-nums' },
  compare: { display: 'grid', gap: 8 },
  compareRow: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr) auto',
    alignItems: 'center',
    gap: 10,
    paddingBlock: 9,
    paddingInline: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: { default: 'var(--border-subtle)', ':hover': 'var(--border)' },
    backgroundColor: 'var(--surface-raised)',
  },
  compareSelected: { borderColor: { default: 'color-mix(in srgb, var(--apex) 45%, var(--border))', ':hover': 'color-mix(in srgb, var(--apex) 45%, var(--border))' } },
  compareLabel: { display: 'grid', gap: 1, minWidth: 0, fontSize: 'var(--fs-meta)', color: 'var(--text-tertiary)' },
  compareName: { color: 'var(--text)', fontWeight: 600, fontSize: 'var(--fs-ui)' },
})

function Leading() {
  return (
    <>
      <ContextUsageRing contextUsage={contextUsage} sessionUsage={sessionUsage} />
      <button type="button" {...stylex.props(s.dictation)} aria-label="Start dictation">
        <Microphone size={15} />
      </button>
    </>
  )
}

function Toggle({ on, onClick, children, label }: { on: boolean; onClick: () => void; children: ReactNode; label?: string }) {
  return (
    <button type="button" {...stylex.props(s.chip, on && s.chipOn)} aria-pressed={on} aria-label={label} onClick={onClick}>
      {children}
    </button>
  )
}

type Run = { busy: boolean; auto: boolean; id: number }

function SubmitAnimationPlayground() {
  const [preset, setPreset] = useState<ComposerClusterPreset>('unfurl')
  const [run, setRun] = useState<Run>({ busy: false, auto: false, id: 0 })
  const [slowMo, setSlowMo] = useState(false)
  const [reducedPreview, setReducedPreview] = useState(false)
  const [draft, setDraft] = useState('Tighten the composer footer spacing and rerun the suite.')
  const [status, setStatus] = useState('Idle. Press Enter or Send to start a simulated run.')
  const timeScale = slowMo ? 0.3 : 1
  const runMs = RUN_MS / (slowMo ? 0.5 : 1)
  const busy = run.busy

  useEffect(() => {
    if (!run.busy || !run.auto) return
    const timer = window.setTimeout(() => {
      setRun((current) => (current.id === run.id ? { ...current, busy: false } : current))
      setStatus('Run finished. Stop collapsed and Submit returned to the right edge.')
    }, runMs)
    return () => window.clearTimeout(timer)
  }, [run, runMs])

  const setBusy = (next: boolean, auto: boolean) => setRun((current) => ({ busy: next, auto, id: current.id + 1 }))

  const submit = (intent: ComposerSubmitIntent) => {
    const text = draft.trim()
    if (!text) return
    setDraft('')
    if (intent === 'steer') {
      setStatus(`Steered: "${text}"`)
      return
    }
    setBusy(true, true)
    setStatus(`Running "${text}". Auto-completes in ${runMs / 1000}s, or press Stop.`)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    submit(busy ? 'steer' : 'queue')
  }

  const setManual = (next: boolean) => {
    setBusy(next, false)
    setStatus(next ? 'Running (manual, no auto-complete).' : 'Idle (manual).')
  }

  const stop = () => {
    setBusy(false, false)
    setStatus('Stopped early.')
  }

  const active = presets.find((item) => item.id === preset) ?? presets[0]
  const shared = { busy, onStop: stop, reducedMotion: reducedPreview, timeScale, leading: <Leading /> }

  return (
    <div {...stylex.props(s.page)}>
      <div {...stylex.props(s.column)}>
        <header {...stylex.props(s.header)}>
          <h1 {...stylex.props(s.title)}>Composer submit choreography</h1>
          <p {...stylex.props(s.meta)}>
            {active.label}: {active.name}. {active.note}
          </p>
        </header>

        <div {...stylex.props(s.toolbar)}>
          <div {...stylex.props(s.segment)} role="group" aria-label="Animation preset">
            {presets.map((item) => (
              <Toggle key={item.id} on={preset === item.id} onClick={() => setPreset(item.id)}>
                {item.label} · {item.name}
                {item.id === 'unfurl' ? <span {...stylex.props(s.badge)}>Rec.</span> : null}
              </Toggle>
            ))}
          </div>
          <div {...stylex.props(s.segment)} role="group" aria-label="Run state">
            <Toggle on={!busy} onClick={() => setManual(false)}>
              Idle
            </Toggle>
            <Toggle on={busy} onClick={() => setManual(true)}>
              Running
            </Toggle>
          </div>
          <div {...stylex.props(s.segment)} role="group" aria-label="Playback">
            <Toggle on={slowMo} onClick={() => setSlowMo((value) => !value)}>
              0.3× slow-mo
            </Toggle>
            <Toggle on={reducedPreview} onClick={() => setReducedPreview((value) => !value)}>
              Reduced motion
            </Toggle>
          </div>
        </div>

        <div {...stylex.props(s.composer)}>
          <textarea
            {...stylex.props(s.textarea)}
            aria-label="Message"
            placeholder={busy ? 'Steer this run…' : 'Ask Pi anything…'}
            rows={2}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
          />
          <div {...stylex.props(s.footer)}>
            <div {...stylex.props(s.controls)}>
              <span {...stylex.props(s.fakeChip)}>Opus 5.5</span>
              <span {...stylex.props(s.fakeChip)}>Medium</span>
            </div>
            <ComposerActionCluster {...shared} preset={preset} submitDisabled={!draft.trim()} onSubmit={submit} />
          </div>
        </div>
        <p {...stylex.props(s.status)} aria-live="polite">
          {status}
        </p>

        <section {...stylex.props(s.compare)} aria-label="Side-by-side comparison">
          <p {...stylex.props(s.meta)}>Side by side: all three follow the run state above, with Submit enabled so the Steer colour shows.</p>
          {presets.map((item) => (
            <div key={item.id} {...stylex.props(s.compareRow, item.id === preset && s.compareSelected)}>
              <div {...stylex.props(s.compareLabel)}>
                <span {...stylex.props(s.compareName)}>
                  {item.label} · {item.name}
                </span>
                {item.id === 'unfurl' ? 'Recommended default' : item.id === 'launch' ? 'Most expressive' : 'Calmest, no springs'}
              </div>
              <ComposerActionCluster
                {...shared}
                preset={item.id}
                submitDisabled={false}
                onSubmit={(intent) => {
                  if (intent === 'queue') setBusy(true, true)
                  setStatus(intent === 'queue' ? `Running (${item.label}). Auto-completes in ${runMs / 1000}s.` : `Steered (${item.label}).`)
                }}
              />
            </div>
          ))}
        </section>
      </div>
    </div>
  )
}

const meta = {
  title: 'Chat/Composer Submit Animation',
  component: SubmitAnimationPlayground,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof SubmitAnimationPlayground>
export default meta
type Story = StoryObj<typeof meta>

// `motion: 'full'` overrides the Storybook default (reduced), which would otherwise zero every transition.
export const Dark: Story = { globals: { theme: 'dark', motion: 'full' } }
export const Light: Story = { globals: { theme: 'light', motion: 'full' } }

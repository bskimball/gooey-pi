import * as stylex from '@stylexjs/stylex'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { APEX_THINKING_LABELS, type ApexModelDescriptor, type ApexProviderDescriptor, type ApexThinkingLevel, type HarnessId, type RuntimeInfo } from '@/types/api'
import { fusionModelIdentity, PI_BEHAVIOR_MODE_OPTIONS, PI_HYDRA_TIER_OPTIONS, type PiBehaviorMode, type PiFusionModelChoice, type PiFusionPair, type PiHydraTier } from '@/lib/harness'
import { isNativeModelKey } from '@/lib/native-engine'
import { useInstantMotion } from './ContentMotion'
import { ModelPicker } from './ModelPicker'
import { CaretDown, Check, Gauge, Lightning, SlidersHorizontal, Warning } from './icons'

export interface ActiveConfigOverviewProps {
  dock?: boolean
  harness: HarnessId
  conversationOnly: boolean
  mode: PiBehaviorMode
  hydraTier: PiHydraTier
  fusionPair: PiFusionPair | null
  model: string
  effort: ApexThinkingLevel
  modelsByProvider: ReadonlyMap<string, ApexModelDescriptor[]>
  providers: ApexProviderDescriptor[]
  executingModel?: RuntimeInfo['executingModel']
  fast?: boolean
  reasoningLevels?: ApexThinkingLevel[]
  onModelChange?(key: string): void
  onEffortChange?(effort: ApexThinkingLevel): void
  disabled?: boolean
  onOpenSettings(): void
}

const THINKING_LABELS = APEX_THINKING_LABELS

const styles = stylex.create({
  root: {
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'center',
    minWidth: 0,
    maxWidth: 'calc(100% - 68px)',
    flex: '0 1 auto',
  },
  dockRoot: {
    paddingInlineStart: { default: 6, '@container (max-width: 280px)': 2 },
    maxWidth: '100%',
    gap: 2,
  },
  dockTrigger: {
    height: 32,
    paddingInline: { default: 6, '@container (max-width: 280px)': 3 },
    gap: { default: 5, '@container (max-width: 280px)': 3 },
    borderWidth: 0,
    fontSize: { default: 'var(--fs-ui)', '@container (max-width: 280px)': 'var(--fs-meta)' },
    fontWeight: 540,
    color: { default: 'var(--text-secondary)', ':hover:not(:disabled)': 'var(--text)' },
    backgroundColor: { default: 'transparent', ':hover:not(:disabled)': 'var(--surface-hover)' },
    cursor: { default: 'pointer', ':disabled': 'default' },
    opacity: { default: 1, ':disabled': 0.6 },
  },
  modeTrigger: { flexShrink: 0, maxWidth: { default: '100%', '@container (max-width: 360px)': '34%' } },
  effortTrigger: { flexShrink: 0, minWidth: 32, justifyContent: 'center' },
  effortLabel: { display: { default: 'inline', '@container (max-width: 240px)': 'none' } },
  effortIcon: { display: { default: 'none', '@container (max-width: 240px)': 'block' }, flexShrink: 0 },
  dockCaret: { display: { default: 'block', '@container (max-width: 220px)': 'none' }, flexShrink: 0 },
  effortList: {
    left: 'auto',
    right: 0,
    width: 'min(160px, calc(100vw - 24px))',
    paddingBlock: 5,
    paddingInline: 5,
    gap: 2,
  },
  effortOption: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 30,
    paddingInline: 8,
    borderRadius: 'var(--radius-sm)',
    color: 'var(--text)',
    fontSize: 'var(--fs-ui)',
    backgroundColor: { default: 'transparent', ':hover': 'var(--surface-hover)', ':focus-visible': 'var(--surface-hover)' },
    cursor: 'pointer',
  },
  trigger: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    minWidth: 0,
    maxWidth: '100%',
    height: 26,
    overflow: 'hidden',
    paddingBlock: 0,
    paddingInline: 7,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: {
      default: 'transparent',
      ':hover': 'var(--border)',
    },
    borderRadius: 'var(--radius-sm)',
    color: {
      default: 'var(--text-tertiary)',
      ':hover': 'var(--text-secondary)',
    },
    backgroundColor: {
      default: 'transparent',
      ':hover': 'var(--surface-hover)',
    },
    fontSize: 'var(--fs-meta)',
    lineHeight: 1.2,
    cursor: 'pointer',
    transition: 'color var(--fast), background-color var(--fast), border-color var(--fast)',
  },
  triggerOpen: {
    borderColor: 'var(--border)',
    color: 'var(--text)',
    backgroundColor: 'var(--surface-hover)',
  },
  mode: {
    flex: '0 0 auto',
    color: 'var(--text-secondary)',
    fontWeight: 540,
    whiteSpace: 'nowrap',
  },
  sep: {
    flex: '0 0 auto',
    opacity: 0.55,
  },
  model: {
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  popover: {
    position: 'absolute',
    zIndex: 60,
    left: 0,
    bottom: 'calc(100% + var(--overview-gap, 8px))',
    maxHeight: 'min(420px, 50dvh)',
    overflowY: 'auto',
    width: 'min(300px, calc(100vw - 32px))',
    paddingBlock: 10,
    paddingInline: 12,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'var(--border)',
    borderRadius: 'var(--radius-lg)',
    backgroundColor: 'var(--surface-raised)',
    boxShadow: 'var(--shadow-popover)',
    display: 'grid',
    gap: 9,
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  heading: {
    color: 'var(--text-tertiary)',
    fontSize: 'var(--fs-micro)',
    fontWeight: 600,
    letterSpacing: '0.02em',
    textTransform: 'uppercase',
  },
  configure: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    height: 22,
    paddingBlock: 0,
    paddingInline: 6,
    borderRadius: 'var(--radius-xs)',
    color: {
      default: 'var(--text-secondary)',
      ':hover': 'var(--text)',
    },
    backgroundColor: {
      default: 'transparent',
      ':hover': 'var(--surface-hover)',
    },
    fontSize: 'var(--fs-micro)',
    fontWeight: 540,
    cursor: 'pointer',
    transition: 'color var(--fast), background-color var(--fast)',
  },
  rows: {
    display: 'grid',
    gap: 8,
  },
  row: {
    display: 'grid',
    gap: 2,
    minWidth: 0,
  },
  rowDivider: {
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopStyle: 'solid',
    borderTopColor: 'var(--border-subtle)',
  },
  labelRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  label: {
    color: 'var(--text-tertiary)',
    fontSize: 'var(--fs-micro)',
    fontWeight: 540,
  },
  value: {
    color: 'var(--text)',
    fontSize: 'var(--fs-ui)',
    fontWeight: 540,
    lineHeight: 1.35,
    overflowWrap: 'anywhere',
  },
  meta: {
    color: 'var(--text-tertiary)',
    fontSize: 'var(--fs-micro)',
    lineHeight: 1.35,
  },
  pill: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 3,
    paddingBlock: 1,
    paddingInline: 6,
    borderRadius: 999,
    backgroundColor: 'var(--apex-soft)',
    color: 'var(--apex)',
    fontSize: 'var(--fs-micro)',
    fontWeight: 560,
  },
  effortField: { marginTop: 8 },
  effortTrack: {
    display: 'flex',
    alignItems: 'center',
    position: 'relative',
    touchAction: 'pan-y',
    userSelect: 'none',
  },
  detent: {
    position: 'relative',
    flex: 1,
    minWidth: 0,
    height: 30,
    display: 'grid',
    placeItems: 'center',
    borderRadius: 'var(--radius-sm)',
    backgroundColor: 'transparent',
    cursor: { default: 'pointer', ':disabled': 'default' },
    opacity: { default: 1, ':disabled': 0.55 },
  },
  rail: { position: 'absolute', insetInline: 0, height: 2, backgroundColor: 'var(--border)' },
  tick: { position: 'relative', width: 6, height: 6, borderRadius: '50%', backgroundColor: 'var(--text-tertiary)' },
  thumb: { position: 'absolute', width: 12, height: 12, borderRadius: '50%', backgroundColor: 'var(--apex)', boxShadow: '0 0 0 3px var(--surface-raised)', pointerEvents: 'none' },
  fallbackRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 5,
    color: 'var(--warning)',
    fontSize: 'var(--fs-meta)',
    fontWeight: 540,
  },
  fastRow: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    color: 'var(--apex)',
    fontSize: 'var(--fs-meta)',
    fontWeight: 540,
  },
})

const EFFORT_HINTS: Record<ApexThinkingLevel, string> = {
  off: 'No reasoning',
  minimal: 'Fastest replies',
  low: 'Faster replies',
  medium: 'Balanced',
  high: 'Deeper reasoning',
  xhigh: 'More thorough',
  max: 'Most thorough',
}

function EffortDetents({
  levels,
  effort,
  onChange,
  disabled,
  instant,
}: {
  levels: ApexThinkingLevel[]
  effort: ApexThinkingLevel
  onChange(value: ApexThinkingLevel): void
  disabled?: boolean
  instant: boolean
}) {
  const id = useId()
  const track = useRef<HTMLDivElement>(null)
  const drag = useRef<{ pointer: number; index: number } | null>(null)
  const scrub = (x: number) => {
    const bounds = track.current?.getBoundingClientRect()
    if (!drag.current || !bounds?.width || disabled) return
    const index = Math.max(0, Math.min(levels.length - 1, Math.floor(((x - bounds.left) / bounds.width) * levels.length)))
    if (index !== drag.current.index) {
      drag.current.index = index
      onChange(levels[index])
      track.current?.querySelectorAll('button')[index]?.focus({ preventScroll: true })
    }
  }
  return (
    <div {...stylex.props(styles.row, styles.effortField)}>
      <div {...stylex.props(styles.labelRow)}>
        <span {...stylex.props(styles.label)}>Reasoning effort</span>
        <strong {...stylex.props(styles.value)}>{THINKING_LABELS[effort]}</strong>
      </div>
      <div
        ref={track}
        role="radiogroup"
        aria-label="Reasoning effort"
        aria-describedby={id}
        {...stylex.props(styles.effortTrack)}
        onPointerDown={(event) => {
          if (disabled || event.button !== 0 || drag.current) return
          drag.current = { pointer: event.pointerId, index: levels.indexOf(effort) }
          event.currentTarget.setPointerCapture(event.pointerId)
          scrub(event.clientX)
        }}
        onPointerMove={(event) => {
          if (drag.current?.pointer === event.pointerId) scrub(event.clientX)
        }}
        onLostPointerCapture={() => {
          drag.current = null
        }}
      >
        <span aria-hidden="true" {...stylex.props(styles.rail)} />
        {levels.map((level, index) => (
          <button
            key={level}
            type="button"
            role="radio"
            aria-label={THINKING_LABELS[level]}
            title={THINKING_LABELS[level]}
            aria-checked={level === effort}
            tabIndex={index === Math.max(0, levels.indexOf(effort)) ? 0 : -1}
            disabled={disabled}
            {...stylex.props(styles.detent)}
            onClick={() => {
              if (effort !== level) onChange(level)
            }}
            onKeyDown={(event) => {
              const next =
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? levels.length - 1
                    : event.key === 'ArrowLeft'
                      ? (index + levels.length - 1) % levels.length
                      : event.key === 'ArrowRight'
                        ? (index + 1) % levels.length
                        : undefined
              if (next === undefined) return
              event.preventDefault()
              if (levels[next] !== effort) onChange(levels[next])
              track.current?.querySelectorAll('button')[next]?.focus()
            }}
          >
            <span {...stylex.props(styles.tick)} />
            {level === effort && <motion.div {...stylex.props(styles.thumb)} layoutId={instant ? undefined : `${id}-thumb`} transition={{ type: 'spring', stiffness: 540, damping: 42 }} />}
          </button>
        ))}
      </div>
      <div {...stylex.props(styles.labelRow, styles.meta)}>
        <span aria-hidden="true">{THINKING_LABELS[levels[0]]}</span>
        <span id={id}>{EFFORT_HINTS[effort]}</span>
        <span aria-hidden="true">{THINKING_LABELS[levels[levels.length - 1]]}</span>
      </div>
    </div>
  )
}

function positionDockMenu(trigger: HTMLButtonElement) {
  const composer = trigger.closest('.composer')
  if (!composer) return
  const { top } = composer.getBoundingClientRect()
  const distance = top > 340 ? trigger.getBoundingClientRect().top - top + 10 : 8
  trigger.parentElement?.style.setProperty('--overview-gap', distance + 'px')
}

function resolveModel(key: string, modelsByProvider: ReadonlyMap<string, ApexModelDescriptor[]>, providers: ApexProviderDescriptor[]): { label: string; providerLabel?: string } {
  if (!key) return { label: 'No model selected' }
  for (const [providerId, list] of modelsByProvider) {
    const found = list.find((candidate) => candidate.key === key)
    if (found) {
      const providerLabel = providers.find((provider) => provider.id === providerId)?.name ?? providerId
      return { label: found.name, providerLabel }
    }
  }
  const slash = key.indexOf('/')
  if (slash > 0) {
    const providerId = key.slice(0, slash)
    const providerLabel = providers.find((provider) => provider.id === providerId)?.name ?? providerId
    return { label: key.slice(slash + 1), providerLabel }
  }
  return { label: key }
}

function resolveFusionChoice(
  choice: PiFusionModelChoice,
  modelsByProvider: ReadonlyMap<string, ApexModelDescriptor[]>,
  providers: ApexProviderDescriptor[],
): { label: string; providerLabel: string; thinkingLabel: string } {
  const model = modelsByProvider.get(choice.provider)?.find((candidate) => candidate.id === choice.modelId)
  const providerLabel = providers.find((provider) => provider.id === choice.provider)?.name ?? choice.provider
  return {
    label: model?.name ?? choice.modelId ?? fusionModelIdentity(choice),
    providerLabel,
    thinkingLabel: THINKING_LABELS[choice.thinking],
  }
}

export function ActiveConfigOverview({
  dock = false,
  harness,
  conversationOnly,
  mode,
  hydraTier,
  fusionPair,
  model,
  effort,
  modelsByProvider,
  providers,
  executingModel,
  fast,
  reasoningLevels,
  onModelChange,
  onEffortChange,
  disabled,
  onOpenSettings,
}: ActiveConfigOverviewProps) {
  const [menu, setMenu] = useState<'setup' | 'effort' | null>(null)
  const open = menu === 'setup'
  const effortOpen = menu === 'effort'
  const effortRef = useRef<HTMLButtonElement>(null)
  const effortListId = useId()
  // React capture includes ModelPicker’s portaled Astryx layer, unlike DOM.contains().
  const insidePress = useRef<PointerEvent | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverId = useId()
  const skipMotion = useInstantMotion()

  useEffect(() => {
    if (!menu) return
    const onPointerDown = (event: PointerEvent) => {
      if (event !== insidePress.current) setMenu(null)
      insidePress.current = null
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        setMenu(null)
        const trigger = menu === 'effort' ? effortRef : triggerRef
        trigger.current?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menu])

  const nativeModel = isNativeModelKey(model)
  const showMode = harness === 'pi' && !conversationOnly && !nativeModel
  const modeOption = useMemo(() => PI_BEHAVIOR_MODE_OPTIONS.find((option) => option.value === mode), [mode])
  const hydraOption = useMemo(() => (hydraTier !== 'off' ? PI_HYDRA_TIER_OPTIONS.find((option) => option.value === hydraTier) : undefined), [hydraTier])
  const activeModel = useMemo(() => resolveModel(model, modelsByProvider, providers), [model, modelsByProvider, providers])
  const leadModel = useMemo(() => (fusionPair ? resolveFusionChoice(fusionPair.lead, modelsByProvider, providers) : null), [fusionPair, modelsByProvider, providers])
  const sidekickModel = useMemo(() => (fusionPair ? resolveFusionChoice(fusionPair.sidekick, modelsByProvider, providers) : null), [fusionPair, modelsByProvider, providers])

  const showHydraTier = showMode && (mode === 'hydra' || (mode === 'utopia' && hydraTier !== 'off'))
  const hydraTierShort = hydraTier === 'off' ? undefined : hydraTier.charAt(0).toUpperCase() + hydraTier.slice(1)
  const modeSummary = showMode ? (showHydraTier && hydraTierShort ? `${modeOption?.label ?? mode} · ${hydraTierShort}` : (modeOption?.label ?? mode)) : undefined

  const modelSummary =
    showMode && mode === 'fusion' ? (leadModel && sidekickModel ? `${leadModel.label} + ${sidekickModel.label}` : 'Pair not reported') : `${activeModel.label} · ${THINKING_LABELS[effort]}`

  const tooltipText = modeSummary ? `${modeSummary} — ${modelSummary}` : modelSummary

  const directPicker = dock && onModelChange && !(showMode && mode === 'fusion')
  const showSetup = !directPicker || showMode
  const canChooseEffort = directPicker && !disabled && onEffortChange && reasoningLevels && reasoningLevels.length > 1
  useEffect(() => {
    if ((effortOpen && !canChooseEffort) || (open && !showSetup)) setMenu(null)
  }, [canChooseEffort, effortOpen, open, showSetup])

  if (!showMode && !model) return null

  return (
    <div
      onPointerDownCapture={(event) => {
        insidePress.current = event.nativeEvent
      }}
      className={`active-config-overview ${stylex.props(styles.root, directPicker && styles.dockRoot).className ?? ''}`}
    >
      {showSetup && (
        <button
          ref={triggerRef}
          type="button"
          className={`active-config-overview__trigger ${stylex.props(styles.trigger, dock && styles.dockTrigger, directPicker && styles.modeTrigger, open && styles.triggerOpen).className ?? ''}`}
          aria-label="Active mode and models"
          aria-description={tooltipText}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? popoverId : undefined}
          title={tooltipText}
          onClick={(event) => {
            if (dock) positionDockMenu(event.currentTarget)
            setMenu(open ? null : 'setup')
          }}
        >
          {modeSummary && <span {...stylex.props(directPicker ? styles.model : styles.mode)}>{modeSummary}</span>}
          {modeSummary && !directPicker && (
            <span {...stylex.props(styles.sep)} aria-hidden="true">
              ·
            </span>
          )}
          {!directPicker && <span {...stylex.props(styles.model)}>{modelSummary}</span>}
          {dock && <CaretDown size={11} aria-hidden="true" {...stylex.props(styles.dockCaret)} />}
        </button>
      )}
      {directPicker && (
        <>
          <ModelPicker
            value={model}
            providers={providers}
            modelsByProvider={modelsByProvider}
            onChange={onModelChange}
            onOpenSettings={onOpenSettings}
            onOpen={() => setMenu(null)}
            disabled={disabled}
            unavailableLabel={activeModel.label}
          />
          <button
            ref={effortRef}
            type="button"
            {...stylex.props(styles.trigger, styles.dockTrigger, styles.effortTrigger, effortOpen && styles.triggerOpen)}
            aria-label={`Reasoning effort: ${THINKING_LABELS[effort]}`}
            title={`Reasoning effort: ${THINKING_LABELS[effort]}`}
            aria-haspopup="listbox"
            aria-expanded={effortOpen}
            aria-controls={effortOpen ? effortListId : undefined}
            disabled={!canChooseEffort}
            onClick={(event) => {
              positionDockMenu(event.currentTarget)
              setMenu(effortOpen ? null : 'effort')
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
                event.preventDefault()
                event.currentTarget.click()
              }
            }}
          >
            <Gauge size={16} aria-hidden="true" {...stylex.props(styles.effortIcon)} />
            <span {...stylex.props(styles.model, styles.effortLabel)}>{THINKING_LABELS[effort]}</span>
            {canChooseEffort && <CaretDown size={11} aria-hidden="true" {...stylex.props(styles.dockCaret)} />}
          </button>
          {effortOpen && canChooseEffort && (
            <div
              id={effortListId}
              role="listbox"
              aria-label="Reasoning effort"
              {...stylex.props(styles.popover, styles.effortList)}
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== effortRef.current) setMenu(null)
              }}
            >
              {reasoningLevels.map((level, index) => (
                <button
                  key={level}
                  type="button"
                  role="option"
                  aria-selected={level === effort}
                  autoFocus={index === Math.max(0, reasoningLevels.indexOf(effort))}
                  tabIndex={-1}
                  {...stylex.props(styles.effortOption)}
                  onClick={() => {
                    if (level !== effort) onEffortChange(level)
                    setMenu(null)
                    effortRef.current?.focus()
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Tab' && event.shiftKey) {
                      event.preventDefault()
                      setMenu(null)
                      effortRef.current?.focus()
                      return
                    }
                    const count = reasoningLevels.length
                    const next =
                      event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : event.key === 'ArrowUp' ? (index + count - 1) % count : event.key === 'ArrowDown' ? (index + 1) % count : undefined
                    if (next === undefined) return
                    event.preventDefault()
                    event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus()
                  }}
                >
                  {THINKING_LABELS[level]}
                  {level === effort && <Check size={14} aria-hidden="true" />}
                </button>
              ))}
            </div>
          )}
        </>
      )}
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            id={popoverId}
            role="dialog"
            aria-label="Active mode and models"
            className={`active-config-overview__popover ${stylex.props(styles.popover).className ?? ''}`}
            style={{ transformOrigin: 'bottom left' }}
            initial={skipMotion ? false : { opacity: 0, scale: 0.96, y: 4 }}
            animate={{ opacity: 1, scale: 1, y: 0, transition: skipMotion ? { duration: 0 } : { duration: 0.14, ease: [0.23, 1, 0.32, 1] } }}
            exit={skipMotion ? undefined : { opacity: 0, scale: 0.96, y: 3, transition: { duration: 0.1, ease: [0.2, 0, 0, 1] } }}
          >
            <div {...stylex.props(styles.header)}>
              <span {...stylex.props(styles.heading)}>Active setup</span>
              <button
                type="button"
                {...stylex.props(styles.configure)}
                onClick={() => {
                  setMenu(null)
                  onOpenSettings()
                }}
              >
                <SlidersHorizontal size={12} aria-hidden="true" />
                <span>Configure</span>
              </button>
            </div>
            <div {...stylex.props(styles.rows)}>
              {showMode ? (
                <div {...stylex.props(styles.row)}>
                  <div {...stylex.props(styles.labelRow)}>
                    <span {...stylex.props(styles.label)}>Mode</span>
                    {showHydraTier && hydraTierShort ? <span {...stylex.props(styles.pill)}>Hydra: {hydraTierShort}</span> : null}
                  </div>
                  <span {...stylex.props(styles.value)}>{modeOption?.label ?? mode}</span>
                  {modeOption?.detail ? <span {...stylex.props(styles.meta)}>{modeOption.detail}</span> : null}
                  {showHydraTier && hydraOption?.detail ? <span {...stylex.props(styles.meta)}>{hydraOption.detail}</span> : null}
                </div>
              ) : null}

              {showMode && mode === 'fusion' ? (
                <div {...stylex.props(styles.row, styles.rowDivider)}>
                  {leadModel && sidekickModel ? (
                    <>
                      <div {...stylex.props(styles.row)}>
                        <span {...stylex.props(styles.label)}>Lead model</span>
                        <span {...stylex.props(styles.value)}>{leadModel.label}</span>
                        <span {...stylex.props(styles.meta)}>
                          {leadModel.providerLabel} · Thinking: {leadModel.thinkingLabel}
                        </span>
                      </div>
                      <div {...stylex.props(styles.row, styles.rowDivider)}>
                        <span {...stylex.props(styles.label)}>Sidekick model</span>
                        <span {...stylex.props(styles.value)}>{sidekickModel.label}</span>
                        <span {...stylex.props(styles.meta)}>
                          {sidekickModel.providerLabel} · Thinking: {sidekickModel.thinkingLabel}
                        </span>
                      </div>
                    </>
                  ) : (
                    <>
                      <span {...stylex.props(styles.label)}>Models</span>
                      <span {...stylex.props(styles.meta)}>Fusion pair not reported yet.</span>
                    </>
                  )}
                </div>
              ) : (
                <div {...stylex.props(styles.row, showMode && styles.rowDivider)}>
                  <span {...stylex.props(styles.label)}>Model</span>
                  {onModelChange ? (
                    <ModelPicker value={model} modelsByProvider={modelsByProvider} providers={providers} disabled={disabled} onChange={onModelChange} />
                  ) : (
                    <span {...stylex.props(styles.value)}>{activeModel.label}</span>
                  )}
                  {onEffortChange && reasoningLevels && reasoningLevels.length > 1 ? (
                    <EffortDetents levels={reasoningLevels} effort={effort} onChange={onEffortChange} disabled={disabled} instant={skipMotion} />
                  ) : (
                    <span {...stylex.props(styles.meta)}>
                      {activeModel.providerLabel ? `${activeModel.providerLabel} · ` : ''}Thinking: {THINKING_LABELS[effort]}
                    </span>
                  )}
                </div>
              )}

              {executingModel?.isFallback ? (
                <div {...stylex.props(styles.row, styles.rowDivider)}>
                  <span {...stylex.props(styles.label)}>Fallback active</span>
                  <span {...stylex.props(styles.fallbackRow)}>
                    <Warning size={12} aria-hidden="true" />
                    <span>Running on {executingModel.label}</span>
                  </span>
                </div>
              ) : null}

              {fast ? (
                <div {...stylex.props(styles.row, styles.rowDivider)}>
                  <span {...stylex.props(styles.label)}>Service tier</span>
                  <span {...stylex.props(styles.fastRow)}>
                    <Lightning size={12} aria-hidden="true" />
                    <span>Fast</span>
                  </span>
                </div>
              ) : null}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}

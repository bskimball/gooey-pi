import { CheckboxInput } from '@astryxdesign/core/CheckboxInput'
import * as stylex from '@stylexjs/stylex'
import { styles as settingsStyles } from 'apex-ui/styles/settings.stylex'
import { useId, type ReactNode } from 'react'
import { SettingsToggle } from '../../apps/desktop/src/pages/settings/SettingsToggle'
import { ApexButton } from '../../packages/ui/src/ui'

/**
 * Button + switch kits for the Controls design exploration. Each option is one control language:
 * the switch borrows its fills and edges from the same option's buttons. `current` renders the
 * real ApexButton / CheckboxInput / SettingsToggle so the baseline cannot drift from production.
 */
export const options = [
  { id: 'current', label: 'Current', name: 'Apex Wash', note: 'Diagonal --gradient-apex, 1.5px canvas halo, solid lavender primary. Settings use a square checkbox.' },
  { id: 'sheen', label: 'Option 1', name: 'Soft Sheen', note: 'Top-down apex wash and a lit top edge instead of the diagonal and halo. Recessed pill switch, lifted thumb.' },
  { id: 'flat', label: 'Option 2', name: 'Matte Flat', note: 'No gradients, no shadows. Tonal fill steps and crisp 1px edges. Solid accent switch with an inked thumb.' },
  { id: 'hairline', label: 'Option 3', name: 'Tinted Hairline', note: 'Translucent fills, whisper borders, accent-tinted primary. Slim precision switch sized for dense toolbars.' },
  { id: 'bevel', label: 'Option 4', name: 'Tactile Bevel', note: 'Lit top edge, 3% vertical luminance step, soft drop. Sculpted thumb with a longer, smooth settle.' },
] as const
export type OptionId = (typeof options)[number]['id']
type KitId = Exclude<OptionId, 'current'>
export type Variant = 'primary' | 'secondary' | 'quiet' | 'danger'

/** Theme-dependent light/shadow alphas. Apex tokens carry color; these carry material. */
export const tone = stylex.create({
  light: {
    '--cx-hi': 'rgba(255, 255, 255, .8)',
    '--cx-drop': 'rgba(15, 32, 60, .16)',
    '--cx-recess': 'rgba(15, 32, 60, .16)',
    '--cx-step-top': 'rgba(255, 255, 255, .6)',
    '--cx-step-bottom': 'rgba(15, 32, 60, .035)',
    '--cx-raised': 'var(--surface-raised)',
    '--cx-edge': '#9aabc0',
    '--cx-thumb': '#ffffff',
  },
  dark: {
    '--cx-hi': 'rgba(255, 255, 255, .075)',
    '--cx-drop': 'rgba(0, 0, 0, .5)',
    '--cx-recess': 'rgba(0, 0, 0, .55)',
    '--cx-step-top': 'rgba(255, 255, 255, .04)',
    '--cx-step-bottom': 'rgba(0, 0, 0, .14)',
    '--cx-raised': 'var(--surface-selected)',
    '--cx-edge': '#1f283b',
    '--cx-thumb': '#eef2f8',
  },
})

const base = stylex.create({
  button: {
    appearance: 'none',
    fontFamily: 'inherit',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 30,
    margin: 0,
    paddingBlock: 0,
    paddingInline: 12,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'transparent',
    borderRadius: 'var(--radius-md)',
    color: 'var(--text)',
    fontSize: 'var(--fs-body)',
    fontWeight: 550,
    lineHeight: 1,
    whiteSpace: 'nowrap',
    userSelect: 'none',
    cursor: { default: 'pointer', ':disabled': 'not-allowed' },
    opacity: { default: 1, ':disabled': 0.45 },
    outline: { default: 'none', ':focus-visible': '2px solid var(--focus)' },
    outlineOffset: 2,
    transform: { default: null, ':active:not(:disabled)': 'scale(0.98)' },
    transitionProperty: 'background-color, border-color, box-shadow, color, transform',
    transitionDuration: { default: '120ms', '@media (prefers-reduced-motion: reduce)': '0ms' },
    transitionTimingFunction: 'var(--ease-out)',
  },
  track: {
    appearance: 'none',
    position: 'relative',
    flexShrink: 0,
    margin: 0,
    padding: 0,
    borderWidth: 1,
    borderStyle: 'solid',
    borderRadius: 999,
    cursor: { default: 'pointer', ':disabled': 'not-allowed' },
    opacity: { default: 1, ':disabled': 0.45 },
    outline: { default: 'none', ':focus-visible': '2px solid var(--focus)' },
    outlineOffset: 2,
    transitionProperty: 'background-color, border-color, box-shadow',
    transitionDuration: { default: '160ms', '@media (prefers-reduced-motion: reduce)': '0ms' },
    transitionTimingFunction: 'var(--ease-out)',
  },
  thumb: {
    position: 'absolute',
    top: '50%',
    borderRadius: 999,
    pointerEvents: 'none',
    transitionProperty: 'transform, background-color, box-shadow',
    transitionDuration: { default: '180ms', '@media (prefers-reduced-motion: reduce)': '0ms' },
    transitionTimingFunction: 'var(--ease-out)',
  },
})

// Option 1 — Soft Sheen: light falls from the top; the apex hue stays as a whisper, not a diagonal.
const sheen = stylex.create({
  shape: {},
  compact: { minHeight: 26, paddingInline: 9, gap: 5, borderRadius: 'var(--radius-sm)', fontSize: 'var(--fs-ui)' },
  secondary: {
    backgroundColor: { default: 'var(--surface-hover)', ':hover:not(:disabled)': 'var(--surface-selected)' },
    backgroundImage: 'linear-gradient(180deg, color-mix(in srgb, var(--apex) 10%, transparent), transparent 88%)',
    borderColor: { default: 'color-mix(in srgb, var(--apex) 20%, var(--border-strong))', ':hover:not(:disabled)': 'var(--border-apex)' },
    boxShadow: 'inset 0 1px 0 var(--cx-hi)',
  },
  secondaryHover: { backgroundColor: 'var(--surface-selected)', borderColor: 'var(--border-apex)' },
  primary: {
    color: 'var(--primary-ink)',
    backgroundColor: { default: 'var(--interaction-accent)', ':hover:not(:disabled)': 'color-mix(in srgb, var(--interaction-accent) 90%, var(--text))' },
    backgroundImage: 'linear-gradient(180deg, rgba(255, 255, 255, .16), rgba(255, 255, 255, 0))',
    borderColor: 'color-mix(in srgb, var(--interaction-accent) 84%, #000)',
    boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, .2), 0 1px 2px var(--cx-drop)',
    fontWeight: 600,
  },
  primaryHover: { backgroundColor: 'color-mix(in srgb, var(--interaction-accent) 90%, var(--text))' },
  quiet: {
    borderColor: 'transparent',
    color: { default: 'var(--text-secondary)', ':hover:not(:disabled)': 'var(--text)' },
    backgroundColor: { default: 'transparent', ':hover:not(:disabled)': 'var(--surface-hover)' },
  },
  danger: {
    color: 'var(--canvas)',
    backgroundColor: { default: 'var(--danger)', ':hover:not(:disabled)': 'color-mix(in srgb, var(--danger) 90%, var(--text))' },
    backgroundImage: 'linear-gradient(180deg, rgba(255, 255, 255, .14), rgba(255, 255, 255, 0))',
    borderColor: 'color-mix(in srgb, var(--danger) 84%, #000)',
    boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, .18), 0 1px 2px var(--cx-drop)',
    fontWeight: 600,
  },
  track: {
    width: 36,
    height: 20,
    backgroundColor: 'color-mix(in srgb, var(--text) 9%, var(--surface))',
    borderColor: { default: 'var(--border)', ':hover:not(:disabled)': 'var(--border-strong)' },
    boxShadow: 'inset 0 1px 2px var(--cx-recess)',
  },
  trackOn: {
    backgroundColor: 'var(--interaction-accent)',
    backgroundImage: 'linear-gradient(180deg, rgba(255, 255, 255, .14), rgba(255, 255, 255, 0))',
    borderColor: 'color-mix(in srgb, var(--interaction-accent) 84%, #000)',
    boxShadow: 'inset 0 1px 2px rgba(0, 0, 0, .18)',
  },
  thumb: {
    left: 1,
    width: 16,
    height: 16,
    backgroundColor: 'var(--cx-thumb)',
    backgroundImage: 'linear-gradient(180deg, #ffffff, color-mix(in srgb, var(--cx-thumb) 90%, #94a3b8))',
    boxShadow: '0 1px 2px var(--cx-drop), 0 0 0 .5px rgba(15, 23, 42, .12)',
    transform: 'translate(0, -50%)',
  },
  thumbOn: { transform: 'translate(16px, -50%)' },
})

// Option 2 — Matte Flat: depth only from fill steps; every edge is a 1px line.
const flat = stylex.create({
  shape: { borderRadius: 'var(--radius-sm)' },
  compact: { minHeight: 26, paddingInline: 9, gap: 5, fontSize: 'var(--fs-ui)' },
  secondary: {
    backgroundColor: {
      default: 'var(--surface-hover)',
      ':hover:not(:disabled)': 'var(--surface-selected)',
      ':active:not(:disabled)': 'color-mix(in srgb, var(--surface-selected) 88%, var(--text))',
    },
    borderColor: 'var(--border-strong)',
  },
  secondaryHover: { backgroundColor: 'var(--surface-selected)' },
  primary: {
    color: 'var(--primary-ink)',
    backgroundColor: { default: 'var(--interaction-accent)', ':hover:not(:disabled)': 'color-mix(in srgb, var(--interaction-accent) 88%, var(--text))' },
    borderColor: 'transparent',
    fontWeight: 600,
  },
  primaryHover: { backgroundColor: 'color-mix(in srgb, var(--interaction-accent) 88%, var(--text))' },
  quiet: {
    borderColor: 'transparent',
    color: { default: 'var(--text-secondary)', ':hover:not(:disabled)': 'var(--text)' },
    backgroundColor: { default: 'transparent', ':hover:not(:disabled)': 'var(--surface-hover)' },
  },
  danger: {
    color: 'var(--canvas)',
    backgroundColor: { default: 'var(--danger)', ':hover:not(:disabled)': 'color-mix(in srgb, var(--danger) 88%, var(--text))' },
    borderColor: 'transparent',
    fontWeight: 600,
  },
  track: {
    width: 34,
    height: 20,
    backgroundColor: 'var(--surface-selected)',
    borderColor: { default: 'var(--border-strong)', ':hover:not(:disabled)': 'var(--text-tertiary)' },
  },
  trackOn: { backgroundColor: 'var(--interaction-accent)', borderColor: 'var(--interaction-accent)' },
  thumb: { left: 2, width: 14, height: 14, backgroundColor: 'var(--text-tertiary)', transform: 'translate(0, -50%)' },
  thumbOn: { backgroundColor: 'var(--primary-ink)', transform: 'translate(14px, -50%)' },
})

// Option 3 — Tinted Hairline: translucent so controls sit on any surface; color only where it means something.
const hairline = stylex.create({
  shape: { minHeight: 28, paddingInline: 11, borderRadius: 'var(--radius-sm)', fontSize: 'var(--fs-ui)', fontWeight: 500 },
  compact: { minHeight: 24, paddingInline: 8, gap: 5, fontSize: 'var(--fs-meta)' },
  secondary: {
    backgroundColor: { default: 'color-mix(in srgb, var(--text) 3%, transparent)', ':hover:not(:disabled)': 'color-mix(in srgb, var(--text) 7%, transparent)' },
    borderColor: { default: 'color-mix(in srgb, var(--text) 13%, transparent)', ':hover:not(:disabled)': 'color-mix(in srgb, var(--text) 22%, transparent)' },
  },
  secondaryHover: { backgroundColor: 'color-mix(in srgb, var(--text) 7%, transparent)', borderColor: 'color-mix(in srgb, var(--text) 22%, transparent)' },
  primary: {
    color: 'color-mix(in srgb, var(--interaction-accent) 82%, var(--text))',
    backgroundColor: { default: 'color-mix(in srgb, var(--interaction-accent) 15%, transparent)', ':hover:not(:disabled)': 'color-mix(in srgb, var(--interaction-accent) 24%, transparent)' },
    borderColor: { default: 'color-mix(in srgb, var(--interaction-accent) 42%, transparent)', ':hover:not(:disabled)': 'color-mix(in srgb, var(--interaction-accent) 66%, transparent)' },
    fontWeight: 600,
  },
  primaryHover: { backgroundColor: 'color-mix(in srgb, var(--interaction-accent) 24%, transparent)', borderColor: 'color-mix(in srgb, var(--interaction-accent) 66%, transparent)' },
  quiet: {
    borderColor: 'transparent',
    color: { default: 'var(--text-tertiary)', ':hover:not(:disabled)': 'var(--text)' },
    backgroundColor: { default: 'transparent', ':hover:not(:disabled)': 'color-mix(in srgb, var(--text) 6%, transparent)' },
  },
  danger: {
    color: 'var(--danger)',
    backgroundColor: { default: 'color-mix(in srgb, var(--danger) 10%, transparent)', ':hover:not(:disabled)': 'color-mix(in srgb, var(--danger) 17%, transparent)' },
    borderColor: 'color-mix(in srgb, var(--danger) 40%, transparent)',
    fontWeight: 600,
  },
  track: {
    width: 28,
    height: 16,
    backgroundColor: 'transparent',
    borderColor: { default: 'color-mix(in srgb, var(--text) 24%, transparent)', ':hover:not(:disabled)': 'color-mix(in srgb, var(--text) 40%, transparent)' },
  },
  trackOn: { backgroundColor: 'color-mix(in srgb, var(--interaction-accent) 22%, transparent)', borderColor: 'color-mix(in srgb, var(--interaction-accent) 72%, transparent)' },
  thumb: { left: 2, width: 10, height: 10, backgroundColor: 'var(--text-tertiary)', transform: 'translate(0, -50%)' },
  thumbOn: { backgroundColor: 'var(--interaction-accent)', transform: 'translate(12px, -50%)' },
})

// Option 4 — Tactile Bevel: native desktop material. Lit top edge, faint bottom shade, presses in.
const bevel = stylex.create({
  shape: { borderRadius: 7 },
  compact: { minHeight: 26, paddingInline: 9, gap: 5, borderRadius: 'var(--radius-sm)', fontSize: 'var(--fs-ui)' },
  secondary: {
    // A neutral raised key: one step brighter than the surface, darker bottom edge like a native push button.
    backgroundColor: { default: 'var(--cx-raised)', ':hover:not(:disabled)': 'color-mix(in srgb, var(--cx-raised) 94%, var(--text))' },
    backgroundImage: {
      default: 'linear-gradient(180deg, var(--cx-step-top), var(--cx-step-bottom))',
      ':active:not(:disabled)': 'linear-gradient(180deg, var(--cx-step-bottom), var(--cx-step-bottom))',
    },
    borderColor: 'var(--border-strong)',
    borderBottomColor: 'var(--cx-edge)',
    boxShadow: { default: 'inset 0 1px 0 var(--cx-hi), 0 1px 1.5px var(--cx-drop)', ':active:not(:disabled)': 'inset 0 1px 2px var(--cx-recess)' },
  },
  secondaryHover: { backgroundColor: 'color-mix(in srgb, var(--cx-raised) 94%, var(--text))' },
  primary: {
    color: 'var(--primary-ink)',
    backgroundColor: { default: 'var(--interaction-accent)', ':hover:not(:disabled)': 'color-mix(in srgb, var(--interaction-accent) 90%, var(--text))' },
    backgroundImage: 'linear-gradient(180deg, rgba(255, 255, 255, .12), rgba(0, 0, 0, .06))',
    borderColor: 'color-mix(in srgb, var(--interaction-accent) 76%, #000)',
    boxShadow: { default: 'inset 0 1px 0 rgba(255, 255, 255, .24), 0 1px 2px var(--cx-drop)', ':active:not(:disabled)': 'inset 0 1px 2px rgba(0, 0, 0, .25)' },
    fontWeight: 600,
  },
  primaryHover: { backgroundColor: 'color-mix(in srgb, var(--interaction-accent) 90%, var(--text))' },
  quiet: {
    borderColor: 'transparent',
    color: { default: 'var(--text-secondary)', ':hover:not(:disabled)': 'var(--text)' },
    backgroundColor: { default: 'transparent', ':hover:not(:disabled)': 'var(--surface-hover)' },
    boxShadow: { default: 'none', ':hover:not(:disabled)': 'inset 0 1px 0 var(--cx-hi)' },
  },
  danger: {
    color: 'var(--canvas)',
    backgroundColor: { default: 'var(--danger)', ':hover:not(:disabled)': 'color-mix(in srgb, var(--danger) 90%, var(--text))' },
    backgroundImage: 'linear-gradient(180deg, rgba(255, 255, 255, .12), rgba(0, 0, 0, .06))',
    borderColor: 'color-mix(in srgb, var(--danger) 76%, #000)',
    boxShadow: { default: 'inset 0 1px 0 rgba(255, 255, 255, .22), 0 1px 2px var(--cx-drop)', ':active:not(:disabled)': 'inset 0 1px 2px rgba(0, 0, 0, .25)' },
    fontWeight: 600,
  },
  track: {
    width: 38,
    height: 22,
    backgroundColor: 'color-mix(in srgb, var(--text) 12%, var(--surface))',
    borderColor: 'var(--border-strong)',
    boxShadow: 'inset 0 1px 2px var(--cx-recess), 0 1px 0 var(--cx-hi)',
  },
  trackOn: {
    backgroundColor: 'var(--interaction-accent)',
    borderColor: 'color-mix(in srgb, var(--interaction-accent) 76%, #000)',
    boxShadow: 'inset 0 1px 2px rgba(0, 0, 0, .24), 0 1px 0 var(--cx-hi)',
  },
  thumb: {
    left: 1,
    width: 18,
    height: 18,
    backgroundColor: 'var(--cx-thumb)',
    backgroundImage: 'linear-gradient(180deg, #ffffff, color-mix(in srgb, var(--cx-thumb) 86%, #94a3b8))',
    boxShadow: '0 1px 1px var(--cx-drop), 0 2px 5px var(--cx-drop), inset 0 0 0 .5px rgba(15, 23, 42, .1)',
    transform: 'translate(0, -50%)',
    // A drawer-style curve: fast departure, long settle, no overshoot.
    transitionDuration: { default: '260ms', '@media (prefers-reduced-motion: reduce)': '0ms' },
    transitionTimingFunction: 'var(--ease-drawer)',
  },
  thumbOn: { transform: 'translate(16px, -50%)' },
})

const kits = { sheen, flat, hairline, bevel } satisfies Record<KitId, unknown>

const current = stylex.create({
  // Static copy of the workbench :hover values so screenshots show the state without a pointer.
  secondaryHover: { backgroundColor: 'var(--surface-selected)', boxShadow: 'var(--shadow-control-hover)' },
  checkbox: { flex: '0 0 auto' },
})

interface ButtonProps {
  option: OptionId
  variant?: Variant
  compact?: boolean
  hover?: boolean
  disabled?: boolean
  icon?: ReactNode
  label?: string
  children?: ReactNode
  onClick?: () => void
}

export function OptionButton({ option, variant = 'secondary', compact = false, hover = false, disabled, icon, label, children, onClick }: ButtonProps) {
  if (option === 'current') {
    // The desktop primary fill lives in control-overrides.css (apex-overrides layer), above StyleX,
    // so only an inline declaration can pin its hover color for a static screenshot.
    const primaryHover = hover && variant === 'primary' ? { background: 'color-mix(in srgb, var(--interaction-accent) 90%, var(--text))' } : undefined
    return (
      <ApexButton
        variant={variant}
        compact={compact}
        disabled={disabled}
        icon={icon}
        aria-label={label}
        onClick={onClick}
        style={primaryHover}
        xstyle={hover && variant === 'secondary' ? current.secondaryHover : undefined}
      >
        {children}
      </ApexButton>
    )
  }
  const kit = kits[option]
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={label}
      onClick={onClick}
      {...stylex.props(base.button, kit.shape, compact && kit.compact, kit[variant], hover && variant === 'secondary' && kit.secondaryHover, hover && variant === 'primary' && kit.primaryHover)}
    >
      {icon}
      {children}
    </button>
  )
}

interface SwitchProps {
  option: OptionId
  checked: boolean
  onChange?: (next: boolean) => void
  disabled?: boolean
  label: string
  labelledBy?: string
  describedBy?: string
}

export function OptionSwitch({ option, checked, onChange, disabled, label, labelledBy, describedBy }: SwitchProps) {
  if (option === 'current') {
    return <CheckboxInput label={label} isLabelHidden value={checked} isDisabled={disabled} onChange={(next) => onChange?.(next)} xstyle={current.checkbox} />
  }
  const kit = kits[option]
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={labelledBy ? undefined : label}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => onChange?.(!checked)}
      {...stylex.props(base.track, kit.track, checked && kit.trackOn)}
    >
      <span {...stylex.props(base.thumb, kit.thumb, checked && kit.thumbOn)} />
    </button>
  )
}

const row = stylex.create({
  text: { minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 },
  label: { fontSize: 'var(--fs-ui)', fontWeight: 550, color: 'var(--text)' },
  description: { fontSize: 'var(--fs-meta)', lineHeight: 1.5, color: 'var(--text-secondary)', overflowWrap: 'anywhere' },
})

interface SettingRowProps {
  option: OptionId
  label: string
  description?: string
  checked: boolean
  onChange: (next: boolean) => void
  disabled?: boolean
}

/** One settings row. `current` is the production SettingsToggle; options mirror its row geometry. */
export function SettingRow({ option, label, description, checked, onChange, disabled }: SettingRowProps) {
  const id = useId()
  if (option === 'current' && !disabled) return <SettingsToggle checked={checked} onChange={onChange} label={label} description={description} />
  return (
    <div {...stylex.props(settingsStyles.settingsRow)}>
      <span {...stylex.props(row.text)}>
        <strong id={`${id}-label`} {...stylex.props(row.label)}>
          {label}
        </strong>
        {description ? (
          <small id={`${id}-description`} {...stylex.props(row.description)}>
            {description}
          </small>
        ) : null}
      </span>
      <OptionSwitch option={option} checked={checked} onChange={onChange} disabled={disabled} label={label} labelledBy={`${id}-label`} describedBy={description ? `${id}-description` : undefined} />
    </div>
  )
}

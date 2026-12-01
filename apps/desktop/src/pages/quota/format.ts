import type { QuotaPaceStatus, QuotaWindow } from '@/types/api'

export const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 })
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })
const usd = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 4 })
export const money = (value: number) => usd.format(value)
export const pct = (value: number | null) => (value === null ? '—' : `${number.format(value)}%`)
export const delta = (value: number | null) => (value === null ? '—' : `${value > 0 ? '+' : ''}${number.format(value)} pp`)
export const clamp = (value: number) => Math.min(100, Math.max(0, value))

export function countdown(reset: number | null, now: number) {
  if (reset === null) return 'Unknown'
  const mins = Math.ceil((reset - now) / 60000)
  if (mins <= 0) return 'Reset due'
  const hours = Math.floor(mins / 60)
  if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h`
  return hours ? `${hours}h ${mins % 60}m` : `${mins}m`
}

export const paceLabel: Record<QuotaPaceStatus, string> = {
  on_track: 'On schedule',
  burning_fast: 'Burning fast',
  under_pace: 'Spare headroom',
  exhausted: 'At limit',
  unknown: 'Pace unknown',
}
export const paceColor: Record<QuotaPaceStatus, string> = {
  on_track: 'var(--success)',
  burning_fast: 'var(--warning)',
  under_pace: 'var(--apex)',
  exhausted: 'var(--danger)',
  unknown: 'var(--text-tertiary)',
}

export function providerColor(id: string) {
  switch (id) {
    case 'openai':
      return 'var(--success)'
    case 'anthropic':
      return 'var(--warning)'
    case 'meta':
      return 'var(--apex)'
    case 'google':
      return 'var(--danger)'
    case 'xai':
      return 'var(--text-secondary)'
    default:
      return 'var(--text-tertiary)'
  }
}

export function weeklyFacts(window: QuotaWindow, now: number) {
  return [
    ['Used', pct(window.usedPercent)],
    ['Target', pct(window.expectedPercent)],
    ['Vs. pace', delta(window.deltaPercent)],
    ['Projected end', pct(window.projectedEndPercent)],
    ['Reset in', countdown(window.resetAtMs, now)],
  ]
}

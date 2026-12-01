import * as stylex from '@stylexjs/stylex'
import { EmptyState } from '@/components/ui'
import type { DailyLocalUsagePoint, ProviderQuotaCard, QuotaHistorySample, QuotaOverview, QuotaWindow } from '@/types/api'
import { s } from '../quota.stylex'
import { Facts } from './ProviderCard'
import { clamp, compact, money, pct, providerColor, weeklyFacts } from './format'

type InspectProps = { overview: QuotaOverview; inspected: string | null; inspect(id: string): void }
type Plottable = ProviderQuotaCard & { weeklyWindow: QuotaWindow & { expectedPercent: number } }
function canPlot(card: ProviderQuotaCard): card is Plottable {
  return card.trackingMode === 'official_quota' && card.weeklyWindow?.expectedPercent != null
}

function trajectory(card: Plottable, history: QuotaHistorySample[]) {
  const w = card.weeklyWindow
  const points: string[] = []
  if (w.resetAtMs !== null && w.windowDurationMs > 0) {
    const start = w.resetAtMs - w.windowDurationMs
    for (const sample of history) {
      const entry = sample.providers[card.id]
      if (entry?.weeklyUsedPercent == null || sample.timestampMs < start || sample.timestampMs > w.resetAtMs) continue
      // Providers that return a relative reset time can round it between probes.
      if (entry.resetAtMs !== null && Math.abs(entry.resetAtMs - w.resetAtMs) > 60_000) continue
      const x = (100 * (sample.timestampMs - start)) / w.windowDurationMs
      if (x <= w.expectedPercent) points.push(`${x},${100 - clamp(entry.weeklyUsedPercent)}`)
    }
  }
  points.push(`${clamp(w.expectedPercent)},${100 - clamp(w.usedPercent)}`)
  return points.join(' ')
}

export function PaceChart({ overview, inspected, inspect, now }: InspectProps & { now: number }) {
  const providers = overview.providers.filter(canPlot)
  const selected = providers.find((p) => p.id === inspected) ?? providers[0]
  if (!selected) return <EmptyState title="No weekly pace data yet">Refresh to check official quotas, or switch to local activity to see recorded usage.</EmptyState>
  return (
    <>
      <p {...stylex.props(s.muted)}>Quota used · Dashed line is the on-schedule target. Shading marks ±10 percentage points.</p>
      <div {...stylex.props(s.chartLayout)}>
        <div {...stylex.props(s.axis)} aria-hidden="true">
          {[100, 75, 50, 25, 0].map((n) => (
            <span key={n}>{n}%</span>
          ))}
        </div>
        <div {...stylex.props(s.plot)}>
          <svg {...stylex.props(s.svg)} viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Quota used against elapsed weekly cycle, from 0 to 100 percent">
            <polygon points="0,100 10,100 100,10 100,0 90,0 0,90" fill="var(--apex-soft)" />
            {[0, 25, 50, 75, 100].map((n) => (
              <line key={n} x1={0} y1={n} x2={100} y2={n} stroke="var(--border-subtle)" vectorEffect="non-scaling-stroke" />
            ))}
            <line x1={0} y1={100} x2={100} y2={0} stroke="var(--text-tertiary)" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />
            {providers.map((p) => (
              <polyline
                key={p.id}
                points={trajectory(p, overview.history)}
                fill="none"
                stroke={providerColor(p.id)}
                strokeWidth={selected.id === p.id ? 2.5 : 1.75}
                opacity={selected.id === p.id ? 1 : 0.65}
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </svg>
          {providers.map((p) => (
            <button
              key={p.id}
              type="button"
              {...stylex.props(s.marker)}
              style={{ left: `${clamp(p.weeklyWindow.expectedPercent)}%`, top: `${100 - clamp(p.weeklyWindow.usedPercent)}%`, color: providerColor(p.id), zIndex: selected.id === p.id ? 1 : 0 }}
              aria-label={`${p.name}: ${pct(p.weeklyWindow.usedPercent)} used, target ${pct(p.weeklyWindow.expectedPercent)}`}
              aria-pressed={selected.id === p.id}
              onFocus={() => inspect(p.id)}
              onMouseEnter={() => inspect(p.id)}
              onClick={() => inspect(p.id)}
            >
              <span {...stylex.props(s.markerDot)} style={{ backgroundColor: selected.id === p.id ? 'currentColor' : 'var(--surface-raised)' }} />
            </button>
          ))}
        </div>
        <div {...stylex.props(s.xAxis)}>
          <span>Day 1 · 0%</span>
          <span>Midweek</span>
          <span>Reset · 100%</span>
        </div>
      </div>
      <div {...stylex.props(s.legend)} aria-label="Inspect provider">
        {providers.map((p) => (
          <button
            type="button"
            key={p.id}
            {...stylex.props(s.pill, selected.id === p.id && s.chosen)}
            aria-pressed={selected.id === p.id}
            onFocus={() => inspect(p.id)}
            onMouseEnter={() => inspect(p.id)}
            onClick={() => inspect(p.id)}
          >
            <span {...stylex.props(s.dot)} style={{ backgroundColor: providerColor(p.id) }} />
            {p.name}
          </button>
        ))}
      </div>
      <div {...stylex.props(s.inspector)} aria-label={`${selected.name} pace details`}>
        <span {...stylex.props(s.label)}>
          {selected.name} · {selected.probeState === 'live' ? 'Latest reading' : 'Last known reading'}
        </span>
        <Facts items={weeklyFacts(selected.weeklyWindow, now)} />
      </div>
    </>
  )
}

function DayStack({ day, ids, max }: { day: DailyLocalUsagePoint; ids: string[]; max: number }) {
  let y = 100
  return (
    <svg {...stylex.props(s.stack)} aria-hidden="true" viewBox="0 0 1 100" preserveAspectRatio="none">
      {ids.map((id) => {
        const height = ((day.byProvider[id]?.totalTokens ?? 0) / max) * 100
        y -= height
        return height > 0 ? <rect key={id} x={0} y={y} width={1} height={height} fill={providerColor(id)} /> : null
      })}
    </svg>
  )
}

export function ActivityChart({ overview, inspected, inspect }: InspectProps) {
  const days = overview.dailyLocalUsage.slice(-7)
  const selected = days.find((day) => day.date === inspected) ?? days.at(-1)
  if (!selected) return <EmptyState title="No local activity yet">Usage appears here after a local session records a model call.</EmptyState>
  const ids = [...new Set(days.flatMap((day) => Object.keys(day.byProvider)))].sort()
  const names = new Map(overview.providers.map((p) => [p.id, p.name]))
  const maximum = Math.max(1, ...days.map((day) => day.totalTokens))
  return (
    <>
      <p {...stylex.props(s.muted)}>Tokens per day · {compact.format(Math.max(...days.map((day) => day.totalTokens)))} peak daily tokens</p>
      <div {...stylex.props(s.bars)}>
        {days.map((day) => (
          <button
            key={day.date}
            type="button"
            {...stylex.props(s.day, day.date === selected.date && s.chosen)}
            aria-label={`${day.date}: ${day.totalTokens.toLocaleString()} tokens`}
            aria-pressed={day.date === selected.date}
            onMouseEnter={() => inspect(day.date)}
            onFocus={() => inspect(day.date)}
            onClick={() => inspect(day.date)}
          >
            <DayStack day={day} ids={ids} max={maximum} />
            <span>{day.label}</span>
          </button>
        ))}
      </div>
      <div {...stylex.props(s.legend)}>
        {ids.map((id) => (
          <span key={id} {...stylex.props(s.inline, s.muted)}>
            <span {...stylex.props(s.dot)} style={{ backgroundColor: providerColor(id) }} />
            {names.get(id) ?? id}
          </span>
        ))}
      </div>
      <div {...stylex.props(s.inspector)}>
        <strong {...stylex.props(s.value)}>
          {selected.date} · {selected.totalMessages.toLocaleString()} messages
        </strong>
        {Object.keys(selected.byProvider).length ? (
          Object.entries(selected.byProvider).map(([id, usage]) => (
            <div key={id} {...stylex.props(s.header, s.muted)}>
              <span>{names.get(id) ?? id}</span>
              <span>
                {usage.messages.toLocaleString()} messages · {compact.format(usage.totalTokens)} tokens · {money(usage.estimatedCostUsd)} est.
              </span>
            </div>
          ))
        ) : (
          <p {...stylex.props(s.muted)}>No local model calls recorded on this day.</p>
        )}
      </div>
    </>
  )
}

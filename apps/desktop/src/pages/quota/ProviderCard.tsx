import { Badge } from '@astryxdesign/core/Badge'
import * as stylex from '@stylexjs/stylex'
import { motion } from 'motion/react'
import type { ReactNode } from 'react'
import { SpotlightCard } from '@/components/react-bits'
import type { ProviderQuotaCard, QuotaWindow } from '@/types/api'
import { s } from '../quota.stylex'
import { clamp, compact, countdown, delta, money, paceColor, paceLabel, pct } from './format'

const LOW_QUOTA_PERCENT = 10

export function Facts({ items }: { items: string[][] }) {
  return (
    <dl {...stylex.props(s.facts)}>
      {items.map(([label, value]) => (
        <div key={label}>
          <dt {...stylex.props(s.label)}>{label}</dt>
          <dd {...stylex.props(s.value)}>{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function Track({ window, weekly = false, instant }: { window: QuotaWindow; weekly?: boolean; instant: boolean }) {
  const remaining = clamp(window.remainingPercent)
  const low = remaining <= LOW_QUOTA_PERCENT
  const color = low ? 'var(--danger)' : 'var(--success)'
  const target = weekly && window.expectedPercent !== null ? 100 - clamp(window.expectedPercent) : null
  return (
    <div>
      <div {...stylex.props(s.header)}>
        <span {...stylex.props(s.label)}>{window.label}</span>
        <strong {...stylex.props(s.value)} style={low ? { color } : undefined}>
          {pct(remaining)} left
        </strong>
      </div>
      <div {...stylex.props(s.track, !weekly && s.smallTrack, target !== null && s.weeklyTarget)}>
        <motion.div {...stylex.props(s.fill)} style={{ backgroundColor: color }} initial={false} animate={{ scaleX: remaining / 100 }} transition={{ duration: instant ? 0 : 0.16, ease: 'easeOut' }} />
        {target !== null && (
          <>
            <span {...stylex.props(s.tick)} style={{ left: `${target}%` }} />
            <span {...stylex.props(s.target)} style={{ left: `${target}%`, transform: `translateX(-${target}%)` }}>
              Target {pct(target)} left
            </span>
          </>
        )}
      </div>
    </div>
  )
}

export function ProviderCard({ card, now, instant, children }: { card: ProviderQuotaCard; now: number; instant: boolean; children?: ReactNode }) {
  const { weeklyWindow: weekly, localUsage: usage } = card
  const official = card.trackingMode === 'official_quota'
  const pace = card.limitReached ? 'exhausted' : (weekly?.paceStatus ?? 'unknown')
  const auth = card.probeState === 'auth_expired'
  const stale = card.probeState === 'cached' || auth
  return (
    <SpotlightCard as="article" xstyle={s.card} aria-label={card.name} intensity={0.12} borderGlow={0.48} spotlightSize={260}>
      <header>
        <div {...stylex.props(s.header)}>
          <h3 {...stylex.props(s.cardTitle)}>{card.name}</h3>
          {card.planLabel && <Badge label={card.planLabel} />}
        </div>
        <div {...stylex.props(s.subtitle)}>
          {official ? (
            <>
              <span>Official quota</span>
              <span {...stylex.props(s.badge)} style={{ color: auth ? 'var(--warning)' : paceColor[pace] }}>
                <span {...stylex.props(s.dot)} style={{ backgroundColor: 'currentColor' }} />
                {auth ? 'Re-auth needed' : paceLabel[pace]}
              </span>
            </>
          ) : (
            <Badge label="Local activity · ToS-safe" />
          )}
        </div>
      </header>
      {card.id === 'meta' && card.probeState === 'live' && card.observedAtMs !== null && (
        <time {...stylex.props(s.muted)} dateTime={new Date(card.observedAtMs).toISOString()}>
          Observed {new Date(card.observedAtMs).toLocaleString()}
        </time>
      )}
      {(card.statusNote || stale || card.probeState === 'unavailable') && (
        <div {...stylex.props(s.muted, official && s.note)}>
          {card.statusNote ?? (auth ? 'Re-authenticate to update this quota.' : stale ? 'Showing cached usage.' : 'Official quota is unavailable.')}{' '}
          {stale &&
            (card.observedAtMs !== null ? <time dateTime={new Date(card.observedAtMs).toISOString()}>Observed {new Date(card.observedAtMs).toLocaleString()}.</time> : 'No observation available.')}
        </div>
      )}
      {official ? (
        <>
          {children}
          {weekly ? (
            <>
              <Track window={weekly} weekly instant={instant} />
              <Facts
                items={[
                  ['Vs. pace', delta(weekly.deltaPercent)],
                  ['Projected end', pct(weekly.projectedEndPercent)],
                  ['Auto reset in', countdown(weekly.resetAtMs, now)],
                ]}
              />
            </>
          ) : (
            <p {...stylex.props(s.muted)}>No weekly window reported.</p>
          )}
          {[...(card.shortWindow ? [card.shortWindow] : []), ...card.extraWindows].map((window, i) => (
            <div key={`${window.kind}:${window.label}:${i}`}>
              <Track window={window} instant={instant} />
              {window.resetAtMs !== null && <p {...stylex.props(s.muted)}>Auto reset in {countdown(window.resetAtMs, now)}</p>}
            </div>
          ))}
          {card.modelGates
            .filter((gate) => !gate.available)
            .map((gate) => (
              <p key={gate.modelId} {...stylex.props(s.muted)}>
                {gate.modelId} unavailable{gate.availableAtMs !== null && ` until ${new Date(gate.availableAtMs).toLocaleString()}`}
              </p>
            ))}
          <footer {...stylex.props(s.muted, s.footer)}>
            Local · 7 days: {usage.messages.toLocaleString()} messages · {compact.format(usage.totalTokens)} tokens
          </footer>
        </>
      ) : (
        <>
          <Facts
            items={[
              ['7-day messages', usage.messages.toLocaleString()],
              ['Total tokens', compact.format(usage.totalTokens)],
              ['Input', compact.format(usage.inputTokens)],
              ['Output', compact.format(usage.outputTokens)],
              ['Est. cost', money(usage.estimatedCostUsd)],
            ]}
          />
          <div {...stylex.props(s.footer)}>
            <p {...stylex.props(s.label)}>Top models this week</p>
            {usage.topModels.length ? (
              <ul {...stylex.props(s.models)}>
                {usage.topModels.map((model) => (
                  <li key={model.model} {...stylex.props(s.header, s.muted)}>
                    <span>{model.model}</span>
                    <span>{compact.format(model.totalTokens)} tokens</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p {...stylex.props(s.muted)}>No model calls recorded.</p>
            )}
          </div>
        </>
      )}
    </SpotlightCard>
  )
}

import { useEffect, useMemo, useState } from 'react'
import { Banner } from '@astryxdesign/core/Banner'
import { skipToken, useQuery } from '@tanstack/react-query'
import { useMachine } from '@xstate/react'
import * as stylex from '@stylexjs/stylex'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { styles as pages } from 'apex-ui/styles/pages.stylex'
import { useInstantMotion } from '@/components/ContentMotion'
import { CountUp } from '@/components/react-bits/CountUp'
import { ArrowsClockwise, Gauge, ShieldCheck } from '@/components/icons'
import { ApexButton, EmptyState, Segmented, SelectControl } from '@/components/ui'
import { createCatalogQueryClient } from '@/hooks/useSidebarCatalog'
import { formatRelative } from '@/lib/data'
import type { ApexApi, QuotaOverview } from '@/types/api'
import { s } from './quota.stylex'
import { createQuotaPageMachine, type Metric } from './quotaPageMachine'
import { compact, countdown, paceColor, paceLabel } from './quota/format'
import { ProviderCard } from './quota/ProviderCard'
import { ProviderResets } from './quota/ProviderResets'
import { ActivityChart, PaceChart } from './quota/WeeklyCharts'

const queryKey = ['quota', 'overview'] as const
const modes: { value: Metric; label: string }[] = [
  { value: 'quota', label: 'Weekly quota pace' },
  { value: 'activity', label: '7-day local activity' },
]

function Summary({ overview, now, instant }: { overview: QuotaOverview; now: number; instant: boolean }) {
  const official = overview.providers.filter((p) => p.trackingMode === 'official_quota')
  const next = official
    .flatMap((p) => [p.weeklyWindow, p.shortWindow, ...p.extraWindows].flatMap((w) => (w?.resetAtMs != null && w.resetAtMs > now ? [{ at: w.resetAtMs, provider: p.name, window: w.label }] : [])))
    .sort((a, b) => a.at - b.at)[0]
  const stats = [
    {
      label: 'Weekly schedule',
      value: (
        <>
          <span {...stylex.props(s.dot)} style={{ backgroundColor: paceColor[overview.overallPaceStatus] }} />
          {paceLabel[overview.overallPaceStatus]}
        </>
      ),
      detail: 'Across official quotas',
    },
    { label: 'Next automatic reset', value: next ? countdown(next.at, now) : 'Unknown', detail: next ? `${next.provider} · ${next.window}` : 'No upcoming reset reported' },
    {
      label: '7-day local activity',
      value: <CountUp value={overview.totals7d.totalTokens} format={(n) => `${compact.format(Math.round(n))} tokens`} instant={instant} />,
      detail: <CountUp value={overview.totals7d.messages} format={(n) => `${Math.round(n).toLocaleString()} messages`} instant={instant} />,
    },
    { label: 'Providers tracked', value: `${official.length} official · ${overview.providers.length - official.length} local`, detail: `${overview.totals7d.activeProviders} active this week` },
  ]
  return (
    <dl {...stylex.props(s.summary)} aria-label="Weekly overview">
      {stats.map((stat) => (
        <div key={stat.label}>
          <dt {...stylex.props(s.label)}>{stat.label}</dt>
          <dd {...stylex.props(s.stat)}>{stat.value}</dd>
          <dd {...stylex.props(s.muted)}>{stat.detail}</dd>
        </div>
      ))}
    </dl>
  )
}

export function QuotaPage({ quota, onOpenExternal }: { quota: ApexApi['quota'] | null; onOpenExternal(url: string): void }) {
  const [client] = useState(createCatalogQueryClient)
  const machine = useMemo(
    () =>
      createQuotaPageMachine(quota, (snapshot) => {
        client.setQueryData<QuotaOverview>(queryKey, (cached) => (cached && cached.updatedAtMs > snapshot.updatedAtMs ? cached : snapshot))
      }),
    [quota, client],
  )
  const [state, send] = useMachine(machine)
  const query = useQuery(
    { queryKey, queryFn: quota ? () => quota.getOverview() : skipToken, enabled: Boolean(quota), networkMode: 'always', refetchOnWindowFocus: false, refetchOnReconnect: false },
    client,
  )
  useEffect(
    () =>
      quota?.onChanged((snapshot) => {
        // Do not let a pending initial IPC read overwrite a pushed snapshot.
        void client.cancelQueries({ queryKey }, { revert: false })
        client.setQueryData(queryKey, snapshot)
      }),
    [quota, client],
  )
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])
  const instantMotion = useInstantMotion()
  const reduced = useReducedMotion()
  const instant = instantMotion || Boolean(reduced)
  const { filter, inspected, metric } = state.context
  const overview = query.data
  const busy = state.matches('refreshing') || Boolean(overview?.refreshing)
  const visibleError = state.matches('error') ? state.context.error : !busy && query.isError ? query.error.message : null
  const inspect = (id: string) => send({ type: 'INSPECT', id })
  const providers = overview?.providers ?? []
  const activeFilter = providers.some((p) => p.id === filter) ? filter : 'all'
  return (
    <main {...stylex.props(pages.page, s.page)} aria-labelledby="quota-heading">
      <motion.div {...stylex.props(pages.pageContainer, s.content)} initial={instant ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: instant ? 0 : 0.14 }}>
        <header {...stylex.props(s.header)}>
          <div>
            <h1 id="quota-heading" {...stylex.props(s.title)}>
              Quota &amp; Weekly Pace
            </h1>
            <div {...stylex.props(s.subtitle)}>
              {overview && <time dateTime={new Date(overview.updatedAtMs).toISOString()}>Synced {formatRelative(overview.updatedAtMs)}</time>}
              <span {...stylex.props(s.inline)}>
                <ShieldCheck size={14} />
                Provider quotas and local activity
              </span>
            </div>
          </div>
          <ApexButton icon={<ArrowsClockwise size={14} />} disabled={!quota || busy || query.isLoading} aria-busy={busy} onClick={() => send({ type: 'REFRESH' })}>
            {busy ? 'Refreshing…' : 'Refresh'}
          </ApexButton>
        </header>
        {visibleError && <Banner status="error" role="alert" title={visibleError} />}
        {!quota ? (
          <EmptyState icon={<Gauge size={20} />} title="Desktop telemetry unavailable">
            Open Apex desktop to see provider quotas and local session usage.
          </EmptyState>
        ) : !overview ? (
          <EmptyState role="status" title={visibleError ? 'No quota overview available' : 'Loading quota overview…'}>
            {visibleError ? 'Use Refresh to try again.' : 'Reading provider quotas and local activity.'}
          </EmptyState>
        ) : (
          <>
            <Summary overview={overview} now={now} instant={instant} />
            <section {...stylex.props(s.section)} aria-labelledby="weekly-chart">
              <div {...stylex.props(s.header)}>
                <h2 id="weekly-chart" {...stylex.props(s.h2)}>
                  Weekly trend
                </h2>
                <Segmented value={metric} options={modes} label="Chart metric" onChange={(value) => send({ type: 'METRIC', metric: value })} />
              </div>
              <div {...stylex.props(s.graph)}>
                <AnimatePresence initial={false} mode="wait">
                  <motion.div
                    key={metric}
                    initial={instant ? false : { opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={instant ? undefined : { opacity: 0 }}
                    transition={{ duration: instant ? 0 : 0.09 }}
                  >
                    {metric === 'quota' ? (
                      <PaceChart overview={overview} now={now} inspected={inspected} inspect={inspect} />
                    ) : (
                      <ActivityChart overview={overview} inspected={inspected} inspect={inspect} />
                    )}
                  </motion.div>
                </AnimatePresence>
              </div>
            </section>
            <section {...stylex.props(s.section)} aria-labelledby="provider-heading">
              <div {...stylex.props(s.header)}>
                <h2 id="provider-heading" {...stylex.props(s.h2)}>
                  Provider breakdown
                </h2>
                <SelectControl label="Provider filter" compact value={activeFilter} onChange={(event) => send({ type: 'FILTER', id: event.target.value })}>
                  <option value="all">All providers</option>
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </SelectControl>
              </div>
              {providers.length ? (
                <div {...stylex.props(s.cards)}>
                  {providers
                    .filter((p) => activeFilter === 'all' || p.id === activeFilter)
                    .map((card) => (
                      <ProviderCard key={card.id} card={card} instant={instant} now={now}>
                        <ProviderResets card={card} quota={quota} refreshing={busy} onOpenExternal={onOpenExternal} />
                      </ProviderCard>
                    ))}
                </div>
              ) : (
                <EmptyState title="No providers reported">Refresh after connecting a provider or recording a local session.</EmptyState>
              )}
            </section>
          </>
        )}
      </motion.div>
    </main>
  )
}

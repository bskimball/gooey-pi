import * as stylex from '@stylexjs/stylex'
import { AnimatePresence, motion } from 'motion/react'
import { useState } from 'react'
import { collapseMotionProps, useInstantMotion } from '@/components/ContentMotion'
import { CaretDown, Gauge } from '@/components/icons'
import { ApexButton } from '@/components/ui'
import { formatSessionCost } from '@/lib/format-cost'
import type { ApexContextUsage, SessionUsage } from '@/types/api'

const styles = stylex.create({
  panel: {
    display: 'grid',
    gap: 8,
    padding: 14,
    width: 'min(300px, calc(100vw - 16px))',
    boxSizing: 'border-box',
    borderRadius: 'var(--radius-lg)',
    backgroundColor: 'var(--surface-raised)',
    boxShadow: 'var(--shadow-popover)',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'var(--border-strong)',
    color: 'var(--text)',
    fontSize: 'var(--fs-ui)',
    fontVariantNumeric: 'tabular-nums',
    lineHeight: 1.4,
  },
  row: { display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'space-between' },
  title: { display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 },
  muted: { color: 'var(--text-secondary)' },
  track: { display: 'flex', gap: 3, height: 18, marginBlock: 4 },
  segment: { flex: 1, backgroundColor: 'var(--surface-selected)', borderRadius: 2, overflow: 'hidden' },
  fill: { height: '100%', transformOrigin: 'left', backgroundColor: 'var(--apex)' },
  warning: { backgroundColor: 'var(--warning)' },
  danger: { backgroundColor: 'var(--danger)' },
  session: { borderTopWidth: 1, borderTopStyle: 'solid', borderTopColor: 'var(--border)', paddingTop: 8, display: 'grid', gap: 6 },
  details: { display: 'grid', gap: 4 },
})

function row(label: string, value?: number | string | null) {
  return (
    <div {...stylex.props(styles.row)}>
      <span {...stylex.props(styles.muted)}>{label}</span>
      <span>{value?.toLocaleString('en-US') ?? '\u2014'}</span>
    </div>
  )
}

export function ContextMeter({ contextUsage, sessionUsage }: { contextUsage?: ApexContextUsage | null; sessionUsage?: SessionUsage | null }) {
  const instant = useInstantMotion()
  const [expanded, setExpanded] = useState(false)
  const used = contextUsage?.tokens
  const limit = contextUsage?.contextWindow
  const percent = contextUsage?.percent ?? (used != null && limit ? (used / limit) * 100 : null)
  const cost = formatSessionCost(sessionUsage ?? undefined)
  const totals = sessionUsage?.tokens
  const segments = 32
  return (
    <div {...stylex.props(styles.panel)}>
      <div {...stylex.props(styles.row)}>
        <span {...stylex.props(styles.title)}>
          <Gauge size={16} />
          Context window
        </span>
        <strong>{percent == null ? '\u2014' : `${Math.round(percent)}%`}</strong>
      </div>
      <div {...stylex.props(styles.track)} aria-hidden>
        {Array.from({ length: segments }, (_, index) => (
          <div key={index} {...stylex.props(styles.segment)}>
            <motion.div
              {...stylex.props(styles.fill, percent != null && percent >= 80 && styles.warning, percent != null && percent >= 95 && styles.danger)}
              initial={instant ? false : { scaleX: 0 }}
              animate={{ scaleX: Math.max(0, Math.min(1, ((percent ?? 0) * segments) / 100 - index)) }}
              transition={{ duration: instant ? 0 : 0.16, ease: [0.23, 1, 0.32, 1] }}
            />
          </div>
        ))}
      </div>
      {used == null ? (
        <span {...stylex.props(styles.muted)}>Context usage unavailable until the next response</span>
      ) : (
        <>
          {row('Used', used)}
          {row('Remaining', Math.max(0, (limit ?? 0) - used))}
        </>
      )}
      {row('Token limit', limit)}
      {(totals || cost) && (
        <div {...stylex.props(styles.session)}>
          {cost && row('Session cost', cost)}
          {totals && (
            <>
              <ApexButton
                compact
                variant="quiet"
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
                endIcon={
                  <motion.span animate={{ rotate: expanded ? 180 : 0 }} transition={{ duration: instant ? 0 : 0.14 }}>
                    <CaretDown size={12} />
                  </motion.span>
                }
              >
                Session tokens &middot; {totals.total.toLocaleString('en-US')}
              </ApexButton>
              <AnimatePresence initial={false}>
                {expanded && (
                  <motion.div {...stylex.props(styles.details)} {...collapseMotionProps(instant)}>
                    {row('Input', totals.input)}
                    {row('Output', totals.output)}
                    {row('Cache read', totals.cacheRead)}
                    {row('Cache write', totals.cacheWrite)}
                  </motion.div>
                )}
              </AnimatePresence>
            </>
          )}
        </div>
      )}
    </div>
  )
}

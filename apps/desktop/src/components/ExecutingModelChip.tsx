import * as stylex from '@stylexjs/stylex'
import type { RuntimeInfo } from '@/types/api'
import { Warning } from './icons'

const styles = stylex.create({
  chip: {
    maxWidth: 210,
    minWidth: 0,
    height: 26,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    paddingInline: 6,
    borderRadius: 'var(--radius-sm)',
    color: 'var(--warning)',
    backgroundColor: 'var(--warning-soft)',
    fontSize: 'var(--fs-meta)',
  },
  icon: { flexShrink: 0 },
  label: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
})

export interface ExecutingModelChipProps {
  executingModel: RuntimeInfo['executingModel']
}

export function ExecutingModelChip({ executingModel }: ExecutingModelChipProps) {
  if (!executingModel?.isFallback) return null
  return (
    <span
      className={`model-fallback-chip ${stylex.props(styles.chip).className}`}
      role="status"
      title={`Provider fallback: running on ${executingModel.label} instead of the selected model.`}
    >
      <Warning size={13} aria-hidden="true" {...stylex.props(styles.icon)} />
      <span {...stylex.props(styles.label)}>Running on {executingModel.label}</span>
    </span>
  )
}

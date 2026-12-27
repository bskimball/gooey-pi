import * as stylex from '@stylexjs/stylex'
import { styles } from 'apex-ui/styles/agents.stylex'
import type { SpecialistStatus } from '@/lib/specialist-status'
import { NativeEngineLogo, nativeEngineForSpecialist } from '../NativeEngineAvatar'
import type { PiSpecialistSummary } from './session-summary'

export function specialistTone(status: SpecialistStatus) {
  switch (status) {
    case 'running': return styles.running
    case 'waiting': return styles.waiting
    case 'done': return styles.done
    case 'error': return styles.error
    case 'stopped':
    case 'closed': return styles.inactive
  }
}

const neutralStyle = stylex.create({
  mark: { color: 'var(--text)' },
})

export function SpecialistEngineMark({
  specialist,
  glow = false,
  neutral = false,
}: {
  specialist: PiSpecialistSummary
  glow?: boolean
  neutral?: boolean
}) {
  const engine = nativeEngineForSpecialist(specialist)
  return (
    <span
      aria-hidden="true"
      data-tone={neutral ? 'neutral' : specialist.status}
      {...stylex.props(
        styles.engineMark,
        neutral ? neutralStyle.mark : specialistTone(specialist.status),
        glow && styles.engineGlow,
      )}
    >
      {engine ? <NativeEngineLogo engine={engine} size={12} /> : specialist.agent.trim().charAt(0).toUpperCase() || 'A'}
    </span>
  )
}

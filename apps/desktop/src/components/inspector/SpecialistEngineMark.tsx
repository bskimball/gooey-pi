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

export function SpecialistEngineMark({ specialist, glow = false }: { specialist: PiSpecialistSummary; glow?: boolean }) {
  const engine = nativeEngineForSpecialist(specialist)
  return (
    <span aria-hidden="true" {...stylex.props(styles.engineMark, specialistTone(specialist.status), glow && styles.engineGlow)}>
      {engine ? <NativeEngineLogo engine={engine} size={12} /> : specialist.agent.trim().charAt(0).toUpperCase() || 'A'}
    </span>
  )
}

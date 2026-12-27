import * as stylex from '@stylexjs/stylex'
import { useInstantMotion } from '@/components/ContentMotion'
import { styles } from './chief-of-staff.stylex'

/** Shown from the Activity switch until Chief of Staff is ready: chunk load, Spaces list, and runtime attach. */
export function ChiefOfStaffOpening() {
  const instant = useInstantMotion()
  return <div className={`activity-coordinator__loading ${stylex.props(styles.empty).className ?? ''}`} role="status">
    <span {...stylex.props(styles.emptyIcon)} aria-hidden="true">
      <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
        <path d="M5.8 18.4 2.5 21l.9-5A9.5 9.2 0 1 1 5.8 18.4Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
        <circle cx="8" cy="12" r="1.25" {...stylex.props(!instant && styles.typingDot)} />
        <circle cx="12" cy="12" r="1.25" {...stylex.props(!instant && styles.typingDot, styles.secondDot)} />
        <circle cx="16" cy="12" r="1.25" {...stylex.props(!instant && styles.typingDot, styles.thirdDot)} />
      </svg>
    </span>
    <p {...stylex.props(styles.emptyCopy)}>Opening Chief of Staff…</p>
  </div>
}

import * as stylex from '@stylexjs/stylex'
import { styles as responsiveStyles } from 'apex-ui/styles/responsive.stylex'
import { AnimatePresence, motion, useIsPresent, usePresenceData } from 'motion/react'
import { fadeMotionProps, useInstantMotion } from './ContentMotion'
import { ApexButton } from './ui'

const styles = stylex.create({
  dismiss: { position: 'absolute', inset: 0, width: '100%', height: '100%', borderRadius: 0, backgroundColor: 'transparent' },
})

interface ScrimProps {
  panel: 'sidebar' | 'inspector'
  onClose(): void
  instant: boolean
}

function Backdrop({ panel, onClose, instant }: ScrimProps) {
  const present = useIsPresent()
  const instantExit = usePresenceData() === true
  const placement = panel === 'sidebar' ? responsiveStyles.panelScrimSidebar : responsiveStyles.panelScrimInspector
  return (
    <motion.div
      className={`panel-scrim panel-scrim--${panel} ${stylex.props(responsiveStyles.panelScrim, placement).className ?? ''}`}
      inert={!present}
      aria-hidden={!present || undefined}
      {...fadeMotionProps(present ? instant : instantExit)}
    >
      <ApexButton variant="quiet" label="" aria-label={`Close ${panel}`} xstyle={styles.dismiss} onClick={onClose} />
    </motion.div>
  )
}

export function PanelScrim({ visible, instant, ...props }: ScrimProps & { visible: boolean }) {
  const skip = useInstantMotion() || instant
  return (
    <AnimatePresence initial={false} custom={skip}>
      {visible && <Backdrop {...props} instant={skip} />}
    </AnimatePresence>
  )
}

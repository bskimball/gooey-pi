import * as stylex from '@stylexjs/stylex'
import type { RightDockTabId } from 'apex-core/right-dock-layout'
import { styles } from 'apex-ui/styles/right-dock.stylex'
import { motion, useIsPresent, usePresenceData } from 'motion/react'
import type { ReactNode } from 'react'
import { paneMotionProps } from '../ContentMotion'
import type { Rect } from './rightDockDragMachine'

interface Props {
  tab: RightDockTabId
  paneId?: string
  rect: Rect
  focused: boolean
  selected: boolean
  visible: boolean
  instant: boolean
  detached: boolean
  children: ReactNode
  tabWindow?: ReactNode
}

// The slot and its portal share a presence lifetime. Keep the selected panel painted
// while the outer shell closes, but withdraw focus and hit testing immediately.
export function RightDockHost({ tab, paneId, rect, focused, selected, visible, instant, detached, children, tabWindow }: Props) {
  const present = useIsPresent()
  const skip = usePresenceData() === true || (present && instant)
  if (!present && skip) return null
  const interactive = visible && present
  const bounds = focused ? { top: 0, left: 0, width: '100%', height: '100%' } : rect
  return (
    <>
      {!detached && (
        <motion.div
          id={`right-dock-panel-${tab}`}
          data-right-dock-host={tab}
          data-right-dock-host-visible={interactive ? 'true' : 'false'}
          role={interactive ? 'tabpanel' : undefined}
          aria-labelledby={interactive && paneId && !focused ? `right-dock-tab-${paneId}-${tab}` : undefined}
          aria-hidden={!interactive || undefined}
          inert={!interactive}
          {...stylex.props(styles.hostItem, !interactive ? styles.hostItemHidden : focused ? styles.hostItemBrowserFocus : styles.hostItemVisible)}
          style={bounds}
          {...paneMotionProps(selected, skip, true)}
        >
          {children}
        </motion.div>
      )}
      {tabWindow}
    </>
  )
}

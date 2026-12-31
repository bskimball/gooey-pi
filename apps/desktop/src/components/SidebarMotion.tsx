import * as stylex from '@stylexjs/stylex'
import { motion, useIsPresent } from 'motion/react'
import { styles as sidebarStyles } from 'apex-ui/styles/sidebar.stylex'
import type { ReactNode } from 'react'
import { collapseMotionProps } from './ContentMotion'
import { navigateRowMenu, placeSidebarMenu } from './sidebar-navigation'

const ROW_ENTER_EASE = [0.23, 1, 0.32, 1] as const
const ROW_EXIT_EASE = [0.2, 0, 0, 1] as const
export const SIDEBAR_SELECTION_TRANSITION = { duration: 0.2, ease: [0.32, 0.72, 0, 1] } as const

export function SidebarRowMenu({ kind, label, instant, children, id }: { id: string; kind: 'project' | 'session' | 'sort'; label: string; instant: boolean; children: ReactNode }) {
  const present = useIsPresent()
  if (!present && instant) return null
  const menuStyle = kind === 'sort' ? sidebarStyles.sidebarSortMenu : kind === 'project' ? sidebarStyles.projectRowMenu : sidebarStyles.sessionRowMenu
  const menuClass = kind === 'sort' ? 'sidebar__sort-menu' : `${kind}-row__menu`
  return (
    <motion.div
      id={present ? id : undefined}
      ref={placeSidebarMenu}
      aria-hidden={!present || undefined}
      inert={!present}
      className={`${menuClass} ${stylex.props(menuStyle).className ?? ''}`}
      role={kind === 'session' ? 'group' : 'menu'}
      aria-label={label}
      onKeyDown={navigateRowMenu}
      initial={instant ? false : { opacity: 0, scale: 0.96 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={instant ? undefined : { opacity: 0, scale: 0.96, transition: { duration: 0.1, ease: ROW_EXIT_EASE } }}
      transition={instant ? { duration: 0 } : { duration: 0.14, ease: ROW_ENTER_EASE }}
    >
      {children}
    </motion.div>
  )
}

/** Open space before fading in the contents, without translating the title or its hit target. */
export function sidebarRowMotion(skipMotion: boolean, menuOpen = false) {
  if (skipMotion) return { initial: false, transition: { duration: 0 } } as const
  return {
    initial: { height: 0, opacity: 0, overflow: 'hidden' },
    animate: {
      height: 'auto', opacity: 1, overflow: menuOpen ? 'visible' : 'hidden',
      transitionEnd: { overflow: 'visible' },
    },
    exit: {
      height: 0, opacity: 0, overflow: 'hidden',
      transition: {
        opacity: { duration: 0.09, ease: [0.2, 0, 0, 1] },
        height: { duration: 0.14, delay: 0.03, ease: [0.2, 0, 0, 1] },
      },
    },
    transition: {
      layout: SIDEBAR_SELECTION_TRANSITION,
      height: { duration: 0.17, ease: ROW_ENTER_EASE },
      opacity: { duration: 0.12, delay: 0.09, ease: ROW_ENTER_EASE },
    },
  } as const
}

/** Keep exiting controls inert until their visual exit finishes. */
export function SidebarPresenceRow({ skipMotion, index, menuOpen = false, children, className }: { className?: string; skipMotion: boolean; index?: number; menuOpen?: boolean; children: ReactNode }) {
  const isPresent = useIsPresent()
  return (
    <motion.div
      className={className}
      inert={!isPresent}
      aria-hidden={!isPresent || undefined}
      layout={skipMotion || index === undefined ? false : 'position'}
      layoutDependency={index}
      {...sidebarRowMotion(skipMotion, menuOpen)}
    >
      {children}
    </motion.div>
  )
}

export function SidebarSelectionMark({ scope, instant }: { scope: string; instant: boolean }) {
  return (
    <motion.span
      aria-hidden="true"
      layoutId={scope}
      transition={{ layout: instant ? { duration: 0 } : SIDEBAR_SELECTION_TRANSITION }}
      {...stylex.props(sidebarStyles.sessionSelectionMark)}
    />
  )
}

export function ProjectSessionList({ children, instant }: { children: ReactNode; instant: boolean }) {
  const present = useIsPresent()
  return (
    <motion.div
      inert={!present}
      className={`session-list ${stylex.props(sidebarStyles.sessionList).className ?? ''}`}
      {...collapseMotionProps(instant)}
    >
      {children}
    </motion.div>
  )
}

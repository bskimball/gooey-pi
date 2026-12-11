import type {} from 'react/canary'
import { addTransitionType, startTransition, ViewTransition, type ReactElement } from 'react'

export function transitionWorkspace(change: () => void, returningToSession: boolean) {
  startTransition(() => {
    addTransitionType('workspace-navigation')
    if (returningToSession) addTransitionType('workspace-return')
    change()
  })
}

// Transition the workspace snapshot without keeping outgoing editors or browser panes interactive.
export function WorkspaceTransition({ children }: { children: ReactElement }) {
  return (
    <ViewTransition name="workspace-body" default="none" update={{ default: 'none', 'workspace-navigation': 'auto' }}>
      {children}
    </ViewTransition>
  )
}

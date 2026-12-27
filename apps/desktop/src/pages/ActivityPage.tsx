import * as stylex from '@stylexjs/stylex'
import type { ReactNode, Ref } from 'react'
import type { SessionLiveMap } from '@/app/session-live'
import { SpacesPage } from '@/components/activity/SpacesPage'
import type { ScopeAlertUnread } from '@/hooks/coordinatorAlertsMachine'
import type { ActivityControls } from '@/hooks/useActivityControls'
import type { ApexApi, HarnessId, MessageEnterAction, NativePermissionMode, ProjectRecord, PromptShortcut, SessionRecord } from '@/types/api'

export interface ActivityPageProps {
  renderInspector?(content: ReactNode): ReactNode
  contentRef?: Ref<HTMLDivElement>
  contentInert?: boolean
  bridge?: ApexApi | null
  harness?: HarnessId
  lastSelectedModel?: string
  rememberModel?(modelKey: string): void
  permissionMode?: NativePermissionMode
  onChangePermissionMode?(mode: NativePermissionMode): Promise<void> | void
  sessions: SessionRecord[]
  projects: ProjectRecord[]
  controls?: ActivityControls
  liveBySession?: SessionLiveMap
  showReasoning?: boolean
  showTools?: boolean
  messageEnterAction?: MessageEnterAction
  promptShortcuts?: readonly PromptShortcut[]
  onUpdatePromptShortcuts?(shortcuts: PromptShortcut[]): Promise<void>
  onOpenSession?(session: SessionRecord): void
  onOpenSessionReference?(sessionId: string, harness: HarnessId): void
  selectedScopeId?: string
  scopeRequestToken?: number
  onSelectedScopeChange?(scopeId: string): void
  unreadByScope?: Readonly<Record<string, ScopeAlertUnread>>
}

const styles = stylex.create({ content: { display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0 } })

export function ActivityPage(props: ActivityPageProps) {
  if (!props.bridge?.spaces) return <><div ref={props.contentRef} className={`activity-main ${stylex.props(styles.content).className ?? ''}`} inert={props.contentInert}><p>Spaces require a connection to the desktop app.</p></div>{props.renderInspector?.(<p>Spaces require a connection to the desktop app.</p>)}</>
  return <SpacesPage {...props} />
}

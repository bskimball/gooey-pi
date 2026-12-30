import { styles as responsiveLayoutStyles } from 'apex-ui/styles/responsive-layout.stylex'
import * as stylex from '@stylexjs/stylex'
import { styles as activityStyles } from 'apex-ui/styles/activity.stylex'
import { styles as workbenchStyles } from 'apex-ui/styles/workbench.stylex'
import { styles as responsiveStyles } from 'apex-ui/styles/responsive.stylex'
import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Composer } from '@/components/Composer'
import { ChatParticleBackdrop } from '@/components/react-bits'
import { useInstantMotion } from '@/components/ContentMotion'
import { HandoffCards } from '@/components/handoffs/HandoffHub'
import { Transcript } from '@/components/Transcript'
import { InteractiveChatProvider } from '@/components/InteractiveChatContext'
import { ExtensionUiModal } from '@/components/ExtensionUiModal'
import { Banner } from '@astryxdesign/core/Banner'
import { ApexButton, IconButton, Modal } from '@/components/ui'
import { isSessionRunning, isSessionWaiting } from '@/app/session-attention'
import { questionFromPendingExtensionUi, type SessionLiveMap } from '@/app/session-live'
import { useCoordinatorRuntime } from '@/hooks/useCoordinatorRuntime'
import { useProviderCatalog } from '@/hooks/useProviderCatalog'
import type { ResolvedEngineId } from '@/lib/native-engine'
import { EMPTY_GIT_STATUS } from '@/lib/workspace'
import type { ActivityControls } from '@/hooks/useActivityControls'
import type { ApexApi, HarnessId, MessageEnterAction, NativePermissionMode, PromptShortcut, SessionRecord } from '@/types/api'
import { ArrowCounterClockwise, ArrowsClockwise, ChatCircleDots, WarningCircle } from '@/components/icons'
import { ActivityQuestionCard } from './ActivityQuestionCard'
import { ChiefOfStaffOpening } from './ChiefOfStaffOpening'
import { styles as chiefStyles } from './chief-of-staff.stylex'

interface ActivityCoordinatorProps {
  bridge: ApexApi | null
  harness?: HarnessId
  lastSelectedModel?: string
  rememberModel?(modelKey: string): void
  permissionMode?: NativePermissionMode
  onChangePermissionMode?(mode: NativePermissionMode): Promise<void> | void
  controls?: ActivityControls
  sessions?: readonly SessionRecord[]
  liveBySession?: SessionLiveMap
  showReasoning?: boolean
  showTools?: boolean
  messageEnterAction?: MessageEnterAction
  projectPath?: string
  promptShortcuts?: readonly PromptShortcut[]
  onUpdatePromptShortcuts?(shortcuts: PromptShortcut[]): Promise<void>
  spaceId?: string
  projectName?: string
  embedded?: boolean
  /** Host toolbar slot for chat actions when embedded, so they sit inline instead of on their own row. */
  actionsTarget?: HTMLElement | null
  onOpenSessionReference?(sessionId: string, harness: HarnessId): void
}

const spaceStyles = stylex.create({
  root: { backgroundColor: 'transparent' },
  // Minimal single-line heading: title and scope share a row.
  header: { paddingBlock: 8, paddingInline: 16, alignItems: 'center' },
  identity: { flexDirection: 'row', alignItems: 'baseline', columnGap: 8 },
  scope: { color: 'var(--text-tertiary)', fontSize: 'var(--fs-meta)' },
  pane: { minWidth: 0, backgroundColor: 'transparent', backgroundImage: 'none' },
  // Lock bottom dock to the shared transcript rail across desktop (28px) and mobile (15px),
  // overriding responsiveLayoutStyles.conversationBottomDock (24px / 9px).
  dockRail: {
    boxSizing: 'border-box',
    paddingLeft: { default: '28px', '@media (max-width: 720px)': '15px' },
    paddingRight: { default: '28px', '@media (max-width: 720px)': '15px' },
    paddingBottom: { default: '14px', '@media (max-width: 720px)': '10px' },
  },
  headerActions: { marginLeft: 'auto' },
})

// The empty coordinator has its own prompt; Transcript renders once messages exist.
// EMPTY_GIT_STATUS prevents it from rendering any changes action.
const unreachableTranscriptAction = () => undefined

export function ActivityCoordinator({
  bridge,
  harness = 'pi',
  lastSelectedModel,
  rememberModel,
  permissionMode,
  onChangePermissionMode,
  controls,
  sessions,
  liveBySession,
  showReasoning,
  showTools,
  messageEnterAction,
  projectPath,
  promptShortcuts,
  onUpdatePromptShortcuts,
  spaceId,
  projectName,
  embedded = false,
  actionsTarget,
  onOpenSessionReference,
}: ActivityCoordinatorProps) {
  const instant = useInstantMotion()
  const native = harness === 'native'
  // Without a remembered key, wait for the catalog rather than letting the host guess the engine.
  const [catalogModel, setCatalogModel] = useState<string>()
  const model = native ? lastSelectedModel?.trim() || catalogModel : undefined
  // Leave the mode unset in App: the host restores each Chief's own policy, not the open worker's.
  const coordinator = useCoordinatorRuntime(bridge, controls?.onRecoverQuestion, spaceId, native ? { harness, model, permissionMode, waitForModel: model === undefined } : { harness })
  const { state, switchEngine } = coordinator
  const ready = state.phase === 'ready'
  const runtime = ready ? state.attachment.runtime : null
  const history = ready ? { session: state.attachment.session, messages: state.messages } : state.phase === 'opening' ? state.history : undefined
  const reportError = useCallback(
    (error: unknown) => {
      // A failed catalog lookup must not leave the Chief stuck opening. The host can restore its saved engine.
      if (native) setCatalogModel((current) => current ?? '')
      controls?.reportError?.(error)
    },
    [controls, native],
  )
  const onCrossEngineModelSwitch = useCallback((_engine: ResolvedEngineId, modelKey: string) => switchEngine(modelKey), [switchEngine])
  const provider = useProviderCatalog({
    bridge,
    harness,
    runtime,
    activeSession: ready ? state.attachment.session : undefined,
    lastSelectedModel: native ? lastSelectedModel : undefined,
    rememberModel: native ? rememberModel : undefined,
    onCrossEngineModelSwitch: native ? onCrossEngineModelSwitch : undefined,
    syncRuntime: coordinator.syncRuntime,
    reportError,
  })
  useEffect(() => {
    if (!native || !provider.catalog) return
    setCatalogModel(provider.catalog.models.find((candidate) => candidate.enabled !== false && candidate.available)?.key ?? '')
  }, [native, provider.catalog])
  const changePermissionMode = async (mode: NativePermissionMode) => {
    if (!native || !bridge || !runtime || !ready || state.disconnected) return
    const response = await bridge.agent.command(runtime.runtimeId, { type: 'set_permission_mode', mode })
    if (response.success === false) throw new Error(typeof response.error === 'string' ? response.error : 'Could not update permission mode.')
    await coordinator.syncRuntime(runtime.runtimeId)
    await onChangePermissionMode?.(mode)
  }
  const [showQuestionModal, setShowQuestionModal] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const livePending = runtime ? controls?.pendingByRuntime?.get(runtime.runtimeId) : undefined
  const pending = livePending ?? coordinator.pending
  const respond = livePending && controls?.onRespondQuestion ? controls.onRespondQuestion : coordinator.respond
  const busy = Boolean(runtime?.isStreaming || runtime?.isCompacting)
  const [confirmClear, setConfirmClear] = useState(false)
  const canClear = ready && state.messages.length > 0 && !busy && !coordinator.clearing
  const clearButton =
    ready && state.messages.length > 0 ? (
      <IconButton size="small" label={busy ? 'Stop the current run before clearing' : 'Clear chat'} disabled={!canClear} onClick={() => setConfirmClear(true)}>
        <ArrowCounterClockwise size={14} />
      </IconButton>
    ) : null

  const eligible = useMemo(() => (sessions ?? []).filter((session) => session.role !== 'coordinator' && !session.archived && session.depth === 0), [sessions])
  const starterChips = useMemo(() => {
    let runningCount = 0
    let waitingCount = 0
    for (const session of eligible) {
      const live = liveBySession?.[session.filePath]
      if (isSessionRunning(session, live)) runningCount += 1
      else if (isSessionWaiting(session) || Boolean(live?.pendingQuestion)) waitingCount += 1
    }
    const activeCount = runningCount + waitingCount
    const chips: string[] = []
    if (activeCount > 0) chips.push(`Brief me on active threads (${activeCount})`)
    if (runningCount >= 1) chips.push('Watch running sessions and alert me')
    chips.push('Check recent threads for loose ends')
    return chips.slice(0, 3)
  }, [eligible, liveBySession])

  useEffect(() => {
    if (!pending?.deadline) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [pending?.deadline])

  return (
    <section className={`activity-coordinator ${stylex.props(activityStyles.activityCoordinator, embedded && spaceStyles.root).className ?? ''}`} aria-label="Chief of Staff">
      {!embedded ? (
        <header className={`activity-peek__header ${stylex.props(activityStyles.activityPeekHeader, spaceStyles.header).className ?? ''}`}>
          <div className={`activity-peek__identity ${stylex.props(activityStyles.activityPeekIdentity, spaceStyles.identity).className ?? ''}`}>
            <h2 className={`activity-peek__title ${stylex.props(activityStyles.activityPeekTitle).className ?? ''}`}>Chief of Staff</h2>
            <span className={`activity-coordinator__scope ${stylex.props(activityStyles.activityCoordinatorScope, spaceStyles.scope).className ?? ''}`}>
              {spaceId ? `Project: ${projectName ?? 'Unknown'}` : 'All authorized projects'}
            </span>
          </div>
          {clearButton ? <div {...stylex.props(spaceStyles.headerActions)}>{clearButton}</div> : null}
        </header>
      ) : clearButton && actionsTarget ? (
        createPortal(clearButton, actionsTarget)
      ) : null}
      <AnimatePresence initial={false}>
        {confirmClear ? (
          <Modal
            key="confirm-clear-chief"
            title="Clear Chief of Staff chat?"
            onClose={() => setConfirmClear(false)}
            footer={
              <>
                <ApexButton variant="quiet" onClick={() => setConfirmClear(false)}>
                  Cancel
                </ApexButton>
                <ApexButton
                  variant="primary"
                  onClick={() => {
                    setConfirmClear(false)
                    void coordinator.clear()
                  }}
                >
                  Clear chat
                </ApexButton>
              </>
            }
          >
            <p>This starts a fresh conversation. The current one is archived, not deleted, so you can still find it under archived sessions.</p>
          </Modal>
        ) : null}
      </AnimatePresence>
      <main
        className={`conversation-pane activity-coordinator__conversation ${stylex.props(workbenchStyles.conversationPane, activityStyles.activityCoordinatorConversation, [responsiveStyles.conversationPane, responsiveLayoutStyles.conversationPane], embedded && spaceStyles.pane).className ?? ''}`}
      >
        <ChatParticleBackdrop active={Boolean(history && history.messages.length > 0)} />
        {!bridge ? (
          <div role="status" className={`activity-coordinator__empty ${stylex.props(chiefStyles.empty, chiefStyles.enter).className ?? ''}`}>
            <span {...stylex.props(chiefStyles.emptyIcon)}>
              <ChatCircleDots size={22} aria-hidden="true" />
            </span>
            <h3 {...stylex.props(chiefStyles.emptyTitle)}>Desktop app required</h3>
            <p {...stylex.props(chiefStyles.emptyCopy)}>Chief of Staff requires the desktop app.</p>
          </div>
        ) : null}
        {state.phase === 'opening' && !history ? <ChiefOfStaffOpening /> : null}
        {state.phase === 'error' ? (
          <div role="alert" className={`activity-coordinator__error ${stylex.props(chiefStyles.empty, chiefStyles.enter).className ?? ''}`}>
            <span {...stylex.props(chiefStyles.emptyIcon, chiefStyles.errorIcon)}>
              <WarningCircle size={22} aria-hidden="true" />
            </span>
            <h3 {...stylex.props(chiefStyles.emptyTitle)}>Unable to open Chief of Staff</h3>
            <p {...stylex.props(chiefStyles.emptyCopy)}>{state.error}</p>
            <div {...stylex.props(chiefStyles.emptyAction)}>
              <ApexButton icon={<ArrowsClockwise size={13} />} onClick={coordinator.reconnect}>
                Try again
              </ApexButton>
            </div>
          </div>
        ) : null}
        {ready && state.disconnected ? (
          <div {...stylex.props(chiefStyles.railRow)}>
            <div role="status" {...stylex.props(chiefStyles.noticeBar)}>
              <div {...stylex.props(chiefStyles.noticeLead)}>
                <WarningCircle size={15} aria-hidden="true" {...stylex.props(chiefStyles.noticeIcon)} />
                <p {...stylex.props(chiefStyles.noticeCopy)}>The coordinator runtime has stopped. Its conversation is saved.</p>
              </div>
              <ApexButton compact icon={<ArrowsClockwise size={12} />} onClick={coordinator.reconnect}>
                Reconnect
              </ApexButton>
            </div>
          </div>
        ) : null}
        {history ? (
          <div
            className={[
              `activity-coordinator__transcript ${history.messages.length === 0 ? 'activity-coordinator__transcript--empty' : ''}`,
              stylex.props(activityStyles.activityCoordinatorTranscript).className,
            ]
              .filter(Boolean)
              .join(' ')}
          >
            {history.messages.length === 0 ? (
              embedded ? (
                <div className={`activity-coordinator__empty ${stylex.props(chiefStyles.empty).className ?? ''}`}>
                  <span {...stylex.props(chiefStyles.emptyIcon)}>
                    <ChatCircleDots size={22} />
                  </span>
                  <h3 {...stylex.props(chiefStyles.emptyTitle, chiefStyles.enter)}>What should we move forward?</h3>
                  <p {...stylex.props(chiefStyles.emptyCopy, chiefStyles.enter)}>Plan the next step, check progress, or ask Chief of Staff to coordinate the work.</p>
                  <div {...stylex.props(chiefStyles.starterChips, chiefStyles.enter)} role="group" aria-label="Suggested actions">
                    {starterChips.map((prompt) => (
                      <ApexButton
                        key={prompt}
                        variant="quiet"
                        compact
                        xstyle={chiefStyles.starterChip}
                        disabled={!ready || state.disconnected || busy || coordinator.sending}
                        onClick={() => void coordinator.send(prompt, [])}
                      >
                        {prompt}
                      </ApexButton>
                    ))}
                  </div>
                </div>
              ) : (
                <div className={`activity-coordinator__empty ${stylex.props(activityStyles.activityCoordinatorEmpty).className ?? ''}`}>
                  Ask Chief of Staff to check progress, direct a session, or launch work in a project.
                </div>
              )
            ) : null}
            {history.messages.length > 0 ? (
              <InteractiveChatProvider sessionKey={history.session.id} disabled={!ready || state.disconnected} onSendFeedback={async (text) => coordinator.send(text, [])}>
                <Transcript
                  projectPath={projectPath}
                  promptShortcuts={promptShortcuts}
                  onUpdatePromptShortcuts={onUpdatePromptShortcuts}
                  messages={history.messages}
                  git={EMPTY_GIT_STATUS}
                  cwd={runtime?.cwd ?? history.session.projectPath}
                  harness={harness}
                  active={busy}
                  showReasoning={showReasoning}
                  showTools={showTools}
                  onOpenChanges={unreachableTranscriptAction}
                  onSuggestion={unreachableTranscriptAction}
                  onOpenSessionReference={onOpenSessionReference}
                  showPinnedChanges={false}
                  variant="chat"
                  shortName="Chief of Staff"
                />
              </InteractiveChatProvider>
            ) : null}
          </div>
        ) : null}
        <AnimatePresence initial={false}>
          {pending && pending.request.method !== 'questionnaire' ? (
            <motion.div
              key={`${pending.runtimeId}:${pending.request.id}`}
              initial={instant ? false : { opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={instant ? undefined : { opacity: 0, y: -2, transition: { duration: 0.12, ease: [0.2, 0, 0, 1] } }}
              transition={instant ? { duration: 0 } : { duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
              {...stylex.props(chiefStyles.railRow)}
            >
              <ActivityQuestionCard question={questionFromPendingExtensionUi(pending)} pendingUi={pending} now={now} onRespond={respond} onOpenModal={() => setShowQuestionModal(true)} />
            </motion.div>
          ) : null}
        </AnimatePresence>
        <AnimatePresence initial={false}>
          {showQuestionModal && pending && pending.request.method !== 'questionnaire' ? (
            <ExtensionUiModal
              key={`modal:${pending.runtimeId}:${pending.request.id}`}
              request={pending.request}
              deadline={pending.deadline}
              onRespond={(response) => {
                setShowQuestionModal(false)
                void respond(pending.runtimeId, response)
              }}
            />
          ) : null}
        </AnimatePresence>
        <div
          className={`conversation-bottom-dock ${stylex.props(workbenchStyles.conversationBottomDock, [responsiveStyles.conversationBottomDock, responsiveLayoutStyles.conversationBottomDock], spaceStyles.dockRail).className ?? ''}`}
        >
          {state.phase === 'opening' && history ? (
            <div role="status" {...stylex.props(chiefStyles.noticeBar)}>
              <p {...stylex.props(chiefStyles.noticeCopy)}>Connecting to Chief of Staff…</p>
            </div>
          ) : null}
          {pending?.request.method === 'questionnaire' ? (
            <ExtensionUiModal presentation="inline" request={pending.request} deadline={pending.deadline} onRespond={(response) => void respond(pending.runtimeId, response)} />
          ) : null}
          {!spaceId && ready && <HandoffCards sessionId={state.attachment.session.id} />}
          <Composer
            projectPath={projectPath}
            promptShortcuts={promptShortcuts}
            handoffSessionId={!spaceId && ready ? state.attachment.session.id : undefined}
            draftKey={`activity:${spaceId ?? 'global-chief'}`}
            isolatedDraft
            conversationOnly
            messageEnterAction={messageEnterAction}
            busy={busy}
            admitting={coordinator.sending}
            disabled={!ready || state.disconnected}
            model={provider.model}
            effort={provider.effort}
            modelsByProvider={provider.modelsByProvider}
            providers={provider.catalog?.providers ?? []}
            reasoningLevels={provider.reasoningLevels}
            fast={provider.fast}
            fastSupported={native && Boolean(provider.selectedModel?.fastModeSupported)}
            fastAvailable={runtime?.fastModeAvailable !== false}
            agentName="Chief of Staff"
            shortName="Chief of Staff"
            harness={harness}
            runtimeId={runtime?.runtimeId}
            permissionMode={runtime?.permissionMode ?? permissionMode ?? 'supervised'}
            onChangePermissionMode={changePermissionMode}
            sessions={eligible}
            imageInputSupported={runtime?.imageInputSupported ?? Boolean(provider.selectedModel?.input.includes('image'))}
            skills={[]}
            taskExcerpts={[]}
            onModelChange={provider.changeModel}
            onEffortChange={provider.changeEffort}
            onFastChange={provider.changeFast}
            onSend={coordinator.send}
            onStop={coordinator.stop}
          />
          {coordinator.error ? (
            <div {...stylex.props(chiefStyles.dockBanner)}>
              <Banner status="error" role="alert" title={coordinator.error} />
            </div>
          ) : null}
        </div>
      </main>
    </section>
  )
}

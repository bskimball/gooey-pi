import { styles as responsiveLayoutStyles } from 'apex-ui/styles/responsive-layout.stylex';
import { styles as transcriptStyles } from 'apex-ui/styles/transcript.stylex'
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import { styles as responsiveStyles } from 'apex-ui/styles/responsive.stylex'
import { styles as workbenchStyles } from 'apex-ui/styles/workbench.stylex'
import { styles as activityStyles } from 'apex-ui/styles/activity.stylex'
import { styles as overlaysStyles } from 'apex-ui/styles/overlays.stylex'
import { memo, useEffect, useMemo, useState, type ReactNode, type RefObject } from 'react'
import * as stylex from '@stylexjs/stylex'
import { CircleNotch } from './icons'
import type { PromptShortcut, GitStatus, HarnessId, SpecialistRosterEntry, TranscriptMessage } from '@/types/api'
import { reconcileSpecialists } from '@/lib/specialist-status'
import { ChangesCard } from './ChangesCard'
import { ErrorBoundary } from './ErrorBoundary'
import { HARNESS_SHORT_NAMES } from '@/lib/harness'
import { PiWelcomeMark } from './ui'
import apexCrest from '../../assets/icon.svg?inline'
import { ActivityMessage, AgentMessage, AssistantMessage, GoalMessage, SteerReadMarker, UserMessage } from './transcript/messages'
import { WatchBatchMessage } from './transcript/WatchBatchMessage'
import { isWatchBatchMessage, parseWatchBatchMessage } from '@/lib/watch-batch'
import { useTranscriptScroll } from './transcript/scroll'
import { createAssistantTurnCoalescer } from './transcript/grouping'
import { createSessionSummarySelector } from './inspector/session-summary'
import { SubagentContext } from './transcript/subagent-lane'
import { LatestOutput } from './transcript/LatestOutput'
import { PromptShortcutDialog } from './PromptShortcutDialog'
import { TranscriptHeader } from './TranscriptHeader'
import { TurnNavigator } from './transcript/turn-navigator'
import { TurnMinimap } from './transcript/TurnMinimap'
import { WorkspaceImageContext } from './WorkspaceImage'
import { BrowserReferenceContext } from './transcript/BrowserReferenceCards'
import type { BrowserReference } from '@/lib/browser-annotations'
import { BlurText } from './react-bits/BlurText'
import { GradualBlur } from './react-bits/GradualBlur'

const styles = stylex.create({
  hidden: { display: 'none' },
  topBlurAnchor: {
    position: 'sticky',
    top: 0,
    zIndex: 5,
    height: 0,
    marginTop: { default: -36, '@media (max-width: 720px)': -20 },
    marginBottom: { default: 36, '@media (max-width: 720px)': 20 },
    pointerEvents: 'none',
    overflow: 'visible',
  },
  threadUserTurn: {
    marginTop: 28,
    paddingTop: 18,
    borderTopWidth: 1,
    borderTopStyle: 'solid',
    borderTopColor: 'var(--border-subtle)',
  },
  chatUserTurn: {
    marginTop: 18,
  },
})

export { classifyTool, formatWorkedDuration } from './transcript/timeline'
export { tokenizeSyntax } from './transcript/syntax'

export { coalesceAssistantTurns } from './transcript/grouping'

interface TranscriptProps {
  messages: TranscriptMessage[]
  git: GitStatus
  /** Active workspace root for resolving assistant Markdown local images. */
  cwd?: string
  projectPath?: string
  promptShortcuts?: readonly PromptShortcut[]
  onUpdatePromptShortcuts?(shortcuts: PromptShortcut[]): Promise<void>
  onRevealBrowserReference?(reference: BrowserReference): void
  /** Active harness; brands the assistant marks and working copy. */
  harness?: HarnessId
  loading?: boolean
  hidden?: boolean
  active?: boolean
  showReasoning?: boolean
  showTools?: boolean
  onOpenChanges(): void
  onSuggestion(prompt: string): void
  suggestionsDisabled?: boolean
  /** Render the pinned changes card here; the app docks it beside the composer when false. */
  showPinnedChanges?: boolean
  /** Reserve room for bottom-docked changes and queued-message affordances. */
  bottomDockHasChanges?: boolean
  queuedMessageCount?: number
  /** A persistent workspace header owns turn navigation for this scroller. */
  externalScrollRef?: RefObject<HTMLDivElement | null>
  sessionActions?: ReactNode
  onOpenSessionReference?(sessionId: string, harness: HarnessId): void
  onOpenSpecialist?(id: string): void
  trackedSpecialists?: readonly SpecialistRosterEntry[]
  /** `chat` renders a conversation (prompts right, replies left) instead of a working thread. */
  variant?: 'thread' | 'chat'
  /** Name in live working labels; defaults to the harness name. */
  shortName?: string
}


export const Transcript = memo(function Transcript({ messages, trackedSpecialists, git, cwd, projectPath, promptShortcuts, onUpdatePromptShortcuts, onRevealBrowserReference, harness = 'pi', loading, hidden = false, active = false, showReasoning = true, showTools = true, onOpenChanges, onSuggestion, suggestionsDisabled, showPinnedChanges = true, bottomDockHasChanges = false, queuedMessageCount = 0, externalScrollRef, sessionActions, onOpenSessionReference, onOpenSpecialist, variant = 'thread', shortName }: TranscriptProps) {
  const workingName = shortName ?? HARNESS_SHORT_NAMES[harness]
  const [selectSummary] = useState(createSessionSummarySelector)
  const rawSpecialists = selectSummary(messages).specialists
  const specialists = useMemo(() => reconcileSpecialists(rawSpecialists, trackedSpecialists), [rawSpecialists, trackedSpecialists])
  // The first visible frame can already contain running agents from a restored session.
  const visibleTools = !loading && !hidden && showTools
  const [toolsMounted, setToolsMounted] = useState(false)
  useEffect(() => { setToolsMounted(visibleTools) }, [visibleTools])
  const subagentContext = useMemo(() => ({
    specialists, trackedSpecialists, onOpen: onOpenSpecialist, animateNewCards: visibleTools && toolsMounted,
  }), [specialists, trackedSpecialists, onOpenSpecialist, visibleTools, toolsMounted])
  const [coalesce] = useState(createAssistantTurnCoalescer)
  const groupedMessages = useMemo(() => (variant === 'chat' ? messages : coalesce(messages)), [coalesce, messages, variant])
  const { announcement, hiddenCount, isPinned, live, newOutput, scrollRef, scrollToBottom, showEarlier, updatePinnedState, visibleMessages } = useTranscriptScroll(groupedMessages, active, externalScrollRef)
  const activeAssistantId = useMemo(() => active && groupedMessages.at(-1)?.role === 'assistant' ? groupedMessages.at(-1)?.id : undefined, [active, groupedMessages])
  // Workspace changes belong to the newest settled turn; older turns cannot claim the current working tree.
  const latestSettledAssistantId = useMemo(() => {
    for (let index = groupedMessages.length - 1; index >= 0; index -= 1) {
      const message = groupedMessages[index]
      if (message.role === 'assistant' && !message.streaming && message.id !== activeAssistantId) return message.id
    }
    return undefined
  }, [activeAssistantId, groupedMessages])
  let lastUserMessageIndex = -1
  for (let index = visibleMessages.length - 1; index >= 0; index -= 1) {
    const candidate = visibleMessages[index]
    if (candidate.role === 'user' && candidate.kind !== 'steer-read-marker') {
      if (!isWatchBatchMessage(candidate)) lastUserMessageIndex = index
      break
    }
  }
  const rowOptions = useMemo(() => ({
    harness, workingName, showReasoning, showTools, variant, onOpenChanges, onOpenSessionReference,
  }), [harness, workingName, showReasoning, showTools, variant, onOpenChanges, onOpenSessionReference])
  const transcriptClasses = [
    'transcript',
    'scroll-area',
    variant === 'chat' ? 'transcript--chat' : '',
    showPinnedChanges && git.files.length ? 'has-pinned-changes' : '',
    bottomDockHasChanges ? 'has-docked-changes' : '',
    queuedMessageCount > 0 ? 'has-queued-messages' : '',
  ].filter(Boolean).join(' ')

  return <PromptShortcutDialog projectPath={projectPath} shortcuts={promptShortcuts} onUpdate={onUpdatePromptShortcuts}>
    <BrowserReferenceContext.Provider value={onRevealBrowserReference}><WorkspaceImageContext.Provider value={cwd}><SubagentContext.Provider value={subagentContext}>
    {sessionActions && !hidden ? <TranscriptHeader scrollRef={scrollRef} active={active} loading={loading}>{sessionActions}</TranscriptHeader> : null}
    <div ref={scrollRef} className={[transcriptClasses, stylex.props(
      baseStyles.scrollArea, transcriptStyles.transcript,
      queuedMessageCount > 0 && transcriptStyles.transcriptHasQueuedMessages,
      showPinnedChanges && git.files.length > 0 && transcriptStyles.transcriptHasPinnedChanges,
      hidden && styles.hidden, responsiveStyles.transcript, responsiveLayoutStyles.transcript,
    ).className].filter(Boolean).join(' ')} aria-busy={loading} onScroll={updatePinnedState}>
      <div className={`sr-only ${stylex.props(baseStyles.srOnly).className ?? ""}`} role="status" aria-live="polite">{announcement}</div>
      {!loading && !hidden && messages.length > 0 ? (
        <div {...stylex.props(styles.topBlurAnchor)} aria-hidden="true">
          <GradualBlur position="top" height={24} strength={0.85} divCount={5} opacity={0.9} />
        </div>
      ) : null}
      <div className={`transcript__inner ${stylex.props(workbenchStyles.transcriptInner, transcriptStyles.transcriptInner, responsiveStyles.transcriptInner).className ?? ""}`}>
        {loading ? <div className={`transcript-loading ${stylex.props(transcriptStyles.transcriptLoading).className ?? ""}`}><CircleNotch className={`spin ${stylex.props(activityStyles.spin, overlaysStyles.spin).className ?? ""}`} size={16} /> Loading session…</div> : null}
        {!loading && messages.length === 0 ? <div className={`session-welcome ${stylex.props(transcriptStyles.sessionWelcome).className ?? ""}`}>
          <PiWelcomeMark src={apexCrest} size={121} />
          <BlurText as="h1" text="What should we work on?" delay={35} stepDuration={0.22} blur={6} distance={8} />
          <p>{HARNESS_SHORT_NAMES[harness]} can inspect this project, edit files, run tools, and keep working across sessions.</p>
          <div className={`prompt-suggestions ${stylex.props(transcriptStyles.promptSuggestions).className ?? ""}`}>
            <button type="button" disabled={suggestionsDisabled} onClick={() => onSuggestion('Summarize this project')}>Summarize this project</button>
            <button type="button" disabled={suggestionsDisabled} onClick={() => onSuggestion('Find a useful next task')}>Find a useful next task</button>
            <button type="button" disabled={suggestionsDisabled} onClick={() => onSuggestion('Run the test suite')}>Run the test suite</button>
          </div>
        </div> : null}
        {hiddenCount > 0 ? <button type="button" className={`transcript__show-earlier ${stylex.props(transcriptStyles.transcriptShowEarlier).className ?? ""}`} onClick={() => showEarlier(hiddenCount - 1)}>Show {Math.min(250, hiddenCount)} earlier messages</button> : null}
        {visibleMessages.map((message, messageIndex) => {
          // The prompt line carries its turn's outcome, borrowed from every assistant segment
          // before the following prompt: steering and compaction can split one turn into several.
          let turnSince: string | number | undefined
          let turnRunning = false
          let turnFailed = false
          if (message.role === 'user' && message.kind !== 'steer-read-marker' && !isWatchBatchMessage(message)) {
            // The last turn can still be running between segments, e.g. during compaction.
            turnRunning = active && messageIndex === lastUserMessageIndex
            let firstSegment: TranscriptMessage | undefined
            for (let index = messageIndex + 1; index < visibleMessages.length; index += 1) {
              const candidate = visibleMessages[index]
              if (candidate.role === 'user' && candidate.kind !== 'steer-read-marker') break
              if (candidate.role !== 'assistant') continue
              firstSegment ??= candidate
              if (candidate.streaming || candidate.id === activeAssistantId) turnRunning = true
              if (candidate.errorMessage) turnFailed = true
            }
            turnSince = firstSegment?.startedAt ?? firstSegment?.timestamp ?? message.timestamp
          }
          return <TranscriptRow
            key={message.id}
            message={message}
            first={messageIndex === 0}
            options={rowOptions}
            live={Boolean(message.streaming) || message.id === activeAssistantId}
            git={message.id === latestSettledAssistantId && git.files.length ? git : undefined}
            turnSince={turnSince}
            turnRunning={turnRunning}
            turnFailed={!turnRunning && turnFailed}
          />
        })}
        <div />
      </div>
    </div>
    {!hidden && !loading ? (
      <LatestOutput
        active={active}
        turnId={visibleMessages[lastUserMessageIndex]?.id}
        showJump={!isPinned && visibleMessages.length > 0}
        newOutput={newOutput}
        latest={visibleMessages.at(-1)}
        showTools={showTools}
        onJump={scrollToBottom}
      />
    ) : null}
    {!hidden && !loading ? <TurnMinimap messages={groupedMessages} hiddenCount={hiddenCount} pinned={isPinned} live={live} scrollRef={scrollRef} onRevealOlder={showEarlier} /> : null}
    {!hidden && !loading && !sessionActions && !externalScrollRef ? <TurnNavigator scrollRef={scrollRef} active={active} /> : null}
    {!hidden && showPinnedChanges && git.files.length ? <div className={`transcript-changes-pin ${stylex.props(workbenchStyles.transcriptChangesPin, transcriptStyles.transcriptChangesPin).className ?? ""}`}><ChangesCard git={git} onOpenChanges={onOpenChanges} /></div> : null}
  </SubagentContext.Provider></WorkspaceImageContext.Provider></BrowserReferenceContext.Provider>
  </PromptShortcutDialog>
})

interface TranscriptRowProps {
  message: TranscriptMessage
  first: boolean
  options: {
    harness: HarnessId
    workingName: string
    showReasoning: boolean
    showTools: boolean
    variant: 'thread' | 'chat'
    onOpenChanges: TranscriptProps['onOpenChanges']
    onOpenSessionReference: TranscriptProps['onOpenSessionReference']
  }
  live: boolean
  git?: GitStatus
  turnSince?: string | number
  turnRunning: boolean
  turnFailed: boolean
}

const TranscriptRow = memo(function TranscriptRow({ message, first, options, live, git, turnSince, turnRunning, turnFailed }: TranscriptRowProps) {
  const { harness, workingName, showReasoning, showTools, variant, onOpenChanges, onOpenSessionReference } = options
  const watchBatch = message.kind === 'steer-read-marker' ? null : parseWatchBatchMessage(message)
  const isSubsequentUserTurn = !first && message.role === 'user' && message.kind !== 'steer-read-marker' && !watchBatch
  return <div {...stylex.props(isSubsequentUserTurn && (variant === 'chat' ? styles.chatUserTurn : styles.threadUserTurn))}>
    <ErrorBoundary fallback={<div className={`message message--render-failure ${stylex.props(transcriptStyles.message).className ?? ""}`} role="note">This message could not be displayed.</div>}>
      {message.kind === 'steer-read-marker' ? <SteerReadMarker message={message} />
        : watchBatch ? <WatchBatchMessage batch={watchBatch} onOpenSessionReference={onOpenSessionReference} />
        : message.role === 'user' ? <UserMessage message={message} variant={variant} turnSince={turnSince} turnRunning={turnRunning} turnFailed={turnFailed} onOpenSessionReference={onOpenSessionReference} />
        : message.role === 'assistant' ? <AssistantMessage live={live} message={message} harness={harness} shortName={workingName} showReasoning={showReasoning} showTools={showTools} git={git} onOpenChanges={onOpenChanges} variant={variant} />
        : message.role === 'agent' ? <AgentMessage message={message} />
        : message.role === 'goal' ? <GoalMessage message={message} />
        : message.role === 'tool' || message.role === 'system' ? <ActivityMessage message={message} harness={harness} />
        : <div className={[`message message--${message.role}`, stylex.props(transcriptStyles.message, ((message.role === "user")) && transcriptStyles.messageUser, ((message.role === "steer-read")) && transcriptStyles.messageSteerRead, ((message.role === "assistant")) && transcriptStyles.messageAssistant, ((message.role === "activity")) && transcriptStyles.messageActivity, ((message.role === "agent")) && transcriptStyles.messageAgent, ((message.role === "goal")) && transcriptStyles.messageGoal, ((message.role === "user")) && [responsiveStyles.messageUser, responsiveLayoutStyles.messageUser]).className].filter(Boolean).join(' ')}>{message.parts.map((part, partIndex) => part.type === 'text' ? <span key={partIndex}>{part.text}</span> : null)}</div>}
    </ErrorBoundary>
  </div>
})

import { styles as responsiveLayoutStyles } from 'apex-ui/styles/responsive-layout.stylex';
import { styles as transcriptStyles } from 'apex-ui/styles/transcript.stylex'
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import { styles as responsiveStyles } from 'apex-ui/styles/responsive.stylex'
import { styles as workbenchStyles } from 'apex-ui/styles/workbench.stylex'
import { styles as activityStyles } from 'apex-ui/styles/activity.stylex'
import { styles as overlaysStyles } from 'apex-ui/styles/overlays.stylex'
import { memo, useEffect, useMemo, useState, type ReactNode, type Ref, type RefObject } from 'react'
import * as stylex from '@stylexjs/stylex'
import { AnimatePresence, motion, useIsPresent, usePresenceData } from 'motion/react'
import { fadeMotionProps, paneMotionProps, popMotionProps, useInstantMotion } from './ContentMotion'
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

const styles = stylex.create({
  stage: { position: 'relative' },
  pending: { position: 'absolute', insetInline: 0, pointerEvents: 'none' },
  hidden: { display: 'none' },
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
  instantSession?: boolean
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


export const Transcript = memo(function Transcript({ instantSession = false, messages, trackedSpecialists, git, cwd, projectPath, promptShortcuts, onUpdatePromptShortcuts, onRevealBrowserReference, harness = 'pi', loading, hidden = false, active = false, showReasoning = true, showTools = true, onOpenChanges, onSuggestion, suggestionsDisabled, showPinnedChanges = true, bottomDockHasChanges = false, queuedMessageCount = 0, externalScrollRef, sessionActions, onOpenSessionReference, onOpenSpecialist, variant = 'thread', shortName }: TranscriptProps) {
  const instant = useInstantMotion() || hidden
  const skipSession = instant || instantSession
  const waiting = Boolean(loading && messages.length === 0)
  const workingName = shortName ?? HARNESS_SHORT_NAMES[harness]
  const [selectSummary] = useState(createSessionSummarySelector)
  const rawSpecialists = selectSummary(messages).specialists
  const specialists = useMemo(() => reconcileSpecialists(rawSpecialists, trackedSpecialists), [rawSpecialists, trackedSpecialists])
  // The first visible frame can already contain running agents from a restored session.
  const visible = !loading && !hidden
  const visibleTools = visible && showTools
  const [toolsMounted, setToolsMounted] = useState(false)
  useEffect(() => { setToolsMounted(visibleTools) }, [visibleTools])
  const subagentContext = useMemo(() => ({
    specialists, trackedSpecialists, onOpen: onOpenSpecialist, animateNewCards: visibleTools && toolsMounted,
  }), [specialists, trackedSpecialists, onOpenSpecialist, visibleTools, toolsMounted])
  const [coalesce] = useState(createAssistantTurnCoalescer)
  const groupedMessages = useMemo(() => (variant === 'chat' ? messages : coalesce(messages)), [coalesce, messages, variant])
  const { announcement, hiddenCount, isPinned, live, newOutput, scrollRef, scrollToBottom, showEarlier, updatePinnedState, visibleMessages } = useTranscriptScroll(groupedMessages, active, externalScrollRef)
  // Animate only appends after the previous tail. Paging backward, restoring a
  // session, and replacing a stream with its saved transcript must keep history still.
  const lastId = visible ? visibleMessages.at(-1)?.id ?? null : undefined
  const [previousTail, setPreviousTail] = useState(lastId)
  useEffect(() => { setPreviousTail(lastId) }, [lastId])
  const follow = visible && !skipSession && isPinned
  const previousIndex = follow && previousTail != null && previousTail !== lastId
    ? visibleMessages.findIndex((row) => row.id === previousTail) : -1
  const firstAppend = previousTail === null && (visibleMessages.length === 1 || (live && visibleMessages.length === 2))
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
      <AnimatePresence initial={false}>
        {waiting && (
          <motion.div key="loading" {...fadeMotionProps(skipSession)} {...stylex.props(styles.pending)}>
            <div className={`transcript-loading ${stylex.props(transcriptStyles.transcriptLoading).className ?? ""}`}>
              <CircleNotch className={`spin ${stylex.props(activityStyles.spin, overlaysStyles.spin).className ?? ""}`} size={16} /> Loading session…
            </div>
          </motion.div>
        )}
      </AnimatePresence>
      <motion.div {...paneMotionProps(!waiting, skipSession)} inert={waiting} className={`transcript__inner ${stylex.props(styles.stage, workbenchStyles.transcriptInner, transcriptStyles.transcriptInner, !loading && messages.length === 0 && transcriptStyles.transcriptInnerEmpty, responsiveStyles.transcriptInner).className ?? ""}`}>
        <AnimatePresence initial={false} mode="popLayout">
          {!loading && messages.length === 0 ? (
            <Welcome key="welcome" harness={harness} instant={instant} onSuggestion={onSuggestion} suggestionsDisabled={suggestionsDisabled} />
          ) : null}
        </AnimatePresence>
        <AnimatePresence initial={false} mode="popLayout">
          {hiddenCount > 0 && <EarlierMessages instant={instant} count={hiddenCount} showEarlier={showEarlier} />}
        </AnimatePresence>
        <AnimatePresence initial={false} presenceAffectsLayout={false} custom={follow ? lastId : undefined}>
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
              exitTo={message.id === lastId ? visibleMessages[messageIndex - 1]?.id ?? null : undefined}
              animateArrival={follow && (firstAppend || (previousIndex >= 0 && messageIndex > previousIndex))}
              options={rowOptions}
              live={Boolean(message.streaming) || message.id === activeAssistantId}
              git={message.id === latestSettledAssistantId && git.files.length ? git : undefined}
              turnSince={turnSince}
              turnRunning={turnRunning}
              turnFailed={!turnRunning && turnFailed}
            />
          })}
        </AnimatePresence>
        <div />
      </motion.div>
    </div>
    {!hidden ? (
      <LatestOutput
        active={!loading && active}
        turnId={visibleMessages[lastUserMessageIndex]?.id}
        showJump={!loading && !isPinned && visibleMessages.length > 0}
        newOutput={newOutput}
        latest={visibleMessages.at(-1)}
        showTools={showTools}
        onJump={scrollToBottom}
      />
    ) : null}
    {!hidden ? <TurnMinimap messages={loading ? [] : groupedMessages} hiddenCount={hiddenCount} pinned={isPinned} live={live} scrollRef={scrollRef} onRevealOlder={showEarlier} /> : null}
    {!hidden && !loading && !sessionActions && !externalScrollRef ? <TurnNavigator scrollRef={scrollRef} active={active} /> : null}
    {!hidden && <AnimatePresence initial={false}>
      {showPinnedChanges && git.files.length > 0 && (
        <div className={`transcript-changes-pin ${stylex.props(workbenchStyles.transcriptChangesPin, transcriptStyles.transcriptChangesPin).className ?? ""}`}>
          <ChangesCard git={git} onOpenChanges={onOpenChanges} />
        </div>
      )}
    </AnimatePresence>}
  </SubagentContext.Provider></WorkspaceImageContext.Provider></BrowserReferenceContext.Provider>
  </PromptShortcutDialog>
})

// Pop the button out of flow immediately so loading history keeps the scroll anchor.
function EarlierMessages({ instant, count, showEarlier, ref }: {
  instant: boolean
  count: number
  showEarlier(index: number): void
  ref?: Ref<HTMLButtonElement>
}) {
  const present = useIsPresent()
  return (
    <motion.button
      ref={ref}
      type="button"
      inert={!present}
      aria-hidden={!present || undefined}
      {...popMotionProps(instant)}
      className={`transcript__show-earlier ${stylex.props(transcriptStyles.transcriptShowEarlier).className ?? ''}`}
      onClick={() => showEarlier(count - 1)}
    >
      Show {Math.min(250, count)} earlier messages
    </motion.button>
  )
}

const SUGGESTIONS = ['Summarize this project', 'Find a useful next task', 'Run the test suite']

function Welcome({ harness, instant, onSuggestion, suggestionsDisabled, ref }: Pick<TranscriptProps, 'onSuggestion' | 'suggestionsDisabled'> & {
  harness: HarnessId
  instant: boolean
  ref?: Ref<HTMLDivElement>
}) {
  const present = useIsPresent()
  return (
    <motion.div
      ref={ref}
      inert={!present}
      aria-hidden={!present || undefined}
      className={`session-welcome ${stylex.props(transcriptStyles.sessionWelcome).className ?? ''}`}
      initial={instant ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={instant ? undefined : { opacity: 0, y: -8, scale: 0.98, transition: { duration: 0.13, ease: [0.2, 0, 0, 1] } }}
      transition={{ duration: instant ? 0 : 0.19, ease: [0.23, 1, 0.32, 1] }}
    >
      <PiWelcomeMark src={apexCrest} size={121} />
      <BlurText as="h1" text="What should we work on?" instant={instant} delay={26} stepDuration={0.18} blur={6} distance={8} />
      <p>{HARNESS_SHORT_NAMES[harness]} can inspect this project, edit files, run tools, and keep working across sessions.</p>
      <div className={`prompt-suggestions ${stylex.props(transcriptStyles.promptSuggestions).className ?? ''}`}>
        {SUGGESTIONS.map((prompt, index) => (
          <motion.span key={prompt} {...popMotionProps(instant, index + 2)}>
            <button type="button" disabled={suggestionsDisabled} onClick={() => onSuggestion(prompt)}>{prompt}</button>
          </motion.span>
        ))}
      </div>
    </motion.div>
  )
}

interface TranscriptRowProps {
  message: TranscriptMessage
  first: boolean
  exitTo?: string | null
  animateArrival: boolean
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

const TranscriptRow = memo(function TranscriptRow({ message, first, exitTo, animateArrival, options, live, git, turnSince, turnRunning, turnFailed }: TranscriptRowProps) {
  const { harness, workingName, showReasoning, showTools, variant, onOpenChanges, onOpenSessionReference } = options
  const watchBatch = message.kind === 'steer-read-marker' ? null : parseWatchBatchMessage(message)
  const isSubsequentUserTurn = !first && message.role === 'user' && message.kind !== 'steer-read-marker' && !watchBatch
  // Keep the host stable when a live message settles or the reader scrolls away.
  const [arrive] = useState(animateArrival)
  const present = useIsPresent()
  // Only collapse a removed tail that reveals its predecessor. History windowing
  // and replacement of temporary IDs with saved IDs must never retain a duplicate.
  const nextTail = usePresenceData()
  if (!present && (!arrive || exitTo === undefined || exitTo !== nextTail)) return null
  const Row = arrive ? motion.div : 'div'
  return <Row
    inert={!present}
    aria-hidden={!present || undefined}
    {...(arrive && {
      exit: { opacity: 0, height: 0, overflow: 'hidden' as const, transition: { duration: 0.125, ease: [0.2, 0, 0, 1] as const } },
      initial: { opacity: 0, y: message.role === 'user' ? 8 : 4 },
      animate: { opacity: 1, y: 0 },
      transition: { duration: 0.19, ease: [0.23, 1, 0.32, 1] as const },
    })}
    {...stylex.props(isSubsequentUserTurn && (variant === 'chat' ? styles.chatUserTurn : styles.threadUserTurn))}>
    <ErrorBoundary fallback={<div className={`message message--render-failure ${stylex.props(transcriptStyles.message).className ?? ""}`} role="note">This message could not be displayed.</div>}>
      {message.kind === 'steer-read-marker' ? <SteerReadMarker message={message} />
        : watchBatch ? <WatchBatchMessage batch={watchBatch} onOpenSessionReference={onOpenSessionReference} />
        : message.role === 'user' ? <UserMessage message={message} variant={variant} turnSince={turnSince} turnRunning={turnRunning} turnFailed={turnFailed} onOpenSessionReference={onOpenSessionReference} />
        : message.role === 'assistant' ? <AssistantMessage live={live} message={message} harness={harness} shortName={workingName} showReasoning={showReasoning} showTools={showTools} git={git} onOpenChanges={onOpenChanges} variant={variant} />
        : message.role === 'agent' ? <AgentMessage message={message} onOpenSessionReference={onOpenSessionReference} />
        : message.role === 'goal' ? <GoalMessage message={message} />
        : message.role === 'tool' || message.role === 'system' ? <ActivityMessage message={message} harness={harness} />
        : <div className={[`message message--${message.role}`, stylex.props(transcriptStyles.message, ((message.role === "user")) && transcriptStyles.messageUser, ((message.role === "steer-read")) && transcriptStyles.messageSteerRead, ((message.role === "assistant")) && transcriptStyles.messageAssistant, ((message.role === "activity")) && transcriptStyles.messageActivity, ((message.role === "agent")) && transcriptStyles.messageAgent, ((message.role === "goal")) && transcriptStyles.messageGoal, ((message.role === "user")) && [responsiveStyles.messageUser, responsiveLayoutStyles.messageUser]).className].filter(Boolean).join(' ')}>{message.parts.map((part, partIndex) => part.type === 'text' ? <span key={partIndex}>{part.text}</span> : null)}</div>}
    </ErrorBoundary>
  </Row>
})

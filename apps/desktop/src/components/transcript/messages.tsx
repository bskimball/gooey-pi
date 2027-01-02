import { styles as responsiveLayoutStyles } from 'apex-ui/styles/responsive-layout.stylex';
import * as stylex from '@stylexjs/stylex'
import { styles as transcriptStyles } from 'apex-ui/styles/transcript.stylex'
import { styles as responsiveStyles } from 'apex-ui/styles/responsive.stylex'
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import { AnimatePresence, motion } from 'motion/react'
import { Fragment, memo, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { CaretRight, Check, Command, Copy, Crosshair, PencilSimple, X } from '../icons'
import { Collapse, collapseMotionProps, fadeMotionProps, MorphInline, Reveal, useInstantMotion } from '../ContentMotion'
import type { GitStatus, HarnessId, MessagePart, TranscriptMessage } from '@/types/api'
import { parseAnnotationReferences, splitAnnotationBlock } from '@/lib/browser-annotations'
import { BrowserReferenceCards } from './BrowserReferenceCards'
import { splitCapabilityRouting } from '@/lib/capability-mentions'
import { splitModelRoutingNote } from '@/lib/model-mentions'
import { routedSessionReferences, splitSessionRouting, type RoutedSessionReference } from '@/lib/session-mentions'
import { splitEditorContextBlock } from '@/lib/editor-context'
import { splitVsCodeContextBlock } from '@/lib/vscode-context'
import { splitTerminalContextBlock } from '@/lib/terminal-context'
import { splitSpaceContextBlock } from '@/lib/space-context'
import { writeClipboardText } from '@/lib/clipboard'
import { boundText } from '@/lib/render-bounds'
import { HARNESS_SHORT_NAMES } from '@/lib/harness'
import { MarkdownText } from '../MarkdownText'
import { SaveShortcutContext } from '../PromptShortcutDialog'
import { ApexButton, PiMark } from '../ui'
import { InlineText } from './syntax'
import { ImageParts, imageRunAt } from './TranscriptImage'
import { isSubagentCall, isSubagentWaitCall, pairSubagentCalls } from './subagent-lane'
import { WorkingDot } from '../SidebarAttention'
import { classifyTool, formatWorkedDuration, LiveElapsed, liveTail, WorkDisclosure, WorkTimeline } from './timeline'
import { TurnReceipt, workCounts } from './turn-receipt'
import { DeliveryReceiptCard, splitDeliveryFooter, type DeliveryFooter } from './delivery-card'
import { WorkGroup } from './work-group'
import { ContextExcerpt } from '../ContextExcerpt'
import { splitTaskContext, useTaskWorkflowContext } from '@/lib/task-context'
import { useHandoffs } from '../handoffs/HandoffHub'
import { parseHandoffAgentBody, resolveAgentSender } from './agent-message-card'

const LEGACY_IMPORTED_TOOLS_SUMMARY_RE = /(?:^|\n{1,2})\[Tools used:[^\]\r\n]+\](?=\n{1,2}|$)/g

function stripLegacyImportedToolSummary(text: string): string {
  if (!text.includes('[Tools used:')) return text
  return text.replace(LEGACY_IMPORTED_TOOLS_SUMMARY_RE, '').trim()
}

function sanitizeAssistantParts(parts: MessagePart[]): MessagePart[] {
  let changed = false
  const next: MessagePart[] = []
  for (const part of parts) {
    if (part.type === 'text' && part.text.includes('[Tools used:')) {
      changed = true
      const cleaned = stripLegacyImportedToolSummary(part.text)
      if (cleaned) next.push({ ...part, text: cleaned })
    } else {
      next.push(part)
    }
  }
  return changed ? next : parts
}

const NarrativeText = memo(function NarrativeText({ source, text, streaming }: { source: string; text: string; streaming: boolean }) {
  return <ContextExcerpt source={source} text={text}><MarkdownText text={text} streaming={streaming} /></ContextExcerpt>
})

export function renderNarrative(parts: MessagePart[], keyPrefix: string, streaming = false, source = 'Assistant narrative') {
  return parts.map((part, index) => {
    if (part.type === 'text') {
      if (streaming && !part.text.trim()) return null
      return <NarrativeText key={`${keyPrefix}-${index}`} source={source} text={part.text} streaming={streaming && index === parts.length - 1} />
    }
    if (part.type === 'image') return imageRunAt(parts, index, part.partId ?? `${keyPrefix}-${index}`)
    if (part.type === 'toolResult') return <ImageParts key={`${keyPrefix}-${index}`} images={part.images} />
    return null
  })
}

/** Plan updates and subagent lanes (a failed task_wait stays a plain tool row), with their results. */
function isPinnedPart(parts: MessagePart[], index: number): boolean {
  const callIndex = parts[index].type === 'toolResult' ? index - 1 : index
  const call = parts[callIndex]
  if (call?.type !== 'toolCall' || call.title) return false
  if (call.name === 'todo_write' || classifyTool(call.name) === 'question') return true
  if (!isSubagentCall(call)) return false
  const result = parts[callIndex + 1]
  return !(isSubagentWaitCall(call) && result?.type === 'toolResult' && result.isError)
}

interface NarrativeBubbleOptions {
  message: TranscriptMessage
  shortName: string
}

const chatStyles = stylex.create({
  turn: { display: 'inline-flex', alignItems: 'center', gap: 4, position: 'relative' },
  group: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 5,
    maxWidth: 'min(76%, 640px)',
    minWidth: 0,
  },
  paper: {
    position: 'relative',
    isolation: 'isolate',
    width: 'fit-content',
    // Keep both 22px corners at full radius even on the first streamed glyph.
    minWidth: 44,
    minHeight: 44,
    maxWidth: '100%',
    paddingTop: 12,
    paddingRight: 18,
    paddingBottom: 12,
    paddingLeft: 'var(--chief-inset, 18px)',
    borderRadius: 22,
    color: 'var(--text)',
    fontSize: 15,
    lineHeight: '22px',
    // Leave the bottom corner to the SVG with a 1px overlap inside the stroke.
    '::before': {
      content: '""',
      position: 'absolute',
      inset: 0,
      zIndex: -1,
      borderWidth: 1,
      borderStyle: 'solid',
      borderColor: 'var(--bubble-edge)',
      backgroundColor: 'var(--paper)',
      borderRadius: 'inherit',
      clipPath: 'polygon(0 0, 100% 0, 100% 100%, 21px 100%, 21px calc(100% - 23px), 0 calc(100% - 23px))',
    },
  },
  tail: {
    position: 'absolute',
    bottom: 0,
    left: -10,
    zIndex: -1,
    overflow: 'hidden',
    pointerEvents: 'none',
  },
  mark: {
    position: 'absolute',
    bottom: 0,
    left: 'calc(-1 * var(--chief-gutter))',
    display: 'grid',
    placeItems: 'center',
    width: 24,
    height: 24,
    borderRadius: '50%',
    backgroundImage: 'linear-gradient(135deg, #357ba6, #5c488d)',
    color: 'white',
  },
  speaker: {
    color: 'var(--text-secondary)',
    fontSize: 12,
    fontWeight: 600,
    marginRight: -6,
  },
})

function ChatBubbleTail() {
  return (
    <svg aria-hidden="true" className={`chat-bubble-tail ${stylex.props(chatStyles.tail).className ?? ''}`} width="32" height="24" viewBox="0 0 32 24" stroke="var(--bubble-edge)" fill="var(--paper)">
      <path d="M10.5 0C10.5 11 9 17 1 22Q0 23.5 2 23.5Q11 23.5 17 19.5Q22 23.5 31 23.5H33V-1H10.5V0" />
    </svg>
  )
}

function ChiefMark() {
  return (
    <span className={`chat-chief-mark ${stylex.props(chatStyles.mark).className ?? ''}`} aria-hidden="true">
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24">
        <path fill="currentColor" stroke="none" d="M10 3C11.6 10 13 11.4 20 13c-7 1.6-8.4 3-10 10-1.6-7-3-8.4-10-10C7 11.4 8.4 10 10 3ZM19 0q.6 4.4 5 5-4.4.6-5 5-.6-4.4-5-5 4.4-.6 5-5Z" />
      </svg>
    </span>
  )
}

function partsText(parts: MessagePart[]): string {
  return parts
    .filter((part): part is Extract<MessagePart, { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
}

/**
 * The turn as it happened: narrative and work segments in order. Subagent follow-ups pair across the
 * whole turn; work stays live until the turn settles, and only the newest narrative streams.
 * `condensed` folds each work run into a WorkGroup summary so the chat reads as narrative; plan updates and
 * subagent lanes stay visible between them because they carry progress and the worker's status and report.
 * When `chatBubbles` is supplied (chat variant), each narrative message renders in its own `.message__bubble`
 * with intervening work rows between bubbles chronologically.
 */
export function renderNarrativeWithActivity(
  parts: MessagePart[],
  keyPrefix: string,
  showReasoning: boolean,
  showTools: boolean,
  streaming = false,
  condensed: boolean | 'current-step' = false,
  source = 'Assistant narrative',
  chatBubbles?: NarrativeBubbleOptions,
  turnFailed = false,
) {
  const subagents = pairSubagentCalls(parts)
  const tail = streaming && liveTail(parts)
  const groups: Array<{ activity: boolean; pinned: boolean; parts: MessagePart[] }> = []
  parts.forEach((part, index) => {
    if (subagents.absorbed.has(part)) return
    const activity = part.type !== 'text' && part.type !== 'image'
    if ((chatBubbles || condensed) && part.type === 'text' && !part.text.trim()) return
    const pinned = condensed && isPinnedPart(parts, index)
    const current = groups.at(-1)
    const splitBubble = Boolean(
      chatBubbles &&
      !activity &&
      current &&
      !current.activity &&
      part.type === 'text' &&
      current.parts.some((candidate) => candidate.type === 'text'),
    )
    if (!splitBubble && current?.activity === activity && current.pinned === pinned) current.parts.push(part)
    else groups.push({ activity, pinned, parts: [part] })
  })
  const sections = groups.map((group, index) => {
    const live = streaming && index === groups.length - 1 && group.parts.at(-1) === tail
    if (group.activity && !group.pinned && condensed) {
      return <WorkGroup key={`${keyPrefix}-activity-${index}`} presentation={condensed === 'current-step' ? 'current-step' : 'summary'} parts={group.parts} showReasoning={showReasoning} showTools={showTools} streaming={streaming} live={live} subagents={subagents} turnFailed={turnFailed} />
    }
    // Models often emit bare newlines between tool calls; rendering them leaves an empty gap between work rows.
    if (!group.activity && group.parts.every((part) => part.type === 'text' && !part.text.trim())) return null
    if (group.activity) {
      return <WorkTimeline section key={`${keyPrefix}-activity-${index}`} parts={group.parts} showReasoning={showReasoning} showTools={showTools} streaming={streaming} subagents={subagents} />
    }
    if (chatBubbles) {
      return (
        <NarrativeSection key={`${keyPrefix}-narrative-${index}`} className={`message__bubble-group ${stylex.props(chatStyles.group).className ?? ''}`}>
          <div className={`message__bubble ${stylex.props(chatStyles.paper).className ?? ''}`}>
            <ChiefMark />
            <ChatBubbleTail />
            {renderNarrative(group.parts, `${keyPrefix}-${index}`, live, source)}
          </div>
          <MessageActions message={chatBubbles.message} text={streaming ? '' : partsText(group.parts)} chat shortName={chatBubbles.shortName} />
        </NarrativeSection>
      )
    }
    return <NarrativeSection key={`${keyPrefix}-narrative-${index}`}>{renderNarrative(group.parts, `${keyPrefix}-${index}`, live, source)}</NarrativeSection>
  })
  return <AnimatePresence initial={false}>{sections}</AnimatePresence>
}

function NarrativeSection({ className, children }: { className?: string; children: ReactNode }) {
  const instant = useInstantMotion()
  return <motion.div className={className} {...fadeMotionProps(instant)}>{children}</motion.div>
}

function messageText(message: TranscriptMessage): string {
  return message.parts
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
}

function CopyMessageButton({ message, text, className }: { message: TranscriptMessage; text: string; className?: string }) {
  const [copied, setCopied] = useState(false)
  const resetTimerRef = useRef<number | null>(null)
  const instant = useInstantMotion()
  const role = message.role === 'assistant' ? 'assistant' : message.role === 'agent' ? 'agent' : 'user'

  useEffect(
    () => () => {
      if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current)
    },
    [],
  )

  if (!text) return null

  const copyMessage = async () => {
    try {
      await writeClipboardText(text)
      setCopied(true)
      if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current)
      resetTimerRef.current = window.setTimeout(() => setCopied(false), 1_500)
    } catch {
      setCopied(false)
    }
  }

  return (
    <motion.button {...fadeMotionProps(instant)} type="button" className={className} disabled={!text} aria-label={`${copied ? 'Copied' : 'Copy'} ${role} message`} onClick={() => void copyMessage()}>
      {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? 'Copied' : 'Copy'}
    </motion.button>
  )
}

const chatTime = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })

function MessageActions({ message, text = messageText(message), chat, shortName, children }: {
  message: TranscriptMessage
  text?: string
  chat?: boolean
  shortName?: string
  children?: ReactNode
}) {
  const date = chat && message.timestamp != null ? new Date(message.timestamp) : null
  return text || children || shortName ? (
    <div className={`message-actions ${stylex.props(transcriptStyles.messageActions).className ?? ''}`}>
      {shortName ? <strong {...stylex.props(chatStyles.speaker)}>{shortName}</strong> : null}
      {date && Number.isFinite(date.getTime()) ? <time dateTime={date.toISOString()}>{chatTime.format(date)}</time> : null}
      <AnimatePresence initial={false}>
        {text ? <CopyMessageButton message={message} text={text} /> : null}
      </AnimatePresence>
      {children}
    </div>
  ) : null
}

function workedDuration(message: TranscriptMessage): string {
  const startedAt = timestampValue(message.startedAt ?? message.timestamp) ?? 0
  const completedAt = timestampValue(message.completedAt) ?? startedAt
  return formatWorkedDuration(Math.max(0, completedAt - startedAt))
}

function timestampValue(value?: string | number): number | undefined {
  if (value === undefined) return undefined
  const parsed = typeof value === 'number' ? value : Date.parse(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function extractTrailingDeliveryFooter(parts: MessagePart[]): { parts: MessagePart[]; footer: DeliveryFooter | null } {
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index]
    if (part.type === 'text' && !part.text.trim()) continue
    if (part.type !== 'text') return { parts, footer: null }
    const { body, footer } = splitDeliveryFooter(part.text)
    if (!footer) return { parts, footer: null }
    const nextParts = [...parts]
    nextParts[index] = { ...part, text: body }
    return { parts: nextParts, footer }
  }
  return { parts, footer: null }
}

export const AssistantMessage = memo(
  function AssistantMessage({ message, live = Boolean(message.streaming), harness = 'pi', shortName = HARNESS_SHORT_NAMES[harness], showReasoning, showTools, git, onOpenChanges, variant = 'thread' }: { message: TranscriptMessage; /** The session's running turn, even before `streaming` is set; the same article settles in place. */ live?: boolean; harness?: HarnessId; shortName?: string; showReasoning: boolean; showTools: boolean; git?: GitStatus; onOpenChanges?(): void; variant?: 'thread' | 'chat' }) {
    const instant = useInstantMotion()
    const cleanParts = sanitizeAssistantParts(message.parts)
    const counts = live ? undefined : workCounts(cleanParts)
    const hasVisibleActivity = cleanParts.some(
      (part) => part.type === 'agentMessage' || part.type === 'compaction' || (part.type === 'thinking' && showReasoning) || ((part.type === 'toolCall' || part.type === 'toolResult') && showTools),
    )
    const showReceipt = counts !== undefined && (counts.agents + counts.tools > 0 || hasVisibleActivity || Boolean(git?.files.length))
    const copyableText = live || variant === 'chat' ? '' : stripLegacyImportedToolSummary(messageText(message))
    const running = live && hasVisibleActivity
    const { parts: displayParts, footer: deliveryFooter } = live ? { parts: cleanParts, footer: null } : extractTrailingDeliveryFooter(cleanParts)
    if (!live && !message.errorMessage && !deliveryFooter && !showReceipt && displayParts.length === 0) {
      return null
    }
    const chatBubbles = variant === 'chat' ? { message, shortName } : undefined
    return (
      <article className={`message message--assistant${live ? ' message--streaming' : ''} ${stylex.props(transcriptStyles.message, transcriptStyles.messageAssistant).className ?? ""}`}>
        <div className={`message__content ${stylex.props(transcriptStyles.messageContent).className ?? ""}`}>
          <Reveal instant={instant}>
            {message.errorMessage ? <div className={`activity-line activity-line--result is-error ${stylex.props(transcriptStyles.activityLine, transcriptStyles.activityLineResult, transcriptStyles.activityLineResultIsError).className ?? ""}`} role="alert">{message.errorMessage}</div> : null}
          </Reveal>
          <WorkDisclosure running={running}>
            {renderNarrativeWithActivity(displayParts, 'turn', showReasoning, showTools, live, true, `Assistant response ${message.id}`, chatBubbles, Boolean(message.errorMessage))}
          </WorkDisclosure>
          <Reveal instant={instant}>
            {deliveryFooter ? <DeliveryReceiptCard footer={deliveryFooter} /> : null}
          </Reveal>
          {/* Receipts already present on mount (loaded history) stay put; one inserted when a live turn settles grows in. */}
          <AnimatePresence initial={false}>
            {showReceipt ? (
              <TurnReceipt
                key="receipt"
                duration={workedDuration(message)}
                failed={Boolean(message.errorMessage)}
                agents={counts.agents}
                tools={counts.tools}
                git={git}
                onReviewChanges={onOpenChanges}
                copy={copyableText ? <CopyMessageButton className={`turn-receipt__action turn-receipt__copy ${stylex.props(transcriptStyles.turnReceiptAction, transcriptStyles.turnReceiptCopy).className ?? ""}`} message={message} text={copyableText} /> : undefined}
              />
            ) : copyableText ? (
              <Collapse key="actions" instant={instant}>
                <MessageActions message={message} text={copyableText} />
              </Collapse>
            ) : null}
          </AnimatePresence>
        </div>
      </article>
    )
  },
  (previous, next) => previous.message === next.message && previous.live === next.live && previous.harness === next.harness && previous.shortName === next.shortName && previous.showReasoning === next.showReasoning && previous.showTools === next.showTools && previous.git === next.git && previous.onOpenChanges === next.onOpenChanges && previous.variant === next.variant,
)

function SessionReferenceText({ text, references, onOpen }: { text: string; references: RoutedSessionReference[]; onOpen?(sessionId: string, harness: HarnessId): void }) {
  if (!references.length) return <InlineText text={text} />
  const ordered = [...references].sort((left, right) => right.label.length - left.label.length)
  const lines = text.split('\n')
  return <>{lines.map((line, lineIndex) => {
    const parts: ReactNode[] = []
    let cursor = 0
    while (cursor < line.length) {
      let foundIndex = -1
      let found: RoutedSessionReference | undefined
      for (let index = cursor; index < line.length; index += 1) {
        const before = line[index - 1]
        found = ordered.find((reference) => {
          const after = line[index + reference.label.length]
          return (before === undefined || /[\s([{"'`]/.test(before))
            && line.startsWith(reference.label, index)
            && (after === undefined || /[\s.,!?;:()[\]{}"'`]/.test(after))
        })
        if (found) { foundIndex = index; break }
      }
      if (!found || foundIndex < 0) { parts.push(line.slice(cursor)); break }
      if (foundIndex > cursor) parts.push(line.slice(cursor, foundIndex))
      const reference = found
      parts.push(<button
        type="button"
        key={`${reference.harness}:${reference.sessionId}:${foundIndex}`}
        className={`session-reference ${stylex.props(transcriptStyles.sessionReference).className ?? ""}`}
        aria-label={`Open session ${reference.label.slice(1)}`}
        onClick={() => onOpen?.(reference.sessionId, reference.harness)}
      >{reference.label}</button>)
      cursor = foundIndex + reference.label.length
    }
    return <Fragment key={`${lineIndex}-${line.slice(0, 12)}`}>{parts}{lineIndex < lines.length - 1 ? <br /> : null}</Fragment>
  })}</>
}

function visibleUserText(text: string): string {
  const space = splitSpaceContextBlock(text)
  const editor = splitEditorContextBlock(splitVsCodeContextBlock(space.text).text)
  const terminal = splitTerminalContextBlock(splitTaskContext(editor.text).text)
  const annotations = splitAnnotationBlock(terminal.text)
  const modelRouting = splitModelRoutingNote(annotations.text)
  const capability = splitCapabilityRouting(modelRouting.text)
  return splitSessionRouting(capability.text).text
}

function UserText({ text, images, onOpenSessionReference }: { text: string; images: Extract<MessagePart, { type: 'image' }>[]; onOpenSessionReference?(sessionId: string, harness: HarnessId): void }) {
  // Sent prompts can carry verbose model-facing context blocks. Keep both
  // attachments collapsed and capability/model routing hidden while preserving the
  // user's own message.
  const space = splitSpaceContextBlock(text)
  const vscode = splitVsCodeContextBlock(space.text)
  const editor = splitEditorContextBlock(vscode.text)
  const task = splitTaskContext(editor.text)
  const terminal = splitTerminalContextBlock(task.text)
  const annotations = splitAnnotationBlock(terminal.text)
  const modelRouting = splitModelRoutingNote(annotations.text)
  const capability = splitCapabilityRouting(modelRouting.text)
  const sessions = splitSessionRouting(capability.text)
  const references = routedSessionReferences(sessions.block)
  if (!space.block && !vscode.block && !editor.block && !task.block && !sessions.block && !capability.block && !modelRouting.block && !annotations.block && !terminal.block) return <InlineText text={text} />
  return (
    <>
      {sessions.text && sessions.text !== '[Page annotations]' && sessions.text !== '[Terminal selection]' ? <SessionReferenceText text={sessions.text} references={references} onOpen={onOpenSessionReference} /> : null}
      {task.block ? <details className={`user-annotations ${stylex.props(transcriptStyles.userAnnotations).className ?? ""}`}><summary>Selected context</summary><pre>{task.block}</pre></details> : null}
      {annotations.block ? <BrowserReferenceCards references={parseAnnotationReferences(annotations.block)} images={images} /> : null}
      {annotations.block ? (
        <details className={`user-annotations ${stylex.props(transcriptStyles.userAnnotations).className ?? ""}`}>
          <summary>{annotations.count > 0 ? `${annotations.count} page annotation${annotations.count === 1 ? '' : 's'}` : 'Page annotations'}</summary>
          <pre>{annotations.block}</pre>
        </details>
      ) : null}
      {vscode.block ? (
        <details className={`user-annotations ${stylex.props(transcriptStyles.userAnnotations).className ?? ""}`}>
          <summary>{vscode.summaryLabel}</summary>
          {vscode.activeFile && <div>Active file: {vscode.activeFile}</div>}
          {vscode.openFiles?.length ? <pre>{vscode.openFiles.join('\n')}</pre> : null}
          {vscode.truncated && <small>Selection truncated</small>}
          {vscode.selection && <pre>{vscode.selection}</pre>}
        </details>
      ) : null}
      {editor.block ? (
        <details className={`user-annotations ${stylex.props(transcriptStyles.userAnnotations).className ?? ""}`}>
          <summary>{editor.summaryLabel}</summary>
          {editor.truncated && <small>Selection truncated</small>}
          {editor.selection && <pre>{editor.selection}</pre>}
        </details>
      ) : null}
      {terminal.selection ? (
        <details className={`user-annotations user-terminal-context ${stylex.props(transcriptStyles.userAnnotations).className ?? ""}`}>
          <summary>{`Selected text from ${terminal.label ?? 'terminal'}`}</summary>
          <pre>{terminal.selection}</pre>
        </details>
      ) : null}
    </>
  )
}

function UserWorkflowActions({ messageId }: { messageId: string }) {
  const workflow = useTaskWorkflowContext()
  if (!workflow) return null
  const saved = workflow.persistedUserIds.has(messageId)
  const receipt = workflow.receipts.find((run) => run.anchorUserEntryId === messageId || run.memberUserEntryIds.includes(messageId))
  return (
    <>
      <button type="button" disabled={!workflow.idle || workflow.pending || !saved} title={!saved ? 'Waiting for the saved prompt entry' : !workflow.idle ? 'Available when this saved Pi session is idle' : undefined} onClick={() => workflow.edit(messageId)}><PencilSimple size={12} />Edit from here</button>
      {receipt && receipt.state !== 'open' ? <button type="button" onClick={() => workflow.review(receipt)}>Review run{receipt.state === 'incomplete' ? ' · incomplete' : ''}</button> : null}
    </>
  )
}

function promptText(message: TranscriptMessage) {
  return message.parts.filter((part) => part.type === 'text').map((part) => visibleUserText(part.text)).filter(Boolean).join('\n')
}

const exchangeStyles = stylex.create({
  prompt: {
    width: 'fit-content', maxWidth: '88%', marginLeft: 'auto', marginBottom: 12, padding: '8px 12px', borderRadius: 12,
    backgroundColor: 'var(--surface-selected)', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis',
  },
})

/** A text-only excerpt keeps tools, rich embeds and attached context in the full transcript. */
export function RecentExchange({ prompt, reply }: { prompt?: TranscriptMessage; reply: string }) {
  const question = prompt && promptText(prompt)
  return <>
    {question && <div {...stylex.props(exchangeStyles.prompt)}>{question}</div>}
    <div><InlineText text={reply} /></div>
  </>
}

export const UserMessage = memo(function UserMessage({ message, variant = 'thread', turnSince, turnRunning = false, turnFailed = false, onOpenSessionReference }: { message: TranscriptMessage; variant?: 'thread' | 'chat'; turnSince?: string | number; turnRunning?: boolean; turnFailed?: boolean; onOpenSessionReference?(sessionId: string, harness: HarnessId): void }) {
  const instant = useInstantMotion()
  const saveShortcut = useContext(SaveShortcutContext)
  const copyableText = promptText(message)
  const turnState = turnRunning ? 'running' : turnFailed ? 'failed' : undefined
  const images = message.parts.filter((part): part is Extract<MessagePart, { type: 'image' }> => part.type === 'image')
  const referencedImages = new Set(message.parts.flatMap((part) => part.type === 'text' ? parseAnnotationReferences(splitAnnotationBlock(splitTerminalContextBlock(splitTaskContext(splitEditorContextBlock(splitVsCodeContextBlock(splitSpaceContextBlock(part.text).text).text).text).text).text).block ?? '').flatMap((reference) => reference.imageIndex === undefined ? [] : [reference.imageIndex]) : []))
  let imageIndex = 0
  const visibleParts = referencedImages.size
    ? message.parts.filter((part) => part.type !== 'image' || !referencedImages.has(imageIndex++))
    : message.parts
  return (
    <article className={`message message--user ${stylex.props(transcriptStyles.message, transcriptStyles.messageUser).className ?? ""}`}>
      <span className={`user-eyebrow ${stylex.props(transcriptStyles.userEyebrow).className ?? ""}`}>You</span>
      <div className={`user-bubble ${stylex.props(transcriptStyles.userBubble, variant === 'chat' && chatStyles.paper).className ?? ""}`}>
        {variant === 'chat' ? <ChatBubbleTail /> : null}
        {visibleParts.map((part, index) => (part.type === 'text' ? <UserText key={index} text={part.text} images={images} onOpenSessionReference={onOpenSessionReference} /> : part.type === 'image' ? imageRunAt(visibleParts, index, part.partId ?? `user-${index}`) : null))}
      </div>
      <AnimatePresence initial={false}>
        {turnState ? (
          <span className={[`message__turn-status is-${turnState}`, stylex.props(transcriptStyles.messageTurnStatus, turnState === 'running' ? transcriptStyles.messageTurnStatusRunning : transcriptStyles.messageTurnStatusFailed).className].filter(Boolean).join(' ')}>
            <motion.span {...stylex.props(chatStyles.turn)} {...fadeMotionProps(instant)} aria-hidden="true">
              <MorphInline instant={instant} morphKey={turnState}>
                {turnState === 'running' ? (
                  <><WorkingDot /> Running <LiveElapsed since={turnSince} /></>
                ) : (
                  <><X size={11} /> Turn failed</>
                )}
              </MorphInline>
            </motion.span>
            <span className={`sr-only ${stylex.props(baseStyles.srOnly).className ?? ""}`}>{turnState === 'running' ? 'Turn running' : 'Turn failed'}</span>
          </span>
        ) : null}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {message.steerState ? <motion.div {...collapseMotionProps(instant)} className={[`message__steer-state is-${message.steerState}`, stylex.props(transcriptStyles.messageSteerState, ((message.steerState === "read")) && transcriptStyles.messageSteerStateIsRead).className].filter(Boolean).join(' ')} role="status">
          <MorphInline instant={instant} morphKey={message.steerState}>{message.steerState === 'accepted' ? 'Accepted — waiting for the next safe steering point' : 'Read by agent'}</MorphInline>
        </motion.div> : null}
      </AnimatePresence>
      <MessageActions message={message} text={copyableText} chat={variant === 'chat'}>
        {saveShortcut && copyableText.trim() ? (
          <ApexButton compact variant="quiet" icon={<Command size={12} />} onClick={() => saveShortcut(copyableText)}>Save as shortcut</ApexButton>
        ) : null}
        <UserWorkflowActions messageId={message.id} />
      </MessageActions>
    </article>
  )
})

export const SteerReadMarker = memo(function SteerReadMarker({ message }: { message: TranscriptMessage }) {
  return <div className={`message message--steer-read ${stylex.props(transcriptStyles.message, transcriptStyles.messageSteerRead).className ?? ""}`} role="status"><span>{messageText(message)}</span></div>
})

export const ActivityMessage = memo(function ActivityMessage({ message, harness = 'pi' }: { message: TranscriptMessage; harness?: HarnessId }) {
  const activityLabel = `${HARNESS_SHORT_NAMES[harness]} message`
  const sourceParts: MessagePart[] =
    message.role === 'system' && !message.parts.some((part) => part.type === 'compaction')
      ? [
          { type: 'toolCall', id: message.id, name: activityLabel },
          { type: 'toolResult', name: activityLabel, text: messageText(message), isError: true },
        ]
      : message.parts
  const parts = sourceParts.flatMap((part, index) =>
    part.type === 'toolResult' && sourceParts[index - 1]?.type !== 'toolCall' ? [{ type: 'toolCall' as const, id: `${message.id}-${index}`, name: part.name ?? 'Tool' }, part] : [part],
  )
  return (
    <article className={`message message--activity ${stylex.props(transcriptStyles.message, transcriptStyles.messageActivity).className ?? ""}`}>
      <WorkTimeline parts={parts} showReasoning showTools />
    </article>
  )
})

const agentCardStyles = stylex.create({
  headerRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    width: '100%',
    minWidth: 0,
  },
  headerButton: {
    flex: '1 1 auto',
    minWidth: 0,
  },
  projectPrefix: {
    color: 'var(--text-subtle)',
    fontWeight: 400,
  },
  handoffBody: {
    display: 'grid',
    gap: 10,
  },
  handoffSection: {
    display: 'grid',
    gap: 4,
  },
  handoffSectionLabel: {
    fontSize: 'var(--fs-xs)',
    fontWeight: 600,
    letterSpacing: '0.03em',
    textTransform: 'uppercase',
    color: 'var(--text-subtle)',
  },
  handoffMeta: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 10,
    fontSize: 'var(--fs-xs)',
    color: 'var(--text-subtle)',
  },
})

export const AgentMessage = memo(function AgentMessage({ message, onOpenSessionReference }: { message: TranscriptMessage; onOpenSessionReference?(sessionId: string, harness: HarnessId): void }) {
  const handoffs = useHandoffs()
  const [open, setOpen] = useState(true)
  const [keyboardToggle, setKeyboardToggle] = useState(false)
  const instant = useInstantMotion() || keyboardToggle
  const contentId = useId()
  const text = messageText(message)
  const handoff = parseHandoffAgentBody(text, message.handoffId, message.isHandoffReply)
  const sender = resolveAgentSender(
    {
      fromSessionId: message.fromSessionId,
      agentName: message.agentName,
      handoffId: message.handoffId,
      isHandoffReply: message.isHandoffReply,
    },
    handoffs?.records,
  )
  const kindLabel = handoff?.kind === 'handoff_reply' ? 'Handoff reply from' : handoff?.kind === 'handoff' ? 'Handoff from' : 'Message from'
  const senderDisplay = sender.projectName ? `${sender.projectName} / ${sender.label}` : sender.label
  const label = `${kindLabel} ${senderDisplay}`
  const canJump = Boolean(onOpenSessionReference && sender.sessionId && sender.harness)
  return (
    <article className={[`message message--agent ${open ? 'is-open' : ''}`, stylex.props(transcriptStyles.message, transcriptStyles.messageAgent).className].filter(Boolean).join(' ')}>
      <div {...stylex.props(agentCardStyles.headerRow)}>
        <button type="button" className={`agent-message__summary ${stylex.props(transcriptStyles.agentMessageSummary, agentCardStyles.headerButton, [responsiveStyles.agentMessageSummary, responsiveLayoutStyles.agentMessageSummary]).className ?? ""}`} aria-expanded={open} aria-controls={contentId} aria-label={label} onClick={(event) => { setKeyboardToggle(event.detail === 0); setOpen((value) => !value) }}>
          <PiMark size={18} />
          <span className={`agent-message__label ${stylex.props(transcriptStyles.agentMessageLabel).className ?? ""}`}>{kindLabel}</span>
          <span className={`agent-message__name ${stylex.props(transcriptStyles.agentMessageName).className ?? ""}`}>
            {sender.projectName ? <><span {...stylex.props(agentCardStyles.projectPrefix)}>{sender.projectName} / </span>{sender.label}</> : sender.label}
          </span>
          <CaretRight className={`agent-message__chevron disclosure-caret ${stylex.props(transcriptStyles.agentMessageChevron, transcriptStyles.disclosureCaret).className ?? ""}`} size={13} />
        </button>
        {canJump ? (
          <ApexButton
            compact
            variant="quiet"
            onClick={() => onOpenSessionReference?.(sender.sessionId!, sender.harness!)}
          >
            Open session
          </ApexButton>
        ) : null}
      </div>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div {...collapseMotionProps(instant)}>
            <div className={`agent-message__content ${stylex.props(transcriptStyles.agentMessageContent).className ?? ""}`} id={contentId}>
              {handoff ? (
                <div {...stylex.props(agentCardStyles.handoffBody)}>
                  <div {...stylex.props(agentCardStyles.handoffSection)}>
                    <span {...stylex.props(agentCardStyles.handoffSectionLabel)}>{handoff.kind === 'handoff_reply' ? 'Reply' : 'Assignment'}</span>
                    <MarkdownText variant="muted" text={boundText(handoff.kind === 'handoff_reply' ? handoff.reply! : handoff.assignment, 40_000, '\n… [Handoff truncated in the desktop view.]')} />
                  </div>
                  {handoff.kind === 'handoff_reply' ? (
                    <div {...stylex.props(agentCardStyles.handoffSection)}>
                      <span {...stylex.props(agentCardStyles.handoffSectionLabel)}>Original assignment</span>
                      <MarkdownText variant="muted" text={boundText(handoff.assignment, 8_000, '…')} />
                    </div>
                  ) : null}
                  {handoff.deliverable ? (
                    <div {...stylex.props(agentCardStyles.handoffSection)}>
                      <span {...stylex.props(agentCardStyles.handoffSectionLabel)}>Deliverable</span>
                      <MarkdownText variant="muted" text={boundText(handoff.deliverable, 8_000, '…')} />
                    </div>
                  ) : null}
                  {handoff.context ? (
                    <div {...stylex.props(agentCardStyles.handoffSection)}>
                      <span {...stylex.props(agentCardStyles.handoffSectionLabel)}>Context</span>
                      <MarkdownText variant="muted" text={boundText(handoff.context, 16_000, '\n… [Context truncated in the desktop view.]')} />
                    </div>
                  ) : null}
                  {(handoff.due || handoff.sourceLabel) ? (
                    <div {...stylex.props(agentCardStyles.handoffMeta)}>
                      {handoff.sourceLabel ? <span>Source: {handoff.sourceLabel}</span> : null}
                      {handoff.due ? <span>Due: {handoff.due}</span> : null}
                    </div>
                  ) : null}
                </div>
              ) : (
                <MarkdownText variant="muted" text={boundText(text, 40_000, '\n… [Agent message truncated in the desktop view.]')} />
              )}
              <MessageActions message={message} />
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </article>
  )
})

export const GoalMessage = memo(function GoalMessage({ message }: { message: TranscriptMessage }) {
  const [open, setOpen] = useState(false)
  const [keyboardToggle, setKeyboardToggle] = useState(false)
  const instant = useInstantMotion() || keyboardToggle
  const contentId = useId()
  const text = messageText(message)
  return (
    <article className={[`message message--goal ${open ? 'is-open' : ''}`, stylex.props(transcriptStyles.message, transcriptStyles.messageGoal).className].filter(Boolean).join(' ')}>
      <button type="button" className={`goal-message__summary ${stylex.props(transcriptStyles.goalMessageSummary, [responsiveStyles.goalMessageSummary, responsiveLayoutStyles.agentMessageSummary]).className ?? ""}`} aria-expanded={open} aria-controls={contentId} aria-label="Goal summary" onClick={(event) => { setKeyboardToggle(event.detail === 0); setOpen((value) => !value) }}>
        <span className={`goal-message__icon ${stylex.props(transcriptStyles.goalMessageIcon).className ?? ""}`}>
          <Crosshair size={15} />
        </span>
        <span className={`goal-message__label ${stylex.props(transcriptStyles.goalMessageLabel).className ?? ""}`}>Goal summary</span>
        <CaretRight className={`goal-message__chevron disclosure-caret ${stylex.props(transcriptStyles.goalMessageChevron, transcriptStyles.disclosureCaret).className ?? ""}`} size={13} />
      </button>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div {...collapseMotionProps(instant)}>
            <div className={`goal-message__content ${stylex.props(transcriptStyles.goalMessageContent).className ?? ""}`} id={contentId}>
              <MarkdownText variant="muted" text={boundText(text, 40_000, '\n… [Goal summary truncated in the desktop view.]')} />
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </article>
  )
})

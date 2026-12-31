import { styles as responsiveLayoutStyles } from 'apex-ui/styles/responsive-layout.stylex';
import * as stylex from '@stylexjs/stylex'
import { shimmer } from 'apex-ui/styles/motion.stylex'
import { styles as transcriptStyles } from 'apex-ui/styles/transcript.stylex'
import { styles as responsiveStyles } from 'apex-ui/styles/responsive.stylex'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import { classifyTool, type ToolKind } from '@/lib/tool-kind'
import { Fragment, memo, useContext, useEffect, useId, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react'
import {
  Brain,
  CaretRight,
  ChatCircle,
  ChatCircleDots,
  Check,
  Copy,
  FileCode,
  GitFork,
  Globe,
  Stack,
  Terminal,
  TerminalWindow,
  WarningCircle,
  Wrench,
} from '../icons'
import type { MessagePart, TranscriptMessage } from '@/types/api'
import { writeClipboardText } from '@/lib/clipboard'
import { boundText } from '@/lib/render-bounds'
import { MarkdownText } from '../MarkdownText'
import { ImageParts, imageRunAt } from './TranscriptImage'
import { StatusMark } from '../activity/StatusMark'
import { SyntaxText } from './syntax'
import { RECENT_TIMELINE_PAGES, TIMELINE_PAGE_SIZE, TimelinePage } from './TimelinePage'
import { diffCounts, EditDiff, editDiffLines, isEditTool } from './edit-diff'
import { AskUserCard, askUserExchange } from './ask-user-card'
import { extractThinkingHeading } from './thinking-heading'
import { isSubagentCall, isSubagentWaitCall, liveSubagentTarget, pairSubagentCalls, SubagentContext, SubagentLane, subagentWaitTarget, TodoStep, type SubagentPairs, type SubagentRoster } from './subagent-lane'
import { arrivalMotionProps, collapseMotionProps, fadeMotionProps, InlineReveal, MorphInline, Reveal, useInstantMotion } from '../ContentMotion'

function timestamp(value?: string | number): number | undefined {
  if (value === undefined) return undefined
  const parsed = typeof value === 'number' ? value : Date.parse(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

export function formatWorkedDuration(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.round(milliseconds / 1_000))
  const seconds = totalSeconds % 60
  const totalMinutes = Math.floor(totalSeconds / 60)
  if (totalMinutes === 0) return `${seconds}s`
  const minutes = totalMinutes % 60
  const hours = Math.floor(totalMinutes / 60)
  if (hours === 0) return `${minutes}m${String(seconds).padStart(2, '0')}s`
  return `${hours}h${String(minutes).padStart(2, '0')}m${String(seconds).padStart(2, '0')}s`
}

export { classifyTool, type ToolKind } from '@/lib/tool-kind'

export function toolIcon(kind: ToolKind, active = false): ReactNode {
  if (kind === 'question') return <ChatCircleDots size={14} />
  if (kind === 'terminal') return active ? <Terminal size={14} /> : <TerminalWindow size={14} />
  if (kind === 'web') return <Globe size={14} />
  if (kind === 'git') return <GitFork size={14} />
  if (kind === 'file') return <FileCode size={14} />
  return <Wrench size={14} />
}

function serialize(value: unknown, pretty = false): string {
  if (value === undefined) return ''
  if (typeof value === 'string') return value
  try { return JSON.stringify(value, null, pretty ? 2 : undefined) } catch { return String(value) }
}

/** Settled file reads and searches fold into one row when they run back to back; edits, commands, and agents stay visible. */
const READ_TOOLS = /^(?:read|read_file|ls)$/i
export const SEARCH_TOOLS = /^(?:ffgrep|fffind|grep|find|glob)$/i
export const isExploreTool = (name: string) => READ_TOOLS.test(name) || SEARCH_TOOLS.test(name)

const plural = (count: number, noun: string, many = `${noun}s`) => `${count} ${count === 1 ? noun : many}`

interface RunMember { running: boolean; search: boolean; label: string }

function exploreLabel(part: Extract<MessagePart, { type: 'toolCall' }>): string {
  const preview = toolPreview(part)
  return SEARCH_TOOLS.test(part.name) ? preview : preview.split(/[\\/]/).at(-1) ?? preview
}

function ToolRun({ members, children, animateArrival = false }: { members: RunMember[]; children: ReactElement[]; animateArrival?: boolean }) {
  const [open, setOpen] = useState(false)
  const bodyId = useId()
  const instant = useInstantMotion()
  const running = members.some((member) => member.running)
  const searches = members.filter((member) => member.search).length
  const reads = members.length - searches
  const label = reads ? `Read ${plural(reads, 'file')}${searches ? `, ${plural(searches, 'search', 'searches')}` : ''}` : `Ran ${plural(searches, 'search', 'searches')}`
  const names = members.map((member) => member.label).filter(Boolean)
  return (
    <motion.div className={[`activity-run activity-line--file ${running ? 'is-running' : 'is-done'}`, stylex.props(transcriptStyles.activityRun).className].filter(Boolean).join(' ')} {...arrivalMotionProps(instant, animateArrival)}>
      <button type="button" className={`activity-run__summary ${stylex.props(transcriptStyles.activityRunSummary).className ?? ""}`} aria-expanded={open} aria-controls={open ? bodyId : undefined} onClick={() => setOpen((value) => !value)}>
        <span className={`activity-line__icon ${stylex.props(transcriptStyles.activityLineIcon, running && transcriptStyles.activeTool).className ?? ""}`}>
          {toolIcon('file')}
        </span>
        <span className={`activity-run__label ${stylex.props(transcriptStyles.activityRunLabel).className ?? ""}`}>
          <MorphInline morphKey={label} instant={instant}>{label}</MorphInline>
        </span>
        {names.length ? <span className={`activity-run__names ${stylex.props(transcriptStyles.activityRunNames).className ?? ""}`}>{names.slice(0, 3).join(', ')}{names.length > 3 ? '…' : ''}</span> : null}
        <CaretRight className={`disclosure-caret ${stylex.props(transcriptStyles.disclosureCaret).className ?? ""}`} size={13} />
      </button>
      <AnimatePresence initial={false}>
        {open ? <motion.div key="run-items" className={`activity-run__items ${stylex.props(transcriptStyles.activityRunItems).className ?? ""}`} id={bodyId} {...collapseMotionProps(instant)}><AnimatePresence initial={false}>{children}</AnimatePresence></motion.div> : null}
      </AnimatePresence>
    </motion.div>
  )
}

export function toolPreview(part: Extract<MessagePart, { type: 'toolCall' }>): string {
  const raw = part.args
  if (raw && typeof raw === 'object') {
    const args = raw as Record<string, unknown>
    if (Array.isArray(args.changes) && args.changes.length > 0) {
      const paths = args.changes
        .map((item) => (item && typeof item === 'object' ? (item as Record<string, unknown>).path : undefined))
        .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
      if (paths.length > 0) {
        const summary = paths.length > 3 ? `${paths.slice(0, 3).join(', ')} (+${paths.length - 3})` : paths.join(', ')
        return boundText(summary.replace(/\s+/g, ' ').trim(), 180, '…')
      }
    }
    // Plan updates and subagent calls render as TodoStep and SubagentLane rows instead.
    const preferred = args.question ?? args.command ?? args.cmd ?? args.CommandLine ?? args.query ?? args.pattern ?? args.url ?? args.path ?? args.TargetFile ?? args.AbsolutePath ?? args.operation ?? args.id ?? args.action ?? args.code ?? args.cwd
    if (typeof preferred === 'string') return boundText(preferred.replace(/\s+/g, ' ').trim(), 180, '…')
  }
  return boundText(serialize(raw).replace(/\s+/g, ' ').trim(), 180, '…')
}

function ReasoningPart({ part, live = false, streaming = false, animateArrival = false, defaultOpen = true }: { part: Extract<MessagePart, { type: 'thinking' }>; live?: boolean; streaming?: boolean; animateArrival?: boolean; defaultOpen?: boolean }) {
  const [userOpen, setOpen] = useState<boolean>()
  const open = userOpen ?? defaultOpen
  const bodyId = useId()
  const instant = useInstantMotion()
  if (live && !part.text.trim()) return null
  const body = <MarkdownText variant="reasoning" text={boundText(part.text, 40_000, '\n… [Reasoning truncated in the desktop view.]')} streaming={streaming} />
  const bodyCollapse = collapseMotionProps(instant)
  const summaryCollapse = collapseMotionProps(instant)
  return (
    <motion.div
      className={[
        `activity-line activity-line--reasoning${live ? '' : ' is-settled'}`,
        stylex.props(
          transcriptStyles.activityLine,
          transcriptStyles.activityLineReasoning,
          !live && transcriptStyles.activityLineReasoningIsSettled,
        ).className,
      ].filter(Boolean).join(' ')}
      {...arrivalMotionProps(instant, animateArrival)}
    >
      <AnimatePresence initial={false}>
        {!live ? (
          <motion.button
            key="thought-summary"
            type="button"
            className={`activity-thought__summary ${stylex.props(transcriptStyles.activityThoughtSummary).className ?? ""}`}
            aria-expanded={open}
            aria-controls={open ? bodyId : undefined}
            onClick={() => setOpen(!open)}
            {...summaryCollapse}
            transition={instant ? { duration: 0 } : { duration: 0.17, ease: [0.23, 1, 0.32, 1] }}
          >
            <span className={`activity-line__icon ${stylex.props(transcriptStyles.activityLineIcon).className ?? ""}`}><Brain size={14} /></span>
            <span className={`activity-line__kind ${stylex.props(transcriptStyles.activityLineKind).className ?? ""}`}>Thought</span>
            <CaretRight className={`disclosure-caret ${stylex.props(transcriptStyles.disclosureCaret).className ?? ""}`} size={13} />
          </motion.button>
        ) : null}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {live || open ? (
          <motion.div
            key="thought-body"
            className={live ? undefined : `activity-thought__body ${stylex.props(transcriptStyles.activityThoughtBody).className ?? ""}`}
            id={live ? undefined : bodyId}
            {...bodyCollapse}
          >
            {body}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </motion.div>
  )
}

/**
 * Self-ticking elapsed clock for a live work phase. The timer lives inside
 * this leaf component so only the small label re-renders every second, not
 * the whole transcript row. `aria-hidden` keeps the 1-second churn out of
 * screen-reader announcements; the neighbouring state text already carries
 * the semantic (thinking/working), the duration is decorative.
 */
export function LiveElapsed({ since }: { since?: string | number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(id)
  }, [])
  const startedAt = timestamp(since)
  if (startedAt === undefined) return null
  return <span className={`live-elapsed ${stylex.props(transcriptStyles.liveElapsed).className ?? ""}`} aria-hidden="true">{formatWorkedDuration(Math.max(0, now - startedAt))}</span>
}

/** The last few lines of streamed output, shown under a running command like a terminal's live scrollback. */
const TAIL_LINES = 10
function OutputTail({ output, instant }: { output: string; instant: boolean }) {
  const chunk = output.slice(-4_000)
  const text = chunk.trimEnd()
  const lines = text.split('\n').slice(-TAIL_LINES)
  const tail = lines.join('\n')
  if (instant) return tail

  // The same line stays mounted as its text grows or earlier lines scroll off.
  // Keep a burst of console output legible by fading only the newest two lines.
  let offset = output.length - chunk.length + text.length - tail.length
  return <AnimatePresence initial={false}>
    {lines.map((line, index) => {
      const key = index === 0 && lines.length < TAIL_LINES ? 0 : offset
      offset += line.length + 1
      return <motion.span
        key={key}
        initial={index < lines.length - 2 ? false : { opacity: 0.42 }}
        animate={{ opacity: 1 }}
        transition={{ duration: 0.13, ease: [0.23, 1, 0.32, 1] }}
      >{index > 0 && '\n'}{line}</motion.span>
    })}
  </AnimatePresence>
}

function stringArg(part: Extract<MessagePart, { type: 'toolCall' }>, key: string): string | undefined {
  const value = part.args && typeof part.args === 'object' ? (part.args as Record<string, unknown>)[key] : undefined
  return typeof value === 'string' && value.trim() ? value : undefined
}

/** `:offset–end` for a ranged read, in the editor's 1-based lines. */
function readRange(part: Extract<MessagePart, { type: 'toolCall' }>): string | undefined {
  if (!READ_TOOLS.test(part.name) || !part.args || typeof part.args !== 'object') return undefined
  const { offset, limit } = part.args as { offset?: unknown; limit?: unknown }
  const start = typeof offset === 'number' && offset > 0 ? offset : undefined
  const count = typeof limit === 'number' && limit > 0 ? limit : undefined
  if (start === undefined && count === undefined) return undefined
  const first = start ?? 1
  return count === undefined ? `:${first}` : `:${first}–${first + count - 1}`
}

const ToolPart = memo(function ToolPart({ part, result, animateArrival = false }: { part: Extract<MessagePart, { type: 'toolCall' }>; result?: Extract<MessagePart, { type: 'toolResult' }>; animateArrival?: boolean }) {
  const instant = useInstantMotion()
  const failed = result?.isError
  const interrupted = result?.interrupted
  const finished = result && !result.streaming
  const classifiedKind = classifyTool(part.name)
  const kind = part.title && classifiedKind === 'question' ? 'mcp' : classifiedKind
  const diff = useMemo(() => !part.title && isEditTool(part.name) ? editDiffLines(part, result) : [], [part, result])
  const showDiff = diff.length > 0
  // Edits start open on their diff and other rows closed; a click flips either.
  const [toggled, setToggled] = useState(false)
  const open = showDiff !== toggled
  const [copied, setCopied] = useState(false)
  const resetCopiedTimerRef = useRef<number | null>(null)
  const detailsId = useId()
  const output = result?.text ?? ''
  const command = kind === 'terminal' ? stringArg(part, 'command') : undefined
  const sections = useMemo(() => {
    if (!open || showDiff) return []
    const input = command ? '' : serialize(part.args, true)
    // Share the existing display budget without letting a large input crowd out the result.
    const limit = 200_000
    const inputLimit = limit - Math.min(output.length, limit / 2)
    const outputLimit = limit - Math.min(input.length, inputLimit)
    return [
      ...(input ? [{ label: 'Input', text: boundText(input, inputLimit, '\n\n[Input truncated in the desktop view.]') }] : []),
      ...(output ? [{ label: failed ? 'Error' : 'Output', text: boundText(output, outputLimit, '\n\n[Output truncated in the desktop view.]') }] : []),
    ]
  }, [open, showDiff, command, part.args, output, failed])
  const canExpand = showDiff || Boolean(output || !command && part.args !== undefined && part.args !== '')
  const state = failed || interrupted ? 'error' : finished ? 'done' : kind === 'question' ? 'waiting' : 'running'
  const preview = toolPreview(part)
  const range = readRange(part)
  const { additions, deletions } = diffCounts(diff)
  useEffect(
    () => () => {
      if (resetCopiedTimerRef.current !== null) window.clearTimeout(resetCopiedTimerRef.current)
    },
    [],
  )

  const copyContents = async () => {
    try {
      await writeClipboardText(sections.map((section) => section.text).join('\n\n'))
      setCopied(true)
      if (resetCopiedTimerRef.current !== null) window.clearTimeout(resetCopiedTimerRef.current)
      resetCopiedTimerRef.current = window.setTimeout(() => setCopied(false), 1_500)
    } catch {
      setCopied(false)
    }
  }

  const collapse = collapseMotionProps(instant)

  return (
    <><motion.div className={[`activity-line activity-line--tool activity-line--${kind} is-${state}${command ? ' activity-line--shell' : ''}`, stylex.props(transcriptStyles.activityLine, transcriptStyles.activityLineTool, kind === 'question' && transcriptStyles.activityLineQuestion).className].filter(Boolean).join(' ')} {...arrivalMotionProps(instant, animateArrival)}>
      <button type="button" className={`activity-tool__summary ${stylex.props(transcriptStyles.activityToolSummary, [responsiveStyles.activityToolSummary, responsiveLayoutStyles.activityToolSummary]).className ?? ""}`} disabled={!canExpand} onClick={() => setToggled((value) => !value)} aria-expanded={canExpand ? open : undefined} aria-controls={canExpand && open ? detailsId : undefined}>
        <span className={`activity-line__icon ${stylex.props(transcriptStyles.activityLineIcon).className ?? ""}`}>{command ? <Terminal size={14} /> : toolIcon(kind)}</span>
        {command
          ? <code className={`activity-tool__command ${stylex.props(transcriptStyles.activityToolCommand).className ?? ""}`} title={command}><span className={`activity-tool__prompt ${stylex.props(transcriptStyles.activityToolPrompt).className ?? ""}`} aria-hidden="true">$</span> {boundText(command.replace(/\s+/g, ' ').trim(), 180, '…')}</code>
          : <>
            <span className={`activity-line__kind ${stylex.props(transcriptStyles.activityLineKind).className ?? ""}`}>{part.title ?? (kind === 'question' ? 'Question' : part.name)}</span>
            {preview ? <code className={`activity-tool__preview ${stylex.props(transcriptStyles.activityToolPreview).className ?? ""}`}><SyntaxText text={preview} /></code> : null}
            {range ? <span className={`activity-tool__range ${stylex.props(transcriptStyles.activityToolRange).className ?? ""}`}>{range}</span> : null}
          </>}
        <InlineReveal instant={instant}>{showDiff ? <span className={`activity-tool__diff-counts ${stylex.props(transcriptStyles.activityToolDiffCounts).className ?? ""}`}><span className={`diff-count diff-count--add ${stylex.props(transcriptStyles.diffCount, transcriptStyles.diffCountAdd).className ?? ""}`}>+{additions}</span><span className={`diff-count diff-count--remove ${stylex.props(transcriptStyles.diffCount, transcriptStyles.diffCountRemove).className ?? ""}`}>−{deletions}</span></span> : null}</InlineReveal>
        <span className={`activity-tool__state ${stylex.props(transcriptStyles.activityToolState, state === 'running' && transcriptStyles.activeTool, [responsiveStyles.activityToolState, responsiveLayoutStyles.activityToolState]).className ?? ""}`}>
          <MorphInline morphKey={interrupted ? 'interrupted' : state} instant={instant}>
            {interrupted ? <><WarningCircle size={12} /> interrupted</> : failed ? <><WarningCircle size={12} /> failed</> : finished ? <><Check size={12} /> done</> : kind === 'question' ? 'needs input' : 'running'}
          </MorphInline>
        </span>
        <InlineReveal instant={instant}>{canExpand ? <CaretRight className={`disclosure-caret ${stylex.props(transcriptStyles.disclosureCaret).className ?? ""}`} size={13} /> : null}</InlineReveal>
      </button>
      <AnimatePresence initial={false}>
        {showDiff && open ? <motion.div key="edit-diff" {...collapse}><EditDiff id={detailsId} diff={diff} /></motion.div> : null}
      </AnimatePresence>
      <Reveal instant={instant}>
        {(state === 'running' || state === 'error' && command) && !open && output.trim() ? <pre className={[`activity-tool__tail${state === 'error' ? ' is-error' : ''}`, stylex.props(transcriptStyles.activityToolTail).className].filter(Boolean).join(' ')}><OutputTail output={output} instant={instant} /></pre> : null}
      </Reveal>
      <Reveal instant={instant}>
        {sections.length > 0 ? (
          <div className={`activity-tool__details ${stylex.props(transcriptStyles.activityToolDetails).className ?? ""}`} id={detailsId}>
            <AnimatePresence initial={false}>
              {sections.map(({ label, text }, index) => (
                <motion.div {...collapse} key={label === 'Input' ? 'input' : 'result'} role="group" aria-label={label}>
                  <div className={`activity-tool__details-toolbar ${stylex.props(transcriptStyles.activityToolDetailsToolbar).className ?? ""}`}>
                    <span {...stylex.props(transcriptStyles.activityToolDetailLabel, label === 'Error' && transcriptStyles.activityToolDetailLabelIsError)}>{label}</span>
                    {index === 0 ? <button type="button" className={`activity-tool__copy ${stylex.props(transcriptStyles.activityToolCopy).className ?? ""}`} aria-label={`${copied ? 'Copied' : 'Copy'} tool contents`} onClick={() => void copyContents()}>
                      <MorphInline morphKey={copied ? 'copied' : 'copy'} instant={instant}>
                        {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? 'Copied' : 'Copy'}
                      </MorphInline>
                    </button> : null}
                  </div>
                  <pre className={`activity-tool__contents ${stylex.props(transcriptStyles.activityToolContents).className ?? ""}`}><SyntaxText text={text} /></pre>
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
        ) : null}
      </Reveal>
    </motion.div>
    <ImageParts images={result?.images} /></>
  )
})

function StandaloneToolResult({ part, animateArrival = false }: { part: Extract<MessagePart, { type: 'toolResult' }>; animateArrival?: boolean }) {
  const instant = useInstantMotion()
  return <><motion.div className={[`activity-line activity-line--result ${part.isError ? 'is-error' : ''}`, stylex.props(transcriptStyles.activityLine, transcriptStyles.activityLineResult, (part.isError) && transcriptStyles.activityLineResultIsError).className].filter(Boolean).join(' ')} {...arrivalMotionProps(instant, animateArrival)}><span className={`activity-line__icon ${stylex.props(transcriptStyles.activityLineIcon).className ?? ""}`}>{part.isError ? <WarningCircle size={13} /> : <Check size={13} />}</span><span>{boundText(part.text, 2_000, '…')}</span></motion.div><ImageParts images={part.images} /></>
}

function AgentActivityPart({ part, animateArrival = false }: { part: Extract<MessagePart, { type: 'agentMessage' }>; animateArrival?: boolean }) {
  const [open, setOpen] = useState(false)
  const instant = useInstantMotion()
  const canExpand = Boolean(part.text)
  return <motion.div className={`activity-line activity-line--agent ${stylex.props(transcriptStyles.activityLine, transcriptStyles.activityLineAgent).className ?? ""}`} {...arrivalMotionProps(instant, animateArrival)}>
    <button type="button" className={`activity-tool__summary ${stylex.props(transcriptStyles.activityToolSummary, [responsiveStyles.activityToolSummary, responsiveLayoutStyles.activityToolSummary]).className ?? ""}`} disabled={!canExpand} onClick={() => setOpen((value) => !value)} aria-expanded={canExpand ? open : undefined}>
      <span className={`activity-line__icon ${stylex.props(transcriptStyles.activityLineIcon).className ?? ""}`}><ChatCircle size={14} /></span>
      <span className={`activity-line__kind ${stylex.props(transcriptStyles.activityLineKind).className ?? ""}`}>Message from agent</span>
      {part.agentName ? <span className={`activity-agent__name ${stylex.props(transcriptStyles.activityAgentName).className ?? ""}`}>{part.agentName}</span> : null}
      <InlineReveal instant={instant}>{canExpand ? <CaretRight className={`disclosure-caret ${stylex.props(transcriptStyles.disclosureCaret).className ?? ""}`} size={13} /> : null}</InlineReveal>
    </button>
    <Reveal instant={instant}>
      {open && part.text ? <div className={`activity-agent__details ${stylex.props(transcriptStyles.activityAgentDetails).className ?? ""}`}><MarkdownText variant="compact" text={boundText(part.text, 40_000, '\n… [Agent message truncated in the desktop view.]')} /></div> : null}
    </Reveal>
  </motion.div>
}

function compactionReasonLabel(reason: Extract<MessagePart, { type: 'compaction' }>['reason']): string {
  if (reason === 'threshold') return 'automatic threshold'
  if (reason === 'overflow') return 'overflow recovery'
  if (reason === 'requested') return 'requested'
  if (reason === 'manual') return 'manual'
  return 'context'
}

function CompactionPart({ part, animateArrival = false }: { part: Extract<MessagePart, { type: 'compaction' }>; animateArrival?: boolean }) {
  const [open, setOpen] = useState(false)
  const instant = useInstantMotion()
  const canExpand = Boolean(part.summary || part.error)
  const label = part.status === 'running'
    ? 'Compacting context'
    : part.status === 'done'
      ? 'Context compacted'
      : part.status === 'cancelled' ? 'Context compaction cancelled' : part.outcome === 'skipped' ? 'Context compaction skipped' : 'Context compaction failed'
  const stateKey = part.status === 'running' ? 'running' : part.status === 'done' ? (part.willRetry ? 'continuing' : 'done') : part.status
  const state = part.status === 'running'
    ? <><StatusMark state="running" size={12} /> running</>
    : part.status === 'done'
      ? <><Check size={12} /> {part.willRetry ? 'continuing' : 'done'}</>
      : <><WarningCircle size={12} /> {part.status === 'cancelled' ? 'cancelled' : 'needs attention'}</>
  const details = part.error || part.summary
  const tokenLabel = part.tokensBefore === undefined ? '' : `${part.tokensBefore.toLocaleString()} tokens before`
  const iconKey = part.status === 'running' || part.status === 'done' ? 'stack' : 'warn'
  return <motion.div className={[`activity-line activity-line--compaction is-${part.status}`, stylex.props(transcriptStyles.activityLine, transcriptStyles.activityLineCompaction, ((part.status === "running")) && transcriptStyles.activityLineCompactionIsRunning).className].filter(Boolean).join(' ')} {...arrivalMotionProps(instant, animateArrival)}>
    <button type="button" className={`activity-tool__summary ${stylex.props(transcriptStyles.activityToolSummary, [responsiveStyles.activityToolSummary, responsiveLayoutStyles.activityToolSummary]).className ?? ""}`} disabled={!canExpand} onClick={() => setOpen((value) => !value)} aria-expanded={canExpand ? open : undefined}>
      <span className={`activity-line__icon ${stylex.props(transcriptStyles.activityLineIcon).className ?? ""}`}>
        <MorphInline morphKey={iconKey} instant={instant}>{part.status === 'running' || part.status === 'done' ? <Stack size={13} /> : <WarningCircle size={13} />}</MorphInline>
      </span>
      <span className={`activity-line__kind ${stylex.props(transcriptStyles.activityLineKind).className ?? ""}`}>
        <MorphInline morphKey={label} instant={instant}>{label}</MorphInline>
      </span>
      <span className={`activity-compaction__reason ${stylex.props(transcriptStyles.activityCompactionReason).className ?? ""}`}>{compactionReasonLabel(part.reason)}</span>
      {tokenLabel ? <span className={`activity-compaction__tokens ${stylex.props(transcriptStyles.activityCompactionTokens).className ?? ""}`}>{tokenLabel}</span> : null}
      <span className={`activity-tool__state ${stylex.props(transcriptStyles.activityToolState, [responsiveStyles.activityToolState, responsiveLayoutStyles.activityToolState]).className ?? ""}`}>
        <MorphInline morphKey={stateKey} instant={instant}>{state}</MorphInline>
      </span>
      <InlineReveal instant={instant}>{canExpand ? <CaretRight className={`disclosure-caret ${stylex.props(transcriptStyles.disclosureCaret).className ?? ""}`} size={13} /> : null}</InlineReveal>
    </button>
    <Reveal instant={instant}>
      {open && details ? <div className={[`activity-compaction__details ${part.status === 'done' ? '' : 'is-error'}`, stylex.props(transcriptStyles.activityCompactionDetails, !(part.status === 'done') && transcriptStyles.activityCompactionDetailsIsError).className].filter(Boolean).join(' ')}><MarkdownText variant="compact" text={boundText(details, 40_000, '\n… [Compaction details truncated in the desktop view.]')} /></div> : null}
    </Reveal>
  </motion.div>
}

/**
 * Streaming reducers splice tool results into the middle of a part list, so
 * index keys detach expanded panels mid-stream. Key on the part's stable id
 * (a tool call keeps its semantic tool id); parts loaded from disk without an
 * id fall back to a type-scoped index, which is stable for static lists.
 */
function partKey(part: MessagePart, index: number): string {
  if (part.type === 'toolCall' && part.id) return part.id
  return part.partId ?? `${part.type}:${index}`
}

export function WorkTimeline({ section = false, id, parts, showReasoning, showTools, streaming = false, subagents, foldPastThoughts = false }: { section?: boolean; id?: string; parts: MessagePart[]; showReasoning: boolean; showTools: boolean; streaming?: boolean; subagents?: SubagentPairs; foldPastThoughts?: boolean }) {
  const instant = useInstantMotion()
  const { followUps, absorbed } = subagents ?? pairSubagentCalls(parts)
  const pairedResults = new Set<number>()
  const pendingKeys = new Set<string>()
  const runMembers = new Map<string, RunMember>()
  const items = parts.map((part, index) => {
    const key = partKey(part, index)
    const isTailPart = streaming && index === parts.length - 1
    if (absorbed.has(part) || part.type === 'toolResult' && pairedResults.has(index)) return null
    if (part.type === 'compaction') {
      if (part.status === 'running') pendingKeys.add(key)
      return <CompactionPart key={key} part={part} animateArrival={streaming} />
    }
    if (part.type === 'thinking') return showReasoning ? <ReasoningPart key={key} part={part} live={foldPastThoughts ? isTailPart : streaming} streaming={isTailPart} animateArrival={streaming} defaultOpen={!foldPastThoughts} /> : null
    if (part.type === 'toolCall') {
      const next = parts[index + 1]
      const result = next?.type === 'toolResult' ? next : undefined
      // Questions and the user's answers are conversation, so they stay visible when tool rows are hidden.
      const exchange = !part.title && classifyTool(part.name) === 'question' ? askUserExchange(part, result) : undefined
      if (!showTools && !exchange) return null
      if (result) pairedResults.add(index + 1)
      if (!result || result.streaming) pendingKeys.add(key)
      if (part.title) return <ToolPart key={key} part={part} result={result} animateArrival={streaming} />
      if (exchange) return <Fragment key={key}><AskUserCard exchange={exchange} animateArrival={streaming} /><ImageParts images={result?.images} /></Fragment>
      if (part.name === 'todo_write') return <TodoStep key={key} part={part} animateArrival={streaming} />
      if (isSubagentCall(part) && !(isSubagentWaitCall(part) && result?.isError)) return <Fragment key={key}><SubagentLane part={part} result={result} followUps={followUps.get(part)} animateArrival={streaming} /><ImageParts images={result?.images} /></Fragment>
      if (isExploreTool(part.name)) {
        const running = streaming && (!result || Boolean(result.streaming))
        runMembers.set(key, { running, search: SEARCH_TOOLS.test(part.name), label: exploreLabel(part) })
      }
      return <ToolPart key={key} part={part} result={result} animateArrival={streaming} />
    }
    if (part.type === 'toolResult') return showTools ? <StandaloneToolResult key={key} part={part} animateArrival={streaming} /> : <ImageParts key={key} images={part.images} />
    if (part.type === 'image') return imageRunAt(parts, index, key)
    if (part.type === 'agentMessage') return <AgentActivityPart key={key} part={part} animateArrival={streaming} />
    if (part.type === 'text') return part.text.trim() || !streaming ? <motion.div className={`activity-line activity-line--note ${stylex.props(transcriptStyles.activityLine, transcriptStyles.activityLineNote).className ?? ""}`} key={key} {...arrivalMotionProps(instant, streaming)}><MarkdownText variant="note" text={part.text} streaming={isTailPart} /></motion.div> : null
    return null
  }).filter((row) => row !== null)
  // Back-to-back reads and searches fold into a single row; edits, commands, plans, and agents stay in the stream.
  const rows: ReactElement[] = []
  for (let index = 0; index < items.length;) {
    let end = index
    while (end < items.length && runMembers.has(String(items[end].key))) end += 1
    if (end - index >= 2) {
      const members = items.slice(index, end)
      const runKey = `run:${String(items[index].key)}`
      if (members.some((row) => row.key !== null && pendingKeys.has(String(row.key)))) pendingKeys.add(runKey)
      rows.push(<ToolRun key={runKey} members={members.map((row) => runMembers.get(String(row.key))!)} animateArrival={streaming}>{members}</ToolRun>)
    } else {
      end = Math.max(end, index + 1)
      rows.push(...items.slice(index, end))
    }
    index = end
  }
  const pages = []
  const pageCount = Math.ceil(rows.length / TIMELINE_PAGE_SIZE)
  for (let index = 0; index < pageCount; index++) {
    const start = index * TIMELINE_PAGE_SIZE
    const page = rows.slice(start, start + TIMELINE_PAGE_SIZE)
    const recent = index >= pageCount - RECENT_TIMELINE_PAGES || page.some((row) => row.key !== null && pendingKeys.has(String(row.key)))
    pages.push(<TimelinePage key={`page:${start}`} recent={recent} start={start + 1} count={page.length}>{page}</TimelinePage>)
  }
  const Root = section ? motion.div : 'div'
  return <Root {...(section && fadeMotionProps(instant))} className={`work-timeline ${stylex.props(transcriptStyles.workTimeline).className ?? ""}`} id={id}>{pages}</Root>
}


interface ActiveWorkStep {
  key: string
  kind: ToolKind
  label: string
  tool?: string
  preview?: string
  waitingFor?: string
}

/** Keep the call identity separate from its arguments, which can stream in over many updates. */
export function activeWorkStep(parts: MessagePart[], roster: SubagentRoster = { specialists: [] }): ActiveWorkStep | undefined {
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index]
    const next = parts[index + 1]
    if (part.type !== 'toolCall' || (next?.type === 'toolResult' && !next.streaming)) continue
    const step = { key: partKey(part, index), kind: classifyTool(part.name) }
    if (part.title) return { ...step, label: part.title }
    if (isSubagentWaitCall(part)) {
      const waitingFor = subagentWaitTarget(part, parts, roster)
      return { ...step, waitingFor, label: `Waiting for ${waitingFor}` }
    }
    if (part.name === 'todo_write') return { ...step, label: 'Updating the plan' }
    if (step.kind === 'question') return { ...step, label: 'Waiting for your answer' }
    const args = (part.args && typeof part.args === 'object' ? part.args : {}) as { agent?: unknown; role?: unknown; steps?: unknown; Arguments?: { role?: unknown; agent?: unknown } }
    if (isSubagentCall(part)) {
      const role = typeof args.role === 'string' ? args.role : typeof args.Arguments?.role === 'string' ? args.Arguments.role : undefined
      const roles = Array.isArray(args.steps)
        ? args.steps.flatMap((step) => typeof step?.agent === 'string' ? [step.agent] : [])
        : typeof args.agent === 'string'
          ? [args.agent]
          : role
            ? [role]
            : []
      const tool = roles.length ? roles.join(' → ') : 'sub-agent'
      return { ...step, tool, label: `Running ${tool}` }
    }
    const preview = boundText(toolPreview(part), 60, '…')
    return { ...step, tool: part.name, preview, label: `Running ${part.name}${preview ? `: ${preview}` : ''}` }
  }
  return undefined
}

export function activeWorkLabel(parts: MessagePart[]): string | undefined {
  return activeWorkStep(parts)?.label
}

const workStyles = stylex.create({
  contents: { display: 'contents' },
  crossfade: { position: 'relative' },
  outgoing: { position: 'absolute', insetInlineStart: 0, pointerEvents: 'none' },
})

function CommandPreview({ preview, instant }: { preview: string; instant: boolean }) {
  const present = useIsPresent()
  return (
    <motion.span
      {...stylex.props(!present && workStyles.outgoing)}
      aria-hidden={!present || undefined}
      initial={instant ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={instant ? undefined : { opacity: 0, transition: { duration: 0.07, ease: [0.2, 0, 0, 1] } }}
      transition={{ duration: instant ? 0 : 0.1, ease: [0.23, 1, 0.32, 1] }}
    >{preview}</motion.span>
  )
}

/** Reuse the same verb and tool name when the next command arrives. */
function ActiveWorkText({ step, instant }: { step: ActiveWorkStep; instant: boolean }) {
  if (!step.tool) return step.label
  return <>
    <span {...stylex.props(instant ? transcriptStyles.activeTool : shimmer.text)}>Running</span> {step.tool}
    {step.preview && <>: <span {...stylex.props(workStyles.crossfade)}>
      <AnimatePresence initial={false}>
        <CommandPreview key={step.key} preview={step.preview} instant={instant} />
      </AnimatePresence>
    </span></>}
  </>
}

export interface LiveActivity {
  label: string
  step?: ActiveWorkStep
  waitingFor?: string
}

// Streaming deltas can update the transcript without changing the footer.
const writingReply: LiveActivity = { label: 'Writing reply' }
const compacting: LiveActivity = { label: 'Compacting context' }
const hiddenTool: LiveActivity = { label: 'Working' }

export function liveTail(parts: MessagePart[]): MessagePart | undefined {
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index]
    if (part.type !== 'text' || part.text.trim()) return part
  }
  return undefined
}

/** Read the original tail before grouping absorbs wait calls or hides tool rows. */
export function useLiveActivity(message: TranscriptMessage | undefined, showTools: boolean) {
  const roster = useContext(SubagentContext)
  return useMemo(() => liveActivity(message, showTools, roster), [message, showTools, roster])
}

// No explicit activity means the footer can fall back to Thinking.
function liveActivity(message: TranscriptMessage | undefined, showTools: boolean, roster: SubagentRoster): LiveActivity | undefined {
  const parts = message?.role === 'assistant' || message?.role === 'system' ? message.parts : []
  const tail = liveTail(parts)
  if (tail?.type === 'text' && message?.role === 'assistant' && message.streaming) return writingReply
  if (tail?.type === 'thinking') {
    const heading = extractThinkingHeading(tail.text)
    return heading ? { label: heading } : undefined
  }
  if (tail?.type === 'compaction' && tail.status === 'running') return compacting
  if (tail?.type === 'toolCall' || tail?.type === 'toolResult') {
    const step = activeWorkStep(parts, roster)
    if (step?.waitingFor) return { label: step.label, waitingFor: step.waitingFor }
    if (step) {
      const visibleQuestion = step.kind === 'question' && tail.type === 'toolCall' && !tail.title && askUserExchange(tail)
      return showTools || visibleQuestion ? { label: step.label, step } : hiddenTool
    }
  }
  const waitingFor = liveSubagentTarget(parts, roster)
  return waitingFor ? { label: `Waiting for ${waitingFor}`, waitingFor } : undefined
}

export function LiveActivityText({ activity, instant }: { activity: LiveActivity; instant: boolean }) {
  if (activity.step) return <ActiveWorkText step={activity.step} instant={instant} />
  return <>
    <span {...stylex.props(transcriptStyles.thinkingLabel, !instant && shimmer.text)}>{activity.waitingFor ? 'Waiting' : activity.label}</span>
    {activity.waitingFor && ` for ${activity.waitingFor}`}
  </>
}

/** Keep the same descendants when live work settles, including any expanded history. */
export function WorkDisclosure({ running, children }: { running: boolean; children: ReactNode }) {
  const contents = stylex.props(workStyles.contents).className
  return <section className={running ? `work-disclosure is-running ${stylex.props(transcriptStyles.workDisclosure, transcriptStyles.workDisclosureIsRunning).className ?? ''}` : contents} aria-label={running ? 'Agent work activity' : undefined}>
    <div className={running ? `work-disclosure__live ${stylex.props(transcriptStyles.workDisclosureLive).className ?? ''}` : contents}>
      {children}
    </div>
  </section>
}

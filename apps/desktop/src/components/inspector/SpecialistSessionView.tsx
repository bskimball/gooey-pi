import { Banner } from '@astryxdesign/core/Banner'
import * as stylex from '@stylexjs/stylex'
import { styles as activityStyles } from 'apex-ui/styles/activity.stylex'
import { styles as agentsStyles } from 'apex-ui/styles/agents.stylex'
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import { styles as inspectorStyles } from 'apex-ui/styles/inspector.stylex'
import { styles as transcriptStyles } from 'apex-ui/styles/transcript.stylex'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { observedPath } from '@/lib/specialist-evidence'
import type { PiSpecialistSession } from '@/lib/specialist-records'
import { isLiveSpecialist, specialistStatusLabel } from '@/lib/specialist-status'
import { subscribeSpecialistWorkerFile } from '@/lib/specialist-worker-watch'
import type { ApexModelDescriptor, MessagePart, TranscriptMessage } from '@/types/api'
import { FloatingPanel, Reveal, useContentArrival, useInstantMotion } from '../ContentMotion'
import { ArrowCounterClockwise, ArrowSquareOut, CaretRight, WarningCircle } from '../icons'
import { MarkdownScopeContext, MarkdownText } from '../MarkdownText'
import { NativeEngineLogo, nativeEngineForSpecialist } from '../NativeEngineAvatar'
import { coalesceAssistantTurns } from '../transcript/grouping'
import { renderNarrativeWithActivity } from '../transcript/messages'
import { ApexButton, IconButton } from '../ui'
import { NativeSubAgentComposer } from './NativeSubAgentComposer'
import { specialistTone } from './SpecialistEngineMark'
import { SpecialistFiles } from './SpecialistMatrix'
import { SpecialistRecoveryBar } from './SpecialistRecoveryBar'

const viewStyles = stylex.create({
  root: {
    position: 'relative',
    flexGrow: 1,
    flexShrink: 1,
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
  },
  transcriptArea: { position: 'relative', display: 'flex', flexDirection: 'column', flexGrow: 1, flexBasis: 0, minHeight: 0 },
  jump: { position: 'absolute', bottom: 10, left: '50%', translate: '-50% 0', zIndex: 4, width: 'max-content' },
  headerRow: {
    display: 'flex',
    alignItems: 'flex-start',
    columnGap: 6,
  },
  handle: {
    maxWidth: 110, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis',
    display: { default: 'inline-block', '@container (max-width: 370px)': 'none' },
  },
  turns: { display: { default: 'inline', '@container (max-width: 286px)': 'none' } },
  detailHandle: { overflowWrap: 'anywhere', display: { default: 'none', '@container (max-width: 370px)': 'inline' } },
  detailTurns: { display: { default: 'none', '@container (max-width: 286px)': 'inline' } },
  detailsFlex: {
    containerType: 'inline-size', flexBasis: 0,
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
  },
  headerActions: {
    display: 'inline-flex',
    alignItems: 'center',
    columnGap: 4,
    flexShrink: 0,
    marginTop: -2,
  },
  actionButton: {
    height: 22,
    paddingInline: 7,
    fontSize: 'var(--fs-micro)',
  },
  brokenOutNotice: {
    display: 'flex', flexWrap: 'wrap', rowGap: 4,
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 8,
    marginTop: 6,
    paddingBlock: 4,
    paddingInline: 8,
    borderRadius: 'var(--radius-sm)',
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: 'color-mix(in srgb, var(--apex) 42%, var(--border))',
    backgroundColor: 'color-mix(in srgb, var(--apex-soft) 55%, transparent)',
    color: 'var(--text-secondary)',
    fontSize: 'var(--fs-micro)',
  },
  brokenOutNoticeActions: {
    display: 'inline-flex',
    alignItems: 'center',
    columnGap: 4,
    flexShrink: 0,
  },
})

function WorkOrderTurn({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  const [keyboardToggle, setKeyboardToggle] = useState(false)
  const instant = useInstantMotion() || keyboardToggle
  const { label, body, lineCount } = useMemo(() => {
    const modeMatch = /^\*\*\[([^\]]+)\]\*\*\n\n([\s\S]*)$/.exec(text)
    const rawBody = (modeMatch ? modeMatch[2] : text) ?? text
    const trimmed = rawBody.trim()
    return {
      label: modeMatch?.[1] ? `Follow-up · ${modeMatch[1]}` : 'Work order',
      body: rawBody,
      lineCount: trimmed ? trimmed.split(/\r?\n/).length : 0,
    }
  }, [text])
  return (
    <article className={[`specialist-turn specialist-turn--user${open ? ' is-open' : ''}`, stylex.props(agentsStyles.specialistTurn, agentsStyles.specialistTurnUser).className].filter(Boolean).join(' ')}>
      <button
        type="button"
        className="specialist-turn__toggle"
        aria-expanded={open}
        onClick={(event) => {
          setKeyboardToggle(event.detail === 0)
          setOpen((value) => !value)
        }}
      >
        <CaretRight size={12} aria-hidden="true" className={`disclosure-caret ${stylex.props(transcriptStyles.disclosureCaret).className ?? ''}`} />
        <span className={`specialist-turn__label ${stylex.props(agentsStyles.specialistTurnLabel).className ?? ''}`}>{label}</span>
        {lineCount > 0 ? <span className={`specialist-turn__meta ${stylex.props(agentsStyles.specialistTurnMeta).className ?? ''}`}>{lineCount} {lineCount === 1 ? 'line' : 'lines'}</span> : null}
      </button>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            initial={instant ? false : { height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1, transition: instant ? { duration: 0 } : { duration: 0.18, ease: [0.23, 1, 0.32, 1] } }}
            exit={instant ? undefined : { height: 0, opacity: 0, transition: { duration: 0.125, ease: [0.2, 0, 0, 1] } }}
            style={{ overflow: 'hidden' }}
          >
            <div className={`specialist-turn__content scroll-area ${stylex.props(baseStyles.scrollArea).className ?? ''}`}>
              <MarkdownText variant="workOrder" text={body} />
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </article>
  )
}

function transcriptMessageSignature(message: TranscriptMessage | undefined): string {
  if (!message) return ''
  const partsSig = message.parts.map((part) => {
    if (part.type === 'text' || part.type === 'thinking') return `${part.type}:${part.text.length}:${part.text.slice(-32)}`
    if (part.type === 'toolCall') return `tc:${part.id ?? ''}:${part.name}`
    if (part.type === 'toolResult') return `tr:${part.toolCallId ?? ''}:${part.isError ? 1 : 0}:${part.streaming ? 1 : 0}:${part.text.length}:${part.text.slice(-32)}`
    return part.type
  }).join('|')
  return `${message.id}:${message.role}:${message.streaming ? 1 : 0}:${partsSig}:${message.errorMessage ?? ''}`
}

function transcriptsEquivalent(previous: TranscriptMessage[], next: TranscriptMessage[]): boolean {
  if (previous.length !== next.length) return false
  for (let i = 0; i < previous.length; i++) {
    if (transcriptMessageSignature(previous[i]) !== transcriptMessageSignature(next[i])) return false
  }
  return true
}

export interface SpecialistSessionViewProps {
  specialist: PiSpecialistSession
  models?: readonly ApexModelDescriptor[]
  onSelect(id: string): void
  homeDir?: string
  sessionKey?: string
  cwd?: string
  presentation?: 'hub' | 'tab'
  instantSwitch?: boolean
  isBrokenOut?: boolean
  onBreakOut?(id: string): void
  onFocusBrokenOut?(id: string): void
  onRedockToHub?(id: string): void
}

export const SpecialistSessionView = memo(function SpecialistSessionView({
  specialist: active,
  models,
  onSelect,
  homeDir,
  sessionKey,
  cwd,
  presentation = 'hub',
  instantSwitch = false,
  isBrokenOut = false,
  onBreakOut,
  onFocusBrokenOut,
  onRedockToHub,
}: SpecialistSessionViewProps) {
  const present = useIsPresent()
  const instant = useInstantMotion()
  const arrival = useContentArrival(active.id, instant || instantSwitch)
  const [diskTranscript, setDiskTranscript] = useState<{
    sessionKey: string | undefined
    specId: string
    path: string
    status: PiSpecialistSession['status']
    messages: TranscriptMessage[]
  } | null>(null)

  const candidateSessionPath = useMemo(() => {
    if (active.sessionFile) return active.sessionFile
    if (active.instanceId && homeDir) {
      return `${homeDir.replace(/\/+$/, '')}/.pi/agent/sessions/rpc-workers/${active.instanceId}/worker.jsonl`
    }
    return undefined
  }, [active.sessionFile, active.instanceId, homeDir])

  const reloadTranscriptRef = useRef<(() => void) | null>(null)
  const [composerSending, setComposerSending] = useState(false)

  useEffect(() => {
    if (!present) return
    if (!candidateSessionPath || typeof window === 'undefined' || !window.apex?.sessions?.read) {
      reloadTranscriptRef.current = null
      setDiskTranscript(null)
      return
    }
    let cancelled = false
    const targetId = active.id
    const targetPath = candidateSessionPath
    const targetSessionKey = sessionKey
    const targetStatus = active.status
    setDiskTranscript((current) =>
      current && current.sessionKey === targetSessionKey && current.specId === targetId && current.path === targetPath
        ? current
        : null,
    )
    const load = () => {
      void window.apex.sessions.read(targetPath).then((loaded) => {
        if (cancelled) return
        if (Array.isArray(loaded) && loaded.length > 0) {
          setDiskTranscript((current) => {
            if (
              current &&
              current.sessionKey === targetSessionKey &&
              current.specId === targetId &&
              current.path === targetPath &&
              current.status === targetStatus &&
              transcriptsEquivalent(current.messages, loaded)
            ) {
              return current
            }
            return { sessionKey: targetSessionKey, specId: targetId, path: targetPath, status: targetStatus, messages: loaded }
          })
        } else {
          setDiskTranscript((current) =>
            current?.sessionKey === targetSessionKey && current?.specId === targetId && current?.path === targetPath
              ? null
              : current,
          )
        }
      }).catch(() => {
        if (cancelled) return
        setDiskTranscript((current) =>
          current?.sessionKey === targetSessionKey && current?.specId === targetId && current?.path === targetPath
            ? null
            : current,
        )
      })
    }
    reloadTranscriptRef.current = load
    load()
    if (!isLiveSpecialist(active.status) && !composerSending) {
      return () => {
        cancelled = true
        if (reloadTranscriptRef.current === load) reloadTranscriptRef.current = null
      }
    }
    const pushes = window.apex.specialists
    if (
      !targetPath.startsWith('native://') &&
      typeof pushes?.watchWorkers === 'function' &&
      typeof pushes.onWorkerChanged === 'function'
    ) {
      const unsubscribe = subscribeSpecialistWorkerFile(targetPath, load)
      // A slow safety net for filesystem events the platform drops.
      const timer = window.setInterval(load, 10_000)
      return () => {
        cancelled = true
        if (reloadTranscriptRef.current === load) reloadTranscriptRef.current = null
        unsubscribe()
        window.clearInterval(timer)
      }
    }
    const timer = window.setInterval(load, 1_200)
    return () => {
      cancelled = true
      if (reloadTranscriptRef.current === load) reloadTranscriptRef.current = null
      window.clearInterval(timer)
    }
  }, [active.id, active.status, candidateSessionPath, composerSending, sessionKey, present])

  const scrollRef = useRef<HTMLDivElement>(null)
  const resultRef = useRef<HTMLElement>(null)
  const pinnedToBottomRef = useRef(true)
  const awaitingReportRef = useRef(false)
  const positionedScrollTopRef = useRef<number | null>(null)
  const [following, setFollowing] = useState(true)
  const previousTargetRef = useRef<{ key: string; status: PiSpecialistSession['status'] } | null>(null)
  const matchedDiskTranscript =
    candidateSessionPath !== undefined &&
    diskTranscript !== null &&
    diskTranscript.sessionKey === sessionKey &&
    diskTranscript.specId === active.id &&
    diskTranscript.path === candidateSessionPath &&
    diskTranscript.messages.length > 0
      ? diskTranscript.messages
      : null
  const rawTranscript = matchedDiskTranscript ?? active.messages
  const renderedMessages = useMemo(() => coalesceAssistantTurns(rawTranscript), [rawTranscript])
  const scrollTargetKey = `${sessionKey ?? ''}:${active.id}`
  const finalReport = active.status === 'done' ? active.finalReport : undefined
  const report = useMemo(() => {
    if (!finalReport) return null
    for (let index = renderedMessages.length - 1; index >= 0; index--) {
      const message = renderedMessages[index]
      if (message.role !== 'assistant') continue
      for (let partIndex = message.parts.length - 1; partIndex >= 0; partIndex--) {
        const part = message.parts[partIndex]
        if (part.type === 'text' && part.text.trim() === finalReport.trim()) return { messageId: message.id, partIndex }
      }
    }
    return null
  }, [finalReport, renderedMessages])

  useLayoutEffect(() => {
    const previous = previousTargetRef.current
    const switched = previous?.key !== scrollTargetKey
    const finished = previous !== null && isLiveSpecialist(previous.status) && !isLiveSpecialist(active.status)
    previousTargetRef.current = { key: scrollTargetKey, status: active.status }
    if (switched) {
      pinnedToBottomRef.current = isLiveSpecialist(active.status)
      awaitingReportRef.current = active.status === 'done'
      setFollowing(pinnedToBottomRef.current)
    }
    if (!switched && !awaitingReportRef.current && !(pinnedToBottomRef.current && (isLiveSpecialist(active.status) || finished))) return
    const position = () => {
      const scroller = scrollRef.current
      if (!scroller) return
      if (active.status === 'done' && resultRef.current) {
        if (!awaitingReportRef.current && !pinnedToBottomRef.current) return
        scroller.scrollTop += resultRef.current.getBoundingClientRect().top - scroller.getBoundingClientRect().top
        awaitingReportRef.current = Boolean(candidateSessionPath && (!matchedDiskTranscript || diskTranscript?.status !== active.status))
        pinnedToBottomRef.current = false
        setFollowing(false)
      } else if (isLiveSpecialist(active.status) || (finished && pinnedToBottomRef.current)) {
        if (!pinnedToBottomRef.current) return
        scroller.scrollTop = scroller.scrollHeight
      } else if (switched) scroller.scrollTop = 0
      positionedScrollTopRef.current = scroller.scrollTop
    }
    position()
    const frame = requestAnimationFrame(position)
    return () => cancelAnimationFrame(frame)
  }, [scrollTargetKey, renderedMessages, active.activity, active.status, finalReport, candidateSessionPath, matchedDiskTranscript, diskTranscript?.status])

  // Opening run details and resizing a split both change the live transcript viewport.
  useLayoutEffect(() => {
    const scroller = scrollRef.current
    if (!present || !scroller || !isLiveSpecialist(active.status) || typeof ResizeObserver === 'undefined') return
    const resize = new ResizeObserver(() => {
      if (!pinnedToBottomRef.current) return
      scroller.scrollTop = scroller.scrollHeight
      positionedScrollTopRef.current = scroller.scrollTop
    })
    resize.observe(scroller)
    return () => resize.disconnect()
  }, [active.status, present])

  const failure = active.status === 'error'
    ? active.killReason ?? active.activity ?? [...rawTranscript].reverse().find((message) => message.errorMessage)?.errorMessage
    : active.killReason
  const turnsBadge = active.turns !== undefined
    ? active.maxTurns !== undefined ? `${active.turns}/${active.maxTurns} turns` : `${active.turns} ${active.turns === 1 ? 'turn' : 'turns'}`
    : undefined
  const detailBadges = [
    !active.taskId ? active.id : undefined,
    active.model,
    active.thinking ? `think:${active.thinking}` : undefined,
    active.generation !== undefined ? `gen ${active.generation}` : undefined,
  ].filter((item): item is string => Boolean(item))
  const hasUserTurn = renderedMessages.some((m) => m.role === 'user' && m.parts.some((p) => p.type === 'text' && Boolean(p.text.trim())))
  const activeStatus = specialistStatusLabel[active.status]
  const activeEngine = nativeEngineForSpecialist(active)
  let assistantTurnCount = 0

  return (
    <MarkdownScopeContext.Provider value="specialist">
      <div
        ref={arrival}
        data-specialist-session-view={active.id}
        data-specialist-presentation={presentation}
        {...stylex.props(viewStyles.root)}
      >
        <header className={`specialist-header scroll-area ${stylex.props(baseStyles.scrollArea, agentsStyles.specialistHeader).className ?? ''}`} key={active.id}>
          <div {...stylex.props(viewStyles.headerRow)}>
            <details className={`specialist-header__details ${stylex.props(agentsStyles.specialistHeaderDetails, viewStyles.detailsFlex).className ?? ''}`}>
              <summary title="Show run details">
                <CaretRight size={12} aria-hidden="true" className={`specialist-header__caret ${stylex.props(agentsStyles.specialistHeaderCaret).className ?? ''}`} />
                {activeEngine ? <NativeEngineLogo engine={activeEngine} size={13} /> : null}
                <strong title={active.agent} className={`specialist-header__agent ${stylex.props(agentsStyles.specialistHeaderAgent).className ?? ''}`}>{active.agent}</strong>
                {active.taskId ? <span title={active.taskId} className={`specialist-header__handle mono ${stylex.props(agentsStyles.specialistHeaderHandle, activityStyles.mono, viewStyles.handle).className ?? ''}`}>{active.taskId}</span> : null}
                {turnsBadge ? <span className={`specialist-header__turns ${stylex.props(agentsStyles.specialistHeaderTurns, viewStyles.turns).className ?? ''}`}>{turnsBadge}</span> : null}
                <span className={`run-state is-${active.status} ${stylex.props(agentsStyles.runState, specialistTone(active.status)).className ?? ''}`}>{activeStatus}</span>
              </summary>
              <div className={`specialist-header__body ${stylex.props(agentsStyles.specialistHeaderBody).className ?? ''}`}>
                {detailBadges.length > 0 || active.taskId || turnsBadge ? (
                  <div className={`specialist-header__meta ${stylex.props(agentsStyles.specialistHeaderMeta).className ?? ''}`}>
                    {active.taskId && <span {...stylex.props(activityStyles.mono, viewStyles.detailHandle)}>{active.taskId}</span>}
                    {turnsBadge && <span {...stylex.props(viewStyles.detailTurns)}>{turnsBadge}</span>}
                    {detailBadges.map((badge) => <span key={badge} className={[badge === active.id ? 'mono' : undefined, stylex.props((badge === active.id) && activityStyles.mono).className].filter(Boolean).join(' ')}>{badge}</span>)}
                  </div>
                ) : null}
                {active.mission ? <p className={`specialist-header__mission ${stylex.props(agentsStyles.specialistHeaderMission).className ?? ''}`} title={active.mission}>{active.mission}</p> : null}
                {!matchedDiskTranscript && !active.nativeConfirmed ? <small className={`specialist-header__source ${stylex.props(agentsStyles.specialistHeaderSource).className ?? ''}`}>Showing the parent session&apos;s recorded activity, not a live worker status.</small> : null}
                {!hasUserTurn && active.prompt ? <div className={`specialist-header__prompt scroll-area ${stylex.props(baseStyles.scrollArea, agentsStyles.specialistHeaderPrompt).className ?? ''}`}><MarkdownText variant="prompt" text={active.prompt} /></div> : null}
              </div>
            </details>

            {presentation === 'hub' && onBreakOut && !isBrokenOut ? (
              <div {...stylex.props(viewStyles.headerActions)}>
                <IconButton
                  label={`Break out ${active.agent} into its own tab`}
                  title="Break out into its own dock tab to monitor alongside other agents"
                  size="small"
                  onClick={() => onBreakOut(active.id)}
                >
                  <ArrowSquareOut size={13} />
                </IconButton>
              </div>
            ) : null}

            {presentation === 'tab' && onRedockToHub ? (
              <div {...stylex.props(viewStyles.headerActions)}>
                <ApexButton
                  variant="quiet"
                  compact
                  label={`Return ${active.agent} to Agents`}
                  title="Close this broken-out tab and return to Agents (keeps agent running)"
                  icon={<ArrowCounterClockwise size={12} />}
                  xstyle={viewStyles.actionButton}
                  onClick={() => onRedockToHub(active.id)}
                >
                  Hub
                </ApexButton>
              </div>
            ) : null}
          </div>

          <Reveal instant={instant}>
            {presentation === 'hub' && isBrokenOut && (onFocusBrokenOut || onRedockToHub) ? (
              <div {...stylex.props(viewStyles.brokenOutNotice)} data-specialist-broken-out-notice={active.id}>
                <span>Open in its own dock tab</span>
                <span {...stylex.props(viewStyles.brokenOutNoticeActions)}>
                  {onFocusBrokenOut ? (
                    <ApexButton
                      variant="quiet"
                      compact
                      label={`Focus ${active.agent} tab`}
                      xstyle={viewStyles.actionButton}
                      onClick={() => onFocusBrokenOut(active.id)}
                    >
                      Focus tab
                    </ApexButton>
                  ) : null}
                  {onRedockToHub ? (
                    <ApexButton
                      variant="quiet"
                      compact
                      label={`Return ${active.agent} to Agents`}
                      xstyle={viewStyles.actionButton}
                      onClick={() => onRedockToHub(active.id)}
                    >
                      Return
                    </ApexButton>
                  ) : null}
                </span>
              </div>
            ) : null}
          </Reveal>

          <SpecialistRecoveryBar key={JSON.stringify([sessionKey, active.id, active.taskId, active.nativeConfirmed])} specialist={active} parentSessionFile={sessionKey} models={models} onRetry={onSelect} transcript={matchedDiskTranscript} />
          <SpecialistFiles key={active.id} messages={rawTranscript} cwd={active.cwd ? observedPath(active.cwd, cwd) : cwd} />
          <Reveal instant={instant}>
            {failure ? <div className={`specialist-header__error ${stylex.props(agentsStyles.specialistHeaderError).className ?? ''}`}><WarningCircle size={12} /><span>{failure}</span></div> : null}
          </Reveal>
          <Reveal instant={instant}>
            {isLiveSpecialist(active.status) && active.activity && !matchedDiskTranscript ? <div className={`specialist-header__activity ${stylex.props(agentsStyles.specialistHeaderActivity).className ?? ''}`} title="Activity from the parent's last recorded update"><span>Last observed</span><code>{active.activity}</code></div> : null}
          </Reveal>
        </header>
        <div {...stylex.props(viewStyles.transcriptArea)}>
          <div
            ref={scrollRef}
            className={`inspector-scroll scroll-area specialists-panel__body ${stylex.props(baseStyles.scrollArea, inspectorStyles.inspectorScroll, agentsStyles.specialistsPanelBody).className ?? ''}`}
            onScroll={() => {
              const scroller = scrollRef.current
              if (scroller) {
                const positioned = positionedScrollTopRef.current
                positionedScrollTopRef.current = null
                if (positioned !== null && Math.abs(scroller.scrollTop - positioned) < 1) return
                pinnedToBottomRef.current = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40
                awaitingReportRef.current = false
                setFollowing(pinnedToBottomRef.current)
              }
            }}
          >
            <div className={`specialist-transcript ${stylex.props(agentsStyles.specialistTranscript).className ?? ''}`} aria-label={`${active.agent} session transcript`}>
              {renderedMessages.map((message) => {
                if (message.role === 'user') {
                  const text = message.parts
                    .filter((part): part is Extract<MessagePart, { type: 'text' }> => part.type === 'text')
                    .map((part) => part.text)
                    .join('\n')
                  if (!text) return null
                  return <WorkOrderTurn key={`${active.id}:${message.id}`} text={text} />
                }
                if (message.parts.every((part) => part.type === 'text' && !part.text.trim()) && !message.streaming && !message.errorMessage) return null
                const isAssistant = message.role === 'assistant'
                if (isAssistant) assistantTurnCount += 1
                const reportIndex = report?.messageId === message.id ? report.partIndex : -1
                const reportPart = message.parts[reportIndex]
                const streaming = Boolean(message.streaming && isLiveSpecialist(active.status))
                return (
                  <article key={message.id} className={`specialist-turn specialist-turn--assistant ${stylex.props(agentsStyles.specialistTurn, agentsStyles.specialistTurnAssistant).className ?? ''}`}>
                    {isAssistant && assistantTurnCount > 1 ? <div className={`specialist-turn__divider ${stylex.props(agentsStyles.specialistTurnDivider).className ?? ''}`}><span>Turn {assistantTurnCount}</span></div> : null}
                    {message.errorMessage ? <Banner status="error" role="alert" title={message.errorMessage} className="specialist-header__error" xstyle={agentsStyles.specialistHeaderError} /> : null}
                    <MarkdownScopeContext.Provider value="specialist-assistant">
                      <div className="specialist-turn__content">
                        {renderNarrativeWithActivity(reportIndex < 0 ? message.parts : message.parts.slice(0, reportIndex), message.id, true, true, streaming, 'current-step')}
                        {reportPart?.type === 'text' ? <section className={`specialist-result ${stylex.props(agentsStyles.specialistResult).className ?? ''}`} ref={resultRef}><h3>Result</h3><MarkdownText variant="report" text={reportPart.text} />{renderNarrativeWithActivity(message.parts.slice(reportIndex + 1), `${message.id}-after`, true, true, streaming, 'current-step')}</section> : null}
                      </div>
                    </MarkdownScopeContext.Provider>
                    {streaming && !message.parts.length ? (
                      <div className={`specialist-turn__working ${stylex.props(agentsStyles.specialistTurnWorking).className ?? ''}`}>
                        Awaiting a recorded update…
                      </div>
                    ) : null}
                  </article>
                )
              })}
              {finalReport && !report ? <section className={`specialist-result ${stylex.props(agentsStyles.specialistResult).className ?? ''}`} ref={resultRef}><h3>Result</h3><MarkdownText variant="report" text={finalReport} /></section> : null}
            </div>
          </div>
          <AnimatePresence initial={false}>
            {isLiveSpecialist(active.status) && !following && (
              <FloatingPanel key="jump" {...stylex.props(viewStyles.jump)}>
                <ApexButton
                  xstyle={[agentsStyles.specialistJump]}
                  compact
                  className="specialist-jump"
                  onClick={() => {
                    pinnedToBottomRef.current = true
                    setFollowing(true)
                    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight
                  }}
                >
                  Jump to latest
                </ApexButton>
              </FloatingPanel>
            )}
          </AnimatePresence>
        </div>
        {active.taskId &&
        active.sessionFile?.startsWith('native://') &&
        typeof window !== 'undefined' &&
        typeof window.apex?.specialists?.messageNativeTask === 'function' ? (
          <NativeSubAgentComposer
            key={JSON.stringify([sessionKey, active.id, active.taskId])}
            taskId={active.taskId}
            agent={active.agent}
            live={isLiveSpecialist(active.status)}
            dispatch={(taskId, message) => {
              const sendNative = window.apex.specialists.messageNativeTask as (
                taskId: string,
                message: string,
                parentSessionFile?: string,
                childThreadFile?: string,
              ) => Promise<{ ok: boolean; status: string; error?: string }>
              return sendNative(taskId, message, sessionKey, active.sessionFile)
            }}
            onSent={() => reloadTranscriptRef.current?.()}
            onSendingChange={setComposerSending}
          />
        ) : null}
      </div>
    </MarkdownScopeContext.Provider>
  )
})

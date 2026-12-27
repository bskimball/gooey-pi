import * as stylex from '@stylexjs/stylex'
import { styles as inspectorStyles } from 'apex-ui/styles/inspector.stylex'
import { memo } from 'react'
import { CalendarDots } from '../icons'
import { StatusMark, type StatusMarkState } from '../activity/StatusMark'
import type { AutomationScheduleRecord, GitStatus, HarnessId, RuntimeInfo } from '@/types/api'
import { formatRelative } from '@/lib/data'
import { RunConfigSection } from "./RunConfigSection"
import type { Check as ReadinessCheck, Readiness, Review } from './readiness'
import type { SessionSummary } from './session-summary'
import { SummaryPlan } from './SummaryPlan'
import { SummaryAgentsSection } from './SummaryAgentsSection'

export { extractPiSessionWidgets, summarizeTranscript } from './session-summary'
export type { PiSpecialistSummary, PiTodoItemSummary, TranscriptSummary } from './session-summary'

const CHECK_LABELS: Record<ReadinessCheck['kind'], string> = { test: 'Tests', lint: 'Lint', typecheck: 'Typecheck', build: 'Build', format: 'Format' }
const REVIEW_LABELS: Record<Review['agent'], string> = { oracle: 'Oracle review', inspector: 'Inspector review' }
const changeCountText = (changes: number) => `${changes} later ${changes === 1 ? 'change' : 'changes'}`
const staleSuffix = (changes: number) => changes > 0 ? ` · may be stale (${changeCountText(changes)})` : ''

type RowState = { mark: StatusMarkState; className: string; text: string }

function checkState({ outcome, changesSince }: ReadinessCheck): RowState {
  const stale = changesSince > 0
  switch (outcome) {
    case 'failed': return stale
      ? { mark: 'stale', className: 'is-stale', text: `Needs re-run · prior failure (${changeCountText(changesSince)})` }
      : { mark: 'failed', className: 'is-failed', text: 'Failed' }
    case 'passed': return { mark: 'done', className: stale ? 'is-stale' : '', text: `Passed${staleSuffix(changesSince)}` }
    case 'running': return { mark: 'running', className: stale ? 'is-current is-stale' : 'is-current', text: 'Running' }
    case 'unknown': return { mark: 'stale', className: 'is-stale', text: 'Result unverified' }
  }
}

function reviewState({ verdict, changesSince }: Review): RowState {
  const isPassing = verdict === 'PASS' || verdict === 'ADVISORY'
  if (isPassing) return { mark: 'done', className: changesSince > 0 ? 'is-stale' : '', text: `Verdict ${verdict}${staleSuffix(changesSince)}` }
  if (changesSince > 0) return { mark: 'stale', className: 'is-stale', text: `Needs re-review · prior ${verdict} (${changeCountText(changesSince)})` }
  return { mark: 'failed', className: 'is-failed', text: `Verdict ${verdict}` }
}

function deliveryLine(git: GitStatus): string {
  if (!git.isRepo) return 'Git repository not detected'
  if (git.error) return 'Git status unavailable'
  const changed = new Set(git.files.map((file) => file.path)).size
  if (git.truncated) return `More than ${changed} changed files`
  if (changed) return `${changed} uncommitted ${changed === 1 ? 'file' : 'files'}`
  if (!git.upstream) return 'No uncommitted changes · No upstream configured'
  if (git.ahead === undefined || git.behind === undefined) return 'No uncommitted changes · Upstream sync unknown'
  if (git.ahead > 0 && git.behind > 0) return `${git.ahead} ahead, ${git.behind} behind`
  if (git.ahead > 0) return `${git.ahead} ${git.ahead === 1 ? 'commit' : 'commits'} not pushed`
  if (git.behind > 0) return `${git.behind} ${git.behind === 1 ? 'commit' : 'commits'} behind upstream`
  return 'Clean and up to date with upstream'
}

interface SummaryPanelProps {
  summary: SessionSummary
  readiness: Readiness
  runtime?: RuntimeInfo | null
  harness?: HarnessId
  behaviorMode?: string
  cwd?: string
  sessionKey?: string
  loading?: boolean
  git: GitStatus
  automations: AutomationScheduleRecord[]
  onOpenAutomation(id: string): void
  onOpenSpecialist(id: string): void
}

/** Overview sections that the chat, Composer, and toolbar do not already show: plan, agents, progress, automations. */
export const SummaryPanel = memo(function SummaryPanel({ summary, readiness, runtime, harness, behaviorMode, cwd, sessionKey, loading, git, automations, onOpenAutomation, onOpenSpecialist }: SummaryPanelProps) {
  const { toolCount, todos } = summary
  return (
    <div className={`summary-panel ${stylex.props(inspectorStyles.summaryPanel).className ?? ""}`}>
      <RunConfigSection runtime={runtime} harness={harness} behaviorMode={behaviorMode} cwd={cwd} sessionKey={sessionKey} />
      {todos.length > 0 ? <SummaryPlan key={sessionKey} todos={todos} /> : null}
      <SummaryAgentsSection sessionKey={sessionKey} loading={loading} specialists={summary.specialists} onOpenSpecialist={onOpenSpecialist} />
      <section className={`summary-section ${stylex.props(inspectorStyles.summarySection).className ?? ""}`}><h3>Readiness</h3><div className={`progress-list readiness-list ${stylex.props(inspectorStyles.progressList).className ?? ""}`}>
        {readiness.checks.length || readiness.reviews.length ? null : <div><StatusMark state="pending" size={14} /><span>No checks detected for this task</span></div>}
        {readiness.checks.map((check) => {
          const { mark, className, text } = checkState(check)
          return <div key={check.kind} className={className}><StatusMark state={mark} size={14} /><span>{CHECK_LABELS[check.kind]} · {text}</span></div>
        })}
        {readiness.reviews.map((review) => {
          const { mark, className, text } = reviewState(review)
          return <div key={review.agent} className={className}><StatusMark state={mark} size={14} /><span>{review.label ?? REVIEW_LABELS[review.agent]} · {text}</span></div>
        })}
        <div className={git.files.length ? 'is-current' : ''}><span className={`status-mark-spacer ${stylex.props(inspectorStyles.statusMarkSpacer).className ?? ""}`} aria-hidden="true" /><span>{deliveryLine(git)}</span></div>
        <div><span className={`status-mark-spacer ${stylex.props(inspectorStyles.statusMarkSpacer).className ?? ""}`} aria-hidden="true" /><span>{toolCount} tool {toolCount === 1 ? 'call' : 'calls'} recorded</span></div>
      </div></section>
      {automations.length ? <section className={`summary-section ${stylex.props(inspectorStyles.summarySection).className ?? ""}`}><h3>Automations</h3><div className={`summary-automation-list ${stylex.props(inspectorStyles.summaryAutomationList).className ?? ""}`}>
        {automations.slice(0, 2).map((task) => <button type="button" key={task.id} onClick={() => onOpenAutomation(task.id)}>
          <span className={`summary-automation-icon ${stylex.props(inspectorStyles.summaryAutomationIcon).className ?? ""}`}><CalendarDots size={14}/></span><span><strong>{task.title}</strong><small>{task.status}{task.nextRunAt ? ` · Next ${formatRelative(task.nextRunAt)}` : ''}</small></span>
        </button>)}
        {automations.length > 2 ? <button type="button" className="summary-automation-more" onClick={() => onOpenAutomation(automations[0].id)}>View all {automations.length} automations</button> : null}
      </div></section> : null}
    </div>
  )
})

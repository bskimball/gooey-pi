import { setup, transition, type SnapshotFrom } from 'xstate'
import { cleanDelegatedRole, normalizeNativeToolName } from '@/lib/specialist-records'
import type { MessagePart, TranscriptMessage } from '@/types/api'

export type CheckKind = 'test' | 'lint' | 'typecheck' | 'build' | 'format'
/** 'unknown' means the check ran but its exit status can't be trusted (masked by the shell). */
export type CheckOutcome = 'passed' | 'failed' | 'running' | 'unknown'
export type ReviewAgent = 'oracle' | 'inspector'

export interface Check {
  kind: CheckKind
  outcome: CheckOutcome
  /** Possible workspace changes recorded after this check started. */
  changesSince: number
}

export interface Review {
  agent: ReviewAgent
  label?: string
  verdict: string
  changesSince: number
}

export interface Readiness {
  checks: Check[]
  reviews: Review[]
  /** Index of the last possible workspace change in the flattened parts, or -1. */
  lastEditIndex: number
}

type ToolResultPart = Extract<MessagePart, { type: 'toolResult' }>

/** One check kind's latest outcome. The newest run wins, except that an unverifiable run cannot hide a failure. */
const checkMachine = setup({
  types: { events: {} as { type: 'OBSERVED'; outcome: CheckOutcome } },
  guards: {
    passed: ({ event }) => event.outcome === 'passed',
    failed: ({ event }) => event.outcome === 'failed',
    running: ({ event }) => event.outcome === 'running',
    unknown: ({ event }) => event.outcome === 'unknown',
  },
}).createMachine({
  id: 'readinessCheck',
  initial: 'running',
  on: {
    OBSERVED: [
      { guard: 'passed', target: '.passed' },
      { guard: 'failed', target: '.failed' },
      { guard: 'running', target: '.running' },
      { guard: 'unknown', target: '.unknown' },
    ],
  },
  states: {
    running: {},
    passed: {},
    unknown: {},
    failed: { on: { OBSERVED: [{ guard: 'unknown' }, { guard: 'passed', target: 'passed' }, { guard: 'running', target: 'running' }, { guard: 'failed', target: 'failed' }] } },
  },
})

function observeCheck(previous: SnapshotFrom<typeof checkMachine> | undefined, outcome: CheckOutcome) {
  return transition(checkMachine, previous ?? checkMachine.resolveState({ value: outcome }), { type: 'OBSERVED', outcome })[0]
}

const SHELL_TOOLS = new Set(['bash', 'powershell', 'exec_command', 'commandexecution', 'command', 'shell', 'execute', 'run_command'])
const FILE_MUTATING_TOOLS = new Set(['edit', 'write', 'apply_patch', 'multi_edit', 'file_change', 'filechange', 'write_to_file', 'replace_file_content', 'multi_replace_file_content'])
const TASK_TOOLS = new Set([
  'task',
  'task_start',
  'task_wait',
  'task_status',
  'task_send',
  'task_chain',
  'apex_delegate_task',
  'apex_task_wait',
  'apex_task_status',
  'spawn_agent',
  'spawnagent',
  'start_subagent',
  'async task settled',
  'async-task-settled',
])
const VERDICT_TOOLS = new Set([
  'task',
  'task_wait',
  'task_status',
  'apex_delegate_task',
  'apex_task_wait',
  'apex_task_status',
  'spawn_agent',
  'spawnagent',
  'start_subagent',
  'async task settled',
  'async-task-settled',
])
const RELEVANT_TOOLS = new Set([...SHELL_TOOLS, ...FILE_MUTATING_TOOLS, ...TASK_TOOLS, 'codemode', 'shipping'])
const REVIEW_AGENTS: readonly ReviewAgent[] = ['oracle', 'inspector']
const INSPECTOR_ROLE = /\binspector\b/i
const ORACLE_REVIEW_ROLE = /\b(?:oracle|review(?:er)?|audit(?:or)?)\b/i
const WRITER_AGENTS = new Set(['machinist', 'artisan', 'stevedore', 'scribe', 'picasso'])

function reviewAgentFor(role: string | undefined): ReviewAgent | undefined {
  if (!role) return undefined
  if (INSPECTOR_ROLE.test(role)) return 'inspector'
  if (ORACLE_REVIEW_ROLE.test(role)) return 'oracle'
  return undefined
}
const VERDICT = /^(?:outcome|verdict)\s*[:-]\s*(BLOCK|BLOCKED|PASS|ADVISORY|FAIL)\b/im
const RECEIPT = /\b(?:started|reused)\s+task_\d+\b|^\s*(?:lifecycle|status|state)\s*:\s*running\b/im

const CHECK_KINDS: readonly CheckKind[] = ['test', 'lint', 'typecheck', 'build', 'format']
const RUNNER = '(?:npm|pnpm|yarn|bun)'
const CHECK_PATTERNS: Record<CheckKind, RegExp> = {
  test: new RegExp(`^(?:vitest|jest|pytest|playwright test|bun test|go test|cargo test|node --test|${RUNNER}(?: run)? test(?::[\\w:-]+)?)(?![\\w-])`),
  lint: new RegExp(`^(?:oxlint|eslint|ruff|golangci-lint|biome (?:lint|check)|${RUNNER}(?: run)? lint(?::[\\w:-]+)?|${RUNNER} run check)(?![\\w-])`),
  typecheck: new RegExp(`^(?:tsc|vue-tsc|svelte-check|pyright|mypy|${RUNNER}(?: run)? typecheck(?::[\\w:-]+)?)(?![\\w-])`),
  build: new RegExp(`^(?:vite build|electron-vite build|cargo build|go build|${RUNNER}(?: run)? build(?::[\\w:-]+)?)(?![\\w-])`),
  format: new RegExp(`^(?:(?:oxfmt|prettier)\\b.*(?:\\s|^)(?:--check|-c)|biome format\\b.*(?:\\s|^)--check|${RUNNER} run format(?::check|:[\\w:-]*check[\\w:-]*))(?![\\w-])`),
}
const READ_ONLY_COMMANDS = new Set(['cd', 'pushd', 'popd', 'ls', 'dir', 'cat', 'type', 'head', 'tail', 'grep', 'rg', 'find', 'pwd', 'echo', 'printf', 'wc', 'which', 'where', 'true', ':', 'sleep'])
const READ_ONLY_GIT = new Set(['status', 'diff', 'log', 'show', 'rev-parse'])
const COMMIT_PREVIEW_FLAGS = new Set(['--dry-run', '--short', '--porcelain', '-h', '--help'])
const WRAPPER_RUNNERS = new Set(['npx', 'bunx', 'pnpx'])
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun'])

interface SimpleCommand {
  words: string[]
  next: string | undefined
  redirects: boolean
}

const toolName = (name: string | undefined) => (name ? normalizeNativeToolName(name).toLowerCase() : undefined)

/**
 * A verdict inside a fenced block or blockquote is a quotation of an earlier report, not this result's verdict.
 * An unclosed fence hides everything after it, so a cut-off quotation reads as no verdict rather than a stale one.
 */
function withoutQuotedText(text: string): string {
  const kept: string[] = []
  let fence: string | undefined
  for (const line of text.split(/\r?\n/)) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      const closer = /^\s*(`{3,}|~{3,})\s*$/.exec(line)?.[1]
      if (closer && closer[0] === fence[0] && closer.length >= fence.length) fence = undefined
    } else if (marker) {
      fence = marker
    } else if (!/^\s*>/.test(line)) {
      kept.push(line)
    }
  }
  return kept.join('\n')
}

function parseCommand(command: string): { simple: SimpleCommand[]; opaque: boolean; redirects: boolean } {
  const stripped = command.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, (quoted) => {
    const literal = quoted.slice(1, -1)
    // Keep preview flags recognizable without losing the marker for quoted arguments.
    return COMMIT_PREVIEW_FLAGS.has(literal) ? `""${literal}` : '""'
  })
  const pieces = stripped.split(/(&&|\|\||;|\||\r?\n)/)
  const simple: SimpleCommand[] = []
  for (let i = 0; i < pieces.length; i += 2) {
    const words = pieces[i]
      .trim()
      .split(/\s+/)
      .map((word) => (word.includes('$(') ? word : word.replace(/^\(+|\)+$/g, '')))
      .filter(Boolean)
    const redirects = pieces[i].replace(/\d?>&\d|>\s*(?:\/dev\/null|nul)\b/gi, '').includes('>')
    if (words.length) simple.push({ words, next: pieces[i + 1], redirects })
  }
  return {
    simple,
    // Command substitution and background jobs (a lone `&`) hide the exit status of what they run.
    opaque: /`|\$\(|(?:^|[^&>])&(?![&>])/.test(stripped),
    redirects: simple.some((command) => command.redirects),
  }
}

/** The tool actually invoked, with env assignments, runners, and executable paths removed. */
function invocation(words: readonly string[]): string[] {
  let rest = [...words]
  for (;;) {
    while (rest.length && /^\w+=/.test(rest[0])) rest = rest.slice(1)
    if (!rest.length) return rest
    const first = (rest[0].split(/[\\/]/).pop() ?? '').replace(/\.(?:cmd|exe)$/i, '')
    rest = [first, ...rest.slice(1)]
    if (WRAPPER_RUNNERS.has(first)) {
      rest = rest.slice(1)
      while (rest[0]?.startsWith('-')) rest = rest.slice(1)
      continue
    }
    if (PACKAGE_MANAGERS.has(first) && ['exec', 'x', 'dlx'].includes(rest[1])) {
      rest = rest.slice(2)
      continue
    }
    if (/^(?:python3?|py)$/.test(first) && rest[1] === '-m') {
      rest = rest.slice(2)
      continue
    }
    return rest
  }
}

function checkKindsOf(words: readonly string[]): CheckKind[] {
  const text = invocation(words).join(' ')
  return CHECK_KINDS.filter((kind) => CHECK_PATTERNS[kind].test(text))
}

function isReadOnly(words: readonly string[]): boolean {
  const call = invocation(words)
  const [first, second] = call
  if (!first) return true
  // Quoted arguments are blanked before matching, so a quoted flag such as "--fix" cannot be ruled out.
  if (checkKindsOf(words).length) return !call.some((word) => word.includes('""') || /^(?:--fix\b.*|--write|-w|--update|-u|--update-snapshots?)$/.test(word))
  if (first === 'find') return !call.some((word) => word === '-delete' || word.startsWith('-exec'))
  if (first === 'git') return READ_ONLY_GIT.has(second) || (second === 'branch' && call.slice(2).every((word) => word.startsWith('-')))
  if (first === 'node' || first === 'npm') return second === '-v' || second === '--version'
  return READ_ONLY_COMMANDS.has(first)
}

function isGitCommit(words: readonly string[]): boolean {
  const [first, subcommand, ...args] = invocation(words)
  if (first !== 'git' || subcommand !== 'commit') return false
  for (let i = 0; i < args.length; i += 1) {
    const word = args[i].replace(/^""/, '')
    if (word === '--') break
    if (COMMIT_PREVIEW_FLAGS.has(word)) return false
    if (word === '-m' || word === '--message') i += 1
  }
  return true
}

function isTaskBoundary(message: TranscriptMessage): boolean {
  return message.role === 'user' && message.steerState === undefined && message.kind !== 'steer-read-marker'
}

export function isReadinessPart(part: MessagePart): boolean {
  if (part.type === 'toolCall') return RELEVANT_TOOLS.has(toolName(part.name) ?? '')
  if (part.type === 'toolResult') return part.name === undefined || RELEVANT_TOOLS.has(toolName(part.name) ?? '')
  return false
}

function pairResults(parts: readonly MessagePart[]): Map<number, { part: ToolResultPart; index: number }> {
  const paired = new Map<number, { part: ToolResultPart; index: number }>()
  const runs = new Map<string, { openCalls: number[]; results: { part: ToolResultPart; index: number }[] }>()
  const pendingOrder: string[] = []

  const getRun = (name: string) => {
    let run = runs.get(name)
    if (!run) {
      run = { openCalls: [], results: [] }
      runs.set(name, run)
    }
    return run
  }

  const flush = (name: string, hasLaterCall: boolean) => {
    const run = runs.get(name)
    if (!run) return
    const { openCalls, results } = run
    const m = openCalls.length
    const n = results.length
    if (m > 0 && n > 0) {
      if (n >= m || !hasLaterCall) {
        const count = Math.min(m, n)
        for (let i = 0; i < count; i += 1) paired.set(openCalls[i], results[i])
      } else {
        for (let i = 0; i < n; i += 1) paired.set(openCalls[m - n + i], results[i])
      }
    }
    run.openCalls = []
    run.results = []
  }

  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]
    if (part.type === 'toolCall') {
      const name = toolName(part.name) ?? ''
      const run = getRun(name)
      if (run.results.length > 0) flush(name, true)
      run.openCalls.push(index)
      pendingOrder.push(name)
    } else if (part.type === 'toolResult') {
      const explicitName = toolName(part.name)
      let targetName = explicitName
      if (targetName === undefined) {
        const pendingIdx = pendingOrder.findIndex((candidate) => {
          const run = runs.get(candidate)
          return run !== undefined && run.results.length < run.openCalls.length
        })
        if (pendingIdx !== -1) targetName = pendingOrder.splice(pendingIdx, 1)[0]
      } else {
        const pendingIdx = pendingOrder.indexOf(targetName)
        if (pendingIdx !== -1) pendingOrder.splice(pendingIdx, 1)
      }
      if (targetName !== undefined) getRun(targetName).results.push({ part, index })
    }
  }

  for (const name of runs.keys()) flush(name, false)
  return paired
}

function exitCodes(result: ToolResultPart): number[] {
  const codes = [...result.text.matchAll(/exited with code (\d+)/gi)].map((match) => Number(match[1]))
  const details = result.details && typeof result.details === 'object' ? (result.details as Record<string, unknown>).exitCode : undefined
  if (typeof details === 'number') codes.push(details)
  return codes
}

function shellOutcome(result: ToolResultPart | undefined): CheckOutcome {
  if (!result || result.streaming) return 'running'
  return result.isError || exitCodes(result).some((code) => code !== 0) ? 'failed' : 'passed'
}

/** A pass counts only when every later command is a non-mutating check joined by `&&`. */
function checkOutcome(command: ReturnType<typeof parseCommand>, position: number, outcome: CheckOutcome): CheckOutcome {
  if (outcome !== 'passed') return outcome
  const { simple, opaque, redirects } = command
  const masked = opaque || simple.slice(position).some(({ next }) => next === '||' || next === '|')
  const chainedWithAnd = simple.slice(position, -1).every(({ next }) => next === '&&')
  const onlyChecksFollow = simple.slice(position + 1).every((later) => checkKindsOf(later.words).length > 0 && isReadOnly(later.words))
  return !masked && !redirects && chainedWithAnd && onlyChecksFollow ? 'passed' : 'unknown'
}

function extractCodemodeCommands(code: string): string[] {
  const commands: string[] = []
  const pattern = /\btools\.(?:bash|powershell)\s*\(\s*\{[^}]*?\bcommand\s*:\s*(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|`((?:\\.|[^`$\\])*)`)/gs
  for (const match of code.matchAll(pattern)) {
    const raw = match[1] ?? match[2] ?? match[3]
    if (raw !== undefined) commands.push(raw.replace(/\\(['"`\\])/g, '$1'))
  }
  return commands
}

export function extractReadiness(messages: TranscriptMessage[]): Readiness {
  const parts: MessagePart[] = []
  const boundaries: number[] = []
  for (const message of messages) {
    if (isTaskBoundary(message)) boundaries.push(parts.length)
    if (Array.isArray(message.parts)) for (const part of message.parts) parts.push(part)
  }
  return readinessFromParts(parts, boundaries)
}

function parseJsonPayload(result: ToolResultPart | undefined): Record<string, unknown> | undefined {
  if (!result) return undefined
  const raw = result.text.trim()
  if (!raw.startsWith('{') || !raw.endsWith('}')) return undefined
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

function receiptWorkerId(result: ToolResultPart | undefined): string | undefined {
  const details: unknown = result?.details
  const worker = details && typeof details === 'object' && 'worker' in details ? details.worker : undefined
  if (worker && typeof worker === 'object' && 'id' in worker && typeof worker.id === 'string') return worker.id
  const payload = parseJsonPayload(result)
  return typeof payload?.taskId === 'string' ? payload.taskId : undefined
}

function settledWorkerIds(name: string, result: ToolResultPart | undefined): string[] {
  if (!result) return []
  if (name === 'async task settled' || name === 'async-task-settled') {
    return [...result.text.matchAll(/^(task_\d+):\s*settled\b/gm)].map((match) => match[1])
  }
  const payload = parseJsonPayload(result)
  if (Array.isArray(payload?.settled)) {
    return payload.settled.flatMap((entry) =>
      entry && typeof entry === 'object' && typeof (entry as Record<string, unknown>).taskId === 'string'
        ? [(entry as Record<string, unknown>).taskId as string]
        : [],
    )
  }
  const detailsWorker = receiptWorkerId(result)
  if (detailsWorker !== undefined) return [detailsWorker]
  const matched = /^((?:n)?task_\d+)\b/m.exec(result.text)?.[1]
  return matched ? [matched] : []
}

function agentsOf(name: string, args: Record<string, unknown> | undefined, workerAgents: ReadonlyMap<string, string>, result: ToolResultPart | undefined): string[] {
  if (typeof args?.agent === 'string') return [args.agent.trim()]
  if (typeof args?.role === 'string') return [args.role.trim()]
  if (typeof args?.subagent_type === 'string') return [args.subagent_type.trim()]
  if (typeof args?.agent_type === 'string') return [args.agent_type.trim()]
  if (typeof args?.id === 'string') return [workerAgents.get(args.id)].filter((agent): agent is string => agent !== undefined)
  if (typeof args?.taskId === 'string') return [workerAgents.get(args.taskId)].filter((agent): agent is string => agent !== undefined)
  if (Array.isArray(args?.ids) || Array.isArray(args?.taskIds) || name === 'async task settled' || name === 'async-task-settled') {
    return settledWorkerIds(name, result)
      .map((id) => workerAgents.get(id))
      .filter((agent): agent is string => agent !== undefined)
  }
  if (!Array.isArray(args?.steps)) return []
  return args.steps.flatMap((step: unknown) => {
    const agent = step && typeof step === 'object' ? (step as Record<string, unknown>).agent : undefined
    return typeof agent === 'string' ? [agent.trim()] : []
  })
}

function readinessFromParts(parts: readonly MessagePart[], boundaries: readonly number[]): Readiness {
  const pairedResults = pairResults(parts)
  const taskBoundaries = new Set(boundaries)
  const changeIndexes: number[] = []
  const latestChecks = new Map<CheckKind, { state: SnapshotFrom<typeof checkMachine>; index: number }>()
  const latestReviews = new Map<ReviewAgent, { verdict: string; index: number; label?: string }>()
  const workerAgents = new Map<string, string>()

  const reset = () => {
    latestChecks.clear()
    latestReviews.clear()
    changeIndexes.length = 0
  }

  const applyCommand = (command: string, result: ToolResultPart | undefined, index: number) => {
    const parsed = parseCommand(command)
    const { simple, opaque } = parsed
    const outcome = shellOutcome(result)
    let workspaceChanged = opaque
    simple.forEach(({ words, redirects }, position) => {
      if (outcome === 'passed' && !opaque && isGitCommit(words) && !simple.slice(position).some(({ next }) => next === '||')) {
        reset()
        workspaceChanged = false
        return
      }
      const kinds = checkKindsOf(words)
      if (kinds.length) {
        const observed = checkOutcome(parsed, position, outcome)
        for (const kind of kinds) {
          const previous = latestChecks.get(kind)
          const state = observeCheck(previous?.state, observed)
          // A suppressed run keeps the failure's position, so later changes still count against it.
          if (state.value === observed) latestChecks.set(kind, { state, index })
        }
      }
      workspaceChanged ||= redirects || !isReadOnly(words)
    })
    if (workspaceChanged) changeIndexes.push(index)
  }

  // A boundary at parts.length still resets readiness, even before any new tool runs.
  for (let index = 0; index <= parts.length; index += 1) {
    if (taskBoundaries.has(index)) reset()
    const part = parts[index]
    if (part?.type !== 'toolCall') continue
    const name = toolName(part.name) ?? ''
    const args = part.args && typeof part.args === 'object' ? (part.args as Record<string, unknown>) : undefined
    const shellCommand = typeof args?.command === 'string'
      ? args.command
      : typeof args?.cmd === 'string'
        ? args.cmd
        : typeof args?.CommandLine === 'string'
          ? args.CommandLine
          : undefined
    if (FILE_MUTATING_TOOLS.has(name)) {
      changeIndexes.push(index)
    } else if (SHELL_TOOLS.has(name) && shellCommand) {
      applyCommand(shellCommand, pairedResults.get(index)?.part, index)
    } else if (name === 'codemode' && typeof args?.code === 'string') {
      const found = pairedResults.get(index)
      for (const command of extractCodemodeCommands(args.code)) applyCommand(command, found?.part, index)
    } else if (name === 'shipping' && (args?.operation === 'commit' || args?.operation === 'land')) {
      const result = pairedResults.get(index)?.part
      if (result && !result.streaming && !result.isError) reset()
    } else if (TASK_TOOLS.has(name)) {
      const found = pairedResults.get(index)
      const startedRole = typeof args?.agent === 'string'
        ? args.agent
        : typeof args?.role === 'string'
          ? args.role
          : typeof args?.subagent_type === 'string'
            ? args.subagent_type
            : typeof args?.agent_type === 'string'
              ? args.agent_type
              : undefined
      if ((name === 'task_start' || name === 'apex_delegate_task') && startedRole && found) {
        const started = receiptWorkerId(found.part) ?? /\b(?:started|reused)\s+((?:n)?task_\d+)\b/i.exec(found.part.text)?.[1]
        if (started !== undefined) workerAgents.set(started, startedRole.trim())
      }
      const agents = agentsOf(name, args, workerAgents, found?.part)
      if (agents.some((agent) => WRITER_AGENTS.has(agent.toLowerCase()))) changeIndexes.push(found?.index ?? index)
      const reviewRole = agents.find((agent) => reviewAgentFor(agent) !== undefined)
      const reviewAgent = reviewAgentFor(reviewRole)
      if (VERDICT_TOOLS.has(name) && reviewAgent && found && !found.part.streaming && !RECEIPT.test(found.part.text)) {
        const payload = parseJsonPayload(found.part)
        const settledText = typeof payload?.report === 'string'
          ? payload.report
          : Array.isArray(payload?.settled)
            ? payload.settled
                .map((entry) => (entry && typeof entry === 'object' && typeof (entry as Record<string, unknown>).report === 'string' ? (entry as Record<string, unknown>).report as string : ''))
                .filter(Boolean)
                .join('\n')
            : found.part.text
        const verdict = VERDICT.exec(withoutQuotedText(settledText))?.[1]
        if (verdict) {
          const rawLabel = reviewRole ? cleanDelegatedRole(reviewRole) : undefined
          const label = rawLabel && !REVIEW_AGENTS.includes(rawLabel.toLowerCase() as ReviewAgent) ? rawLabel : undefined
          latestReviews.set(reviewAgent, { verdict: verdict.toUpperCase(), index, ...(label ? { label } : {}) })
        }
      }
    }
  }

  const changesAfter = (index: number) => new Set(changeIndexes.filter((change) => change > index)).size
  return {
    checks: CHECK_KINDS.flatMap((kind) => {
      const latest = latestChecks.get(kind)
      return latest ? [{ kind, outcome: latest.state.value as CheckOutcome, changesSince: changesAfter(latest.index) }] : []
    }),
    reviews: REVIEW_AGENTS.flatMap((agent) => {
      const latest = latestReviews.get(agent)
      return latest ? [{ agent, ...(latest.label ? { label: latest.label } : {}), verdict: latest.verdict, changesSince: changesAfter(latest.index) }] : []
    }),
    lastEditIndex: changeIndexes.length ? Math.max(...changeIndexes) : -1,
  }
}

const sameItems = <T>(left: readonly T[], right: readonly T[]) => left.length === right.length && left.every((item, index) => item === right[index])

/** Per-inspector selector: keeps its identity until relevant tool parts or task boundaries change. */
export function createReadinessSelector() {
  const perMessage = new Map<string, { message: TranscriptMessage; parts: MessagePart[] }>()
  let lastParts: MessagePart[] = []
  let lastBoundaries: number[] = []
  let readiness: Readiness = { checks: [], reviews: [], lastEditIndex: -1 }
  return (messages: TranscriptMessage[]): Readiness => {
    const next = new Map<string, { message: TranscriptMessage; parts: MessagePart[] }>()
    const collected: MessagePart[] = []
    const boundaries: number[] = []
    for (const message of messages) {
      if (isTaskBoundary(message)) boundaries.push(collected.length)
      const cached = perMessage.get(message.id)
      let entry = cached?.message === message ? cached : undefined
      if (!entry) {
        const relevant = (Array.isArray(message.parts) ? message.parts : []).filter(isReadinessPart)
        entry = { message, parts: cached && sameItems(cached.parts, relevant) ? cached.parts : relevant }
      }
      next.set(message.id, entry)
      collected.push(...entry.parts)
    }
    perMessage.clear()
    for (const [id, entry] of next) perMessage.set(id, entry)
    if (!sameItems(lastParts, collected) || !sameItems(lastBoundaries, boundaries)) {
      lastParts = collected
      lastBoundaries = boundaries
      readiness = readinessFromParts(collected, boundaries)
    }
    return readiness
  }
}

import * as stylex from '@stylexjs/stylex'
import { styles as transcriptStyles } from 'apex-ui/styles/transcript.stylex'
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import { AnimatePresence, motion } from 'motion/react'
import { collapseMotionProps, Reveal, SurfaceSwap, useInstantMotion } from '../ContentMotion'
import { Fragment, useMemo, useState } from 'react'
import { annotateWordDiffs, buildSplitDiffRows, type EnrichedDiffLine } from '@/lib/word-diff'
import type { MessagePart } from '@/types/api'
import { Segmented } from '@/components/ui'

type ToolCall = Extract<MessagePart, { type: 'toolCall' }>
type ToolResult = Extract<MessagePart, { type: 'toolResult' }>

export type DiffLine = Pick<EnrichedDiffLine, 'kind' | 'text'>

const styles = stylex.create({
  lines: { display: 'block', width: 'max-content', minWidth: '100%' },
  extra: { display: 'block' },
})

const PREVIEW_LINES = 10
/** Bounds the DOM for very large writes; the line counts still cover the whole change. */
const MAX_RENDERED_LINES = 1_000

export const isEditTool = (name: string) =>
  /^(?:edit|write|file_?change|apply_patch|multi_edit|write_to_file|replace_file_content|multi_replace_file_content)$/i.test(name)

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

const lines = (value: string) => value.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')

/** Parses a unified diff string, dropping file headers; hunk markers read as gaps. */
function parseDiff(diff: string): DiffLine[] {
  return lines(diff).flatMap((line): DiffLine[] => {
    if (line.startsWith('+++') || line.startsWith('---')) return []
    if (line.startsWith('@@')) return [{ kind: 'gap', text: line }]
    if (line.startsWith('+')) return [{ kind: 'add', text: line.slice(1) }]
    if (line.startsWith('-')) return [{ kind: 'remove', text: line.slice(1) }]
    return [{ kind: 'context', text: line.startsWith(' ') ? line.slice(1) : line }]
  })
}

/** Line diff of one replacement: shared head and tail collapse to one line of context on each side. */
function replacementDiff(oldText: string, newText: string): DiffLine[] {
  const before = oldText ? lines(oldText) : []
  const after = newText ? lines(newText) : []
  let head = 0
  while (head < before.length && head < after.length && before[head] === after[head]) head += 1
  let tail = 0
  while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1
  return [
    ...(head ? [{ kind: 'context' as const, text: before[head - 1] }] : []),
    ...before.slice(head, before.length - tail).map((text) => ({ kind: 'remove' as const, text })),
    ...after.slice(head, after.length - tail).map((text) => ({ kind: 'add' as const, text })),
    ...(tail ? [{ kind: 'context' as const, text: before[before.length - tail] }] : []),
  ]
}

/** The change an edit or write call made, from the tool's own diff when it reported one, else from its arguments. */
export function editDiffLines(part: ToolCall, result?: ToolResult): DiffLine[] {
  const diff = record(result?.details)?.diff
  if (typeof diff === 'string' && diff.trim()) return parseDiff(diff)
  const args = record(part.args)
  if (!args) return []
  if (Array.isArray(args.changes)) {
    const changes = args.changes.map(record).filter((change): change is Record<string, unknown> => Boolean(change))
    const showFileHeaders = changes.length > 1
    return changes.flatMap((change, index): DiffLine[] => {
      let body: DiffLine[] = []
      if (typeof change.diff === 'string' && change.diff.trim()) {
        body = parseDiff(change.diff)
      } else if (typeof change.oldText === 'string' && typeof change.newText === 'string') {
        body = replacementDiff(change.oldText, change.newText)
      } else if (typeof change.content === 'string') {
        body = replacementDiff('', change.content)
      }
      if (!body.length) return []
      const filePath = typeof change.path === 'string' && change.path.trim() ? change.path.trim() : undefined
      if (showFileHeaders && filePath) return [{ kind: 'gap', text: filePath }, ...body]
      return index ? [{ kind: 'gap', text: '⋯' }, ...body] : body
    })
  }
  if (typeof args.diff === 'string' && args.diff.trim()) return parseDiff(args.diff)
  if (/^(?:write|write_to_file)$/i.test(part.name)) {
    const content = typeof args.content === 'string'
      ? args.content
      : typeof args.CodeContent === 'string'
        ? args.CodeContent
        : undefined
    return content !== undefined ? replacementDiff('', content) : []
  }
  if (Array.isArray(args.ReplacementChunks)) {
    return args.ReplacementChunks.map(record).flatMap((chunk, index): DiffLine[] => {
      if (typeof chunk?.TargetContent !== 'string' || typeof chunk.ReplacementContent !== 'string') return []
      const change = replacementDiff(chunk.TargetContent, chunk.ReplacementContent)
      return index && change.length ? [{ kind: 'gap', text: '⋯' }, ...change] : change
    })
  }
  if (typeof args.TargetContent === 'string' && typeof args.ReplacementContent === 'string') {
    return replacementDiff(args.TargetContent, args.ReplacementContent)
  }
  const edits = Array.isArray(args.edits) ? args.edits.map(record) : [args]
  return edits.flatMap((edit, index) => {
    const before = typeof edit?.oldText === 'string' ? edit.oldText : typeof edit?.old_string === 'string' ? edit.old_string : undefined
    const after = typeof edit?.newText === 'string' ? edit.newText : typeof edit?.new_string === 'string' ? edit.new_string : undefined
    if (before === undefined || after === undefined) return []
    const change = replacementDiff(before, after)
    return index && change.length ? [{ kind: 'gap' as const, text: '⋯' }, ...change] : change
  })
}

export function diffCounts(diff: DiffLine[]): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  for (const line of diff) {
    if (line.kind === 'add') additions += 1
    else if (line.kind === 'remove') deletions += 1
  }
  return { additions, deletions }
}

const SIGNS: Record<DiffLine['kind'], string> = { add: '+', remove: '−', context: ' ', gap: ' ' }

export type DiffMode = 'unified' | 'split'

const DIFF_MODES: Array<{ value: DiffMode; label: string }> = [{ value: 'unified', label: 'Unified' }, { value: 'split', label: 'Split' }]

export function DiffModeToggle({ mode, onChange }: { mode: DiffMode; onChange(mode: DiffMode): void }) {
  return <Segmented value={mode} options={DIFF_MODES} label="Diff view mode" onChange={onChange} />
}

export function DiffWords({ line }: { line: EnrichedDiffLine }) {
  return line.segments?.map((segment, index) => segment.changed
    ? <mark key={index} {...stylex.props(transcriptStyles.activityEditDiffWord, line.kind === 'add' ? transcriptStyles.activityEditDiffWordAdd : transcriptStyles.activityEditDiffWordRemove)}>{segment.text}</mark>
    : segment.text) ?? line.text
}

function EditLine({ line, right = false }: { line?: EnrichedDiffLine; right?: boolean }) {
  const divider = right && transcriptStyles.activityEditDiffDivider
  if (!line) return <span aria-hidden="true" {...stylex.props(transcriptStyles.activityEditDiffEmpty, divider)} />
  const { kind } = line
  const props = stylex.props(transcriptStyles.activityEditDiffLine, kind === 'add' && transcriptStyles.activityEditDiffLineIsAdd,
    kind === 'remove' && transcriptStyles.activityEditDiffLineIsRemove, kind === 'gap' && transcriptStyles.activityEditDiffLineIsGap, divider)
  return <span className={`activity-edit-diff__line is-${kind} ${props.className ?? ''}`}>
    <span className={`activity-edit-diff__sign ${stylex.props(transcriptStyles.activityEditDiffSign).className ?? ''}`} aria-hidden="true">{SIGNS[kind]}</span>
    <span className={`sr-only ${stylex.props(baseStyles.srOnly).className ?? ''}`}>{kind === 'add' ? 'added: ' : kind === 'remove' ? 'removed: ' : ''}</span>
    <DiffWords line={line} />
  </span>
}

export function EditDiff({ diff, id }: { diff: DiffLine[]; id?: string }) {
  const [expanded, setExpanded] = useState(false)
  const [mode, setMode] = useState<DiffMode>('unified')
  const annotated = useMemo(() => annotateWordDiffs(diff.slice(0, MAX_RENDERED_LINES)), [diff])
  const canSplit = diff.some((line) => line.kind === 'add') && diff.some((line) => line.kind === 'remove')
  const split = canSplit && mode === 'split'
  const instant = useInstantMotion()
  const rows = split ? buildSplitDiffRows(annotated) : []
  // Keep the preview and the extra rows in one intrinsic-width track, including in split mode.
  const renderLines = (from: number, to?: number) => split
    ? rows.slice(from, to).map((row, index) => row.gap !== undefined
      ? <EditLine key={index} line={{ kind: 'gap', text: row.gap }} />
      : <Fragment key={index}><EditLine line={row.left} /><EditLine line={row.right} right /></Fragment>)
    : annotated.slice(from, to).map((line, index) => <EditLine key={index} line={line} />)
  const hasExtra = (split ? rows.length : annotated.length) > PREVIEW_LINES
  return <div className={`activity-edit-diff ${stylex.props(transcriptStyles.activityEditDiff).className ?? ''}`} id={id}>
    {canSplit && <DiffModeToggle mode={mode} onChange={setMode} />}
    <SurfaceSwap contentKey={mode} instant={instant}>
      <pre className={`activity-edit-diff__lines ${stylex.props(transcriptStyles.activityEditDiffLines).className ?? ''}`}>
        <span {...stylex.props(styles.lines)}>
          <span {...stylex.props(styles.extra, split && transcriptStyles.activityEditDiffGrid)}>{renderLines(0, PREVIEW_LINES)}</span>
          <AnimatePresence initial={false}>
            {expanded && hasExtra && (
              <motion.span {...stylex.props(styles.extra, split && transcriptStyles.activityEditDiffGrid)} {...collapseMotionProps(instant)}>
                {renderLines(PREVIEW_LINES)}
              </motion.span>
            )}
          </AnimatePresence>
        </span>
      </pre>
    </SurfaceSwap>
    {(hasExtra || diff.length > MAX_RENDERED_LINES) && <button type="button" aria-expanded={expanded} className={`activity-edit-diff__more ${stylex.props(transcriptStyles.activityEditDiffMore).className ?? ''}`} onClick={() => setExpanded(!expanded)}>{expanded ? 'Show fewer lines' : `Show all ${diff.length} diff lines ▸`}</button>}
    <Reveal instant={instant}>{expanded && diff.length > MAX_RENDERED_LINES ? <p className={`activity-edit-diff__note ${stylex.props(transcriptStyles.activityEditDiffNote).className ?? ""}`}>{diff.length - MAX_RENDERED_LINES} more lines not shown</p> : null}</Reveal>
  </div>
}

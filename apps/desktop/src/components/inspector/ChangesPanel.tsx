import * as stylex from '@stylexjs/stylex'
import { styles as inspectorStyles } from 'apex-ui/styles/inspector.stylex'
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import { styles as activityStyles } from 'apex-ui/styles/activity.stylex'
import { styles as overlaysStyles } from 'apex-ui/styles/overlays.stylex'
import { ArrowsClockwise, ArrowUUpLeft, Check, CircleNotch, Code, File, FileCode, GitBranch, MagnifyingGlass, Plus, Sparkle } from '../icons'
import { assign, fromPromise, setup } from 'xstate'
import { arrivalMotionProps, SurfaceSwap, useInstantMotion } from '../ContentMotion'
import { AnimatePresence, motion } from 'motion/react'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { buildSplitDiffRows, parseUnifiedDiffWithLineNumbers, type EnrichedDiffLine } from '@/lib/word-diff'
import { DiffModeToggle, DiffWords, type DiffMode } from '../transcript/edit-diff'
import { useMachine } from '@xstate/react'
import { errorMessage } from '@/lib/errors'
import type { EditorActions } from './editorPanelMachine'
import type { GitStatus, HarnessId, ProjectRepositorySummary } from '@/types/api'
import { boundLines } from '@/lib/render-bounds'
import { Banner } from '@astryxdesign/core/Banner'
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput'
import { TextInput } from '@astryxdesign/core/TextInput'
import { EmptyState, ApexButton, IconButton, Modal } from '../ui'
import { Selector } from '@astryxdesign/core/Selector'
import { useTaskWorkflowContext } from '@/lib/task-context'
import { DiffReviewControls, FindBar } from './DiffReviewControls'
import { changesPanelMachine, diffFingerprint, isFileViewed, type PanelSend } from './changesPanelMachine'
import { ContextExcerpt } from '../ContextExcerpt'

const MAX_RENDERED_DIFF_CHARACTERS = 2 * 1024 * 1024
const MAX_RENDERED_DIFF_LINES = 4_000

const styles = stylex.create({
  toolbar: {
    flexWrap: 'wrap',
    columnGap: 6,
    paddingTop: 0,
    paddingBottom: 0,
    paddingRight: 8,
    borderBottomColor: 'var(--border-subtle)',
  },
  commentLine: { gridTemplateColumns: '20px 36px minmax(0, 1fr)' },
  plus: { width: 18, height: 17, minHeight: 0, padding: 0, opacity: { default: 0.6, ':hover': 1 } },
  current: { backgroundColor: '#ffab46', color: '#161616' },
  result: { backgroundColor: '#ffeb88', color: '#161616' },
  branch: { minWidth: 0, color: 'var(--text-secondary)', whiteSpace: 'nowrap' },
  branchName: { fontSize: 'var(--fs-meta)', fontWeight: 500 },
  scope: { display: 'flex', alignSelf: 'stretch', columnGap: 10, marginRight: 6 },
  scopeButton: {
    paddingInline: 2,
    paddingTop: 2,
    borderBottomWidth: 2,
    borderBottomStyle: 'solid',
    borderBottomColor: 'transparent',
    backgroundColor: 'transparent',
    fontSize: 'var(--fs-meta)',
    fontWeight: 550,
    color: { default: 'var(--text-secondary)', ':hover': 'var(--text)' },
    ':focus-visible': { outline: '2px solid var(--focus)', outlineOffset: -2 },
  },
  selectedScope: { color: 'var(--text)', borderBottomColor: 'var(--interaction-accent, var(--apex))' },
  fileRow: { width: '100%', textAlign: 'left', justifyContent: 'start', paddingInline: 7 },
  fileLabel: { width: '100%', minWidth: 0, display: 'grid', gridTemplateColumns: '14px minmax(0, 1fr) auto auto 16px', alignItems: 'center', gap: 5 },
  selectedFile: { backgroundColor: 'var(--surface-hover)' },
  viewedFile: { opacity: 0.72 },
  viewedIcon: { color: 'var(--success)' },
  viewedSummary: {
    fontSize: 'var(--fs-micro)',
    color: 'var(--text-tertiary)',
    whiteSpace: 'nowrap',
    fontVariantNumeric: 'tabular-nums',
  },
  viewedToggle: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    fontSize: 'var(--fs-meta)',
    color: 'var(--text-secondary)',
    whiteSpace: 'nowrap',
    marginRight: 4,
  },
  action: { fontSize: 'var(--fs-meta)', paddingInline: 6, whiteSpace: 'nowrap' },
  commit: {
    backgroundColor: {
      default: 'var(--surface-selected)',
      ':hover': 'var(--surface-hover)',
      ':disabled': 'transparent',
    },
  },
  body: {
    gridTemplateColumns: {
      default: 'minmax(0, 1fr)',
      '@container changes-panel (width > 520px)': {
        default: '190px minmax(0, 1fr)',
        '@media (max-width: 1180px)': '155px minmax(0, 1fr)',
      },
    },
  },
  files: {
    borderRightWidth: { default: 1, '@container changes-panel (max-width: 520px)': 0 },
    borderRightColor: 'var(--border-subtle)',
    borderBottomColor: 'var(--border-subtle)',
  },
  header: {
    // Keep the sticky headers opaque so scrolling content never shows through.
    backgroundColor: 'var(--sidebar)',
    borderBottomWidth: 0,
    paddingRight: 6,
    color: 'var(--text-secondary)',
  },
  fileCount: { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontVariantNumeric: 'tabular-nums' },
  diffPane: { container: 'changes-diff / inline-size' },
  inSearch: { position: 'static' },
  diffHeader: { paddingTop: 5, paddingBottom: 5, columnGap: 6, rowGap: 4 },
  diffPath: {
    flexGrow: 1,
    flexBasis: { default: 0, '@container changes-diff (max-width: 420px)': '100%' },
    minHeight: 22,
  },
  diffActions: { marginLeft: 'auto', columnGap: 2 },
})

function generateCommitSummary(files: GitStatus['files']): string {
  const staged = files.filter((file) => file.staged)
  if (!staged.length) return ''
  const verbs = new Set(staged.map((file) => file.status[0]))
  const verb = verbs.size === 1 && verbs.has('A') ? 'Add' : verbs.size === 1 && verbs.has('D') ? 'Remove' : 'Update'
  const names = staged.map((file) => file.path)
  const description = names.length <= 3 ? names.join(', ').replace(/, ([^,]*)$/, names.length === 2 ? ' and $1' : ', and $1') : `${names.length} files`
  return `${verb} ${description}`
}

function splitFilePath(path: string): { dir: string; name: string } {
  const slash = path.lastIndexOf('/')
  return slash === -1 ? { dir: '', name: path } : { dir: path.slice(0, slash + 1), name: path.slice(slash + 1) }
}

function FilePathLabel({ path }: { path: string }) {
  const { dir, name } = splitFilePath(path)
  return <span className={`changes-file-path ${stylex.props(inspectorStyles.changesFilePath).className ?? ""}`} title={path}>{dir ? <i>{dir}</i> : null}<b>{name}</b></span>
}

const diffPrefix = { add: '+', remove: '-', context: ' ', gap: '' } as const

function displayDiff(text: string) {
  const { lines, truncated } = boundLines(text, MAX_RENDERED_DIFF_CHARACTERS, MAX_RENDERED_DIFF_LINES)
  const parsed = parseUnifiedDiffWithLineNumbers(lines.join('\n'))
  let cursor = 0
  // The parser omits Git metadata. Keep those raw lines so excerpt coordinates
  // still refer to the original patch, including binary and rename-only diffs.
  const displayLines = lines.map((raw): EnrichedDiffLine => {
    const line = raw.replace(/\r$/, '')
    const next = parsed[cursor]
    if (next && line === diffPrefix[next.kind] + next.text) {
      cursor += 1
      return next
    }
    return { kind: 'gap', text: line }
  })
  // A metadata marker between '-' and '+' lines is not a break in a split pair.
  // A patch with no hunks (e.g. a rename) still needs its raw metadata shown.
  return { displayLines, splitLines: parsed.length ? parsed : displayLines, truncated }
}

interface Cell {
  line?: EnrichedDiffLine
  number?: number
  side?: 'left' | 'right'
  displayLine?: number
}
// Exiting and entering diffs can coexist. Only the newly active mark owns the scroll.
function revealDiffMatch(mark: HTMLElement | null) {
  mark?.scrollIntoView?.({ block: 'center', inline: 'nearest' })
}

function DiffCell({ cell: { line, number, side, displayLine }, path, scope, send, matches, active, query }: {
  cell: Cell; path?: string; scope: string; send: PanelSend
  matches: { index: number; offset: number }[]; active: number; query: string
}) {
  const divider = side === 'right' && inspectorStyles.diffSplitDivider
  if (!line) return <span aria-hidden="true" {...stylex.props(inspectorStyles.diffSplitEmpty, divider)} />
  const hunk = line.kind === 'gap' && line.text.startsWith('@@')
  const modifier = hunk ? 'hunk' : line.kind === 'add' || line.kind === 'remove' ? line.kind : undefined
  const props = stylex.props(inspectorStyles.diffLine, side && inspectorStyles.diffSplitCell, divider,
    line.kind === 'gap' && inspectorStyles.diffSplitFullWidth, hunk && inspectorStyles.diffLineHunk,
    line.kind === 'add' && inspectorStyles.diffLineAdd, line.kind === 'remove' && inspectorStyles.diffLineRemove, !!path && styles.commentLine)
  const raw = diffPrefix[line.kind] + line.text
  const location = hunk ? 'hunk ' + line.text.split('@@')[1].trim()
    : side === 'left' || line.kind === 'remove' ? 'old line ' + line.oldLine
    : line.newLine ? 'line ' + line.newLine : 'patch line ' + (displayLine ?? number)
  const content = matches.length ? matches.flatMap(({ index, offset }, i) => [
    raw.slice(i ? matches[i - 1].offset + query.length : 0, offset),
    <mark key={offset} ref={active === index ? revealDiffMatch : undefined} data-find-active={active === index || undefined} {...stylex.props(active === index ? styles.current : styles.result)}>{raw.slice(offset, offset + query.length)}</mark>,
    i === matches.length - 1 ? raw.slice(offset + query.length) : '',
  ]) : <>{diffPrefix[line.kind]}<DiffWords line={line} /></>
  return <span className={`diff-line ${modifier ? `diff-line--${modifier}` : ''} ${props.className ?? ''}`}
    data-context-line={displayLine} data-context-line-kind={displayLine ? 'diff display lines' : undefined}>
    {path && <IconButton size="small" xstyle={styles.plus} label={'Comment on ' + location} onClick={() => send({
      type: 'COMMENT', anchor: { path, scope, location, snippet: raw.length > 1500 ? raw.slice(0, 1500) + '…' : raw },
    })}><Plus size={12} /></IconButton>}
    <i>{number}</i><code>{content}</code>
  </span>
}

const DiffView = memo(function DiffView({ text, loading, path, scope, mode, query, match, finding, send }: {
  text: string; loading: boolean; path?: string; scope: string; mode: DiffMode; query: string; match: number; finding: boolean; send: PanelSend
}) {
  const instant = useInstantMotion()
  const { displayLines, splitLines, truncated } = useMemo(() => displayDiff(text), [text])
  const workflow = useTaskWorkflowContext()
  const split = mode === 'split'
  const { rows, count } = useMemo(() => {
    const cells: Cell[] = split ? buildSplitDiffRows(splitLines).flatMap<Cell>((row, i) => row.gap !== undefined
      ? [{ line: { kind: 'gap', text: row.gap }, number: i + 1 }]
      : [{ line: row.left, number: row.left?.oldLine, side: 'left' }, { line: row.right, number: row.right?.newLine, side: 'right' }])
      : displayLines.map((line, i) => ({ line, number: i + 1, displayLine: i + 1 }))
    let count = 0
    const needle = query.toLowerCase()
    const rows = cells.map(cell => {
      const matches = []
      if (needle && cell.line) {
        const raw = (diffPrefix[cell.line.kind] + cell.line.text).toLowerCase()
        for (let offset = raw.indexOf(needle); offset >= 0 && count < 5000; offset = raw.indexOf(needle, offset + needle.length)) {
          matches.push({ index: count++, offset })
        }
      }
      return { cell, matches }
    })
    return { rows, count }
  }, [displayLines, splitLines, split, query])
  const active = count ? match % count : 0
  return <>
    <AnimatePresence initial={false}>
      {finding && <FindBar send={send} query={query} match={active} count={count} />}
    </AnimatePresence>
    <SurfaceSwap instant={instant} contentKey={loading ? 'loading' : !text ? 'empty' : JSON.stringify([scope, path])}>
      {loading ? (
        <div className={`diff-loading ${stylex.props(inspectorStyles.diffLoading).className ?? ""}`} role="status"><CircleNotch className={`spin ${stylex.props(activityStyles.spin, overlaysStyles.spin).className ?? ""}`} size={15} aria-hidden="true" /><div className="compact-state"><EmptyState title="Loading diff…">{null}</EmptyState></div></div>
      ) : !text ? (
        <div className={`diff-placeholder ${stylex.props(inspectorStyles.diffPlaceholder).className ?? ''}`}><FileCode size={22} /><span>Select a changed file to inspect its diff.</span></div>
      ) : (
        <ContextExcerpt key={`${path}:${scope}`} source={`Live ${scope} diff`} path={path} text={text}>
          <pre className={`diff-view ${split ? 'diff-view--split' : ''} ${stylex.props(inspectorStyles.diffView, split && inspectorStyles.diffViewSplit).className ?? ''}`}>
            {rows.map((row, index) => <DiffCell key={index} {...row} active={active} query={query} send={send} path={workflow?.sessionFile ? path : undefined} scope={scope} />)}
            {truncated && <span className={`diff-line diff-line--truncated ${stylex.props(inspectorStyles.diffLine, inspectorStyles.diffLineTruncated, inspectorStyles.diffSplitFullWidth).className ?? ''}`}><i>…</i><code>Diff truncated in the desktop view. Open the file or use Git for the complete diff.</code></span>}
          </pre>
        </ContextExcerpt>
      )}
    </SurfaceSwap>
  </>
})

type PanelProps = EditorActions & { repositories?: ProjectRepositorySummary[]; selector?: React.ReactNode; cwd?: string; harness?: HarnessId; git: GitStatus; readOnly?: boolean; onGrantProject?(): Promise<void> | void; onRefreshGit(): Promise<void> | void }
const repositoryStatus = setup({
  types: {} as {
    input: { cwd: string }
    context: { cwd: string; git?: GitStatus }
    events: { type: 'REFRESH' }
  },
  actors: { status: fromPromise<GitStatus, string>(({ input }) => window.apex!.git.status(input)) },
}).createMachine({
  context: ({ input }) => input,
  initial: 'loading',
  states: {
    loading: {
      on: { REFRESH: { target: 'loading', reenter: true } },
      invoke: {
        src: 'status', input: ({ context }) => context.cwd,
        onDone: { target: 'ready', actions: assign({ git: ({ event }) => event.output }) },
        onError: { target: 'ready', actions: assign({ git: ({ event }) => ({ isRepo: true, files: [], error: errorMessage(event.error) }) }) },
      },
    },
    ready: { on: { REFRESH: 'loading' } },
  },
})

function LinkedChanges(props: PanelProps & { cwd: string }) {
  const [state, send] = useMachine(repositoryStatus, { input: { cwd: props.cwd } })
  const git = state.context.git
  if (!git) return <>{props.selector}<span role="status">Loading changes…</span></>
  return <SessionChanges {...props} git={git} onRefreshGit={() => send({ type: 'REFRESH' })}/>
}

export function ChangesPanel(props: PanelProps) {
  const [selected, select] = useState<string>()
  const instant = useInstantMotion()
  const repos = props.repositories ?? []
  if (!repos.length || (repos.length === 1 && (props.git.isRepo || props.cwd === repos[0].path))) return <SessionChanges {...props}/>
  const options = repos.map(repo => ({ value: repo.path, label: repo.name, description: repo.path }))
  if (props.git.isRepo && props.cwd && !repos.some(repo => repo.path === props.cwd)) {
    options.unshift({ value: props.cwd, label: 'Session repository', description: props.cwd })
  }
  const cwd = options.find(option => option.value === selected)?.value ??
    options.find(option => option.value === props.cwd)?.value ?? options[0].value
  const selector = options.length > 1 && <Selector label="Repository" isLabelHidden size="sm" variant="secondary"
    value={cwd} onChange={select} options={options}/>
  return <AnimatePresence initial={false}>
    <motion.div key={cwd} {...stylex.props(inspectorStyles.changesPanel)} {...arrivalMotionProps(instant, true)}>
      {cwd === props.cwd ? <SessionChanges {...props} selector={selector}/> : <LinkedChanges {...props} cwd={cwd} selector={selector}/>}
    </motion.div>
  </AnimatePresence>
}

function SessionChanges(props: PanelProps) {
  const workflow = useTaskWorkflowContext()
  return <Panel key={JSON.stringify([props.cwd, workflow?.sessionFile, props.git.branch])} {...props} />
}

function Panel({ selector, cwd, harness = 'pi', onOpenInEditor, onOpenInVsCode, git, readOnly = false, onGrantProject, onRefreshGit }: PanelProps) {
  const [mode, setMode] = useState<DiffMode>('unified')
  const machine = useMemo(() => changesPanelMachine.provide({ actions: { refreshGit: () => void onRefreshGit() } }), [onRefreshGit])
  const [snapshot, send] = useMachine(machine, {
    input: { cwd, initialSelectedPath: git.files[0]?.path },
  })
  const { scope, selectedPath, diff, commitMessage, confirmUndoTarget, actionError, viewedByFile } = snapshot.context
  const { history, pr, query, match } = snapshot.context
  const historical = scope === 'branch' || scope === 'commits'
  const finding = snapshot.matches({ find: 'open' })
  const diffPane = useRef<HTMLDivElement>(null)
  const openFind = () => {
    if (!finding) return send({ type: 'FIND' })
    const field = diffPane.current?.querySelector<HTMLInputElement>('[role="search"] input')
    field?.focus({ preventScroll: true })
    field?.select()
  }
  const remoteBusy = !snapshot.matches({ remote: 'idle' })
  const loading = snapshot.matches({ catalog: 'reading' }) || snapshot.matches({ diffView: 'loading' })
  const commitOpen = snapshot.matches({ modal: 'commit' })
  const commitSubmitting = snapshot.matches({ modal: { commit: 'submitting' } })
  const confirmUndoOpen = snapshot.matches({ modal: 'confirmUndo' })
  const confirmUndoRestoring = snapshot.matches({ modal: { confirmUndo: 'restoring' } })
  const nextRequestIdRef = useRef(0)
  const visibleFiles = historical ? history.files : git.files.filter((file) => scope === 'staged' ? file.staged : !file.staged)
  const activeFile = visibleFiles.find((file) => file.path === selectedPath)
  const activeSelectedPath = activeFile?.path
  const activeFileRef = useRef(activeFile)
  activeFileRef.current = activeFile
  const activeFingerprint = activeFile ? diffFingerprint(scope, activeFile, diff) : ''
  const activeViewed = activeFile ? isFileViewed(viewedByFile, scope, activeFile, loading ? undefined : diff) : false
  const viewedCount = visibleFiles.reduce((count, file) => (
    count + (isFileViewed(viewedByFile, scope, file, file.path === activeSelectedPath && !loading ? diff : undefined) ? 1 : 0)
  ), 0)

  const target = cwd && activeSelectedPath ? {
    root: cwd, path: activeSelectedPath, fullPath: `${cwd.replace(/[\\/]$/, '')}/${activeSelectedPath}`, harness,
  } : undefined

  useEffect(() => {
    if (!visibleFiles.some((file) => file.path === selectedPath)) {
      const fallback = visibleFiles[0]?.path
      if (fallback !== selectedPath) {
        send({ type: 'SELECT_PATH', path: fallback })
      }
    }
  }, [git.files, history, scope, selectedPath, send])

  useEffect(() => {
    if (!cwd || !activeSelectedPath || !window.apex) {
      const staticDiff = activeSelectedPath ? `diff --git a/${activeSelectedPath} b/${activeSelectedPath}
--- a/${activeSelectedPath}
+++ b/${activeSelectedPath}
@@ -18,3 +18,6 @@
 const workspace = createWorkspace()
+workspace.open()
+workspace.focus()
 return workspace` : ''
      send({
        type: 'DIFF_SET_STATIC',
        diff: staticDiff,
        fingerprint: activeFileRef.current ? diffFingerprint(scope, activeFileRef.current, staticDiff) : undefined,
      })
      return
    }
    let cancelled = false
    nextRequestIdRef.current += 1
    const requestId = nextRequestIdRef.current
    send({ type: 'DIFF_LOAD_START', requestId })
    const request = scope === 'branch'
      ? window.apex.git.branchDiff(cwd, activeSelectedPath).then(result => result.diff ?? result.error ?? '')
      : scope === 'commits'
        ? window.apex.git.commitDiff(cwd, history.sha!, activeSelectedPath).then(result => result.text || result.error || '')
        : window.apex.git.diff(cwd, activeSelectedPath, scope === 'staged').then(result => result.text)
    request.then((value) => {
      if (!cancelled) {
        send({
          type: 'DIFF_LOAD_SUCCESS',
          requestId,
          diff: value,
          fingerprint: activeFileRef.current ? diffFingerprint(scope, activeFileRef.current, value) : undefined,
        })
      }
    }).catch(() => {
      if (!cancelled) send({ type: 'DIFF_LOAD_ERROR', requestId })
    })
    return () => { cancelled = true }
  }, [cwd, activeSelectedPath, scope, history, send])

  const mutate = async (kind: 'stage' | 'unstage' | 'restore', paths: string[]): Promise<boolean> => {
    if (readOnly || !cwd || !window.apex) return false
    send({ type: 'MUTATE_START' })
    try {
      const ok = kind === 'stage'
        ? await window.apex.git.stage(cwd, paths)
        : kind === 'unstage'
          ? await window.apex.git.unstage(cwd, paths)
          : await window.apex.git.restore(cwd, paths)
      if (!ok) throw new Error(`Git could not ${kind} the selected ${paths.length === 1 ? 'file' : 'files'}.`)
      await onRefreshGit()
      return true
    } catch (error) {
      send({ type: 'MUTATE_ERROR', error: errorMessage(error) })
      return false
    }
  }

  const fillCommitSummary = () => {
    send({ type: 'FILL_COMMIT_SUMMARY', summary: generateCommitSummary(git.files) })
  }

  const commit = async () => {
    if (readOnly || !cwd || !commitMessage.trim() || !window.apex) return
    send({ type: 'COMMIT_SUBMIT' })
    try {
      const result = await window.apex.git.commit(cwd, commitMessage.trim())
      if (!result.ok) throw new Error(result.output || 'Git could not create the commit.')
      await onRefreshGit()
      send({ type: 'COMMIT_SUCCESS' })
    } catch (error) {
      send({ type: 'COMMIT_ERROR', error: errorMessage(error) })
    }
  }

  const confirmRestore = async () => {
    if (!confirmUndoTarget || readOnly || !cwd || !window.apex) return
    send({ type: 'CONFIRM_UNDO_SUBMIT' })
    try {
      const ok = await window.apex.git.restore(cwd, [confirmUndoTarget])
      if (!ok) throw new Error('Git could not restore the selected file.')
      await onRefreshGit()
      send({ type: 'CONFIRM_UNDO_SUCCESS' })
    } catch (error) {
      send({ type: 'CONFIRM_UNDO_ERROR', error: errorMessage(error) })
    }
  }

  const [refreshing, setRefreshing] = useState(false)
  const refreshGit = async () => {
    setRefreshing(true)
    try {
      await onRefreshGit()
    } finally {
      send({ type: 'REFRESH_HISTORY' })
      setRefreshing(false)
    }
  }
  const spinning = refreshing || loading

  if (!git.isRepo) return <>{selector}<EmptyState icon={<GitBranch size={24} />} title="No Git repository">Open a project backed by Git to review, stage, and commit changes.</EmptyState></>
  if (git.error) {
    return <>{selector}<EmptyState
      icon={<GitBranch size={24} />}
      title="Git status unavailable"
      action={<ApexButton icon={<ArrowsClockwise className={[spinning ? 'spin' : '', stylex.props(spinning && activityStyles.spin, spinning && overlaysStyles.spin).className].filter(Boolean).join(' ')} size={13} />} onClick={() => void refreshGit()}>Try again</ApexButton>}
    >{git.error}</EmptyState></>
  }
  return (
    <div className={`changes-panel ${stylex.props(inspectorStyles.changesPanel).className ?? ""}`}>
      <div className={`changes-toolbar ${stylex.props(inspectorStyles.changesToolbar, styles.toolbar).className ?? ''}`}>
        {selector}
        <div className={`changes-toolbar__branch ${stylex.props(inspectorStyles.changesToolbarBranch, styles.branch).className ?? ''}`} title={`${git.branch ?? 'Repository'}${git.ahead ? ` · ${git.ahead} ahead` : ''}`}>
          <GitBranch size={13} />
          <strong {...stylex.props(styles.branchName)}>{git.branch ?? 'Repository'}</strong>
        </div>
        <div role="group" aria-label="Diff scope" {...stylex.props(styles.scope)}>
          {(['unstaged', 'staged', 'branch', 'commits'] as const).map(value =>
            <ApexButton key={value} disabled={scope === value && loading} variant="quiet" compact aria-pressed={scope === value} xstyle={[styles.scopeButton, scope === value && styles.selectedScope]} onClick={() => send({ type: 'SET_SCOPE', scope: value })}>
              {value[0].toUpperCase() + value.slice(1)}
            </ApexButton>)}
        </div>
        <ApexButton compact variant="quiet" disabled={readOnly || !cwd || remoteBusy || git.branch?.startsWith('HEAD (')} onClick={() => send({ type: 'PUSH' })}>
          {snapshot.matches({ remote: 'pushing' }) ? 'Pushing…' : 'Push'}{git.ahead ? ' ↑' + git.ahead : ''}
        </ApexButton>
        <ApexButton compact variant="quiet" title={pr ? [pr.title, pr.state, pr.mergeStateStatus, pr.checksSummary].filter(Boolean).join(' · ') : 'Pull request'}
          disabled={readOnly || !cwd || remoteBusy} onClick={() => send({ type: 'PR' })}>
          {snapshot.matches({ remote: 'checking' }) ? 'Checking…' : pr ? 'PR #' + pr.number : 'PR'}
        </ApexButton>
        <ApexButton variant="quiet" compact xstyle={[styles.action, styles.commit]} disabled={readOnly || !git.files.some((file) => file.staged)} onClick={() => send({ type: 'OPEN_COMMIT' })}>Commit</ApexButton>
        <IconButton size="small" label="Refresh changes" onClick={() => void refreshGit()}><ArrowsClockwise className={[spinning ? 'spin' : '', stylex.props(spinning && activityStyles.spin, spinning && overlaysStyles.spin).className].filter(Boolean).join(' ')} size={14} /></IconButton>
      </div>
      {scope === 'commits' && !!history.commits.length && <Selector label="Commit" value={history.sha ?? ''} onChange={sha => send({ type: 'SELECT_COMMIT', sha })}
        options={history.commits.map(c => ({ value: c.sha, label: c.shortSha + ' · ' + c.subject, description: c.author + ' · ' + c.filesChanged + ' files' }))} />}
      {history.baseRef && <span {...stylex.props(styles.action)}>Compared with {history.baseRef}</span>}
      {history.truncated && <span role="note">Large comparison. Some files or lines may be omitted.</span>}
      <DiffReviewControls state={snapshot} send={send} />
      {readOnly ? <div className={`changes-read-only ${stylex.props(inspectorStyles.changesReadOnly).className ?? ""}`} role="note"><span>This project is read-only because it was discovered from session history.</span>{onGrantProject ? <ApexButton compact onClick={() => void onGrantProject()}>Add project</ApexButton> : null}</div> : null}
      {actionError ? <Banner status="error" role="alert" title={actionError} /> : null}
      <div className={`changes-body ${stylex.props(inspectorStyles.changesBody, styles.body).className ?? ''}`}>
        <div className={`file-changes scroll-area ${stylex.props(baseStyles.scrollArea, inspectorStyles.fileChanges, styles.files).className ?? ''}`}>
          <div className={`file-changes__header ${stylex.props(inspectorStyles.fileChangesHeader, styles.header).className ?? ''}`}>
            <span {...stylex.props(styles.fileCount)}>{visibleFiles.length} changed {visibleFiles.length === 1 ? 'file' : 'files'}</span>
            {viewedCount > 0 ? <span {...stylex.props(styles.viewedSummary)}>{viewedCount}/{visibleFiles.length} viewed</span> : null}
            {!historical && visibleFiles.length ? <ApexButton variant="quiet" compact xstyle={styles.action} disabled={readOnly} onClick={() => void mutate(scope === 'staged' ? 'unstage' : 'stage', visibleFiles.map((file) => file.path))}>{scope === 'staged' ? 'Unstage all' : 'Stage all'}</ApexButton> : null}
          </div>
          {visibleFiles.map(file => {
            const viewed = isFileViewed(viewedByFile, scope, file, file.path === activeSelectedPath && !loading ? diff : undefined)
            return <ApexButton variant="quiet" compact key={file.path} aria-pressed={selectedPath === file.path}
              data-viewed={viewed ? 'true' : undefined}
              xstyle={[styles.fileRow, selectedPath === file.path && styles.selectedFile, viewed && styles.viewedFile]} className={selectedPath === file.path ? 'is-selected' : ''}
              onClick={() => send({ type: 'SELECT_PATH', path: file.path })}>
              <span {...stylex.props(styles.fileLabel)}>
                {viewed ? <Check size={13} {...stylex.props(styles.viewedIcon)} /> : <File size={13} />}<FilePathLabel path={file.path} />
                <small className="additions">+{file.additions}</small><small className="deletions">−{file.deletions}</small>
                <span className={`file-status ${stylex.props(inspectorStyles.fileStatus).className ?? ''}`}>{file.status}</span>
              </span>
            </ApexButton>
          })}
          {!loading && visibleFiles.length === 0 ? <div className="compact-state"><EmptyState title={`No ${scope} changes.`}>{null}</EmptyState></div> : null}
        </div>
        <div ref={diffPane} tabIndex={0} onKeyDown={event => {
          if (selectedPath && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
            event.preventDefault()
            event.stopPropagation()
            openFind()
          } else if (finding && event.key === 'Escape') {
            event.stopPropagation()
            send({ type: 'CLOSE_FIND' })
            event.currentTarget.focus()
          }
        }} className={`diff-pane scroll-area ${stylex.props(baseStyles.scrollArea, inspectorStyles.diffPane, styles.diffPane).className ?? ''}`}>
          {selectedPath ? (
            <div className={`diff-header ${stylex.props(inspectorStyles.diffHeader, styles.header, styles.diffHeader, finding && styles.inSearch).className ?? ''}`}>
              <div {...stylex.props(styles.diffPath)}><FileCode size={13} /><FilePathLabel path={selectedPath} /></div>
              <DiffModeToggle mode={mode} onChange={setMode} />
              <div {...stylex.props(styles.diffActions)}>
                {activeFile && (
                  <CheckboxInput
                    label="Viewed"
                    isDisabled={loading}
                    xstyle={styles.viewedToggle}
                    value={activeViewed}
                    onChange={() => send({ type: 'TOGGLE_VIEWED', path: activeFile.path, fingerprint: activeFingerprint })}
                  />
                )}
                <IconButton size="small" label="Find in diff" onClick={openFind}><MagnifyingGlass size={13} /></IconButton>
                {target && onOpenInEditor && <IconButton size="small" label="Open in Editor" onClick={() => onOpenInEditor(target)}><FileCode size={13} /></IconButton>}
                {target && onOpenInVsCode && <IconButton size="small" label="Open in VS Code" onClick={() => onOpenInVsCode(target.fullPath)}><Code size={13} /></IconButton>}
                {!historical && <><ApexButton variant="quiet" compact xstyle={styles.action} disabled={readOnly} onClick={() => void mutate(scope === 'staged' ? 'unstage' : 'stage', [selectedPath])}>
                  {scope === 'staged' ? 'Unstage' : 'Stage'}
                </ApexButton>
                <ApexButton variant="quiet" compact xstyle={styles.action} className="danger-action" icon={<ArrowUUpLeft size={12} />} disabled={readOnly} onClick={() => send({ type: 'OPEN_CONFIRM_UNDO', path: selectedPath })}>Undo changes</ApexButton></>}
              </div>
            </div>
          ) : null}
          <DiffView loading={loading} text={loading ? '' : diff} path={activeSelectedPath} scope={history.sha ?? scope} mode={mode} send={send} query={query} match={match} finding={finding} />
        </div>
      </div>
      <AnimatePresence initial={false}>
        {commitOpen ? <Modal key="commit-modal" title="Commit staged changes" onClose={() => send({ type: 'CLOSE_MODAL' })} footer={<><ApexButton variant="quiet" onClick={() => send({ type: 'CLOSE_MODAL' })}>Cancel</ApexButton><ApexButton variant="primary" disabled={readOnly || !commitMessage.trim() || commitSubmitting} onClick={() => void commit()}>Commit changes</ApexButton></>}><label className={`field ${stylex.props(overlaysStyles.field).className ?? ""}`}><span>Commit message</span><div className={`commit-message-input ${stylex.props(inspectorStyles.commitMessageInput).className ?? ""}`}><TextInput label="Commit message" isLabelHidden hasAutoFocus value={commitMessage} onChange={(message) => send({ type: 'SET_COMMIT_MESSAGE', message })} placeholder="Describe this change" containerStyle={{ flex: 1, minWidth: 0 }} /><ApexButton compact icon={<Sparkle size={13} />} onClick={fillCommitSummary} title="Generate a summary from staged files">Generate summary</ApexButton></div></label><p className={`muted-copy ${stylex.props(overlaysStyles.mutedCopy).className ?? ""}`}>This will commit all staged files on <code>{git.branch}</code>.</p></Modal> : null}
        {confirmUndoOpen && confirmUndoTarget ? <Modal key={`undo:${confirmUndoTarget}`} title="Undo file changes?" onClose={() => send({ type: 'CLOSE_MODAL' })} footer={<><ApexButton variant="quiet" onClick={() => send({ type: 'CLOSE_MODAL' })}>Cancel</ApexButton><ApexButton variant="danger" disabled={readOnly || confirmUndoRestoring} onClick={() => void confirmRestore()}>Undo changes</ApexButton></>}><p>This discards the staged and unstaged changes to <code>{confirmUndoTarget}</code> and restores the file to its last commit. A new untracked file will be deleted.</p></Modal> : null}
      </AnimatePresence>
    </div>
  )
}

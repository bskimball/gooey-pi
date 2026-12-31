import * as stylex from '@stylexjs/stylex'
import { Banner } from '@astryxdesign/core/Banner'
import { shallowEqual, useMachine, useSelector } from '@xstate/react'
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu'
import { InlineReveal, Reveal, useContentArrival, useInstantMotion } from '../ContentMotion'
import { AnimatePresence } from 'motion/react'
import { lazy, Suspense, useCallback, useContext, useId, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useStableCallback } from '@/hooks/useStableCallback'
import { EDITOR_SELECTION_MAX_CHARS, type EditorSelectionContext } from '@/lib/editor-context'
import { EXCERPT_LIMIT, useTaskWorkflowContext } from '@/lib/task-context'
import { DEFAULT_EDITOR_AUTOCOMPLETE_MODELS, type EditorAutocompleteModels, type EditorBridgeState, type HarnessId, type NativeExternalEngineId, type ProjectRecord } from '@/types/api'
import { InspectorWindowContext } from '../InspectorWindow'
import { Code, DotsThree, FileCode, MagicWand } from '../icons'
import { EditorFileSwitcher, VsCodeFiles, type LiveFiles } from './EditorFileSwitcher'
import { DEFAULT_NATIVE_ENGINE, isCustomAcpEngine, NATIVE_ENGINES } from 'apex-core/native-engines'
import { EditorHud } from './EditorHud'
import { ApexButton, EmptyState, IconButton, Modal } from '../ui'
import type { CodeEditorAutocomplete, CodeEditorHandle, EditorSelection } from './CodeEditor'
import { editorDiagnosticsMachine, isDirty, type BufferState, type EditorActor, type EditorActions, type EditorTarget } from './editorPanelMachine'
import { linkedTarget } from './linkedTarget'
import { styles } from './editorPanel.stylex'

const CodeEditor = lazy(() => import('./CodeEditor').then((module) => ({ default: module.CodeEditor })))

export type { EditorSelectionContext }

interface EditorProps extends EditorActions {
  instantTabs?: boolean
  actor: EditorActor
  editorBridge?: EditorBridgeState
  project?: ProjectRecord
  cwd?: string
  harness: HarnessId
  editorAutocompleteEnabled?: boolean
  editorAutocompleteModels?: EditorAutocompleteModels
  editorAutocompleteEngine?: NativeExternalEngineId
  editorFormatOnSave?: boolean
  onToggleEditorAutocomplete?(enabled: boolean): void
  onSelectionChange?(selection: EditorSelectionContext | null): void
  onBrowse(): void
}

export function autocompleteModelShortName(modelKey: string): string {
  const raw = modelKey.trim()
  if (!raw) return 'Type-ahead'
  const id = raw.includes('/') ? raw.slice(raw.indexOf('/') + 1) : raw
  const parts = id.split(/[-_]+/).filter(Boolean)
  const last = parts.at(-1)
  if (!last) return id
  if (/^[a-z]+$/i.test(last)) {
    return last.charAt(0).toUpperCase() + last.slice(1)
  }
  return id
}

export function editorLanguageForPath(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  switch (ext) {
    case 'ts':
    case 'mts':
    case 'cts':
      return 'typescript'
    case 'tsx':
      return 'typescriptreact'
    case 'js':
    case 'mjs':
    case 'cjs':
      return 'javascript'
    case 'jsx':
      return 'javascriptreact'
    case 'json':
    case 'jsonc':
      return 'json'
    case 'md':
    case 'mdx':
    case 'markdown':
      return 'markdown'
    case 'css':
      return 'css'
    case 'scss':
      return 'scss'
    case 'less':
      return 'less'
    case 'htm':
    case 'html':
      return 'html'
    case 'py':
    case 'pyi':
      return 'python'
    case 'yml':
    case 'yaml':
      return 'yaml'
    case 'sql':
      return 'sql'
    case 'rs':
      return 'rust'
    case 'go':
      return 'go'
    case 'java':
      return 'java'
    case 'rb':
      return 'ruby'
    case 'sh':
    case 'bash':
    case 'zsh':
      return 'shell'
    case 'c':
    case 'h':
      return 'c'
    case 'cpp':
    case 'cc':
    case 'hpp':
      return 'cpp'
    default:
      return ext || 'plaintext'
  }
}

const loading = (
  <div role="status" {...stylex.props(styles.message)}>
    Loading file…
  </div>
)

export function EditorPanel(props: EditorProps) {
  const { actor, editorBridge, onOpenInEditor, onBrowse } = props
  const openFiles = useSelector(actor, ({ context }) => context.openFiles)
  const activeId = useSelector(actor, ({ context }) => context.activeId)
  const instant = useInstantMotion()
  const notice = useSelector(actor, ({ context }) => context.notice)
  const pending = useSelector(actor, ({ context }) => (context.pendingCloseId ? context.buffers[context.pendingCloseId] : null))
  const cancelClose = () => actor.send({ type: 'CANCEL_CLOSE_TAB' })
  const active = openFiles.find((file) => file.id === activeId)
  const linked = editorBridge?.matchingWindow
  const { project, cwd, harness } = props
  const watchKey = useMemo(() => [...new Set(openFiles.map(({ root }) => root))].sort().join('\0'), [openFiles])
  useEffect(() => {
    const api = window.apex?.projects
    if (!watchKey || !api?.onFilesChanged || !api?.watchFiles) return
    const roots = watchKey.split('\0')
    const unsubscribe = api.onFilesChanged(({ root }) => {
      if (roots.includes(root)) actor.send({ type: 'EXTERNAL_CHANGE', root })
    })
    void api.watchFiles(roots, harness)?.catch(() => undefined)
    return () => {
      unsubscribe?.()
      void api.unwatchFiles?.()?.catch(() => undefined)
    }
  }, [actor, watchKey, harness])
  const targets = useMemo(() => {
    const files = new Map<string, EditorTarget>()
    for (const candidate of [linked?.activeFile, ...(linked?.openFiles ?? [])]) {
      const target = linkedTarget(candidate, linked, project, cwd, harness)
      if (target && !files.has(target.fullPath)) files.set(target.fullPath, target)
    }
    return files
  }, [linked, project, cwd, harness])
  const live = useMemo<LiveFiles>(
    () => ({
      targets: Array.from(targets.values()),
      open: (file) => (onOpenInEditor ? onOpenInEditor(file) : actor.send({ type: 'OPEN_FILE', file })),
    }),
    [actor, targets, onOpenInEditor],
  )
  const current = linked?.activeFile && targets.get(linked.activeFile.path)
  return (
    <div {...stylex.props(styles.panel)}>
      {active ? (
        <FileEditor {...props} live={live} file={active} />
      ) : (
        <EmptyState
          icon={<FileCode size={24} />}
          title="No file open"
          action={
            <div {...stylex.props(styles.empty)}>
              <ApexButton compact onClick={current ? () => live.open(current) : onBrowse}>
                {current ? 'Open VS Code file' : 'Browse Files'}
              </ApexButton>
              {live.targets.length > 0 && <VsCodeFiles live={live} compact />}
            </div>
          }
        >
          Choose a project file to edit or attach to chat.
        </EmptyState>
      )}
      <Reveal instant={instant}>{notice && <Banner status="warning" title={notice} />}</Reveal>
      <AnimatePresence initial={false}>
        {pending && <CloseDialog key="unsaved" actor={actor} buffer={pending} readOnly={props.project?.readOnly} formatOnSave={props.editorFormatOnSave} onCancel={cancelClose} />}
      </AnimatePresence>
    </div>
  )
}

function CloseDialog({ actor, buffer, readOnly, formatOnSave, onCancel }: { actor: EditorActor; buffer: BufferState; readOnly?: boolean; formatOnSave?: boolean; onCancel(): void }) {
  const instant = useInstantMotion()
  const busy = buffer.status === 'saving' || buffer.status === 'formatting'
  return (
    <Modal
      title="Unsaved changes"
      onClose={onCancel}
      footer={
        <>
          <ApexButton variant="quiet" onClick={onCancel}>
            Cancel
          </ApexButton>
          <ApexButton disabled={busy} onClick={() => actor.send({ type: 'CONFIRM_DISCARD_CLOSE' })}>
            Discard changes
          </ApexButton>
          <ApexButton variant="primary" disabled={busy || readOnly || buffer.staleConflict || !isDirty(buffer)} onClick={() => actor.send({ type: 'CONFIRM_SAVE_CLOSE', formatOnSave })}>
            Save &amp; close
          </ApexButton>
        </>
      }
    >
      <p>
        Save changes to <strong>{buffer.file.path}</strong> before closing?
      </p>
      <Reveal instant={instant}>{(buffer.staleConflict || buffer.error) && <Banner status="error" role="alert" title={buffer.staleConflict ? 'File changed on disk.' : (buffer.error ?? '')} />}</Reveal>
    </Modal>
  )
}

function lineCount(text: string) {
  let count = 1
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code === 10 || (code === 13 && text.charCodeAt(i + 1) !== 10)) count++
  }
  return count
}

function FileEditor({
  instantTabs = false,
  live,
  onBrowse,
  actor,
  editorBridge,
  file,
  project,
  onOpenInVsCode,
  onSelectionChange,
  editorAutocompleteEnabled,
  editorAutocompleteModels,
  editorAutocompleteEngine,
  editorFormatOnSave,
  onToggleEditorAutocomplete,
}: EditorProps & { live: LiveFiles; file: EditorTarget & { id: string } }) {
  const { id, path } = file
  const buffer = useSelector(actor, ({ context }) => context.buffers[id])
  const tabKey = useSelector(actor, ({ context }) => context.actors[id])
  const editor = useRef<CodeEditorHandle>(null)
  const [lineWrapping, setLineWrapping] = useState(false)
  const toggleWrap = useStableCallback(() => setLineWrapping((wrap) => !wrap))
  const gotoLine = useStableCallback(() => editor.current?.openGotoLine())
  const { popup } = useContext(InspectorWindowContext)
  const switcherId = useId()
  const [switcher, setSwitcher] = useState<'header' | 'live' | null>(null)
  const closeSwitcher = useStableCallback(() => setSwitcher(null))
  const toggleFiles = useStableCallback(() => setSwitcher(current => current === 'header' ? null : 'header'))
  const toggleLiveFiles = useStableCallback(() => setSwitcher(current => current === 'live' ? null : 'live'))
  const [jump, setJump] = useState<{ file: EditorTarget; line: number; column: number }>()
  const jumpToProblem = useStableCallback(({ line, column }: { line: number; column: number }) => setJump({ file, line, column }))
  const workflow = useTaskWorkflowContext()
  const [selection, setSelection] = useState<EditorSelection>({ fromLine: 1, toLine: 1, line: 1, column: 1, selectedText: '' })
  const [diagnosticsSnapshot, sendDiagnostics] = useMachine(editorDiagnosticsMachine)
  const { diagnostics, source: diagnosticsSource } = diagnosticsSnapshot.context
  const hasEmittedSelectionRef = useRef(false)
  const reportSelectionChange = useStableCallback((next: EditorSelectionContext | null) => {
    onSelectionChange?.(next)
  })
  const handleSelection = useCallback(
    (next: EditorSelection, restored?: boolean) => {
      setSelection((previous) => (shallowEqual(previous, next) ? previous : next))
      if (restored) return
      if (next.selectedText) {
        hasEmittedSelectionRef.current = true
        reportSelectionChange({
          path: file.path,
          fullPath: file.fullPath,
          startLine: next.fromLine,
          endLine: next.toLine,
          text: next.selectedText.slice(0, EDITOR_SELECTION_MAX_CHARS),
          truncated: next.selectedText.length > EDITOR_SELECTION_MAX_CHARS,
        })
      } else if (hasEmittedSelectionRef.current) {
        hasEmittedSelectionRef.current = false
        reportSelectionChange(null)
      }
    },
    [file, reportSelectionChange],
  )
  useLayoutEffect(
    () => () => {
      if (hasEmittedSelectionRef.current) {
        hasEmittedSelectionRef.current = false
        reportSelectionChange(null)
      }
    },
    [reportSelectionChange, tabKey],
  )
  const instant = useInstantMotion()
  const { status, draftText, error, staleConflict, truncated, revision, saveCount } = buffer
  const getDraftText = useStableCallback(() => draftText)
  const dirty = isDirty(buffer)
  const saving = status === 'saving'
  const formatting = status === 'formatting'
  const readOnly = truncated || Boolean(project?.readOnly) || status === 'loading' || !revision
  const canSave = dirty && !saving && !formatting && !readOnly && !staleConflict
  const canFormat = !readOnly && !saving && !formatting
  const formatOnSave = editorFormatOnSave ?? true
  const diagnosticsReady = Boolean(revision) && status !== 'loading'
  const viewport = useContentArrival(diagnosticsReady ? id : null, instant || instantTabs)
  const linkedUpdatedAt = editorBridge?.matchingWindow?.updatedAt
  useEffect(() => {
    sendDiagnostics({ type: 'CLEAR' })
  }, [id, sendDiagnostics])
  useEffect(() => {
    if (!diagnosticsReady) {
      sendDiagnostics({ type: 'CLEAR' })
      return
    }
    sendDiagnostics({ type: 'SCHEDULE', root: file.root, path: file.path, harness: file.harness })
  }, [diagnosticsReady, file.root, file.path, file.harness, revision, saveCount, linkedUpdatedAt, sendDiagnostics])
  const autocompleteEngine: NativeExternalEngineId = editorAutocompleteEngine ?? DEFAULT_NATIVE_ENGINE
  const autocompleteModels = editorAutocompleteModels ?? DEFAULT_EDITOR_AUTOCOMPLETE_MODELS
  const customAgent = isCustomAcpEngine(autocompleteEngine)
  const { name: engineLabel, provider: autocompleteProvider } = NATIVE_ENGINES[customAgent ? DEFAULT_NATIVE_ENGINE : autocompleteEngine]
  const autocompleteEnabled = !customAgent && (editorAutocompleteEnabled ?? true)
  const configuredModelKey = autocompleteModels[autocompleteProvider]?.trim() || DEFAULT_EDITOR_AUTOCOMPLETE_MODELS[autocompleteProvider]
  const modelShortName = autocompleteModelShortName(configuredModelKey)
  const autocompleteTitle = customAgent ? 'Type-ahead is unavailable for custom agents.'
    : !onToggleEditorAutocomplete ? `Type-ahead is ${autocompleteEnabled ? 'on' : 'off'}. This view cannot change it.`
    : autocompleteEnabled ? `Type-ahead on (${engineLabel} · ${modelShortName}). Click to pause.` : `Enable type-ahead (${engineLabel} · ${modelShortName})`
  const autocomplete = useMemo<CodeEditorAutocomplete>(
    () => ({
      enabled: autocompleteEnabled && !readOnly,
      warm: () => {
        void window.apex?.editorAutocomplete?.warm?.({ cwd: file.root, engine: autocompleteEngine }).catch(() => undefined)
      },
      request: async ({ requestId, prefix, suffix }) => {
        const api = window.apex?.editorAutocomplete
        if (!api) return null
        const result = await api.complete({
          requestId,
          cwd: file.root,
          path,
          language: editorLanguageForPath(path),
          prefix,
          suffix,
          engine: autocompleteEngine,
        })
        return result?.text ?? null
      },
      cancel: (requestId) => {
        void window.apex?.editorAutocomplete?.cancel(requestId)?.catch(() => undefined)
      },
    }),
    [autocompleteEnabled, autocompleteEngine, configuredModelKey, file.root, path, readOnly],
  )
  const save = useStableCallback(() => {
    if (canSave) actor.send({ type: 'SAVE', id, formatOnSave })
  })
  const format = useStableCallback(() => {
    if (canFormat) actor.send({ type: 'FORMAT', id })
  })
  const label =
    status === 'loading' ? 'Loading…' : saving ? 'Saving…' : formatting ? 'Formatting…' : truncated ? 'Read-only (truncated)' : !revision ? '' : readOnly ? 'Read-only' : dirty ? 'Unsaved' : 'Saved'
  const text = selection.selectedText || draftText
  const attach = useStableCallback(() => {
    const range = selection.selectedText ? `L${selection.fromLine}-L${selection.toLine}` : `L1-L${lineCount(draftText)}`
    workflow?.attach({ source: 'Editor', path, range, text, sessionFile: workflow.sessionFile })
  })
  const attachHint = !workflow?.sessionFile ? 'Open a chat to attach code' : text.length > EXCERPT_LIMIT ? 'Select at most 32,768 characters' : undefined
  const canAttach = !attachHint && /\S/.test(text)
  const busy = saving || formatting || status === 'loading'
  const discard = useStableCallback(() => actor.send({ type: 'DISCARD', id }))
  const openInVsCode = useStableCallback(() => onOpenInVsCode?.(file.fullPath, selection.line, selection.column))
  const actions = useMemo(
    () => (
      <div {...stylex.props(styles.actions)}>
        <InlineReveal instant={instant}>
          {dirty && (
            <ApexButton variant="quiet" compact xstyle={[styles.action, styles.discard]} disabled={busy} onClick={discard}>
              Discard
            </ApexButton>
          )}
        </InlineReveal>
        <ApexButton compact variant={dirty ? 'primary' : 'quiet'} xstyle={styles.action} disabled={!canSave} title="Save (Ctrl/Cmd+S)" onClick={save}>
          Save
        </ApexButton>
        <IconButton xstyle={styles.icon} size="small" label="Format" disabled={!canFormat} title="Format file (Shift+Alt+F)" onClick={format}>
          <MagicWand size={14} />
        </IconButton>
        {onOpenInVsCode && (
          <IconButton xstyle={styles.icon} size="small" label="Open in VS Code" onClick={openInVsCode}>
            <Code size={14} />
          </IconButton>
        )}
        <DropdownMenu
          key={popup ? 'detached' : 'docked'}
          presentation="popover"
          placement="below"
          alignment="end"
          menuWidth={210}
          renderTrigger={(trigger) => (
            <IconButton {...trigger} xstyle={styles.icon} onPointerDown={popup ? undefined : trigger.onPointerDown} label="More actions" size="small">
              <DotsThree size={16} />
            </IconButton>
          )}
          items={[
            dirty
              ? { id: 'discard', label: 'Discard changes', isDisabled: busy, onClick: discard }
              : { id: 'close', label: 'Close file', isDisabled: saving || formatting, onClick: () => actor.send({ type: 'CLOSE_TAB', id }) },
            { id: 'find', label: 'Find & replace', isDisabled: !revision, onClick: () => editor.current?.openSearch() },
            { id: 'attach', label: 'Attach excerpt to chat', description: attachHint, isDisabled: !canAttach, onClick: attach },
            { id: 'browse', label: 'Browse Files', onClick: onBrowse },
          ]}
        />
      </div>
    ),
    [actor, id, popup, instant, dirty, busy, saving, formatting, canSave, canFormat, revision, attachHint, canAttach, save, format, discard, attach, onBrowse, onOpenInVsCode, openInVsCode],
  )
  return (
    <>
      <div {...stylex.props(styles.header)}>
        <EditorFileSwitcher actor={actor} dirty={dirty} live={live} file={file} id={switcherId} open={switcher !== null} fromHud={switcher === 'live'} onToggle={toggleFiles} onClose={closeSwitcher} onBrowse={onBrowse} />
        <span role="status" {...stylex.props(styles.status, (label === 'Saved' || label === 'Unsaved') && styles.hidden)}>
          {label}
        </span>
        {actions}
      </div>
      <Reveal instant={instant}>
        {(error || staleConflict) && status !== 'loading' && (
          <div {...stylex.props(styles.error)}>
            <Banner status="error" role="alert" title={staleConflict ? 'File changed on disk. Reload replaces your draft with the disk version.' : (error ?? '')} />
            <ApexButton compact onClick={() => (canSave ? save() : actor.send({ type: 'RELOAD', id }))}>
              {staleConflict ? 'Reload' : 'Retry'}
            </ApexButton>
          </div>
        )}
      </Reveal>
      <Reveal instant={instant || instantTabs}>{status === 'loading' && loading}</Reveal>
      <div ref={viewport} hidden={status === 'loading' || !revision} {...stylex.props(styles.viewport)}>
        <Suspense fallback={loading}>
          <CodeEditor
            ref={editor}
            tabKey={tabKey}
            formatRevision={buffer.formatRevision}
            resetRevision={buffer.resetRevision}
            lineWrapping={lineWrapping}
            path={path}
            value={draftText}
            readOnly={readOnly}
            jumpToLine={revision ? file.line : undefined}
            jumpRequest={jump?.file === file ? jump : undefined}
            autocomplete={autocomplete}
            diagnostics={diagnostics}
            onChange={(text) => actor.send({ type: 'EDIT', id, text })}
            onSave={save}
            onFormat={format}
            onSelection={handleSelection}
          />
        </Suspense>
        <EditorHud
          lineWrapping={lineWrapping}
          onToggleWrap={toggleWrap}
          onGotoLine={gotoLine}
          canAttach={canAttach}
          onAttach={attach}
          selection={selection}
          linked={Boolean(editorBridge?.matchingWindow)}
          switcherId={switcherId}
          switcherOpen={switcher === 'live'}
          onToggleFiles={toggleLiveFiles}
          diagnostics={diagnostics}
          source={diagnosticsSource}
          path={path}
          getDraftText={getDraftText}
          onJump={jumpToProblem}
          autocompleteEnabled={autocompleteEnabled}
          autocompleteTitle={autocompleteTitle}
          modelShortName={modelShortName}
          onToggleEditorAutocomplete={customAgent ? undefined : onToggleEditorAutocomplete}
        />
      </div>
    </>
  )
}

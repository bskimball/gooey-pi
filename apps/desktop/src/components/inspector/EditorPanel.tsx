import * as stylex from '@stylexjs/stylex'
import { Banner } from '@astryxdesign/core/Banner'
import { useMachine, useSelector } from '@xstate/react'
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu'
import { lazy, Suspense, useContext, useId, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useStableCallback } from '@/hooks/useStableCallback'
import { EDITOR_SELECTION_MAX_CHARS, type EditorSelectionContext } from '@/lib/editor-context'
import { EXCERPT_LIMIT, useTaskWorkflowContext } from '@/lib/task-context'
import { DEFAULT_EDITOR_AUTOCOMPLETE_MODELS, type EditorAutocompleteModels, type EditorBridgeState, type HarnessId, type NativeExternalEngineId, type ProjectRecord } from '@/types/api'
import { InspectorWindowContext } from '../InspectorWindow'
import { Code, DotsThree, FileCode, MagicWand } from '../icons'
import { EditorFileSwitcher, VsCodeFiles, type LiveFiles } from './EditorFileSwitcher'
import { EditorHud } from './EditorHud'
import { ApexButton, EmptyState, IconButton } from '../ui'
import type { CodeEditorAutocomplete, EditorSelection } from './CodeEditor'
import { editorDiagnosticsMachine, isDirty, type BufferState, type EditorActor, type EditorActions, type EditorTarget } from './editorPanelMachine'
import { linkedTarget } from './linkedTarget'
import { styles } from './editorPanel.stylex'

const CodeEditor = lazy(() => import('./CodeEditor').then((module) => ({ default: module.CodeEditor })))

export type { EditorSelectionContext }

interface EditorProps extends EditorActions {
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
  if (/^[a-z]+$/i.test(last) && parts.length > 1) {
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
  const { activeId, buffers, openFiles, notice } = useSelector(actor, (snapshot) => snapshot.context)
  const active = openFiles.find((file) => file.id === activeId)
  const linked = editorBridge?.matchingWindow
  const { project, cwd, harness } = props
  const targets = useMemo(() => {
    const files = new Map<string, EditorTarget>()
    for (const candidate of [linked?.activeFile, ...(linked?.openFiles ?? [])]) {
      const target = linkedTarget(candidate, linked, project, cwd, harness)
      if (target && !files.has(target.fullPath)) files.set(target.fullPath, target)
    }
    return files
  }, [linked, project, cwd, harness])
  const live: LiveFiles = {
    targets: Array.from(targets.values()),
    open: (file) => (onOpenInEditor ? onOpenInEditor(file) : actor.send({ type: 'OPEN_FILE', file })),
  }
  const current = linked?.activeFile && targets.get(linked.activeFile.path)
  return (
    <div {...stylex.props(styles.panel)}>
      {active ? (
        <FileEditor key={active.id} {...props} live={live} file={active} buffer={buffers[active.id]} />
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
      {notice && <Banner status="warning" title={notice} />}
    </div>
  )
}

function FileEditor({
  live,
  onBrowse,
  actor,
  editorBridge,
  file,
  project,
  onOpenInVsCode,
  onSelectionChange,
  buffer,
  editorAutocompleteEnabled,
  editorAutocompleteModels,
  editorAutocompleteEngine,
  editorFormatOnSave,
  onToggleEditorAutocomplete,
}: EditorProps & { live: LiveFiles; file: EditorTarget & { id: string }; buffer: BufferState }) {
  const { id, path } = file
  const { popup } = useContext(InspectorWindowContext)
  const switcherId = useId()
  const [switcherOpen, setSwitcherOpen] = useState(false)
  const closeSwitcher = useStableCallback(() => setSwitcherOpen(false))
  const toggleFiles = () => setSwitcherOpen((open) => !open)
  const [jump, setJump] = useState<{ file: EditorTarget; line: number; column: number }>()
  const workflow = useTaskWorkflowContext()
  const [selection, setSelection] = useState<EditorSelection>({ fromLine: 1, toLine: 1, line: 1, column: 1, selectedText: '' })
  const [diagnosticsSnapshot, sendDiagnostics] = useMachine(editorDiagnosticsMachine)
  const { diagnostics, source: diagnosticsSource } = diagnosticsSnapshot.context
  const hasEmittedSelectionRef = useRef(false)
  const reportSelectionChange = useStableCallback((next: EditorSelectionContext | null) => {
    onSelectionChange?.(next)
  })
  const handleSelection = useStableCallback((next: EditorSelection) => {
    setSelection(next)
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
  })
  useLayoutEffect(
    () => () => {
      if (hasEmittedSelectionRef.current) {
        hasEmittedSelectionRef.current = false
        reportSelectionChange(null)
      }
    },
    [reportSelectionChange],
  )
  const { status, draftText, error, staleConflict, truncated, revision, saveCount } = buffer
  const dirty = isDirty(buffer)
  const saving = status === 'saving'
  const formatting = status === 'formatting'
  const readOnly = truncated || Boolean(project?.readOnly) || status === 'loading' || !revision
  const canSave = dirty && !saving && !formatting && !readOnly && !staleConflict
  const canFormat = !readOnly && !saving && !formatting
  const formatOnSave = editorFormatOnSave ?? true
  const diagnosticsReady = Boolean(revision) && status !== 'loading'
  const linkedUpdatedAt = editorBridge?.matchingWindow?.updatedAt
  useEffect(() => {
    if (!diagnosticsReady) {
      sendDiagnostics({ type: 'CLEAR' })
      return
    }
    sendDiagnostics({ type: 'SCHEDULE', root: file.root, path: file.path, harness: file.harness })
  }, [diagnosticsReady, file.root, file.path, file.harness, saveCount, linkedUpdatedAt, sendDiagnostics])
  const autocompleteEnabled = editorAutocompleteEnabled ?? true
  const autocompleteEngine: NativeExternalEngineId = editorAutocompleteEngine ?? 'codex-app-server'
  const autocompleteModels = editorAutocompleteModels ?? DEFAULT_EDITOR_AUTOCOMPLETE_MODELS
  const engineLabel = autocompleteEngine === 'antigravity-acp' ? 'Antigravity' : 'Codex'
  const configuredModelKey =
    autocompleteEngine === 'antigravity-acp'
      ? autocompleteModels.antigravity?.trim() || DEFAULT_EDITOR_AUTOCOMPLETE_MODELS.antigravity
      : autocompleteModels.codex?.trim() || DEFAULT_EDITOR_AUTOCOMPLETE_MODELS.codex
  const modelShortName = autocompleteModelShortName(configuredModelKey)
  const autocompleteTitle = autocompleteEnabled ? `Type-ahead on (${engineLabel} · ${modelShortName}). Click to pause.` : `Enable type-ahead (${engineLabel} · ${modelShortName})`
  const autocomplete = useMemo<CodeEditorAutocomplete>(
    () => ({
      enabled: autocompleteEnabled && !readOnly,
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
    [autocompleteEnabled, autocompleteEngine, file.root, path, readOnly],
  )
  const save = () => {
    if (canSave) actor.send({ type: 'SAVE', id, formatOnSave })
  }
  const format = () => {
    if (canFormat) actor.send({ type: 'FORMAT', id })
  }
  const label =
    status === 'loading' ? 'Loading…' : saving ? 'Saving…' : formatting ? 'Formatting…' : truncated ? 'Read-only (truncated)' : !revision ? '' : readOnly ? 'Read-only' : dirty ? 'Unsaved' : 'Saved'
  const text = selection.selectedText || draftText
  const attach = () => {
    const range = selection.selectedText ? `L${selection.fromLine}-L${selection.toLine}` : `L1-L${draftText.split(/\r\n?|\n/).length}`
    workflow?.attach({ source: 'Editor', path, range, text, sessionFile: workflow.sessionFile })
  }
  const attachHint = !workflow?.sessionFile ? 'Open a chat to attach code' : text.length > EXCERPT_LIMIT ? 'Select at most 32,768 characters' : undefined
  const busy = saving || formatting || status === 'loading'
  const discard = () => actor.send({ type: 'DISCARD', id })
  return (
    <>
      <div {...stylex.props(styles.header)}>
        <EditorFileSwitcher actor={actor} live={live} file={file} id={switcherId} open={switcherOpen} onToggle={toggleFiles} onClose={closeSwitcher} onBrowse={onBrowse} />
        <span role="status" {...stylex.props(styles.status, (label === 'Saved' || label === 'Unsaved') && styles.hidden)}>
          {label}
        </span>
        <div {...stylex.props(styles.actions)}>
          {dirty && (
            <ApexButton variant="quiet" compact xstyle={styles.action} disabled={busy} onClick={discard}>
              Discard
            </ApexButton>
          )}
          <ApexButton compact variant={dirty ? 'primary' : 'quiet'} xstyle={styles.action} disabled={!canSave} title="Save (Ctrl/Cmd+S)" onClick={save}>
            Save
          </ApexButton>
          <IconButton xstyle={styles.icon} size="small" label="Format" disabled={!canFormat} title="Format file (Shift+Alt+F)" onClick={format}>
            <MagicWand size={14} />
          </IconButton>
          {onOpenInVsCode && (
            <IconButton xstyle={styles.icon} size="small" label="Open in VS Code" onClick={() => onOpenInVsCode(file.fullPath, selection.line, selection.column)}>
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
              { id: 'attach', label: 'Attach excerpt to chat', description: attachHint, isDisabled: Boolean(attachHint) || !text.trim(), onClick: attach },
              { id: 'browse', label: 'Browse Files', onClick: onBrowse },
            ]}
          />
        </div>
      </div>
      {(error || staleConflict) && status !== 'loading' && (
        <div {...stylex.props(styles.error)}>
          <Banner status="error" role="alert" title={staleConflict ? 'File changed on disk. Reload replaces your draft with the disk version.' : (error ?? '')} />
          <ApexButton compact onClick={() => (canSave ? save() : actor.send({ type: 'RELOAD', id }))}>
            {staleConflict ? 'Reload' : 'Retry'}
          </ApexButton>
        </div>
      )}
      {status === 'loading'
        ? loading
        : revision && (
            <div {...stylex.props(styles.viewport)}>
              <Suspense fallback={loading}>
                <CodeEditor
                  path={path}
                  value={draftText}
                  readOnly={readOnly}
                  jumpToLine={file.line}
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
                selection={selection}
                linked={Boolean(editorBridge?.matchingWindow)}
                switcherId={switcherId}
                switcherOpen={switcherOpen}
                onToggleFiles={toggleFiles}
                diagnostics={diagnostics}
                source={diagnosticsSource}
                path={path}
                draftText={draftText}
                onJump={(problem) => setJump({ file, line: problem.line, column: problem.column })}
                autocompleteEnabled={autocompleteEnabled}
                autocompleteTitle={autocompleteTitle}
                modelShortName={modelShortName}
                onToggleEditorAutocomplete={onToggleEditorAutocomplete}
              />
            </div>
          )}
    </>
  )
}

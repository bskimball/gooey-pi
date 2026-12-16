import * as stylex from '@stylexjs/stylex'
import { Banner } from '@astryxdesign/core/Banner'
import { useSelector } from '@xstate/react'
import { AnimatePresence, motion } from 'motion/react'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { basename } from '@/lib/data'
import { EXCERPT_LIMIT, useTaskWorkflowContext } from '@/lib/task-context'
import type { EditorBridgeState, HarnessId, ProjectRecord } from '@/types/api'
import { arrivalMotionProps, useInstantMotion } from '../ContentMotion'
import { Code, FileCode, Paperclip, X } from '../icons'
import { ApexButton, EmptyState, IconButton } from '../ui'
import type { EditorSelection } from './CodeEditor'
import { isDirty, type BufferState, type EditorActor, type EditorActions, type EditorTarget } from './editorPanelMachine'
import { styles } from './editorPanel.stylex'

const CodeEditor = lazy(() => import('./CodeEditor').then((module) => ({ default: module.CodeEditor })))

interface EditorProps extends EditorActions {
  actor: EditorActor
  editorBridge?: EditorBridgeState
  project?: ProjectRecord
  cwd?: string
  harness: HarnessId
  onBrowse(): void
}

function linkedTarget({ editorBridge, project, cwd, harness }: EditorProps): EditorTarget | undefined {
  const active = editorBridge?.matchingWindow?.activeFile
  if (!active) return
  const fullPath = active.path.replaceAll('\\', '/')
  const roots = [cwd, project?.primaryFolder, ...(project?.folders ?? []), ...(editorBridge?.matchingWindow?.workspaceFolders.map((folder) => folder.path) ?? [])]
  for (const root of roots) {
    if (!root) continue
    const prefix = root.replaceAll('\\', '/').replace(/\/$/, '') + '/'
    const candidate = fullPath.slice(0, prefix.length)
    if (candidate === prefix || (/^[a-z]:/i.test(prefix) && candidate.toLowerCase() === prefix.toLowerCase())) {
      return { root, path: fullPath.slice(prefix.length), fullPath: active.path, harness, line: active.line }
    }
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
  const currentTab = useRef<HTMLDivElement>(null)
  const instant = useInstantMotion()
  const linked = editorBridge?.matchingWindow
  const target = linkedTarget(props)
  const openLinked = target && onOpenInEditor ? () => onOpenInEditor(target) : undefined
  useEffect(() => {
    currentTab.current?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' })
  }, [activeId])

  return (
    <div {...stylex.props(styles.panel)}>
      <AnimatePresence initial={false}>
        {linked && (
          <motion.div key="linked" {...stylex.props(styles.row, styles.strip)} {...arrivalMotionProps(instant, true)} exit={{ opacity: 0 }}>
            <span {...stylex.props(styles.linked)}>VS Code linked</span>
            {linked.activeFile && (
              <>
                <span {...stylex.props(styles.path)} title={linked.activeFile.path}>
                  {basename(linked.activeFile.path)}
                </span>
                {openLinked && (
                  <ApexButton compact variant="quiet" title="Open saved file from VS Code" onClick={openLinked}>
                    Open in Editor
                  </ApexButton>
                )}
              </>
            )}
          </motion.div>
        )}
        {openFiles.length > 0 && (
          <motion.div key="tabs" role="group" aria-label="Open files" {...stylex.props(styles.row, styles.tabs)} {...arrivalMotionProps(instant, true)} exit={{ opacity: 0 }}>
            {openFiles.map(({ id, path }) => {
              const dirty = isDirty(buffers[id])
              return (
                <div key={id} ref={id === activeId ? currentTab : undefined} {...stylex.props(styles.tab, id === activeId && styles.selected)}>
                  <ApexButton compact variant="quiet" xstyle={styles.name} title={path} aria-label={path} aria-pressed={id === activeId} onClick={() => actor.send({ type: 'SELECT_TAB', id })}>
                    <span {...stylex.props(styles.clipped)}>{basename(path)}</span>
                  </ApexButton>
                  {dirty && (
                    <span {...stylex.props(styles.changed)} aria-label="Unsaved">
                      ●
                    </span>
                  )}
                  <IconButton
                    size="small"
                    label={`Close ${path}`}
                    title={dirty ? 'Save or discard changes before closing' : undefined}
                    disabled={dirty || buffers[id].status === 'saving'}
                    onClick={() => actor.send({ type: 'CLOSE_TAB', id })}
                  >
                    <X size={12} />
                  </IconButton>
                </div>
              )
            })}
          </motion.div>
        )}
      </AnimatePresence>
      {notice && <Banner status="warning" title={notice} />}
      {active ? (
        <FileEditor key={active.id} {...props} file={active} buffer={buffers[active.id]} />
      ) : (
        <EmptyState
          icon={<FileCode size={24} />}
          title="No file open"
          action={
            <ApexButton compact onClick={openLinked ?? onBrowse}>
              {openLinked ? 'Open VS Code file' : 'Browse Files'}
            </ApexButton>
          }
        >
          Choose a project file to edit or attach to chat.
        </EmptyState>
      )}
    </div>
  )
}

function FileEditor({ actor, file, project, onOpenInVsCode, buffer }: EditorProps & { file: EditorTarget & { id: string }; buffer: BufferState }) {
  const { id, path } = file
  const workflow = useTaskWorkflowContext()
  const [selection, setSelection] = useState<EditorSelection>({ fromLine: 1, toLine: 1, line: 1, column: 1, selectedText: '' })
  const { status, draftText, error, staleConflict, truncated, revision } = buffer
  const dirty = isDirty(buffer)
  const saving = status === 'saving'
  const readOnly = truncated || Boolean(project?.readOnly) || status === 'loading' || !revision
  const canSave = dirty && !saving && !readOnly && !staleConflict
  const save = () => {
    if (canSave) actor.send({ type: 'SAVE', id })
  }
  const label = status === 'loading' ? 'Loading…' : saving ? 'Saving…' : truncated ? 'Read-only (truncated)' : !revision ? '' : readOnly ? 'Read-only' : dirty ? 'Unsaved' : 'Saved'
  const text = selection.selectedText || draftText
  const attach = () => {
    const range = selection.selectedText ? `L${selection.fromLine}-L${selection.toLine}` : `L1-L${draftText.split(/\r\n?|\n/).length}`
    workflow?.attach({ source: 'Editor', path, range, text, sessionFile: workflow.sessionFile })
  }
  const attachHint = !workflow?.sessionFile ? 'Open a chat to attach code' : text.length > EXCERPT_LIMIT ? 'Select at most 32,768 characters' : 'Attach to chat'
  return (
    <>
      <div {...stylex.props(styles.row, styles.header)}>
        <span {...stylex.props(styles.path)} title={file.fullPath}>
          {path}
        </span>
        <span role="status" {...stylex.props(dirty && styles.changed)}>
          {label}
        </span>
        <div {...stylex.props(styles.actions)}>
          {dirty && (
            <ApexButton variant="quiet" compact disabled={saving || status === 'loading'} onClick={() => actor.send({ type: 'DISCARD', id })}>
              Discard
            </ApexButton>
          )}
          <ApexButton compact disabled={!canSave} title="Save (Ctrl/Cmd+S)" onClick={save}>
            Save
          </ApexButton>
          <IconButton size="small" label="Attach to chat" title={attachHint} disabled={!workflow?.sessionFile || !text.trim() || text.length > EXCERPT_LIMIT} onClick={attach}>
            <Paperclip size={14} />
          </IconButton>
          {onOpenInVsCode && (
            <IconButton size="small" label="Open in VS Code" onClick={() => onOpenInVsCode(file.fullPath, selection.line, selection.column)}>
              <Code size={14} />
            </IconButton>
          )}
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
            <Suspense fallback={loading}>
              <CodeEditor
                path={path}
                value={draftText}
                readOnly={readOnly}
                jumpToLine={file.line}
                onChange={(text) => actor.send({ type: 'EDIT', id, text })}
                onSave={save}
                onSelection={setSelection}
              />
            </Suspense>
          )}
    </>
  )
}

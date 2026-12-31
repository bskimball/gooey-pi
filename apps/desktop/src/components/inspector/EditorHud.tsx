import * as stylex from '@stylexjs/stylex'
import { AnimatePresence, motion } from 'motion/react'
import { memo, useId, useState } from 'react'
import { useStableCallback } from '@/hooks/useStableCallback'
import { EXCERPT_LIMIT, useTaskWorkflowContext } from '@/lib/task-context'
import type { EditorDiagnostic, EditorDiagnosticsResult } from '@/types/api'
import { arrivalMotionProps, useInstantMotion } from '../ContentMotion'
import { Sparkle } from '../icons'
import { ApexButton } from '../ui'
import type { EditorSelection } from './CodeEditor'
import { EditorPopover } from './EditorPopover'
import { styles } from './editorPanel.stylex'

interface ProblemsProps {
  diagnostics: readonly EditorDiagnostic[]
  source: EditorDiagnosticsResult['source']
  path: string
  getDraftText(): string
  onJump(problem: EditorDiagnostic): void
}

function severityStyle(severity: EditorDiagnostic['severity']) {
  return severity === 'error' ? styles.danger : severity === 'warning' ? styles.warning : null
}

function Problems({ diagnostics, source, path, getDraftText, onJump }: ProblemsProps) {
  const workflow = useTaskWorkflowContext()
  const id = useId()
  const [open, setOpen] = useState(false)
  const close = useStableCallback(() => setOpen(false))
  const errors = diagnostics.filter((item) => item.severity === 'error').length
  const warnings = diagnostics.filter((item) => item.severity === 'warning').length
  const counts = [
    { severity: 'error', count: errors },
    { severity: 'warning', count: warnings },
    { severity: 'info', count: diagnostics.length - errors - warnings },
  ] as const
  const visible = counts.filter(({ count }) => count > 0)
  const diagnosticsTitle = source === 'none' ? 'Diagnostics' : `Diagnostics via ${source === 'vscode' ? 'VS Code' : source}`
  const diagnosticsAriaLabel = visible.map(({ count, severity }) => `${count} ${severity}${count > 1 && severity !== 'info' ? 's' : ''}`).join(', ')

  function ask(problem: EditorDiagnostic) {
    if (!workflow?.sessionFile) return
    const lines = getDraftText().split(/\r\n?|\n/)
    const line = Math.max(1, Math.min(problem.line, lines.length))
    const start = Math.max(1, line - 2)
    const end = Math.min(lines.length, line + 2)
    const origin = problem.source || (source === 'none' ? '' : source)
    const message = `${origin ? origin + ' ' : ''}${problem.severity} L${problem.line}:${problem.column} · ${problem.message}`
    workflow.attach({
      sessionFile: workflow.sessionFile,
      source: 'Editor',
      path,
      range: `L${start}-L${end}`,
      text: `${message}\n\n${lines.slice(start - 1, end).join('\n')}`.slice(0, EXCERPT_LIMIT),
    })
    close()
  }

  return (
    <>
      <ApexButton
        compact
        variant="quiet"
        xstyle={styles.hudButton}
        title={diagnosticsTitle}
        aria-label={diagnosticsAriaLabel}
        data-diagnostics-source={source}
        aria-expanded={open}
        aria-controls={id}
        aria-haspopup="dialog"
        onClick={() => setOpen(!open)}
      >
        <span {...stylex.props(styles.inline)}>
          {visible.map(({ severity, count }) => (
            <span key={severity} {...stylex.props(styles.inline)}>
              <span {...stylex.props(styles.dot, severityStyle(severity))} />
              {count}
            </span>
          ))}
        </span>
      </ApexButton>
      <span {...stylex.props(styles.separator)} />
      <EditorPopover id={id} label="Problems" open={open} onClose={close} xstyle={styles.problems}>
        <div {...stylex.props(styles.heading)}>Problems</div>
        {diagnostics.map((problem, index) => {
          const location = `L${problem.line}:${problem.column}`
          return (
            <div key={index} {...stylex.props(styles.row)}>
              <ApexButton
                compact
                variant="quiet"
                xstyle={styles.item}
                title={problem.message}
                label={`${problem.severity}: ${problem.message} ${location}`}
                icon={<span {...stylex.props(styles.dot, severityStyle(problem.severity))} />}
                endIcon={<span {...stylex.props(styles.meta)}>{location}</span>}
                onClick={() => {
                  close()
                  onJump(problem)
                }}
              >
                <span {...stylex.props(styles.problemText)}>{problem.message}</span>
              </ApexButton>
              <ApexButton
                compact
                xstyle={styles.ask}
                disabled={!workflow?.sessionFile}
                title={workflow?.sessionFile ? 'Attach problem and nearby code to chat' : 'Open a chat to attach code'}
                onClick={() => ask(problem)}
              >
                Ask Apex
              </ApexButton>
            </div>
          )
        })}
      </EditorPopover>
    </>
  )
}

interface HudProps extends ProblemsProps {
  selection: EditorSelection
  lineWrapping: boolean
  onToggleWrap(): void
  onGotoLine(): void
  canAttach: boolean
  onAttach(): void
  linked: boolean
  switcherId: string
  switcherOpen: boolean
  onToggleFiles(): void
  autocompleteEnabled: boolean
  autocompleteTitle: string
  modelShortName: string
  onToggleEditorAutocomplete?(enabled: boolean): void
}

export const EditorHud = memo(function EditorHud({
  selection,
  lineWrapping,
  onToggleWrap,
  onGotoLine,
  canAttach,
  onAttach,
  linked,
  switcherId,
  switcherOpen,
  onToggleFiles,
  autocompleteEnabled,
  autocompleteTitle,
  modelShortName,
  onToggleEditorAutocomplete,
  ...problems
}: HudProps) {
  const instant = useInstantMotion()
  const typeLabel = autocompleteEnabled ? modelShortName : 'Type-ahead off'
  const { line, column, fromLine, toLine, selectedText } = selection
  const live = fromLine === toLine ? `Live in Composer · L${fromLine}` : `Live in Composer · L${fromLine}–L${toLine}`
  return (
    <>
      <AnimatePresence initial={false}>
        {selectedText && (
          <motion.span {...stylex.props(styles.capsule, styles.live)} {...arrivalMotionProps(instant, true)} exit={instant ? undefined : { opacity: 0 }}>
            <span {...stylex.props(styles.dot)} />
            {canAttach ? (
              <ApexButton compact variant="quiet" xstyle={styles.hudButton} title="Attach selection to chat" onClick={onAttach}>
                {live}
              </ApexButton>
            ) : (
              live
            )}
          </motion.span>
        )}
      </AnimatePresence>
      <motion.div role="group" aria-label="Editor status" {...stylex.props(styles.capsule, styles.hud)} {...arrivalMotionProps(instant, true)}>
        {problems.diagnostics.length > 0 && <Problems {...problems} />}
        {linked && (
          <>
            <ApexButton
              compact
              variant="quiet"
              xstyle={styles.hudButton}
              title="Connected to VS Code"
              data-live-files=""
              icon={<span {...stylex.props(styles.dot)} />}
              aria-expanded={switcherOpen}
              aria-controls={switcherId}
              aria-haspopup="dialog"
              onClick={onToggleFiles}
            >
              VS Code
            </ApexButton>
            <span {...stylex.props(styles.separator)} />
          </>
        )}
        <ApexButton
          compact
          variant="quiet"
          xstyle={styles.hudButton}
          aria-pressed={autocompleteEnabled}
          aria-label={autocompleteEnabled ? `Type-ahead on (${modelShortName})` : typeLabel}
          disabled={!onToggleEditorAutocomplete}
          title={autocompleteTitle}
          icon={autocompleteEnabled && <span {...stylex.props(styles.dot)} />}
          onClick={() => onToggleEditorAutocomplete?.(!autocompleteEnabled)}
        >
          <span {...stylex.props(styles.typeIcon)}><Sparkle size={12} aria-hidden="true" /></span>
          <span {...stylex.props(styles.typeLabel)}>{typeLabel}</span>
        </ApexButton>
        <span {...stylex.props(styles.separator)} />
        <ApexButton
          compact
          variant="quiet"
          xstyle={[styles.hudButton, lineWrapping && styles.selected]}
          aria-label="Toggle word wrap"
          title="Word wrap"
          aria-pressed={lineWrapping}
          onClick={onToggleWrap}
        >
          Wrap
        </ApexButton>
        <ApexButton compact variant="quiet" xstyle={[styles.hudButton, styles.meta]} aria-label="Go to line" title="Go to line" onClick={onGotoLine}>
          {selectedText ? `L${fromLine}–${toLine}` : `${line}:${column}`}
        </ApexButton>
      </motion.div>
    </>
  )
})

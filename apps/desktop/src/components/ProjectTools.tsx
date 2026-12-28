import { ProjectRunControl, type ProjectScriptTarget } from './ProjectRunControl'
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu'
import * as stylex from '@stylexjs/stylex'
import { shortcutLabel } from '@/lib/platform-shortcuts'
import { availableProjectScripts, scriptTarget } from '@/lib/project-scripts'
import type { ProjectRecord } from '@/types/api'
import { Code, DotsThree, Terminal } from './icons'
import { IconButton } from './ui'

const styles = stylex.create({
  inline: {
    display: { default: 'flex', '@media (max-width: 809px)': 'none', '@container (max-width: 520px)': 'none' },
    alignItems: 'center', gap: 4,
  },
  overflow: {
    display: { default: 'none', '@media (max-width: 809px)': 'flex', '@container (max-width: 520px)': 'flex' },
  },
  active: { color: 'var(--apex)', backgroundColor: 'var(--surface-selected)' },
})

export interface ProjectToolsProps {
  project?: ProjectRecord
  platform?: NodeJS.Platform
  vscodeLinked?: boolean
  activeProjectScriptKind?: 'setup' | 'run'
  onRunProjectScript?(target: ProjectScriptTarget): Promise<void> | void
  onStopProjectScript?(): void
  terminalOpen?: boolean
  onToggleTerminal?(): void
  onOpenInVsCode?(path: string): void
}

export function ProjectTools({
  project, platform = 'darwin', vscodeLinked, activeProjectScriptKind, onRunProjectScript,
  onStopProjectScript, terminalOpen = false, onToggleTerminal, onOpenInVsCode,
}: ProjectToolsProps) {
  const scripts = project ? availableProjectScripts(project) : []
  const runItems = project && onRunProjectScript && onStopProjectScript
    ? activeProjectScriptKind
      ? [{ id: 'stop', label: 'Stop project', onClick: onStopProjectScript }]
      : scripts.map((script, index) => ({
          id: `run-${index}`,
          label: scripts.length > 1 || script.hookCommands ? `Run ${script.name}` : 'Run project',
          onClick: () => { void onRunProjectScript(scriptTarget(script)) },
        }))
    : []
  const code = onOpenInVsCode && {
    id: 'code',
    label: project ? vscodeLinked ? `VS Code linked · Open ${project.name}` : `Open ${project.name} in VS Code` : 'Open in VS Code',
    isDisabled: !project,
    onClick: () => { if (project) onOpenInVsCode(project.path) },
  }
  const terminal = onToggleTerminal && {
    id: 'terminal', label: `Toggle terminal (${shortcutLabel(platform, ['Primary', 'J'])})`, onClick: onToggleTerminal,
  }
  const items = [...runItems, ...(code ? [code] : []), ...(terminal ? [terminal] : [])]
  if (!items.length) return null

  return <>
    <div {...stylex.props(styles.inline)}>
      {project && onRunProjectScript && onStopProjectScript && (
        <ProjectRunControl project={project} activeKind={activeProjectScriptKind} onRun={onRunProjectScript} onStop={onStopProjectScript} />
      )}
      {code && <IconButton xstyle={vscodeLinked && styles.active} label={code.label} disabled={code.isDisabled} onClick={code.onClick}><Code size={17} /></IconButton>}
      {terminal && <IconButton xstyle={terminalOpen && styles.active} label={terminal.label} aria-pressed={terminalOpen} onClick={terminal.onClick}><Terminal size={17} /></IconButton>}
    </div>
    <div {...stylex.props(styles.overflow)}>
      <DropdownMenu presentation="popover" placement="below" alignment="end" items={items}
        renderTrigger={(trigger) => <IconButton {...trigger} label="Project tools"><DotsThree size={21} /></IconButton>} />
    </div>
  </>
}

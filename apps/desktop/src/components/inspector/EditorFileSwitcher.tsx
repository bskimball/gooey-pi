import * as stylex from '@stylexjs/stylex'
import { useSelector } from '@xstate/react'
import { basename } from '@/lib/data'
import { CaretDown, X } from '../icons'
import { ApexButton, IconButton } from '../ui'
import { EditorPopover } from './EditorPopover'
import { isDirty, type EditorActor, type EditorTarget } from './editorPanelMachine'
import { styles } from './editorPanel.stylex'

export interface LiveFiles {
  targets: EditorTarget[]
  open(target: EditorTarget): void
}

export function VsCodeFiles({ live, compact = false }: { live: LiveFiles; compact?: boolean }) {
  return (
    <div {...stylex.props(compact && styles.pills)}>
      {live.targets.map((target) => (
        <ApexButton
          key={target.fullPath}
          compact
          variant="quiet"
          xstyle={[styles.item, compact && styles.pill]}
          data-live-file=""
          title={target.fullPath}
          label={`Open ${target.path} from VS Code`}
          icon={<span {...stylex.props(styles.dot)} />}
          endIcon={target.line ? <span {...stylex.props(styles.meta)}>L{target.line}</span> : undefined}
          onClick={() => live.open(target)}
        >
          {basename(target.path)}
        </ApexButton>
      ))}
    </div>
  )
}

interface SwitcherProps {
  actor: EditorActor
  live: LiveFiles
  file: EditorTarget
  id: string
  open: boolean
  onToggle(): void
  onClose(): void
  onBrowse(): void
}

export function EditorFileSwitcher({ actor, live, file, id, open, onToggle, onClose, onBrowse }: SwitcherProps) {
  const { buffers, activeId, openFiles } = useSelector(actor, (snapshot) => snapshot.context)
  const name = basename(file.path)
  const dir = file.path.slice(0, -name.length)
  return (
    <>
      <ApexButton
        compact
        variant="quiet"
        xstyle={[styles.crumb, open && styles.selected]}
        label={`Switch file: ${file.path}`}
        title={file.fullPath}
        aria-expanded={open}
        aria-controls={id}
        aria-haspopup="dialog"
        onClick={onToggle}
        endIcon={<CaretDown size={12} />}
      >
        <span {...stylex.props(styles.inline)}>
          {dir && <span {...stylex.props(styles.dir, styles.meta)}>{dir}</span>}
          <span {...stylex.props(styles.filename)}>{name}</span>
          {activeId && isDirty(buffers[activeId]) && <span aria-label="Unsaved" {...stylex.props(styles.dot, styles.warning)} />}
          {openFiles.length > 1 && <span {...stylex.props(styles.count)}>{openFiles.length}</span>}
        </span>
      </ApexButton>
      <EditorPopover id={id} label="File switcher" open={open} onClose={onClose} xstyle={styles.switcher}>
        <div {...stylex.props(styles.heading)}>Open in Editor</div>
        {openFiles.map(({ id, path }) => {
          const buffer = buffers[id]
          const dirty = isDirty(buffer)
          return (
            <div key={id} {...stylex.props(styles.row, activeId === id && styles.selected)}>
              <ApexButton
                compact
                variant="quiet"
                xstyle={styles.item}
                title={path}
                aria-label={path}
                aria-pressed={activeId === id}
                icon={dirty ? <span {...stylex.props(styles.dot, styles.warning)} /> : undefined}
                endIcon={<span {...stylex.props(styles.meta)}>{dirty ? 'unsaved' : buffer.status === 'ready' ? 'saved' : buffer.status}</span>}
                onClick={() => {
                  onClose()
                  actor.send({ type: 'SELECT_TAB', id })
                }}
              >
                {basename(path)}
              </ApexButton>
              <IconButton
                xstyle={styles.icon}
                size="small"
                label={`Close ${path}`}
                title={dirty ? 'Save or discard changes before closing' : undefined}
                disabled={dirty || buffer.status === 'saving' || buffer.status === 'formatting'}
                onClick={() => actor.send({ type: 'CLOSE_TAB', id })}
              >
                <X size={12} />
              </IconButton>
            </div>
          )
        })}
        {live.targets.length > 0 && (
          <>
            <div {...stylex.props(styles.heading)}>Live in VS Code</div>
            <VsCodeFiles
              live={{
                targets: live.targets,
                open(target) {
                  onClose()
                  live.open(target)
                },
              }}
            />
          </>
        )}
        <ApexButton
          compact
          variant="quiet"
          xstyle={styles.item}
          onClick={() => {
            onClose()
            onBrowse()
          }}
        >
          Browse project files…
        </ApexButton>
      </EditorPopover>
    </>
  )
}

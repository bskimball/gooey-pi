import * as stylex from '@stylexjs/stylex'
import { TextInput } from '@astryxdesign/core/TextInput'
import { memo, useState } from 'react'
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
          xstyle={[styles.item, compact ? styles.pill : styles.liveItem]}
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
  dirty: boolean
  open: boolean
  fromHud: boolean
  onToggle(): void
  onClose(): void
  onBrowse(): void
}

export const EditorFileSwitcher = memo(function EditorFileSwitcher({ actor, live, file, id, dirty, open, fromHud, onToggle, onClose, onBrowse }: SwitcherProps) {
  const count = useSelector(actor, ({ context }) => context.openFiles.length)
  const name = basename(file.path)
  const dir = file.path.slice(0, -name.length)
  return (
    <>
      <ApexButton
        compact
        variant="quiet"
        xstyle={[styles.crumb, open && !fromHud && styles.selected]}
        label={`Switch file: ${file.path}`}
        title={file.fullPath}
        aria-expanded={open && !fromHud}
        aria-controls={id}
        aria-haspopup="dialog"
        onClick={onToggle}
        endIcon={<CaretDown size={12} />}
      >
        <span {...stylex.props(styles.inline)}>
          {dir && <span {...stylex.props(styles.dir, styles.meta)}>{dir}</span>}
          <span {...stylex.props(styles.filename)}>{name}</span>
          {dirty && <span aria-label="Unsaved" {...stylex.props(styles.dot, styles.warning)} />}
          {count > 1 && <span {...stylex.props(styles.count)}>{count}</span>}
        </span>
      </ApexButton>
      <EditorPopover id={id} label="File switcher" open={open} focusLive={fromHud} onClose={onClose} xstyle={[styles.switcher, fromHud && styles.liveSwitcher]}>
        <SwitcherBody key={fromHud ? 'live' : 'header'} actor={actor} live={live} onBrowse={onBrowse} onClose={onClose} />
      </EditorPopover>
    </>
  )
})

function SwitcherBody({ actor, live, onBrowse, onClose }: Pick<SwitcherProps, 'actor' | 'live' | 'onBrowse' | 'onClose'>) {
  const buffers = useSelector(actor, ({ context }) => context.buffers)
  const activeId = useSelector(actor, ({ context }) => context.activeId)
  const openFiles = useSelector(actor, ({ context }) => context.openFiles)
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  function matches({ path }: EditorTarget) {
    const haystack = path.toLowerCase()
    let index = 0
    for (const char of needle) {
      const found = haystack.indexOf(char, index)
      if (found < 0) return false
      index = found + char.length
    }
    return true
  }
  const targets = live.targets.filter(matches)
  const tabs = openFiles.filter(matches)
  function selectTab(id: string) {
    onClose()
    actor.send({ type: 'SELECT_TAB', id })
  }
  function openLive(target: EditorTarget) {
    onClose()
    live.open(target)
  }
  return (
    <>
      <TextInput
        label="Filter files" isLabelHidden size="sm" placeholder="Filter files…" value={query} onChange={setQuery}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing || !needle) return
          event.preventDefault()
          if (tabs.length) selectTab(tabs[0].id)
          else if (targets.length) openLive(targets[0])
        }}
      />
      {tabs.length > 0 && <div {...stylex.props(styles.heading)}>Open in Editor</div>}
      {!tabs.length && !targets.length && (
        <div role="status" {...stylex.props(styles.item)}>
          No matching files
        </div>
      )}
      {tabs.map(({ id, path }) => {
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
              onClick={() => selectTab(id)}
            >
              {basename(path)}
            </ApexButton>
            <IconButton
              xstyle={styles.icon}
              size="small"
              label={`Close ${path}`}
              disabled={buffer.status === 'saving' || buffer.status === 'formatting'}
              onClick={() => {
                if (dirty || id === activeId) onClose()
                actor.send({ type: 'REQUEST_CLOSE_TAB', id })
              }}
            >
              <X size={12} />
            </IconButton>
          </div>
        )
      })}
      {targets.length > 0 && (
        <>
          <div {...stylex.props(styles.heading)}>Live in VS Code</div>
          <VsCodeFiles live={{ targets, open: openLive }} />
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
    </>
  )
}

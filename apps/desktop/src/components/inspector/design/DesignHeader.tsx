import { TextInput } from '@astryxdesign/core/TextInput'
import * as stylex from '@stylexjs/stylex'
import { useMachine } from '@xstate/react'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { fromPromise, setup } from 'xstate'
import type { DesignExportFormat } from 'apex-core/design'
import { ApexButton, IconButton } from '../../ui'
import { ArrowClockwise, ArrowCounterClockwise, ArrowLineDown, CaretDown, FolderOpen, Plus, SlidersHorizontal, Trash } from '../../icons'
import { InspectorWindowContext } from '../../InspectorWindow'
import { useInstantMotion } from '../../ContentMotion'
import { styles as focus } from '../editorPanel.stylex'
import type { DesignPanelProps } from './DesignPanel'
import { designStyles } from './design.stylex'

const styles = stylex.create({
  search: { minWidth: 0, '--text-body-size': '12px' },
  actions: { display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 6 },
  right: { left: 'auto', right: 10, width: 'min(210px, calc(100% - 20px))', transformOrigin: 'top right' },
  glass: { backgroundColor: 'color-mix(in srgb, var(--surface-raised) 94%, transparent)', backdropFilter: 'blur(14px)' },
  prefix: { display: { default: 'inline', '@container (max-width: 500px)': 'none' }, flexShrink: 0 },
  name: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
})

const menus = setup({
  actors: { capture: fromPromise(({ input }: { input: () => Promise<void> }) => input()) },
  types: { events: {} as { type: 'WORKSPACES' | 'ADD' | 'NEW' | 'EXPORT' | 'CLOSE' } | { type: 'CAPTURE'; run: () => Promise<void> } },
}).createMachine({
  initial: 'closed',
  on: { WORKSPACES: '.workspaces', ADD: '.add', EXPORT: '.export', CLOSE: '.closed' },
  states: {
    closed: {},
    workspaces: { on: { WORKSPACES: 'closed' } },
    add: { on: { ADD: 'closed', NEW: 'create', CAPTURE: 'capturing' } },
    capturing: {
      invoke: {
        src: 'capture',
        input: ({ event }) => {
          if (event.type !== 'CAPTURE') throw new Error('Missing capture action')
          return event.run
        },
        onDone: 'closed',
        onError: 'closed',
      },
    },
    create: { on: { ADD: 'closed' } },
    export: { on: { EXPORT: 'closed' } },
  },
})

function Popover({ children, right, form }: { children: ReactNode; right: boolean; form: boolean }) {
  const present = useIsPresent()
  const instant = useInstantMotion()
  return (
    <motion.div
      {...stylex.props(focus.card, focus.switcher, styles.glass, right && styles.right)}
      data-design-popover=""
      inert={!present}
      role={form ? undefined : 'menu'}
      initial={instant ? false : { opacity: 0, scale: 0.97 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: instant ? 0 : 0.15, ease: [0.23, 1, 0.32, 1] }}
      exit={instant ? undefined : { opacity: 0, scale: 0.98, transition: { duration: 0.1, ease: [0.2, 0, 0, 1] } }}
    >
      {children}
    </motion.div>
  )
}

function NewWorkspaceForm({ onClose, onCreate }: { onClose(): void; onCreate(name: string): void }) {
  const [name, setName] = useState('New Design')
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <form
      aria-label="New workspace"
      onSubmit={(event) => {
        event.preventDefault()
        onClose()
        onCreate(name.trim() || 'New Design')
      }}
    >
      <TextInput ref={inputRef} label="Workspace name" size="sm" hasAutoFocus onFocus={() => inputRef.current?.select()} value={name} onChange={setName} />
      <div {...stylex.props(styles.actions)}>
        <ApexButton compact variant="quiet" onClick={onClose}>
          Cancel
        </ApexButton>
        <ApexButton compact type="submit">
          Create
        </ApexButton>
      </div>
    </form>
  )
}

interface WorkspaceActions extends DesignPanelProps {
  onDeleteWorkspace(slug: string, name: string): void
}

function WorkspacePicker({ design, onRevealPath, close, onDeleteWorkspace }: WorkspaceActions & { close(): void }) {
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const workspaces = design.workspaces.filter((w) => w.name.toLowerCase().includes(q) || w.slug.toLowerCase().includes(q))
  const active = design.activeWorkspace
  return (
    <>
      <TextInput
        label="Search workspaces"
        isLabelHidden
        hasAutoFocus
        size="sm"
        width="100%"
        value={query}
        placeholder="Search workspaces…"
        controlXstyle={[designStyles.menuSearch, styles.search]}
        onChange={setQuery}
      />
      {workspaces.map((ws) => (
        <div key={ws.slug} {...stylex.props(focus.row, active?.slug === ws.slug && focus.selected)}>
          <ApexButton
            compact
            variant="quiet"
            role="menuitem"
            label={ws.name}
            xstyle={focus.item}
            endIcon={<span {...stylex.props(focus.meta)}>{ws.frames.length}f</span>}
            onClick={() => {
              close()
              void design.openWorkspace(ws.slug)
            }}
          >
            <span {...stylex.props(styles.name)}>{ws.name}</span>
          </ApexButton>
          <IconButton
            size="small"
            label={`Delete workspace ${ws.name}`}
            xstyle={[focus.icon, designStyles.menuItemDanger]}
            onClick={() => {
              close()
              onDeleteWorkspace(ws.slug, ws.name)
            }}
          >
            <Trash size={12} />
          </IconButton>
        </div>
      ))}
      {!workspaces.length && <div {...stylex.props(focus.message)}>No workspaces found</div>}
      {active && onRevealPath && (
        <>
          <div {...stylex.props(designStyles.menuDivider)} />
          <ApexButton
            compact
            variant="quiet"
            role="menuitem"
            xstyle={focus.item}
            icon={<FolderOpen size={13} />}
            onClick={() => {
              close()
              onRevealPath(active.path)
            }}
          >
            Reveal workspace folder
          </ApexButton>
        </>
      )}
    </>
  )
}

const formats: [string, DesignExportFormat, number][] = [
  ['Standalone HTML…', 'html', 2],
  ['PNG (2× Retina)…', 'png', 2],
  ['PNG (1×)…', 'png', 1],
  ['PDF…', 'pdf', 2],
]

export function DesignHeader({ design, onRevealPath, onDeleteWorkspace, paletteOpen, onToggle }: WorkspaceActions & { paletteOpen: boolean; onToggle(): void }) {
  const { popup } = useContext(InspectorWindowContext)
  const ownerWindow = popup && !popup.closed ? popup : window
  const header = useRef<HTMLDivElement>(null)
  const [state, send] = useMachine(menus)
  const menu = state.value
  const instant = useInstantMotion()
  const active = design.activeWorkspace
  const html = active?.frames.filter((f) => f.kind === 'html')
  const file = active?.frames.some((f) => f.file === design.activeFile && f.kind === 'whiteboard') ? undefined : (html?.find((f) => f.file === design.activeFile)?.file ?? html?.[0]?.file)
  const close = () => send({ type: 'CLOSE' })
  useEffect(() => {
    if (menu === 'closed' || menu === 'capturing') return
    const dismiss = (event: PointerEvent) => {
      if (header.current && event.composedPath().includes(header.current) && (event.target as Element).closest?.('[data-design-popover],[aria-haspopup]')) return
      send({ type: 'CLOSE' })
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || header.current?.closest('[inert]')) return
      event.preventDefault()
      event.stopImmediatePropagation()
      header.current?.querySelector<HTMLElement>('[aria-expanded="true"]')?.focus()
      send({ type: 'CLOSE' })
    }
    ownerWindow.addEventListener('pointerdown', dismiss, true)
    ownerWindow.addEventListener('keydown', escape, true)
    return () => {
      ownerWindow.removeEventListener('pointerdown', dismiss, true)
      ownerWindow.removeEventListener('keydown', escape, true)
    }
  }, [ownerWindow, menu, send])

  function item(label: string, action: () => void) {
    return (
      <ApexButton
        key={label}
        compact
        variant="quiet"
        role="menuitem"
        xstyle={focus.item}
        onClick={() => {
          close()
          action()
        }}
      >
        {label}
      </ApexButton>
    )
  }
  const popover = menu !== 'closed' && menu !== 'capturing' && (
    <Popover key={menu} right={menu === 'export'} form={menu === 'create'}>
      {menu === 'workspaces' && <WorkspacePicker design={design} onRevealPath={onRevealPath} onDeleteWorkspace={onDeleteWorkspace} close={close} />}
      {menu === 'create' && <NewWorkspaceForm onClose={close} onCreate={(name) => void design.createWorkspace({ name })} />}
      {menu === 'add' && (
        <>
          <ApexButton compact variant="quiet" role="menuitem" xstyle={focus.item} onClick={() => send({ type: 'NEW' })}>
            New workspace
          </ApexButton>
          <ApexButton compact variant="quiet" role="menuitem" xstyle={focus.item} onClick={() => send({ type: 'CAPTURE', run: design.captureApp })}>
            Capture Apex window
          </ApexButton>
          {item('New Whiteboard', () => void design.addWhiteboardFrame())}
          {active && item('New blank artboard', () => void design.addFrame({ label: `Artboard ${active.frames.length + 1}` }))}
          <div {...stylex.props(designStyles.menuDivider)} />
          {item('Load file (HTML, image or whiteboard)…', () => void design.importFiles())}
          {item('Open folder (requires index.html)…', () => void design.importFolder())}
        </>
      )}
      {menu === 'export' && file && formats.map(([label, format, scale]) => item(label, () => void design.exportFrame(file, format, scale, true)))}
    </Popover>
  )
  return (
    <div ref={header} {...stylex.props(focus.header)}>
      <ApexButton
        compact
        variant="quiet"
        label="Switch design workspace"
        title={active?.name}
        xstyle={[focus.crumb, menu === 'workspaces' && focus.selected]}
        aria-haspopup="menu"
        aria-expanded={menu === 'workspaces'}
        endIcon={<CaretDown size={12} />}
        onClick={() => send({ type: 'WORKSPACES' })}
      >
        <span {...stylex.props(focus.inline)}>
          <span {...stylex.props(styles.prefix, focus.meta)}>Design /</span>
          <span {...stylex.props(focus.filename)}>{active?.name || 'Workspaces'}</span>
          {active && <span {...stylex.props(focus.count)}>{active.frames.length}</span>}
        </span>
      </ApexButton>
      <IconButton size="small" label="New or import design" disabled={menu === 'capturing'} xstyle={focus.icon} aria-haspopup="menu" aria-expanded={menu === 'add' || menu === 'create'} onClick={() => send({ type: 'ADD' })}>
        <Plus size={14} />
      </IconButton>
      <div {...stylex.props(focus.actions)}>
        <IconButton size="small" label="Undo (Ctrl/Cmd+Z)" disabled={!design.canUndo} xstyle={focus.icon} onClick={() => void design.undo()}>
          <ArrowCounterClockwise size={14} />
        </IconButton>
        <IconButton size="small" label="Redo (Ctrl/Cmd+Shift+Z)" disabled={!design.canRedo} xstyle={focus.icon} onClick={() => void design.redo()}>
          <ArrowClockwise size={14} />
        </IconButton>
        <ApexButton
          compact
          variant="quiet"
          icon={<ArrowLineDown size={13} />}
          disabled={!file}
          label="Export"
          title="Export active HTML artboard"
          xstyle={focus.action}
          aria-haspopup="menu"
          aria-expanded={menu === 'export'}
          onClick={() => send({ type: 'EXPORT' })}
        >
          <span {...stylex.props(focus.typeLabel)}>Export</span>
        </ApexButton>
        <IconButton
          size="small"
          label={paletteOpen ? 'Hide style inspector' : 'Show style inspector'}
          disabled={!active}
          aria-pressed={paletteOpen}
          xstyle={[focus.icon, paletteOpen && focus.selected]}
          onClick={onToggle}
        >
          <SlidersHorizontal size={14} />
        </IconButton>
      </div>
      {instant ? popover : <AnimatePresence initial={false}>{popover}</AnimatePresence>}
    </div>
  )
}

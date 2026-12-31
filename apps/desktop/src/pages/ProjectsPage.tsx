import * as stylex from '@stylexjs/stylex'
import { Badge } from '@astryxdesign/core/Badge'
import { Banner } from '@astryxdesign/core/Banner'
import { TextInput } from '@astryxdesign/core/TextInput'
import { useMachine } from '@xstate/react'
import { assign, fromPromise, setup } from 'xstate'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import { useId, useMemo, useState } from 'react'
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import { styles as pagesStyles } from 'apex-ui/styles/pages.stylex'
import { ArrowLineDown, CaretDown, Chats, Clock, Folder, FolderPlus, GitBranch, MagnifyingGlass, Plus, PushPin, Trash } from '@/components/icons'
import { Collapse, collapseMotionProps, MorphInline, PickerCaret, Reveal, SurfaceSwap, useInstantMotion } from '@/components/ContentMotion'
import type { HarnessId, ProjectRecord, ProjectSortMode } from '@/types/api'
import { formatRelative } from '@/lib/data'
import { errorMessage } from '@/lib/errors'
import { ApexButton, EmptyState, IconButton, Modal, SelectControl } from '@/components/ui'
import { sortProjects } from '@/lib/project-order'
import { styles } from './projectsPage.stylex'

type Operation = () => Promise<void>
const projectMachine = setup({
  types: {} as {
    context: { operation?: Operation; error?: string; target?: ProjectRecord }
    events: { type: 'RUN'; operation: Operation } | { type: 'REMOVE'; project: ProjectRecord } | { type: 'CLOSE' }
  },
  actors: { update: fromPromise<void, Operation>(({ input }) => input()) },
}).createMachine({
  initial: 'ready',
  context: {},
  states: {
    ready: {
      on: {
        RUN: { target: 'updating', actions: assign({ operation: ({ event }) => event.operation, error: undefined }) },
        REMOVE: { target: 'confirming', actions: assign({ target: ({ event }) => event.project }) },
      },
    },
    confirming: { on: { CLOSE: { target: 'ready', actions: assign({ target: undefined }) } } },
    updating: {
      invoke: {
        src: 'update', input: ({ context }) => context.operation!,
        onDone: 'ready',
        onError: { target: 'ready', actions: assign({ error: ({ event }) => errorMessage(event.error) }) },
      },
      exit: assign({ operation: undefined }),
    },
  },
})

interface ProjectsProps {
  projects: ProjectRecord[]
  sortMode: ProjectSortMode
  onSortChange?(mode: ProjectSortMode): void
  harness?: HarnessId
  onProjectsChanged?(projects: ProjectRecord[]): void
  onAdd(): void
  onOpen(project: ProjectRecord): void
  onRemove(project: ProjectRecord): void
  onTogglePin(project: ProjectRecord): void
}

const folderTones = [styles.violet, styles.blue, styles.teal, styles.gold, styles.rose]

function ProjectIcon({ id }: { id: string }) {
  // A project keeps its color when pins, filtering or sorting change its position.
  let tone = 0
  for (const char of id) tone = (tone * 31 + char.charCodeAt(0)) % folderTones.length
  return (
    <svg {...stylex.props(styles.folder, folderTones[tone])} aria-hidden="true" viewBox="0 0 42 36" width="36" height="32">
      <path fill="currentColor" d="M2 7Q2 3 6 3H15Q17 3 19 5L21 7H36Q40 7 40 11V29Q40 33 36 33H6Q2 33 2 29Z"/>
      <rect x="5" y="10" width="32" height="16" rx="2" fill="white" opacity=".9"/>
      <rect x="2" y="13" width="38" height="20" rx="4" fill="currentColor"/>
      <rect x="2" y="13" width="38" height="20" rx="4" fill="white" opacity=".22"/>
    </svg>
  )
}

function matchesProject(project: ProjectRecord, term: string) {
  return !term || [project.name, project.path, project.primaryFolder, ...project.folders, ...(project.extraFolders ?? []),
    project.gitBranch, ...(project.repositories?.flatMap(repo => [repo.path, repo.relativePath, repo.branch]) ?? []),
  ].some(value => value?.toLowerCase().includes(term))
}

function ProjectRow({ project, index, busy, expanded, onExpand, onOpen, onTogglePin, onRemove, add, remove }: {
  project: ProjectRecord
  index: number
  busy: boolean
  expanded?: boolean
  onExpand(open: boolean): void
  add(): void
  remove(path: string): void
} & Pick<ProjectsProps, 'onOpen' | 'onTogglePin' | 'onRemove'>) {
  const instant = useInstantMotion()
  const present = useIsPresent()
  const foldersId = useId()
  const repos = new Map(project.repositories?.map(repo => [repo.path, repo]))
  const linked = new Set(project.extraFolders)
  const paths = new Set([project.primaryFolder, ...linked, ...repos.keys()])
  const editable = !project.inferred && !project.readOnly
  const open = editable && (expanded ?? paths.size > 1)
  const branch = project.gitBranch || repos.get(project.primaryFolder)?.branch
  const { name, path, pinned, sessionCount } = project
  const opened = formatRelative(project.lastOpenedAt, 'narrow')
  return <motion.article
    className={`project-item ${stylex.props(styles.project).className ?? ''}`}
    aria-hidden={!present || undefined} inert={!present}
    layout={instant ? false : 'position'} layoutDependency={index}
    {...collapseMotionProps(instant)}
  >
    <div {...stylex.props(styles.grid, styles.details)}>
      <ApexButton variant="quiet" aria-label={name} title={`Open ${path}`} xstyle={styles.open}
        onClick={() => onOpen(project)}>
        <span {...stylex.props(styles.identity)}>
          <ProjectIcon id={project.id}/>
          <span {...stylex.props(styles.truncate)}>
            <strong {...stylex.props(styles.truncate, styles.name)}>{name}</strong>
            <span {...stylex.props(styles.truncate, styles.path)}>{path}</span>
          </span>
        </span>
      </ApexButton>
      <span {...stylex.props(styles.metric)}>
        {repos.size || branch ? <GitBranch size={14}/> : null}
        <span {...stylex.props(styles.truncate)} title={branch}>{branch || (repos.size ? 'Nested repositories' : 'No repository')}</span>
      </span>
      <span {...stylex.props(styles.metric)} title={`${sessionCount} ${sessionCount === 1 ? 'session' : 'sessions'}`}>
        <Chats size={14} {...stylex.props(styles.smallIcon)}/>{sessionCount}
      </span>
      <span {...stylex.props(styles.metric)} title={`Last opened ${formatRelative(project.lastOpenedAt)}`}>
        <Clock size={14} {...stylex.props(styles.smallIcon)}/><span {...stylex.props(styles.truncate)}>{opened}</span>
      </span>
      <div {...stylex.props(styles.controls)}>
        {editable && <ApexButton compact variant="quiet" aria-expanded={open} aria-controls={open ? foldersId : undefined}
          xstyle={[styles.toggle, open && styles.active]} onClick={() => onExpand(!open)}
          endIcon={<PickerCaret open={open} instant={instant} disclosure><CaretDown size={12}/></PickerCaret>}>
          {`Folders (${paths.size})`}
        </ApexButton>}
        {!project.inferred && <IconButton size="small" label={`${pinned ? 'Unpin' : 'Pin'} ${name}`} aria-pressed={pinned}
          xstyle={pinned && styles.pin} onClick={() => onTogglePin(project)}>
          <MorphInline morphKey={String(pinned)} instant={instant}><PushPin size={15} weight={pinned ? 'fill' : 'regular'}/></MorphInline>
        </IconButton>}
        <IconButton size="small" label={`Remove ${name}`} xstyle={styles.destructive} onClick={() => onRemove(project)}><Trash size={14}/></IconButton>
      </div>
    </div>
    <Reveal instant={instant}>
      {open && <div id={foldersId} {...stylex.props(styles.inset)}>
        <div {...stylex.props(styles.folders)}>
          <div {...stylex.props(styles.folderHeading)}>
            <strong>Repositories &amp; folders</strong>
            <ApexButton compact variant="quiet" icon={<FolderPlus size={14}/>} disabled={busy} onClick={add}>Add folder</ApexButton>
          </div>
          <AnimatePresence initial={false}>
            {[...paths].map(folder => {
              const repo = repos.get(folder)
              return <Collapse key={folder} instant={instant}>
                <div {...stylex.props(styles.folderRow)}>
                  {repo ? <GitBranch size={14}/> : <Folder size={14}/>}
                  <span {...stylex.props(styles.folderLabel)}>
                    <span {...stylex.props(styles.folderPath)} title={folder}>{repo && repo.relativePath !== '.' ? repo.relativePath : folder}</span>
                    {repo?.branch && <span {...stylex.props(styles.truncate, styles.folderBranch)} title={repo.branch}>{repo.branch}</span>}
                  </span>
                  <span {...stylex.props(styles.folderAction)}>
                    {folder === project.primaryFolder ? <Badge variant="neutral" label="Primary"/> :
                      linked.has(folder) && <ApexButton compact variant="quiet" xstyle={styles.destructive} disabled={busy}
                        title={`Unlink ${folder} and keep files on disk`} aria-label={`Remove ${folder}`} onClick={() => remove(folder)}>Remove</ApexButton>}
                  </span>
                </div>
              </Collapse>
            })}
          </AnimatePresence>
        </div>
      </div>}
    </Reveal>
  </motion.article>
}

export function ProjectsPage({ projects, sortMode, onSortChange, harness = 'pi', onProjectsChanged, onAdd, onOpen, onRemove, onTogglePin }: ProjectsProps) {
  const instant = useInstantMotion()
  const [query, setQuery] = useState('')
  const [pinnedOnly, setPinnedOnly] = useState(false)
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({})
  const [state, send] = useMachine(projectMachine)
  const { target, error } = state.context
  const busy = state.matches('updating')
  const close = () => send({ type: 'CLOSE' })
  const update = (change: (api: NonNullable<typeof window.apex>['projects']) => Promise<ProjectRecord | null>) =>
    send({ type: 'RUN', operation: async () => {
      if (!window.apex) throw new Error('Folder access requires the desktop app.')
      const api = window.apex.projects
      if (await change(api)) onProjectsChanged?.(await api.list(harness))
    } })
  const term = query.trim().toLowerCase()
  const visible = useMemo(() => sortProjects(projects.filter(project =>
    (!pinnedOnly || project.pinned) && matchesProject(project, term)
  ), sortMode), [projects, term, pinnedOnly, sortMode])
  const filtered = pinnedOnly || !!term
  const count = filtered ? `${visible.length} of ${projects.length}` : String(projects.length)
  return <motion.div layoutScroll className={`page scroll-area ${stylex.props(baseStyles.scrollArea, pagesStyles.page, styles.page).className ?? ''}`}>
    <div {...stylex.props(styles.inner)}>
      <header {...stylex.props(styles.line, styles.header)}>
        <h1 {...stylex.props(styles.title)}>Projects</h1>
        <span role="status" {...stylex.props(styles.count)}><MorphInline morphKey={count} instant={instant}>{count}</MorphInline></span>
        <div {...stylex.props(styles.line, styles.actions)}>
          <ApexButton xstyle={styles.headerButton} icon={<ArrowLineDown size={15}/>} disabled={busy} onClick={() => update(api => api.importCodeWorkspace(harness))}>Import .code-workspace</ApexButton>
          <ApexButton variant="primary" xstyle={styles.headerButton} icon={<Plus size={15}/>} onClick={onAdd}>Add project</ApexButton>
        </div>
      </header>
      <div {...stylex.props(styles.line, styles.tools)}>
        <TextInput label="Search projects" isLabelHidden placeholder="Search projects" startIcon={<MagnifyingGlass size={15}/>}
          value={query} onChange={setQuery} onKeyDown={event => {
            if (event.key === 'Escape' && query) { event.stopPropagation(); setQuery('') }
          }} containerXstyle={styles.search} controlXstyle={pagesStyles.pageSearchControl}/>
        <ApexButton icon={<PushPin size={14} weight={pinnedOnly ? 'fill' : 'regular'}/>} aria-pressed={pinnedOnly}
          xstyle={[styles.filter, pinnedOnly && styles.active]} onClick={() => setPinnedOnly(value => !value)}>Pinned</ApexButton>
        {onSortChange && <SelectControl label="Sort projects" value={sortMode}
          onChange={event => onSortChange(event.target.value === 'alphabetical' ? 'alphabetical' : 'recent')}>
          <option value="recent">Recent activity</option>
          <option value="alphabetical">Alphabetical</option>
        </SelectControl>}
      </div>
      <Reveal instant={instant}>{error && <Banner role="alert" status="error" title={error} />}</Reveal>
      <SurfaceSwap contentKey={visible.length ? 'list' : filtered ? 'empty-search' : 'empty'} instant={instant}>
        {visible.length ? <div className={`project-library ${stylex.props(styles.library).className ?? ''}`}>
          <div aria-hidden="true" {...stylex.props(styles.grid, styles.columns)}>
            <span>Project</span><span>Branch</span><span>Sessions</span><span>Last opened</span><span>Folders</span>
          </div>
          <AnimatePresence initial={false}>
            {visible.map((project, index) => (
              <ProjectRow key={project.id} index={index} project={project} busy={busy}
                expanded={expandedFolders[project.id]}
                onExpand={open => setExpandedFolders(prev => ({ ...prev, [project.id]: open }))}
                onOpen={onOpen} onTogglePin={onTogglePin} onRemove={item => send({ type: 'REMOVE', project: item })}
                add={() => update(api => api.addFolder(project.id, harness))}
                remove={path => update(api => api.removeFolder(project.id, path, harness))}/>
            ))}
          </AnimatePresence>
        </div> : <EmptyState icon={<Folder size={25}/>} title={filtered ? pinnedOnly && !term ? 'No pinned projects' : 'No matching projects' : 'Add your first project'}>
          {filtered ? <ApexButton onClick={() => { setQuery(''); setPinnedOnly(false) }}>Clear filters</ApexButton> : 'Choose a local folder to start persistent Prime sessions.'}
        </EmptyState>}
      </SurfaceSwap>
      <AnimatePresence initial={false}>
        {target && <Modal key={target.id} title="Remove project" onClose={close} footer={<>
          <ApexButton variant="quiet" onClick={close}>Cancel</ApexButton>
          <ApexButton variant="danger" onClick={() => { close(); onRemove(target) }}>Remove</ApexButton>
        </>}>
          <p>Remove “{target.name}” from Prime Work? The folders and saved Prime sessions will be kept.</p>
        </Modal>}
      </AnimatePresence>
    </div>
  </motion.div>
}

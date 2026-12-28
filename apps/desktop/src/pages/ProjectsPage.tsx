import * as stylex from '@stylexjs/stylex'
import { Badge } from '@astryxdesign/core/Badge'
import { Banner } from '@astryxdesign/core/Banner'
import { TextInput } from '@astryxdesign/core/TextInput'
import { useMachine } from '@xstate/react'
import { assign, fromPromise, setup } from 'xstate'
import { AnimatePresence, motion } from 'motion/react'
import { useMemo, useState } from 'react'
import { styles as responsiveLayoutStyles, projectItemMarker } from 'apex-ui/styles/responsive-layout.stylex'
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import { styles as pagesStyles } from 'apex-ui/styles/pages.stylex'
import { styles as responsiveStyles } from 'apex-ui/styles/responsive.stylex'
import { ArrowUpRight, Folder, FolderPlus, FolderSimpleStar, GitBranch, MagnifyingGlass, PushPin, Trash } from '@/components/icons'
import { collapseMotionProps, useInstantMotion } from '@/components/ContentMotion'
import type { HarnessId, ProjectRecord, ProjectSortMode } from '@/types/api'
import { formatRelative } from '@/lib/data'
import { errorMessage } from '@/lib/errors'
import { ApexButton, EmptyState, IconButton, Modal } from '@/components/ui'
import { sortProjects } from '@/lib/project-order'

const styles = stylex.create({
  actions: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  article: { flexWrap: 'wrap' },
  folders: { width: '100%', paddingInlineStart: 50, paddingBottom: 8, fontSize: 'var(--fs-meta)' },
  row: { display: 'flex', alignItems: 'center', gap: 8, minHeight: 30 },
  path: { minWidth: 0, flexGrow: 1, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis', color: 'var(--text-secondary)' },
  open: { justifyContent: 'flex-start', textAlign: 'left', height: 'auto' },
})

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
  harness?: HarnessId
  onProjectsChanged?(projects: ProjectRecord[]): void
  onAdd(): void
  onOpen(project: ProjectRecord): void
  onRemove(project: ProjectRecord): void
  onTogglePin(project: ProjectRecord): void
}

function ProjectFolders({ project, busy, add, remove }: {
  project: ProjectRecord
  busy: boolean
  add(): void
  remove(path: string): void
}) {
  const instant = useInstantMotion()
  const repos = new Map(project.repositories?.map(repo => [repo.path, repo]))
  const linked = new Set(project.extraFolders)
  const paths = new Set([project.primaryFolder, ...linked, ...repos.keys()])
  const [expanded, setExpanded] = useState(paths.size > 1)
  return <>
    <ApexButton compact variant="quiet" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{`Folders (${paths.size})`}</ApexButton>
    <AnimatePresence initial={false}>
      {expanded && <motion.div {...stylex.props(styles.folders)} {...collapseMotionProps(instant)}>
        <div {...stylex.props(styles.row)}>
          <strong {...stylex.props(styles.path)}>Repositories &amp; folders</strong>
          <ApexButton compact icon={<FolderPlus size={13}/>} disabled={busy} onClick={add}>Add folder</ApexButton>
        </div>
        {[...paths].map(path => {
          const repo = repos.get(path)
          return <div key={path} {...stylex.props(styles.row)}>
            {repo ? <GitBranch size={13}/> : <Folder size={13}/>}
            <span {...stylex.props(styles.path)} title={path}>{repo && repo.relativePath !== '.' ? repo.relativePath : path}</span>
            {repo?.branch && <span>{repo.branch}</span>}
            {path === project.primaryFolder ? <Badge variant="neutral" label="Primary"/> :
              linked.has(path) && <ApexButton compact variant="quiet" disabled={busy} title={`Unlink ${path} and keep files on disk`} onClick={() => remove(path)}>Remove</ApexButton>}
          </div>
        })}
      </motion.div>}
    </AnimatePresence>
  </>
}

export function ProjectsPage({ projects, sortMode, harness = 'pi', onProjectsChanged, onAdd, onOpen, onRemove, onTogglePin }: ProjectsProps) {
  const instant = useInstantMotion()
  const [query, setQuery] = useState('')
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
  const visible = useMemo(() => sortProjects(projects.filter(project =>
    [project.name, ...project.folders, project.gitBranch, ...(project.repositories?.map(repo => repo.path) ?? [])].join(' ').toLowerCase().includes(query.toLowerCase())
  ), sortMode), [projects, query, sortMode])
  return <motion.div layoutScroll className={`page scroll-area ${stylex.props(baseStyles.scrollArea, pagesStyles.page).className ?? ''}`}>
    <div className={`page-container ${stylex.props(pagesStyles.pageContainer, responsiveStyles.pageContainer, responsiveLayoutStyles.pageContainerPageContainer).className ?? ''}`}>
      <header className={`page-header ${stylex.props(pagesStyles.pageHeader, responsiveStyles.pageHeader, responsiveLayoutStyles.pageHeaderPageHeader).className ?? ''}`}>
        <div><h1>Projects</h1><p {...stylex.props(pagesStyles.prettyText)}>Local folders and ongoing work available to Prime.</p></div>
        <div {...stylex.props(styles.actions)}>
          <ApexButton disabled={busy} onClick={() => update(api => api.importCodeWorkspace(harness))}>Import .code-workspace</ApexButton>
          <ApexButton variant="primary" icon={<FolderPlus size={14}/>} onClick={onAdd}>Add project</ApexButton>
        </div>
      </header>
      <div className={`page-tools ${stylex.props(pagesStyles.pageTools, responsiveStyles.pageTools, responsiveLayoutStyles.directoryTools).className ?? ''}`}>
        <TextInput label="Search projects" isLabelHidden placeholder="Search projects" startIcon={<MagnifyingGlass size={14}/>} value={query} onChange={setQuery} containerClassName="page-search" containerXstyle={pagesStyles.pageSearch} controlXstyle={pagesStyles.pageSearchControl}/>
        <span {...stylex.props(pagesStyles.tabularNums)}>{visible.length} {visible.length === 1 ? 'project' : 'projects'}</span>
      </div>
      {error && <Banner role="alert" status="error" title={error}/>}
      {visible.length ? <div className={`project-library ${stylex.props(pagesStyles.projectLibrary).className ?? ''}`}>
        {visible.map((project, index) => <motion.article key={project.id} layout={instant ? false : 'position'} layoutDependency={index}
          transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }} className={`project-item ${stylex.props(projectItemMarker, pagesStyles.projectItem, styles.article).className ?? ''}`}>
          <ApexButton variant="quiet" aria-label={project.name} xstyle={[pagesStyles.projectItemOpen, styles.open]} onClick={() => onOpen(project)}>
            <span {...stylex.props(pagesStyles.projectItemIcon)}><FolderSimpleStar size={19}/></span>
            <span className={`project-item__body ${stylex.props(pagesStyles.projectItemBody).className ?? ''}`}>
              <strong>{project.name} {project.pinned && <PushPin size={11}/>}</strong>
              <span {...stylex.props(pagesStyles.projectItemPath)}>{project.path}</span>
              <span className={`project-item__meta ${stylex.props(pagesStyles.projectItemMeta).className ?? ''}`}>
                <span><GitBranch size={12}/> {project.gitBranch ?? (project.repositories?.length ? 'Nested repositories' : 'No repository')}</span>
                <span {...stylex.props(pagesStyles.tabularNums)}>{project.sessionCount} sessions</span>
                <span>Opened {formatRelative(project.lastOpenedAt)}</span>
              </span>
            </span>
          </ApexButton>
          <div className={`project-item__actions ${stylex.props(pagesStyles.projectItemActions, responsiveStyles.projectItemActions, responsiveLayoutStyles.projectItemActions).className ?? ''}`}>
            <IconButton label={`Open ${project.name}`} onClick={() => onOpen(project)}><ArrowUpRight size={14}/></IconButton>
            {!project.inferred && <IconButton label={`${project.pinned ? 'Unpin' : 'Pin'} ${project.name}`} onClick={() => onTogglePin(project)}><PushPin size={14}/></IconButton>}
            <IconButton label={`Remove ${project.name}`} onClick={() => send({ type: 'REMOVE', project })}><Trash size={14}/></IconButton>
          </div>
          {!project.inferred && !project.readOnly && <ProjectFolders project={project} busy={busy}
            add={() => update(api => api.addFolder(project.id, harness))}
            remove={path => update(api => api.removeFolder(project.id, path, harness))}/>}
        </motion.article>)}
      </div> : <EmptyState icon={<Folder size={25}/>} title={query ? 'No matching projects' : 'Add your first project'}>
        {query ? 'Try a project name, folder, or branch.' : 'Choose a local folder to start persistent Prime sessions.'}
      </EmptyState>}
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

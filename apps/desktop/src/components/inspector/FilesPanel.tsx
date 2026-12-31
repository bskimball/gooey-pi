import * as stylex from '@stylexjs/stylex'
import { Banner } from '@astryxdesign/core/Banner'
import { TextInput } from '@astryxdesign/core/TextInput'
import { useMachine, useSelector } from '@xstate/react'
import { styles as activityStyles } from 'apex-ui/styles/activity.stylex'
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import { styles as filesPanelStyles } from 'apex-ui/styles/files-panel.stylex'
import { styles as inspectorStyles } from 'apex-ui/styles/inspector.stylex'
import { styles as overlaysStyles } from 'apex-ui/styles/overlays.stylex'
import { InlineReveal, Reveal, useInstantMotion } from '../ContentMotion'
import { AnimatePresence } from 'motion/react'
import { useEffect, useMemo, useState } from 'react'
import { useStableCallback } from '@/hooks/useStableCallback'
import { fetchProjectFiles, invalidateProjectFileIndex, isProjectFileIndexFresh } from '@/hooks/useProjectFileIndex'
import { basename } from '@/lib/data'
import { errorMessage } from '@/lib/errors'
import type { GitStatus, ProjectRecord } from '@/types/api'
import {
  ArrowsClockwise,
  Crosshair,
  FilePlus,
  Folder,
  FolderOpen,
  FolderPlus,
  MagnifyingGlass,
  X,
} from '../icons'
import { ApexButton, EmptyState, IconButton } from '../ui'
import type { EditorActions, EditorActor } from './editorPanelMachine'
import { FileTreeRow, fileTreeRows, getFileIcon } from './FileTreeRow'
import {
  CurrentFilePreview,
  FileCreateModal,
  FileDeleteModal,
  FileRenameModal,
  ancestorDirectoryIds,
} from './FilesPanelModals'
import { filesPanelMachine, type ExpandedRemap, type FileMutationKind, type FilesPanelViewState } from './filesPanelMachine'
import {
  initialTree,
  treeSnapshot,
  useFileTreeView,
  useFileTreeDrag,
  ROOT_DROP_HIGHLIGHT_ID,
  buildProjectTree,
  buildTreeFromEntries,
  collectDirectoryIds,
  filterFileTree,
  flattenVisibleTree,
  resolveDropTarget,
  type DropTargetInfo,
  type FileTreeNode,
} from './fileTree'

export {
  buildProjectTree,
  buildTreeFromEntries,
  collectDirectoryIds,
  filterFileTree,
  flattenVisibleTree,
  getFileIcon,
  resolveDropTarget,
  type FileTreeNode,
}

const localStyles = stylex.create({
  search: { flexGrow: 1, flexBasis: 0, minWidth: 0 },
  emptyActions: {
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
  },
  moveError: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    paddingBlock: 6,
    paddingInline: 8,
    borderBottomWidth: 1,
    borderBottomStyle: 'solid',
    borderBottomColor: 'var(--border)',
  },
  moveErrorBanner: {
    flex: 1,
    minWidth: 0,
  },
  dropTarget: {
    backgroundColor: 'var(--surface-selected)',
    outlineWidth: 1,
    outlineStyle: 'solid',
    outlineColor: 'var(--interaction-accent, var(--apex))',
    outlineOffset: -1,
  },
})

function fileManagerName(platform?: NodeJS.Platform): string {
  if (platform === 'darwin') return 'Finder'
  if (platform === 'win32') return 'File Explorer'
  return 'file manager'
}

export type { FilesPanelViewState }

type FilesPanelProps = EditorActions & {
  editorActor?: EditorActor
  viewStateCache?: Map<string, FilesPanelViewState>
  onMentionInChat?(path: string): void
  onNotify?(message: string): void
  project?: ProjectRecord
  git: GitStatus
  platform?: NodeJS.Platform
  onOpen?(path: string): void
  onReveal(path: string): void
  onGrantProject?(): Promise<void> | void
  onRefreshGit?(): Promise<void> | void
  onPathRenamed?(event: { root: string; oldPath: string; newPath: string }): void
  onPathDeleted?(event: { root: string; path: string }): void
}

export function FilesPanel(props: FilesPanelProps) {
  const { project } = props
  if (!project) {
    return (
      <EmptyState icon={<Folder size={24} />} title="No project files">
        Choose a local project to inspect files.
      </EmptyState>
    )
  }
  const projectKey = JSON.stringify([project.harness, project.id, project.primaryFolder, project.folders])
  return <ProjectFiles key={projectKey} {...props} project={project} projectKey={projectKey} />
}

function ProjectFiles({
  projectKey,
  viewStateCache,
  editorActor,
  onMentionInChat,
  onNotify,
  project,
  git,
  platform,
  onOpen,
  onReveal,
  onOpenInEditor,
  onOpenInVsCode,
  onGrantProject,
  onRefreshGit,
  onPathRenamed,
  onPathDeleted,
}: FilesPanelProps & { project: ProjectRecord; projectKey: string }) {
  const [projectRoots] = useState(() => project.folders.length ? project.folders : [project.primaryFolder])
  const [input] = useState(() => initialTree(projectRoots, project.primaryFolder, project.harness, viewStateCache?.get(projectKey)))
  const [state, send, actor] = useMachine(filesPanelMachine, { input })
  const activeEditorFileId = useSelector(editorActor, snapshot => snapshot?.context.activeId)
  const activeRoot = projectRoots.find(root => activeEditorFileId?.startsWith(`${root}\0`))
  const [openMenuNodeId, setOpenMenuNodeId] = useState<string | null>(null)
  const {
    query,
    treeRoots,
    expandedIds,
    error,
    skipped,
    visibleLimit,
    selectedFile,
    createKind,
    targetRoot,
    parentPath,
    targetNode,
    nameInput,
    mutationError,
    dragSource,
    dropTarget,
    actionError,
  } = state.context
  const loading = state.matches({ tree: 'loading' })
  const refreshing = state.matches({ tree: 'refreshing' })
  const spinning = loading || refreshing
  const createOpen = state.matches({ mutation: 'create' })
  const renameOpen = state.matches({ mutation: 'rename' })
  const deleteOpen = state.matches({ mutation: 'delete' })
  const moving = state.matches({ drag: 'moving' })
  const submitting =
    state.matches({ mutation: { create: 'submitting' } }) ||
    state.matches({ mutation: { rename: 'submitting' } }) ||
    state.matches({ mutation: { delete: 'submitting' } })

  const readOnly = Boolean(project.readOnly || project.inferred)
  const isMultiRoot = projectRoots.length > 1

  const reduceMotion = useInstantMotion()
  const [keyboardTree, setKeyboardTree] = useState(false)

  const load = useStableCallback(async (options?: {
    force?: boolean
    refresh?: boolean
    ensureExpandedIds?: readonly string[]
    remapExpanded?: ExpandedRemap
  }) => {
    if (!window.apex) return send({ type: 'CLEAR' })
    send({ type: options?.refresh || 'treeRoots' in input ? 'REFRESH' : 'LOAD' })
    const token = actor.getSnapshot().context.loadToken
    try {
      const groups = await Promise.all(
        projectRoots.map(async (root) => ({
          root,
          listing: await fetchProjectFiles(root, project.harness, options),
        })),
      )
      if (actor.getSnapshot().context.loadToken !== token) return
      send({
        type: 'LOADED',
        token,
        ...treeSnapshot(groups, project.primaryFolder),
        ensureExpandedIds: options?.ensureExpandedIds,
        remapExpanded: options?.remapExpanded,
      })
    } catch (reason) {
      send({ type: 'FAILED', token, error: errorMessage(reason) })
    }
  })

  useEffect(() => {
    if ('treeRoots' in input && projectRoots.every(root => isProjectFileIndexFresh(root, project.harness))) return
    void load()
  }, [input, projectRoots, project.harness, load])

  useEffect(() => {
    const api = window.apex?.projects
    if (!api?.onFilesChanged || !api.watchFiles) return
    const unsubscribe = api.onFilesChanged(({ root }) => {
      if (!projectRoots.includes(root)) return
      invalidateProjectFileIndex(root, project.harness)
      void load({ refresh: true, force: true })
    })
    void api.watchFiles(projectRoots, project.harness).catch(() => undefined)
    return () => {
      unsubscribe()
      void api.unwatchFiles?.().catch(() => undefined)
    }
  }, [projectRoots, project.harness, load])

  const changed = useMemo(
    () => new Map(git.files.map((file) => [file.path, file.status])),
    [git.files],
  )

  const isSearching = Boolean(query.trim())
  const filteredTree = useMemo(() => filterFileTree(treeRoots, query), [treeRoots, query])
  const visibleNodes = useMemo(
    () => flattenVisibleTree(filteredTree, expandedIds, isSearching),
    [filteredTree, expandedIds, isSearching],
  )
  const displayedNodes = useMemo(() => visibleNodes.slice(0, visibleLimit), [visibleNodes, visibleLimit])

  const allDirIds = useMemo(() => collectDirectoryIds(treeRoots), [treeRoots])

  const toggleExpand = useStableCallback((id: string) => send({ type: 'TOGGLE', id }))
  const view = useFileTreeView(projectKey, viewStateCache, expandedIds, query,
    state.matches({ tree: 'loaded' }) || 'treeRoots' in input, displayedNodes, toggleExpand)

  function revealActive() {
    if (!activeRoot || !activeEditorFileId) return
    const ids = ancestorDirectoryIds(activeRoot, activeEditorFileId.slice(activeRoot.length + 1), isMultiRoot)
    const nodes = flattenVisibleTree(treeRoots, new Set([...expandedIds, ...ids]), false)
    setKeyboardTree(true)
    view.pendingFocus.current = activeEditorFileId
    send({ type: 'REVEAL', ids, limit: nodes.findIndex(node => node.id === activeEditorFileId) + 1 })
  }
  const collapseAll = () => send({ type: 'EXPAND', ids: new Set() })
  const expandAll = () => send({ type: 'EXPAND', ids: allDirIds })

  const openCreate = (kind: FileMutationKind, root: string, parent = '') => {
    if (readOnly) return
    send({ type: 'OPEN_CREATE', kind, root, parentPath: parent })
  }

  const completePathRename = async (
    root: string,
    renamed: { oldPath: string; path: string; type: 'file' | 'directory' },
  ) => {
    invalidateProjectFileIndex(root, project.harness)
    onPathRenamed?.({ root, oldPath: renamed.oldPath, newPath: renamed.path })
    if (
      selectedFile &&
      selectedFile.root === root &&
      (selectedFile.path === renamed.oldPath || selectedFile.path.startsWith(`${renamed.oldPath}/`))
    ) {
      send({ type: 'SELECT', file: null })
    }
    const ensureExpandedIds = ancestorDirectoryIds(root, renamed.path, isMultiRoot, false)
    await load({
      refresh: true,
      ensureExpandedIds,
      remapExpanded:
        renamed.type === 'directory'
          ? { root, oldPath: renamed.oldPath, newPath: renamed.path }
          : undefined,
    })
    void onRefreshGit?.()
  }

  const submitCreate = async (relativePath: string) => {
    if (readOnly || !targetRoot) return
    const projectsApi = window.apex?.projects
    if (!projectsApi) {
      send({ type: 'MUTATION_ERROR', error: 'File changes are available in the desktop app.' })
      return
    }
    send({ type: 'SUBMIT_MUTATION' })
    try {
      if (createKind === 'file') {
        const created = await projectsApi.createFile(targetRoot, relativePath, '', project.harness)
        invalidateProjectFileIndex(targetRoot, project.harness)
        send({ type: 'MUTATION_SUCCESS' })
        const ensureExpandedIds = ancestorDirectoryIds(targetRoot, created.path, isMultiRoot, false)
        await load({ refresh: true, ensureExpandedIds })
        void onRefreshGit?.()
        onOpenInEditor?.({
          root: targetRoot,
          path: created.path,
          fullPath: created.fullPath,
          harness: project.harness,
        })
      } else {
        const created = await projectsApi.createDirectory(targetRoot, relativePath, project.harness)
        invalidateProjectFileIndex(targetRoot, project.harness)
        send({ type: 'MUTATION_SUCCESS' })
        const ensureExpandedIds = ancestorDirectoryIds(targetRoot, created.path, isMultiRoot, true)
        await load({ refresh: true, ensureExpandedIds })
        void onRefreshGit?.()
      }
    } catch (reason) {
      send({ type: 'MUTATION_ERROR', error: errorMessage(reason) })
    }
  }

  const submitRename = async (nextPath: string) => {
    if (readOnly || !targetNode) return
    const projectsApi = window.apex?.projects
    if (!projectsApi) {
      send({ type: 'MUTATION_ERROR', error: 'File changes are available in the desktop app.' })
      return
    }
    send({ type: 'SUBMIT_MUTATION' })
    try {
      const renamed = await projectsApi.renamePath(targetNode.root, targetNode.path, nextPath, project.harness)
      send({ type: 'MUTATION_SUCCESS' })
      await completePathRename(targetNode.root, renamed)
    } catch (reason) {
      send({ type: 'MUTATION_ERROR', error: errorMessage(reason) })
    }
  }

  const submitMove = async (source: FileTreeNode, target: DropTargetInfo) => {
    if (readOnly || moving) return
    const projectsApi = window.apex?.projects
    if (!projectsApi) {
      send({ type: 'MOVE_ERROR', error: 'File changes are available in the desktop app.' })
      return
    }
    send({ type: 'DRAG_DROP' })
    try {
      const renamed = await projectsApi.renamePath(source.root, source.path, target.nextPath, project.harness)
      send({ type: 'MOVE_SUCCESS' })
      await completePathRename(source.root, renamed)
    } catch (reason) {
      send({ type: 'MOVE_ERROR', error: errorMessage(reason) })
    }
  }

  const submitDelete = async () => {
    if (readOnly || !targetNode) return
    const projectsApi = window.apex?.projects
    if (!projectsApi) {
      send({ type: 'MUTATION_ERROR', error: 'File changes are available in the desktop app.' })
      return
    }
    send({ type: 'SUBMIT_MUTATION' })
    try {
      const deleted = await projectsApi.deletePath(targetNode.root, targetNode.path, project.harness)
      invalidateProjectFileIndex(targetNode.root, project.harness)
      onPathDeleted?.({ root: targetNode.root, path: deleted.path })
      if (
        selectedFile &&
        selectedFile.root === targetNode.root &&
        (selectedFile.path === deleted.path || selectedFile.path.startsWith(`${deleted.path}/`))
      ) {
        send({ type: 'SELECT', file: null })
      }
      send({ type: 'MUTATION_SUCCESS' })
      await load({ refresh: true })
      void onRefreshGit?.()
    } catch (reason) {
      send({ type: 'MUTATION_ERROR', error: errorMessage(reason) })
    }
  }

  const drag = useFileTreeDrag(state.context, send, project.primaryFolder, readOnly, moving, isMultiRoot, isSearching, setOpenMenuNodeId, submitMove)
  const menuChange = useStableCallback((id: string, open: boolean) => setOpenMenuNodeId(current => open ? id : current === id ? null : current))
  const preview = useStableCallback((file: FileTreeNode) => send({ type: 'SELECT', file }))
  const newFile = useStableCallback((root: string, parent: string) => openCreate('file', root, parent))
  const newFolder = useStableCallback((root: string, parent: string) => openCreate('directory', root, parent))
  const rename = useStableCallback((node: FileTreeNode) => send({ type: 'OPEN_RENAME', node }))
  const remove = useStableCallback((node: FileTreeNode) => send({ type: 'OPEN_DELETE', node }))
  const duplicate = useStableCallback((node: FileTreeNode) => {
    if (readOnly || !node.path) return
    send({
      type: 'DUPLICATE', node, harness: project.harness,
      onSuccess(path) {
        void load({ refresh: true, ensureExpandedIds: ancestorDirectoryIds(node.root, path, isMultiRoot) })
        void onRefreshGit?.()
        onNotify?.(`Duplicated as ${path}`)
      },
    })
  })
  const copyPath = useStableCallback(async (path: string, kind: 'relative' | 'full') => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable')
      await navigator.clipboard.writeText(path)
      onNotify?.(`Copied ${kind} path`)
    } catch (reason) {
      send({ type: 'COPY_ERROR', error: `Unable to copy path: ${errorMessage(reason)}` })
    }
  })

  const managerName = fileManagerName(platform)
  const isRootDropTarget = dropTarget?.highlightId === ROOT_DROP_HIGHLIGHT_ID

  return (
    <div className={`files-panel ${stylex.props(filesPanelStyles.filesPanel).className ?? ''}`}>
      <AnimatePresence initial={false}>
        {selectedFile ? (
          <CurrentFilePreview
            key={`${selectedFile.id}:${project.harness}`}
            node={selectedFile}
            harness={project.harness}
            onOpen={onOpen}
            onClose={() => send({ type: 'SELECT', file: null })}
          />
        ) : null}
        {createOpen ? (
          <FileCreateModal
            key={`create:${createKind}:${targetRoot}:${parentPath}`}
            kind={createKind}
            roots={projectRoots}
            targetRoot={targetRoot || project.primaryFolder}
            parentPath={parentPath}
            value={nameInput}
            error={mutationError}
            submitting={submitting}
            platform={platform}
            onRootChange={(root) => send({ type: 'SET_TARGET_ROOT', root })}
            onChange={(value) => send({ type: 'SET_NAME_INPUT', value })}
            onSubmit={(relativePath) => void submitCreate(relativePath)}
            onClose={() => send({ type: 'CLOSE_MUTATION' })}
          />
        ) : null}
        {renameOpen && targetNode ? (
          <FileRenameModal
            key={`rename:${targetNode.id}`}
            node={targetNode}
            value={nameInput}
            error={mutationError}
            submitting={submitting}
            platform={platform}
            onChange={(value) => send({ type: 'SET_NAME_INPUT', value })}
            onSubmit={(nextPath) => void submitRename(nextPath)}
            onClose={() => send({ type: 'CLOSE_MUTATION' })}
          />
        ) : null}
        {deleteOpen && targetNode ? (
          <FileDeleteModal
            key={`delete:${targetNode.id}`}
            node={targetNode}
            error={mutationError}
            submitting={submitting}
            onConfirm={() => void submitDelete()}
            onClose={() => send({ type: 'CLOSE_MUTATION' })}
          />
        ) : null}
      </AnimatePresence>

      <div className={`files-search ${stylex.props(filesPanelStyles.filesSearch).className ?? ''}`}>
        <TextInput
          type="search"
          size="sm"
          label="Filter project paths"
          isLabelHidden
          value={query}
          onChange={(nextQuery) => send({ type: 'QUERY', query: nextQuery })}
          placeholder="Filter paths"
          startIcon={<MagnifyingGlass size={13} />}
          hasClear
          controlClassName="files-search__input"
          containerXstyle={localStyles.search}
        />
        {!readOnly ? (
          <>
            <IconButton
              size="small"
              label="New file"
              title="New file"
              onClick={() => openCreate('file', project.primaryFolder, '')}
            >
              <FilePlus size={13} />
            </IconButton>
            <IconButton
              size="small"
              label="New folder"
              title="New folder"
              onClick={() => openCreate('directory', project.primaryFolder, '')}
            >
              <FolderPlus size={13} />
            </IconButton>
          </>
        ) : null}
        <InlineReveal instant={reduceMotion}>
          {activeRoot ? (
            <IconButton size="small" label="Reveal active editor file" title="Reveal active file" onClick={revealActive}>
              <Crosshair size={13} />
            </IconButton>
          ) : null}
        </InlineReveal>
        <InlineReveal instant={reduceMotion}>
          {!isSearching && allDirIds.size > 0 ? (
            expandedIds.size > 0 ? (
              <IconButton size="small" label="Collapse all folders" onClick={collapseAll}>
                <Folder size={13} />
              </IconButton>
            ) : (
              <IconButton size="small" label="Expand all folders" onClick={expandAll}>
                <FolderOpen size={13} />
              </IconButton>
            )
          ) : null}
        </InlineReveal>
        <IconButton size="small" label="Refresh project files" onClick={() => void load({ refresh: true, force: true })}>
          <ArrowsClockwise
            className={[
              spinning ? 'spin' : '',
              stylex.props(spinning && activityStyles.spin, spinning && overlaysStyles.spin).className,
            ]
              .filter(Boolean)
              .join(' ')}
            size={13}
          />
        </IconButton>
      </div>

      {readOnly ? (
        <div className={`changes-read-only ${stylex.props(inspectorStyles.changesReadOnly).className ?? ''}`} role="note">
          <span>This project is read-only because it was discovered from session history.</span>
          {onGrantProject ? (
            <ApexButton compact onClick={() => void onGrantProject()}>
              Add project
            </ApexButton>
          ) : null}
        </div>
      ) : null}

      <Reveal instant={reduceMotion}>
        {actionError ? (
          <div {...stylex.props(localStyles.moveError)}>
            <div {...stylex.props(localStyles.moveErrorBanner)}>
              <Banner status="error" role="alert" title={actionError.message} />
            </div>
            <IconButton size="small" label={`Dismiss ${actionError.operation} error`} onClick={() => send({ type: 'DISMISS_ACTION_ERROR' })}>
              <X size={13} />
            </IconButton>
          </div>
        ) : null}
      </Reveal>

      <div
        role="tree"
        aria-label="Project files"
        ref={view.treeRef}
        onPointerDownCapture={() => setKeyboardTree(false)}
        onKeyDownCapture={() => setKeyboardTree(true)}
        onScroll={view.saveScroll}
        className={`file-tree scroll-area ${stylex.props(baseStyles.scrollArea, filesPanelStyles.fileTree).className ?? ''}`}
        onDragOver={drag.handleRootDragOver}
        onDrop={drag.handleRootDrop}
        onDragLeave={drag.handleTreeDragLeave}
      >
        <button
          type="button"
          className={`tree-root ${stylex.props(filesPanelStyles.treeRoot, isRootDropTarget && localStyles.dropTarget).className ?? ''}`}
          data-drop-target={isRootDropTarget ? 'true' : undefined}
          onClick={() => onReveal(project.primaryFolder)}
          onDragOver={drag.handleRootDragOver}
          onDrop={drag.handleRootDrop}
          title={project.primaryFolder}
        >
          <Folder size={14} />
          <strong>
            {project.folders.length > 1 ? `${project.folders.length} project folders` : basename(project.primaryFolder)}
          </strong>
        </button>

        <Reveal instant={reduceMotion}>
          {loading ? (
            <div className="compact-state" role="status">
              <EmptyState title="Loading project files…">{null}</EmptyState>
            </div>
          ) : null}
        </Reveal>
        <Reveal instant={reduceMotion}>
          {error ? <Banner status="error" role="alert" title={`Unable to list project files: ${error}`} /> : null}
        </Reveal>
        {!loading && !error && skipped > 0 ? (
          <p className={`file-tree__skipped ${stylex.props(filesPanelStyles.fileTreeSkipped).className ?? ''}`}>
            {skipped} {skipped === 1 ? 'folder' : 'folders'} could not be read and {skipped === 1 ? 'was' : 'were'}{' '}
            skipped.
          </p>
        ) : null}

        {!loading && !error
          ? fileTreeRows(displayedNodes, reduceMotion || keyboardTree || isSearching, node => (
              <FileTreeRow
                node={node}
                harness={project.harness}
                status={node.root === project.primaryFolder ? changed.get(node.path) : undefined}
                isExpanded={isSearching || expandedIds.has(node.id)}
                isSearching={isSearching}
                readOnly={readOnly}
                reduceMotion={reduceMotion || keyboardTree}
                managerName={managerName}
                menuOpen={openMenuNodeId === node.id}
                isDragging={dragSource?.id === node.id}
                isDropTarget={dropTarget?.highlightId === node.id}
                isActiveFile={node.id === activeEditorFileId}
                isFocused={view.focusedId === node.id}
                onFocusNode={view.setFocused}
                onNavigate={view.navigate}
                onMenuOpenChange={menuChange}
                onDuplicate={duplicate}
                onCopyPath={copyPath}
                onMentionInChat={onMentionInChat}
                onToggleExpand={toggleExpand}
                onOpenInEditor={onOpenInEditor}
                onOpenInVsCode={onOpenInVsCode}
                onSelectPreview={preview}
                onReveal={onReveal}
                onNewFile={newFile}
                onNewFolder={newFolder}
                onRename={rename}
                onDelete={remove}
                onDragStart={drag.handleRowDragStart}
                onDragOver={drag.handleRowDragOver}
                onDrop={drag.handleRowDrop}
                onDragEnd={drag.handleDragEnd}
              />
            ))
          : null}

        {!loading && !error && visibleNodes.length > displayedNodes.length ? (
          <ApexButton
            compact
            variant="quiet"
            className="file-tree__show-more"
            onClick={() => send({ type: 'MORE', count: visibleNodes.length })}
          >
            Show {Math.min(1_000, visibleNodes.length - displayedNodes.length)} more paths
          </ApexButton>
        ) : null}

        <Reveal instant={reduceMotion}>
          {!loading && !error && treeRoots.length > 0 && visibleNodes.length === 0 ? (
            <div className="compact-state">
              <EmptyState title={query.trim() ? `No files match “${query}”.` : 'No project files found.'}>
                {null}
              </EmptyState>
            </div>
          ) : null}
        </Reveal>

        <Reveal instant={reduceMotion}>
          {!loading && !error && treeRoots.length === 0 ? (
            <div className="compact-state">
              <EmptyState
                title="No project files found."
                action={
                  !readOnly ? (
                    <div {...stylex.props(localStyles.emptyActions)}>
                      <ApexButton
                        compact
                        icon={<FilePlus size={13} />}
                        onClick={() => openCreate('file', project.primaryFolder, '')}
                      >
                        New file
                      </ApexButton>
                      <ApexButton
                        compact
                        variant="quiet"
                        icon={<FolderPlus size={13} />}
                        onClick={() => openCreate('directory', project.primaryFolder, '')}
                      >
                        New folder
                      </ApexButton>
                    </div>
                  ) : undefined
                }
              >
                {null}
              </EmptyState>
            </div>
          ) : null}
        </Reveal>
      </div>
    </div>
  )
}

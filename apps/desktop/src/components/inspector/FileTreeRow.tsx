import * as stylex from '@stylexjs/stylex'
import type { DropdownMenuOption } from '@astryxdesign/core/DropdownMenu'
import { TransientMenu } from '../TransientMenu'
import { Reveal } from '../ContentMotion'
import { AnimatePresence } from 'motion/react'
import { rowMarker, styles as filesPanelStyles } from 'apex-ui/styles/files-panel.stylex'
import { Fragment, memo, useContext, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'
import type { HarnessId } from '@/types/api'
import { InspectorWindowContext } from '../InspectorWindow'
import {
  At,
  CaretRight,
  Copy,
  Code,
  DotsThree,
  FileCode,
  FileJs,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  PencilSimple,
  Trash,
} from '../icons'
import { IconButton } from '../ui'
import type { EditorActions } from './editorPanelMachine'
import type { FileTreeNode } from './fileTree'

const localStyles = stylex.create({
  active: {
    backgroundColor: 'color-mix(in srgb, var(--interaction-accent, var(--apex)) 12%, transparent)',
    fontWeight: 550,
  },
  dragging: {
    opacity: 0.45,
  },
  dropTarget: {
    backgroundColor: 'var(--surface-selected)',
    outlineWidth: 1,
    outlineStyle: 'solid',
    outlineColor: 'var(--interaction-accent, var(--apex))',
    outlineOffset: -1,
  },
})

export function getFileIcon(filename: string) {
  if (filename.endsWith('.json')) {
    return <FileJs size={13} />
  }
  if (
    /\.(tsx?|jsx?|vue|svelte|html|css|scss|py|rs|go|c|cpp|h|java|php|rb|sh|bash|zsh|sql|ya?ml|toml)$/i.test(
      filename,
    )
  ) {
    return <Code size={13} />
  }
  return <FileText size={13} />
}

export const FileTreeRow = memo(function FileTreeRow({
  node,
  harness,
  status,
  isExpanded,
  isSearching,
  readOnly,
  reduceMotion,
  managerName,
  menuOpen,
  isDragging,
  isDropTarget,
  isActiveFile,
  isFocused,
  onFocusNode,
  onNavigate,
  onDuplicate,
  onCopyPath,
  onMentionInChat,
  onMenuOpenChange,
  onToggleExpand,
  onOpenInEditor,
  onOpenInVsCode,
  onSelectPreview,
  onReveal,
  onNewFile,
  onNewFolder,
  onRename,
  onDelete,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: {
  node: FileTreeNode
  harness: HarnessId
  status: string | undefined
  isExpanded: boolean
  isSearching: boolean
  readOnly: boolean
  reduceMotion: boolean
  managerName: string
  menuOpen: boolean
  isDragging: boolean
  isDropTarget: boolean
  isActiveFile: boolean
  isFocused: boolean
  onFocusNode(id: string): void
  onNavigate(node: FileTreeNode, event: KeyboardEvent<HTMLButtonElement>): void
  onDuplicate(node: FileTreeNode): void
  onCopyPath(path: string, kind: 'relative' | 'full'): void
  onMentionInChat?(path: string): void
  onMenuOpenChange(id: string, open: boolean): void
  onToggleExpand(id: string): void
  onOpenInEditor?: EditorActions['onOpenInEditor']
  onOpenInVsCode?: EditorActions['onOpenInVsCode']
  onSelectPreview(node: FileTreeNode): void
  onReveal(path: string): void
  onNewFile(root: string, parentPath: string): void
  onNewFolder(root: string, parentPath: string): void
  onRename(node: FileTreeNode): void
  onDelete(node: FileTreeNode): void
  onDragStart(node: FileTreeNode, event: DragEvent<HTMLDivElement>): void
  onDragOver(node: FileTreeNode, event: DragEvent<HTMLDivElement>): void
  onDrop(node: FileTreeNode, event: DragEvent<HTMLDivElement>): void
  onDragEnd(): void
}) {
  const { popup } = useContext(InspectorWindowContext)
  const [contextPress, setContextPress] = useState(0)
  const isDirectory = node.type === 'directory'
  const isRootContainer = isDirectory && !node.path
  const canDrag = !readOnly && Boolean(node.path)

  const statusClassName =
    status === 'M'
      ? 'file-tree__status--modified'
      : status === 'A'
        ? 'file-tree__status--added'
        : status === 'D'
          ? 'file-tree__status--deleted'
          : ''

  const openEditor = () =>
    onOpenInEditor?.({
      root: node.root,
      path: node.path,
      fullPath: node.fullPath,
      harness,
    })

  const menuItems: DropdownMenuOption[] = []
  if (menuOpen) {
    if (isDirectory) {
      menuItems.push(
        { id: 'new-file', icon: <FilePlus size={14} />, label: 'New file', onClick: () => onNewFile(node.root, node.path) },
        { id: 'new-folder', icon: <FolderPlus size={14} />, label: 'New folder', onClick: () => onNewFolder(node.root, node.path) },
      )
    } else if (onOpenInEditor) {
      menuItems.push({ id: 'edit', icon: <FileCode size={14} />, label: 'Edit in Editor', onClick: openEditor })
    }
    if (node.path && onMentionInChat) {
      menuItems.push({ id: 'mention', icon: <At size={14} />, label: 'Mention in chat', onClick: () => onMentionInChat(node.path) })
    }
    if (node.path) {
      menuItems.push({ id: 'relative', icon: <Copy size={14} />, label: 'Copy relative path', onClick: () => onCopyPath(node.path, 'relative') })
    }
    menuItems.push({ id: 'full', icon: <Copy size={14} />, label: 'Copy full path', onClick: () => onCopyPath(node.fullPath, 'full') })
    if (!isRootContainer) {
      menuItems.push(
        { type: 'divider' },
        { id: 'duplicate', icon: <Copy size={14} />, label: 'Duplicate', onClick: () => onDuplicate(node) },
        { id: 'rename', icon: <PencilSimple size={14} />, label: 'Rename', onClick: () => onRename(node) },
      )
      if (!isDirectory) menuItems.push({ type: 'divider' })
      menuItems.push({ id: 'delete', icon: <Trash size={14} />, label: 'Delete', variant: 'destructive', onClick: () => onDelete(node) })
    }
  }

  const rowStylex = stylex.props(
    rowMarker,
    filesPanelStyles.fileTreeRow,
    isDragging && localStyles.dragging,
    isDropTarget && localStyles.dropTarget,
  )

  return (
    <div
      className={`file-tree__row ${rowStylex.className ?? ''}`}
      draggable={canDrag}
      data-dragging={isDragging ? 'true' : undefined}
      data-drop-target={isDropTarget ? 'true' : undefined}
      onDragStart={canDrag ? (event) => onDragStart(node, event) : undefined}
      onDragOver={!readOnly ? (event) => onDragOver(node, event) : undefined}
      onDrop={!readOnly ? (event) => onDrop(node, event) : undefined}
      onDragEnd={canDrag ? onDragEnd : undefined}
    >
      <button
        type="button"
        role="treeitem"
        aria-level={node.depth + 1}
        aria-current={isActiveFile ? 'true' : undefined}
        tabIndex={isFocused ? 0 : -1}
        onFocus={() => onFocusNode(node.id)}
        className={[
          `file-tree__item ${isDirectory ? 'is-directory' : 'is-file'}`,
          stylex.props(
            filesPanelStyles.fileTreeItem,
            isActiveFile && localStyles.active,
            isDirectory && filesPanelStyles.fileTreeItemIsDirectory,
          ).className,
        ]
          .filter(Boolean)
          .join(' ')}
        style={{ paddingLeft: node.depth > 4 ? `min(${8 + node.depth * 14}px, 35%)` : `${8 + node.depth * 14}px` }}
        title={isDirectory ? node.path || node.name : node.path}
        aria-expanded={isDirectory ? isExpanded : undefined}
        onClick={
          isDirectory
            ? isSearching
              ? undefined
              : () => onToggleExpand(node.id)
            : () => (onOpenInEditor ? openEditor() : onSelectPreview(node))
        }
        onDoubleClick={
          isDirectory
            ? (event) => {
                event.stopPropagation()
                onReveal(node.fullPath)
              }
            : undefined
        }
        onContextMenu={
          !readOnly
            ? (event) => {
                event.preventDefault()
                // The native close event from the previous press can arrive after this contextmenu.
                setContextPress(event.timeStamp)
                onMenuOpenChange(node.id, true)
              }
            : undefined
        }
        onKeyDown={(event) => {
          if (!readOnly && node.path && event.key === 'F2') {
            event.preventDefault()
            onRename(node)
          } else if (!readOnly && node.path && (event.key === 'Delete' || (event.key === 'Backspace' && event.metaKey))) {
            event.preventDefault()
            onDelete(node)
          } else {
            onNavigate(node, event)
          }
        }}
      >
        {isDirectory ? (
          <span className={`file-tree__chevron ${stylex.props(filesPanelStyles.fileTreeChevron).className ?? ''}`}>
            {node.children.length > 0 ? (
              <CaretRight
                size={13}
                style={{
                  transform: isExpanded ? 'rotate(90deg)' : 'rotate(0deg)',
                  transition: reduceMotion ? 'none' : 'transform 150ms cubic-bezier(0.23, 1, 0.32, 1)',
                }}
              />
            ) : (
              <span
                className={`file-tree__expander-placeholder ${stylex.props(filesPanelStyles.fileTreeExpanderPlaceholder).className ?? ''}`}
              />
            )}
          </span>
        ) : (
          <span
            className={`file-tree__expander-placeholder ${stylex.props(filesPanelStyles.fileTreeExpanderPlaceholder).className ?? ''}`}
          />
        )}
        <span className={`file-tree__icon ${stylex.props(filesPanelStyles.fileTreeIcon).className ?? ''}`}>
          {isDirectory ? (
            isExpanded ? (
              <FolderOpen size={13} />
            ) : (
              <Folder size={13} />
            )
          ) : (
            getFileIcon(node.name)
          )}
        </span>
        <span className={`file-tree__name ${stylex.props(filesPanelStyles.fileTreeName).className ?? ''}`}>
          {node.name}
        </span>
        {status ? (
          <small
            className={[
              `file-tree__status ${statusClassName}`,
              stylex.props(
                filesPanelStyles.fileTreeStatus,
                status === 'M' && filesPanelStyles.fileTreeStatusModified,
                status === 'A' && filesPanelStyles.fileTreeStatusAdded,
                status === 'D' && filesPanelStyles.fileTreeStatusDeleted,
              ).className,
            ]
              .filter(Boolean)
              .join(' ')}
          >
            {status}
          </small>
        ) : null}
      </button>
      <div {...stylex.props(filesPanelStyles.actions, menuOpen && filesPanelStyles.actionsOpen, reduceMotion && filesPanelStyles.instant)}>
        {!isDirectory && onOpenInVsCode ? (
          <IconButton
            size="small"
            className="file-tree__reveal"
            xstyle={filesPanelStyles.fileTreeReveal}
            label={`Open ${node.name} in VS Code`}
            title="Open in VS Code"
            onClick={() => onOpenInVsCode(node.fullPath)}
          >
            <Code size={13} />
          </IconButton>
        ) : null}
        <IconButton
          size="small"
          className="file-tree__reveal"
          xstyle={filesPanelStyles.fileTreeReveal}
          label={`Reveal ${node.name} in ${managerName}`}
          title={`Reveal in ${managerName}`}
          onClick={(event) => {
            event.stopPropagation()
            onReveal(node.fullPath)
          }}
        >
          <FolderOpen size={13} />
        </IconButton>
        {!readOnly ? (
          <AnimatePresence key={contextPress} initial={false} mode="wait">
            {menuOpen ? (
              <TransientMenu
                key={popup ? 'detached' : 'docked'}
                presentation="popover"
                placement="below"
                alignment="end"
                menuWidth={180}
                onOpenChange={(open) => onMenuOpenChange(node.id, open)}
                renderTrigger={(trigger) => (
                  <IconButton
                    {...trigger}
                    size="small"
                    className="file-tree__reveal"
                    xstyle={filesPanelStyles.fileTreeReveal}
                    onPointerDown={popup ? undefined : trigger.onPointerDown}
                    label={`Actions for ${node.name}`}
                    title="More actions"
                  >
                    <DotsThree size={14} />
                  </IconButton>
                )}
                items={menuItems}
              />
            ) : (
              <IconButton
                key="closed"
                size="small"
                className="file-tree__reveal"
                xstyle={filesPanelStyles.fileTreeReveal}
                aria-haspopup="menu"
                aria-expanded={false}
                label={`Actions for ${node.name}`}
                title="More actions"
                onClick={(event) => {
                  event.stopPropagation()
                  onMenuOpenChange(node.id, true)
                }}
              >
                <DotsThree size={14} />
              </IconButton>
            )}
          </AnimatePresence>
        ) : null}
      </div>
    </div>
  )
})

// Keep paging and keyboard navigation on the flat list, with one disclosure per visible branch.
export function fileTreeRows(nodes: FileTreeNode[], instant: boolean, row: (node: FileTreeNode) => ReactNode) {
  let index = 0
  const branch = (depth: number): ReactNode[] => {
    const result: ReactNode[] = []
    while (index < nodes.length && nodes[index].depth >= depth) {
      const node = nodes[index++]
      const children = nodes[index]?.depth > node.depth ? branch(node.depth + 1) : null
      result.push(
        <Fragment key={node.id}>
          {row(node)}
          {node.children.length > 0 && <Reveal instant={instant}>{children}</Reveal>}
        </Fragment>,
      )
    }
    return result
  }
  return branch(0)
}

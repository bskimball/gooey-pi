import { useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react'
import { getCachedProjectFiles } from '@/hooks/useProjectFileIndex'
import { useStableCallback } from '@/hooks/useStableCallback'
import type { ActorRefFrom, SnapshotFrom } from 'xstate'
import type { FilesPanelViewState, filesPanelMachine } from './filesPanelMachine'
import { basename } from '@/lib/data'
import type { HarnessId, ProjectFileEntry, ProjectFileListing } from '@/types/api'

export const FILE_TREE_DRAG_MIME = 'application/x-apex-file-tree-node'
export const ROOT_DROP_HIGHLIGHT_ID = '__tree_root__'

export interface FileTreeNode {
  id: string
  name: string
  path: string
  fullPath: string
  root: string
  type: 'directory' | 'file'
  children: FileTreeNode[]
  depth: number
}

export interface DropTargetInfo {
  root: string
  dirPath: string
  nextPath: string
  highlightId: string
}

export function parentDirOf(path: string): string {
  const slash = path.lastIndexOf('/')
  return slash === -1 ? '' : path.slice(0, slash)
}

export function resolveDropTarget(
  source: Pick<FileTreeNode, 'root' | 'path' | 'name' | 'type'> | null | undefined,
  destRoot: string,
  destDirPath: string,
  isMultiRoot: boolean,
): DropTargetInfo | null {
  if (!source || !source.path) return null
  if (source.root !== destRoot) return null
  if (parentDirOf(source.path) === destDirPath) return null
  if (
    source.type === 'directory' &&
    (destDirPath === source.path || destDirPath.startsWith(`${source.path}/`))
  ) {
    return null
  }
  const nextPath = destDirPath ? `${destDirPath}/${source.name}` : source.name
  if (nextPath === source.path) return null
  const highlightId = destDirPath
    ? `${destRoot}\0${destDirPath}`
    : isMultiRoot
      ? destRoot
      : ROOT_DROP_HIGHLIGHT_ID
  return { root: destRoot, dirPath: destDirPath, nextPath, highlightId }
}

export function buildTreeFromEntries(
  entries: ProjectFileEntry[],
  root: string,
  baseDepth = 0,
): FileTreeNode[] {
  const rootNodes: FileTreeNode[] = []
  const nodeMap = new Map<string, FileTreeNode>()

  const getOrCreateDir = (dirPath: string): FileTreeNode => {
    const normalized = dirPath.replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/')
    let node = nodeMap.get(normalized)
    if (node) return node

    const lastSlash = normalized.lastIndexOf('/')
    const parentPath = lastSlash === -1 ? '' : normalized.slice(0, lastSlash)
    const name = lastSlash === -1 ? normalized : normalized.slice(lastSlash + 1)
    const depth = baseDepth + (normalized ? normalized.split('/').length - 1 : 0)

    node = {
      id: `${root}\0${normalized}`,
      name,
      path: normalized,
      fullPath: `${root}/${normalized}`,
      root,
      type: 'directory',
      children: [],
      depth,
    }
    nodeMap.set(normalized, node)

    if (parentPath) {
      getOrCreateDir(parentPath).children.push(node)
    } else {
      rootNodes.push(node)
    }
    return node
  }

  for (const entry of entries) {
    if (!entry.path) continue
    const normalized = entry.path.replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/')
    if (!normalized) continue
    const lastSlash = normalized.lastIndexOf('/')
    const parentPath = lastSlash === -1 ? '' : normalized.slice(0, lastSlash)
    const name = lastSlash === -1 ? normalized : normalized.slice(lastSlash + 1)
    const depth = baseDepth + (lastSlash === -1 ? 0 : normalized.split('/').length - 1)

    let node = nodeMap.get(normalized)
    if (node) {
      node.type = entry.type
    } else {
      node = {
        id: `${root}\0${normalized}`,
        name,
        path: normalized,
        fullPath: `${root}/${normalized}`,
        root,
        type: entry.type,
        children: [],
        depth,
      }
      nodeMap.set(normalized, node)

      if (parentPath) {
        getOrCreateDir(parentPath).children.push(node)
      } else {
        rootNodes.push(node)
      }
    }
  }

  const sortNodes = (nodes: FileTreeNode[]) => {
    nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'directory' ? -1 : 1
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })
    })
    for (const node of nodes) {
      if (node.children.length > 0) {
        sortNodes(node.children)
      }
    }
  }

  sortNodes(rootNodes)
  return rootNodes
}

// Query structural sharing keeps the entries array stable for unchanged listings.
// Retain the sorted nodes only as long as that listing is reachable.
const sortedTrees = new WeakMap<ProjectFileEntry[], { root: string; depth: number; nodes: FileTreeNode[] }>()

function sortedTree(entries: ProjectFileEntry[], root: string, depth: number) {
  const cached = sortedTrees.get(entries)
  if (cached?.root === root && cached.depth === depth) return cached.nodes
  const nodes = buildTreeFromEntries(entries, root, depth)
  sortedTrees.set(entries, { root, depth, nodes })
  return nodes
}

export function buildProjectTree(
  groups: Array<{ root: string; listing: { entries: ProjectFileEntry[]; skipped: number } }>,
  _primaryFolder: string,
): FileTreeNode[] {
  if (groups.length === 0) return []
  if (groups.length === 1) {
    return sortedTree(groups[0].listing.entries, groups[0].root, 0)
  }

  return groups.map(({ root, listing }) => ({
    id: root,
    name: basename(root),
    path: '',
    fullPath: root,
    root,
    type: 'directory' as const,
    children: sortedTree(listing.entries, root, 1),
    depth: 0,
  }))
}

export function filterFileTree(nodes: FileTreeNode[], query: string): FileTreeNode[] {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return nodes

  const filterNode = (node: FileTreeNode): FileTreeNode | null => {
    const isMatch =
      node.name.toLowerCase().includes(normalized) || node.path.toLowerCase().includes(normalized)
    if (node.type === 'file') {
      return isMatch ? node : null
    }

    const filteredChildren = node.children
      .map(filterNode)
      .filter((child): child is FileTreeNode => child !== null)

    if (isMatch || filteredChildren.length > 0) {
      return {
        ...node,
        children: filteredChildren,
      }
    }
    return null
  }

  return nodes.map(filterNode).filter((node): node is FileTreeNode => node !== null)
}

export function flattenVisibleTree(
  nodes: FileTreeNode[],
  expandedIds: ReadonlySet<string>,
  isSearching: boolean,
): FileTreeNode[] {
  const result: FileTreeNode[] = []
  const traverse = (list: FileTreeNode[]) => {
    for (const node of list) {
      result.push(node)
      if (node.type === 'directory' && node.children.length > 0) {
        const isExpanded = isSearching || expandedIds.has(node.id)
        if (isExpanded) {
          traverse(node.children)
        }
      }
    }
  }
  traverse(nodes)
  return result
}

export function collectDirectoryIds(nodes: FileTreeNode[]): Set<string> {
  const ids = new Set<string>()
  const collect = (list: FileTreeNode[]) => {
    for (const node of list) {
      if (node.type === 'directory') {
        ids.add(node.id)
        collect(node.children)
      }
    }
  }
  collect(nodes)
  return ids
}

export function treeSnapshot(groups: { root: string; listing: ProjectFileListing }[], primary: string) {
  return {
    treeRoots: buildProjectTree(groups, primary),
    skipped: groups.reduce((sum, group) => sum + group.listing.skipped, 0),
  }
}

export function initialTree(roots: string[], primary: string, harness: HarnessId, saved?: FilesPanelViewState) {
  if (!saved) return {}
  const { expandedIds, query, scrollTop } = saved
  // Restore enough 28px rows for the viewport even after paging past the first 1,000.
  const visibleLimit = Math.max(1_000, Math.ceil(scrollTop / 28) + 100)
  const groups = []
  for (const root of roots) {
    const listing = getCachedProjectFiles(root, harness)
    if (!listing) return { expandedIds, query, visibleLimit }
    groups.push({ root, listing })
  }
  return { expandedIds, query, ...treeSnapshot(groups, primary), visibleLimit }
}

export function useFileTreeView(
  key: string,
  cache: Map<string, FilesPanelViewState> | undefined,
  expandedIds: Set<string>,
  query: string,
  ready: boolean,
  nodes: FileTreeNode[],
  toggle: (id: string) => void,
) {
  const treeRef = useRef<HTMLDivElement>(null)
  const [focused, setFocused] = useState<string>()
  const focusedId = nodes.some(node => node.id === focused) ? focused : nodes[0]?.id
  const pendingFocus = useRef<string | null>(null)
  const restored = useRef(false)

  useLayoutEffect(() => {
    if (!cache || !treeRef.current) return
    const scrollTop = cache.get(key)?.scrollTop ?? 0
    if (ready && !restored.current) {
      treeRef.current.scrollTop = scrollTop
      restored.current = true
    }
    cache.set(key, { expandedIds, query, scrollTop })
  }, [cache, key, expandedIds, query, ready])

  function saveScroll() {
    const saved = cache?.get(key)
    if (saved && treeRef.current && restored.current) saved.scrollTop = treeRef.current.scrollTop
  }

  function focusIndex(index: number) {
    const item = treeRef.current?.querySelectorAll<HTMLButtonElement>('[role="treeitem"]:not([inert] *)')[index]
    item?.focus({ preventScroll: true })
    item?.scrollIntoView?.({ block: 'nearest' })
  }

  useLayoutEffect(() => {
    if (pendingFocus.current === null || !ready) return
    focusIndex(nodes.findIndex(node => node.id === pendingFocus.current))
    pendingFocus.current = null
  }, [nodes, ready])

  const navigate = useStableCallback((node: FileTreeNode, event: KeyboardEvent<HTMLButtonElement>) => {
    const index = nodes.indexOf(node)
    const expanded = event.currentTarget.getAttribute('aria-expanded') === 'true'
    let next = index
    switch (event.key) {
      case 'Home': next = 0; break
      case 'End': next = nodes.length - 1; break
      case 'ArrowDown': next++; break
      case 'ArrowUp': next--; break
      case 'ArrowRight':
        if (node.children.length) {
          if (!expanded) toggle(node.id)
          else next++
        }
        break
      case 'ArrowLeft':
        if (expanded && !query.trim()) toggle(node.id)
        else if (node.depth) {
          while (next > 0 && nodes[next].depth >= node.depth) next--
        }
        break
      default: return
    }
    event.preventDefault()
    if (next !== index && nodes[next]) focusIndex(next)
  })

  return { treeRef, saveScroll, focusedId, setFocused, navigate, pendingFocus }
}

export function useFileTreeDrag(
  { dragSource, expandedIds }: SnapshotFrom<typeof filesPanelMachine>['context'],
  send: ActorRefFrom<typeof filesPanelMachine>['send'],
  primaryFolder: string,
  readOnly: boolean,
  moving: boolean,
  isMultiRoot: boolean,
  isSearching: boolean,
  setOpenMenuNodeId: (id: null) => void,
  submitMove: (source: FileTreeNode, target: DropTargetInfo) => Promise<void>,
) {
  const handleRowDragStart = useStableCallback((node: FileTreeNode, event: DragEvent<HTMLDivElement>) => {
    if (readOnly || !node.path || moving) {
      event.preventDefault()
      return
    }
    setOpenMenuNodeId(null)
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData(FILE_TREE_DRAG_MIME, JSON.stringify({ root: node.root, path: node.path }))
      event.dataTransfer.setData('text/plain', node.path)
    }
    send({ type: 'DRAG_START', node })
  })

  const handleRowDragOver = useStableCallback((node: FileTreeNode, event: DragEvent<HTMLDivElement>) => {
    if (readOnly || !dragSource || moving) return
    event.stopPropagation()
    const destDirPath = node.type === 'directory' ? node.path : parentDirOf(node.path)
    const resolved = resolveDropTarget(dragSource, node.root, destDirPath, isMultiRoot)
    const hoverExpandId =
      resolved &&
      node.type === 'directory' &&
      node.children.length > 0 &&
      !isSearching &&
      !expandedIds.has(node.id)
        ? node.id
        : null
    if (resolved) {
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
      send({ type: 'DRAG_OVER', target: resolved, hoverExpandId })
    } else {
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none'
      send({ type: 'DRAG_OVER', target: null, hoverExpandId: null })
    }
  })

  const handleRowDrop = useStableCallback((node: FileTreeNode, event: DragEvent<HTMLDivElement>) => {
    if (readOnly || !dragSource || moving) return
    event.preventDefault()
    event.stopPropagation()
    const destDirPath = node.type === 'directory' ? node.path : parentDirOf(node.path)
    const resolved = resolveDropTarget(dragSource, node.root, destDirPath, isMultiRoot)
    if (resolved) {
      void submitMove(dragSource, resolved)
    } else {
      send({ type: 'DRAG_END' })
    }
  })

  const handleRootDragOver = useStableCallback((event: DragEvent<HTMLElement>) => {
    if (readOnly || !dragSource || moving || isMultiRoot) return
    event.stopPropagation()
    const resolved = resolveDropTarget(dragSource, primaryFolder, '', false)
    if (resolved) {
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
      send({ type: 'DRAG_OVER', target: resolved, hoverExpandId: null })
    } else {
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none'
      send({ type: 'DRAG_OVER', target: null, hoverExpandId: null })
    }
  })

  const handleRootDrop = useStableCallback((event: DragEvent<HTMLElement>) => {
    if (readOnly || !dragSource || moving || isMultiRoot) return
    event.preventDefault()
    event.stopPropagation()
    const resolved = resolveDropTarget(dragSource, primaryFolder, '', false)
    if (resolved) {
      void submitMove(dragSource, resolved)
    } else {
      send({ type: 'DRAG_END' })
    }
  })

  const handleTreeDragLeave = useStableCallback((event: DragEvent<HTMLDivElement>) => {
    if (!dragSource) return
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      send({ type: 'DRAG_CLEAR_TARGET' })
    }
  })

  const handleDragEnd = useStableCallback(() => {
    if (dragSource && !moving) send({ type: 'DRAG_END' })
  })

  return { handleRowDragStart, handleRowDragOver, handleRowDrop, handleRootDragOver, handleRootDrop, handleTreeDragLeave, handleDragEnd }
}

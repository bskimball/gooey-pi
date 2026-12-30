import { IDENTITY_MATRIX, multiplyMatrix, transformRect, type Matrix2D, type Rect, type StudioDocument, type StudioNode } from '../schema/index'
import { compareFractionalIndex, generateKeyBetween } from './fractional'
import { StudioSpatialIndex } from './spatial'

const byIndex = (a: StudioNode, b: StudioNode) => compareFractionalIndex(a.index, b.index)

export function getChildrenSorted(doc: StudioDocument, parentId: string | null): StudioNode[] {
  return Object.values(doc.nodes)
    .filter((n) => n.parentId === parentId)
    .sort(byIndex)
}

export function childrenByParent(doc: StudioDocument) {
  const groups = new Map<string | null, StudioNode[]>()
  for (const node of Object.values(doc.nodes)) {
    const siblings = groups.get(node.parentId)
    if (siblings) siblings.push(node)
    else groups.set(node.parentId, [node])
  }
  for (const siblings of groups.values()) siblings.sort(byIndex)
  return groups
}

export function getAncestors(doc: StudioDocument, id: string): StudioNode[] {
  const ancestors: StudioNode[] = []
  const seen = new Set([id])
  let parent = Object.hasOwn(doc.nodes, id) ? doc.nodes[id].parentId : null
  while (parent !== null && !seen.has(parent) && Object.hasOwn(doc.nodes, parent)) {
    seen.add(parent)
    ancestors.push(doc.nodes[parent])
    parent = doc.nodes[parent].parentId
  }
  return ancestors
}

export function wouldCreateCycle(doc: StudioDocument, nodeId: string, nextParentId: string | null): boolean {
  return nextParentId !== null && (nodeId === nextParentId || getAncestors(doc, nextParentId).some((n) => n.id === nodeId))
}

// Depth-first pre-order. Reverse for deletion, replay as-is to restore parents first.
export function collectSubtreeIds(doc: StudioDocument, rootId: string): string[] {
  if (!Object.hasOwn(doc.nodes, rootId)) return []
  const children = childrenByParent(doc)
  const pending = [rootId]
  const seen = new Set<string>()
  while (pending.length) {
    const id = pending.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    const group = children.get(id) ?? []
    for (let i = group.length - 1; i >= 0; i--) pending.push(group[i].id)
  }
  return [...seen]
}

// Share prefix products across bulk queries, including when children precede parents in the record.
export function worldTransforms(doc: StudioDocument) {
  const cache = new Map<string, Matrix2D>()
  return (id: string): Matrix2D => {
    const path: StudioNode[] = []
    const seen = new Set<string>()
    let current: string | null = id
    while (current !== null && !cache.has(current)) {
      if (!Object.hasOwn(doc.nodes, current)) throw new RangeError('Missing node ' + current)
      if (seen.has(current)) throw new RangeError('Parent cycle at ' + current)
      seen.add(current)
      path.push(doc.nodes[current])
      current = doc.nodes[current].parentId
    }
    let matrix = current === null ? IDENTITY_MATRIX : cache.get(current)!
    while (path.length) {
      const node = path.pop()!
      matrix = multiplyMatrix(matrix, node.transform)
      cache.set(node.id, matrix)
    }
    return matrix
  }
}

export function getWorldTransform(doc: StudioDocument, id: string): Matrix2D {
  return worldTransforms(doc)(id)
}

export function getLocalBounds(node: StudioNode): Rect {
  if (node.kind === 'connector' && node.start.type === 'point' && node.end.type === 'point') {
    const { start, end } = node
    return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y) }
  }
  return { x: 0, y: 0, ...node.size }
}

export function getWorldBounds(doc: StudioDocument, id: string): Rect {
  return transformRect(getWorldTransform(doc, id), getLocalBounds(doc.nodes[id]))
}

export function buildSpatialIndex(doc: StudioDocument): StudioSpatialIndex {
  const index = new StudioSpatialIndex()
  const transform = worldTransforms(doc)
  index.bulkLoad(
    Object.values(doc.nodes).map((node) => {
      const { x, y, width, height } = transformRect(transform(node.id), getLocalBounds(node))
      return { id: node.id, minX: x, minY: y, maxX: x + width, maxY: y + height }
    }),
  )
  return index
}

export function nextSiblingIndex(doc: StudioDocument, parentId: string | null): string {
  return generateKeyBetween(getChildrenSorted(doc, parentId).at(-1)?.index ?? null, null)
}

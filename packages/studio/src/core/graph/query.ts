import * as S from 'effect/Schema'
import { StudioQueryParams, transformRect, validateStudioDocumentInvariants, type StudioDocument, type StudioNode } from '../schema/index'
import { buildSpatialIndex, childrenByParent, getChildrenSorted, getLocalBounds, getWorldBounds, worldTransforms } from './tree'

interface Branch {
  id: string
  kind: StudioNode['kind']
  name: string
  children?: Branch[]
}

function tree(doc: StudioDocument, depth: number) {
  const groups = childrenByParent(doc)
  const ancestors = new Set<string>()
  function branches(parent: string | null, remaining: number): Branch[] {
    const output: Branch[] = []
    for (const { id, name, kind } of groups.get(parent) ?? []) {
      if (ancestors.has(id)) continue
      const branch: Branch = { id, name, kind }
      output.push(branch)
      if (remaining > 0 && groups.has(id)) {
        ancestors.add(id)
        branch.children = branches(id, remaining - 1)
        ancestors.delete(id)
      }
    }
    return output
  }
  return branches(null, depth)
}

function compact(node: StudioNode, includeGeometry = false) {
  if (includeGeometry) return node
  if (node.kind === 'vector' && node.geometry.type !== 'shape') return { ...node, geometry: { type: node.geometry.type } }
  if (node.kind === 'raster' && node.source.type === 'tiled') return { ...node, source: { type: node.source.type, tileSize: node.source.tileSize } }
  return node
}

export function queryStudioDocument(doc: StudioDocument, params: StudioQueryParams, options: { selection?: readonly string[]; diagnostics?: Record<string, unknown> } = {}) {
  const { scope = 'summary', nodeIds = [], nodeId, region, bounds, includeGeometry, depth = 4 } = S.decodeUnknownSync(StudioQueryParams)(params)
  const transform = worldTransforms(doc)
  function resolve(ids: readonly string[]) {
    return ids
      .filter((id) => Object.hasOwn(doc.nodes, id))
      .map((id) => {
        const node = doc.nodes[id]
        return { ...compact(node, includeGeometry), worldBounds: transformRect(transform(id), getLocalBounds(node)) }
      })
  }
  switch (scope) {
    case 'summary': {
      const nodes = Object.values(doc.nodes)
      const counts: Partial<Record<StudioNode['kind'], number>> = {}
      for (const { kind } of nodes) counts[kind] = (counts[kind] ?? 0) + 1
      const artboards = getChildrenSorted(doc, null)
        .filter((n) => n.kind === 'artboard')
        .map(({ id, name }) => ({ id, name, worldBounds: getWorldBounds(doc, id) }))
      return { scope, meta: doc.meta, seq: doc.seq, totalNodes: nodes.length, totalAssets: Object.keys(doc.assets).length, counts, artboards } as const
    }
    case 'selection':
      return { scope, nodes: resolve(options.selection ?? nodeIds) } as const
    case 'tree':
      return { scope, tree: tree(doc, depth) } as const
    case 'node': {
      const [node] = resolve(nodeId ? [nodeId] : nodeIds.slice(0, 1))
      return { scope, node: node ? { ...node, worldTransform: transform(node.id), childIds: getChildrenSorted(doc, node.id).map((n) => n.id) } : null } as const
    }
    case 'region': {
      const rect = region ?? bounds
      if (!rect) throw new RangeError('Region query requires bounds')
      return { scope, nodes: resolve(buildSpatialIndex(doc).queryRect(rect)) } as const
    }
    case 'diagnostics':
      return { scope, errors: validateStudioDocumentInvariants(doc), diagnostics: options.diagnostics ?? {} } as const
  }
}

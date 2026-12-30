import * as S from 'effect/Schema'
import { collectSubtreeIds, wouldCreateCycle } from '../graph/tree'
import { applyTilePatch } from '../raster/tile-math'
import { MAX_STUDIO_NODES, StudioDocumentMeta, StudioNode, StudioTransaction, decodeStudioOp, type StudioDocument, type StudioOp, type StudioAssetEntry } from '../schema/index'

type ErrorCode = 'NOT_FOUND' | 'CONFLICT' | 'INVALID_OP' | 'INVARIANT_VIOLATION'
export class StudioOpError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'StudioOpError'
  }
}

function checked<T>(fn: () => T) {
  try {
    return fn()
  } catch (error) {
    if (error instanceof StudioOpError) throw error
    throw new StudioOpError('INVALID_OP', error instanceof Error ? error.message : String(error))
  }
}
const strict = { onExcessProperty: 'error' } as const
type PatchOp = Extract<StudioOp, { type: 'patch_node' }>
type OptionalField = NonNullable<PatchOp['unset']>[number]

function patchNode(node: StudioNode, changes: PatchOp['patch'], unset: readonly OptionalField[] = []) {
  const next: Record<string, unknown> = { ...node, ...changes }
  const previous: Record<string, unknown> = {}
  const clear: OptionalField[] = []
  for (const key of unset) delete next[key]
  for (const key of new Set([...Object.keys(changes), ...unset])) {
    if (next[key] === undefined) delete next[key]
    const value = node[key as keyof StudioNode]
    if (value !== undefined) previous[key] = value
    else clear.push(key as OptionalField)
  }
  const inverse: PatchOp = { type: 'patch_node', id: node.id, patch: previous, ...(clear.length ? { unset: clear } : {}) }
  return { next: S.decodeUnknownSync(StudioNode)(next, strict), inverse }
}

// Only the working maps are writable. Nodes and asset entries are replaced, never edited.
function reduce(doc: StudioDocument, batch: readonly StudioOp[], tx?: StudioTransaction) {
  let nodes: Record<string, StudioNode> = doc.nodes
  let assets: Record<string, StudioAssetEntry> = doc.assets
  let { meta, seq } = doc
  const affected = new Set<string>()
  const created = new Set<string>()
  const deleted = new Set<string>()
  const inverses: StudioOp[][] = []
  let slots: Set<string> | undefined
  const slot = (parentId: string | null, index: string) => (parentId ?? '') + ':' + index
  function lookup(id: string) {
    if (!Object.hasOwn(nodes, id)) throw new StudioOpError('NOT_FOUND', 'Missing node ' + id)
    return nodes[id]
  }
  function reserve(node: StudioNode, previous?: StudioNode) {
    const { parentId, index } = node
    if (parentId !== null) lookup(parentId)
    slots ??= new Set(Object.values(nodes).map((n) => slot(n.parentId, n.index)))
    if (previous) slots.delete(slot(previous.parentId, previous.index))
    if (slots.size >= MAX_STUDIO_NODES) throw new StudioOpError('INVARIANT_VIOLATION', 'Node limit exceeded')
    const key = slot(parentId, index)
    if (slots.has(key)) throw new StudioOpError('CONFLICT', 'Duplicate sibling index ' + index)
    slots.add(key)
  }
  function replace(node: StudioNode, inverse: StudioOp) {
    if (nodes === doc.nodes) nodes = { ...nodes }
    Object.defineProperty(nodes, node.id, { value: node, writable: true, configurable: true, enumerable: true })
    affected.add(node.id)
    return [inverse]
  }
  function apply(op: StudioOp): StudioOp[] {
    switch (op.type) {
      case 'register_asset': {
        const { asset } = op
        const old = Object.hasOwn(assets, asset.id) ? assets[asset.id] : undefined
        if (assets === doc.assets) assets = { ...assets }
        if (op.remove) delete assets[asset.id]
        else Object.defineProperty(assets, asset.id, { value: asset, writable: true, configurable: true, enumerable: true })
        affected.add(asset.id)
        return [old ? { type: op.type, asset: old } : { type: op.type, asset, remove: true }]
      }
      case 'set_document_meta': {
        const previous = Object.fromEntries(Object.keys(op.patch).map((key) => [key, meta[key as keyof StudioDocumentMeta]]))
        const next = { ...meta, ...op.patch }
        const changesGrid = op.unsetGridSize || Object.hasOwn(op.patch, 'gridSize')
        if (op.unsetGridSize || next.gridSize === undefined) delete next.gridSize
        if (changesGrid && meta.gridSize !== undefined) previous.gridSize = meta.gridSize
        else delete previous.gridSize
        const inverse: StudioOp = {
          type: op.type,
          patch: previous,
          ...(changesGrid && meta.gridSize === undefined ? { unsetGridSize: true } : {}),
          ...(op.restoreSeq !== undefined ? { restoreSeq: seq } : {}),
        }
        seq = op.restoreSeq ?? seq
        meta = StudioDocumentMeta.make(next)
        return [inverse]
      }
      case 'create_node': {
        const { node } = op
        if (Object.hasOwn(nodes, node.id)) throw new StudioOpError('CONFLICT', 'Duplicate node ' + node.id)
        reserve(node)
        created.add(node.id)
        return replace(node, { type: 'delete_node', id: node.id })
      }
    }
    const node = lookup(op.id)
    const id = node.id
    switch (op.type) {
      case 'delete_node': {
        const ids = collectSubtreeIds({ ...doc, nodes }, id)
        const inverse = ids.map((key) => ({ type: 'create_node', node: nodes[key] }) as const)
        if (nodes === doc.nodes) nodes = { ...nodes }
        for (const key of ids.reverse()) {
          slots?.delete(slot(nodes[key].parentId, nodes[key].index))
          delete nodes[key]
          affected.add(key)
          deleted.add(key)
        }
        return inverse
      }
      case 'patch_node': {
        const { next, inverse } = patchNode(node, op.patch, op.unset)
        return replace(next, inverse)
      }
      case 'reparent_node': {
        if (wouldCreateCycle({ ...doc, nodes }, id, op.parentId)) throw new StudioOpError('INVARIANT_VIOLATION', 'Parent cycle at ' + id)
        const next = { ...node, parentId: op.parentId, index: op.index }
        reserve(next, node)
        return replace(next, { type: op.type, id, parentId: node.parentId, index: node.index })
      }
      case 'commit_raster_tiles': {
        if (node.kind !== 'raster' || node.source.type !== 'tiled') throw new StudioOpError('INVALID_OP', 'Expected tiled raster')
        const { next, inverse } = applyTilePatch(node.source.tiles, op.tiles)
        return replace({ ...node, source: { ...node.source, tiles: next } }, { type: op.type, id, tiles: inverse })
      }
      case 'update_surface_revision': {
        if (node.kind !== 'html' && node.kind !== 'scene3d') throw new StudioOpError('INVALID_OP', 'Expected HTML or 3D surface')
        const { next, inverse } = patchNode(node, { bakedAssetId: op.bakedAssetId, bakedRevision: op.bakedRevision })
        return replace(next, inverse)
      }
      case 'update_camera_3d': {
        if (node.kind !== 'scene3d') throw new StudioOpError('INVALID_OP', 'Expected 3D scene')
        return replace({ ...node, camera: op.camera }, { type: op.type, id, camera: node.camera })
      }
    }
  }
  for (const op of batch) inverses.push(apply(op))
  if (tx) {
    const updatedAt = Math.max(meta.updatedAt, tx.at)
    if (seq !== tx.seq || updatedAt !== meta.updatedAt) inverses.push([{ type: 'set_document_meta', patch: { updatedAt: meta.updatedAt }, restoreSeq: seq }])
    seq = tx.seq
    meta = { ...meta, updatedAt }
  }
  return { document: { ...doc, nodes, assets, seq, meta }, inverseOps: inverses.reverse().flat(), affectedIds: [...affected], createdIds: [...created], deletedIds: [...deleted] }
}

export function applyStudioOp(doc: StudioDocument, op: StudioOp) {
  return checked(() => reduce(doc, [decodeStudioOp(op, strict)]))
}

export function applyStudioTransaction(doc: StudioDocument, tx: StudioTransaction) {
  return checked(() => {
    const validated = S.decodeUnknownSync(StudioTransaction)(tx, strict)
    return reduce(doc, validated.ops, validated)
  })
}

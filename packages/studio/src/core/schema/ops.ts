import * as S from 'effect/Schema'
import * as Struct from 'effect/Struct'
import { StudioAssetEntry, StudioDocument, StudioDocumentMeta } from './document'
import { ArtboardNode, GroupNode, VectorNode, RasterNode, TextNode, HtmlNode, Scene3DNode, ConnectorNode, StudioNode, tileKeyCheck } from './nodes'
import { Actor, AssetId, Camera3D, FractionalIndex, MAX_OP_BATCH, MAX_STUDIO_NODES, NodeId, NodeReference, Rect, StudioSlug } from './primitives'

const mutableFields = Struct.map(S.optionalKey)({
  ...ArtboardNode.fields,
  ...GroupNode.fields,
  ...VectorNode.fields,
  ...RasterNode.fields,
  ...TextNode.fields,
  ...HtmlNode.fields,
  ...Scene3DNode.fields,
  ...ConnectorNode.fields,
})
const forbidden = S.optionalKey(S.Never)
export const StudioNodePatch = S.Struct({ ...mutableFields, id: forbidden, kind: forbidden, parentId: forbidden, index: forbidden })
export type StudioNodePatch = typeof StudioNodePatch.Type
const clearableFields = ['meta', 'preset', 'exportScale', 'tokens', 'bakedAssetId', 'bakedRevision', 'label'] as const
export const StudioOp = S.Union([
  S.Struct({ type: S.Literal('create_node'), node: StudioNode }),
  S.Struct({ type: S.Literal('delete_node'), id: NodeId }),
  S.Struct({
    type: S.Literal('patch_node'),
    id: NodeId,
    patch: StudioNodePatch,
    unset: S.optional(S.Array(S.Literals(clearableFields))),
  }),
  S.Struct({ type: S.Literal('reparent_node'), id: NodeId, parentId: S.NullOr(NodeId), index: FractionalIndex }),
  S.Struct({ type: S.Literal('commit_raster_tiles'), id: NodeId, tiles: S.Record(S.String, S.NullOr(AssetId)).check(tileKeyCheck) }),
  S.Struct({ type: S.Literal('update_surface_revision'), id: NodeId, bakedAssetId: AssetId, bakedRevision: S.String }),
  S.Struct({ type: S.Literal('update_camera_3d'), id: NodeId, camera: Camera3D }),
  S.Struct({
    type: S.Literal('set_document_meta'),
    patch: StudioDocumentMeta.mapFields(Struct.map(S.optionalKey)),
    unsetGridSize: S.optional(S.Boolean),
    restoreSeq: S.optional(StudioDocument.fields.seq),
  }),
  S.Struct({ type: S.Literal('register_asset'), asset: StudioAssetEntry, remove: S.optional(S.Boolean) }),
])
export type StudioOp = typeof StudioOp.Type
const ops = S.Array(StudioOp).check(S.isBetweenLength(1, MAX_OP_BATCH))
const seq = StudioDocument.fields.seq
// A single cascade may need one create per document node to replay. Only
// history replay can exceed the mutation limit, and only for those creates.
export const StudioTransaction = S.Struct({
  txId: S.NonEmptyString,
  seq,
  actor: Actor,
  label: S.String,
  at: S.Finite,
  undoOf: S.optional(S.NonEmptyString),
  ops: S.Array(StudioOp).check(S.isBetweenLength(1, MAX_STUDIO_NODES + MAX_OP_BATCH + 1)),
}).check(
  S.makeFilter(
    ({ ops, undoOf }) =>
      ops.length <= MAX_OP_BATCH ||
      (undoOf !== undefined && ops.filter((op, i) => op.type !== 'create_node' && !(i === 0 && op.type === 'set_document_meta' && op.restoreSeq !== undefined)).length <= MAX_OP_BATCH) ||
      'Operation limit exceeded',
  ),
)
export type StudioTransaction = typeof StudioTransaction.Type

const documentTarget = { workspace: S.optional(S.NonEmptyString), slug: S.optional(StudioSlug) }
export const StudioQueryParams = S.Struct({
  ...documentTarget,
  nodeIds: S.optional(S.Array(NodeReference)),
  bounds: S.optional(Rect),
  scope: S.optional(S.Literals(['summary', 'selection', 'tree', 'node', 'region', 'diagnostics'])),
  depth: S.optional(S.Int.check(S.isBetween({ minimum: 0, maximum: 64 }))),
  nodeId: S.optional(NodeReference),
  region: S.optional(Rect),
  includeGeometry: S.optional(S.Boolean),
})
export type StudioQueryParams = typeof StudioQueryParams.Type

export const StudioMutateParams = S.Struct({ ...documentTarget, expectedSeq: S.optional(seq), label: S.optional(S.String), ops })
export type StudioMutateParams = typeof StudioMutateParams.Type
export const StudioRenderParams = S.Struct({ ...documentTarget, nodeId: S.optional(NodeId), bounds: S.optional(Rect), scale: S.optional(S.Finite.check(S.isGreaterThan(0))) })
export type StudioRenderParams = typeof StudioRenderParams.Type
export const StudioGenerateParams = S.Struct({ ...documentTarget, prompt: S.NonEmptyString, nodeId: S.optional(NodeId) })
export type StudioGenerateParams = typeof StudioGenerateParams.Type

const transactionJson = S.fromJsonString(StudioTransaction)
export const decodeStudioTransaction = S.decodeUnknownSync(transactionJson)
// JSON omits undefined properties. Persist explicit clears as removal markers.
function persistClears(op: StudioOp): StudioOp {
  if (op.type === 'set_document_meta' && Object.hasOwn(op.patch, 'gridSize') && op.patch.gridSize === undefined) return { ...op, unsetGridSize: true }
  if (op.type !== 'patch_node') return op
  const cleared = clearableFields.filter((key) => Object.hasOwn(op.patch, key) && op.patch[key] === undefined)
  return cleared.length ? { ...op, unset: [...new Set([...(op.unset ?? []), ...cleared])] } : op
}
const encodeTransaction = S.encodeSync(transactionJson)
export const encodeStudioTransaction: typeof encodeTransaction = (tx, options) => {
  return encodeTransaction({ ...tx, ops: tx.ops.map(persistClears) }, options)
}
export const decodeStudioOp = S.decodeUnknownSync(StudioOp)

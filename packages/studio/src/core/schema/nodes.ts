import * as S from 'effect/Schema'
import { parseTileKey } from '../raster/tile-math'
import {
  Actor,
  Anchor,
  AssetId,
  BlendMode,
  Camera3D,
  Color,
  FractionalIndex,
  IDENTITY_MATRIX,
  Lighting3D,
  MaskRole,
  Matrix2D,
  MAX_INK_POINTS,
  NodeEffect,
  NodeId,
  NodeReference,
  Paint,
  SafeRelativePath,
  Size,
  Stroke,
  StudioPreset,
  TILE_SIZE,
} from './primitives'

export const StudioNodeBase = S.Struct({
  id: NodeId,
  parentId: S.NullOr(NodeReference),
  index: FractionalIndex,
  name: S.String,
  transform: Matrix2D,
  size: Size,
  opacity: S.Finite.check(S.isBetween({ minimum: 0, maximum: 1 })),
  blendMode: BlendMode,
  visible: S.Boolean,
  locked: S.Boolean,
  clip: S.Boolean,
  maskRole: MaskRole,
  createdBy: Actor,
  meta: S.optional(S.Record(S.NonEmptyString, S.Union([S.String, S.Finite, S.Boolean]))),
})
export type StudioNodeBase = typeof StudioNodeBase.Type
export function createDefaultNodeBase(fields: Pick<StudioNodeBase, 'id' | 'index'> & Partial<StudioNodeBase>): StudioNodeBase {
  return {
    parentId: null,
    name: fields.id,
    transform: IDENTITY_MATRIX,
    size: { width: 0, height: 0 },
    opacity: 1,
    blendMode: 'normal',
    visible: true,
    locked: false,
    clip: false,
    maskRole: 'none',
    createdBy: 'human',
    ...fields,
  }
}
const base = StudioNodeBase.fields
export const ArtboardNode = S.Struct({ ...base, kind: S.Literal('artboard'), preset: S.optional(StudioPreset), background: Color, exportScale: S.optional(S.Literals([1, 2])) })
export type ArtboardNode = typeof ArtboardNode.Type
export const GroupNode = S.Struct({ ...base, kind: S.Literal('group'), role: S.Literals(['standard', 'sketch', 'mask']), passThroughBlend: S.Boolean })
export type GroupNode = typeof GroupNode.Type
const geometry = S.Union([
  S.Struct({ type: S.Literal('path'), d: S.String }),
  S.Struct({ type: S.Literal('shape'), shape: S.Literals(['rect', 'ellipse', 'polygon']), cornerRadius: S.optional(S.Finite), sides: S.optional(S.Finite) }),
  S.Struct({
    type: S.Literal('ink'),
    points: S.Array(S.Finite).check(
      S.isBetweenLength(3, MAX_INK_POINTS * 3),
      S.makeFilter((points) => points.length % 3 === 0),
    ),
  }),
])
export const VectorNode = S.Struct({ ...base, kind: S.Literal('vector'), geometry, fills: S.Array(Paint), strokes: S.Array(Stroke), effects: S.Array(NodeEffect) })
export type VectorNode = typeof VectorNode.Type

export const TileKey = S.String.check(S.makeFilter((key) => parseTileKey(key) !== null))
export type TileKey = typeof TileKey.Type
// A patterned Record key alone strips malformed keys during decoding.
export const tileKeyCheck = S.makeFilter((tiles: Readonly<Record<string, unknown>>) => Object.keys(tiles).every(S.is(TileKey)) || 'Invalid tile key')
const source = S.Union([
  S.Struct({ type: S.Literal('asset'), assetId: AssetId }),
  S.Struct({ type: S.Literal('tiled'), tileSize: S.Literal(TILE_SIZE), tiles: S.Record(S.String, AssetId).check(tileKeyCheck) }),
])
export const RasterNode = S.Struct({
  ...base,
  kind: S.Literal('raster'),
  purpose: S.Literals(['image', 'paint', 'inpaint-mask']),
  source,
  adjustments: S.Array(S.Struct({ type: S.Literals(['brightness', 'contrast', 'saturation', 'hue', 'exposure']), value: S.Finite })),
})
export type RasterNode = typeof RasterNode.Type
const run = S.Struct({ text: S.String, fontFamily: S.String, fontSize: S.Finite, fontWeight: S.Finite, color: Color, letterSpacing: S.optional(S.Finite) })
export const TextNode = S.Struct({
  ...base,
  kind: S.Literal('text'),
  runs: S.NonEmptyArray(run),
  align: S.Literals(['left', 'center', 'right', 'justify']),
  lineHeight: S.Finite.check(S.isBetween({ minimum: 0.5, maximum: 5 })),
  autoSize: S.Literals(['none', 'width', 'height']),
})
export type TextNode = typeof TextNode.Type
const surface = { bakedAssetId: S.optional(AssetId), bakedRevision: S.optional(S.String) }
export const HtmlNode = S.Struct({ ...base, kind: S.Literal('html'), entryFile: SafeRelativePath, tokens: S.optional(S.Record(S.String, S.String)), ...surface, interactive: S.Boolean })
export type HtmlNode = typeof HtmlNode.Type
export const Scene3DNode = S.Struct({ ...base, kind: S.Literal('scene3d'), sceneFile: SafeRelativePath, camera: Camera3D, lighting: Lighting3D, ...surface })
export type Scene3DNode = typeof Scene3DNode.Type
const arrow = S.Literals(['none', 'arrow', 'dot', 'diamond'])
export const ConnectorNode = S.Struct({
  ...base,
  kind: S.Literal('connector'),
  start: Anchor,
  end: Anchor,
  routing: S.Literals(['straight', 'elbow', 'curved']),
  stroke: Stroke,
  arrowStart: arrow,
  arrowEnd: arrow,
  label: S.optional(S.String),
})
export type ConnectorNode = typeof ConnectorNode.Type
export const StudioNode = S.Union([ArtboardNode, GroupNode, VectorNode, RasterNode, TextNode, HtmlNode, Scene3DNode, ConnectorNode])
export type StudioNode = typeof StudioNode.Type
export const StudioNodeKind = S.Union(StudioNode.members.map((node) => node.fields.kind))
export type StudioNodeKind = StudioNode['kind']

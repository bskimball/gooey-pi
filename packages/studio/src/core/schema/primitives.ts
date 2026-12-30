import * as S from 'effect/Schema'
import { isValidFractionalIndex } from '../graph/fractional'

export const STUDIO_DOCUMENT_VERSION = 1
export const MAX_STUDIO_BYTES = 16 * 1024 * 1024
export const MAX_STUDIO_NODES = 50_000
export const MAX_INK_POINTS = 16_384
export const MAX_OP_BATCH = 2_000
export const TILE_SIZE = 256
export const STUDIO_DEFAULT_SLUG = 'default'
export const STUDIO_PRESETS = ['auto', 'desktop', 'tablet', 'mobile', 'flyer-a4', 'flyer-letter', 'square', 'story', 'slide'] as const

const range = (minimum: number, maximum: number) => S.Finite.check(S.isBetween({ minimum, maximum }))
const unit = range(0, 1)
const dimension = range(0, 1_000_000)
const safeRecordKey = S.makeFilter((key: string) => !['__proto__', 'constructor', 'prototype'].includes(key))
// Lookups can reference missing nodes, including inherited object names.
export const NodeReference = S.String.check(S.isPattern(/^[A-Za-z0-9_-]{1,128}$/))
export const NodeId = NodeReference.check(safeRecordKey)
export type NodeId = typeof NodeId.Type
export const AssetId = S.String.check(
  S.isPattern(/^[A-Za-z0-9._-]{1,128}$/),
  safeRecordKey,
  S.makeFilter((id) => !id.endsWith('.')),
)
export type AssetId = typeof AssetId.Type
export const FractionalIndex = S.String.check(S.makeFilter(isValidFractionalIndex))
export type FractionalIndex = typeof FractionalIndex.Type
export const StudioSlug = S.String.check(
  S.isPattern(/^[a-z0-9][a-z0-9._-]{0,79}$/),
  S.makeFilter((s) => !s.includes('..')),
)
export type StudioSlug = typeof StudioSlug.Type
const reservedDevice = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i
export const SafeRelativePath = S.NonEmptyString.check(
  S.isMaxLength(512),
  S.makeFilter((path) => !/[:\\\p{Cc}]/u.test(path) && path.split('/').every((part) => part.length > 0 && !/[. ]$/.test(part) && !reservedDevice.test(part))),
)
export type SafeRelativePath = typeof SafeRelativePath.Type
export const Actor = S.Literals(['human', 'agent', 'system'])
export type Actor = typeof Actor.Type
export const Color = S.String.check(S.isPattern(/^(?:#(?:[\da-fA-F]{3,4}|[\da-fA-F]{6}|[\da-fA-F]{8})|[a-z]{1,24})$/))
export type Color = typeof Color.Type
export const BlendMode = S.Literals(['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion'])
export type BlendMode = typeof BlendMode.Type
export const MaskRole = S.Literals(['none', 'alpha', 'luminance', 'inpaint'])
export type MaskRole = typeof MaskRole.Type
export const StudioPreset = S.Literals(STUDIO_PRESETS)
export type StudioPreset = typeof StudioPreset.Type
export const Matrix2D = S.Tuple([S.Finite, S.Finite, S.Finite, S.Finite, S.Finite, S.Finite])
export type Matrix2D = typeof Matrix2D.Type
export const Size = S.Struct({ width: dimension, height: dimension })
export type Size = typeof Size.Type
const point = { x: S.Finite, y: S.Finite }
export const Rect = S.Struct({ ...point, ...Size.fields })
export type Rect = typeof Rect.Type
export const Vec3 = S.Tuple([S.Finite, S.Finite, S.Finite])
export type Vec3 = typeof Vec3.Type
export const Paint = S.Union([
  S.Struct({ type: S.Literal('solid'), color: Color, opacity: S.optional(unit) }),
  S.Struct({ type: S.Literal('linear-gradient'), stops: S.Array(S.Struct({ offset: unit, color: Color })), angle: S.Finite, opacity: S.optional(unit) }),
])
export type Paint = typeof Paint.Type
export const Stroke = S.Struct({
  paint: Paint,
  width: range(0.1, 512),
  cap: S.optional(S.Literals(['butt', 'round', 'square'])),
  join: S.optional(S.Literals(['miter', 'round', 'bevel'])),
  dash: S.optional(S.Array(S.Finite)),
})
export type Stroke = typeof Stroke.Type
export const NodeEffect = S.Union([
  S.Struct({ type: S.Literal('drop-shadow'), ...point, blur: dimension, spread: S.optional(S.Finite), color: Color }),
  S.Struct({ type: S.Literal('layer-blur'), radius: dimension }),
])
export type NodeEffect = typeof NodeEffect.Type
export const Camera3D = S.Struct({ position: Vec3, target: Vec3, fov: range(5, 150) })
export type Camera3D = typeof Camera3D.Type
export const Lighting3D = S.Struct({ preset: S.String, intensity: range(0, 10), bgAlpha: unit })
export type Lighting3D = typeof Lighting3D.Type
export const Anchor = S.Union([S.Struct({ type: S.Literal('point'), ...point }), S.Struct({ type: S.Literal('node'), nodeId: NodeId, side: S.Literals(['auto', 'top', 'right', 'bottom', 'left']) })])
export type Anchor = typeof Anchor.Type

export const IDENTITY_MATRIX: Matrix2D = Object.freeze([1, 0, 0, 1, 0, 0] as const)
export const translationMatrix = (tx: number, ty: number): Matrix2D => [1, 0, 0, 1, tx, ty]
export const scaleMatrix = (sx: number, sy: number): Matrix2D => [sx, 0, 0, sy, 0, 0]

// Column vectors, so the right-hand transform acts first.
export function multiplyMatrix([a, b, c, d, x, y]: Matrix2D, [e, f, g, h, u, v]: Matrix2D): Matrix2D {
  return [a * e + c * f, b * e + d * f, a * g + c * h, b * g + d * h, a * u + c * v + x, b * u + d * v + y]
}
export function invertMatrix([a, b, c, d, x, y]: Matrix2D): Matrix2D | null {
  const det = a * d - b * c
  if (!det || !Number.isFinite(det)) return null
  const inverse: Matrix2D = [d / det, -b / det, -c / det, a / det, (c * y - d * x) / det, (b * x - a * y) / det]
  return inverse.every(Number.isFinite) ? inverse : null
}
export function applyMatrixPoint([a, b, c, d, tx, ty]: Matrix2D, x: number, y: number) {
  return { x: a * x + c * y + tx, y: b * x + d * y + ty }
}
export function transformRect(m: Matrix2D, r: Rect): Rect {
  const origin = applyMatrixPoint(m, r.x, r.y)
  const [a, b, c, d] = m
  const dx = a * r.width,
    dy = b * r.width,
    ex = c * r.height,
    ey = d * r.height
  return { x: origin.x + Math.min(0, dx) + Math.min(0, ex), y: origin.y + Math.min(0, dy) + Math.min(0, ey), width: Math.abs(dx) + Math.abs(ex), height: Math.abs(dy) + Math.abs(ey) }
}
export function rectsIntersect(a: Rect, b: Rect) {
  return a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height
}
export function rectContainsPoint(r: Rect, x: number, y: number) {
  return x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height
}

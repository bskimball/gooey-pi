import * as S from 'effect/Schema'

export const DESIGN_BOARD_RE = /\.board\.json$/i
export const isDesignBoardFile = (file: string) => DESIGN_BOARD_RE.test(file)
export const MAX_BOARD_BYTES = 2 * 1024 * 1024
export const MAX_BOARD_ELEMENTS = 2000
export const MAX_STROKE_POINTS = 4000

// Keep schema construction tree-shakeable for renderer consumers of the shared Design module.
function boardSchemas() {
  const range = (minimum: number, maximum: number) => S.Finite.check(S.isBetween({ minimum, maximum }))
  const coordinate = range(-100000, 100000)
  const color = S.String.check(S.isPattern(/^(?:#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})|[a-z]{1,24})$/i))
  const text = S.String.check(S.isMaxLength(4096))
  const base = { id: S.NonEmptyString.check(S.isMaxLength(128)), color }
  const ink = { ...base, strokeWidth: range(0.1, 128) }
  const position = { x: coordinate, y: coordinate }
  const label = S.optional(text)
  const dimension = S.Int.check(S.isBetween({ minimum: 1, maximum: 8192 }))

  const DesignBoardElement = S.Union([
    S.Struct({
      kind: S.Literal('stroke'),
      ...ink,
      points: S.Array(coordinate).check(
        S.isBetweenLength(2, MAX_STROKE_POINTS * 2),
        S.makeFilter((a) => a.length % 2 === 0),
      ),
    }),
    S.Struct({ kind: S.Literals(['rect', 'ellipse']), ...ink, ...position, width: range(0, 100000), height: range(0, 100000), fill: S.optional(color), label }),
    S.Struct({ kind: S.Literals(['line', 'arrow']), ...ink, x1: coordinate, y1: coordinate, x2: coordinate, y2: coordinate, label }),
    S.Struct({ kind: S.Literal('text'), ...base, ...position, text, fontSize: range(1, 512) }),
  ])
  const elements = S.Array(DesignBoardElement).check(S.isMaxLength(MAX_BOARD_ELEMENTS))
  const DesignBoardDraw = S.Struct({
    workspace: S.optional(S.NonEmptyString),
    file: S.optional(S.NonEmptyString),
    operation: S.Literals(['append', 'replace', 'clear']),
    elements: S.optional(elements),
  })
  const DesignBoardDocument = S.Struct({
    version: S.Literal(1),
    width: dimension,
    height: dimension,
    background: color,
    elements,
  }).check(S.makeFilter((board) => new Set(board.elements.map((e) => e.id)).size === board.elements.length))
  return { DesignBoardElement, DesignBoardDraw, DesignBoardDocument }
}
export const { DesignBoardElement, DesignBoardDraw, DesignBoardDocument } = /* @__PURE__ */ boardSchemas()
export type DesignBoardElement = typeof DesignBoardElement.Type
export type DesignBoardDocument = typeof DesignBoardDocument.Type

export interface DesignBoardBundle {
  file: string
  document: DesignBoardDocument
  revision: string
  mtimeMs: number
}

export function blankDesignBoard(width = 1024, height = 768): DesignBoardDocument {
  return { version: 1, width, height, background: '#ffffff', elements: [] }
}

function bounded(json: string) {
  if (json.length > MAX_BOARD_BYTES || new TextEncoder().encode(json).length > MAX_BOARD_BYTES) throw new Error('Whiteboard exceeds 2 MB limit')
  return json
}
export function decodeDesignBoard(json: string) {
  return S.decodeUnknownSync(S.fromJsonString(DesignBoardDocument))(bounded(json))
}

export const roundBoardPoint = (n: number) => Math.round(n * 10) / 10
export function encodeDesignBoard(value: unknown) {
  const board = S.decodeUnknownSync(DesignBoardDocument)(value)
  return bounded(JSON.stringify(board, (key, v: unknown) => (typeof v === 'number' && key !== 'strokeWidth' && key !== 'fontSize' ? roundBoardPoint(v) : v)))
}

export function segmentDistanceSquared(x: number, y: number, a: number, b: number, c: number, d: number) {
  const dx = c - a,
    dy = d - b
  const t = Math.max(0, Math.min(1, ((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy || 1)))
  return (x - a - t * dx) ** 2 + (y - b - t * dy) ** 2
}

// Iterative RDP avoids deep recursion on noisy tablet input.
export function simplifyStrokePoints(points: readonly number[], tolerance = 0.7): number[] {
  if (points.length % 2) throw new Error('Expected coordinate pairs')
  if (points.length <= 4) return points.map(roundBoardPoint)
  const last = points.length - 2
  const stack = [0, last]
  const keep = new Uint8Array(points.length)
  keep[0] = keep[last] = 1
  while (stack.length) {
    const end = stack.pop()!,
      start = stack.pop()!
    let best = tolerance ** 2,
      split = 0
    for (let i = start + 2; i < end; i += 2) {
      const dist = segmentDistanceSquared(points[i], points[i + 1], points[start], points[start + 1], points[end], points[end + 1])
      if (dist > best) {
        best = dist
        split = i
      }
    }
    if (split) {
      keep[split] = 1
      stack.push(start, split, split, end)
    }
  }
  const result: number[] = []
  for (let i = 0; i <= last; i += 2) if (keep[i]) result.push(roundBoardPoint(points[i]), roundBoardPoint(points[i + 1]))
  if (result.length <= MAX_STROKE_POINTS * 2) return result
  const step = (result.length / 2 - 1) / (MAX_STROKE_POINTS - 1)
  return Array.from({ length: MAX_STROKE_POINTS * 2 }, (_, i) => result[2 * Math.round(Math.floor(i / 2) * step) + (i % 2)])
}

export function formatBoardSummary(board: DesignBoardDocument) {
  const shapes = board.elements.filter((e) => e.kind !== 'stroke')
  const lines = [JSON.stringify({ width: board.width, height: board.height, strokes: board.elements.length - shapes.length, shapes: shapes.length })]
  let remaining = 6000
  for (const e of shapes) {
    const line = JSON.stringify(e, (key, value: unknown) => (['color', 'fill', 'strokeWidth', 'fontSize', 'id'].includes(key) ? undefined : typeof value === 'string' ? value.slice(0, 300) : value))
    if ((remaining -= line.length) < 0) {
      lines.push('...')
      break
    }
    lines.push(line)
  }
  return lines.join('\n')
}

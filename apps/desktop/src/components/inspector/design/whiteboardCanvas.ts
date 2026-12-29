import { roundBoardPoint, simplifyStrokePoints, type DesignBoardElement as Element, type DesignBoardDocument as Board } from 'apex-core/design-board'
import type { Tool } from './designWhiteboardMachine'

type Context = CanvasRenderingContext2D
function path(e: Exclude<Element, { kind: 'text' }>) {
  const p = new Path2D()
  if (e.kind === 'stroke') {
    const a = e.points
    p.moveTo(a[0], a[1])
    if (a.length === 2) p.lineTo(a[0], a[1])
    for (let i = 2; i < a.length; i += 2) p.lineTo(a[i], a[i + 1])
  } else if ('x1' in e) {
    p.moveTo(e.x1, e.y1)
    p.lineTo(e.x2, e.y2)
    if (e.kind === 'arrow') {
      const angle = Math.atan2(e.y2 - e.y1, e.x2 - e.x1),
        size = 10 + e.strokeWidth
      for (const offset of [-0.5, 0.5]) {
        p.moveTo(e.x2, e.y2)
        p.lineTo(e.x2 - size * Math.cos(angle + offset), e.y2 - size * Math.sin(angle + offset))
      }
    }
  } else if (e.kind === 'rect') p.rect(e.x, e.y, e.width, e.height)
  else p.ellipse(e.x + e.width / 2, e.y + e.height / 2, e.width / 2, e.height / 2, 0, 0, 2 * Math.PI)
  return p
}

export function paint(ctx: Context, e: Element) {
  ctx.fillStyle = ctx.strokeStyle = e.color
  if (e.kind === 'text') {
    ctx.font = e.fontSize + 'px sans-serif'
    ctx.textBaseline = 'top'
    ctx.textAlign = 'left'
    ctx.fillText(e.text, e.x, e.y)
    return
  }
  const shape = path(e)
  if ('fill' in e && e.fill) {
    ctx.fillStyle = e.fill
    ctx.fill(shape)
    ctx.fillStyle = e.color
  }
  ctx.lineWidth = e.strokeWidth
  ctx.stroke(shape)
  if ('label' in e && e.label) {
    ctx.font = '18px sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    if ('x1' in e) ctx.fillText(e.label, (e.x1 + e.x2) / 2, (e.y1 + e.y2) / 2 - 14)
    else ctx.fillText(e.label, e.x + e.width / 2, e.y + e.height / 2)
  }
}

export function prepare(canvas: HTMLCanvasElement, board: Board, dpr: number) {
  const ratio = Math.min(dpr, Math.sqrt(6_000_000 / (board.width * board.height)), 8192 / Math.max(board.width, board.height))
  const width = Math.max(1, Math.round(board.width * ratio)),
    height = Math.max(1, Math.round(board.height * ratio))
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
  }
  const ctx = canvas.getContext('2d')!
  ctx.setTransform(width / board.width, 0, 0, height / board.height, 0, 0)
  ctx.lineCap = ctx.lineJoin = 'round'
  return ctx
}

export interface Gesture {
  tool: Tool
  id: string
  color: string
  strokeWidth: number
  pointer: number
  points: number[]
  painted: number
  raf: number
  bounds: DOMRect
}

export function preview(g: Gesture, final = false): Element {
  const { id, color, strokeWidth, points: p } = g
  const ink = { id, color, strokeWidth }
  const x1 = p[0],
    y1 = p[1],
    x2 = p.at(-2)!,
    y2 = p.at(-1)!
  if (g.tool === 'rect') return { ...ink, kind: 'rect', x: Math.min(x1, x2), y: Math.min(y1, y2), width: roundBoardPoint(Math.abs(x2 - x1)), height: roundBoardPoint(Math.abs(y2 - y1)) }
  if (g.tool === 'arrow') return { ...ink, kind: 'arrow', x1, y1, x2, y2 }
  return { ...ink, kind: 'stroke', points: final ? simplifyStrokePoints(p) : p.slice(g.painted), ...(g.tool === 'eraser' ? { color: '#ef444480', strokeWidth: 12 } : {}) }
}

// Cull probes outside the element before asking Canvas to test the full path.
function bounds(ctx: Context, e: Element) {
  if (e.kind === 'text') return [e.x, e.y, e.x + ctx.measureText(e.text).width, e.y + e.fontSize]
  if ('x1' in e) {
    const pad = e.kind === 'arrow' ? e.strokeWidth + 10 : 0
    return [Math.min(e.x1, e.x2) - pad, Math.min(e.y1, e.y2) - pad, Math.max(e.x1, e.x2) + pad, Math.max(e.y1, e.y2) + pad]
  }
  if ('x' in e) return [e.x, e.y, e.x + e.width, e.y + e.height]
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity
  for (let i = 0; i < e.points.length; i += 2) {
    left = Math.min(left, e.points[i])
    top = Math.min(top, e.points[i + 1])
    right = Math.max(right, e.points[i])
    bottom = Math.max(bottom, e.points[i + 1])
  }
  return [left, top, right, bottom]
}

const MAX_ERASER_PROBES = 8192

function eraserProbes(points: number[]) {
  const samples = simplifyStrokePoints(points, 1)
  let length = 0
  for (let i = 2; i < samples.length; i += 2) length += Math.hypot(samples[i] - samples[i - 2], samples[i + 1] - samples[i - 1])
  // Reserve one probe per vertex for rounding, then distribute the rest across the entire gesture.
  const spacing = Math.max(6, length / (MAX_ERASER_PROBES - samples.length / 2))
  const probes: number[] = [samples[0], samples[1]]
  for (let i = 2; i < samples.length; i += 2) {
    const dx = samples[i] - samples[i - 2],
      dy = samples[i + 1] - samples[i - 1]
    const steps = Math.ceil(Math.hypot(dx, dy) / spacing)
    for (let j = 1; j <= steps; j++) probes.push(samples[i - 2] + (dx * j) / steps, samples[i - 1] + (dy * j) / steps)
  }
  return probes
}

export function erase(ctx: Context, board: Board, points: number[]) {
  ctx.save()
  ctx.resetTransform()
  const probes = eraserProbes(points)
  let remaining = MAX_ERASER_PROBES
  const result = board.elements.filter((e) => {
    if (!remaining) return true
    let shape: Path2D | undefined
    if (e.kind === 'text') {
      ctx.font = e.fontSize + 'px sans-serif'
    }
    const [left, top, right, bottom] = bounds(ctx, e)
    ctx.lineWidth = 12 + ('strokeWidth' in e ? e.strokeWidth : 0)
    const radius = ctx.lineWidth / 2
    for (let i = 0; i < probes.length; i += 2) {
      const x = probes[i],
        y = probes[i + 1]
      if (x < left - radius || x > right + radius || y < top - radius || y > bottom + radius) continue
      if (e.kind === 'text') return false
      shape ??= path(e)
      remaining--
      if (ctx.isPointInStroke(shape, x, y)) return false
      if (remaining && 'fill' in e && e.fill) {
        remaining--
        if (ctx.isPointInPath(shape, x, y)) return false
      }
      if (!remaining) break
    }
    return true
  })
  ctx.restore()
  return result
}

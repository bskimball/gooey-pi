export interface SpatialBox {
  id: string
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export interface QueryRect {
  x: number
  y: number
  width: number
  height: number
}

type Bounds = Omit<SpatialBox, 'id'>

function cellRange(box: Bounds, cellSize: number, limit: number): Bounds | null {
  const minX = Math.floor(box.minX / cellSize)
  const minY = Math.floor(box.minY / cellSize)
  const maxX = Math.floor(box.maxX / cellSize)
  const maxY = Math.floor(box.maxY / cellSize)
  if (!Number.isSafeInteger(minX) || !Number.isSafeInteger(minY) || !Number.isSafeInteger(maxX) || !Number.isSafeInteger(maxY)) return null
  return (maxX - minX + 1) * (maxY - minY + 1) <= limit ? { minX, minY, maxX, maxY } : null
}

function visitCells(range: Bounds, visit: (key: string) => void): void {
  for (let y = range.minY; y <= range.maxY; y++) {
    for (let x = range.minX; x <= range.maxX; x++) visit(`${x}:${y}`)
  }
}

export class StudioSpatialIndex {
  private readonly boxes = new Map<string, SpatialBox>()
  private readonly cells = new Map<string, Set<SpatialBox>>()
  private readonly oversized = new Set<SpatialBox>()
  private readonly cellSize: number

  constructor(cellSize = 256) {
    if (!Number.isFinite(cellSize) || cellSize <= 0) throw new RangeError('Expected a positive finite cell size')
    this.cellSize = cellSize
  }

  get size(): number {
    return this.boxes.size
  }

  clear(): void {
    this.boxes.clear()
    this.cells.clear()
    this.oversized.clear()
  }

  bulkLoad(boxes: readonly SpatialBox[]): void {
    this.clear()
    for (const box of boxes) this.insert(box)
  }

  insert(box: SpatialBox): void {
    const { id, minX, minY, maxX, maxY } = box
    if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY) || minX > maxX || minY > maxY) throw new RangeError('Invalid spatial bounds')
    this.remove(id)
    const stored = { id, minX, minY, maxX, maxY }
    this.boxes.set(id, stored)
    const range = cellRange(stored, this.cellSize, 64)
    if (!range) {
      this.oversized.add(stored)
      return
    }
    visitCells(range, (key) => {
      let bucket = this.cells.get(key)
      if (!bucket) {
        bucket = new Set()
        this.cells.set(key, bucket)
      }
      bucket.add(stored)
    })
  }

  update(box: SpatialBox): void {
    this.insert(box)
  }

  remove(id: string): boolean {
    const box = this.boxes.get(id)
    if (!box) return false
    this.boxes.delete(id)
    const range = cellRange(box, this.cellSize, 64)
    if (!range) return this.oversized.delete(box)
    visitCells(range, (key) => {
      const bucket = this.cells.get(key)
      bucket?.delete(box)
      if (bucket?.size === 0) this.cells.delete(key)
    })
    return true
  }

  getBox(id: string): SpatialBox | undefined {
    const box = this.boxes.get(id)
    return box && { ...box }
  }

  getTotalBounds(): QueryRect | null {
    if (!this.size) return null
    let x = Infinity
    let y = Infinity
    let right = -Infinity
    let bottom = -Infinity
    for (const box of this.boxes.values()) {
      x = Math.min(x, box.minX)
      y = Math.min(y, box.minY)
      right = Math.max(right, box.maxX)
      bottom = Math.max(bottom, box.maxY)
    }
    return { x, y, width: right - x, height: bottom - y }
  }

  hitTestPoint(x: number, y: number): string[] {
    return this.queryRect({ x, y, width: 0, height: 0 })
  }

  queryRect({ x, y, width, height }: QueryRect): string[] {
    const right = x + width
    const bottom = y + height
    const minX = Math.min(x, right)
    const maxX = Math.max(x, right)
    const minY = Math.min(y, bottom)
    const maxY = Math.max(y, bottom)
    const hits = new Set<string>()
    const check = (box: SpatialBox) => {
      if (box.minX <= maxX && box.maxX >= minX && box.minY <= maxY && box.maxY >= minY) hits.add(box.id)
    }
    // A large or sparse viewport can cost more to enumerate than a full scan.
    const range = cellRange({ minX, minY, maxX, maxY }, this.cellSize, this.size)
    if (range) {
      visitCells(range, (key) => this.cells.get(key)?.forEach(check))
      this.oversized.forEach(check)
    } else {
      this.boxes.forEach(check)
    }
    return [...hits]
  }
}

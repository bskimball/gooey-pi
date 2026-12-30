export const RASTER_TILE_SIZE = 256
const maxTiles = 16_384

export interface TileCoord {
  tx: number
  ty: number
}

export type TileKey = string
export type TilePatch = Record<TileKey, string | null>
type Rect = { x: number; y: number; width: number; height: number }

function validateSize(size: number): void {
  if (!Number.isFinite(size) || size <= 0) throw new RangeError('Expected a positive finite tile size')
}

function coord(tx: number, ty: number): TileCoord {
  if (!Number.isSafeInteger(tx) || !Number.isSafeInteger(ty)) throw new RangeError('Expected safe integer tile coordinates')
  return { tx: tx || 0, ty: ty || 0 }
}

export function tileKey(tx: number, ty: number): TileKey {
  coord(tx, ty)
  return `${tx}:${ty}`
}

export function parseTileKey(key: string): TileCoord | null {
  const match = /^(-?\d+):(-?\d+)$/.exec(key)
  if (!match) return null
  const tx = Number(match[1])
  const ty = Number(match[2])
  return Number.isSafeInteger(tx) && Number.isSafeInteger(ty) && tileKey(tx, ty) === key ? { tx, ty } : null
}

export function pointToTileCoord(x: number, y: number, tileSize = RASTER_TILE_SIZE): TileCoord {
  validateSize(tileSize)
  return coord(Math.floor(x / tileSize), Math.floor(y / tileSize))
}

export function tileCoordToRect(tx: number, ty: number, tileSize = RASTER_TILE_SIZE): Rect {
  validateSize(tileSize)
  coord(tx, ty)
  return { x: tx * tileSize, y: ty * tileSize, width: tileSize, height: tileSize }
}

// Pixel rectangles include their top and left edges and exclude bottom and right.
export function rectToTileCoords({ x, y, width, height }: Rect, tileSize = RASTER_TILE_SIZE): TileCoord[] {
  validateSize(tileSize)
  if (width <= 0 || height <= 0) return []
  const start = pointToTileCoord(x, y, tileSize)
  const end = coord(Math.ceil((x + width) / tileSize), Math.ceil((y + height) / tileSize))
  if (end.tx <= start.tx || end.ty <= start.ty) return []
  if ((end.tx - start.tx) * (end.ty - start.ty) > maxTiles) throw new RangeError(`Tile span exceeds ${maxTiles} tiles`)
  const tiles: TileCoord[] = []
  for (let ty = start.ty; ty < end.ty; ty++) {
    for (let tx = start.tx; tx < end.tx; tx++) tiles.push({ tx, ty })
  }
  return tiles
}

export function applyTilePatch(current: Readonly<Record<string, string>>, patch: Readonly<TilePatch>): { next: Record<string, string>; inverse: TilePatch; changedKeys: string[] } {
  let next: Record<string, string> = current
  const inverse: TilePatch = {}
  const changedKeys: string[] = []
  for (const [key, value] of Object.entries(patch)) {
    if (!parseTileKey(key)) throw new RangeError(`Invalid tile key: ${key}`)
    const previous = Object.hasOwn(current, key) ? current[key] : null
    if (previous === value) continue
    if (next === current) next = { ...current }
    inverse[key] = previous
    changedKeys.push(key)
    if (value === null) delete next[key]
    else next[key] = value
  }
  return { next, inverse, changedKeys }
}

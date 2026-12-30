import { describe, expect, it } from 'vitest'
import { compareFractionalIndex, FRACTIONAL_DIGITS, generateKeyBetween, generateNKeysBetween, isValidFractionalIndex } from '../../packages/studio/src/core/graph/fractional'
import { StudioSpatialIndex, type SpatialBox } from '../../packages/studio/src/core/graph/spatial'
import { applyTilePatch, parseTileKey, pointToTileCoord, RASTER_TILE_SIZE, rectToTileCoords, tileCoordToRect, tileKey } from '../../packages/studio/src/core/raster/tile-math'

describe('fractional indexing', () => {
  it('starts at a0 and compares in ASCII order', () => {
    expect(generateKeyBetween(null, null)).toBe('a0')
    expect(FRACTIONAL_DIGITS).toBe('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz')
    expect(compareFractionalIndex('aZ', 'aa')).toBe(-1)
    expect(compareFractionalIndex('a0', 'a0')).toBe(0)
    expect(compareFractionalIndex('aa', 'a9')).toBe(1)
  })

  it('appends and prepends 200 keys each across integer header changes', () => {
    const keys = ['a0']
    for (let i = 0; i < 200; i++) {
      keys.push(generateKeyBetween(keys[keys.length - 1], null))
      keys.unshift(generateKeyBetween(null, keys[0]))
    }
    expect(keys.every(isValidFractionalIndex)).toBe(true)
    expect(keys).toEqual([...new Set(keys)].sort())
    expect(Math.max(...keys.map((key) => key.length))).toBeLessThanOrEqual(3)
  })

  it.each([true, false])('supports repeated midpoint insertions with fixed left = %s', (fixedLeft) => {
    let a = 'a0'
    let b = 'a1'
    for (let i = 0; i < 100; i++) {
      const key = generateKeyBetween(a, b)
      expect(isValidFractionalIndex(key) && a < key && key < b).toBe(true)
      if (fixedLeft) b = key
      else a = key
    }
  })

  it('extends fractions beyond both integer limits', () => {
    const low = 'A' + '0'.repeat(25) + '1'
    const high = 'z'.repeat(27)
    const before = generateKeyBetween(null, low)
    const after = generateKeyBetween(high, null)
    expect(generateKeyBetween(null, before) < before && before < low).toBe(true)
    expect(high < after && after < generateKeyBetween(after, null)).toBe(true)
  })

  it('balances dense batches', () => {
    const keys = generateNKeysBetween('a0', 'a1', 4096)
    expect(keys).toHaveLength(4096)
    expect(keys).toEqual([...new Set(keys)].sort())
    expect(keys.every((key) => isValidFractionalIndex(key) && 'a0' < key && key < 'a1' && key.length <= 6)).toBe(true)
    expect(generateNKeysBetween(null, null, 0)).toEqual([])
  })

  it('limits both bounds and generated keys to 128 characters', () => {
    const upper = 'a0' + '0'.repeat(125) + '1'
    expect(isValidFractionalIndex(upper)).toBe(true)
    expect(isValidFractionalIndex(upper + '1')).toBe(false)
    expect(() => generateKeyBetween(null, upper + '1')).toThrow(/128/)
    expect(() => generateKeyBetween('a0', upper)).toThrow(RangeError)
    expect(() => generateNKeysBetween('a0', upper, 2)).toThrow(/128/)
  })

  it('rejects invalid bounds and counts', () => {
    for (const key of ['', 'a', 'a0!', 'a00', 'b0', 'A' + '0'.repeat(26)]) expect(isValidFractionalIndex(key)).toBe(false)
    expect(() => generateKeyBetween('a1', 'a0')).toThrow(/a < b/)
    expect(() => generateNKeysBetween('a0', 'a0', 2)).toThrow(/a < b/)
    expect(() => generateKeyBetween('a00', null)).toThrow(/Invalid/)
    expect(() => generateNKeysBetween(null, null, 1.5)).toThrow()
  })
})

describe('StudioSpatialIndex', () => {
  const line = { id: 'line', minX: -256, minY: -512, maxX: -256, maxY: 0 }
  const wide = { id: 'wide', minX: -1e6, maxX: 1e6, minY: 0, maxY: 0 }

  it('includes lines and endpoints once and updates total bounds', () => {
    const index = new StudioSpatialIndex()
    expect(index.getTotalBounds()).toBeNull()
    index.bulkLoad([line, wide])
    expect(index.hitTestPoint(-256, 0).sort()).toEqual(['line', 'wide'])
    expect(index.hitTestPoint(-256, -512)).toEqual(['line'])
    expect(index.queryRect({ x: -300, y: -600, width: 100, height: 610 }).sort()).toEqual(['line', 'wide'])
    expect(index.getTotalBounds()).toEqual({ x: -1e6, y: -512, width: 2e6, height: 512 })
    index.remove('wide')
    expect(index.getTotalBounds()).toEqual({ x: -256, y: -512, width: 0, height: 512 })
    index.clear()
    expect(index.size).toBe(0)
    expect(index.getTotalBounds()).toBeNull()
  })

  it('isolates stored boxes and removes old grid and oversized entries', () => {
    const index = new StudioSpatialIndex()
    const input = { ...line }
    index.insert(input)
    input.maxX = 400
    const copy = index.getBox(line.id)!
    copy.minX = 30
    expect(index.getBox(line.id)).toEqual(line)
    index.update({ ...wide, id: line.id })
    expect(index.hitTestPoint(-256, -1)).toEqual([])
    expect(index.hitTestPoint(9000, 0)).toEqual(['line'])
    index.update(line)
    expect(index.hitTestPoint(9000, 0)).toEqual([])
    expect(index.size).toBe(1)
    expect(index.remove(line.id)).toBe(true)
    expect(index.remove(line.id)).toBe(false)
    expect(index.hitTestPoint(-256, 0)).toEqual([])
    expect(index.getBox(line.id)).toBeUndefined()
  })

  it('matches brute-force viewport and point queries over 2,000 seeded boxes', () => {
    let seed = 7467
    const random = (span: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return Math.floor((seed / 2 ** 32) * span)
    }
    const boxes: SpatialBox[] = Array.from({ length: 2000 }, (_, i) => {
      const minX = random(10000) - 5000
      const minY = random(10000) - 5000
      return { id: String(i), minX, minY, maxX: minX + random(600), maxY: minY + random(600) }
    })
    const index = new StudioSpatialIndex()
    index.bulkLoad(boxes)
    for (let i = 0; i < 100; i++) {
      const x = random(10000) - 5000
      const y = random(10000) - 5000
      const width = random(1500)
      const height = random(1500)
      const expected = (w: number, h: number) =>
        boxes
          .filter((box) => !(box.maxX < x || box.maxY < y || box.minX > x + w || box.minY > y + h))
          .map((box) => box.id)
          .sort()
      expect(index.queryRect({ x, y, width, height }).sort()).toEqual(expected(width, height))
      expect(index.hitTestPoint(x, y).sort()).toEqual(expected(0, 0))
    }
  })

  it('replaces prior contents and handles large viewports without enumerating empty cells', () => {
    const index = new StudioSpatialIndex()
    index.insert(line)
    index.bulkLoad(Array.from({ length: 12000 }, (_, i) => ({ id: String(i), minX: i * 300, maxX: i * 300 + 10, minY: 0, maxY: 10 })))
    expect(index.size).toBe(12000)
    expect(index.queryRect({ x: -1e12, y: -1e12, width: 2e12, height: 2e12 })).toHaveLength(12000)
    expect(index.hitTestPoint(300, 0)).toEqual(['1'])
  })
})

describe('raster math', () => {
  it('round trips canonical integer tile keys only', () => {
    expect(tileKey(-3, 12)).toBe('-3:12')
    expect(parseTileKey('-3:12')).toEqual({ tx: -3, ty: 12 })
    for (const key of ['1', '1:2:3', '1.2:3', 'NaN:2', ' 1:2', '1:2 ', '1:2\n', '01:2', '-0:2', '1e2:0', '9007199254740992:0']) expect(parseTileKey(key)).toBeNull()
    expect(() => tileKey(0.1, 0)).toThrow()
  })

  it('floors negative coordinates and respects custom sizes', () => {
    expect(RASTER_TILE_SIZE).toBe(256)
    expect(pointToTileCoord(-1, -257)).toEqual({ tx: -1, ty: -2 })
    expect(pointToTileCoord(-64, 64, 64)).toEqual({ tx: -1, ty: 1 })
    expect(tileCoordToRect(-1, 1, 64)).toEqual({ x: -64, y: 64, width: 64, height: 64 })
    expect(() => pointToTileCoord(1, 1, 0)).toThrow()
  })

  it('covers half-open rectangles in row-major order and caps total tiles', () => {
    expect(rectToTileCoords(tileCoordToRect(-1, -1))).toEqual([{ tx: -1, ty: -1 }])
    expect(rectToTileCoords({ x: -1, y: -1, width: 65, height: 65 }, 64)).toEqual([
      { tx: -1, ty: -1 },
      { tx: 0, ty: -1 },
      { tx: -1, ty: 0 },
      { tx: 0, ty: 0 },
    ])
    expect(rectToTileCoords({ x: 10, y: 10, width: 0, height: 1 })).toEqual([])
    expect(rectToTileCoords({ x: 0, y: 0, width: 128, height: 128 }, 1)).toHaveLength(16384)
    expect(() => rectToTileCoords({ x: 0, y: 0, width: 129, height: 128 }, 1)).toThrow(/16384/)
    expect(() => rectToTileCoords({ x: Infinity, y: 0, width: 1, height: 1 })).toThrow()
  })

  it('copies only on change and produces exact undo and redo patches', () => {
    const current = Object.freeze({ '0:0': 'a', '1:0': 'b', '2:0': '' })
    const patch = Object.freeze({ '0:0': 'a', '1:0': null, '2:0': 'c', '3:0': 'd', '4:0': null })
    const { next, inverse, changedKeys } = applyTilePatch(current, patch)
    expect(next).not.toBe(current)
    expect(next).toEqual({ '0:0': 'a', '2:0': 'c', '3:0': 'd' })
    expect(inverse).toEqual({ '1:0': 'b', '2:0': '', '3:0': null })
    expect(changedKeys).toEqual(['1:0', '2:0', '3:0'])
    const undo = applyTilePatch(next, inverse)
    expect(undo.next).toStrictEqual(current)
    expect(applyTilePatch(undo.next, undo.inverse).next).toStrictEqual(next)
    const noop = applyTilePatch(next, patch)
    expect(noop.next).toBe(next)
    expect(noop.inverse).toEqual({})
    expect(noop.changedKeys).toEqual([])
  })
})

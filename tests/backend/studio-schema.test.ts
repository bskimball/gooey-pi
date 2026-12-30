import * as core from 'apex-studio/core'
import * as schema from 'apex-studio/core/schema/index'
import * as S from 'effect/Schema'
import { describe, expect, it } from 'vitest'
import {
  applyMatrixPoint,
  blankStudioDocument,
  createDefaultNodeBase,
  decodeStudioDocument,
  decodeStudioOp,
  decodeStudioTransaction,
  encodeStudioDocument,
  encodeStudioTransaction,
  IDENTITY_MATRIX,
  invertMatrix,
  MAX_INK_POINTS,
  MAX_OP_BATCH,
  MAX_STUDIO_BYTES,
  MAX_STUDIO_NODES,
  multiplyMatrix,
  rectContainsPoint,
  rectsIntersect,
  scaleMatrix,
  StudioDocument,
  StudioGenerateParams,
  StudioMutateParams,
  StudioNode,
  StudioNodePatch,
  StudioQueryParams,
  StudioRenderParams,
  StudioTransaction,
  transformRect,
  translationMatrix,
  validateStudioDocumentInvariants,
} from '../../packages/studio/src/core/schema/index'

const base = (id: string, parentId: string | null = null) => createDefaultNodeBase({ id, parentId, index: 'a0' + id + 'V' })
const group = (id: string, parentId: string | null = null) => ({ ...base(id, parentId), kind: 'group', role: 'standard', passThroughBlend: true }) as const
const stroke = { paint: { type: 'solid', color: '#abc' }, width: 2, cap: 'round', dash: [3, 2] } as const
const camera = { position: [0, 0, 10], target: [0, 0, 0], fov: 60 } as const
const asset = { id: 'pic.png', sha256: 'a'.repeat(64), mime: 'image/png', bytes: 123 }
const nodes = {
  board: { ...base('board'), kind: 'artboard', preset: 'slide', background: '#ffffff', exportScale: 2 },
  group: group('group', 'board'),
  vector: {
    ...base('vector', 'group'),
    kind: 'vector',
    geometry: { type: 'ink', points: [1, 2, 0.5] },
    fills: [
      {
        type: 'linear-gradient',
        stops: [
          { offset: 0, color: 'red' },
          { offset: 1, color: 'transparent' },
        ],
        angle: 90,
      },
    ],
    strokes: [stroke],
    effects: [{ type: 'drop-shadow', x: 2, y: 2, blur: 2, color: '#0008' }],
  },
  raster: { ...base('raster'), kind: 'raster', purpose: 'paint', source: { type: 'tiled', tileSize: 256, tiles: { '-1:2': asset.id } }, adjustments: [{ type: 'brightness', value: 1 }] },
  text: { ...base('text'), kind: 'text', runs: [{ text: 'A\nB', fontFamily: 'Inter', fontSize: 12, fontWeight: 400, color: 'navy' }], align: 'left', lineHeight: 1.5, autoSize: 'width' },
  html: { ...base('html'), kind: 'html', entryFile: 'pages/home.html', interactive: true, tokens: { brand: 'blue' } },
  scene: { ...base('scene'), kind: 'scene3d', sceneFile: 'models/a.gltf', camera, lighting: { preset: 'studio', intensity: 1, bgAlpha: 0 } },
  link: {
    ...base('link'),
    kind: 'connector',
    start: { type: 'node', nodeId: 'html', side: 'top' },
    end: { type: 'point', x: 1, y: 2 },
    routing: 'elbow',
    stroke,
    arrowStart: 'dot',
    arrowEnd: 'arrow',
  },
} as const satisfies Record<string, StudioNode>
const blank = blankStudioDocument('demo', 'Demo', 100)
const doc = { ...blank, nodes, assets: { [asset.id]: asset } }

describe('studio documents', () => {
  it('preserves all eight node kinds and registered assets', () => {
    expect(decodeStudioDocument(encodeStudioDocument(doc))).toEqual(doc)
    expect(blank.meta.updatedAt).toBe(100)
  })
  it.each([
    '../secret.html',
    'dir/../file',
    '/abs/path',
    'foo\\bar.html',
    'a\0b',
    'a\nb',
    'C:/secret',
    'index.html::$DATA',
    'dir/foo:bar',
    'con',
    'nul.html',
    'dir/aux.gltf',
    'index.html.',
    'a/./b',
    'a//b',
    'dir/',
    'dir./foo',
    'dir /foo',
    'a/PRN',
    'LPT0.txt',
    'com9',
    'COM0.dev',
    'lpt9',
    '',
    'a'.repeat(513),
  ])('blocks unsafe path %j', (path) => {
    for (const node of [
      { ...nodes.html, entryFile: path },
      { ...nodes.scene, sceneFile: path },
    ]) {
      expect(() => S.decodeUnknownSync(StudioNode)(node)).toThrow()
    }
  })
  it.each([0, 2, 4, MAX_INK_POINTS * 3 + 3])('rejects %i ink coordinates', (length) => {
    expect(S.is(StudioNode)({ ...nodes.vector, geometry: { type: 'ink', points: Array(length).fill(0) } })).toBe(false)
  })
  it.each(['__proto__', 'prototype', 'constructor'])('rejects reserved record ID %s', (id) => {
    expect(S.is(schema.AssetId)(id)).toBe(false)
    expect(S.is(schema.NodeId)(id)).toBe(false)
  })
  it.each(['.', '..', 'photo.'])('rejects unsafe asset ID %s', (id) => {
    expect(S.is(schema.AssetId)(id)).toBe(false)
  })
  it.each(['0', 'z', 'a00', 'b0', 'a0' + '1'.repeat(127)])('rejects invalid document index %s', (index) => {
    expect(() => decodeStudioDocument(JSON.stringify({ ...doc, nodes: { ...nodes, board: { ...nodes.board, index } } }))).toThrow()
  })
  it.each(['01:02', '-0:0', '9007199254740992:1', '0:-9007199254740992'])('rejects noncanonical tile %s in documents and patches', (key) => {
    const tiles = { [key]: asset.id }
    const raster = { ...nodes.raster, source: { ...nodes.raster.source, tiles } }
    expect(() => decodeStudioDocument(JSON.stringify({ ...doc, nodes: { ...nodes, raster } }))).toThrow()
    expect(() => decodeStudioOp({ type: 'commit_raster_tiles', id: 'raster', tiles })).toThrow()
  })
  it('rejects empty text, invalid tile keys and nonfinite transforms', () => {
    expect(S.is(StudioNode)({ ...nodes.text, runs: [] })).toBe(false)
    expect(() => S.decodeUnknownSync(StudioNode)({ ...nodes.raster, source: { ...nodes.raster.source, tiles: { '0,0': asset.id } } })).toThrow()
    expect(S.is(StudioNode)({ ...nodes.html, transform: [1, 2, 3, 4, 5, Infinity] })).toBe(false)
  })
  it.each([
    [{ a: group('a', 'b'), b: group('b', 'a') }, /cycle/i],
    [{ a: group('a', 'a') }, /cycle/i],
    [{ a: group('a', 'constructor') }, /missing parent/i],
    [{ a: group('a'), b: { ...group('b'), index: 'a0aV' } }, /duplicate sibling/i],
    [{ 'bad key': group('a') }, /node key/i],
  ] as const)('rejects invalid forests %#', (entries, reason) => {
    const bad = { ...blank, nodes: entries }
    expect(validateStudioDocumentInvariants(bad).join()).toMatch(reason)
    expect(() => decodeStudioDocument(JSON.stringify(bad))).toThrow(reason)
    expect(() => encodeStudioDocument(bad)).toThrow()
  })
  it('rejects inconsistent assets', () => {
    expect(() => decodeStudioDocument(JSON.stringify({ ...blank, assets: { wrong: asset } }))).toThrow(/asset key/i)
  })
  it('supports a full-depth chain and enforces the node limit', () => {
    const chain: Record<string, StudioNode> = {}
    for (let i = 0; i < MAX_STUDIO_NODES; i++) {
      const id = 'n' + i
      chain[id] = { ...group(id, i === MAX_STUDIO_NODES - 1 ? null : 'n' + (i + 1)), index: 'a0aV' }
    }
    expect(validateStudioDocumentInvariants({ ...blank, nodes: chain })).toEqual([])
    chain.extra = group('extra')
    expect(validateStudioDocumentInvariants({ ...blank, nodes: chain }).join()).toContain(String(MAX_STUDIO_NODES))
  })
  it('checks UTF-8 size before JSON parsing', () => {
    expect(() => decodeStudioDocument('😀'.repeat(MAX_STUDIO_BYTES / 4 + 1))).toThrow(/16 MiB/)
  })
  it('accepts repeated indices under different parents', () => {
    expect(S.is(StudioDocument)({ ...blank, nodes: { a: group('a'), b: { ...group('b', 'a'), index: 'a0aV' } } })).toBe(true)
  })
})

describe('affine geometry', () => {
  it('composes in column order and inverts a skewed matrix', () => {
    const m = multiplyMatrix(translationMatrix(10, 20), scaleMatrix(2, -3))
    expect(applyMatrixPoint(m, 4, 5)).toEqual({ x: 18, y: 5 })
    const skew = [2, 1, 2, 3, 4, 5] as const
    const inverse = invertMatrix(skew)
    if (!inverse) throw new Error('Expected inverse')
    expect(multiplyMatrix(skew, inverse)).toEqual(IDENTITY_MATRIX)
    expect(invertMatrix([1, 2, 2, 4, 0, 0])).toBeNull()
  })
  it('bounds a rotated and skewed rectangle, including edge hits', () => {
    const r = transformRect([0, 1, -2, -1, 10, 10], { x: 1, y: 2, width: 3, height: 4 })
    expect(r).toEqual({ x: -2, y: 5, width: 8, height: 7 })
    expect(rectContainsPoint(r, 6, 12)).toBe(true)
    expect(rectContainsPoint(r, 7, 12)).toBe(false)
    expect(rectsIntersect(r, { ...r, x: 6 })).toBe(true)
    expect(rectsIntersect(r, { ...r, x: 7 })).toBe(false)
  })
})

const tx: StudioTransaction = {
  txId: 't1',
  seq: 1,
  actor: 'agent',
  label: 'edit\nnodes',
  at: 123,
  ops: [
    { type: 'create_node', node: nodes.html },
    { type: 'delete_node', id: 'link' },
    { type: 'patch_node', id: 'text', patch: { opacity: 0.2, align: 'right' } },
    { type: 'reparent_node', id: 'text', parentId: 'board', index: 'a1' },
    { type: 'commit_raster_tiles', id: 'raster', tiles: { '-1:2': null, '2:3': asset.id } },
    { type: 'update_surface_revision', id: 'html', bakedAssetId: asset.id, bakedRevision: 'rev' },
    { type: 'update_camera_3d', id: 'scene', camera },
    { type: 'set_document_meta', patch: { name: 'Renamed' } },
    { type: 'register_asset', asset },
  ],
}
describe('transactions and agent params', () => {
  it('shares the mutation, transaction and query codecs across entry points', () => {
    for (const name of ['StudioOp', 'StudioTransaction', 'StudioMutateParams', 'StudioQueryParams'] as const) expect(core[name]).toBe(schema[name])
    const ops = [
      { type: 'patch_node', id: 'html', patch: {}, unset: ['tokens'] },
      { type: 'set_document_meta', patch: {}, unsetGridSize: true, restoreSeq: 0 },
      { type: 'register_asset', asset, remove: true },
    ]
    expect(S.decodeUnknownSync(StudioMutateParams)({ ops })).toStrictEqual({ ops })
    const query = { scope: 'region', region: { x: 0, y: 0, width: 1, height: 2 }, depth: 64, nodeId: 'html', includeGeometry: true }
    expect(S.decodeUnknownSync(StudioQueryParams)(query)).toStrictEqual(query)
    const large = Array(MAX_OP_BATCH + 1).fill(tx.ops[0])
    expect(S.is(StudioMutateParams)({ ops: large })).toBe(false)
    expect(S.is(StudioTransaction)({ ...tx, ops: large, undoOf: 'delete' })).toBe(true)
    expect(S.is(StudioTransaction)({ ...tx, ops: Array(MAX_OP_BATCH + 1).fill(tx.ops[1]), undoOf: 'delete' })).toBe(false)
  })
  it('round-trips every operation on one NDJSON line', () => {
    const line = encodeStudioTransaction(tx)
    expect(line).not.toContain('\n')
    expect(decodeStudioTransaction(line)).toEqual(tx)
    for (const op of tx.ops) expect(decodeStudioOp(op)).toEqual(op)
  })
  it.each(['id', 'kind', 'parentId', 'index'])('rejects changes to %s', (key) => {
    const patch = { [key]: 'a' }
    expect(() => S.decodeUnknownSync(StudioNodePatch)(patch)).toThrow()
    expect(() => decodeStudioOp({ type: 'patch_node', id: 'a', patch })).toThrow()
  })
  it('checks patch values, tile keys and batch bounds', () => {
    expect(() => decodeStudioOp({ type: 'patch_node', id: 'a', patch: { opacity: 2 } })).toThrow()
    expect(() => decodeStudioOp({ type: 'commit_raster_tiles', id: 'a', tiles: { bad: null } })).toThrow()
    for (const length of [0, MAX_OP_BATCH + 1]) expect(S.is(StudioTransaction)({ ...tx, ops: Array(length).fill(tx.ops[1]) })).toBe(false)
  })
  it('validates query, mutate, render and generate inputs', () => {
    expect(S.is(StudioQueryParams)({ slug: 'demo', nodeIds: ['board'] })).toBe(true)
    expect(S.is(StudioQueryParams)({ slug: 'bad..slug' })).toBe(false)
    expect(S.is(StudioMutateParams)({ ops: tx.ops, expectedSeq: 1 })).toBe(true)
    expect(S.is(StudioMutateParams)({ ops: [] })).toBe(false)
    expect(S.is(StudioRenderParams)({ nodeId: 'board', scale: 2 })).toBe(true)
    expect(S.is(StudioRenderParams)({ scale: 0 })).toBe(false)
    expect(S.is(StudioGenerateParams)({ prompt: 'Paint a tree' })).toBe(true)
    expect(S.is(StudioGenerateParams)({ prompt: '' })).toBe(false)
  })
})

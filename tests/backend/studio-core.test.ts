import { describe, expect, it } from 'vitest'
import type { DesignBoardDocument, DesignWorkspaceManifest } from 'apex-core/design'
import {
  applyStudioOp,
  applyStudioTransaction,
  blankStudioDocument,
  buildSpatialIndex,
  collectSubtreeIds,
  createDefaultNodeBase,
  decodeStudioDocument,
  decodeStudioTransaction,
  encodeStudioDocument,
  encodeStudioTransaction,
  generateNKeysBetween,
  getAncestors,
  getChildrenSorted,
  getLocalBounds,
  getWorldBounds,
  getWorldTransform,
  MAX_OP_BATCH,
  MAX_STUDIO_NODES,
  nextSiblingIndex,
  queryStudioDocument,
  scaleMatrix,
  studioFromLegacyDesign,
  StudioHistory,
  StudioOpError,
  translationMatrix,
  validateStudioDocumentInvariants,
  wouldCreateCycle,
  type StudioDocument,
  type StudioNode,
  type StudioOp,
  type StudioTransaction,
} from 'apex-studio/core'

const base = (id: string, index: string, parentId: string | null = null) => createDefaultNodeBase({ id, index, parentId, size: { width: 5, height: 7 } })
const board = { ...base('board', 'a0'), kind: 'artboard', background: '#fff', transform: translationMatrix(10, 20) } as const
const group = { ...base('group', 'a0', 'board'), kind: 'group', role: 'standard', passThroughBlend: true, transform: scaleMatrix(2, 3) } as const
const ink = { ...base('ink', 'a1', 'group'), transform: translationMatrix(4, 5), kind: 'vector', geometry: { type: 'ink', points: [1, 2, 1] }, fills: [], strokes: [], effects: [] } as const
const path = { ...ink, id: 'path', index: 'a0', geometry: { type: 'path', d: 'M0 0' } } as const
const paint = { ...base('paint', 'a1'), kind: 'raster', purpose: 'paint', source: { type: 'tiled', tiles: { '0:0': 'old', '1:1': 'keep' }, tileSize: 256 }, adjustments: [] } as const
const html = { ...base('html', 'a2'), kind: 'html', entryFile: 'home.html', interactive: true } as const
const scene = {
  ...base('scene', 'a3'),
  kind: 'scene3d',
  sceneFile: 'model.glb',
  camera: { position: [1, 2, 3], target: [0, 0, 0], fov: 60 },
  lighting: { preset: 'day', intensity: 1, bgAlpha: 1 },
} as const
const asset = { id: 'new', mime: 'image/png', sha256: 'abc', bytes: 123 }
const blank = blankStudioDocument('sample', 'Sample', 10)
const doc: StudioDocument = { ...blank, nodes: { ink, group, path, board, paint, html, scene } }
const cyclic = { ...doc, nodes: { ...doc.nodes, board: { ...board, parentId: 'group' } } }
const bounds = { x: 18, y: 35, width: 10, height: 21 }
const tx = (ops: readonly StudioOp[], seq = 1, actor: StudioTransaction['actor'] = 'agent'): StudioTransaction => ({ ops, actor, seq, txId: 'tx' + seq, at: 10 + seq, label: 'Edit ' + seq })
const replay = (document: StudioDocument, ops: readonly StudioOp[]) => ops.reduce((state, op) => applyStudioOp(state, op).document, document)
const tileOp = { type: 'commit_raster_tiles', id: 'paint', tiles: { '0:0': null, '-1:2': 'new', '1:1': 'keep' } } as const
const rename = { type: 'patch_node', id: 'group', patch: { name: 'New name', opacity: 0.5 } } as const

describe('scene graph', () => {
  it('composes transforms in parent order and indexes nested bounds', () => {
    expect(getAncestors(doc, 'ink')).toEqual([group, board])
    expect(getWorldTransform(doc, 'ink')).toEqual([2, 0, 0, 3, 18, 35])
    expect(getWorldBounds(doc, 'ink')).toEqual(bounds)
    const index = buildSpatialIndex(doc)
    expect(index.size).toBe(7)
    expect(index.hitTestPoint(28, 56).sort()).toEqual(['ink', 'path'])
  })
  it('orders siblings, appends after the last and walks depth-first', () => {
    expect(getChildrenSorted(doc, 'group')).toEqual([path, ink])
    expect(nextSiblingIndex(doc, 'group')).toBe('a2')
    expect(nextSiblingIndex(doc, 'ink')).toBe('a0')
    expect(collectSubtreeIds(doc, 'board')).toEqual(['board', 'group', 'path', 'ink'])
  })
  it('detects cycles and terminates on corrupt graphs', () => {
    expect(wouldCreateCycle(doc, 'board', 'ink')).toBe(true)
    expect(wouldCreateCycle(doc, 'ink', 'ink')).toBe(true)
    expect(wouldCreateCycle(doc, 'ink', 'board')).toBe(false)
    expect(wouldCreateCycle(doc, 'ink', null)).toBe(false)
    expect(getAncestors(cyclic, 'group').map((n) => n.id)).toEqual(['board'])
    expect(collectSubtreeIds(cyclic, 'board')).toHaveLength(4)
    expect(() => getWorldTransform(cyclic, 'group')).toThrow(/cycle/)
  })
})
describe('queries', () => {
  it('summarizes top-level boards and counts', () => {
    expect(queryStudioDocument(doc, { scope: 'summary' })).toMatchObject({
      meta: doc.meta,
      seq: 0,
      totalAssets: 0,
      totalNodes: 7,
      counts: { vector: 2, scene3d: 1 },
      artboards: [{ id: 'board', name: 'board', worldBounds: { x: 10, y: 20 } }],
    })
  })
  it('resolves only known selections and omits bulky fields by default', () => {
    const selection = ['ink', 'missing', 'path', 'paint']
    const result = queryStudioDocument(doc, { scope: 'selection' }, { selection })
    expect(result).toMatchObject({ nodes: [{ id: 'ink', worldBounds: bounds }, { id: 'path' }, { id: 'paint' }] })
    for (const field of ['nodes.0.geometry.points', 'nodes.1.geometry.d', 'nodes.2.source.tiles']) expect(result).not.toHaveProperty(field)
    expect(queryStudioDocument(doc, { scope: 'selection', includeGeometry: true }, { selection })).toMatchObject({ nodes: [ink, path, paint] })
  })
  it('limits depth from root level zero', () => {
    expect(queryStudioDocument(doc, { scope: 'tree', depth: 1 })).toHaveProperty('tree.0.children.0', { id: 'group', name: 'group', kind: 'group' })
    expect(queryStudioDocument(doc, { scope: 'tree' })).toHaveProperty('tree.0.children.0.children.0.id', 'path')
  })
  it('bounds tree depth and drops back edges from corrupted input', () => {
    for (const depth of [-1, 1.5, 65]) expect(() => queryStudioDocument(doc, { scope: 'tree', depth })).toThrow()
    const corrupt = { ...blank, nodes: { board, group, alias: { ...board, parentId: 'group' } } }
    expect(queryStudioDocument(corrupt, { scope: 'tree', depth: 64 })).toHaveProperty('tree.0.children.0.children', [])
    expect(queryStudioDocument(doc, { scope: 'tree', depth: 0 })).not.toHaveProperty('tree.0.children')
  })
  it('includes sorted child ids and world details', () => {
    expect(queryStudioDocument(doc, { scope: 'node', nodeId: 'group' })).toMatchObject({
      node: { childIds: ['path', 'ink'], worldTransform: [2, 0, 0, 3, 10, 20], worldBounds: { width: 10, height: 21 } },
    })
    expect(queryStudioDocument(doc, { scope: 'node', nodeId: 'constructor' })).toHaveProperty('node', null)
  })
  it('uses spatial hits for regions', () => {
    const result = queryStudioDocument(doc, { scope: 'region', region: { x: 25, y: 55, width: 1, height: 1 } })
    expect(result).toMatchObject({
      nodes: [
        { id: 'ink', worldBounds: bounds },
        { id: 'path', worldBounds: bounds },
      ],
    })
    expect(result).not.toHaveProperty('nodes.0.geometry.points')
  })
  it('reports structural errors alongside live diagnostics', () => {
    expect(queryStudioDocument(cyclic, { scope: 'diagnostics' }, { diagnostics: { fps: 60 } })).toMatchObject({
      errors: expect.arrayContaining([expect.stringMatching(/cycle/)]),
      diagnostics: { fps: 60 },
    })
  })
})

describe('atomic reduction', () => {
  it('enforces document and transaction limits', () => {
    const nodes = Object.fromEntries(generateNKeysBetween(null, null, MAX_STUDIO_NODES).map((index, i) => ['n' + i, { ...board, id: 'n' + i, index }]))
    expect(() => applyStudioOp({ ...blank, nodes }, { type: 'create_node', node: board })).toThrow(expect.objectContaining({ code: 'INVARIANT_VIOLATION' }))
    expect(() => applyStudioTransaction(doc, tx(Array.from({ length: MAX_OP_BATCH + 1 }, () => ({ ...rename }))))).toThrow(StudioOpError)
  })
  it('reverses all nine operations exactly after serializing inverses', () => {
    const original = encodeStudioDocument(doc)
    const result = applyStudioTransaction(
      doc,
      tx([
        { type: 'register_asset', asset },
        { type: 'create_node', node: { ...group, id: 'newGroup', index: 'a1' } },
        rename,
        { type: 'reparent_node', id: 'ink', parentId: 'newGroup', index: 'a0' },
        tileOp,
        { type: 'update_surface_revision', id: 'html', bakedAssetId: 'new', bakedRevision: 'v1' },
        { type: 'update_camera_3d', id: 'scene', camera: { ...scene.camera, fov: 90 } },
        { type: 'set_document_meta', patch: { name: 'Updated', gridSize: 12 } },
        { type: 'delete_node', id: 'group' },
      ]),
    )
    expect(encodeStudioDocument(doc)).toBe(original)
    expect(result.createdIds).toEqual(['newGroup'])
    expect(result.deletedIds).toEqual(['path', 'group'])
    expect(result.document).toMatchObject({
      seq: 1,
      meta: { updatedAt: 11, name: 'Updated', gridSize: 12 },
      nodes: { ink: { parentId: 'newGroup' }, scene: { camera: { fov: 90 } }, html: { bakedRevision: 'v1' } },
      assets: { new: asset },
    })
    expect(validateStudioDocumentInvariants(result.document)).toEqual([])
    const inverse = decodeStudioTransaction(encodeStudioTransaction(tx(result.inverseOps, 2)))
    expect(replay(result.document, inverse.ops)).toStrictEqual(doc)
  })
  it('serializes inverses for explicitly undefined node, surface and grid fields', () => {
    const created = applyStudioOp(
      { ...blank, meta: { ...blank.meta, gridSize: undefined } },
      { type: 'create_node', node: { ...html, tokens: undefined, bakedRevision: undefined, bakedAssetId: undefined } },
    )
    const result = applyStudioTransaction(
      created.document,
      tx([
        { type: 'patch_node', id: 'html', patch: { tokens: { brand: 'blue' } } },
        { type: 'update_surface_revision', id: 'html', bakedAssetId: 'new', bakedRevision: 'rev' },
        { type: 'set_document_meta', patch: { gridSize: 8 } },
      ]),
    )
    const inverse = decodeStudioTransaction(encodeStudioTransaction(tx(result.inverseOps, 2)))
    const restored = applyStudioTransaction(result.document, inverse).document
    expect(restored.nodes.html).toStrictEqual(html)
    expect(restored.meta).not.toHaveProperty('gridSize')
    const clear = tx(
      [
        { type: 'patch_node', id: 'html', patch: { tokens: undefined } },
        { type: 'set_document_meta', patch: { gridSize: undefined } },
      ],
      2,
    )
    for (const transaction of [clear, decodeStudioTransaction(encodeStudioTransaction(clear))]) {
      const cleared = applyStudioTransaction(result.document, transaction)
      expect(cleared.document.nodes.html).not.toHaveProperty('tokens')
      expect(cleared.document.meta).not.toHaveProperty('gridSize')
      expect(replay(cleared.document, cleared.inverseOps)).toStrictEqual(result.document)
    }
  })
  it('cascades bottom up and recreates parents first', () => {
    const result = applyStudioOp(doc, { type: 'delete_node', id: 'board' })
    expect(result.deletedIds).toEqual(['ink', 'path', 'group', 'board'])
    expect(result.affectedIds).toEqual(result.deletedIds)
    expect(result.document.nodes).toEqual({ paint, html, scene })
    expect(replay(result.document, result.inverseOps)).toStrictEqual(doc)
  })
  it('keeps the original after failure of the second operation', () => {
    const before = encodeStudioDocument(doc)
    expect(() => applyStudioTransaction(doc, tx([rename, { type: 'delete_node', id: 'missing' }, tileOp]))).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }))
    expect(encodeStudioDocument(doc)).toBe(before)
  })
  it('preserves existing values for asset updates and optional patches', () => {
    const initial = { ...doc, assets: { new: asset } }
    const result = applyStudioTransaction(
      initial,
      tx([
        { type: 'register_asset', asset: { ...asset, bytes: 42 } },
        { type: 'patch_node', id: 'scene', patch: { meta: { a: true } } },
        { type: 'update_surface_revision', id: 'scene', bakedRevision: 'rev', bakedAssetId: 'new' },
      ]),
    )
    expect(result.document.assets.new.bytes).toBe(42)
    expect(replay(result.document, result.inverseOps)).toStrictEqual(initial)
  })
  it('uses the later timestamp and rejects empty batches', () => {
    expect(applyStudioTransaction(doc, { ...tx([rename]), at: 1 }).document.meta.updatedAt).toBe(10)
    expect(() => applyStudioTransaction(doc, tx([]))).toThrow(StudioOpError)
  })
  it.each([
    [{ type: 'create_node', node: board }, 'CONFLICT'],
    [{ type: 'create_node', node: { ...board, id: 'copy' } }, 'CONFLICT'],
    [{ type: 'create_node', node: { ...board, id: 'copy', parentId: 'constructor' } }, 'NOT_FOUND'],
    [{ type: 'reparent_node', id: 'board', parentId: 'ink', index: 'a2' }, 'INVARIANT_VIOLATION'],
    [{ type: 'reparent_node', id: 'ink', parentId: 'board', index: 'a0' }, 'CONFLICT'],
    [{ type: 'patch_node', id: 'html', patch: { kind: 'group' } }, 'INVALID_OP'],
    [{ type: 'patch_node', id: 'group', patch: { opacity: 5 } }, 'INVALID_OP'],
    [{ type: 'patch_node', id: 'group', patch: { background: 'red' } }, 'INVALID_OP'],
    [{ type: 'commit_raster_tiles', id: 'paint', tiles: { '0:0': 'bad/id' } }, 'INVALID_OP'],
    [{ type: 'commit_raster_tiles', id: 'html', tiles: {} }, 'INVALID_OP'],
    [{ type: 'update_camera_3d', id: 'html', camera: scene.camera }, 'INVALID_OP'],
    [{ type: 'update_surface_revision', id: 'group', bakedRevision: 'rev', bakedAssetId: 'new' }, 'INVALID_OP'],
    [{ type: 'set_document_meta', patch: { slug: 'foo..bar' } }, 'INVALID_OP'],
    [{ type: 'set_document_meta', patch: { defaultBackground: '#bad-hex' } }, 'INVALID_OP'],
  ] as const)('rejects invalid operations %#', (op, code) => {
    expect(() => applyStudioOp(doc, op as StudioOp)).toThrow(expect.objectContaining({ code }))
  })
})

function record(history: StudioHistory, document: StudioDocument, transaction: StudioTransaction) {
  const result = applyStudioTransaction(document, transaction)
  history.push({ ...transaction, forwardOps: transaction.ops, inverseOps: result.inverseOps })
  return result.document
}
describe('transaction history', () => {
  it('can replay a deletion larger than a normal edit batch', () => {
    const children = Object.fromEntries(generateNKeysBetween(null, null, MAX_OP_BATCH).map((index, i) => ['g' + i, { ...group, id: 'g' + i, index }]))
    const initial = { ...blank, nodes: { board, ...children } }
    const history = new StudioHistory()
    const empty = record(history, initial, tx([{ type: 'delete_node', id: 'board' }]))
    expect(empty.nodes).toEqual({})
    const restored = history.undo(empty, 2, 20)!
    expect(restored.document.nodes).toStrictEqual(initial.nodes)
    expect(decodeStudioTransaction(encodeStudioTransaction(restored.transaction)).ops.length).toBeGreaterThan(MAX_OP_BATCH)
  })
  it('undoes and redoes a whole agent edit between human edits', () => {
    const history = new StudioHistory()
    const human = record(history, doc, tx([rename], 1, 'human'))
    const agent = record(history, human, tx([tileOp, { type: 'delete_node', id: 'board' }], 2))
    const last = record(history, agent, tx([{ type: 'patch_node', id: 'html', patch: { visible: false } }], 3, 'human'))
    expect(history.undoDepth).toBe(3)
    const prior = history.undo(last, 4, 20)!
    expect(prior.document.nodes).toStrictEqual(agent.nodes)
    expect(history.peekUndo()?.actor).toBe('agent')
    const undone = history.undo(prior.document, 5, 21)!
    expect(undone.transaction).toMatchObject({ actor: 'agent', seq: 5, at: 21 })
    expect(undone.document.nodes).toStrictEqual(human.nodes)
    expect(history.peekRedo()).toBe(undone.entry)
    expect(history.redoDepth).toBe(2)
    const redone = history.redo(undone.document, 6, 22)!
    expect(redone.document.nodes).toStrictEqual(agent.nodes)
    expect(redone.document.nodes.paint).toHaveProperty('source.tiles', { '1:1': 'keep', '-1:2': 'new' })
    expect(paint.source.tiles).toEqual({ '0:0': 'old', '1:1': 'keep' })
  })
  it('bounds history, leaves stacks alone on failure and discards redo on new edits', () => {
    const history = new StudioHistory(1)
    expect(history.undo(doc, 1)).toBeNull()
    const first = record(history, doc, tx([rename]))
    const second = record(history, first, tx([tileOp], 2))
    expect(() => history.undo(blank, 3)).toThrow(StudioOpError)
    expect(history.undoDepth).toBe(1)
    const undone = history.undo(second, 3)!
    expect(history.canUndo).toBe(false)
    expect(history.canRedo).toBe(true)
    record(history, undone.document, tx([rename], 4))
    expect(history.redo(doc, 5)).toBeNull()
    history.clear()
    expect(history.canUndo).toBe(false)
  })
})

describe('legacy migration', () => {
  const frame = { x: 20, y: 30, width: 300, height: 200 }
  const manifest: DesignWorkspaceManifest = {
    name: 'Legacy',
    createdAt: 10,
    updatedAt: 20,
    frames: [
      { ...frame, kind: 'html', file: 'pages/home.html', label: 'Home', preset: 'mobile' },
      { ...frame, kind: 'image', file: 'images/a.png', x: 400 },
      { ...frame, kind: 'whiteboard', file: 'draw.board.json', x: 800 },
    ],
  }
  const pen = { color: '#112233', strokeWidth: 2 }
  const content: DesignBoardDocument = {
    version: 1,
    width: 300,
    height: 200,
    background: 'Ivory',
    elements: [
      { kind: 'stroke', id: 'a b', ...pen, points: [10, 12, 14, 15] },
      { kind: 'rect', id: 'box', ...pen, x: 3, y: 4, width: 100, height: 50, fill: 'red', label: 'Centered' },
      { kind: 'ellipse', id: 'dot', ...pen, x: 0, y: 0, width: 20, height: 10 },
      { kind: 'arrow', id: 'link', ...pen, x1: 55, y1: 30, x2: 2, y2: 10, label: 'Go' },
      { kind: 'line', id: 'bar', ...pen, x1: 1, y1: 2, x2: 3, y2: 4 },
      { kind: 'text', id: 'title', color: 'Black', text: 'Title', fontSize: 21, x: 11, y: 12 },
    ],
  }
  it('preserves frames, paint order, content and image metadata through the v1 codec', () => {
    const options = { slug: 'legacy', manifest, boardsByFile: { 'draw.board.json': content }, imageAssets: { 'images/a.png': asset } }
    const result = studioFromLegacyDesign(options)
    expect(studioFromLegacyDesign(options)).toStrictEqual(result)
    expect(validateStudioDocumentInvariants(result)).toEqual([])
    expect(decodeStudioDocument(encodeStudioDocument(result))).toStrictEqual(result)
    expect(result.meta).toMatchObject({ name: 'Legacy', createdAt: 10, updatedAt: 20 })
    const [page, image, drawing] = getChildrenSorted(result, null)
    expect(getWorldBounds(result, page.id)).toEqual(frame)
    expect(page).toMatchObject({ kind: 'artboard', name: 'Home', preset: 'mobile' })
    expect(getChildrenSorted(result, page.id)).toMatchObject([{ kind: 'html', entryFile: 'pages/home.html', interactive: true }])
    const [registered] = Object.values(result.assets)
    expect(registered).toMatchObject({ sha256: asset.sha256, mime: asset.mime, bytes: asset.bytes })
    expect(getChildrenSorted(result, image.id)).toMatchObject([{ kind: 'raster', purpose: 'image', source: { type: 'asset', assetId: registered.id } }])
    expect(drawing).toMatchObject({ kind: 'artboard', background: 'ivory' })
    const elements = getChildrenSorted(result, drawing.id)
    expect(elements).toMatchObject([
      { geometry: { type: 'ink', points: [10, 12, 1, 14, 15, 1] }, strokes: [{ width: 2 }] },
      { geometry: { shape: 'rect' }, fills: [{ color: 'red' }] },
      { geometry: { shape: 'ellipse' } },
      { kind: 'connector', arrowEnd: 'arrow', label: 'Go', start: { x: 55, y: 30 }, end: { x: 2, y: 10 } },
      { kind: 'connector', arrowEnd: 'none' },
      { kind: 'text', runs: [{ text: 'Title', fontSize: 21, color: 'black' }] },
    ])
    expect(getLocalBounds(elements[3])).toEqual({ x: 2, y: 10, width: 53, height: 20 })
    expect(getChildrenSorted(result, elements[1].id)).toMatchObject([{ kind: 'text', align: 'center', runs: [{ text: 'Centered' }] }])
  })
  it('ignores inherited board and image entries', () => {
    const boardsByFile = Object.create({ 'draw.board.json': content })
    const imageAssets = Object.create({ 'images/a.png': asset })
    const options = { slug: 'legacy', manifest }
    expect(studioFromLegacyDesign({ ...options, boardsByFile, imageAssets })).toStrictEqual(studioFromLegacyDesign(options))
  })
  it('keeps file references when optional source data is unavailable', () => {
    const result = studioFromLegacyDesign({ slug: 'legacy', manifest })
    expect(Object.values(result.assets)).toHaveLength(1)
    expect(getChildrenSorted(result, null).map((n: StudioNode) => n.meta?.file)).toEqual(manifest.frames.map((frame) => frame.file))
    expect(decodeStudioDocument(encodeStudioDocument(result))).toStrictEqual(result)
  })
})

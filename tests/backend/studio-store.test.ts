import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { blankDesignBoard, encodeDesignBoard } from 'apex-core/design'
import { createDefaultNodeBase, decodeStudioDocument, encodeStudioTransaction, generateNKeysBetween, MAX_OP_BATCH } from 'apex-studio/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { StudioConflictError, StudioSecurityError, StudioStore } from '../../apps/desktop/electron/main/studio/store'

let cwd: string
let store: StudioStore
let root: string
let path: string
let log: string
let snapshot: string
let designDir: string

beforeEach(() => {
  cwd = realpathSync(mkdtempSync(join(tmpdir(), 'studio-store-')))
  store = new StudioStore({ globalRoot: join(cwd, 'global', 'studios') })
  root = join(cwd, '.apex', 'studios')
  path = join(root, 'default')
  log = join(path, 'ops.ndjson')
  snapshot = join(path, 'studio.json')
  designDir = join(cwd, '.apex', 'designs', 'legacy')
})

afterEach(() => rmSync(cwd, { recursive: true, force: true }))

const board = { ...createDefaultNodeBase({ id: 'page', index: 'a0' }), kind: 'artboard', background: '#fff' } as const
const create = { actor: 'human', label: 'Create', ops: [{ type: 'create_node', node: board }] } as const
const edit = { actor: 'agent', label: 'Rename', ops: [{ type: 'patch_node', id: 'page', patch: { name: 'Updated' } }] } as const
const assetInput = { bytes: Buffer.from([0, 1, 255]), mime: 'image/png', width: 10, height: 12 }

describe('StudioStore', () => {
  it('creates the default studio only when requested and summarizes pending edits', () => {
    expect(store.listStudios(cwd)).toEqual([])
    expect(() => store.openStudio({ cwd, createIfMissing: false })).toThrow(/does not exist/)
    expect(existsSync(root)).toBe(false)
    const opened = store.openStudio({ cwd, name: 'Draft' })
    expect(opened).toMatchObject({ path, scope: 'project', replayedOps: 0 })
    expect(decodeStudioDocument(readFileSync(snapshot, 'utf8'))).toEqual(opened.studio)
    const { document } = store.commitTransaction({ cwd, ...create })
    expect(store.listStudios(cwd)).toEqual([
      { path, scope: 'project', slug: 'default', name: 'Draft', seq: 1, nodeCount: 1, createdAt: opened.studio.meta.createdAt, updatedAt: document.meta.updatedAt },
    ])
  })

  it('resolves global stores directly under the volume root', () => {
    const globalRoot = join(parse(cwd).root, 'studio-store-test')
    expect(new StudioStore({ globalRoot }).resolveRoot()).toEqual({ root: globalRoot, scope: 'global' })
  })

  it('isolates global studios and deletes only the selected studio', () => {
    expect(store.openStudio()).toMatchObject({ path: join(cwd, 'global', 'studios', 'default'), scope: 'global' })
    store.openStudio({ cwd })
    expect(store.deleteStudio({ cwd, slug: 'default' })).toBe(true)
    expect(store.deleteStudio({ cwd, slug: 'default' })).toBe(false)
    expect(store.listStudios()).toHaveLength(1)
    expect(() => store.openStudio({ cwd: '' })).toThrow(StudioSecurityError)
  })

  it('sequences human and agent edits and replays them in a fresh instance', () => {
    const first = store.commitTransaction({ cwd, ...create, txId: 't1', expectedSeq: 0 })
    expect(first.transaction).toMatchObject({ txId: 't1', seq: 1, actor: 'human' })
    expect(first.createdIds).toEqual(['page'])
    expect(first.inverseOps).toContainEqual({ type: 'delete_node', id: 'page' })
    const second = store.commitTransaction({ cwd, ...edit, expectedSeq: 1 })
    expect(second.transaction).toMatchObject({ seq: 2, actor: 'agent' })
    expect(second.affectedIds).toEqual(['page'])
    expect(second.document.nodes.page.name).toBe('Updated')
    expect(decodeStudioDocument(readFileSync(snapshot, 'utf8')).seq).toBe(0)
    expect(new StudioStore().openStudio({ cwd })).toEqual({ path, scope: 'project', studio: second.document, replayedOps: 2 })
  })

  it('persists a cascade undo exceeding the normal edit limit', () => {
    store.commitTransaction({ cwd, ...create })
    const children = generateNKeysBetween(null, null, MAX_OP_BATCH).map((index, i) => ({
      type: 'create_node' as const,
      node: { ...board, id: 'child' + i, parentId: board.id, index },
    }))
    const before = store.commitTransaction({ cwd, ...create, ops: children })
    store.compactStudio({ cwd })
    const deleted = store.commitTransaction({ cwd, ...edit, ops: [{ type: 'delete_node', id: board.id }] })
    expect(deleted.deletedIds).toHaveLength(MAX_OP_BATCH + 1)
    const restored = store.commitTransaction({ cwd, ...edit, ops: deleted.inverseOps, undoOf: deleted.transaction.txId })
    expect(restored.transaction.undoOf).toBe(deleted.transaction.txId)
    expect(restored.document.nodes).toStrictEqual(before.document.nodes)
    const reopened = new StudioStore().openStudio({ cwd })
    expect(reopened.replayedOps).toBe(2)
    expect(reopened.studio).toStrictEqual(restored.document)
  })

  it('leaves snapshot and log untouched on stale writes and invalid batches', () => {
    const conflict = () => store.commitTransaction({ cwd, ...create, expectedSeq: 7 })
    expect(conflict).toThrow(StudioConflictError)
    expect(existsSync(root)).toBe(false)
    store.commitTransaction({ cwd, ...create })
    const disk = () => [readFileSync(snapshot, 'utf8'), readFileSync(log, 'utf8')]
    const before = disk()
    expect(conflict).toThrow(expect.objectContaining({ code: 'STUDIO_CONFLICT', expectedSeq: 7, actualSeq: 1 }))
    expect(() => store.commitTransaction({ cwd, ...edit, ops: [...edit.ops, ...create.ops] })).toThrow(/Duplicate node/)
    expect(disk()).toEqual(before)
  })

  it('compacts after three transactions even across restarts', () => {
    store.commitTransaction({ cwd, ...create })
    store.commitTransaction({ cwd, ...edit })
    const third = new StudioStore({ compactEvery: 3 }).commitTransaction({ cwd, actor: 'human', label: 'Remove', ops: [{ type: 'delete_node', id: 'page' }] })
    expect(third.compacted).toBe(true)
    expect(third.deletedIds).toEqual(['page'])
    expect(decodeStudioDocument(readFileSync(snapshot, 'utf8'))).toEqual(third.document)
    expect(readFileSync(log, 'utf8')).toBe('')
    expect(new StudioStore().openStudio({ cwd })).toMatchObject({ studio: third.document, replayedOps: 0 })
  })

  it('skips a checkpointed prefix if log truncation was interrupted', () => {
    const first = store.commitTransaction({ cwd, ...create })
    const prefix = readFileSync(log)
    expect(store.compactStudio({ cwd })).toEqual(first.document)
    writeFileSync(log, prefix)
    const second = store.commitTransaction({ cwd, ...edit })
    expect(store.openStudio({ cwd })).toMatchObject({ studio: second.document, replayedOps: 1 })
  })

  it.each([
    [6, 5, 7],
    [5, 5],
    [4, 3],
  ])('rejects non-increasing log sequences after compaction (%s, %s)', (...seqs) => {
    store.commitTransaction({ cwd, ...create })
    for (let i = 2; i <= 5; i++) store.commitTransaction({ cwd, ...edit })
    expect(store.compactStudio({ cwd }).seq).toBe(5)
    writeFileSync(log, seqs.map((seq) => encodeStudioTransaction({ ...edit, seq, at: seq, txId: 't' + seq })).join('\n') + '\n')
    expect(() => store.openStudio({ cwd })).toThrow(/ops.ndjson at line 2:.*Non-increasing/)
  })

  it('rejects logs larger than 64 MiB before decoding', () => {
    store.commitTransaction({ cwd, ...create })
    truncateSync(log, 64 * 1024 * 1024 + 1)
    expect(() => store.openStudio({ cwd })).toThrow(/File exceeds size limit: .*ops.ndjson/)
  })

  it('checkpoints instead of appending past the replay size limit', () => {
    const { transaction } = store.commitTransaction({ cwd, ...create })
    const line = encodeStudioTransaction(transaction) + '\n'
    writeFileSync(log, Buffer.alloc(64 * 1024 * 1024 - Buffer.byteLength(line), 32))
    appendFileSync(log, line)
    const result = store.commitTransaction({ cwd, ...edit })
    expect(result.compacted).toBe(true)
    expect(readFileSync(log, 'utf8')).toBe('')
    expect(new StudioStore().openStudio({ cwd }).studio).toStrictEqual(result.document)
  })

  it('recovers a torn final record and repairs it before appending', () => {
    const first = store.commitTransaction({ cwd, ...create, label: '📄' })
    appendFileSync(log, '{"txId":"unfinished')
    expect(store.openStudio({ cwd }).studio).toEqual(first.document)
    const second = store.commitTransaction({ cwd, ...edit })
    expect(store.openStudio({ cwd }).studio).toEqual(second.document)
    expect(readFileSync(log, 'utf8')).not.toContain('unfinished')
  })

  it('rejects malformed interior records and sequence gaps', () => {
    const { transaction } = store.commitTransaction({ cwd, ...create })
    appendFileSync(log, 'broken\n{}\n')
    expect(() => store.openStudio({ cwd })).toThrow(/ops.ndjson at line 2/)
    writeFileSync(log, encodeStudioTransaction({ ...transaction, seq: 2 }) + '\n')
    expect(() => store.openStudio({ cwd })).toThrow(/Non-contiguous/)
  })

  it('preserves a complete final transaction missing only its newline', () => {
    const { transaction } = store.commitTransaction({ cwd, ...create })
    writeFileSync(log, encodeStudioTransaction(transaction))
    const second = store.commitTransaction({ cwd, ...edit, expectedSeq: 1 })
    expect(store.openStudio({ cwd }).studio).toEqual(second.document)
  })

  it('rejects tampered asset bytes on read and deduplication', () => {
    const stored = store.putAsset({ cwd, ...assetInput })
    writeFileSync(stored.path, Buffer.from([1, 2, 3]))
    expect(() => store.readAsset({ cwd, assetId: stored.asset.id })).toThrow(/digest mismatch/)
    expect(() => store.putAsset({ cwd, ...assetInput })).toThrow(/digest mismatch/)
  })

  it('deduplicates content, retains asset metadata and resolves registered aliases', () => {
    const first = store.putAsset({ cwd, ...assetInput })
    const id = createHash('sha256').update(assetInput.bytes).digest('hex')
    expect(first).toMatchObject({ path: join(path, 'assets', id + '.png'), deduplicated: false, asset: { sha256: id, bytes: 3, width: 10, height: 12 } })
    expect(store.putAsset({ cwd, ...assetInput, ext: '.png' })).toEqual({ ...first, deduplicated: true })
    expect(new StudioStore().readAsset({ cwd, assetId: first.asset.id })).toEqual({ asset: first.asset, bytes: assetInput.bytes })
    const asset = { ...first.asset, id: 'logo' }
    store.commitTransaction({ cwd, expectedSeq: 0, actor: 'human', label: 'Register', ops: [{ type: 'register_asset', asset }] })
    expect(store.readAsset({ cwd, assetId: 'logo' })).toEqual({ asset, bytes: assetInput.bytes })
    expect(store.readAsset({ cwd, assetId: 'missing' })).toBeNull()
  })

  it('rejects oversized assets, unsafe paths and mismatched content types', () => {
    expect(() => store.putAsset({ cwd, ...assetInput, bytes: new Uint8Array(32 * 1024 * 1024 + 1) })).toThrow(/32 MiB/)
    for (const ext of ['../png', 'jpg', 'png.exe']) expect(() => store.putAsset({ cwd, ...assetInput, ext })).toThrow(StudioSecurityError)
    expect(() => store.putAsset({ cwd, ...assetInput, mime: 'text/html' })).toThrow(StudioSecurityError)
    expect(() => store.readAsset({ cwd, assetId: '../escape' })).toThrow(StudioSecurityError)
  })

  it('rejects traversal and linked studios on open and delete', () => {
    mkdirSync(root, { recursive: true })
    symlinkSync(cwd, path, 'junction')
    for (const slug of ['../escape', 'default', 'name.', 'a/b']) {
      expect(() => store.openStudio({ cwd, slug })).toThrow(StudioSecurityError)
      expect(() => store.deleteStudio({ cwd, slug })).toThrow(StudioSecurityError)
    }
    expect(existsSync(root)).toBe(true)
  })

  it('refuses a linked assets directory and a linked project root segment', () => {
    store.openStudio({ cwd })
    symlinkSync(cwd, join(path, 'assets'), 'junction')
    expect(() => store.readAsset({ cwd, assetId: 'a'.repeat(64) })).toThrow(StudioSecurityError)
    expect(() => store.putAsset({ cwd, ...assetInput })).toThrow(StudioSecurityError)
    const other = join(cwd, 'other')
    mkdirSync(other)
    symlinkSync(cwd, join(other, '.apex'), 'junction')
    expect(() => store.openStudio({ cwd: other })).toThrow(StudioSecurityError)
  })

  it('rejects missing, outside and symlinked legacy directories', () => {
    expect(() => store.importLegacyDesign({ cwd, designDir })).toThrow(StudioSecurityError)
    expect(() => store.importLegacyDesign({ cwd, designDir: cwd })).toThrow(StudioSecurityError)
    mkdirSync(join(cwd, '.apex', 'designs'), { recursive: true })
    symlinkSync(cwd, designDir, 'junction')
    expect(() => store.importLegacyDesign({ cwd, designDir })).toThrow(StudioSecurityError)
  })

  it('imports through a linked ancestor of the project directory', () => {
    const actual = join(cwd, 'actual')
    const alias = join(cwd, 'alias')
    const relativeDir = join('.apex', 'designs', 'legacy')
    const workspace = join(actual, 'project', relativeDir)
    mkdirSync(workspace, { recursive: true })
    writeFileSync(join(workspace, 'workspace.json'), JSON.stringify({ name: 'Linked', frames: [] }))
    symlinkSync(actual, alias, 'junction')
    const project = join(alias, 'project')
    for (const [targetSlug, source] of [
      ['absolute', join(project, relativeDir)],
      ['relative', relativeDir],
    ]) {
      const result = store.importLegacyDesign({ cwd: project, designDir: source, targetSlug })
      expect(result.path).toBe(join(actual, 'project', '.apex', 'studios', targetSlug))
    }
  })

  it('imports a legacy whiteboard and HTML frame without overwriting an existing studio', () => {
    mkdirSync(designDir, { recursive: true })
    const frame = { x: 0, y: 0, width: 800, height: 600 }
    const frames = [
      { ...frame, file: 'whiteboard.board.json', kind: 'whiteboard' },
      { ...frame, x: 900, file: 'index.html', kind: 'html' },
    ]
    writeFileSync(join(designDir, 'workspace.json'), JSON.stringify({ name: 'Legacy', frames, createdAt: 10, updatedAt: 20 }))
    writeFileSync(join(designDir, 'whiteboard.board.json'), encodeDesignBoard({ ...blankDesignBoard(), elements: [{ id: 'note', kind: 'text', text: 'Hi', fontSize: 14, color: '#000', x: 1, y: 2 }] }))
    writeFileSync(join(designDir, 'index.html'), '<h1>Example</h1>')
    const imported = store.importLegacyDesign({ cwd, designDir, targetSlug: 'converted' })
    expect(imported.path).toBe(join(root, 'converted'))
    expect(imported.document.meta).toMatchObject({ slug: 'converted', name: 'Legacy', createdAt: 10, updatedAt: 20 })
    expect(imported.document.nodes['frame-0-element-0']).toMatchObject({ kind: 'text', runs: [{ text: 'Hi' }] })
    expect(imported.document.nodes['frame-1-content']).toMatchObject({ kind: 'html', entryFile: 'index.html' })
    expect(new StudioStore().openStudio({ cwd, slug: 'converted', createIfMissing: false }).studio).toEqual(imported.document)
    expect(() => store.importLegacyDesign({ cwd, designDir, targetSlug: 'converted' })).toThrow(/already exists/)
  })
})

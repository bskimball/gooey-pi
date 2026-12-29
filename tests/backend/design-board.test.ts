import { mkdtempSync, rmSync, readFileSync, symlinkSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { blankDesignBoard, decodeDesignBoard, encodeDesignBoard, designFrameKind, formatBoardSummary, simplifyStrokePoints, MAX_BOARD_BYTES, type DesignBoardElement } from 'apex-core/design'
import { DesignConflictError, DesignStoreService } from '../../apps/desktop/electron/main/design/store'
import { DesignBridge } from '../../apps/desktop/electron/main/design/agent-bridge'

const ink = { id: 'p', color: '#abc', strokeWidth: 3 }
const elements: DesignBoardElement[] = [
  { ...ink, kind: 'stroke', points: [0, 0, 2.51, 3] },
  { ...ink, id: 'b', kind: 'rect', x: 0, y: 0, width: 100, height: 50, label: 'Start' },
  { ...ink, id: 'a', kind: 'arrow', x1: 5, y1: 3, x2: 40, y2: 11, label: 'Next' },
  { id: 't', kind: 'text', x: 4, y: 6, color: 'black', fontSize: 20, text: 'Finish' },
  { ...ink, id: 'o', kind: 'ellipse', x: 40, y: 11, width: 70, height: 32, fill: '#ffffff' },
  { ...ink, id: 'l', kind: 'line', x1: 0, y1: 0, x2: 5, y2: 3 },
]
const board = { ...blankDesignBoard(), elements }
describe('Whiteboard documents', () => {
  it('round trips geometry, quantizes coordinates and summarizes only semantic content', () => {
    expect(designFrameKind('Plan.BOARD.JSON')).toBe('whiteboard')
    const decoded = decodeDesignBoard(encodeDesignBoard(board))
    expect(decoded.elements[0]).toMatchObject({ points: [0, 0, 2.5, 3] })
    expect(decoded.elements.slice(1)).toEqual(elements.slice(1))
    const summary = formatBoardSummary(decoded)
    for (const part of ['"strokes":1', 'Start', 'Next', 'Finish', 'arrow', 'ellipse']) expect(summary).toContain(part)
    expect(summary).not.toContain('points')
  })
  it('retains corners and endpoints while reducing collinear samples', () => {
    expect(simplifyStrokePoints([0, 0, 1, 1, 2, 2, 3, 3, 4, 2, 5.02, 1])).toEqual([0, 0, 3, 3, 5, 1])
    expect(simplifyStrokePoints([1.06, 2])).toEqual([1.1, 2])
    expect(simplifyStrokePoints([0, 0, 10, 10, 0, 0])).toEqual([0, 0, 10, 10, 0, 0])
  })
  it('bounds UTF-8 bytes, element count and pairs, and rejects invalid geometry', () => {
    const stroke = (points: number[]) => ({ ...ink, kind: 'stroke', points })
    const many = Array.from({ length: 2000 }, (_, i) => ({ ...elements[3], id: String(i) }))
    expect(decodeDesignBoard(encodeDesignBoard({ ...board, elements: many })).elements).toHaveLength(2000)
    expect(() => encodeDesignBoard({ ...board, elements: [...many, elements[0]] })).toThrow()
    expect(() => decodeDesignBoard(' '.repeat(MAX_BOARD_BYTES) + '{}')).toThrow(/2 MB/)
    expect(() => encodeDesignBoard({ ...board, elements: many.map((e) => ({ ...e, text: '\u754c'.repeat(400) })) })).toThrow(/2 MB/)
    expect(() => encodeDesignBoard({ ...board, elements: [stroke(Array(8000).fill(0))] })).not.toThrow()
    for (const invalid of [stroke(Array(8002).fill(1)), stroke([1, 2, 3]), stroke([NaN, 1]), { ...elements[1], width: -3 }, { kind: 'html' }]) {
      expect(() => encodeDesignBoard({ ...board, elements: [invalid] })).toThrow()
    }
    expect(() => decodeDesignBoard(JSON.stringify({ ...board, version: 2 }))).toThrow()
    expect(() => encodeDesignBoard({ ...board, elements: [elements[0], elements[0]] })).toThrow()
  })
})

const dirs: string[] = []
function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'apex-board-'))
  dirs.push(cwd)
  const store = new DesignStoreService()
  const { slug, path } = store.createWorkspace(cwd, { slug: 'plan', blank: false })
  const {
    frame: { file },
  } = store.addFrame(cwd, slug, { kind: 'whiteboard' })
  return { store, cwd, slug, file, path }
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
describe('Whiteboard persistence', () => {
  it('writes atomically with optimistic revisions and preserves the compound extension', () => {
    const { store, cwd, slug, file, path } = fixture()
    expect(file).toBe('whiteboard.board.json')
    const first = store.readBoard(cwd, slug, file)
    expect(first.document).toEqual(blankDesignBoard())
    expect(store.preflightWorkspace(cwd, slug)).toEqual({})
    const saved = store.writeBoard(cwd, slug, file, board, first.revision)
    expect(saved.revision).not.toBe(first.revision)
    expect(() => store.writeBoard(cwd, slug, file, first.document, first.revision)).toThrow(DesignConflictError)
    expect(() => store.writeBoard(cwd, slug, file, {}, saved.revision)).toThrow()
    expect(readFileSync(join(path, file), 'utf8')).toBe(encodeDesignBoard(board))
    expect(readdirSync(path).some((name) => name.includes('.apex-'))).toBe(false)
    const copy = store.duplicateFrame(cwd, slug, file).frame
    expect(copy.file).toBe('board-2.board.json')
    expect(store.readBoard(cwd, slug, copy.file).revision).toBe(saved.revision)
    store.renameFrame(cwd, slug, copy.file, 'copy.board.json')
    store.deleteFrame(cwd, slug, file)
    writeFileSync(join(path, 'more.board.json'), encodeDesignBoard(blankDesignBoard(600, 400)))
    expect(store.listWorkspaces(cwd).workspaces[0].frames).toMatchObject([
      { file: 'copy.board.json', kind: 'whiteboard' },
      { file: 'more.board.json', width: 600, height: 400 },
    ])
  })
  it('blocks symlinked parents, escapes, oversized files and unsafe snapshot destinations', () => {
    const { store, cwd, slug, file, path } = fixture()
    const png = Buffer.from('89504e470d0a1a0a', 'hex')
    const snapshot = store.saveBoardSnapshot(cwd, slug, file, png)
    expect(snapshot.startsWith(join(path, '.exports'))).toBe(true)
    expect(readFileSync(snapshot)).toEqual(png)
    rmSync(join(path, '.exports'), { recursive: true })
    symlinkSync(cwd, join(path, '.exports'), 'junction')
    writeFileSync(join(cwd, file), encodeDesignBoard(board))
    expect(() => store.saveBoardSnapshot(cwd, slug, file, png)).toThrow()
    for (const invalid of ['../' + file, '.exports/' + file, 'workspace.json']) {
      expect(() => store.readBoard(cwd, slug, invalid)).toThrow()
      expect(() => store.writeBoard(cwd, slug, invalid, board, '')).toThrow()
    }
    writeFileSync(join(path, file), Buffer.alloc(MAX_BOARD_BYTES + 1))
    expect(() => store.readBoard(cwd, slug, file)).toThrow(/2 MB/)
  })
  it('draws on the active board, validates mutations, and creates missing boards', async () => {
    const { store, cwd, slug, file } = fixture()
    const bridge = new DesignBridge({ store, emitEvent: vi.fn() })
    const sessionFile = 'session'
    const draw = (operation: string, items: unknown[] = [], target = {}) => bridge.execute({ cwd, sessionFile }, { action: 'draw', operation, elements: items, ...target })
    const other = store.addFrame(cwd, slug, { kind: 'whiteboard' }).frame.file
    bridge.reportState(sessionFile, { workspace: slug, activeFile: other, open: true, pins: [], updatedAt: 0 })
    await draw('append', [elements[1]])
    await draw('append', [elements[2]])
    const read = () => store.readBoard(cwd, slug, other).document.elements
    expect(read()).toEqual(elements.slice(1, 3))
    await expect(draw('replace', [{ kind: 'bad' }])).rejects.toThrow()
    await expect(draw('append', [], { file: '../evil.board.json' })).rejects.toThrow()
    expect(read()).toHaveLength(2)
    await draw('replace', [elements[3]])
    expect(read()).toEqual([elements[3]])
    await draw('clear')
    expect(read()).toEqual([])
    await draw('append', [elements[1]], { workspace: 'new' })
    expect(store.readBoard(cwd, 'new', file).document.elements).toEqual([elements[1]])
  })
})

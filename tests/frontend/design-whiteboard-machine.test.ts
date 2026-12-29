import { afterEach, expect, it, vi } from 'vitest'
import { createActor } from 'xstate'
import { blankDesignBoard, type DesignBoardDocument } from 'apex-core/design'
import { designWhiteboardMachine } from '../../apps/desktop/src/components/inspector/design/designWhiteboardMachine'

const board = { document: blankDesignBoard(), file: 'test.board.json', mtimeMs: 1, revision: 'initial' }
const elements = [{ kind: 'stroke', points: [4, 5], color: 'red', strokeWidth: 1, id: 'p' }] as const
const start = (save: (file: string, document: DesignBoardDocument, revision: string) => Promise<string>) => createActor(designWhiteboardMachine, { input: { board, save } }).start()
afterEach(() => vi.useRealTimers())
it('keeps tool and editor settings separate from bounded history', () => {
  const save = vi.fn(async () => 'new')
  const actor = start(save)
  const ctx = () => actor.getSnapshot().context
  actor.send({ type: 'TOOL', tool: 'text' })
  actor.send({ type: 'WIDTH', width: 6 })
  actor.send({ type: 'COLOR', color: 'blue' })
  actor.send({ type: 'EDIT', editor: { id: 'edit', x: 4, y: 5, text: 'Hi' } })
  expect(ctx()).toMatchObject({ tool: 'text', strokeWidth: 6, color: 'blue', editor: { text: 'Hi' } })
  actor.send({ type: 'TOOL', tool: 'pen' })
  expect(ctx().editor).toBeUndefined()
  for (let i = 0; i < 52; i++) actor.send({ type: 'COMMIT', elements: [{ ...elements[0], id: String(i) }] })
  expect(ctx().past).toHaveLength(50)
  actor.send({ type: 'UNDO' })
  expect(ctx().board.document.elements[0].id).toBe('50')
  actor.send({ type: 'REDO' })
  expect(ctx().board.document.elements[0].id).toBe('51')
  actor.send({ type: 'UNDO' })
  actor.send({ type: 'COMMIT', elements: [] })
  expect(ctx().future).toEqual([])
  expect(save).not.toHaveBeenCalled()
  actor.stop()
})
it('debounces the last commit, flushes immediately, and serializes edits during a save', async () => {
  vi.useFakeTimers()
  let finish!: (r: string) => void
  const save = vi
    .fn(async () => 'last')
    .mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve
        }),
    )
  const actor = start(save)
  actor.send({ type: 'COMMIT', elements })
  await vi.advanceTimersByTimeAsync(300)
  actor.send({ type: 'UNDO' })
  await vi.advanceTimersByTimeAsync(399)
  expect(save).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(save).toHaveBeenCalledWith(board.file, board.document, 'initial')
  actor.send({ type: 'REDO' })
  actor.send({ type: 'FLUSH' })
  expect(save).toHaveBeenCalledTimes(1)
  finish('second')
  await vi.advanceTimersByTimeAsync(0)
  expect(save).toHaveBeenLastCalledWith(board.file, { ...board.document, elements }, 'second')
  actor.send({ type: 'UNDO' })
  actor.send({ type: 'FLUSH' })
  expect(save).toHaveBeenLastCalledWith(board.file, board.document, 'last')
  actor.stop()
})
it.each(['waiting', 'saving'] as const)('reconciles the latest external revision received while %s when the save completes', async (storage) => {
  vi.useFakeTimers()
  const actor = start(async () => 'saved')
  const external = { ...board, revision: 'external', document: blankDesignBoard(600, 400) }
  actor.send({ type: 'COMMIT', elements })
  if (storage === 'saving') actor.send({ type: 'FLUSH' })
  expect(actor.getSnapshot().matches({ storage })).toBe(true)
  actor.send({ type: 'EXTERNAL', board: { ...board, revision: 'earlier' } })
  actor.send({ type: 'EXTERNAL', board: external })
  expect(actor.getSnapshot().context.board.document.elements).toEqual(elements)
  actor.send({ type: 'FLUSH' })
  await vi.advanceTimersByTimeAsync(0)
  expect(actor.getSnapshot().matches({ storage: 'clean' })).toBe(true)
  expect(actor.getSnapshot().context).toMatchObject({ board: external, pendingExternal: undefined, past: [], future: [] })
  actor.stop()
})

it('preserves history for a save echo and drops queued revisions superseded by local edits', async () => {
  vi.useFakeTimers()
  const actor = start(async () => 'saved')
  actor.send({ type: 'COMMIT', elements })
  actor.send({ type: 'FLUSH' })
  actor.send({ type: 'EXTERNAL', board: { ...board, revision: 'saved', document: { ...board.document, elements } } })
  await vi.advanceTimersByTimeAsync(0)
  expect(actor.getSnapshot().context).toMatchObject({ past: [board.document], pendingExternal: undefined })
  actor.send({ type: 'UNDO' })
  actor.send({ type: 'FLUSH' })
  actor.send({ type: 'EXTERNAL', board: { ...board, revision: 'other' } })
  actor.send({ type: 'REDO' })
  expect(actor.getSnapshot().context.pendingExternal).toBeUndefined()
  await vi.advanceTimersByTimeAsync(0)
  expect(actor.getSnapshot().context.board.document.elements).toEqual(elements)
  actor.stop()
})

it.each(['first', 'external'])('carries only a distinct revision across serialized saves (%s)', async (revision) => {
  vi.useFakeTimers()
  const save = vi.fn(async () => 'second').mockResolvedValueOnce('first')
  const actor = start(save)
  actor.send({ type: 'COMMIT', elements })
  actor.send({ type: 'FLUSH' })
  actor.send({ type: 'UNDO' })
  actor.send({ type: 'EXTERNAL', board: { ...board, revision, document: { ...board.document, elements } } })
  await vi.advanceTimersByTimeAsync(0)
  expect(save).toHaveBeenLastCalledWith(board.file, board.document, 'first')
  expect(actor.getSnapshot().context.board.revision).toBe(revision === 'first' ? 'second' : 'external')
  expect(actor.getSnapshot().context.pendingExternal).toBeUndefined()
  actor.stop()
})

it('protects unsaved changes during external refresh and reports conflicts until explicit reload', async () => {
  vi.useFakeTimers()
  const actor = start(async () => {
    throw Error('Conflict')
  })
  const external = { ...board, revision: 'external' }
  actor.send({ type: 'COMMIT', elements })
  actor.send({ type: 'EXTERNAL', board: external })
  await vi.advanceTimersByTimeAsync(400)
  expect(actor.getSnapshot().context.error).toContain('Conflict')
  expect(actor.getSnapshot().context.board.document.elements).toEqual(elements)
  actor.send({ type: 'RELOAD', board: external })
  expect(actor.getSnapshot().context.board).toEqual(external)
  actor.send({ type: 'EXTERNAL', board })
  expect(actor.getSnapshot().context.board).toEqual(board)
  actor.stop()
})

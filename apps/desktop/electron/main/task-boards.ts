import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { BoardFilter, BoardItem, BoardPost, BoardScope, BoardUpdate, TaskBoard } from 'apex-core/types/api'

const boardFields = 'id, name, scope, scope_key AS scopeKey, created_at AS createdAt, updated_at AS updatedAt'
const itemFields = `id, board_id AS boardId, kind, title, body, status, claimed_by_runtime AS claimedByRuntime,
  claimed_by_role AS claimedByRole, created_by AS createdBy, created_at AS createdAt, updated_at AS updatedAt`

export class BoardError extends Error {}

export class TaskBoards {
  private readonly db: DatabaseSync
  private readonly listeners = new Set<() => void>()

  constructor(path: string) {
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS boards (
        id TEXT PRIMARY KEY, name TEXT NOT NULL,
        scope TEXT NOT NULL CHECK(scope IN ('session','project','global')), scope_key TEXT NOT NULL,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(scope, scope_key, name)
      );
      CREATE TABLE IF NOT EXISTS board_items (
        id TEXT PRIMARY KEY, board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK(kind IN ('task','note')), title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL CHECK(status IN ('open','claimed','done','blocked')),
        claimed_by_runtime TEXT, claimed_by_role TEXT, created_by TEXT NOT NULL DEFAULT 'user',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS items_by_board ON board_items(board_id);
      CREATE INDEX IF NOT EXISTS active_claims ON board_items(claimed_by_runtime) WHERE status = 'claimed';
    `)
  }

  close() {
    this.listeners.clear()
    this.db.close()
  }

  onChanged(listener: () => void) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  // Hold the write lock across capacity checks and readback, and notify only after commit.
  private write<T>(apply: (now: string, changed: (boardId: string) => void) => T): T {
    const ids = new Set<string>()
    this.db.exec('BEGIN IMMEDIATE')
    const now = new Date().toISOString()
    let result: T
    try {
      result = apply(now, (id) => ids.add(id))
      for (const id of ids) this.db.prepare('UPDATE boards SET updated_at = ? WHERE id = ?').run(now, id)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    if (ids.size) {
      for (const listener of this.listeners) {
        try {
          listener()
        } catch (error) {
          // A renderer may disappear during notification. The write already succeeded.
          console.warn('Failed to notify board listener', error)
        }
      }
    }
    return result
  }

  ensureBoard(scope: BoardScope, scopeKey: string, name = 'default') {
    name = name.trim().toLowerCase()
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(name)) throw new BoardError('Invalid board name')
    if (!scopeKey.trim() || scopeKey.includes('\0')) throw new BoardError('Invalid board scope key')
    return this.write((now, changed) => {
      const existing = this.db.prepare(`SELECT ${boardFields} FROM boards WHERE scope=? AND scope_key=? AND name=?`).get(scope, scopeKey, name) as unknown as TaskBoard | undefined
      if (existing) return existing
      const scopeCount = (this.db.prepare('SELECT COUNT(*) AS count FROM boards WHERE scope=? AND scope_key=?').get(scope, scopeKey) as { count: number }).count
      if (scopeCount >= 64) throw new BoardError('Scope board limit reached (64)')
      const totalCount = (this.db.prepare('SELECT COUNT(*) AS count FROM boards').get() as { count: number }).count
      if (totalCount >= 256) throw new BoardError('Global board limit reached (256)')
      const id = randomUUID()
      const inserted = this.db
        .prepare(`INSERT INTO boards (id,name,scope,scope_key,created_at,updated_at)
        VALUES (?,?,?,?,?,?) ON CONFLICT(scope,scope_key,name) DO NOTHING`)
        .run(id, name, scope, scopeKey, now, now)
      if (inserted.changes) changed(id)
      return this.db.prepare(`SELECT ${boardFields} FROM boards WHERE scope=? AND scope_key=? AND name=?`).get(scope, scopeKey, name) as unknown as TaskBoard
    })
  }

  listBoards({ scope, scopeKey }: BoardFilter = {}) {
    return this.db
      .prepare(`SELECT ${boardFields} FROM boards WHERE (? IS NULL OR scope=?) AND (? IS NULL OR scope_key=?) ORDER BY name,id`)
      .all(scope ?? null, scope ?? null, scopeKey ?? null, scopeKey ?? null) as unknown as TaskBoard[]
  }

  getBoard(id: string) {
    const board = this.db.prepare(`SELECT ${boardFields} FROM boards WHERE id=?`).get(id) as unknown as TaskBoard | undefined
    if (!board) throw new BoardError('Unknown board')
    const items = this.db.prepare(`SELECT ${itemFields} FROM board_items WHERE board_id=? ORDER BY rowid`).all(id) as unknown as BoardItem[]
    return { board, items }
  }

  boardForItem(itemId: string) {
    const row = this.db.prepare(`SELECT ${boardFields} FROM boards WHERE id=(SELECT board_id FROM board_items WHERE id=?)`).get(itemId)
    if (!row) throw new BoardError('Unknown board item')
    return row as unknown as TaskBoard
  }

  private item(id: string) {
    const row = this.db.prepare(`SELECT ${itemFields} FROM board_items WHERE id=?`).get(id)
    if (!row) throw new BoardError('Unknown board item')
    return row as unknown as BoardItem
  }

  postItem({ boardId, kind, title, body = '', createdBy = 'user' }: BoardPost & { createdBy?: string }) {
    if (!title.trim() || title.length > 240 || title.includes('\0')) throw new BoardError('Title must be 1–240 characters')
    if (body.length > 8000 || body.includes('\0')) throw new BoardError('Invalid body (maximum 8000 characters)')
    return this.write((now, changed) => {
      const id = randomUUID()
      const result = this.db
        .prepare(`INSERT INTO board_items (id,board_id,kind,title,body,status,created_by,created_at,updated_at)
        SELECT ?,?,?,?,?,'open',?,?,? WHERE (SELECT count(*) FROM board_items WHERE board_id=?) < 500`)
        .run(id, boardId, kind, title.trim(), body, createdBy, now, now, boardId)
      if (!result.changes) throw new BoardError('Board has reached 500 items')
      changed(boardId)
      return this.item(id)
    })
  }

  claimTask({ itemId, runtimeId, role }: { itemId: string; runtimeId: string; role?: string }) {
    if (!runtimeId.trim()) throw new BoardError('Missing runtime')
    return this.write((now, changed) => {
      const result = this.db
        .prepare(`UPDATE board_items SET status = 'claimed', claimed_by_runtime = ?, claimed_by_role = ?, updated_at = ?
        WHERE id = ? AND kind = 'task' AND status = 'open'`)
        .run(runtimeId, role ?? null, now, itemId)
      const item = this.item(itemId)
      if (result.changes) changed(item.boardId)
      return { claimed: Boolean(result.changes), item }
    })
  }

  updateItemStatus(input: BoardUpdate & { runtimeId?: string }) {
    return this.transition(input, false)
  }

  releaseTask(input: { itemId: string; runtimeId?: string }) {
    return this.transition({ ...input, status: 'open' }, true)
  }

  private transition({ itemId, status, body, runtimeId }: BoardUpdate & { runtimeId?: string }, release: boolean) {
    if (body !== undefined && (body.length > 8000 || body.includes('\0'))) throw new BoardError('Invalid body (maximum 8000 characters)')
    return this.write((now, changed) => {
      const item = this.item(itemId)
      if (item.kind !== 'task' || (release && item.status !== 'claimed')) throw new BoardError('Invalid task state')
      if (runtimeId !== undefined && item.status === 'claimed' && runtimeId !== item.claimedByRuntime) throw new BoardError('Task claimed by another runtime')
      this.db
        .prepare(`UPDATE board_items SET status=?, body=?, updated_at=?, claimed_by_runtime=?, claimed_by_role=? WHERE id=?`)
        .run(status, body ?? item.body, now, status === 'blocked' ? item.claimedByRuntime : null, status === 'blocked' ? item.claimedByRole : null, itemId)
      changed(item.boardId)
      return this.item(itemId)
    })
  }

  removeItem(itemId: string) {
    this.write((_, changed) => {
      const row = this.db.prepare('DELETE FROM board_items WHERE id=? RETURNING board_id').get(itemId)
      if (row) changed(String(row.board_id))
    })
  }

  releaseClaimsForRuntime(runtimeId: string) {
    return this.releaseClaims(runtimeId)
  }

  releaseAllStaleClaims() {
    return this.releaseClaims(null)
  }

  private releaseClaims(runtimeId: string | null) {
    return this.write((now, changed) => {
      const rows = this.db
        .prepare(`UPDATE board_items SET status='open',claimed_by_runtime=NULL,claimed_by_role=NULL,updated_at=?
        WHERE status='claimed' AND (? IS NULL OR claimed_by_runtime=?) RETURNING board_id`)
        .all(now, runtimeId, runtimeId)
      for (const row of rows) changed(String(row.board_id))
      return rows.length
    })
  }
}

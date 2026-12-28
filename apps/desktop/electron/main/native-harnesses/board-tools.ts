import { AsyncLocalStorage } from 'node:async_hooks'
import * as S from 'effect/Schema'
import type { BoardScope, BoardSnapshot } from 'apex-core/types/api'
import type { TaskBoards } from '../task-boards'
import type { NativeMcpTenant, tool } from './mcp-bridge'
import { NativeToolError } from './orchestration'

// Carry the delegating tenant through concurrent asynchronous worktree launches.
export type BoardParent = { sessionKey: string; cwd: string; role?: string }
export const delegatingBoard = new AsyncLocalStorage<BoardParent>()

const location = {
  scope: S.optional(S.Literals(['session', 'project', 'global'])),
  name: S.optional(S.NonEmptyString.check(S.isMaxLength(40))),
}
const body = S.optional(S.String.check(S.isMaxLength(8000)))
const itemId = S.NonEmptyString.check(S.isMaxLength(128))
const action = { readOnlyHint: false, destructiveHint: false, openWorldHint: false }

export function boardTools(boards: TaskBoards, tenant: NativeMcpTenant, define: typeof tool, maxText: number) {
  function key(scope: BoardScope) {
    if (scope === 'global') return 'global'
    if (scope === 'project') return tenant.boardParent?.cwd ?? tenant.cwd
    return tenant.boardParent?.sessionKey ?? tenant.threadFile ?? tenant.sessionKey
  }
  function runtime(id?: string) {
    if (!tenant.runtimeId) throw new NativeToolError('Runtime is not ready yet.')
    if (id) {
      const board = boards.boardForItem(id)
      if (board.scopeKey !== key(board.scope)) throw new NativeToolError('Unknown board item')
    }
    return tenant.runtimeId
  }
  return [
    define(
      'apex_board_list',
      'List session, project and global boards. Filter by scope or name. Pass nextOffset as offset to continue.',
      S.Struct({
        ...location,
        offset: S.optional(S.Int.check(S.isGreaterThanOrEqualTo(0))),
      }),
      ({ scope, name, offset = 0 }) => {
        const scopes: BoardScope[] = scope ? [scope] : ['session', 'project', 'global']
        const page: BoardSnapshot[] = []
        let index = 0
        let remaining = maxText - 64
        for (const current of scopes) {
          const scopeKey = key(current)
          if (!scopeKey) continue
          for (const board of boards.listBoards({ scope: current, scopeKey })) {
            if (name && board.name !== name.trim().toLowerCase()) continue
            const { items } = boards.getBoard(board.id)
            // Empty boards use one position so even an all-empty page can advance.
            const span = Math.max(1, items.length)
            if (index + span <= offset) {
              index += span
              continue
            }
            const entry: BoardSnapshot = { board, items: [] }
            remaining -= JSON.stringify(entry).length + 1
            for (let i = Math.max(0, offset - index); i < span; i++) {
              const item = items[i]
              if (item) remaining -= JSON.stringify(item).length + 1
              if (remaining < 0 && page.length) return { boards: page, nextOffset: index + i }
              if (!entry.items.length) page.push(entry)
              if (item) entry.items.push(item)
            }
            index += span
          }
        }
        return { boards: page }
      },
    ),
    define(
      'apex_board_post',
      'Post a task or note. Defaults to the shared session board named default.',
      S.Struct({ ...location, kind: S.Literals(['task', 'note']), title: S.NonEmptyString.check(S.isMaxLength(240)), body }),
      ({ scope = 'session', name, ...input }) => {
        const createdBy = runtime()
        const scopeKey = key(scope)
        if (!scopeKey) throw new NativeToolError('Session is not ready yet.')
        const board = boards.ensureBoard(scope, scopeKey, name)
        return boards.postItem({ ...input, boardId: board.id, createdBy })
      },
      action,
    ),
    define(
      'apex_board_claim',
      'Claim an open task atomically. Only start work if claimed is true.',
      S.Struct({ itemId, role: S.optional(S.NonEmptyString.check(S.isMaxLength(120))) }),
      ({ itemId, role }) => boards.claimTask({ itemId, runtimeId: runtime(itemId), role: tenant.boardParent?.role ?? tenant.role ?? role ?? tenant.engine }),
      action,
    ),
    define(
      'apex_board_update',
      'Mark a task done, blocked or open and optionally replace its body.',
      S.Struct({ itemId, status: S.Literals(['done', 'blocked', 'open']), body }),
      (input) => boards.updateItemStatus({ ...input, runtimeId: runtime(input.itemId) }),
      action,
    ),
    define('apex_board_release', 'Release your claimed task back to open.', S.Struct({ itemId }), ({ itemId }) => boards.releaseTask({ itemId, runtimeId: runtime(itemId) }), action),
  ]
}

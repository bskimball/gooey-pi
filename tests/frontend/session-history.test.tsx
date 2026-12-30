// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  canSessionHistoryGoBack,
  canSessionHistoryGoForward,
  initialSessionHistory,
  reduceSessionHistory,
  useSessionHistory,
  type SessionHistoryControls,
} from '../../apps/desktop/src/hooks/sessionHistoryMachine'
import { appShortcutForKey } from '../../apps/desktop/src/lib/app-shortcuts'
import type { SessionRecord } from '../../apps/desktop/src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function makeSession(id: string, archived = false): SessionRecord {
  return {
    id,
    harness: 'pi',
    filePath: `/tmp/${id}.jsonl`,
    projectPath: '/repo',
    title: `Session ${id}`,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    status: 'idle',
    depth: 0,
    archived,
  }
}

describe('sessionHistoryMachine', () => {
  it('tracks visits, supports back/forward traversal, and truncates forward stack on new visit', () => {
    let state = initialSessionHistory
    state = reduceSessionHistory(state, { type: 'VISIT', sessionId: 'a' })
    state = reduceSessionHistory(state, { type: 'VISIT', sessionId: 'b' })
    state = reduceSessionHistory(state, { type: 'VISIT', sessionId: 'c' })

    expect(state.context).toEqual({ entries: ['a', 'b', 'c'], index: 2 })
    expect(canSessionHistoryGoBack(state.context)).toBe(true)
    expect(canSessionHistoryGoForward(state.context)).toBe(false)

    state = reduceSessionHistory(state, { type: 'GO_BACK' })
    expect(state.context).toEqual({ entries: ['a', 'b', 'c'], index: 1 })
    expect(canSessionHistoryGoForward(state.context)).toBe(true)

    state = reduceSessionHistory(state, { type: 'GO_BACK' })
    expect(state.context.index).toBe(0)
    expect(canSessionHistoryGoBack(state.context)).toBe(false)

    state = reduceSessionHistory(state, { type: 'GO_FORWARD' })
    expect(state.context.index).toBe(1)

    // Visiting a new session while mid-history drops 'c'.
    state = reduceSessionHistory(state, { type: 'VISIT', sessionId: 'd' })
    expect(state.context).toEqual({ entries: ['a', 'b', 'd'], index: 2 })
    expect(canSessionHistoryGoForward(state.context)).toBe(false)
  })

  it('prunes archived/removed sessions and collapses adjacent duplicates cleanly', () => {
    let state = initialSessionHistory
    for (const id of ['a', 'b', 'a', 'c']) {
      state = reduceSessionHistory(state, { type: 'VISIT', sessionId: id })
    }
    state = reduceSessionHistory(state, { type: 'PRUNE', validIds: new Set(['a', 'c']) })
    expect(state.context).toEqual({ entries: ['a', 'c'], index: 1 })
  })
})

describe('appShortcutForKey back/forward navigation', () => {
  it('maps Cmd+[/] on macOS and Alt+Left/Right on Windows/Linux without breaking macOS Option+Arrow', () => {
    expect(
      appShortcutForKey({ key: '[', metaKey: true, ctrlKey: false, shiftKey: false }, false, 'session', 'darwin'),
    ).toBe('navigate-back')
    expect(
      appShortcutForKey({ key: ']', metaKey: true, ctrlKey: false, shiftKey: false }, false, 'session', 'darwin'),
    ).toBe('navigate-forward')
    expect(
      appShortcutForKey({ key: 'ArrowLeft', metaKey: false, ctrlKey: false, shiftKey: false, altKey: true }, false, 'session', 'darwin'),
    ).toBeNull()

    expect(
      appShortcutForKey({ key: 'ArrowLeft', metaKey: false, ctrlKey: false, shiftKey: false, altKey: true }, false, 'session', 'win32'),
    ).toBe('navigate-back')
    expect(
      appShortcutForKey({ key: 'ArrowRight', metaKey: false, ctrlKey: false, shiftKey: false, altKey: true }, false, 'session', 'linux'),
    ).toBe('navigate-forward')
  })
})

describe('useSessionHistory hook', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.restoreAllMocks()
  })

  it('preserves forward stack across Back/Forward traversal and handles mouse side buttons 3/4', async () => {
    const sessions = [makeSession('a'), makeSession('b'), makeSession('c')]
    let api!: SessionHistoryControls
    let activeId = 'a'
    const onSelect = vi.fn((session: SessionRecord) => {
      activeId = session.id
    })

    function Probe({ id }: { id: string }) {
      api = useSessionHistory({ activeSessionId: id, sessions, onSelectSession: onSelect })
      return null
    }

    await act(async () => root.render(<Probe id="a" />))
    await act(async () => root.render(<Probe id="b" />))
    await act(async () => root.render(<Probe id="c" />))

    expect(api.canGoBack).toBe(true)
    expect(api.canGoForward).toBe(false)
    expect(api.backEntries.map((entry) => entry.session.id)).toEqual(['b', 'a'])

    // Mouse Back button (button 3) navigates to 'b' and keeps 'c' in forward history.
    await act(async () => {
      window.dispatchEvent(new MouseEvent('mouseup', { button: 3, bubbles: true, cancelable: true }))
    })
    expect(onSelect).toHaveBeenLastCalledWith(sessions[1])
    await act(async () => root.render(<Probe id={activeId} />))
    expect(api.canGoBack).toBe(true)
    expect(api.canGoForward).toBe(true)
    expect(api.forwardEntries.map((entry) => entry.session.id)).toEqual(['c'])

    // Mouse Forward button (button 4) returns to 'c'.
    await act(async () => {
      window.dispatchEvent(new MouseEvent('mouseup', { button: 4, bubbles: true, cancelable: true }))
    })
    expect(onSelect).toHaveBeenLastCalledWith(sessions[2])
    await act(async () => root.render(<Probe id={activeId} />))
    expect(api.canGoForward).toBe(false)
  })
})

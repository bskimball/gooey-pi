// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ActivityCoordinator } from '../../apps/desktop/src/components/activity/ActivityCoordinator'
import { SpacesPage } from '../../apps/desktop/src/components/activity/SpacesPage'
import { WatchStrip } from '../../apps/desktop/src/components/activity/WatchStrip'
import { Sidebar, areSidebarPropsEqual, type SidebarProps } from '../../apps/desktop/src/components/Sidebar'
import { useCoordinatorAlerts, type CoordinatorAlertsState } from '../../apps/desktop/src/hooks/useCoordinatorAlerts'
import type { ToastInput } from '../../apps/desktop/src/hooks/useToast'
import { I18nProvider } from '../../apps/desktop/src/lib/i18n'
import { appendSessionRouting } from '../../apps/desktop/src/lib/session-mentions'
import type {
  ApexApi,
  ApexEventEnvelope,
  CoordinatorAlertEvent,
  CoordinatorOpenAlertPayload,
  ProjectRecord,
  SessionRecord,
  SessionWatchRecord,
  SpaceRecord,
  WorkspaceView,
} from '../../apps/desktop/src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const baseProject: ProjectRecord = {
  id: 'p1',
  harness: 'pi',
  name: 'Alpha',
  path: '/alpha',
  folders: ['/alpha'],
  primaryFolder: '/alpha',
  pinned: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  lastOpenedAt: '2026-01-01T00:00:00.000Z',
  sessionCount: 2,
}

const makeSession = (overrides: Partial<SessionRecord>): SessionRecord => ({
  id: 's1',
  harness: 'pi',
  filePath: '/sessions/s1.jsonl',
  projectPath: '/alpha',
  title: 'Build API',
  status: 'idle',
  depth: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  ...overrides,
})

const makeWatch = (overrides: Partial<SessionWatchRecord>): SessionWatchRecord => ({
  id: 'w1',
  scopeId: 'global',
  coordinatorSessionPath: '/coord/global.jsonl',
  targetSessionId: 's1',
  targetSessionPath: '/sessions/s1.jsonl',
  targetTitle: 'Build API',
  projectName: 'Alpha',
  events: ['waiting_for_user', 'completed', 'failed'],
  persistent: false,
  state: 'watching',
  lastStatus: 'running',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: new Date().toISOString(),
  ...overrides,
})

afterEach(() => {
  vi.useRealTimers()
  window.localStorage.clear()
})

describe('WatchStrip', () => {
  it('hides when empty, renders inline pills with actions, overflows past 4, and expires resolved pills', async () => {
    vi.useFakeTimers()
    const now = new Date('2026-04-01T12:00:00.000Z')
    vi.setSystemTime(now)

    const onOpenSession = vi.fn()
    const onUnwatch = vi.fn()
    const onUnwatchAll = vi.fn()
    const sessions = [
      makeSession({ id: 's1', title: 'Build API', status: 'running' }),
      makeSession({ id: 's2', title: 'Fix Auth', status: 'waiting' }),
      makeSession({ id: 's3', title: 'Deploy', status: 'failed' }),
      makeSession({ id: 's4', title: 'Docs', status: 'complete' }),
      makeSession({ id: 's5', title: 'Refactor', status: 'running' }),
    ]

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      await act(async () =>
        root.render(
          <WatchStrip
            watches={[]}
            sessions={sessions}
            onOpenSession={onOpenSession}
            onUnwatch={onUnwatch}
            onUnwatchAll={onUnwatchAll}
          />,
        ),
      )
      expect(container.querySelector('.watch-strip')).toBeNull()

      const fiveWatches: SessionWatchRecord[] = [
        makeWatch({ id: 'w1', targetSessionId: 's1', targetTitle: 'Build API', lastStatus: 'running' }),
        makeWatch({ id: 'w2', targetSessionId: 's2', targetTitle: 'Fix Auth', lastStatus: 'waiting', lastEventKind: 'waiting_for_user' }),
        makeWatch({ id: 'w3', targetSessionId: 's3', targetTitle: 'Deploy', lastStatus: 'failed', lastEventKind: 'failed' }),
        makeWatch({ id: 'w4', targetSessionId: 's4', targetTitle: 'Docs', state: 'resolved', lastStatus: 'complete', lastEventKind: 'completed', updatedAt: now.toISOString() }),
        makeWatch({ id: 'w5', targetSessionId: 's5', targetTitle: 'Refactor', lastStatus: 'running' }),
      ]

      await act(async () =>
        root.render(
          <WatchStrip
            watches={fiveWatches}
            sessions={sessions}
            onOpenSession={onOpenSession}
            onUnwatch={onUnwatch}
            onUnwatchAll={onUnwatchAll}
          />,
        ),
      )

      expect(container.querySelector('.watch-strip')).not.toBeNull()
      expect(container.querySelectorAll('[data-watch-id]').length).toBe(4)
      expect(container.querySelector('[data-watch-id="w1"]')?.getAttribute('data-watch-kind')).toBe('running')
      expect(container.querySelector('[data-watch-id="w2"]')?.getAttribute('data-watch-kind')).toBe('waiting')
      expect(container.querySelector('[data-watch-id="w3"]')?.getAttribute('data-watch-kind')).toBe('failed')
      expect(container.querySelector('[data-watch-id="w4"]')?.getAttribute('data-watch-kind')).toBe('resolved')

      const openFirst = container.querySelector<HTMLButtonElement>('button[aria-label^="Open Build API"]')!
      await act(async () => openFirst.click())
      expect(onOpenSession).toHaveBeenCalledWith('s1')

      const unwatchSecond = container.querySelector<HTMLButtonElement>('button[aria-label="Unwatch Fix Auth"]')!
      await act(async () => unwatchSecond.click())
      expect(onUnwatch).toHaveBeenCalledWith('s2')

      const overflowBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('+1 watching'))!
      expect(overflowBtn).toBeDefined()
      await act(async () => overflowBtn.click())
      expect(container.querySelector('[role="dialog"]')?.textContent).toContain('Refactor')

      const unwatchAllBtn = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Unwatch all')!
      expect(unwatchAllBtn).toBeDefined()
      await act(async () => unwatchAllBtn.click())
      expect(onUnwatchAll).toHaveBeenCalledTimes(1)

      // Advance past the resolved hold window (5s) -> resolved pill disappears and overflow shifts inline.
      await act(async () => {
        vi.advanceTimersByTime(5_100)
      })
      expect(container.querySelector('[data-watch-id="w4"]')).toBeNull()
      expect(container.querySelector('[data-watch-id="w5"]')).not.toBeNull()
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
  })
})

describe('ActivityCoordinator operational starter chips and session links', () => {
  it('renders live operational starter chips from sessions and sends prompt on click', async () => {
    const command = vi.fn().mockResolvedValue({ success: true })
    const bridge = {
      agent: { onEvent: () => () => {}, command },
      providers: { catalog: vi.fn().mockResolvedValue({ providers: [], models: [] }) },
      coordinator: {
        open: vi.fn(async () => ({
          attachmentId: 'chief-1',
          eventSequence: 0,
          session: { id: 'chief-s', projectPath: '/alpha' },
          runtime: { runtimeId: 'chief-r', cwd: '/alpha' },
          messages: [],
          pendingDialogs: [],
        })),
        close: vi.fn().mockResolvedValue(true),
      },
    } as unknown as ApexApi

    const sessions = [
      makeSession({ id: 's1', title: 'Worker 1', status: 'running' }),
      makeSession({ id: 's2', title: 'Worker 2', status: 'waiting' }),
      makeSession({ id: 'archived', title: 'Worker archived', archived: true, status: 'running' }),
    ]

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      await act(async () =>
        root.render(<ActivityCoordinator bridge={bridge} sessions={sessions} embedded />),
      )

      expect(bridge.providers.catalog).toHaveBeenCalledWith(false, 'pi')
      expect(bridge.coordinator.open).toHaveBeenCalledWith(undefined, expect.any(Function), expect.objectContaining({ harness: 'pi' }))
      expect(container.querySelector('[aria-label="Native engine and permissions"]')).toBeNull()
      expect(container.querySelector('textarea')?.placeholder).toContain('@ files  / commands  $ skills')
      const chips = [...container.querySelectorAll('[aria-label="Suggested actions"] button')].map((b) => b.textContent?.trim())
      expect(chips).toEqual([
        'Brief me on active threads (2)',
        'Watch running sessions and alert me',
        'Check recent threads for loose ends',
      ])

      const watchChip = [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Watch running sessions and alert me')!
      await act(async () => watchChip.click())
      expect(command).toHaveBeenCalledWith(
        'chief-r',
        expect.objectContaining({ message: 'Watch running sessions and alert me' }),
      )

      const input = container.querySelector('textarea')!
      const draft = async (text: string) => act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await draft('@Worker')
      const options = [...container.querySelectorAll('[role="option"]')].map((option) => option.textContent).join(' ')
      expect(options).toContain('Worker 1')
      expect(options).not.toContain('Worker archived')
      await draft('Compare @Worker archived with @Worker 1.')
      await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Send message"]')!.click())
      const message = command.mock.calls.at(-1)?.[1].message
      expect(message).toContain('pi session UUID s1.')
      expect(message).not.toContain('pi session UUID archived.')
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
  })

  it('opens Pi and Native transcript references with the target harness from SpacesPage', async () => {
    const onOpenSessionReference = vi.fn()
    const bridge = {
      spaces: { list: vi.fn().mockResolvedValue([]) },
      agent: { onEvent: () => () => {}, command: vi.fn().mockResolvedValue({ success: true }) },
      providers: { catalog: vi.fn().mockResolvedValue({ providers: [], models: [] }) },
      coordinator: {
        open: vi.fn(async () => ({
          attachmentId: 'chief-ref',
          eventSequence: 0,
          session: { id: 'chief-s-ref', projectPath: '/alpha' },
          runtime: { runtimeId: 'chief-r-ref', cwd: '/alpha' },
          messages: [
            {
              id: 'm1',
              role: 'user',
              timestamp: '2026-01-01T00:00:00.000Z',
              parts: [
                {
                  type: 'text',
                  text: appendSessionRouting('Check @Build API and @Review', [
                    makeSession({ id: 's1', title: 'Build API' }),
                    makeSession({ id: 'native://codex/reviewer', harness: 'native', title: 'Review' }),
                  ]),
                },
              ],
            },
          ],
          pendingDialogs: [],
        })),
        close: vi.fn().mockResolvedValue(true),
      },
    } as unknown as ApexApi

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      await act(async () =>
        root.render(
          <SpacesPage
            bridge={bridge}
            sessions={[]}
            projects={[baseProject]}
            onOpenSessionReference={onOpenSessionReference}
          />,
        ),
      )

      const refButton = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('@Build API'))
      expect(refButton).toBeDefined()
      await act(async () => refButton?.click())
      expect(onOpenSessionReference).toHaveBeenCalledWith('s1', 'pi')
      const nativeButton = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('@Review'))
      await act(async () => nativeButton?.click())
      expect(onOpenSessionReference).toHaveBeenCalledWith('native://codex/reviewer', 'native')
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
  })

  it('renders consecutive Chief of Staff messages in separate chat bubbles with tool calls chronologically between them', async () => {
    const bridge = {
      agent: { onEvent: () => () => {}, command: vi.fn().mockResolvedValue({ success: true }) },
      providers: { catalog: vi.fn().mockResolvedValue({ providers: [], models: [] }) },
      coordinator: {
        open: vi.fn(async () => ({
          attachmentId: 'chief-bubbles',
          eventSequence: 0,
          session: { id: 'chief-s-bubbles', projectPath: '/alpha' },
          runtime: { runtimeId: 'chief-r-bubbles', cwd: '/alpha' },
          messages: [
            { id: 'u1', role: 'user', timestamp: '2026-01-01T00:00:00.000Z', parts: [{ type: 'text', text: 'Check threads and watch them' }] },
            {
              id: 'a1',
              role: 'assistant',
              timestamp: '2026-01-01T00:00:01.000Z',
              completedAt: '2026-01-01T00:00:05.000Z',
              parts: [
                { type: 'text', text: 'Checking active threads now.' },
                { type: 'thinking', text: 'I will check which sessions are running.' },
                { type: 'toolCall', id: 'c1', name: 'gooeypi_session_list', args: {} },
                { type: 'toolResult', toolCallId: 'c1', name: 'gooeypi_session_list', text: '[]' },
                { type: 'text', text: 'Found 2 running threads. Arming watches.' },
                { type: 'toolCall', id: 'c2', name: 'gooeypi_session_watch', args: { target_session_ids: ['s1'] } },
                { type: 'toolResult', toolCallId: 'c2', name: 'gooeypi_session_watch', text: 'ok' },
                { type: 'text', text: 'All set! I will alert you.' },
              ],
            },
          ],
          pendingDialogs: [],
        })),
        close: vi.fn().mockResolvedValue(true),
      },
    } as unknown as ApexApi

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      await act(async () => root.render(<ActivityCoordinator bridge={bridge} embedded />))

      const bubbles = [...container.querySelectorAll('.message--assistant .message__bubble')]
      expect(bubbles.map((bubble) => bubble.querySelector('.prose')?.textContent?.trim())).toEqual([
        'Checking active threads now.',
        'Found 2 running threads. Arming watches.',
        'All set! I will alert you.',
      ])

      const workGroups = [...container.querySelectorAll('.message--assistant .work-group')]
      expect(workGroups).toHaveLength(2)
      for (const bubble of bubbles) {
        expect(bubble.querySelector('.chat-chief-mark')).not.toBeNull()
        expect(bubble.nextElementSibling?.querySelector('strong')?.textContent).toBe('Chief of Staff')
        expect(bubble.nextElementSibling?.querySelector('[aria-label="Copy assistant message"]')).not.toBeNull()
      }
      expect(container.querySelector('.turn-receipt')).not.toBeNull()
      expect(container.querySelectorAll('[aria-label="Copy assistant message"]')).toHaveLength(3)
      await act(async () => workGroups[0].querySelector<HTMLButtonElement>('.work-group__summary')!.click())
      expect(workGroups[0].querySelector('.work-timeline .activity-line--reasoning')).not.toBeNull()
      expect(workGroups[0].querySelector('.work-timeline .activity-line--tool')).not.toBeNull()
      expect(container.querySelector('.message__bubble .work-timeline')).toBeNull()
      // Tool work rows must sit outside bubbles, chronologically between them.
      for (const group of workGroups) expect(group.closest('.message__bubble')).toBeNull()

      const orderedNodes = [...container.querySelectorAll('.message--assistant .message__bubble, .message--assistant .work-group')]
      expect(orderedNodes.map((node) => (node.classList.contains('message__bubble') ? 'bubble' : 'work'))).toEqual([
        'bubble',
        'work',
        'bubble',
        'work',
        'bubble',
      ])
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
  })

  it('opens a new chat bubble for consecutive live Chief of Staff turns and reloaded back-to-back messages', async () => {
    let listener: ((envelope: ApexEventEnvelope) => void) | null = null
    let seq = 0
    const emit = (event: Record<string, unknown>) => {
      listener?.({ runtimeId: 'chief-r-live', event, sequence: ++seq })
    }
    const bridge = {
      agent: {
        onEvent: (cb: (envelope: ApexEventEnvelope) => void) => {
          listener = cb
          return () => {
            listener = null
          }
        },
        command: vi.fn().mockResolvedValue({ success: true }),
      },
      providers: { catalog: vi.fn().mockResolvedValue({ providers: [], models: [] }) },
      coordinator: {
        open: vi.fn(async () => ({
          attachmentId: 'chief-live',
          eventSequence: 0,
          session: { id: 'chief-s-live', projectPath: '/alpha' },
          runtime: { runtimeId: 'chief-r-live', cwd: '/alpha' },
          messages: [
            { id: 'u1', role: 'user', timestamp: '2026-01-01T00:00:00.000Z', parts: [{ type: 'text', text: 'Keep me posted' }] },
            {
              id: 'a-reloaded',
              role: 'assistant',
              timestamp: '2026-01-01T00:00:01.000Z',
              completedAt: '2026-01-01T00:00:02.000Z',
              parts: [
                { type: 'text', text: 'First saved reply.' },
                { type: 'text', text: 'Second saved reply.' },
              ],
            },
          ],
          pendingDialogs: [],
        })),
        close: vi.fn().mockResolvedValue(true),
      },
    } as unknown as ApexApi

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      await act(async () => root.render(<ActivityCoordinator bridge={bridge} embedded />))

      expect([...container.querySelectorAll('.message--assistant .message__bubble .prose')].map((el) => el.textContent?.trim())).toEqual([
        'First saved reply.',
        'Second saved reply.',
      ])

      await act(async () => {
        emit({ type: 'agent_start' })
        emit({ type: 'message_start', message: { role: 'assistant' } })
        emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Live follow-up update.' } })
        emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop' } })
        emit({ type: 'agent_end' })
      })

      expect(container.querySelectorAll('.message--assistant')).toHaveLength(2)
      expect([...container.querySelectorAll('.message--assistant .message__bubble .prose')].map((el) => el.textContent?.trim())).toEqual([
        'First saved reply.',
        'Second saved reply.',
        'Live follow-up update.',
      ])
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
  })
})

describe('SpacesPage watched threads inspector and unread scope badges', () => {
  it('renders Watched threads in inspector, watches/unwatches threads, and displays unread scope badges', async () => {
    vi.useFakeTimers()
    const space: SpaceRecord = {
      id: 'space-1',
      name: 'Release',
      objective: 'Ship v2',
      projectId: 'p1',
      sessionIds: [],
      createdAt: '',
      updatedAt: '',
    }
    const sessions = [
      makeSession({ id: 's1', title: 'Build API', status: 'running' }),
      makeSession({ id: 's2', title: 'Wait for review', status: 'waiting' }),
      makeSession({ id: 's3', title: 'Idle notes', status: 'idle' }),
    ]
    let watchesState: SessionWatchRecord[] = [
      makeWatch({ id: 'w1', scopeId: 'space-1', targetSessionId: 's1', targetTitle: 'Build API', lastStatus: 'running' }),
      makeWatch({ id: 'w2', scopeId: 'space-1', targetSessionId: 'native://antigravity/remote', targetTitle: 'Remote thread' }),
    ]
    let watchListener: ((records: SessionWatchRecord[]) => void) | null = null
    const watchFn = vi.fn(async (input: { targetSessionIds: string[] }) => {
      const added = input.targetSessionIds.map((id) =>
        makeWatch({
          id: `w-${id}`,
          scopeId: 'space-1',
          targetSessionId: id,
          targetTitle: sessions.find((s) => s.id === id)?.title ?? id,
          lastStatus: 'waiting',
        }),
      )
      watchesState = [...watchesState, ...added]
      watchListener?.(watchesState)
      return added
    })
    const unwatchFn = vi.fn(async (input: { targetSessionIds?: string[] }) => {
      watchesState = watchesState.filter((w) => !input.targetSessionIds?.includes(w.targetSessionId))
      watchListener?.(watchesState)
      return true
    })
    const onOpenSession = vi.fn()
    const onOpenSessionReference = vi.fn()
    const bridge = {
      spaces: { list: vi.fn().mockResolvedValue([space]) },
      agent: { onEvent: () => () => {} },
      providers: { catalog: vi.fn().mockResolvedValue({ providers: [], models: [] }) },
      coordinator: {
        open: vi.fn(async () => ({
          attachmentId: 'att-1',
          eventSequence: 0,
          session: { id: 'coord-1', projectPath: '/alpha' },
          runtime: { runtimeId: 'rt-1', cwd: '/alpha' },
          messages: [],
          pendingDialogs: [],
        })),
        close: vi.fn().mockResolvedValue(true),
        watches: {
          list: vi.fn(async () => watchesState),
          watch: watchFn,
          unwatch: unwatchFn,
          onChanged: vi.fn((cb: (records: SessionWatchRecord[]) => void) => {
            watchListener = cb
            return () => {
              watchListener = null
            }
          }),
        },
      },
    } as unknown as ApexApi

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      await act(async () =>
        root.render(
          <SpacesPage
            bridge={bridge}
            sessions={sessions}
            projects={[baseProject]}
            onOpenSession={onOpenSession}
            onOpenSessionReference={onOpenSessionReference}
            unreadByScope={{ global: { count: 2, urgent: true } }}
            renderInspector={(content) => <aside aria-label="Space details">{content}</aside>}
          />,
        ),
      )

      // TanStack Query batches watch notifications on the next timer tick.
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      const aside = container.querySelector('aside')!
      // Unselected Global Chief shows unread count badge in inspector.
      expect(aside.querySelector('[aria-label="2 unread alerts"]')?.textContent).toBe('2')
      // Watched threads section lists active watch and WatchStrip shows pill.
      const watchedSection = aside.querySelector('section[aria-label="Watched threads"]')!
      expect(watchedSection.textContent).toContain('Build API')
      expect(container.querySelector('.watch-strip')?.textContent).toContain('Build API')

      // Open the "+ Watch active thread" picker -> waiting session comes before idle.
      const pickerToggle = [...watchedSection.querySelectorAll('button')].find((b) => b.textContent?.includes('Watch active thread'))!
      await act(async () => pickerToggle.click())
      const candidateButtons = [...watchedSection.querySelectorAll<HTMLButtonElement>('button[aria-label^="Watch "]')]
      expect(candidateButtons.map((b) => b.getAttribute('aria-label'))).toEqual(['Watch Wait for review', 'Watch Idle notes'])

      await act(async () => candidateButtons[0].click())
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(watchFn).toHaveBeenCalledWith(expect.objectContaining({ spaceId: 'space-1', targetSessionIds: ['s2'] }))
      expect(watchedSection.textContent).toContain('Wait for review')

      // Clicking watched thread title opens that session.
      const openBtn = [...watchedSection.querySelectorAll('button')].find((b) => b.textContent?.includes('Build API'))!
      await act(async () => openBtn.click())
      expect(onOpenSession).toHaveBeenCalledWith(sessions[0])
      const remote = [...watchedSection.querySelectorAll('button')].find((b) => b.textContent?.includes('Remote thread'))!
      await act(async () => remote.click())
      expect(onOpenSessionReference).toHaveBeenCalledWith('native://antigravity/remote', 'native')

      // Unwatching removes it.
      const unwatchBtn = watchedSection.querySelector<HTMLButtonElement>('button[aria-label="Unwatch Build API"]')!
      await act(async () => unwatchBtn.click())
      expect(unwatchFn).toHaveBeenCalledWith({ spaceId: 'space-1', targetSessionIds: ['s1'] })
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
  })
})

describe('useCoordinatorAlerts routing and Sidebar unread badge', () => {
  it('routes alerts per (a)/(b)/(c)/(d) rules, handles onOpenAlert, and clears unread when scope becomes visible', async () => {
    let alertListener: ((event: CoordinatorAlertEvent) => void) | null = null
    let openAlertListener: ((payload: CoordinatorOpenAlertPayload) => void) | null = null
    const bridge = {
      coordinator: {
        onAlert: vi.fn((cb: (event: CoordinatorAlertEvent) => void) => {
          alertListener = cb
          return () => {
            alertListener = null
          }
        }),
        onOpenAlert: vi.fn((cb: (payload: CoordinatorOpenAlertPayload) => void) => {
          openAlertListener = cb
          return () => {
            openAlertListener = null
          }
        }),
      },
    } as unknown as ApexApi

    const sessions = [
      makeSession({ id: 's-wait', title: 'Needs Approval', status: 'waiting' }),
      makeSession({ id: 's-done', title: 'Finished Build', status: 'complete' }),
    ]
    const setToast = vi.fn<(next: ToastInput) => void>()
    const onNavigateActivity = vi.fn()
    const onOpenSession = vi.fn()
    let latestState!: CoordinatorAlertsState

    function Harness({ view, activeScopeId, activeSessionId }: { view: WorkspaceView; activeScopeId: string; activeSessionId?: string }) {
      latestState = useCoordinatorAlerts({
        bridge,
        view,
        activeScopeId,
        activeSessionId,
        sessions,
        onNavigateActivity,
        onOpenSession,
        setToast,
      })
      return null
    }

    const container = document.createElement('div')
    const root = createRoot(container)
    try {
      // (a) Viewing Activity on same scope -> suppress toast and unread.
      await act(async () => root.render(<Harness view="activity" activeScopeId="global" />))
      await act(async () => {
        alertListener?.({
          batchId: 'b1',
          scopeId: 'global',
          digest: 'Finished Build completed',
          createdAt: new Date().toISOString(),
          items: [{ watchId: 'w1', sessionId: 's-done', sessionTitle: 'Finished Build', event: 'completed', summary: 'Done' }],
        })
      })
      expect(setToast).not.toHaveBeenCalled()
      expect(latestState.totalUnreadCount).toBe(0)

      // (b) Viewing Activity on different scope -> increment unread & Switch space toast.
      await act(async () => {
        alertListener?.({
          batchId: 'b2',
          scopeId: 'space-2',
          spaceName: 'Release',
          digest: 'Release thread finished',
          createdAt: new Date().toISOString(),
          items: [{ watchId: 'w2', sessionId: 's-done', sessionTitle: 'Finished Build', event: 'completed', summary: 'Done' }],
        })
      })
      expect(latestState.totalUnreadCount).toBe(1)
      expect(latestState.hasUrgentUnread).toBe(false)
      expect(setToast).toHaveBeenLastCalledWith(
        expect.objectContaining({
          message: 'Release thread finished',
          action: expect.objectContaining({ label: 'Switch space' }),
        }),
      )

      // (c) Viewing Session matching single-item alert -> suppress toast.
      setToast.mockClear()
      await act(async () => root.render(<Harness view="session" activeScopeId="global" activeSessionId="s-wait" />))
      await act(async () => {
        alertListener?.({
          batchId: 'b3',
          scopeId: 'global',
          digest: 'Needs Approval is waiting',
          createdAt: new Date().toISOString(),
          items: [{ watchId: 'w3', sessionId: 's-wait', sessionTitle: 'Needs Approval', event: 'waiting_for_user', summary: 'Waiting' }],
        })
      })
      expect(setToast).not.toHaveBeenCalled()

      // (d1) Viewing another session, single waiting_for_user -> Open session toast + urgent unread.
      await act(async () => root.render(<Harness view="session" activeScopeId="global" activeSessionId="s-done" />))
      await act(async () => {
        alertListener?.({
          batchId: 'b4',
          scopeId: 'global',
          digest: 'Needs Approval needs your input',
          createdAt: new Date().toISOString(),
          items: [{ watchId: 'w4', sessionId: 's-wait', sessionTitle: 'Needs Approval', event: 'waiting_for_user', summary: 'Waiting' }],
        })
      })
      expect(latestState.hasUrgentUnread).toBe(true)
      expect(latestState.totalUnreadCount).toBe(2)
      const waitNotice = setToast.mock.calls.at(-1)?.[0]
      expect(typeof waitNotice === 'object' && waitNotice?.action?.label).toBe('Open session')
      if (typeof waitNotice === 'object' && waitNotice?.action) {
        await act(async () => waitNotice.action!.onAction())
      }
      expect(onOpenSession).toHaveBeenCalledWith('s-wait')

      // (d2) Viewing projects view, completion -> Open Chief toast.
      await act(async () => root.render(<Harness view="projects" activeScopeId="global" />))
      await act(async () => {
        alertListener?.({
          batchId: 'b5',
          scopeId: 'space-3',
          digest: '2 sessions finished',
          createdAt: new Date().toISOString(),
          items: [
            { watchId: 'w5', sessionId: 's-done', sessionTitle: 'Finished Build', event: 'completed', summary: 'Done' },
            { watchId: 'w6', sessionId: 's-wait', sessionTitle: 'Needs Approval', event: 'completed', summary: 'Done' },
          ],
        })
      })
      const chiefNotice = setToast.mock.calls.at(-1)?.[0]
      expect(typeof chiefNotice === 'object' && chiefNotice?.action?.label).toBe('Open Chief')
      if (typeof chiefNotice === 'object' && chiefNotice?.action) {
        await act(async () => chiefNotice.action!.onAction())
      }
      expect(onNavigateActivity).toHaveBeenCalledWith('space-3')

      // Native OS notification click (onOpenAlert): opens waiting session directly, else navigates to Activity scope.
      onOpenSession.mockClear()
      onNavigateActivity.mockClear()
      await act(async () => openAlertListener?.({ scopeId: 'space-2', sessionId: 's-wait' }))
      expect(onOpenSession).toHaveBeenCalledWith('s-wait')
      expect(latestState.unreadByScope['space-2']).toBeUndefined()

      await act(async () => openAlertListener?.({ scopeId: 'space-2', sessionId: 's-done' }))
      expect(onNavigateActivity).toHaveBeenCalledWith('space-2')
    } finally {
      await act(async () => root.unmount())
    }
  })

  it('renders Sidebar activity alert badge with normal and urgent tints and updates memo comparator', async () => {
    const baseProps: SidebarProps = {
      projects: [baseProject],
      sessions: [],
      activeView: 'session',
      activityAlertCount: 0,
      activityAlertUrgent: false,
      onSelectProject: vi.fn(),
      onSelectSession: vi.fn(),
      onNavigate: vi.fn(),
      onNewSession: vi.fn(),
      onAddProject: vi.fn(),
      onRemoveProject: vi.fn(),
      onClose: vi.fn(),
      onRenameSession: vi.fn(async () => {}),
      onArchiveSession: vi.fn(async () => {}),
    }

    expect(areSidebarPropsEqual(baseProps, { ...baseProps, activityAlertCount: 1 })).toBe(false)
    expect(areSidebarPropsEqual({ ...baseProps, activityAlertCount: 1 }, { ...baseProps, activityAlertCount: 1, activityAlertUrgent: true })).toBe(false)

    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      await act(async () =>
        root.render(
          <I18nProvider preference="en">
            <Sidebar {...baseProps} activityAlertCount={3} activityAlertUrgent={false} />
          </I18nProvider>,
        ),
      )
      const normalBadge = container.querySelector('.nav-count')
      expect(normalBadge?.textContent).toBe('3')
      expect(normalBadge?.className).not.toContain('nav-count--urgent')

      await act(async () =>
        root.render(
          <I18nProvider preference="en">
            <Sidebar {...baseProps} activityAlertCount={3} activityAlertUrgent />
          </I18nProvider>,
        ),
      )
      const urgentBadge = container.querySelector('.nav-count')
      expect(urgentBadge?.textContent).toBe('3')
      expect(urgentBadge?.className).toContain('nav-count--urgent')
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
  })
})

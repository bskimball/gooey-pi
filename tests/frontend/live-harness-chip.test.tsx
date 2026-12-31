// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LiveHarnessChip } from '../../apps/desktop/src/components/LiveHarnessChip'
import {
  initialLiveHarnessChipState,
  isLiveHarnessChipActing,
  isLiveHarnessMenuOpen,
  isLiveHarnessRollbackDetailsOpen,
  transitionLiveHarnessChip,
} from '../../apps/desktop/src/components/liveHarnessChipMachine'
import {
  useLiveHarness,
  type LiveHarnessBridge,
  type LiveHarnessNotification,
  type LiveHarnessStatus,
  type UseLiveHarnessResult,
} from '../../apps/desktop/src/hooks/useLiveHarness'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function makeStatus(overrides: Partial<LiveHarnessStatus> = {}): LiveHarnessStatus {
  return {
    enabled: true,
    supervised: true,
    isPreviewClone: false,
    checkoutRoot: '/repo/apex-desktop',
    gitHead: 'a1b2c3d4e5f6',
    changeKind: 'clean',
    changedFiles: [],
    phase: 'idle',
    ...overrides,
  }
}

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

function findButton(predicate: (button: HTMLButtonElement) => boolean, scope: ParentNode = container): HTMLButtonElement | undefined {
  return Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find(predicate)
}

function findMenuItem(label: string, scope: ParentNode = document.body): HTMLElement | undefined {
  return Array.from(scope.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((item) =>
    item.textContent?.includes(label),
  )
}

describe('liveHarnessChipMachine', () => {
  it('guards against double-click races while an action is in flight', () => {
    const token1 = Symbol('first')
    const token2 = Symbol('second')
    const opened = transitionLiveHarnessChip(initialLiveHarnessChipState, { type: 'OPEN_MENU' })
    expect(isLiveHarnessMenuOpen(opened)).toBe(true)

    const acting = transitionLiveHarnessChip(opened, {
      type: 'START_ACTION',
      action: 'applyUi',
      token: token1,
    })
    expect(isLiveHarnessChipActing(acting)).toBe(true)
    expect(isLiveHarnessMenuOpen(acting)).toBe(false)
    expect(acting.context.activeAction).toBe('applyUi')

    const duplicate = transitionLiveHarnessChip(acting, {
      type: 'START_ACTION',
      action: 'rebuildAndRestart',
      token: token2,
    })
    expect(duplicate.context.activeAction).toBe('applyUi')
    expect(duplicate.context.actionToken).toBe(token1)

    const wrongToken = transitionLiveHarnessChip(acting, {
      type: 'ACTION_SUCCEEDED',
      token: token2,
    })
    expect(isLiveHarnessChipActing(wrongToken)).toBe(true)

    const settled = transitionLiveHarnessChip(acting, {
      type: 'ACTION_SUCCEEDED',
      token: token1,
      feedback: { tone: 'success', message: 'UI reloaded' },
    })
    expect(isLiveHarnessChipActing(settled)).toBe(false)
    expect(settled.context.feedback).toMatchObject({ tone: 'success', message: 'UI reloaded' })

    const dismissed = transitionLiveHarnessChip(settled, {
      type: 'DISMISS_FEEDBACK',
      id: settled.context.feedback!.id,
    })
    expect(dismissed.context.feedback).toBeNull()
  })

  it('toggles rollback details and collapses them when rollback clears', () => {
    const expanded = transitionLiveHarnessChip(initialLiveHarnessChipState, {
      type: 'TOGGLE_ROLLBACK_DETAILS',
    })
    expect(isLiveHarnessRollbackDetailsOpen(expanded)).toBe(true)

    const cleared = transitionLiveHarnessChip(expanded, {
      type: 'SYNC_ROLLBACK_PRESENCE',
      hasRollbackNotice: false,
    })
    expect(isLiveHarnessRollbackDetailsOpen(cleared)).toBe(false)
  })
})

describe('LiveHarnessChip', () => {
  it('renders nothing when disabled and not a preview clone', async () => {
    await act(async () => root.render(<LiveHarnessChip status={null} />))
    expect(container.innerHTML).toBe('')

    await act(async () =>
      root.render(
        <LiveHarnessChip
          status={makeStatus({ enabled: false, supervised: false, isPreviewClone: false })}
        />,
      ),
    )
    expect(container.innerHTML).toBe('')
  })

  it('renders a Preview clone badge when isPreviewClone is true and enabled is false', async () => {
    await act(async () =>
      root.render(
        <LiveHarnessChip
          status={makeStatus({ enabled: false, supervised: false, isPreviewClone: true })}
        />,
      ),
    )
    expect(container.textContent).toContain('Preview clone')
    expect(container.querySelector('button')).toBeNull()
    expect(container.firstElementChild?.getAttribute('title')).toContain('Isolated preview clone')
  })

  it('renders Reload UI when changeKind is ui and invokes onApplyUi without double-click races', async () => {
    let resolveApply: (() => void) | undefined
    const onApplyUi = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveApply = resolve
        }),
    )

    await act(async () =>
      root.render(
        <LiveHarnessChip
          status={makeStatus({
            changeKind: 'ui',
            changedFiles: ['apps/desktop/src/App.tsx'],
          })}
          onApplyUi={onApplyUi}
        />,
      ),
    )

    const button = findButton((item) => item.textContent?.includes('Reload UI'))
    expect(button).toBeDefined()

    await act(async () => {
      button!.click()
      button!.click()
    })
    expect(onApplyUi).toHaveBeenCalledTimes(1)
    expect(button!.disabled).toBe(true)

    await act(async () => {
      resolveApply?.()
      await Promise.resolve()
    })
    expect(button!.disabled).toBe(false)
  })

  it('renders Reload skills when changeKind is assets and invokes onReloadSkills', async () => {
    const onReloadSkills = vi.fn().mockResolvedValue(undefined)
    await act(async () =>
      root.render(
        <LiveHarnessChip
          status={makeStatus({
            changeKind: 'assets',
            changedFiles: ['apps/desktop/assets/skills/example/SKILL.md'],
          })}
          onReloadSkills={onReloadSkills}
        />,
      ),
    )

    const button = findButton((item) => item.textContent?.includes('Reload skills'))
    expect(button).toBeDefined()

    await act(async () => {
      button!.click()
    })
    expect(onReloadSkills).toHaveBeenCalledTimes(1)
  })

  it('renders Restart when changeKind is main and supervised, and invokes onRebuildAndRestart', async () => {
    const onRebuildAndRestart = vi.fn().mockResolvedValue(undefined)
    await act(async () =>
      root.render(
        <LiveHarnessChip
          status={makeStatus({
            changeKind: 'main',
            supervised: true,
            changedFiles: ['apps/desktop/electron/main/index.ts'],
          })}
          onRebuildAndRestart={onRebuildAndRestart}
        />,
      ),
    )

    const button = findButton((item) => item.getAttribute('aria-label') === 'Restart')
    expect(button).toBeDefined()
    expect(button!.textContent).toContain('Restart')

    await act(async () => {
      button!.click()
    })
    expect(onRebuildAndRestart).toHaveBeenCalledTimes(1)
  })

  it('renders Restart needed when changeKind is main and unsupervised', async () => {
    const onRebuildAndRestart = vi.fn().mockResolvedValue(undefined)
    await act(async () =>
      root.render(
        <LiveHarnessChip
          status={makeStatus({
            changeKind: 'main',
            supervised: false,
            changedFiles: ['apps/desktop/electron/main/index.ts'],
          })}
          onRebuildAndRestart={onRebuildAndRestart}
        />,
      ),
    )

    const button = findButton((item) => item.textContent?.includes('Restart needed'))
    expect(button).toBeDefined()

    await act(async () => {
      button!.click()
    })
    expect(onRebuildAndRestart).not.toHaveBeenCalled()
    const rebuildRow = findMenuItem('Rebuild & Restart (supervisor required)')
    expect(rebuildRow).toBeDefined()
    expect(rebuildRow!.getAttribute('aria-disabled')).toBe('true')
  })

  it('renders rollback warning indicator and allows viewing details and dismissing it', async () => {
    const onDismissRollback = vi.fn().mockResolvedValue(undefined)
    await act(async () =>
      root.render(
        <LiveHarnessChip
          status={makeStatus({
            changeKind: 'clean',
            rollbackNotice: {
              rolledBack: true,
              reason: 'early-crash',
              at: '2026-12-30T21:00:00Z',
              exitCode: 1,
              detail: 'ReferenceError: boom',
            },
          })}
          onDismissRollback={onDismissRollback}
        />,
      ),
    )

    const trigger = findButton((item) => item.textContent?.includes('Rolled back'))
    expect(trigger).toBeDefined()

    await act(async () => {
      trigger!.click()
    })

    expect(document.body.textContent).toContain('Early crash (exit 1)')
    expect(document.body.textContent).not.toContain('ReferenceError: boom')

    const detailsButton = findButton(
      (item) => item.textContent?.trim() === 'View details',
      document.body,
    )
    expect(detailsButton).toBeDefined()

    await act(async () => {
      detailsButton!.click()
    })
    expect(document.body.textContent).toContain('ReferenceError: boom')

    const dismissButton = findButton(
      (item) => item.textContent?.trim() === 'Dismiss rollback notice',
      document.body,
    )
    expect(dismissButton).toBeDefined()

    await act(async () => {
      dismissButton!.click()
    })
    expect(onDismissRollback).toHaveBeenCalledTimes(1)
  })

  it('disables actions while phase is applyingUi or rebuildingRestart', async () => {
    const onApplyUi = vi.fn()
    const onRebuildAndRestart = vi.fn()

    await act(async () =>
      root.render(
        <LiveHarnessChip
          status={makeStatus({
            changeKind: 'ui',
            phase: 'applyingUi',
            changedFiles: ['apps/desktop/src/App.tsx'],
          })}
          onApplyUi={onApplyUi}
        />,
      ),
    )

    const applyingButton = findButton((item) => item.textContent?.includes('Reloading UI'))
    expect(applyingButton).toBeDefined()
    expect(applyingButton!.disabled).toBe(true)
    expect(applyingButton!.getAttribute('aria-disabled')).toBe('true')
    await act(async () => {
      applyingButton!.click()
    })
    expect(onApplyUi).not.toHaveBeenCalled()

    await act(async () =>
      root.render(
        <LiveHarnessChip
          status={makeStatus({
            changeKind: 'main',
            phase: 'rebuildingRestart',
            changedFiles: ['apps/desktop/electron/main/index.ts'],
          })}
          onRebuildAndRestart={onRebuildAndRestart}
        />,
      ),
    )

    const restartingButton = findButton((item) => item.textContent?.includes('Restarting'))
    expect(restartingButton).toBeDefined()
    expect(restartingButton!.disabled).toBe(true)
    expect(restartingButton!.getAttribute('aria-disabled')).toBe('true')
    await act(async () => {
      restartingButton!.click()
    })
    expect(onRebuildAndRestart).not.toHaveBeenCalled()
  })

  it('exposes Check for changes and Reveal supervisor log in the dropdown menu', async () => {
    const onCheckChanges = vi.fn().mockResolvedValue(undefined)
    const onRevealPath = vi.fn().mockResolvedValue(undefined)

    await act(async () =>
      root.render(
        <LiveHarnessChip
          status={makeStatus({
            changeKind: 'clean',
            logPath: '/tmp/apex-supervisor.log',
          })}
          onCheckChanges={onCheckChanges}
          onRevealPath={onRevealPath}
        />,
      ),
    )

    const trigger = findButton((item) => item.textContent?.includes('Live'))
    expect(trigger).toBeDefined()
    expect(trigger!.textContent).toContain('a1b2c3d')

    await act(async () => {
      trigger!.click()
    })

    const checkItem = findMenuItem('Check for changes')
    const revealItem = findMenuItem('Reveal supervisor log')
    expect(checkItem).toBeDefined()
    expect(revealItem).toBeDefined()

    await act(async () => {
      checkItem!.click()
    })
    expect(onCheckChanges).toHaveBeenCalledTimes(1)

    await act(async () => {
      revealItem!.click()
    })
    expect(onRevealPath).toHaveBeenCalledWith('/tmp/apex-supervisor.log')
  })
})

describe('useLiveHarness', () => {
  it('hydrates status, subscribes to updates, reloads skills, and notifies on outcomes', async () => {
    let listener: ((status: LiveHarnessStatus) => void) | null = null
    const unsubscribe = vi.fn()
    const onSkillsReloaded = vi.fn()
    const notifications: LiveHarnessNotification[] = []

    const bridge: LiveHarnessBridge = {
      getStatus: vi.fn().mockResolvedValue(makeStatus({ changeKind: 'clean' })),
      checkChanges: vi.fn().mockResolvedValue(makeStatus({ changeKind: 'ui', changedFiles: ['a.tsx'] })),
      applyUi: vi.fn().mockResolvedValue({
        ok: true,
        action: 'reloaded-ui',
        changedFiles: ['a.tsx'],
        message: 'Renderer reloaded',
      }),
      rebuildAndRestart: vi.fn().mockResolvedValue({
        ok: true,
        action: 'restarting',
        changedFiles: ['main.ts'],
        message: 'Rebuilding and restarting',
      }),
      reloadSkills: vi.fn().mockResolvedValue({
        ok: true,
        reloadedAt: '2026-12-30T21:05:00Z',
        skillCount: 4,
        message: 'Reloaded skills',
      }),
      dismissRollback: vi.fn().mockResolvedValue(makeStatus({ rollbackNotice: undefined })),
      onStatusChanged: vi.fn((cb) => {
        listener = cb
        return unsubscribe
      }),
    }

    let api: UseLiveHarnessResult | null = null
    function Probe() {
      api = useLiveHarness({
        bridge,
        resumeSessionId: 'session-42',
        onSkillsReloaded,
        onNotify: (note) => notifications.push(note),
      })
      return null
    }

    await act(async () => root.render(<Probe />))
    expect(bridge.getStatus).toHaveBeenCalledTimes(1)
    expect(bridge.onStatusChanged).toHaveBeenCalledTimes(1)
    expect(api!.status?.changeKind).toBe('clean')

    await act(async () => {
      listener?.(makeStatus({ changeKind: 'assets', changedFiles: ['skill.md'] }))
    })
    expect(api!.status?.changeKind).toBe('assets')

    await act(async () => {
      await api!.reloadSkills()
    })
    expect(onSkillsReloaded).toHaveBeenCalledTimes(1)
    expect(notifications.at(-1)).toEqual({
      tone: 'success',
      title: 'Reloaded skills',
      detail: '4 skills loaded',
    })

    await act(async () => {
      await api!.rebuildAndRestart()
    })
    expect(bridge.rebuildAndRestart).toHaveBeenCalledWith({ resumeSessionId: 'session-42' })

    await act(async () => root.unmount())
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })
})

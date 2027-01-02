// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HandoffDialog, HandoffList } from '../../apps/desktop/src/components/handoffs/Handoffs'
import { AppRail } from '../../apps/desktop/src/components/AppRail'
import { HandoffCards, HandoffHub, useHandoffs } from '../../apps/desktop/src/components/handoffs/HandoffHub'
import type { HandoffApi, HandoffDestination, HandoffEndpoint, HandoffRecord } from '../../apps/desktop/src/types/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    value: (callback: FrameRequestCallback) => window.setTimeout(() => callback(0), 0),
  })
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    configurable: true,
    value: (id: number) => window.clearTimeout(id),
  })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

const workEndpoint: HandoffEndpoint = { sessionId: 'sess-work', projectId: 'proj-work', projectName: 'Work', title: 'Client Escalation', kind: 'session' }

const chiefEndpoint: HandoffEndpoint = { sessionId: 'chief', projectId: '', projectName: 'Global', title: 'Chief of Staff', kind: 'chief' }

const infraEndpoint: HandoffEndpoint = { sessionId: 'sess-infra', projectId: 'proj-infra', projectName: 'Infra', title: 'API Gateway', kind: 'session' }

const mobileEndpoint: HandoffEndpoint = { sessionId: 'sess-mobile', projectId: 'proj-mobile', projectName: 'Mobile', title: 'Release Checklist', kind: 'session' }

const destinationsFixture: HandoffDestination[] = [
  { ...chiefEndpoint, status: 'saved' },
  { ...infraEndpoint, status: 'running' },
  { ...infraEndpoint, sessionId: 'sess-infra-idle', title: 'Billing Migrations', status: 'idle' },
  { ...mobileEndpoint, status: 'saved' },
]

function makeRecord(overrides: Partial<HandoffRecord> & Pick<HandoffRecord, 'id' | 'status'>): HandoffRecord {
  return {
    source: workEndpoint,
    target: infraEndpoint,
    assignment: 'Confirm rate-limit rollout plan without customer names.',
    intent: 'queue',
    createdAt: '2026-04-16T15:00:00.000Z',
    updatedAt: '2026-04-16T15:05:00.000Z',
    ...overrides,
  }
}

function createApiMock(overrides: Partial<HandoffApi> = {}): HandoffApi {
  return {
    destinations: vi.fn().mockResolvedValue(destinationsFixture),
    send: vi.fn().mockImplementation(async (_sourceId, draft) =>
      makeRecord({
        id: 'handoff-sent-1',
        status: 'queued',
        assignment: draft.assignment,
        context: draft.context,
        deliverable: draft.deliverable,
        due: draft.due,
        sourceLabel: draft.sourceLabel,
        intent: draft.intent,
        target: destinationsFixture.find((item) => item.sessionId === draft.targetSessionId) ?? infraEndpoint,
      }),
    ),
    list: vi.fn().mockResolvedValue([]),
    close: vi.fn().mockResolvedValue(makeRecord({ id: 'closed', status: 'closed' })),
    returnReply: vi.fn().mockResolvedValue(makeRecord({ id: 'ret', status: 'ready' })),
    onChanged: vi.fn(() => () => undefined),
    ...overrides,
  }
}

function setInputValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  act(() => {
    setter?.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
    element.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.click()
  })
}

function findButtonByText(rootNode: ParentNode, text: string | RegExp): HTMLButtonElement {
  const buttons = [...rootNode.querySelectorAll<HTMLButtonElement>('button')]
  const match = buttons.find((btn) => {
    const content = btn.textContent?.trim() ?? ''
    return typeof text === 'string' ? content === text : text.test(content)
  })
  if (!match) {
    throw new Error(`Button matching ${String(text)} not found. Available: ${buttons.map((b) => b.textContent?.trim()).join(' | ')}`)
  }
  return match
}

it('discards in-flight lists and closes confirmation when the handoff grant changes', async () => {
  let finishOldList: (records: HandoffRecord[]) => void = () => {}
  const oldList = new Promise<HandoffRecord[]>((resolve) => {
    finishOldList = resolve
  })
  const previous = makeRecord({ id: 'previous', status: 'ready' })
  const next = makeRecord({ id: 'next', status: 'ready' })
  const api = createApiMock({ list: vi.fn().mockResolvedValueOnce([previous]).mockReturnValueOnce(oldList).mockResolvedValue([next]) })
  function Consumer() {
    const hub = useHandoffs()
    return (
      <button
        onClick={() => {
          hub?.refresh()
          hub?.confirm({ type: 'close', record: previous })
        }}
      >
        {hub?.records[0]?.id}
      </button>
    )
  }
  const notify = vi.fn()
  const render = (grantKey: string) =>
    root.render(
      <HandoffHub grantKey={grantKey} api={api} open={vi.fn()} notify={notify}>
        <Consumer />
      </HandoffHub>,
    )
  await act(async () => render('previous'))
  await click(findButtonByText(container, 'previous'))
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  await act(async () => render('next'))
  await act(async () => finishOldList([previous]))
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(container.textContent).toBe('next')
  expect(notify).not.toHaveBeenCalled()
})

async function renderHub(records: HandoffRecord[], children: React.ReactNode = null) {
  const open = vi.fn()
  const notify = vi.fn()
  const list = vi.fn().mockResolvedValue(records)
  const onOpenAlert = vi.fn<NonNullable<HandoffApi['onOpenAlert']>>(() => () => {})
  const api = createApiMock({ list, onOpenAlert })
  await act(async () =>
    root.render(
      <HandoffHub api={api} grantKey="grant" notify={notify} open={open}>
        {children}
      </HandoffHub>,
    ),
  )
  expect(notify).not.toHaveBeenCalled()
  return { api, list, open, notify, changed: vi.mocked(api.onChanged).mock.calls[0][0], alert: onOpenAlert.mock.calls[0][0] }
}

describe('Handoff attention', () => {
  const cases = [
    ['proposed', 'Review & send', 'Review handoff to API Gateway', 'Approve handoff proposal'],
    ['needs_user', 'Open', 'Handoff needs your input: API Gateway', null],
    ['ready', 'Return reply', 'Handoff reply ready from API Gateway', 'Return result to source?'],
  ] as const

  it.each(cases)('toasts once when a handoff enters %s and performs its action', async (status, label, message, title) => {
    const record = makeRecord({ id: 'item', status, reply: 'Reply' })
    const { list, notify, open, changed } = await renderHub([{ ...record, status: status === 'ready' ? 'needs_user' : 'working' }])
    list.mockResolvedValue([record])
    await act(async () => changed())
    await act(async () => changed())
    expect(notify).toHaveBeenCalledExactlyOnceWith({ message, action: { label, onAction: expect.any(Function) } })
    await act(async () => notify.mock.calls[0][0].action.onAction())
    if (title) expect(document.querySelector('[role="dialog"]')?.textContent).toContain(title)
    else expect(open).toHaveBeenCalledWith(infraEndpoint)
    list.mockResolvedValueOnce([{ ...record, status: 'working' }])
    await act(async () => changed())
    await act(async () => changed())
    expect(notify).toHaveBeenCalledTimes(title ? 1 : 2)
  })

  it.each(cases)('handles a native %s click, refreshing missing records', async (kind, _label, _message, title) => {
    const record = makeRecord({ id: 'item', status: kind, target: kind === 'needs_user' ? chiefEndpoint : infraEndpoint })
    const { list, open, notify, alert } = await renderHub(kind === 'ready' ? [] : [record])
    list.mockResolvedValue([record])
    await act(async () => alert({ handoffId: record.id, kind }))
    expect(notify).not.toHaveBeenCalled()
    if (title) expect(document.querySelector('[role="dialog"]')?.textContent).toContain(title)
    else expect(open).toHaveBeenCalledWith(chiefEndpoint)
  })

  it('combines pending handoffs with Chief alerts and ignores auto-returned replies', async () => {
    const noop = vi.fn()
    const { list, changed, notify } = await renderHub(
      [],
      <AppRail view="session" activityAlertCount={2} onNavigate={noop} />,
    )
    const badge = () => container.querySelector('.nav-count')!
    expect(badge().getAttribute('aria-label')).toBe('2 unread Chief of Staff alerts')
    const child = makeRecord({ id: 'child', parentId: 'parent', status: 'ready', source: chiefEndpoint, returnedAt: '2026-04-16T15:30:00.000Z' })
    list.mockResolvedValue([child])
    await act(async () => changed())
    expect(notify).not.toHaveBeenCalled()
    expect(badge().textContent).toBe('2')
    list.mockResolvedValue([child, makeRecord({ id: 'waiting', status: 'needs_user' }), makeRecord({ id: 'failed', status: 'failed' })])
    await act(async () => changed())
    expect(badge().textContent).toBe('4')
    expect(badge().classList.contains('nav-count--urgent')).toBe(true)
    expect(badge().getAttribute('aria-label')).toBe('2 unread Chief of Staff alerts, 2 pending handoffs')
  })
})

it.each([
  ['ready', 'working', true],
  ['needs_user', 'closed', false],
  ['ready', 'ready', false],
] as const)('reviews a %s follow-up with a %s parent', async (status, parentStatus, linked) => {
  const parent = makeRecord({ id: 'parent', status: parentStatus, target: chiefEndpoint })
  const child = makeRecord({
    id: 'child',
    source: chiefEndpoint,
    parentId: parent.id,
    status,
    reply: 'Prior answer',
    sourceLabel: 'API',
    returnedAt: status === 'ready' ? parent.updatedAt : undefined,
  })
  const { api } = await renderHub([child, parent], <HandoffCards sessionId={linked ? workEndpoint.sessionId : undefined} />)
  const childCard = findButtonByText(container, /API Gateway/).closest('article')!
  await click(findButtonByText(childCard, 'Follow up'))
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  expect(findButtonByText(dialog, /API Gateway/).getAttribute('aria-checked')).toBe('true')
  const [assignment, context] = dialog.querySelectorAll('textarea')
  expect(assignment.value).toBe('')
  expect(context.value).toContain(child.assignment)
  expect(context.value).toContain(child.reply)
  setInputValue(context, 'Reviewed context')
  setInputValue(assignment, 'Clarify')
  expect(api.send).not.toHaveBeenCalled()
  await click(findButtonByText(dialog, 'Send to API Gateway'))
  expect(api.send).toHaveBeenCalledWith(
    'chief',
    {
      targetSessionId: 'sess-infra',
      intent: 'queue',
      assignment: 'Clarify',
      context: 'Reviewed context',
      sourceLabel: 'Follow-up: API',
      ...(linked ? { parentId: parent.id } : {}),
    },
    undefined,
  )
})

describe('HandoffDialog', () => {
  it('seeds only initialText, groups live/saved destinations + virtual Chief, and requires explicit Review before Send', async () => {
    const api = createApiMock()
    const onClose = vi.fn()
    const onSent = vi.fn()

    await act(async () => root.render(<HandoffDialog api={api} sourceSessionId="sess-work" initialText="Draft Q3 latency budget for API Gateway" onClose={onClose} onSent={onSent} />))

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(api.destinations).toHaveBeenCalledWith('sess-work')
    expect(api.list).not.toHaveBeenCalled()
    expect(api.close).not.toHaveBeenCalled()
    expect(api.returnReply).not.toHaveBeenCalled()
    expect(api.onChanged).not.toHaveBeenCalled()
    expect(api.send).not.toHaveBeenCalled()

    // Assignment seeded with initialText only
    const assignmentField = dialog!.querySelector<HTMLTextAreaElement>('textarea')!
    expect(assignmentField.value).toBe('Draft Q3 latency budget for API Gateway')
    expect(dialog!.textContent).toContain('No transcript, email, or attachments are added automatically')

    // Grouped destinations include Chief of Staff (virtual 'chief') and project live/saved counts
    expect(dialog!.textContent).toContain('Global coordinator')
    expect(dialog!.textContent).toContain('Chief of Staff')
    expect(dialog!.textContent).toContain('Starts on approval')
    expect(dialog!.textContent).toContain('2 live')
    expect(dialog!.textContent).toContain('1 saved')

    // Send button stays disabled until a destination is explicitly chosen
    const sendBtn = findButtonByText(dialog!, /Send handoff/)
    expect(sendBtn.disabled).toBe(true)

    // Filter destinations by search query and select idle session to verify explicit wake label
    const searchInput = dialog!.querySelector<HTMLInputElement>('input[type="search"]')!
    setInputValue(searchInput, 'Billing')
    const destinationGroup = dialog!.querySelector<HTMLElement>('[role="radiogroup"][aria-label="Authorized destinations"]')!
    const radioButtons = [...destinationGroup.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
    expect(radioButtons).toHaveLength(1)
    expect(radioButtons[0].textContent).toContain('Billing Migrations')
    await click(radioButtons[0])

    expect(dialog!.textContent).toContain('Idle session — sending wakes this session')

    // Expand optional fields and add deliverable + due
    await click(findButtonByText(dialog!, /Optional brief fields/))
    const inputs = [...dialog!.querySelectorAll<HTMLInputElement>('input:not([type="search"])')]
    const deliverableInput = inputs.find((el) => el.placeholder.includes('Architecture recommendation'))!
    const dueInput = inputs.find((el) => el.placeholder.includes('Friday 2pm'))!
    setInputValue(deliverableInput, 'Latency budget table')
    setInputValue(dueInput, 'Thu 4pm')

    // Switch delivery timing to Steer now
    await click(findButtonByText(dialog!, 'Steer now'))
    expect(dialog!.textContent).toContain('wakes this session immediately')

    // Tweak assignment inline and send directly in a single step for user-authored briefs
    const editedTextarea = dialog!.querySelector<HTMLTextAreaElement>('textarea')!
    setInputValue(editedTextarea, 'Draft Q3 p99 latency budget for API Gateway')
    expect(api.send).not.toHaveBeenCalled()

    await click(findButtonByText(dialog!, 'Send to Billing Migrations'))
    expect(api.send).toHaveBeenCalledTimes(1)
    expect(api.send).toHaveBeenCalledWith(
      'sess-work',
      {
        targetSessionId: 'sess-infra-idle',
        intent: 'steer',
        assignment: 'Draft Q3 p99 latency budget for API Gateway',
        deliverable: 'Latency budget table',
        due: 'Thu 4pm',
      },
      undefined,
    )
    expect(onSent).toHaveBeenCalledTimes(1)
  })

  it('approves an existing proposal composed by Chief of Staff and passes proposal.id on send', async () => {
    const api = createApiMock()
    const onSent = vi.fn()
    const proposal = makeRecord({
      id: 'prop-chief-42',
      status: 'proposed',
      source: chiefEndpoint,
      target: infraEndpoint,
      parentId: 'handoff-parent-1',
      assignment: 'Verify webhook retry backoff limits.',
      context: 'Sanitized SLA requirement: max 5 retries.',
      deliverable: 'Retry config summary',
      due: 'Tomorrow noon',
      sourceLabel: 'Work brief (approved)',
      intent: 'queue',
    })

    await act(async () => root.render(<HandoffDialog api={api} sourceSessionId="chief" initialText="" proposal={proposal} onClose={vi.fn()} onSent={onSent} />))

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.textContent).toContain('Proposed by Chief of Staff')
    expect(dialog.textContent).toContain('Nothing has been sent yet')
    expect(dialog.textContent).toContain('Optional brief fields (4 filled)')

    // Running destination with default queue explains non-interrupting queue
    expect(dialog.textContent).toContain('Queue (default) waits until the active turn finishes')

    // Still requires Review then explicit Send
    await click(findButtonByText(dialog, /Review handoff/))
    expect(api.send).not.toHaveBeenCalled()
    await click(findButtonByText(dialog, 'Send to API Gateway'))

    expect(api.send).toHaveBeenCalledWith(
      'chief',
      {
        targetSessionId: 'sess-infra',
        intent: 'queue',
        assignment: 'Verify webhook retry backoff limits.',
        context: 'Sanitized SLA requirement: max 5 retries.',
        deliverable: 'Retry config summary',
        due: 'Tomorrow noon',
        sourceLabel: 'Work brief (approved)',
      },
      'prop-chief-42',
    )
    expect(onSent).toHaveBeenCalledTimes(1)
  })

  it('blocks review when a proposal targets an unauthorized destination and surfaces send errors safely', async () => {
    const api = createApiMock({
      send: vi.fn().mockRejectedValue(new Error('Destination policy rejected handoff')),
    })
    const onSent = vi.fn()
    const proposal = makeRecord({
      id: 'prop-unauth',
      status: 'proposed',
      target: {
        sessionId: 'sess-secret-unauth',
        projectId: 'proj-secret',
        projectName: 'Secret',
        title: 'Private Repo',
        kind: 'session',
      },
    })

    await act(async () => root.render(<HandoffDialog api={api} sourceSessionId="sess-work" initialText="" proposal={proposal} onClose={vi.fn()} onSent={onSent} />))

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.textContent).toContain('not currently in your authorized destinations')
    expect(findButtonByText(dialog, /Review handoff/).disabled).toBe(true)

    // Choose virtual Chief of Staff destination, proceed to Review, observe error on Send
    await click(findButtonByText(dialog, /Chief of Staff/))
    expect(dialog.textContent).toContain('wakes a new multi-project coordinator session')
    await click(findButtonByText(dialog, /Review handoff/))
    await click(findButtonByText(dialog, 'Send to Chief of Staff'))

    expect(dialog.textContent).toContain('Destination policy rejected handoff')
    expect(onSent).not.toHaveBeenCalled()
  })

  it('shows a changed Chief rejection and reopens the brief for fresh destination review before resending', async () => {
    const error = 'The active Chief of Staff changed. Reopen the handoff to review its destination.'
    const api = createApiMock({
      destinations: vi
        .fn()
        .mockResolvedValueOnce([{ ...chiefEndpoint, status: 'saved', reviewToken: 'old' }])
        .mockResolvedValueOnce([{ ...chiefEndpoint, sessionId: 'native://codex/new', status: 'saved', reviewToken: 'fresh' }]),
    })
    vi.mocked(api.send).mockRejectedValueOnce(new Error(error))
    const onSent = vi.fn()
    await act(async () => root.render(<HandoffDialog api={api} sourceSessionId="sess-work" initialText="Confirm scope" initialTargetSessionId="chief" onClose={vi.fn()} onSent={onSent} />))
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    await click(findButtonByText(dialog, 'Send to Chief of Staff'))
    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain(error)
    expect(onSent).not.toHaveBeenCalled()
    expect(findButtonByText(dialog, 'Send to Chief of Staff').disabled).toBe(true)
    await click(findButtonByText(dialog, 'Refresh destinations'))
    expect(api.destinations).toHaveBeenCalledTimes(2)
    expect(dialog.querySelector('textarea')?.value).toBe('Confirm scope')
    expect(api.send).toHaveBeenCalledTimes(1)
    await click(findButtonByText(dialog, 'Send to Chief of Staff'))
    expect(api.send).toHaveBeenLastCalledWith('sess-work', expect.objectContaining({ reviewToken: 'fresh', targetSessionId: 'native://codex/new' }), undefined)
    expect(onSent).toHaveBeenCalledTimes(1)
  })

  it('refuses handoffs to destinations waiting for a human decision with an honest notice and no wake/steer', async () => {
    const waitingDest: HandoffDestination = {
      sessionId: 'sess-waiting',
      projectId: 'proj-infra',
      projectName: 'Infra',
      title: 'Deploy Approval',
      kind: 'session',
      status: 'waiting',
    }
    const api = createApiMock({
      destinations: vi.fn().mockResolvedValue([...destinationsFixture, waitingDest]),
    })

    await act(async () => root.render(<HandoffDialog api={api} sourceSessionId="sess-work" initialText="Check staging canary metrics" onClose={vi.fn()} onSent={vi.fn()} />))

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.textContent).toContain('Waiting for decision')
    expect(dialog.textContent).toContain('unavailable until decision is resolved')

    await click(findButtonByText(dialog, /Deploy Approval/))
    expect(findButtonByText(dialog, /Send to Deploy Approval/).disabled).toBe(true)
    expect(dialog.textContent).toContain('waiting for a human decision and cannot accept handoffs right now')
    expect(dialog.textContent).not.toContain('Steer now')
    expect(dialog.textContent).not.toContain('Queue (default)')
  })

  it('enforces field limits (assignment 4000, context 8000, deliverable 2000, due 100, sourceLabel 200)', async () => {
    const api = createApiMock()

    await act(async () => root.render(<HandoffDialog api={api} sourceSessionId="sess-work" initialText={'a'.repeat(4001)} initialTargetSessionId="sess-infra" onClose={vi.fn()} onSent={vi.fn()} />))

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(findButtonByText(dialog, /Send to API Gateway/).disabled).toBe(true)
    expect(dialog.textContent).toContain('4,000')

    // Fix assignment to valid length, then exceed due (>100) and sourceLabel (>200)
    const assignmentField = dialog.querySelector<HTMLTextAreaElement>('textarea')!
    setInputValue(assignmentField, 'Valid concise assignment')
    expect(findButtonByText(dialog, /Send to API Gateway/).disabled).toBe(false)

    await click(findButtonByText(dialog, /Optional brief fields/))
    const textareas = [...dialog.querySelectorAll<HTMLTextAreaElement>('textarea')]
    const contextField = textareas[1]!
    const inputs = [...dialog.querySelectorAll<HTMLInputElement>('input:not([type="search"])')]
    const deliverableInput = inputs.find((el) => el.placeholder.includes('Architecture recommendation'))!
    const dueInput = inputs.find((el) => el.placeholder.includes('Friday 2pm'))!
    const sourceLabelInput = inputs.find((el) => el.placeholder.includes('Teams/email excluded'))!

    setInputValue(dueInput, 'd'.repeat(101))
    expect(findButtonByText(dialog, /Send to API Gateway/).disabled).toBe(true)
    expect(dialog.textContent).toContain('Due exceeds 100 characters')
    setInputValue(dueInput, 'd'.repeat(100))
    expect(findButtonByText(dialog, /Send to API Gateway/).disabled).toBe(false)

    setInputValue(sourceLabelInput, 's'.repeat(201))
    expect(findButtonByText(dialog, /Send to API Gateway/).disabled).toBe(true)
    setInputValue(sourceLabelInput, 's'.repeat(200))
    expect(findButtonByText(dialog, /Send to API Gateway/).disabled).toBe(false)

    setInputValue(deliverableInput, 'v'.repeat(2001))
    expect(findButtonByText(dialog, /Send to API Gateway/).disabled).toBe(true)
    setInputValue(deliverableInput, 'v'.repeat(2000))
    expect(findButtonByText(dialog, /Send to API Gateway/).disabled).toBe(false)

    setInputValue(contextField, 'c'.repeat(8001))
    expect(findButtonByText(dialog, /Send to API Gateway/).disabled).toBe(true)
    setInputValue(contextField, 'c'.repeat(8000))
    expect(findButtonByText(dialog, /Send to API Gateway/).disabled).toBe(false)
  })

  it('preselects live Chief row when proposal or initialTargetSessionId references virtual id "chief" and seeds initialSearch when unresolved', async () => {
    const liveChief: HandoffDestination = {
      sessionId: 'sess-chief-live',
      projectId: '',
      projectName: 'Global',
      title: 'Chief of Staff',
      kind: 'chief',
      status: 'idle',
    }
    const api = createApiMock({
      destinations: vi.fn().mockResolvedValue([liveChief, { ...infraEndpoint, status: 'running' }, { ...mobileEndpoint, status: 'saved' }]),
    })
    const onSent = vi.fn()
    const proposal = makeRecord({
      id: 'prop-virtual-chief',
      status: 'proposed',
      source: workEndpoint,
      target: { ...chiefEndpoint, sessionId: 'chief', kind: 'chief' },
      assignment: 'Coordinate cross-project API contract change.',
    })

    await act(async () => root.render(<HandoffDialog api={api} sourceSessionId="sess-work" initialText="" proposal={proposal} onClose={vi.fn()} onSent={onSent} />))

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.textContent).not.toContain('not currently in your authorized destinations')
    const chiefRadio = findButtonByText(dialog, /Chief of Staff/)
    expect(chiefRadio.getAttribute('aria-checked')).toBe('true')

    // Retains manual Review -> Send and sends resolved live sessionId
    await click(findButtonByText(dialog, /Review handoff/))
    expect(api.send).not.toHaveBeenCalled()
    await click(findButtonByText(dialog, 'Send to Chief of Staff'))
    expect(api.send).toHaveBeenCalledWith('sess-work', expect.objectContaining({ targetSessionId: 'sess-chief-live' }), 'prop-virtual-chief')

    // initialTargetSessionId='chief' also resolves to live Chief without auto-sending
    await act(async () => root.render(<HandoffDialog api={api} sourceSessionId="sess-work" initialText="Coordinate Q4 launch" initialTargetSessionId="chief" onClose={vi.fn()} onSent={vi.fn()} />))
    const dialog2 = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(findButtonByText(dialog2, /Chief of Staff/).getAttribute('aria-checked')).toBe('true')
    expect(dialog2.textContent).toContain('Send to Chief of Staff')

    // initialSearch seeds the filter when no definite session match was supplied
    await act(async () => root.render(<HandoffDialog api={api} sourceSessionId="sess-work" initialText="Check release checklist" initialSearch="Mobile" onClose={vi.fn()} onSent={vi.fn()} />))
    const dialog3 = document.querySelector<HTMLElement>('[role="dialog"]')!
    const searchInput = dialog3.querySelector<HTMLInputElement>('input[type="search"]')!
    expect(searchInput.value).toBe('Mobile')
    const destinationGroup = dialog3.querySelector<HTMLElement>('[role="radiogroup"][aria-label="Authorized destinations"]')!
    const visibleRadios = [...destinationGroup.querySelectorAll<HTMLButtonElement>('[role="radio"]')]
    expect(visibleRadios).toHaveLength(1)
    expect(visibleRadios[0].textContent).toContain('Release Checklist')
  })

  it('forwards a persisted failed record returned by api.send to onSent so the host closes and reports status', async () => {
    const failedRecord = makeRecord({ id: 'handoff-failed-persisted', status: 'failed', assignment: 'Check deployment freeze window', error: 'Target runtime exited during delivery' })
    const api = createApiMock({
      send: vi.fn().mockResolvedValue(failedRecord),
    })
    const onSent = vi.fn()

    await act(async () =>
      root.render(<HandoffDialog api={api} sourceSessionId="sess-work" initialText="Check deployment freeze window" initialTargetSessionId="sess-infra" onClose={vi.fn()} onSent={onSent} />),
    )

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    await click(findButtonByText(dialog, 'Send to API Gateway'))

    expect(api.send).toHaveBeenCalledTimes(1)
    expect(onSent).toHaveBeenCalledWith(failedRecord)
  })
})

describe('HandoffList', () => {
  it('renders meaningful empty state in full Activity mode', async () => {
    await act(async () => root.render(<HandoffList records={[]} onReview={vi.fn()} onOpen={vi.fn()} onClose={vi.fn()} onReturn={vi.fn()} />))

    expect(container.textContent).toContain('No handoffs yet')
    expect(container.textContent).toContain('without sharing the source transcript')
  })

  it('tracks all statuses, filters, expands details, opens endpoints, and triggers review/return/dismiss callbacks', async () => {
    const onReview = vi.fn()
    const onOpen = vi.fn()
    const onClose = vi.fn()
    const onReturn = vi.fn()

    const records: HandoffRecord[] = [
      makeRecord({
        id: 'h-proposed',
        status: 'proposed',
        source: chiefEndpoint,
        target: infraEndpoint,
        parentId: 'h-parent',
        assignment: 'Audit auth token TTL',
        due: 'Fri 10am',
        deliverable: 'TTL checklist',
      }),
      makeRecord({ id: 'h-needs-user', status: 'needs_user', target: mobileEndpoint, assignment: 'Pick iOS signing certificate' }),
      makeRecord({
        id: 'h-ready',
        status: 'ready',
        assignment: 'Summarize cache eviction metrics',
        context: 'Only include aggregate percentages.',
        reply: 'P95 hit rate is 96.4%; eviction spikes occur only on cold deploys.',
      }),
      makeRecord({ id: 'h-queued', status: 'queued', assignment: 'Check build queue backlog' }),
      makeRecord({ id: 'h-failed', status: 'failed', assignment: 'Sync telemetry schema', error: 'Session runtime unavailable' }),
      makeRecord({ id: 'h-closed', status: 'closed', assignment: 'Old completed handoff' }),
    ]

    await act(async () => root.render(<HandoffList records={records} onReview={onReview} onOpen={onOpen} onClose={onClose} onReturn={onReturn} />))

    expect(container.textContent).toContain('Proposal awaiting review')
    expect(container.textContent).toContain('Routed item')
    expect(container.textContent).toContain('Needs your input')
    expect(container.textContent).toContain('Reply ready')
    expect(container.textContent).toContain('P95 hit rate is 96.4%')
    expect(container.textContent).toContain('Session runtime unavailable')
    expect(container.textContent).toContain('Due Fri 10am')
    expect(container.textContent).toContain('Deliverable: TTL checklist')

    // Click source/target endpoint link
    await click(findButtonByText(container, /Chief of Staff/))
    expect(onOpen).toHaveBeenCalledWith(chiefEndpoint)

    // Review proposal & return ready reply
    await click(findButtonByText(container, 'Review & send'))
    expect(onReview).toHaveBeenCalledWith(records[0])

    await click(findButtonByText(container, 'Return to Client Escalation'))
    expect(onReturn).toHaveBeenCalledWith(records[2])

    // Expand details on the ready record
    const detailsButtons = [...container.querySelectorAll<HTMLButtonElement>('button')].filter((btn) => btn.textContent?.trim() === 'Details')
    expect(detailsButtons.length).toBe(6)
    await click(detailsButtons[2])
    expect(container.textContent).toContain('Only include aggregate percentages.')

    // Filter to Closed only
    await click(findButtonByText(container, /Closed \(1\)/))
    expect(container.textContent).toContain('Old completed handoff')
    expect(container.textContent).not.toContain('Audit auth token TTL')

    // Search miss shows reset option
    const search = container.querySelector<HTMLInputElement>('input[type="search"]')!
    setInputValue(search, 'nonexistent-query')
    expect(container.textContent).toContain('No handoffs match')
    await click(findButtonByText(container, 'Show all'))
    expect(container.textContent).toContain('Audit auth token TTL')
  })

  it('hides compact composer dock when there are no active handoffs for the session', async () => {
    const records: HandoffRecord[] = [
      makeRecord({ id: 'h-closed', status: 'closed', source: workEndpoint, target: infraEndpoint }),
      makeRecord({ id: 'h-other', status: 'working', source: chiefEndpoint, target: mobileEndpoint }),
    ]

    await act(async () => root.render(<HandoffList compact sessionId="sess-work" records={records} onReview={vi.fn()} onOpen={vi.fn()} onClose={vi.fn()} onReturn={vi.fn()} />))

    expect(container.innerHTML).toBe('')
  })

  it('renders incoming/outgoing compact cards and collapses automatically when more than 2 are active', async () => {
    const onReview = vi.fn()
    const onReturn = vi.fn()
    const onOpen = vi.fn()

    const twoRecords: HandoffRecord[] = [
      makeRecord({ id: 'h-in', status: 'ready', source: infraEndpoint, target: workEndpoint, assignment: 'Incoming status brief', reply: 'All checks passed.' }),
      makeRecord({ id: 'h-out', status: 'proposed', source: workEndpoint, target: chiefEndpoint, assignment: 'Outgoing escalation brief' }),
    ]

    await act(async () =>
      root.render(<HandoffList compact sessionId="sess-work" records={twoRecords} onFollowUp={vi.fn()} onReview={onReview} onOpen={onOpen} onClose={vi.fn()} onReturn={onReturn} />),
    )

    // 2 items start expanded with incoming/outgoing badges and actions
    expect(container.textContent).not.toContain('Follow up')
    expect(container.textContent).toContain('2 active handoffs')
    expect(container.textContent).toContain('1 incoming · 1 outgoing')
    expect(container.textContent).toContain('Incoming status brief')
    expect(container.textContent).toContain('Outgoing escalation brief')
    await click(findButtonByText(container, 'Review & send'))
    expect(onReview).toHaveBeenCalledWith(twoRecords[1])
    await click(findButtonByText(container, 'Return reply'))
    expect(onReturn).toHaveBeenCalledWith(twoRecords[0])

    // 3+ items with an actionable proposal stay expanded so users do not miss approvals
    const threeWithAction: HandoffRecord[] = [...twoRecords, makeRecord({ id: 'h-third', status: 'working', source: workEndpoint, target: mobileEndpoint, assignment: 'Third active handoff' })]
    await act(async () => root.render(<HandoffList compact sessionId="sess-work" records={threeWithAction} onReview={onReview} onOpen={onOpen} onClose={vi.fn()} onReturn={onReturn} />))
    expect(container.textContent).toContain('3 active handoffs')
    expect(container.textContent).toContain('Third active handoff')

    // 3+ non-actionable items collapse by default so the dock stays compact above the composer
    const threeInFlight: HandoffRecord[] = [
      makeRecord({ id: 'h-1', status: 'working', source: workEndpoint, target: infraEndpoint, assignment: 'First active handoff' }),
      makeRecord({ id: 'h-2', status: 'delivered', source: workEndpoint, target: chiefEndpoint, assignment: 'Second active handoff' }),
      makeRecord({ id: 'h-3', status: 'queued', source: workEndpoint, target: mobileEndpoint, assignment: 'Third in-flight handoff' }),
    ]
    await act(async () => root.render(<HandoffList compact sessionId="sess-work" records={threeInFlight} onReview={onReview} onOpen={onOpen} onClose={vi.fn()} onReturn={onReturn} />))
    expect(container.textContent).toContain('3 active handoffs')
    expect(container.textContent).not.toContain('Third in-flight handoff')

    // User can explicitly expand
    await click(findButtonByText(container, /3 active handoffs/))
    expect(container.textContent).toContain('Third in-flight handoff')

    // Failed outbound handoff offers Edit & retry
    const onRetryFailed = vi.fn()
    const failedRecord = makeRecord({ id: 'h-fail', status: 'failed', source: workEndpoint, target: infraEndpoint, assignment: 'Retryable brief', error: 'Delivery could not be confirmed.' })
    await act(async () => root.render(<HandoffList compact sessionId="sess-work" records={[failedRecord]} onReview={onReview} onOpen={onOpen} onClose={vi.fn()} onReturn={onReturn} onRetryFailed={onRetryFailed} />))
    await click(findButtonByText(container, 'Edit & retry'))
    expect(onRetryFailed).toHaveBeenCalledWith(failedRecord)
  })
})

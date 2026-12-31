import { SurfaceSwap, useInstantMotion } from '@/components/ContentMotion'
import { styles as responsiveLayoutStyles } from 'apex-ui/styles/responsive-layout.stylex';
import * as stylex from '@stylexjs/stylex'
import { styles as pagesStyles } from 'apex-ui/styles/pages.stylex'
import { styles as responsiveStyles } from 'apex-ui/styles/responsive.stylex'
import { styles as overlaysStyles } from 'apex-ui/styles/overlays.stylex'
import { styles as inspectorStyles } from 'apex-ui/styles/inspector.stylex'
import { styles as baseStyles } from 'apex-ui/styles/base.stylex'
import {
  ArrowClockwise,
  ArrowLeft,
  CalendarDots,
  CaretRight,
  Check,
  CheckCircle,
  Clock,
  ClockCounterClockwise,
  Gauge,
  Kanban,
  Pause,
  PencilSimple,
  Play,
  Plus,
  Record as RecordIcon,
  Repeat,
  Sparkle,
  Trash,
  Warning,
} from '@/components/icons'
import { Banner } from '@astryxdesign/core/Banner'
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput'
import { DateInput } from '@astryxdesign/core/DateInput'
import { NumberInput } from '@astryxdesign/core/NumberInput'
import { RadioList, RadioListItem } from '@astryxdesign/core/RadioList'
import { TimeInput } from '@astryxdesign/core/TimeInput'
import { createISOTimeString, dateToISO, parseDateInput } from '@astryxdesign/core/utils'
import { TextArea } from '@astryxdesign/core/TextArea'
import { TextInput } from '@astryxdesign/core/TextInput'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useMemo, type FormEvent } from 'react'
import { useMachine } from '@xstate/react'
import type {
  AutomationScheduleRecord,
  HarnessId,
  ApexModelDescriptor,
  ApexThinkingLevel,
  ProjectRecord,
  ScheduleExecution,
  ScheduleInput,
  SchedulePatch,
  SchedulePreview,
  ScheduleRunRecord,
  ScheduleTarget,
  ScheduleTiming,
  SessionRecord,
} from '@/types/api'
import { APEX_THINKING_LABELS, APEX_THINKING_LEVELS } from '@/types/api'
import { formatRelative } from '@/lib/data'
import { HARNESS_SHORT_NAMES } from '@/lib/harness'
import { errorMessage } from '@/lib/errors'
import { ApexButton, EmptyState, Modal, Segmented, SelectControl } from '@/components/ui'
import {
  scheduledPageMachine,
  type Frequency,
  type ScheduleFilter,
  type ScheduleForm,
} from './scheduledPageMachine'

interface ScheduledPageProps {
  harness: HarnessId
  schedules: AutomationScheduleRecord[]
  projects: ProjectRecord[]
  sessions: SessionRecord[]
  models: ApexModelDescriptor[]
  lastSelectedModel: string
  error?: string
  initialProjectId?: string
  initialSessionId?: string
  selectedScheduleId?: string | null
  onCreate(input: ScheduleInput): Promise<void>
  onUpdate(id: string, patch: SchedulePatch): Promise<void>
  onPause(id: string): Promise<void>
  onResume(id: string): Promise<void>
  onDelete(id: string): Promise<void>
  onRunNow(id: string): Promise<void>
  onPreview(timing: ScheduleTiming): Promise<SchedulePreview>
  onOpenSession(sessionFile: string): void
}

const fieldStyles = stylex.create({
  choice: {
    minWidth: 0, minHeight: { default: 55, '@media (max-width: 720px)': 60 }, padding: 9, borderRadius: 'var(--radius-md)',
    border: '1px solid var(--border)', backgroundColor: 'var(--surface-subtle)',
  },
  selected: { borderColor: 'color-mix(in srgb, var(--apex) 55%, var(--border))', backgroundColor: 'var(--apex-soft)' },
  weekday: {
    position: 'relative', borderRadius: 'var(--radius-sm)',
    outline: { default: 'none', ':focus-within': '2px solid var(--focus)' }, outlineOffset: 2,
  },
  compact: { minWidth: 0 },
})

const DEVICE_TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
const WEEKDAYS = [
  { value: 'MO', label: 'M', long: 'Monday' },
  { value: 'TU', label: 'T', long: 'Tuesday' },
  { value: 'WE', label: 'W', long: 'Wednesday' },
  { value: 'TH', label: 'T', long: 'Thursday' },
  { value: 'FR', label: 'F', long: 'Friday' },
  { value: 'SA', label: 'S', long: 'Saturday' },
  { value: 'SU', label: 'S', long: 'Sunday' },
] as const
const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const
const THINKING_LEVELS: readonly ApexThinkingLevel[] = APEX_THINKING_LEVELS
const FREQUENCIES: Array<{ value: Frequency; label: string }> = [
  { value: 'hourly', label: 'Hourly' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'advanced', label: 'Advanced' },
]

const pad = (value: number) => String(value).padStart(2, '0')

function localParts(value: Date) {
  return {
    date: `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`,
    time: `${pad(value.getHours())}:${pad(value.getMinutes())}`,
  }
}

function defaultStart() {
  const value = new Date(Date.now() + 60 * 60 * 1000)
  value.setMinutes(0, 0, 0)
  return localParts(value)
}

function isAuthorized(project: ProjectRecord) {
  return !project.inferred
}

function projectForSession(session: SessionRecord, projects: ProjectRecord[]) {
  return projects.find((project) => project.path === session.projectPath)
}

function defaultScheduleModel(models: ApexModelDescriptor[], lastSelectedModel: string): string {
  return models.find((model) => model.key === lastSelectedModel && model.enabled !== false && model.available)?.key
    ?? models.find((model) => model.enabled !== false && model.available)?.key
    ?? ''
}

function defaultForm(projects: ProjectRecord[], sessions: SessionRecord[], models: ApexModelDescriptor[], lastSelectedModel: string, initialProjectId?: string, initialSessionId?: string): ScheduleForm {
  const authorizedProjects = projects.filter(isAuthorized)
  const initialSession = sessions.find((session) => session.id === initialSessionId && !session.archived)
  const sessionProject = initialSession ? projectForSession(initialSession, authorizedProjects) : undefined
  const selectedProject = sessionProject
    ?? authorizedProjects.find((project) => project.id === initialProjectId)
    ?? authorizedProjects[0]
  const start = defaultStart()
  return {
    title: '',
    prompt: '',
    targetKind: initialSession && sessionProject ? 'session' : 'project',
    projectId: selectedProject?.id ?? '',
    sessionId: initialSession && sessionProject ? initialSession.id : '',
    timingKind: 'recurring',
    date: start.date,
    time: start.time,
    timeZone: DEVICE_TIME_ZONE,
    frequency: 'daily',
    interval: '1',
    weekdays: [DAY_CODES[new Date().getDay()]],
    advancedRrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
    model: defaultScheduleModel(models, lastSelectedModel),
    thinking: 'auto',
    fast: false,
  }
}

function rruleParts(rrule: string) {
  return new Map(rrule.replace(/^RRULE:/i, '').split(';').map((part) => {
    const [key, ...value] = part.split('=')
    return [key.toUpperCase(), value.join('=')]
  }))
}

function formFromSchedule(item: AutomationScheduleRecord, models: ApexModelDescriptor[], lastSelectedModel: string): ScheduleForm {
  const start = item.timing.kind === 'once'
    ? localParts(new Date(item.timing.at))
    : { date: item.timing.dtstartLocal.slice(0, 10), time: item.timing.dtstartLocal.slice(11, 16) }
  const parts = item.timing.kind === 'rrule' ? rruleParts(item.timing.rrule) : new Map<string, string>()
  const rawFrequency = parts.get('FREQ')?.toLowerCase()
  const frequency = rawFrequency === 'hourly' || rawFrequency === 'daily' || rawFrequency === 'weekly' || rawFrequency === 'monthly'
    ? rawFrequency
    : 'advanced'
  return {
    title: item.title,
    prompt: item.prompt,
    targetKind: item.target.kind,
    projectId: item.target.projectId,
    sessionId: item.target.kind === 'session' ? item.target.sessionId : '',
    timingKind: item.timing.kind === 'once' ? 'once' : 'recurring',
    date: start.date,
    time: start.time,
    timeZone: item.timing.kind === 'rrule' ? item.timing.timeZone : DEVICE_TIME_ZONE,
    frequency,
    interval: parts.get('INTERVAL') ?? '1',
    weekdays: parts.get('BYDAY')?.split(',').filter(Boolean) ?? [DAY_CODES[new Date().getDay()]],
    advancedRrule: item.timing.kind === 'rrule' ? item.timing.rrule : 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
    model: item.execution.model === 'auto' ? defaultScheduleModel(models, lastSelectedModel) : item.execution.model,
    thinking: item.execution.thinking,
    fast: item.execution.speed === 'fast',
  }
}

function validTimeZone(timeZone: string) {
  try {
    new Intl.DateTimeFormat(undefined, { timeZone }).format()
    return true
  } catch {
    return false
  }
}

function validInterval(interval: string) {
  const value = Number(interval)
  return interval === '' || (Number.isInteger(value) && value >= 1 && value <= 999)
}

function timingFromForm(form: ScheduleForm): ScheduleTiming | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date) || !/^\d{2}:\d{2}$/.test(form.time)) return null
  if (form.timingKind === 'once') {
    const at = new Date(`${form.date}T${form.time}:00`)
    return Number.isNaN(at.getTime()) ? null : { kind: 'once', at: at.toISOString() }
  }
  if (!validTimeZone(form.timeZone.trim())) return null
  let rrule = form.advancedRrule.trim().replace(/^RRULE:/i, '')
  if (form.frequency !== 'advanced') {
    if (!validInterval(form.interval)) return null
    const interval = Number(form.interval) || 1
    rrule = `FREQ=${form.frequency.toUpperCase()};INTERVAL=${interval}`
    if (form.frequency === 'weekly') {
      if (!form.weekdays.length) return null
      rrule += `;BYDAY=${form.weekdays.join(',')}`
    }
  }
  if (!/(^|;)FREQ=[A-Z]+/i.test(rrule)) return null
  return {
    kind: 'rrule',
    dtstartLocal: `${form.date}T${form.time}:00`,
    timeZone: form.timeZone.trim(),
    rrule,
  }
}

function targetFromForm(form: ScheduleForm): ScheduleTarget {
  return form.targetKind === 'session'
    ? { kind: 'session', projectId: form.projectId, sessionId: form.sessionId }
    : { kind: 'project', projectId: form.projectId }
}

function executionFromForm(form: ScheduleForm): ScheduleExecution {
  return { model: form.model, thinking: form.thinking, speed: form.fast ? 'fast' : 'normal' }
}

function formatDateTime(value?: string) {
  if (!value) return 'Not scheduled'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date)
}

function formatRunDate(value?: string) {
  if (!value) return 'Pending'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }).format(date)
}

function timingLabel(timing: ScheduleTiming) {
  if (timing.kind === 'once') return `Once · ${formatDateTime(timing.at)}`
  const parts = rruleParts(timing.rrule)
  const frequency = parts.get('FREQ')?.toLowerCase()
  const interval = Number(parts.get('INTERVAL') ?? '1')
  const singular = frequency === 'daily' ? 'day' : frequency === 'weekly' ? 'week' : frequency === 'monthly' ? 'month' : frequency === 'hourly' ? 'hour' : 'cycle'
  const cadence = interval > 1 ? `Every ${interval} ${singular}s` : `Every ${singular}`
  const days = parts.get('BYDAY')
  return `${cadence}${days ? ` · ${days}` : ''} at ${timing.dtstartLocal.slice(11, 16)} ${timing.timeZone}`
}

function needsAttention(item: AutomationScheduleRecord) {
  const latest = item.runs.at(-1)
  return item.status === 'blocked' || latest?.status === 'failed' || latest?.status === 'interrupted'
}

function statusLabel(item: AutomationScheduleRecord) {
  return needsAttention(item) ? 'Needs attention' : item.status
}

function statusIcon(item: AutomationScheduleRecord, size = 16) {
  if (needsAttention(item)) return <Warning size={size} />
  if (item.status === 'paused') return <Pause size={size} />
  if (item.status === 'completed') return <Check size={size} />
  return <ArrowClockwise size={size} />
}

function runIcon(status: ScheduleRunRecord['status']) {
  if (status === 'failed' || status === 'interrupted') return <Warning size={14} />
  if (status === 'succeeded') return <CheckCircle size={14} />
  if (status === 'running') return <ArrowClockwise size={14} />
  if (status === 'queued') return <Clock size={14} />
  return <RecordIcon size={14} />
}


export function ScheduledPage({
  harness, schedules, projects, sessions, models, lastSelectedModel, error, initialProjectId, initialSessionId, selectedScheduleId,
  onCreate, onUpdate, onPause, onResume, onDelete, onRunNow, onPreview, onOpenSession,
}: ScheduledPageProps) {
  const [snapshot, send, actor] = useMachine(scheduledPageMachine)
  const instant = useInstantMotion()
  const {
    filter, selectedId, editorMode, scheduleId, form, baseline, formError,
    preview, previewError, action, actionError, actionNotice,
  } = snapshot.context
  const editorOpen = snapshot.matches({ editor: 'editing' })
  const saving = snapshot.matches({ editor: { editing: 'saving' } })
  const previewing = snapshot.matches({ preview: 'loading' })
  const rowRunning = snapshot.matches({ rowAction: 'running' })

  const authorizedProjects = useMemo(() => projects.filter(isAuthorized), [projects])
  const projectMap = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects])
  const sessionMap = useMemo(() => new Map(sessions.map((session) => [session.id, session])), [sessions])
  const selected = schedules.find((item) => item.id === selectedId) ?? null
  useEffect(() => {
    if (selectedScheduleId && schedules.some((item) => item.id === selectedScheduleId)) {
      send({ type: 'SYNC_SELECTED_SCHEDULE', id: selectedScheduleId })
    }
  }, [schedules, selectedScheduleId, send])
  const editingSchedule = editorOpen && editorMode === 'edit' ? schedules.find((item) => item.id === scheduleId) : undefined
  const selectedProject = projectMap.get(form.projectId)
  const eligibleSessions = useMemo(() => {
    const project = projects.find((item) => item.id === form.projectId)
    return project ? sessions.filter((session) => session.projectPath === project.path && !session.archived) : []
  }, [form.projectId, projects, sessions])
  const selectedModel = models.find((model) => model.key === form.model)
  const date = editorOpen ? parseDateInput(form.date) : null
  const availableModels = models.filter((model) => model.enabled !== false && model.available)
  const currentTiming = useMemo(() => timingFromForm(form), [
    form.timingKind, form.date, form.time, form.timeZone, form.frequency,
    form.interval, form.weekdays, form.advancedRrule,
  ])
  const visible = schedules.filter((item) => filter === 'all'
    || (filter === 'attention' ? needsAttention(item) : item.status === filter))
  const counts = schedules.reduce((result, item) => {
    if (item.status === 'active') result.active += 1
    if (item.status === 'paused') result.paused += 1
    if (needsAttention(item)) result.attention += 1
    return result
  }, { active: 0, paused: 0, attention: 0 })

  useEffect(() => {
    if (!editorOpen || !currentTiming) {
      send({ type: 'PREVIEW_CLEAR' })
      return
    }
    send({ type: 'PREVIEW_START' })
    const requestId = actor.getSnapshot().context.previewRequestId
    const timer = window.setTimeout(() => {
      void onPreview(currentTiming).then((result) => {
        send({ type: 'PREVIEW_SUCCESS', requestId, preview: result })
      }).catch((reason) => {
        send({ type: 'PREVIEW_ERROR', requestId, error: errorMessage(reason) })
      })
    }, 350)
    return () => {
      // Invalidate any in-flight preview so it cannot repopulate state after
      // the editor resets, the timing changes, or the page unmounts.
      send({ type: 'PREVIEW_CANCEL' })
      window.clearTimeout(timer)
    }
  }, [actor, currentTiming, editorOpen, onPreview, send])

  const updateForm = (patch: Partial<ScheduleForm>) => send({ type: 'UPDATE_FORM', patch })
  const openCreate = () => {
    send({ type: 'OPEN_CREATE', form: defaultForm(projects, sessions, models, lastSelectedModel, initialProjectId, initialSessionId) })
  }
  const openEdit = (item: AutomationScheduleRecord) => {
    send({ type: 'OPEN_EDIT', scheduleId: item.id, form: formFromSchedule(item, models, lastSelectedModel) })
  }
  const closeEditor = () => {
    if (saving) return
    if (JSON.stringify(form) !== baseline) send({ type: 'REQUEST_DISCARD' })
    else send({ type: 'CLOSE_EDITOR' })
  }
  const setProject = (projectId: string) => {
    const project = projectMap.get(projectId)
    const firstSession = project ? sessions.find((session) => session.projectPath === project.path && !session.archived) : undefined
    updateForm({ projectId, sessionId: firstSession?.id ?? '' })
  }
  const selectModel = (modelKey: string) => {
    const model = models.find((item) => item.key === modelKey)
    updateForm({
      model: modelKey,
      thinking: model && form.thinking !== 'auto' && !model.availableThinkingLevels.includes(form.thinking) ? 'auto' : form.thinking,
      fast: model && !model.fastModeSupported ? false : form.fast,
    })
  }
  const validate = () => {
    if (!form.title.trim()) return 'Give this schedule a title.'
    if (!form.prompt.trim()) return `Add a prompt for ${HARNESS_SHORT_NAMES[harness]} to run.`
    if (!form.model || !availableModels.some((model) => model.key === form.model)) return 'Choose an available model.'
    if (!form.projectId || !authorizedProjects.some((project) => project.id === form.projectId)) return 'Choose an authorized project.'
    if (form.targetKind === 'session' && !eligibleSessions.some((session) => session.id === form.sessionId)) return 'Choose an authorized session.'
    if (!currentTiming) {
      if (form.timingKind === 'recurring' && !validTimeZone(form.timeZone.trim())) return 'Enter a valid IANA timezone.'
      if (form.timingKind === 'recurring' && form.frequency !== 'advanced' && !validInterval(form.interval)) return 'Choose a whole number from 1 to 999.'
      if (form.frequency === 'weekly' && !form.weekdays.length) return 'Choose at least one weekday.'
      return form.frequency === 'advanced' ? 'Enter a valid RRULE containing FREQ.' : 'Choose a valid date and time.'
    }
    return ''
  }
  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (saving) return
    const validationError = validate()
    if (validationError || !currentTiming) {
      send({ type: 'VALIDATION_ERROR', error: validationError })
      return
    }
    send({ type: 'SUBMIT' })
    const values = {
      title: form.title.trim(), prompt: form.prompt.trim(), target: targetFromForm(form),
      timing: currentTiming, execution: executionFromForm(form),
    }
    try {
      if (editorMode === 'edit' && editingSchedule) await onUpdate(editingSchedule.id, { revision: editingSchedule.revision, ...values })
      else await onCreate(values)
      send({ type: 'SAVE_SUCCESS' })
    } catch (reason) {
      send({ type: 'SAVE_ERROR', error: errorMessage(reason) })
    }
  }
  const perform = async (key: string, work: () => Promise<void>, success: string, clearSelection = false) => {
    if (rowRunning) return
    send({ type: 'ROW_ACTION_START', action: key })
    try {
      await work()
      send({ type: 'ROW_ACTION_SUCCESS', notice: success, clearSelection })
    } catch (reason) {
      send({ type: 'ROW_ACTION_ERROR', error: errorMessage(reason) })
    }
  }
  const discard = snapshot.matches({ confirmation: 'discard' })
  const deleteId = snapshot.context.deleteId
  const deletion = deleteId ? schedules.find(item => item.id === deleteId) : undefined
  const cancelConfirmation = () => send({ type: 'CANCEL_CONFIRMATION' })
  useEffect(() => {
    if (deleteId && !deletion) send({ type: 'CANCEL_CONFIRMATION' })
  }, [deleteId, deletion, send])

  const editorModal = editorOpen ? (
    <Modal key={`schedule-editor:${editorMode}`} title={editorMode === 'create' ? 'Create schedule' : 'Edit schedule'} onClose={closeEditor} footer={(
      <>
        <span className={`schedule-editor__save-status ${stylex.props(pagesStyles.scheduleEditorSaveStatus, responsiveStyles.scheduleEditorSaveStatus).className ?? ""}`} aria-live="polite">{saving ? 'Saving without closing your draft…' : ''}</span>
        <ApexButton variant="quiet" disabled={saving} onClick={closeEditor}>Cancel</ApexButton>
        <ApexButton variant="primary" type="submit" form="schedule-editor-form" disabled={saving}>
          {saving ? 'Saving…' : editorMode === 'create' ? 'Create schedule' : 'Save changes'}
        </ApexButton>
      </>
    )}>
      <form id="schedule-editor-form" className={`schedule-editor ${stylex.props(pagesStyles.scheduleEditor).className ?? ""}`} onSubmit={(event) => void save(event)}>
        <div className={`schedule-editor__lead ${stylex.props(pagesStyles.scheduleEditorLead).className ?? ""}`}>
          <Sparkle size={15} />
          <p>{HARNESS_SHORT_NAMES[harness]} runs this prompt unattended. You can always pause it or open the session produced by a run.</p>
        </div>
        <div className={`schedule-editor__copy ${stylex.props(pagesStyles.scheduleEditorCopy).className ?? ""}`}>
          <TextInput label="Title" hasAutoFocus isRequired isDisabled={saving} value={form.title} onChange={(value) => updateForm({ title: value })} placeholder="Morning issue triage" containerClassName="field" />
          <TextArea label="Prompt" isRequired isDisabled={saving} value={form.prompt} onChange={(value) => updateForm({ prompt: value })} rows={4} placeholder="Review new high-priority issues, identify blockers, and propose owners…" containerClassName="field" />
        </div>
        <div className={`schedule-editor__grid ${stylex.props(pagesStyles.scheduleEditorGrid, [responsiveStyles.scheduleEditorGrid, responsiveLayoutStyles.scheduleEditorGrid]).className ?? ""}`}>
          <fieldset className={`schedule-fieldset ${stylex.props(pagesStyles.scheduleFieldset).className ?? ""}`}>
            <legend><Kanban size={14} /> Destination</legend>
            <RadioList label="Destination" isLabelHidden htmlName="target" orientation="horizontal" size="sm"
              controlXstyle={pagesStyles.scheduleRadioGrid} value={form.targetKind}
              onChange={(targetKind) => { if (targetKind === 'project' || targetKind === 'session') updateForm({ targetKind }) }}>
              <RadioListItem value="project" label="New session" description="Start fresh in a project" xstyle={[fieldStyles.choice, form.targetKind === 'project' && fieldStyles.selected]} />
              <RadioListItem value="session" label="Existing session" description="Continue a thread" xstyle={[fieldStyles.choice, form.targetKind === 'session' && fieldStyles.selected]} />
            </RadioList>
            <div className={`field ${stylex.props(overlaysStyles.field).className ?? ""}`}><span>Authorized project</span><SelectControl label="Authorized project" value={form.projectId} disabled={saving || !authorizedProjects.length} onChange={(event) => setProject(event.target.value)}><option value="">Choose a project</option>{authorizedProjects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</SelectControl></div>
            {form.targetKind === 'session' ? <div className={`field ${stylex.props(overlaysStyles.field).className ?? ""}`}><span>Session</span><SelectControl label="Session" value={form.sessionId} disabled={saving || !eligibleSessions.length} onChange={(event) => updateForm({ sessionId: event.target.value })}><option value="">Choose a session</option>{eligibleSessions.map((session) => <option key={session.id} value={session.id}>{session.title}</option>)}</SelectControl></div> : null}
            {!authorizedProjects.length ? <p className={`schedule-field-note schedule-field-note--warning ${stylex.props(pagesStyles.scheduleFieldNote, pagesStyles.scheduleFieldNoteWarning).className ?? ""}`}><Warning size={13} /> Add or authorize a project before scheduling work.</p> : <p className={`schedule-field-note ${stylex.props(pagesStyles.scheduleFieldNote).className ?? ""}`}>{selectedProject?.primaryFolder}</p>}
          </fieldset>

          <fieldset className={`schedule-fieldset ${stylex.props(pagesStyles.scheduleFieldset).className ?? ""}`}>
            <legend><CalendarDots size={14} /> Timing</legend>
            <RadioList label="Timing" isLabelHidden htmlName="timing" orientation="horizontal" size="sm"
              controlXstyle={pagesStyles.scheduleRadioGrid} value={form.timingKind}
              onChange={(timingKind) => { if (timingKind === 'once' || timingKind === 'recurring') updateForm({ timingKind }) }}>
              <RadioListItem value="once" label="Once" description="One future run" xstyle={[fieldStyles.choice, form.timingKind === 'once' && fieldStyles.selected]} />
              <RadioListItem value="recurring" label="Recurring" description="Repeat on a cadence" xstyle={[fieldStyles.choice, form.timingKind === 'recurring' && fieldStyles.selected]} />
            </RadioList>
            {form.timingKind === 'recurring' ? <>
              <Segmented value={form.frequency} options={FREQUENCIES} label="Recurrence frequency" onChange={(frequency) => updateForm({ frequency })} />
              {form.frequency !== 'advanced' ? <div className={`schedule-inline-fields ${stylex.props(pagesStyles.scheduleInlineFields).className ?? ""}`}>
                <NumberInput label="Every" containerClassName="field" min={1} max={999} step={1} isIntegerOnly hasClear
                  value={form.interval === '' ? null : Number(form.interval)}
                  onChange={(value) => {
                    // Don't silently schedule a different cadence when NumberInput clamps a draft on blur.
                    if (value === null || validInterval(form.interval)) updateForm({ interval: value === null ? '' : String(value) })
                  }}
                  onInput={(event) => {
                    // Update the preview while typing, before NumberInput commits on blur or Enter.
                    const input = event.currentTarget
                    if (input instanceof HTMLInputElement && Number.isFinite(Number(input.value))) updateForm({ interval: input.value })
                  }} />
                <span>{form.frequency === 'hourly' ? 'hour(s)' : form.frequency === 'daily' ? 'day(s)' : form.frequency === 'weekly' ? 'week(s)' : 'month(s)'}</span>
              </div> : <TextArea label="RRULE" containerClassName="field" containerXstyle={overlaysStyles.field} controlClassName={`schedule-rrule ${stylex.props(pagesStyles.scheduleRrule).className ?? ""}`} rows={3} hasSpellCheck={false} value={form.advancedRrule} placeholder="FREQ=WEEKLY;BYDAY=MO,WE,FR" onChange={(value) => updateForm({ advancedRrule: value })} />}
              {form.frequency === 'weekly' ? (
                <fieldset className={`weekday-fieldset ${stylex.props(pagesStyles.weekdayFieldset).className ?? ""}`}>
                  <legend>On days</legend>
                  <div className={`weekday-chips ${stylex.props(pagesStyles.weekdayChips).className ?? ""}`}>
                    {WEEKDAYS.map((day) => {
                      const active = form.weekdays.includes(day.value)
                      const id = `schedule-weekday-${day.value}`
                      return (
                        <div key={day.value} {...stylex.props(fieldStyles.weekday)}>
                          <CheckboxInput id={id} label={day.long} isLabelHidden aria-label={day.long} xstyle={baseStyles.srOnly}
                            value={active} onChange={(checked) => updateForm({ weekdays: checked ? [...form.weekdays, day.value] : form.weekdays.filter((value) => value !== day.value) })} />
                          <label htmlFor={id} className={active ? 'is-active' : ''} title={day.long}>{day.label}</label>
                        </div>
                      )
                    })}
                  </div>
                </fieldset>
              ) : null}
            </> : null}
            <div className={`schedule-date-fields ${stylex.props(pagesStyles.scheduleDateFields, [responsiveStyles.scheduleDateFields, responsiveLayoutStyles.scheduleDateFields]).className ?? ""}`}>
              <DateInput label={form.timingKind === 'once' ? 'Date' : 'Starts'} presentation="native"
                containerClassName="field" controlXstyle={fieldStyles.compact} value={date ? dateToISO(date) : undefined}
                onChange={(value) => updateForm({ date: value ?? '' })} />
              <TimeInput label="Local time" presentation="native" containerClassName="field" controlXstyle={fieldStyles.compact}
                value={createISOTimeString(form.time) ?? undefined} onChange={(value) => updateForm({ time: value ?? '' })} />
            </div>
            {form.timingKind === 'recurring' ? <>
              <TextInput label="IANA timezone" containerClassName="field" {...{ list: 'schedule-time-zones' }}
                value={form.timeZone} hasSpellCheck={false} onChange={(timeZone) => updateForm({ timeZone })} />
              <datalist id="schedule-time-zones"><option value={DEVICE_TIME_ZONE} /><option value="UTC" /><option value="America/Los_Angeles" /><option value="America/New_York" /><option value="Europe/London" /><option value="Asia/Tokyo" /></datalist>
            </> : <p className={`schedule-field-note ${stylex.props(pagesStyles.scheduleFieldNote).className ?? ""}`}>Uses this device’s timezone: {DEVICE_TIME_ZONE}</p>}
          </fieldset>
        </div>

        <fieldset className={`schedule-fieldset schedule-fieldset--execution ${stylex.props(pagesStyles.scheduleFieldset, pagesStyles.scheduleFieldsetExecution).className ?? ""}`}>
          <legend><Gauge size={14} /> Execution</legend>
          <div className={`schedule-execution-grid ${stylex.props(pagesStyles.scheduleExecutionGrid, [responsiveStyles.scheduleExecutionGrid, responsiveLayoutStyles.scheduleExecutionGrid]).className ?? ""}`}>
            <div className={`field ${stylex.props(overlaysStyles.field).className ?? ""}`}><span>Model</span><SelectControl label="Model" value={form.model} onChange={(event) => selectModel(event.target.value)}>{!form.model ? <option value="" disabled>No model available</option> : null}{form.model && !models.some((model) => model.key === form.model && model.enabled !== false && model.available) ? <option value={form.model}>{`${form.model} (unavailable)`}</option> : null}{availableModels.map((model) => <option key={model.key} value={model.key}>{`${model.name} · ${model.provider}`}</option>)}</SelectControl></div>
            <div className={`field ${stylex.props(overlaysStyles.field).className ?? ""}`}><span>Reasoning</span><SelectControl label="Reasoning" value={form.thinking} onChange={(event) => updateForm({ thinking: event.target.value as ScheduleForm['thinking'] })}><option value="auto">Auto</option>{THINKING_LEVELS.filter((level) => !selectedModel || selectedModel.availableThinkingLevels.includes(level) || level === form.thinking).map((level) => <option key={level} value={level}>{APEX_THINKING_LABELS[level]}</option>)}</SelectControl></div>
            <CheckboxInput
              className={[`schedule-fast-toggle ${selectedModel && !selectedModel.fastModeSupported ? 'is-disabled' : ''}`, stylex.props(pagesStyles.scheduleFastToggle, (selectedModel && !selectedModel.fastModeSupported) && pagesStyles.scheduleFastToggleIsDisabled, [responsiveStyles.scheduleFastToggle, responsiveLayoutStyles.scheduleFastToggle]).className].filter(Boolean).join(' ')}
              value={form.fast}
              isDisabled={Boolean(selectedModel && !selectedModel.fastModeSupported)}
              onChange={(checked) => updateForm({ fast: checked })}
              label="Fast"
              description={selectedModel && !selectedModel.fastModeSupported ? 'Unavailable for model' : 'Prioritize latency'}
            />
          </div>
        </fieldset>

        <section className={`schedule-preview ${stylex.props(pagesStyles.schedulePreview).className ?? ""}`} aria-live="polite" aria-label="Upcoming schedule preview">
          <div><span><Clock size={14} /> Next occurrences</span>{previewing ? <small>Checking server…</small> : null}</div>
          {previewError ? <p className="schedule-preview__error">Preview unavailable: {previewError}</p> : preview?.occurrences.length ? <ol>{preview.occurrences.slice(0, 5).map((occurrence) => <li key={occurrence}><i /><span>{formatDateTime(occurrence)}</span><small>{formatRelative(occurrence)}</small></li>)}</ol> : <p>{currentTiming ? 'No future occurrences returned.' : 'Complete the timing fields to preview runs.'}</p>}
        </section>
        {formError ? <Banner xstyle={[inspectorStyles.pageInlineError]} status="error" role="alert" className="page-inline-error" title={formError} /> : null}
      </form>
    </Modal>
  ) : null

  const viewContent = selected ? (() => {
    const project = projectMap.get(selected.target.projectId)
    const targetSession = selected.target.kind === 'session' ? sessionMap.get(selected.target.sessionId) : undefined
    const recentRuns = [...selected.runs].sort((a, b) => b.queuedAt.localeCompare(a.queuedAt)).slice(0, 8)
    const busy = rowRunning
    return (
      <div className={`page-container schedule-page schedule-page--detail ${stylex.props(pagesStyles.pageContainer, pagesStyles.schedulePage, pagesStyles.schedulePageDetail, [responsiveStyles.pageContainer, responsiveLayoutStyles.pageContainerPageContainer]).className ?? ""}`}>
        <ApexButton variant="quiet" icon={<ArrowLeft size={15} />} onClick={() => send({ type: 'SELECT_SCHEDULE', id: null })}>All schedules</ApexButton>
        <header className={`schedule-detail__header ${stylex.props(pagesStyles.scheduleDetailHeader).className ?? ""}`}>
          <div className={[`schedule-detail__mark schedule-detail__mark--${needsAttention(selected) ? 'attention' : selected.status}`, stylex.props(pagesStyles.scheduleDetailMark, (needsAttention(selected) ? false : selected.status === "paused") && pagesStyles.scheduleDetailMarkPaused, (needsAttention(selected) ? false : selected.status === "completed") && pagesStyles.scheduleDetailMarkCompleted, needsAttention(selected) && pagesStyles.scheduleDetailMarkAttention, (needsAttention(selected) ? false : selected.status === "blocked") && pagesStyles.scheduleDetailMarkBlocked).className].filter(Boolean).join(' ')}>{statusIcon(selected, 18)}</div>
          <div><span className={[`schedule-state schedule-state--${needsAttention(selected) ? 'attention' : selected.status}`, stylex.props(pagesStyles.scheduleState, (needsAttention(selected) ? false : selected.status === "paused") && pagesStyles.scheduleStatePaused, (needsAttention(selected) ? false : selected.status === "completed") && pagesStyles.scheduleStateCompleted, needsAttention(selected) && pagesStyles.scheduleStateAttention, (needsAttention(selected) ? false : selected.status === "blocked") && pagesStyles.scheduleStateBlocked).className].filter(Boolean).join(' ')}>{statusLabel(selected)}</span><h1>{selected.title}</h1><p className={stylex.props(pagesStyles.tabularNums).className}>Revision {selected.revision} · Updated {formatRelative(selected.updatedAt)}</p></div>
        </header>
        <div className={`schedule-detail__actions ${stylex.props(pagesStyles.scheduleDetailActions, [responsiveStyles.scheduleDetailActions, responsiveLayoutStyles.scheduleDetailActions]).className ?? ""}`} aria-label="Schedule actions">
          <ApexButton variant="primary" disabled={busy || selected.status === 'completed'} icon={<Play size={13} />} onClick={() => void perform(`run:${selected.id}`, () => onRunNow(selected.id), 'Run queued.')}>{action === `run:${selected.id}` ? 'Queuing…' : 'Run now'}</ApexButton>
          <ApexButton disabled={busy} icon={<PencilSimple size={13} />} onClick={() => openEdit(selected)}>Edit</ApexButton>
          {selected.status === 'active' || selected.status === 'blocked' ? <ApexButton disabled={busy} icon={<Pause size={13} />} onClick={() => void perform(`pause:${selected.id}`, () => onPause(selected.id), 'Schedule paused.')}>{action === `pause:${selected.id}` ? 'Pausing…' : 'Pause'}</ApexButton> : selected.status === 'paused' ? <ApexButton disabled={busy} icon={<ArrowClockwise size={13} />} onClick={() => void perform(`resume:${selected.id}`, () => onResume(selected.id), 'Schedule resumed.')}>{action === `resume:${selected.id}` ? 'Resuming…' : 'Resume'}</ApexButton> : null}
          <ApexButton variant="danger" className="schedule-delete" disabled={busy} icon={<Trash size={13} />} onClick={() => send({ type: 'REQUEST_DELETE', id: selected.id })}>Delete</ApexButton>
        </div>
        {error ? <Banner xstyle={[inspectorStyles.pageInlineError]} status="error" role="alert" className="page-inline-error" title={`Schedule catalog unavailable: ${error}`} /> : null}
        {actionError ? <Banner xstyle={[inspectorStyles.pageInlineError]} status="error" role="alert" className="page-inline-error" title={actionError} /> : null}
        {actionNotice ? <Banner xstyle={[pagesStyles.scheduleActionNotice]} status="success" role="status" className="schedule-action-notice" title={actionNotice} /> : null}
        {selected.blockedReason ? <Banner xstyle={[pagesStyles.scheduleBlocked]} status="warning" role="status" className="schedule-blocked" title="Schedule needs attention" description={selected.blockedReason} /> : null}

        <div className={`schedule-detail__grid ${stylex.props(pagesStyles.scheduleDetailGrid, [responsiveStyles.scheduleDetailGrid, responsiveLayoutStyles.scheduleEditorGrid]).className ?? ""}`}>
          <section className={`schedule-detail__card schedule-detail__card--prompt ${stylex.props(pagesStyles.scheduleDetailCard, [responsiveStyles.scheduleDetailCard, responsiveLayoutStyles.scheduleDetailCard]).className ?? ""}`}><span className={`schedule-detail__eyebrow ${stylex.props(pagesStyles.scheduleDetailEyebrow).className ?? ""}`}>Instruction</span><p>{selected.prompt}</p></section>
          <section className={`schedule-detail__card ${stylex.props(pagesStyles.scheduleDetailCard, [responsiveStyles.scheduleDetailCard, responsiveLayoutStyles.scheduleDetailCard]).className ?? ""}`}><span className={`schedule-detail__eyebrow ${stylex.props(pagesStyles.scheduleDetailEyebrow).className ?? ""}`}>Delivery</span><dl><div><dt>Target</dt><dd>{targetSession?.title ?? project?.name ?? 'Unavailable target'}</dd></div><div><dt>Mode</dt><dd>{selected.target.kind === 'session' ? 'Existing session' : 'New session'}</dd></div><div><dt>Created by</dt><dd>{selected.createdBy}</dd></div></dl></section>
          <section className={`schedule-detail__card ${stylex.props(pagesStyles.scheduleDetailCard, [responsiveStyles.scheduleDetailCard, responsiveLayoutStyles.scheduleDetailCard]).className ?? ""}`}><span className={`schedule-detail__eyebrow ${stylex.props(pagesStyles.scheduleDetailEyebrow).className ?? ""}`}>Cadence</span><dl><div><dt>Timing</dt><dd>{timingLabel(selected.timing)}</dd></div><div><dt>Next run</dt><dd className={stylex.props(pagesStyles.tabularNums).className}>{selected.nextRunAt ? `${formatDateTime(selected.nextRunAt)} · ${formatRelative(selected.nextRunAt)}` : 'None scheduled'}</dd></div>{selected.timing.kind === 'rrule' ? <div><dt>Rule</dt><dd><code>{selected.timing.rrule}</code></dd></div> : null}</dl></section>
          <section className={`schedule-detail__card ${stylex.props(pagesStyles.scheduleDetailCard, [responsiveStyles.scheduleDetailCard, responsiveLayoutStyles.scheduleDetailCard]).className ?? ""}`}><span className={`schedule-detail__eyebrow ${stylex.props(pagesStyles.scheduleDetailEyebrow).className ?? ""}`}>Execution</span><dl><div><dt>Model</dt><dd>{models.find((model) => model.key === selected.execution.model)?.name ?? selected.execution.model}</dd></div><div><dt>Reasoning</dt><dd>{selected.execution.thinking}</dd></div><div><dt>Speed</dt><dd>{selected.execution.speed}</dd></div></dl></section>
        </div>

        <section className={`schedule-history ${stylex.props(pagesStyles.scheduleHistory).className ?? ""}`}>
          <header><div><ClockCounterClockwise size={15} /><h2>Run history</h2></div><span className={stylex.props(pagesStyles.tabularNums).className}>{selected.runs.length} total · latest 8</span></header>
          {recentRuns.length ? <div className={`schedule-history__list ${stylex.props(pagesStyles.scheduleHistoryList).className ?? ""}`}>{recentRuns.map((run) => {
            const runSession = run.sessionId ? sessionMap.get(run.sessionId) : undefined
            return <article key={run.id} className={[`schedule-run schedule-run--${run.status}`, stylex.props(pagesStyles.scheduleRun, [responsiveStyles.scheduleRun, responsiveLayoutStyles.scheduleRun]).className].filter(Boolean).join(' ')}>
              <div className={`schedule-run__icon ${stylex.props(pagesStyles.scheduleRunIcon).className ?? ""}`}>{runIcon(run.status)}</div>
              <div className={`schedule-run__main ${stylex.props(pagesStyles.scheduleRunMain).className ?? ""}`}><div><strong>{run.status}</strong><span>{run.trigger}</span></div><p>{run.error ?? `Scheduled for ${formatRunDate(run.scheduledFor)}`}</p></div>
              <time className={stylex.props(pagesStyles.tabularNums).className} dateTime={run.queuedAt}>{formatRunDate(run.finishedAt ?? run.startedAt ?? run.queuedAt)}</time>
              {run.sessionFile ? <ApexButton variant="quiet" compact endIcon={<CaretRight size={13} />} className={`schedule-session-link ${stylex.props(pagesStyles.scheduleSessionLink, [responsiveStyles.scheduleSessionLink, responsiveLayoutStyles.scheduleSessionLink]).className ?? ""}`} onClick={() => onOpenSession(run.sessionFile!)}>{`Open ${runSession?.title ?? 'session'}`}</ApexButton> : <span className={`schedule-run__no-session ${stylex.props(pagesStyles.scheduleRunNoSession, responsiveStyles.scheduleRunNoSession).className ?? ""}`}>No session</span>}
            </article>
          })}</div> : <div className={`schedule-history__empty ${stylex.props(pagesStyles.scheduleHistoryEmpty).className ?? ""}`}><ClockCounterClockwise size={20} /><p>No runs yet. Run it now or wait for the first occurrence.</p></div>}
        </section>
      </div>
    )
  })() : (
    <div className={`page-container schedule-page ${stylex.props(pagesStyles.pageContainer, pagesStyles.schedulePage, [responsiveStyles.pageContainer, responsiveLayoutStyles.pageContainerPageContainer]).className ?? ""}`}>
      <header className={`page-header schedule-page__header ${stylex.props(pagesStyles.pageHeader, pagesStyles.schedulePageHeader, [responsiveStyles.pageHeader, responsiveLayoutStyles.pageHeaderSchedulePageHeader]).className ?? ""}`}><div><span className={`schedule-page__kicker ${stylex.props(pagesStyles.schedulePageKicker).className ?? ""}`}><span /> Automation desk</span><h1>Scheduled</h1><p className={stylex.props(pagesStyles.prettyText).className}>Unattended {HARNESS_SHORT_NAMES[harness]} work, with every run accounted for.</p></div><ApexButton variant="primary" icon={<Plus size={14} />} onClick={openCreate}>New schedule</ApexButton></header>
      <div className={`schedule-ledger-summary ${stylex.props(pagesStyles.scheduleLedgerSummary, pagesStyles.tabularNums, [responsiveStyles.scheduleLedgerSummary, responsiveLayoutStyles.scheduleLedgerSummary]).className ?? ""}`} aria-label="Schedule summary">
        <span><i className="is-active" /> <strong>{counts.active}</strong> active</span>
        <span><i className="is-paused" /> <strong>{counts.paused}</strong> paused</span>
        <span><i className="is-attention" /> <strong>{counts.attention}</strong> need attention</span>
      </div>
      <div className={`page-tools schedule-tools ${stylex.props(pagesStyles.pageTools, pagesStyles.scheduleTools, [responsiveStyles.pageTools, responsiveLayoutStyles.directoryTools]).className ?? ""}`}><Segmented value={filter} label="Schedule filter" onChange={(value) => send({ type: 'SET_FILTER', filter: value as ScheduleFilter })} options={[{ value: 'active', label: 'Active' }, { value: 'paused', label: 'Paused' }, { value: 'attention', label: 'Needs attention' }, { value: 'all', label: 'All' }]} /><span className={stylex.props(pagesStyles.tabularNums).className}>{visible.length} {visible.length === 1 ? 'schedule' : 'schedules'}</span></div>
      {error ? <Banner xstyle={[inspectorStyles.pageInlineError]} status="error" role="alert" className="page-inline-error" title={`Schedule catalog unavailable: ${error}`} /> : null}
      {actionError ? <Banner xstyle={[inspectorStyles.pageInlineError]} status="error" role="alert" className="page-inline-error" title={actionError} /> : null}
      {visible.length ? <div className={`schedule-ledger ${stylex.props(pagesStyles.scheduleLedger).className ?? ""}`}>{visible.map((item, index) => {
        const project = projectMap.get(item.target.projectId)
        const targetSession = item.target.kind === 'session' ? sessionMap.get(item.target.sessionId) : undefined
        return <motion.button layout={instant ? false : 'position'} layoutDependency={index} transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }} type="button" key={item.id} className={`schedule-row ${stylex.props(pagesStyles.scheduleRow, [responsiveStyles.scheduleRow, responsiveLayoutStyles.scheduleRow]).className ?? ""}`} onClick={() => send({ type: 'SELECT_SCHEDULE', id: item.id })} aria-label={`Open ${item.title}`}>
          <span className={[`schedule-row__status schedule-row__status--${needsAttention(item) ? 'attention' : item.status}`, stylex.props(pagesStyles.scheduleRowStatus, (needsAttention(item) ? false : item.status === "paused") && pagesStyles.scheduleRowStatusPaused, (needsAttention(item) ? false : item.status === "completed") && pagesStyles.scheduleRowStatusCompleted, needsAttention(item) && pagesStyles.scheduleRowStatusAttention, [responsiveStyles.scheduleRowStatus, responsiveLayoutStyles.scheduleRowStatus]).className].filter(Boolean).join(' ')}>{statusIcon(item)}</span>
          <span className={`schedule-row__main ${stylex.props(pagesStyles.scheduleRowMain).className ?? ""}`}><span><strong>{item.title}</strong><i className={[`schedule-state schedule-state--${needsAttention(item) ? 'attention' : item.status}`, stylex.props(pagesStyles.scheduleState, (needsAttention(item) ? false : item.status === "paused") && pagesStyles.scheduleStatePaused, (needsAttention(item) ? false : item.status === "completed") && pagesStyles.scheduleStateCompleted, needsAttention(item) && pagesStyles.scheduleStateAttention, (needsAttention(item) ? false : item.status === "blocked") && pagesStyles.scheduleStateBlocked).className].filter(Boolean).join(' ')}>{statusLabel(item)}</i></span><small>{item.prompt}</small><span className={`schedule-row__tags ${stylex.props(pagesStyles.scheduleRowTags).className ?? ""}`}><span><Kanban size={11} />{targetSession?.title ?? project?.name ?? 'Unavailable target'}</span><span><Repeat size={11} />{timingLabel(item.timing)}</span><span><Gauge size={11} />{models.find((model) => model.key === item.execution.model)?.name ?? item.execution.model}</span></span></span>
          <span className={`schedule-row__next ${stylex.props(pagesStyles.scheduleRowNext, pagesStyles.tabularNums, [responsiveStyles.scheduleRowNext, responsiveLayoutStyles.scheduleRowNext]).className ?? ""}`}><small>Next</small><strong>{item.nextRunAt ? formatDateTime(item.nextRunAt) : '—'}</strong><span>{item.nextRunAt ? formatRelative(item.nextRunAt) : 'No future run'}</span></span>
          <CaretRight className={`schedule-row__chevron ${stylex.props(pagesStyles.scheduleRowChevron, responsiveStyles.scheduleRowChevron).className ?? ""}`} size={16} />
        </motion.button>
      })}</div> : <EmptyState icon={<CalendarDots size={24} />} title={filter === 'all' ? 'No scheduled work' : `No ${filter === 'attention' ? 'schedules need attention' : `${filter} schedules`}`} action={schedules.length ? undefined : <ApexButton variant="primary" icon={<Plus size={13} />} onClick={openCreate}>Create schedule</ApexButton>}>{schedules.length ? 'Choose another filter to see the rest of your automation ledger.' : `Create a schedule and ${HARNESS_SHORT_NAMES[harness]} will bring every result back here.`}</EmptyState>}
    </div>
  )

  return (
    <motion.div layoutScroll className={`page scroll-area ${stylex.props(baseStyles.scrollArea, pagesStyles.page).className ?? ""}`}>
      <SurfaceSwap contentKey={selected ? `detail:${selected.id}` : 'ledger'} instant={instant}>{viewContent}</SurfaceSwap>
      <AnimatePresence initial={false}>
        {editorModal}
        {discard && (
          <Modal key="discard" title="Discard schedule changes?" onClose={cancelConfirmation} footer={<>
            <ApexButton variant="quiet" onClick={cancelConfirmation}>Keep editing</ApexButton>
            <ApexButton variant="danger" onClick={() => send({ type: 'CLOSE_EDITOR' })}>Discard changes</ApexButton>
          </>}>
            Your unsaved changes will be lost.
          </Modal>
        )}
        {deletion && (
          <Modal key={`delete:${deletion.id}`} title={`Delete “${deletion.title}”?`} onClose={cancelConfirmation} footer={<>
            <ApexButton variant="quiet" onClick={cancelConfirmation}>Cancel</ApexButton>
            <ApexButton variant="danger" disabled={rowRunning} onClick={() => {
              void perform(`delete:${deletion.id}`, () => onDelete(deletion.id), 'Schedule deleted.', true)
            }}>Delete schedule</ApexButton>
          </>}>
            Run history for this schedule will no longer be available here.
          </Modal>
        )}
      </AnimatePresence>
    </motion.div>
  )
}

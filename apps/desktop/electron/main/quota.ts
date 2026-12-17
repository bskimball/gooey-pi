import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { access, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { windowsPathDirs } from 'apex-core/pi-harness'
import type { ProviderQuotaCard, QuotaHistorySample, QuotaModelGate, QuotaOverview, QuotaPaceStatus, QuotaWindow } from 'apex-core/types/api'
import * as Effect from 'effect/Effect'
import * as Option from 'effect/Option'
import * as Result from 'effect/Result'
import * as Schema from 'effect/Schema'
import { initialTransition, transition, type SnapshotFrom } from 'xstate'
import { safeChildEnvironment } from './process-utils'
import { computeQuotaWindow, DAY_MS, emptyDailyUsage, emptyLocalUsage, QuotaSessionScanner, SHORT_WINDOW_MS, WEEK_MS } from './quota-analytics'
import { quotaLifecycleMachine, type QuotaRefreshResult } from './quota-lifecycle-machine'
import { readGrokQuota } from './quota-grok'
import { codexHeaders, CodexResets, type ConfirmReset } from './quota-resets'

export { computeQuotaWindow } from './quota-analytics'

const MINUTE_MS = 60_000
const OPENAI_URL = 'https://chatgpt.com/backend-api/wham/usage'
const ANTHROPIC_URL = 'https://api.anthropic.com/api/oauth/usage'
const ANTHROPIC_EXPIRED = 'Claude OAuth token expired — run `claude` or re-authenticate to resume live sync.'
const AGY_UNAVAILABLE = 'Install or update the Antigravity CLI, sign in, and run `agy usage --json` to check live quota.'
const AGY_PROBE_TIMEOUT_MS = 5000
const officialProviders = { openai: 'OpenAI', anthropic: 'Anthropic', meta: 'Meta Muse', google: 'Google Antigravity', xai: 'Grok' }
type OfficialProvider = keyof typeof officialProviders

const localProviders = {
  google: { name: officialProviders.google, note: AGY_UNAVAILABLE },
  xai: { name: officialProviders.xai, note: 'Quota not reported.' },
}

type Observation = Pick<ProviderQuotaCard, 'planLabel' | 'limitReached' | 'weeklyWindow' | 'shortWindow' | 'extraWindows' | 'modelGates' | 'availableResets'> & {
  observedAtMs: number
}
type Probe = { state: 'live'; observation: Observation } | { state: 'auth_expired' | 'unavailable'; note: string }
type CompactObservation = QuotaHistorySample['providers'][string]
type ExecUsage = (signal: AbortSignal) => Promise<string>

interface QuotaMonitorOptions {
  historyPath: string
  homeDir?: string
  agentDir?: string
  now?: () => number
  fetchImpl?: typeof fetch
  execMuse?: ExecUsage
  execAgy?: ExecUsage
}

// Keep usable siblings when an optional field or collection entry is malformed.
const nullableValue = <S extends Schema.Constraint>(schema: S) => Schema.NullOr(schema).pipe(Schema.catchDecoding(() => Effect.succeed(Option.some(null))))
const optionalField = <S extends Schema.Constraint>(schema: S) => Schema.optionalKey(nullableValue(schema))
const nonBlankText = Schema.String.check(Schema.makeFilter((value) => value.trim().length > 0))

// Effect 4 exposes the Either-style synchronous decoder as decodeUnknownResult.
const decoder = <S extends Schema.ConstraintDecoder<unknown>>(schema: S) => {
  const decode = Schema.decodeUnknownResult(schema)
  return (input: unknown) => Result.getOrUndefined(decode(input))
}

const compactObservation = Schema.Struct({
  observedAtMs: optionalField(Schema.Finite),
  weeklyUsedPercent: optionalField(Schema.Finite),
  shortUsedPercent: optionalField(Schema.Finite),
  resetAtMs: optionalField(Schema.Finite),
})
const historySample = Schema.Struct({ timestampMs: Schema.Finite, providers: Schema.Record(Schema.String, nullableValue(compactObservation)) })
const decodeHistory = decoder(Schema.fromJsonString(Schema.Array(nullableValue(historySample))))
const snapshotWindow = Schema.Struct({
  kind: Schema.Literals(['weekly', 'rolling', 'model', 'billing']),
  label: nonBlankText,
  usedPercent: Schema.Finite,
  windowDurationMs: optionalField(Schema.Finite),
  resetAtMs: optionalField(Schema.Finite),
})
const snapshotCard = Schema.Struct({
  id: Schema.String,
  observedAtMs: optionalField(Schema.Finite),
  limitReached: optionalField(Schema.Boolean),
  planLabel: optionalField(nonBlankText),
  weeklyWindow: optionalField(snapshotWindow),
  shortWindow: optionalField(snapshotWindow),
  extraWindows: optionalField(Schema.Array(nullableValue(snapshotWindow))),
})
const snapshotSchema = Schema.Union([historySample, Schema.Struct({ updatedAtMs: optionalField(Schema.Finite), providers: Schema.Array(nullableValue(snapshotCard)) })])
const decodeSnapshot = decoder(Schema.fromJsonString(snapshotSchema))

const openAiWindow = Schema.Struct({
  used_percent: Schema.Finite,
  limit_window_seconds: optionalField(Schema.Finite),
  reset_at: optionalField(Schema.Finite),
})
const openAiModelGate = nullableValue(
  Schema.Struct({
    model_id: optionalField(nonBlankText),
    available: Schema.Boolean,
    available_at: optionalField(Schema.Union([Schema.Finite, Schema.String])),
  }),
)
const decodeOpenAi = decoder(
  Schema.Struct({
    plan_type: optionalField(nonBlankText),
    rate_limit_reset_credits: optionalField(Schema.Struct({ available_count: Schema.Finite })),
    rate_limit: optionalField(
      Schema.Struct({
        limit_reached: optionalField(Schema.Boolean),
        primary_window: optionalField(openAiWindow),
        secondary_window: optionalField(openAiWindow),
      }),
    ),
    model_usage: optionalField(Schema.Union([Schema.Array(openAiModelGate), Schema.Record(Schema.String, openAiModelGate)])),
  }),
)
const anthropicWindow = optionalField(
  Schema.Struct({
    utilization: Schema.Finite,
    resets_at: optionalField(Schema.String),
  }),
)
const decodeAnthropic = decoder(
  Schema.Struct({
    five_hour: anthropicWindow,
    seven_day: anthropicWindow,
    seven_day_opus: anthropicWindow,
    seven_day_sonnet: anthropicWindow,
  }),
)
const decodeMuse = decoder(
  Schema.fromJsonString(
    Schema.Struct({
      reason: optionalField(Schema.String),
      allowance: Schema.NullOr(
        Schema.Struct({
          asOfMs: optionalField(Schema.Finite),
          tier: optionalField(nonBlankText),
          weekly: optionalField(
            Schema.Struct({
              usedPercent: Schema.Finite,
              resetsAtMs: optionalField(Schema.Finite),
            }),
          ),
          window: optionalField(
            Schema.Struct({
              usedPercent: Schema.Finite,
              resetsAtMs: optionalField(Schema.Finite),
              windowDurationMs: optionalField(Schema.Finite),
            }),
          ),
        }),
      ),
    }),
  ),
)
const agyBucket = nullableValue(
  Schema.Struct({
    id: nonBlankText,
    window: Schema.Literals(['weekly', '5h']),
    remaining_fraction: Schema.Finite.check(Schema.makeFilter((value) => value >= 0 && value <= 1)),
    reset_time: optionalField(Schema.String),
  }),
)
const agyGroup = nullableValue(Schema.Struct({ name: nonBlankText, buckets: Schema.Array(agyBucket) }))
const decodeAgy = decoder(
  Schema.fromJsonString(
    Schema.Struct({
      status: Schema.Literal('SUCCESS'),
      command: Schema.Struct({ name: Schema.Literal('usage'), data: Schema.Struct({ groups: Schema.Array(agyGroup) }) }),
    }),
  ),
)
const decodeCodexAuth = decoder(
  Schema.fromJsonString(
    Schema.Struct({
      tokens: Schema.Struct({ access_token: nonBlankText, account_id: optionalField(nonBlankText) }),
    }),
  ),
)
const decodeClaudeAuth = decoder(
  Schema.fromJsonString(
    Schema.Struct({
      claudeAiOauth: Schema.Struct({ accessToken: optionalField(nonBlankText), expiresAt: optionalField(Schema.Finite) }),
    }),
  ),
)
const decodePiAuth = decoder(Schema.fromJsonString(Schema.Struct({ anthropic: Schema.Struct({ access: nonBlankText }) })))

const finite = (input: number) => (Number.isFinite(input) ? input : null)
const isoTime = (input: string | null | undefined) => (input == null ? null : finite(Date.parse(input)))
const secondsToMs = (input: number | null | undefined) => (input == null ? null : finite(input * 1000))

async function readJson<A>(path: string, decode: (input: unknown) => A | undefined, signal: AbortSignal): Promise<A | undefined> {
  signal.throwIfAborted()
  const input = await readFile(path, { encoding: 'utf8', signal }).catch(() => undefined)
  signal.throwIfAborted()
  return decode(input)
}

function emptyObservation() {
  return { planLabel: null, limitReached: false, weeklyWindow: null, shortWindow: null, extraWindows: [], modelGates: [] } satisfies Omit<Observation, 'observedAtMs'>
}

function makeWindow(label: string, kind: QuotaWindow['kind'], usedPercent: number, duration: number, resetAtMs: number | null, nowMs: number, limitReached = false) {
  return computeQuotaWindow({ label, kind, usedPercent, windowDurationMs: duration, resetAtMs, nowMs, limitReached })
}

function makeObservation(observedAtMs: number, planLabel: string | null, windows: QuotaWindow[], modelGates: QuotaModelGate[] = [], limitReached = false): Observation {
  const weeklyWindow = windows.find((window) => window.kind === 'weekly') ?? null
  const shortWindow = windows.find((window) => window.kind === 'rolling') ?? null
  return { observedAtMs, planLabel, limitReached, weeklyWindow, shortWindow, extraWindows: windows.filter((window) => window !== weeklyWindow && window !== shortWindow), modelGates }
}

function parseOpenAi(value: unknown, nowMs: number): Observation | null {
  const data = decodeOpenAi(value)
  if (!data) return null
  const { rate_limit: rateLimit, model_usage: models } = data
  const limitReached = rateLimit?.limit_reached === true
  const windows = [rateLimit?.primary_window, rateLimit?.secondary_window].flatMap((window) => {
    if (!window) return []
    const duration = secondsToMs(window.limit_window_seconds) ?? 0
    const weekly = duration >= 3 * DAY_MS
    return [makeWindow(weekly ? 'Weekly' : 'Rolling', weekly ? 'weekly' : 'rolling', window.used_percent, duration, secondsToMs(window.reset_at), nowMs, limitReached)]
  })
  const modelEntries: [string, typeof openAiModelGate.Type][] = Object.entries(models ?? {})
  const gates = modelEntries.flatMap(([key, model]) => {
    const modelId = model?.model_id ?? (!Array.isArray(models) && key.trim() ? key : null)
    if (!model || !modelId) return []
    const at = model.available_at
    return [{ modelId, available: model.available, availableAtMs: typeof at === 'number' ? secondsToMs(at) : isoTime(at) }]
  })
  const count = data.rate_limit_reset_credits?.available_count
  const observation = makeObservation(nowMs, data.plan_type ?? null, windows, gates, limitReached)
  if (count !== undefined && Number.isSafeInteger(count) && count >= 0) return { ...observation, availableResets: count }
  return windows.length || gates.length || limitReached ? observation : null
}

function parseAnthropic(value: unknown, nowMs: number): Observation | null {
  const data = decodeAnthropic(value)
  if (!data) return null
  const windows: QuotaWindow[] = []
  for (const [key, label, kind, duration] of [
    ['five_hour', '5-hour', 'rolling', SHORT_WINDOW_MS],
    ['seven_day', 'Weekly', 'weekly', WEEK_MS],
    ['seven_day_opus', 'Opus weekly', 'model', WEEK_MS],
    ['seven_day_sonnet', 'Sonnet weekly', 'model', WEEK_MS],
  ] as const) {
    const window = data[key]
    if (window) windows.push(makeWindow(label, kind, window.utilization, duration, isoTime(window.resets_at), nowMs))
  }
  return windows.length ? makeObservation(nowMs, null, windows) : null
}

function parseMuse(value: string, nowMs: number): Probe | null {
  const data = decodeMuse(value)
  if (!data) return null
  const { allowance, reason } = data
  if (!allowance) {
    return reason === 'server_sent_no_usage'
      ? { state: 'unavailable', note: "Muse didn't report quota for this subscription. Check again after using Muse." }
      : null
  }
  const { weekly, window: short } = allowance
  const windows: QuotaWindow[] = []
  if (weekly) windows.push(makeWindow('Weekly', 'weekly', weekly.usedPercent, WEEK_MS, weekly.resetsAtMs ?? null, nowMs))
  if (short) windows.push(makeWindow('5-hour', 'rolling', short.usedPercent, short.windowDurationMs ?? SHORT_WINDOW_MS, short.resetsAtMs ?? null, nowMs))
  const observedAtMs = allowance.asOfMs != null && allowance.asOfMs >= 0 && allowance.asOfMs <= nowMs ? allowance.asOfMs : nowMs
  return windows.length ? { state: 'live', observation: makeObservation(observedAtMs, allowance.tier ?? null, windows) } : null
}

function parseAgy(value: string, nowMs: number): Observation | null {
  const groups = decodeAgy(value)?.command.data.groups ?? []
  const windows = groups.flatMap((group) => {
    if (!group) return []
    return group.buckets.flatMap((bucket) => {
      if (!bucket) return []
      const weekly = bucket.window === 'weekly'
      // Only the same buckets may contribute to the provider's history series.
      const kind = weekly ? (bucket.id === 'gemini-weekly' ? 'weekly' : 'model') : bucket.id === 'gemini-5h' ? 'rolling' : 'model'
      return [makeWindow(`${group.name} · ${weekly ? 'Weekly' : '5-hour'}`, kind, (1 - bucket.remaining_fraction) * 100, weekly ? WEEK_MS : SHORT_WINDOW_MS, isoTime(bucket.reset_time), nowMs)]
    })
  })
  return windows.length ? makeObservation(nowMs, null, windows) : null
}

const execFileAsync = promisify(execFile)
async function runAgy(homeDir: string, signal: AbortSignal): Promise<string> {
  const env = safeChildEnvironment()
  const windows = process.platform === 'win32'
  const dirs = windows ? windowsPathDirs(env) : (env.PATH ?? '').split(delimiter)
  if (windows && env.LOCALAPPDATA) dirs.push(join(env.LOCALAPPDATA, 'agy', 'bin'))
  if (!windows) dirs.push(join(homeDir, '.local', 'bin'))
  for (const dir of dirs) {
    signal.throwIfAborted()
    if (!isAbsolute(dir)) continue
    const executable = join(dir, windows ? 'agy.exe' : 'agy')
    try {
      if (!(await stat(executable)).isFile()) continue
      await access(executable, constants.X_OK)
    } catch {
      continue
    }
    signal.throwIfAborted()
    const { stdout } = await execFileAsync(executable, ['usage', '--json'], {
      cwd: homeDir,
      env,
      signal,
      shell: false,
      windowsHide: true,
      timeout: 5000,
      maxBuffer: 64 * 1024,
      encoding: 'utf8',
    })
    return stdout
  }
  throw new Error('Antigravity CLI unavailable')
}

async function runMuse(signal: AbortSignal): Promise<string> {
  let executable = process.env.PI_MUSE_BINARY?.trim()
  if (!executable && process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const dir = join(process.env.LOCALAPPDATA, 'Programs', 'muse')
    const version = (await readFile(join(dir, '.muse-version'), { encoding: 'utf8', signal })).trim()
    if (/^[0-9]+\.[0-9]+\.[0-9]+-R[0-9]+(?:\.[0-9]+)?$/.test(version)) executable = join(dir, `muse-bin-${version}.exe`)
  }
  if (!executable && process.platform === 'win32') throw new Error('Muse binary unavailable')
  signal.throwIfAborted()
  const { stdout } = await execFileAsync(executable ?? 'muse', ['usage', '--json'], {
    signal,
    shell: false,
    windowsHide: true,
    timeout: 5000,
    maxBuffer: 64 * 1024,
    encoding: 'utf8',
  })
  return stdout
}

function parseSample(input: typeof historySample.Type | null): QuotaHistorySample | null {
  if (!input) return null
  const percent = (value: number | null | undefined) => (value == null ? null : Math.max(0, Math.min(100, value)))
  const parsed = Object.entries(input.providers).flatMap(([id, observation]) => {
    if (!observation) return []
    const weeklyUsedPercent = percent(observation.weeklyUsedPercent)
    const shortUsedPercent = percent(observation.shortUsedPercent)
    if (weeklyUsedPercent === null && shortUsedPercent === null) return []
    const observed = observation.observedAtMs
    return [[id, { weeklyUsedPercent, shortUsedPercent, resetAtMs: observation.resetAtMs ?? null, ...(observed != null && observed >= 0 ? { observedAtMs: observed } : {}) }] as const]
  })
  return parsed.length ? { timestampMs: input.timestampMs, providers: Object.fromEntries(parsed) } : null
}

function fromCompact(value: CompactObservation, observedAtMs: number, nowMs: number): Observation {
  const weeklyWindow = value.weeklyUsedPercent === null ? null : makeWindow('Weekly', 'weekly', value.weeklyUsedPercent, WEEK_MS, value.resetAtMs, nowMs)
  // The compact history format stores only one reset. Do not assign the weekly reset to both windows.
  const shortWindow = value.shortUsedPercent === null ? null : makeWindow('Rolling', 'rolling', value.shortUsedPercent, SHORT_WINDOW_MS, weeklyWindow ? null : value.resetAtMs, nowMs)
  return { ...emptyObservation(), observedAtMs: value.observedAtMs ?? observedAtMs, weeklyWindow, shortWindow }
}

function fromSnapshot(snapshot: typeof snapshotSchema.Type | undefined, id: OfficialProvider, nowMs: number): Observation | null {
  if (!snapshot) return null
  if ('timestampMs' in snapshot) {
    const compact = parseSample(snapshot)
    const summary = compact?.providers[id]
    return compact && summary ? fromCompact(summary, compact.timestampMs, nowMs) : null
  }
  for (const card of snapshot.providers) {
    if (card?.id !== id) continue
    const observedAtMs = card.observedAtMs ?? snapshot.updatedAtMs
    if (observedAtMs == null) continue
    const limitReached = card.limitReached === true
    const windows = [card.weeklyWindow, card.shortWindow, ...(card.extraWindows ?? [])].flatMap((window) =>
      window ? [makeWindow(window.label, window.kind, window.usedPercent, window.windowDurationMs ?? 0, window.resetAtMs ?? null, nowMs, limitReached)] : [],
    )
    if (windows.length) return makeObservation(observedAtMs, card.planLabel ?? null, windows, [], limitReached)
  }
  return null
}

function overallPace(providers: ProviderQuotaCard[]): QuotaPaceStatus {
  const statuses = new Set(providers.map((provider) => (provider.limitReached ? 'exhausted' : provider.weeklyWindow?.paceStatus)))
  for (const status of ['exhausted', 'burning_fast', 'on_track', 'under_pace'] as const) {
    if (statuses.has(status)) return status
  }
  return 'unknown'
}

export class QuotaMonitorService {
  private readonly homeDir: string
  private readonly agentDir: string
  private readonly now: () => number
  private readonly fetchImpl: typeof fetch
  private readonly execMuse: ExecUsage
  private readonly execAgy: ExecUsage
  private readonly scanner: QuotaSessionScanner
  private readonly resets = new CodexResets()
  private readonly listeners = new Set<(overview: QuotaOverview) => void>()
  private readonly observations = new Map<OfficialProvider, Observation>()
  private lifecycle: SnapshotFrom<typeof quotaLifecycleMachine>
  private timer?: ReturnType<typeof setInterval>
  private initialPoll?: ReturnType<typeof setTimeout>
  private readonly shutdown = new AbortController()
  private historyLoaded = false

  constructor(private readonly options: QuotaMonitorOptions) {
    this.homeDir = options.homeDir ?? homedir()
    this.agentDir = options.agentDir ?? join(this.homeDir, '.pi', 'agent')
    this.now = options.now ?? Date.now
    this.fetchImpl = options.fetchImpl ?? fetch
    this.execMuse = options.execMuse ?? runMuse
    this.execAgy = options.execAgy ?? ((signal) => runAgy(this.homeDir, signal))
    this.scanner = new QuotaSessionScanner(join(this.agentDir, 'sessions'))
    const nowMs = this.now()
    const [lifecycle] = initialTransition(quotaLifecycleMachine, {
      updatedAtMs: nowMs,
      refreshing: false,
      overallPaceStatus: 'unknown',
      providers: [this.officialCard('openai', 'unavailable'), this.officialCard('anthropic', 'unavailable'), this.officialCard('meta', 'unavailable'), this.localCard('google'), this.localCard('xai')],
      history: [],
      dailyLocalUsage: emptyDailyUsage(nowMs),
      totals7d: { messages: 0, totalTokens: 0, estimatedCostUsd: 0, activeProviders: 0 },
    })
    this.lifecycle = lifecycle
  }

  getOverview(): QuotaOverview {
    return this.lifecycle.context.overview
  }

  refresh(): Promise<QuotaOverview> {
    if (this.lifecycle.matches('disposed')) return Promise.resolve(this.getOverview())
    // An explicit refresh during startup also satisfies the first scheduled poll.
    clearTimeout(this.initialPoll)
    this.initialPoll = undefined
    const { pending } = this.lifecycle.context
    if (pending) return pending
    this.advance({ type: 'START' })

    // Register the shared promise before a listener can call refresh() again.
    const signal = this.shutdown.signal
    const refresh = Promise.resolve()
      .then(() => {
        if (signal.aborted) return
        this.emitChanged()
        if (!signal.aborted) return Effect.runPromise(this.update(this.now()), { signal })
      })
      .then(
        (overview) => {
          if (!overview || this.lifecycle.matches('disposed')) return this.getOverview()
          this.advance({ type: 'SUCCEEDED', overview })
          const result = this.getOverview()
          this.emitChanged()
          return result
        },
        (error: unknown) => {
          if (this.lifecycle.matches('disposed')) return this.getOverview()
          this.advance({ type: 'FAILED' })
          this.emitChanged()
          throw error
        },
      )
    this.advance({ type: 'REFRESH', pending: refresh })
    return refresh
  }

  useCodexReset(confirm: ConfirmReset) {
    const card = this.getOverview().providers.find((p) => p.id === 'openai')
    return this.resets.redeem({
      isCurrent: () => card?.probeState === 'live' && Boolean(card.availableResets) && !this.getOverview().refreshing && this.getOverview().providers.includes(card),
      readCredentials: async () => (await readJson(join(this.homeDir, '.codex', 'auth.json'), decodeCodexAuth, this.shutdown.signal))?.tokens,
      confirm, fetch: this.fetchImpl, now: this.now, signal: this.shutdown.signal,
      refresh: async () => {
        // A probe started before the POST could still report the old balance.
        await this.lifecycle.context.pending?.catch(() => undefined)
        await this.refresh()
      },
    })
  }

  onChanged(listener: (overview: QuotaOverview) => void): () => void {
    if (!this.lifecycle.matches('disposed')) this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  start(initialDelayMs = 0): void {
    if (this.timer || this.lifecycle.matches('disposed')) return
    const poll = () => {
      void this.refresh().catch(() => undefined)
    }
    this.timer = setInterval(poll, 15 * MINUTE_MS)
    this.timer.unref()
    if (initialDelayMs > 0) {
      this.initialPoll = setTimeout(poll, initialDelayMs)
      this.initialPoll.unref()
    } else {
      poll()
    }
  }

  dispose(): void {
    if (this.lifecycle.matches('disposed')) return
    this.advance({ type: 'DISPOSE' })
    clearTimeout(this.initialPoll)
    this.initialPoll = undefined
    clearInterval(this.timer)
    this.timer = undefined
    this.listeners.clear()
    this.shutdown.abort()
  }

  private advance(event: Parameters<typeof quotaLifecycleMachine.transition>[1]): void {
    const [lifecycle] = transition(quotaLifecycleMachine, this.lifecycle, event)
    this.lifecycle = lifecycle
  }

  private emitChanged(): void {
    const overview = this.getOverview()
    for (const listener of this.listeners) listener(overview)
  }

  private officialCard(id: OfficialProvider, probeState: ProviderQuotaCard['probeState'], statusNote: string | null = null, observation?: Observation): ProviderQuotaCard {
    return {
      id,
      name: officialProviders[id],
      trackingMode: 'official_quota',
      probeState,
      statusNote,
      ...emptyObservation(),
      observedAtMs: null,
      ...observation,
      ...(probeState !== 'live' && { availableResets: undefined }),
      localUsage: emptyLocalUsage(),
    }
  }

  private localCard(id: string, note?: string): ProviderQuotaCard {
    const local = id === 'google' || id === 'xai' ? localProviders[id] : null
    return {
      id,
      name: local?.name ?? id,
      trackingMode: 'local_activity',
      probeState: 'local_only',
      statusNote: note ?? local?.note ?? 'Local session activity only; no supported quota probe is available.',
      observedAtMs: null,
      ...emptyObservation(),
      localUsage: emptyLocalUsage(),
    }
  }

  private async request(
    url: typeof OPENAI_URL | typeof ANTHROPIC_URL,
    headers: Record<string, string>,
    parse: (value: unknown, nowMs: number) => Observation | null,
    nowMs: number,
    expiredNote: string,
    signal: AbortSignal,
  ): Promise<Probe> {
    const unavailable: Probe = { state: 'unavailable', note: 'The quota probe is currently unavailable.' }
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(5000)])
    try {
      requestSignal.throwIfAborted()
      // Never follow redirects with provider credentials, even to another HTTPS host.
      const response = await this.fetchImpl(url, { headers, redirect: 'error', signal: requestSignal })
      requestSignal.throwIfAborted()
      if (response.status === 401 || response.status === 403) return { state: 'auth_expired', note: expiredNote }
      if (!response.ok) return unavailable
      const payload: unknown = await response.json()
      requestSignal.throwIfAborted()
      const observation = parse(payload, nowMs)
      return observation ? { state: 'live', observation } : unavailable
    } catch {
      signal.throwIfAborted()
      return unavailable
    }
  }

  private async probeOpenAi(nowMs: number, signal: AbortSignal): Promise<Probe> {
    const auth = await readJson(join(this.homeDir, '.codex', 'auth.json'), decodeCodexAuth, signal)
    if (!auth) return { state: 'unavailable', note: 'Sign in to Codex to enable live quota sync.' }
    const result = await this.request(OPENAI_URL, codexHeaders(auth.tokens), parseOpenAi, nowMs, 'Codex OAuth token expired. Sign in to Codex again to resume live sync.', signal)
    this.resets.observe(auth.tokens, result.state === 'live' ? result.observation.availableResets : undefined)
    return result
  }

  private async probeAnthropic(nowMs: number, signal: AbortSignal): Promise<Probe> {
    const auth = await readJson(join(this.homeDir, '.claude', '.credentials.json'), decodeClaudeAuth, signal)
    const { expiresAt, accessToken: claudeToken } = auth?.claudeAiOauth ?? {}
    const token = (expiresAt != null && expiresAt > nowMs ? claudeToken : null) ?? (await readJson(join(this.agentDir, 'auth.json'), decodePiAuth, signal))?.anthropic.access
    if (!token)
      return claudeToken && expiresAt != null && expiresAt <= nowMs
        ? { state: 'auth_expired', note: ANTHROPIC_EXPIRED }
        : { state: 'unavailable', note: 'Sign in to Claude to enable live quota sync.' }
    return this.request(
      ANTHROPIC_URL,
      {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'anthropic-beta': 'oauth-2025-04-20',
        'User-Agent': 'claude-code/2.1.0',
      },
      parseAnthropic,
      nowMs,
      ANTHROPIC_EXPIRED,
      signal,
    )
  }

  private async probeGrok(nowMs: number, signal: AbortSignal): Promise<Probe> {
    const result = await readGrokQuota(this.agentDir, this.fetchImpl, nowMs, signal)
    return 'windows' in result ? { state: 'live', observation: makeObservation(nowMs, null, result.windows) } : { state: 'unavailable', note: result.note }
  }

  private async probeMuse(nowMs: number, signal: AbortSignal): Promise<Probe> {
    try {
      signal.throwIfAborted()
      const output = await this.execMuse(signal)
      signal.throwIfAborted()
      const probe = parseMuse(output, nowMs)
      if (probe) return probe
    } catch {
      signal.throwIfAborted()
      // Missing binary and bad output both leave live quota unavailable.
    }
    return { state: 'unavailable', note: 'Run `muse usage --json` to verify Muse quota is available locally.' }
  }

  private async probeAgy(nowMs: number, signal: AbortSignal): Promise<Probe> {
    try {
      signal.throwIfAborted()
      const output = await this.execAgy(signal)
      signal.throwIfAborted()
      const observation = parseAgy(output, nowMs)
      if (observation) return { state: 'live', observation }
    } catch {
      signal.throwIfAborted()
    }
    return { state: 'unavailable', note: AGY_UNAVAILABLE }
  }

  private update(nowMs: number) {
    return Effect.gen({ self: this }, function* () {
      const [openai, anthropic, meta, google, xai, activity, parsed] = yield* Effect.all(
        [
          Effect.tryPromise({ try: (signal) => this.probeOpenAi(nowMs, signal), catch: (error) => error }),
          Effect.tryPromise({ try: (signal) => this.probeAnthropic(nowMs, signal), catch: (error) => error }),
          Effect.tryPromise({ try: (signal) => this.probeMuse(nowMs, signal), catch: (error) => error }),
          Effect.timeoutOrElse(Effect.tryPromise({ try: (signal) => this.probeAgy(nowMs, signal), catch: (error) => error }), {
            duration: AGY_PROBE_TIMEOUT_MS,
            orElse: () => Effect.succeed<Probe>({ state: 'unavailable', note: AGY_UNAVAILABLE }),
          }),
          Effect.tryPromise({ try: (signal) => this.probeGrok(nowMs, signal), catch: (error) => error }),
          Effect.tryPromise({ try: (signal) => this.scanner.scan(nowMs, signal), catch: (error) => error }),
          this.historyLoaded
            ? Effect.succeed(this.getOverview().history)
            : Effect.tryPromise({
                try: async (signal) => {
                  const samples = await readJson(this.options.historyPath, decodeHistory, signal)
                  return (samples ?? []).map(parseSample).filter((sample) => sample !== null)
                },
                catch: (error) => error,
              }),
        ],
        { concurrency: 'unbounded' },
      )
      const probes = { openai, anthropic, meta, google, xai }
      const snapshot = Object.values(probes).some((probe) => probe.state !== 'live')
        ? yield* Effect.tryPromise({
            try: (signal) => readJson(join(this.agentDir, 'harness', 'quota-snapshot.json'), decodeSnapshot, signal),
            catch: (error) => error,
          })
        : undefined
      return this.buildOverview(nowMs, probes, activity, parsed, snapshot)
    })
  }

  private buildOverview(
    nowMs: number,
    probes: Record<OfficialProvider, Probe>,
    activity: Awaited<ReturnType<QuotaSessionScanner['scan']>>,
    parsed: QuotaHistorySample[],
    snapshot: typeof snapshotSchema.Type | undefined,
  ): QuotaRefreshResult {
    const history = parsed.filter((sample) => sample.timestampMs >= nowMs - 14 * DAY_MS && sample.timestampMs <= nowMs).sort((a, b) => a.timestampMs - b.timestampMs)
    const providers: ProviderQuotaCard[] = []
    const sampled = new Map<OfficialProvider, CompactObservation>()
    for (const id of ['openai', 'anthropic', 'meta', 'google', 'xai'] as const) {
      const probe = probes[id]
      if (probe.state === 'live') {
        const observation = probe.observation
        this.observations.set(id, observation)
        const { weeklyWindow, shortWindow } = observation
        if (weeklyWindow || shortWindow)
          sampled.set(id, {
            ...(id === 'meta' ? { observedAtMs: observation.observedAtMs } : {}),
            weeklyUsedPercent: weeklyWindow?.usedPercent ?? null,
            shortUsedPercent: shortWindow?.usedPercent ?? null,
            resetAtMs: weeklyWindow ? weeklyWindow.resetAtMs : (shortWindow?.resetAtMs ?? null),
          })
        providers.push(this.officialCard(id, 'live', null, observation))
        continue
      }
      if (id === 'xai') {
        providers.push(this.localCard(id, probe.note))
        continue
      }
      let previous: QuotaHistorySample | undefined
      for (let index = history.length - 1; index >= 0; index--) {
        const sample = history[index]
        if (sample && Object.hasOwn(sample.providers, id)) {
          previous = sample
          break
        }
      }
      const summary = previous?.providers[id]
      const candidates = [this.observations.get(id), fromSnapshot(snapshot, id, nowMs), previous && summary ? fromCompact(summary, previous.timestampMs, nowMs) : null]
      const cached = candidates.filter((candidate): candidate is Observation => Boolean(candidate && candidate.observedAtMs <= nowMs)).sort((a, b) => b.observedAtMs - a.observedAtMs)[0]
      const state = cached && probe.state === 'unavailable' ? 'cached' : probe.state
      providers.push(id === 'google' && !cached ? this.localCard(id) : this.officialCard(id, state, cached ? `${probe.note} Showing the last known usage.` : probe.note, cached))
    }
    const lastSample = history.at(-1)
    if (sampled.size) {
      const values = Object.fromEntries(sampled)
      if (lastSample && nowMs - lastSample.timestampMs < 5 * MINUTE_MS) {
        history[history.length - 1] = { timestampMs: lastSample.timestampMs, providers: { ...lastSample.providers, ...values } }
      } else {
        history.push({ timestampMs: nowMs, providers: values })
      }
    }
    if (sampled.size || history.length !== parsed.length) this.persist(history)
    this.historyLoaded = true

    const known = new Set(providers.map((card) => card.id))
    for (const id of [...activity.byProvider.keys()].sort()) if (!known.has(id)) providers.push(this.localCard(id))
    for (const provider of providers) provider.localUsage = activity.byProvider.get(provider.id) ?? provider.localUsage
    return {
      updatedAtMs: nowMs,
      overallPaceStatus: overallPace(providers),
      providers,
      history,
      dailyLocalUsage: activity.dailyLocalUsage,
      totals7d: activity.totals7d,
    }
  }

  private persist(history: QuotaHistorySample[]): void {
    const path = this.options.historyPath
    const temp = `${path}.${randomUUID()}.tmp`
    try {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(temp, JSON.stringify(history), { encoding: 'utf8', flag: 'wx' })
      renameSync(temp, path)
    } catch {
      // A write failure must not erase the last on-disk history or kill polling.
      try {
        rmSync(temp, { force: true })
      } catch {
        /* Best effort. */
      }
    }
  }
}

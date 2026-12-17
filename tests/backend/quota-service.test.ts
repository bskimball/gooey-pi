import { createReadStream } from 'node:fs'
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computeQuotaWindow, QuotaMonitorService } from '../../apps/desktop/electron/main/quota'

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, createReadStream: vi.fn(actual.createReadStream) }
})

const HOUR = 3_600_000
const DAY = 24 * HOUR
const NOW = new Date(2026, 0, 12, 12).getTime()
const WEEK = 7 * DAY
const baseWindow = { label: 'Weekly', kind: 'weekly', windowDurationMs: 100, resetAtMs: 100 } as const

function pace(usedPercent: number, nowMs: number, overrides: Partial<Parameters<typeof computeQuotaWindow>[0]> = {}) {
  return computeQuotaWindow({ ...baseWindow, usedPercent, nowMs, ...overrides })
}

describe('computeQuotaWindow', () => {
  it.each([
    [50, 50, 'on_track'],
    [65, 50, 'burning_fast'],
    [23, 20, 'burning_fast'],
    [20, 50, 'under_pace'],
    [98, 50, 'exhausted'],
  ])('classifies %d%% usage at %d%% elapsed as %s', (used, elapsed, status) => {
    expect(pace(used, elapsed).paceStatus).toBe(status)
  })

  it('clamps usage and respects exhaustion without timing data', () => {
    expect(pace(-1, 40, { resetAtMs: null })).toMatchObject({ usedPercent: 0, remainingPercent: 100, expectedPercent: null, deltaPercent: null, projectedEndPercent: null, paceStatus: 'unknown' })
    expect(pace(120, 40, { windowDurationMs: 0 })).toMatchObject({ usedPercent: 100, remainingPercent: 0, paceStatus: 'exhausted' })
    expect(pace(1, 40, { resetAtMs: null, limitReached: true }).paceStatus).toBe('exhausted')
  })

  it('rounds pacing math and guards the projection until 3% elapsed', () => {
    expect(pace(45.23, 40.45)).toMatchObject({ expectedPercent: 40.5, deltaPercent: 4.7, projectedEndPercent: 111.8 })
    expect(pace(60, 2.99).projectedEndPercent).toBeNull()
    expect(pace(60, 3).projectedEndPercent).toBe(999)
  })
})

const tempRoots: string[] = []
const services: QuotaMonitorService[] = []
afterEach(async () => {
  for (const service of services.splice(0)) service.dispose()
  for (const root of tempRoots.splice(0)) await rm(root, { recursive: true, force: true })
  vi.mocked(createReadStream).mockClear()
})

async function fixture() {
  const homeDir = await mkdtemp(join(tmpdir(), 'apex-quota-'))
  tempRoots.push(homeDir)
  const agentDir = join(homeDir, '.pi', 'agent')
  const historyPath = join(homeDir, 'user-data', 'quota-history.json')
  let nowMs = NOW
  const write = async (path: string, data: unknown) => {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, JSON.stringify(data))
  }
  const auth = () =>
    Promise.all([
      write(join(homeDir, '.codex', 'auth.json'), { tokens: { access_token: 'codex-test', account_id: 'account-test' } }),
      write(join(homeDir, '.claude', '.credentials.json'), { claudeAiOauth: { accessToken: 'claude-test', expiresAt: NOW + DAY } }),
    ])
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 503 }))
  const execMuse = vi.fn<(signal: AbortSignal) => Promise<string>>(async () => '{}')
  const execAgy = vi.fn<(signal: AbortSignal) => Promise<string>>(async () => {
    throw new Error('Antigravity CLI unavailable')
  })
  const create = () => {
    const service = new QuotaMonitorService({ homeDir, agentDir, historyPath, fetchImpl, execMuse, execAgy, now: () => nowMs })
    services.push(service)
    return service
  }
  return {
    homeDir,
    agentDir,
    historyPath,
    write,
    auth,
    fetchImpl,
    execMuse,
    execAgy,
    create,
    advance: (ms: number) => {
      nowMs += ms
    },
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

const openAiUrl = 'https://chatgpt.com/backend-api/wham/usage'
const anthropicUrl = 'https://api.anthropic.com/api/oauth/usage'
const iso = (ms: number) => new Date(ms).toISOString()
const openAiUsage = {
  plan_type: 'pro',
  rate_limit: {
    limit_reached: false,
    primary_window: { used_percent: 16, limit_window_seconds: (5 * HOUR) / 1000, reset_at: (NOW + HOUR) / 1000 },
    secondary_window: { used_percent: 45, limit_window_seconds: WEEK / 1000, reset_at: (NOW + 4 * DAY) / 1000 },
  },
  model_usage: [{ model_id: 'gpt-test', available: false, available_at: (NOW + HOUR) / 1000 }],
}
const anthropicUsage = {
  five_hour: { utilization: 0.5, resets_at: iso(NOW + 3 * HOUR) },
  seven_day: { utilization: 42, resets_at: iso(NOW + 3 * DAY) },
  seven_day_opus: { utilization: 59, resets_at: iso(NOW + 4 * DAY) },
  seven_day_sonnet: { utilization: 14, resets_at: iso(NOW + 4 * DAY) },
}

const agyUsage = JSON.stringify({
  status: 'SUCCESS',
  command: {
    name: 'usage',
    data: {
      groups: [
        { name: 'Other Models', buckets: [{ id: 'other-weekly', window: 'weekly', remaining_fraction: 0.25, reset_time: iso(NOW + 3 * DAY) }] },
        null,
        {
          name: 'Gemini Models',
          buckets: [
            { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.875, reset_time: iso(NOW + 3 * DAY) },
            { id: 'gemini-5h', window: '5h', remaining_fraction: 0.9375, reset_time: iso(NOW + 2 * HOUR) },
            { id: 'invalid-remaining', window: 'weekly', remaining_fraction: 1.1, reset_time: iso(NOW + WEEK) },
            { id: 'invalid-window', window: 'unknown', remaining_fraction: 0.3 },
          ],
        },
      ],
    },
  },
})

describe('Codex banked resets', () => {
  const creditsUrl = 'https://chatgpt.com/backend-api/wham/rate-limit-reset-credits'
  const available = { status: 'available', reset_type: 'codex_rate_limits', title: 'Weekly + 5 hr' }
  async function setupResets() {
    const f = await fixture()
    await f.auth()
    let balance = 2
    const consume = vi.fn(async () => {
      balance--
      return Response.json({ code: 'reset', windows_reset: 2 })
    })
    f.fetchImpl.mockImplementation(async (url) => {
      if (url === openAiUrl) return Response.json({ ...openAiUsage, rate_limit_reset_credits: { available_count: balance } })
      if (url === creditsUrl) return Response.json({ available_count: balance, credits: [
        { ...available, id: 'expired', expires_at: iso(NOW - 1) },
        { ...available, id: 'spent', status: 'redeemed', expires_at: iso(NOW + 1) },
        { ...available, id: 'later', expires_at: null },
        { ...available, id: 'first', expires_at: iso(NOW + DAY) },
      ] })
      if (url === `${creditsUrl}/consume`) return consume()
      return Response.json(anthropicUsage)
    })
    const service = f.create()
    await service.refresh()
    const card = () => service.getOverview().providers.find((p) => p.id === 'openai')
    const posts = () => f.fetchImpl.mock.calls.filter(([, init]) => init?.method === 'POST')
    return { ...f, service, card, consume, posts }
  }

  it('keeps polling read-only, confirms a specific unexpired credit, and refreshes after one use', async () => {
    const f = await setupResets()
    expect(f.card()?.availableResets).toBe(2)
    expect(f.fetchImpl.mock.calls.map(([url]) => url)).not.toContain(creditsUrl)
    await expect(f.service.useCodexReset(async () => false)).resolves.toBe('cancelled')
    expect(f.posts()).toHaveLength(0)
    const confirmation = deferred<boolean>()
    const review = vi.fn(() => confirmation.promise)
    const attempt = f.service.useCodexReset(review)
    await expect(f.service.useCodexReset(async () => true)).resolves.toBe('busy')
    confirmation.resolve(true)
    await expect(attempt).resolves.toBe('reset')
    expect(review).toHaveBeenCalledWith(expect.stringContaining('Weekly + 5 hr'))
    expect(f.posts()).toHaveLength(1)
    const [url, init] = f.posts()[0]!
    expect(url).toBe(`${creditsUrl}/consume`)
    expect(init).toMatchObject({ redirect: 'error', headers: { Authorization: 'Bearer codex-test', 'chatgpt-account-id': 'account-test' } })
    expect(JSON.parse(String(init?.body))).toEqual({ credit_id: 'first', redeem_request_id: expect.any(String) })
    expect(f.card()?.availableResets).toBe(1)
    expect(JSON.stringify(f.service.getOverview())).not.toContain('codex-test')
    expect(await readFile(f.historyPath, 'utf8')).not.toContain('availableResets')
  })

  it('rechecks identity after confirmation and never redeems cached or malformed balances', async () => {
    const f = await setupResets()
    const result = await f.service.useCodexReset(async () => {
      await f.write(join(f.homeDir, '.codex', 'auth.json'), { tokens: { access_token: 'switched-account' } })
      return true
    })
    expect(result).toBe('stale')
    f.fetchImpl.mockImplementation(async () => new Response(null, { status: 503 }))
    await f.service.refresh()
    expect(f.card()?.probeState).toBe('cached')
    expect(f.card()?.availableResets).toBeUndefined()
    await expect(f.service.useCodexReset(async () => true)).resolves.toBe('stale')
    f.fetchImpl.mockImplementation(async () => Response.json({ ...openAiUsage, rate_limit_reset_credits: { available_count: -2 } }))
    await f.service.refresh()
    expect(f.card()?.probeState).toBe('live')
    expect(f.card()?.availableResets).toBeUndefined()
    expect(f.posts()).toHaveLength(0)
  })

  it('does not retry automatically and reuses the request ID when the user retries an uncertain result', async () => {
    const f = await setupResets()
    f.consume.mockRejectedValueOnce(new Error('lost response')).mockResolvedValueOnce(Response.json({ code: 'already_redeemed' }))
    await expect(f.service.useCodexReset(async () => true)).resolves.toBe('unknown')
    expect(f.posts()).toHaveLength(1)
    await expect(f.service.useCodexReset(async () => true)).resolves.toBe('already_redeemed')
    expect(f.posts()).toHaveLength(2)
    expect(f.posts()[0]?.[1]?.body).toEqual(f.posts()[1]?.[1]?.body)
  })
})

describe('QuotaMonitorService', () => {
  it('delays only the first automatic poll and cancels pending timers on disposal', async () => {
    const f = await fixture()
    vi.useFakeTimers()
    try {
      const service = f.create()
      const refresh = vi.spyOn(service, 'refresh').mockResolvedValue(service.getOverview())
      service.start(2500)
      service.start()
      vi.advanceTimersByTime(2499)
      expect(refresh).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(refresh).toHaveBeenCalledOnce()
      vi.advanceTimersByTime(15 * 60_000)
      expect(refresh).toHaveBeenCalledTimes(2)
      service.dispose()
      const other = f.create()
      other.start(2500)
      other.dispose()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('allows an immediate overview and manual refresh during the startup delay', async () => {
    const f = await fixture()
    const service = f.create()
    service.start(60_000)
    expect(service.getOverview().refreshing).toBe(false)
    const result = service.refresh()
    expect(service.getOverview().refreshing).toBe(true)
    await result
    expect(f.execAgy).toHaveBeenCalledOnce()
  })

  it('parses native provider quota and makes only the two allowlisted HTTP requests', async () => {
    const f = await fixture()
    await f.auth()
    await f.write(join(f.agentDir, 'auth.json'), { google: { access: 'not-for-quota' }, 'agy-acp': { access: 'not-for-quota' } })
    f.fetchImpl.mockImplementation(async (url) => {
      if (url === openAiUrl) return Response.json(openAiUsage)
      if (url === anthropicUrl) return Response.json(anthropicUsage)
      throw new Error('Unexpected quota request')
    })
    f.execMuse.mockResolvedValue(
      JSON.stringify({
        allowance: {
          tier: 'max',
          window: { usedPercent: 19, resetsAtMs: NOW + HOUR },
          weekly: { usedPercent: 37, resetsAtMs: NOW + 2 * DAY },
          asOfMs: NOW - 1000,
        },
      }),
    )
    f.execAgy.mockResolvedValue(agyUsage)
    const service = f.create()
    const changed = vi.fn()
    const unsubscribe = service.onChanged(changed)
    const pending = service.refresh()
    expect(service.refresh()).toBe(pending)
    expect(service.getOverview().refreshing).toBe(true)
    const overview = await pending
    const byId = Object.fromEntries(overview.providers.map((p) => [p.id, p]))
    expect(changed.mock.calls.map(([overview]) => overview.refreshing)).toEqual([true, false])
    expect(service.getOverview()).toBe(overview)
    unsubscribe()
    expect(byId.openai).toMatchObject({
      probeState: 'live',
      planLabel: 'pro',
      weeklyWindow: { kind: 'weekly', usedPercent: 45, resetAtMs: NOW + 4 * DAY },
      shortWindow: { kind: 'rolling', usedPercent: 16, windowDurationMs: 5 * HOUR },
      modelGates: [{ modelId: 'gpt-test', available: false, availableAtMs: NOW + HOUR }],
    })
    expect(byId.anthropic).toMatchObject({
      probeState: 'live',
      weeklyWindow: { usedPercent: 42, resetAtMs: NOW + 3 * DAY },
      shortWindow: { usedPercent: 0.5 },
      extraWindows: [
        { label: 'Opus weekly', kind: 'model', usedPercent: 59 },
        { label: 'Sonnet weekly', kind: 'model', usedPercent: 14 },
      ],
    })
    expect(byId.meta).toMatchObject({
      probeState: 'live',
      planLabel: 'max',
      observedAtMs: NOW - 1000,
      weeklyWindow: { usedPercent: 37, windowDurationMs: WEEK },
      shortWindow: { usedPercent: 19, resetAtMs: NOW + HOUR, windowDurationMs: 5 * HOUR },
    })
    expect(byId.google).toMatchObject({
      trackingMode: 'official_quota',
      probeState: 'live',
      weeklyWindow: { label: 'Gemini Models · Weekly', usedPercent: 12.5, remainingPercent: 87.5, resetAtMs: NOW + 3 * DAY, windowDurationMs: WEEK },
      shortWindow: { label: 'Gemini Models · 5-hour', usedPercent: 6.25, remainingPercent: 93.75, resetAtMs: NOW + 2 * HOUR, windowDurationMs: 5 * HOUR },
      extraWindows: [{ label: 'Other Models · Weekly', kind: 'model', usedPercent: 75 }],
    })
    expect(overview.history[0]?.providers.google).toEqual({ weeklyUsedPercent: 12.5, shortUsedPercent: 6.25, resetAtMs: NOW + 3 * DAY })
    expect(byId.xai).toMatchObject({ trackingMode: 'local_activity', probeState: 'local_only', weeklyWindow: null })
    const urls = f.fetchImpl.mock.calls.map(([url]) => String(url))
    expect(urls.sort()).toEqual([anthropicUrl, openAiUrl])
    expect(urls.every((url) => !/googleapis\.com|antigravity/i.test(url))).toBe(true)
    expect(f.fetchImpl).toHaveBeenCalledWith(
      openAiUrl,
      expect.objectContaining({
        redirect: 'error',
        headers: { Authorization: 'Bearer codex-test', Accept: 'application/json', 'chatgpt-account-id': 'account-test' },
      }),
    )
    expect(f.fetchImpl).toHaveBeenCalledWith(
      anthropicUrl,
      expect.objectContaining({
        redirect: 'error',
        headers: { Authorization: 'Bearer claude-test', Accept: 'application/json', 'anthropic-beta': 'oauth-2025-04-20', 'User-Agent': 'claude-code/2.1.0' },
      }),
    )
    expect(f.execMuse).toHaveBeenCalledOnce()
    expect(f.execAgy).toHaveBeenCalledOnce()
  })

  it('reads Grok credits and monthly allowance independently using only Pi xAI OAuth', async () => {
    const f = await fixture()
    await f.write(join(f.agentDir, 'auth.json'), { xai: { type: 'oauth', access: 'xai-test', refresh: 'never-send', expires: NOW + DAY } })
    const credits = 'https://cli-chat-proxy.grok.com/v1/billing?format=credits'
    const monthly = 'https://cli-chat-proxy.grok.com/v1/billing'
    f.fetchImpl.mockImplementation(async (url) => Response.json({ config: url === credits
      ? { creditUsagePercent: 2, currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', end: iso(NOW + 3 * DAY) } }
      : { monthlyLimit: { val: '800' }, used: { val: 400 }, billingPeriodEnd: iso(NOW + 15 * DAY) } }))
    const service = f.create()
    const first = await service.refresh()
    expect(first.providers.find((p) => p.id === 'xai')).toMatchObject({ trackingMode: 'official_quota', weeklyWindow: { usedPercent: 2, remainingPercent: 98, resetAtMs: NOW + 3 * DAY }, extraWindows: [{ kind: 'billing', remainingPercent: 50, resetAtMs: NOW + 15 * DAY }] })
    expect(first.history[0]?.providers.xai?.weeklyUsedPercent).toBe(2)
    expect(f.fetchImpl.mock.calls.map(([url]) => url).sort()).toEqual([monthly, credits])
    for (const [, init] of f.fetchImpl.mock.calls) expect(init).toMatchObject({ method: 'GET', redirect: 'error', headers: { Authorization: 'Bearer xai-test', 'x-xai-token-auth': 'xai-grok-cli' } })

    f.fetchImpl.mockImplementation(async (url) => url === credits ? new Response(null, { status: 403 }) : Response.json({ config: { monthlyLimit: 100, used: 105 } }))
    const monthlyOnly = await service.refresh()
    expect(monthlyOnly.providers.find((p) => p.id === 'xai')).toMatchObject({ weeklyWindow: null, extraWindows: [{ remainingPercent: 0 }] })
    f.fetchImpl.mockImplementation(async (url) => Response.json({ config: url === credits ? { status: 'active' } : { monthlyLimit: { val: 0 }, used: { val: 0 } } }))
    const unknown = await service.refresh()
    expect(unknown.providers.find((p) => p.id === 'xai')).toMatchObject({ trackingMode: 'local_activity', statusNote: expect.stringContaining('Quota not reported'), weeklyWindow: null, shortWindow: null, extraWindows: [] })
    expect(unknown.history).toEqual(first.history)
    f.fetchImpl.mockImplementation(async (url) => Response.json({ config: url === credits ? { creditUsagePercent: ' ' } : { monthlyLimit: 100, used: { val: '' } } }))
    expect((await service.refresh()).providers.find((p) => p.id === 'xai')).toMatchObject({ trackingMode: 'local_activity', extraWindows: [] })
    f.fetchImpl.mockImplementation(async (url) => Response.json({ config: url === credits ? {} : { monthlyLimit: { val: 100 }, used: { other: 0 } } }))
    expect((await service.refresh()).providers.find((p) => p.id === 'xai')).toMatchObject({ trackingMode: 'local_activity', extraWindows: [] })
    f.fetchImpl.mockImplementation(async (url) => Response.json({ config: url === credits ? {} : { monthlyLimit: { val: 100 }, used: {} } }))
    expect((await service.refresh()).providers.find((p) => p.id === 'xai')).toMatchObject({ weeklyWindow: null, extraWindows: [{ remainingPercent: 100 }] })
  })

  it('never sends a metered API key or expired Grok credential to billing', async () => {
    const f = await fixture()
    const service = f.create()
    for (const xai of [{ type: 'api_key', key: 'not-for-billing' }, { type: 'oauth', access: 'expired', expires: NOW }]) {
      await f.write(join(f.agentDir, 'auth.json'), { xai })
      const { providers } = await service.refresh()
      expect(providers.find((p) => p.id === 'xai')).toMatchObject({ trackingMode: 'local_activity', statusNote: expect.stringContaining('Quota not reported') })
    }
    expect(f.fetchImpl).not.toHaveBeenCalled()
  })

  it('preserves when Muse actually reported its last reading through inactivity and restart', async () => {
    const f = await fixture()
    const observedAtMs = NOW - HOUR
    f.execMuse.mockResolvedValueOnce(JSON.stringify({ allowance: { asOfMs: observedAtMs, weekly: { usedPercent: 27 } } }))
    f.execMuse.mockResolvedValue(JSON.stringify({ allowance: null, reason: 'server_sent_no_usage' }))
    const first = f.create()
    await first.refresh()
    f.advance(2 * HOUR)
    for (const service of [first, f.create()]) {
      const { providers, history } = await service.refresh()
      expect(providers.find((p) => p.id === 'meta')).toMatchObject({ probeState: 'cached', observedAtMs, weeklyWindow: { remainingPercent: 73 } })
      expect(history).toHaveLength(1)
    }
  })

  it('keeps the last known Antigravity quota when the CLI fails after a restart', async () => {
    const f = await fixture()
    f.execAgy.mockResolvedValueOnce(agyUsage)
    const first = f.create()
    const { history } = await first.refresh()
    first.dispose()
    f.advance(6 * 60_000)
    const overview = await f.create().refresh()
    expect(overview.providers.find((p) => p.id === 'google')).toMatchObject({
      trackingMode: 'official_quota',
      probeState: 'cached',
      observedAtMs: NOW,
      weeklyWindow: { usedPercent: 12.5, resetAtMs: NOW + 3 * DAY },
      shortWindow: { usedPercent: 6.25, resetAtMs: null },
    })
    expect(overview.history).toEqual(history)
  })

  it('shows other Antigravity groups without adding them to Gemini quota history', async () => {
    const f = await fixture()
    f.execAgy.mockResolvedValueOnce(
      JSON.stringify({
        status: 'SUCCESS',
        command: { name: 'usage', data: { groups: [{ name: 'Other Models', buckets: [{ id: 'other-weekly', window: 'weekly', remaining_fraction: 0.25, reset_time: iso(NOW + 3 * DAY) }] }] } },
      }),
    )
    const service = f.create()
    const first = await service.refresh()
    expect(first.providers.find((p) => p.id === 'google')).toMatchObject({
      probeState: 'live',
      weeklyWindow: null,
      extraWindows: [{ label: 'Other Models · Weekly', usedPercent: 75 }],
    })
    expect(first.history).toEqual([])

    f.advance(6 * 60_000)
    f.execAgy.mockResolvedValueOnce(agyUsage)
    const { history } = await service.refresh()
    expect(history.map((sample) => sample.providers.google?.weeklyUsedPercent)).toEqual([12.5])
  })

  it('times out a stalled Antigravity probe without blocking other quota results', async () => {
    const f = await fixture()
    f.execMuse.mockResolvedValue(JSON.stringify({ allowance: { weekly: { usedPercent: 37 } } }))
    const agyStarted = deferred<AbortSignal>()
    const pendingAgy = deferred<string>()
    f.execAgy.mockImplementation((signal) => {
      agyStarted.resolve(signal)
      return pendingAgy.promise
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const refresh = f.create().refresh()
      const signal = await agyStarted.promise
      await vi.advanceTimersByTimeAsync(5000)
      const { providers } = await refresh
      expect(signal.aborted).toBe(true)
      expect(providers.find((p) => p.id === 'meta')).toMatchObject({ probeState: 'live' })
      expect(providers.find((p) => p.id === 'google')).toMatchObject({ probeState: 'local_only' })
    } finally {
      pendingAgy.resolve(agyUsage)
      vi.useRealTimers()
    }
  })

  it('shows when Muse returns no allowance without inventing quota or a history point', async () => {
    const f = await fixture()
    f.execMuse.mockResolvedValue(JSON.stringify({ schemaVersion: 1, allowance: null, reason: 'server_sent_no_usage' }))
    const { providers, history } = await f.create().refresh()
    expect(providers.find((p) => p.id === 'meta')).toMatchObject({
      probeState: 'unavailable',
      statusNote: expect.stringContaining('Muse didn\'t report quota for this subscription'),
      weeklyWindow: null,
      shortWindow: null,
    })
    expect(history).toEqual([])
  })

  it('starts a new refresh when a completion listener requests one', async () => {
    const f = await fixture()
    const service = f.create()
    const refreshAgain = vi.fn(() => service.refresh())
    const unsubscribe = service.onChanged((overview) => {
      if (overview.refreshing) return
      unsubscribe()
      refreshAgain()
    })

    const first = service.refresh()
    expect((await first).refreshing).toBe(false)
    const second = service.refresh()
    expect(second).not.toBe(first)
    expect(refreshAgain.mock.results[0]?.value).toBe(second)
    await expect(second).resolves.toMatchObject({ refreshing: false })
    expect(f.execMuse).toHaveBeenCalledTimes(2)
  })

  it('keeps valid provider windows and model gates when sibling fields are malformed', async () => {
    const f = await fixture()
    await f.auth()
    f.fetchImpl.mockImplementation(async (url) =>
      Response.json(
        url === openAiUrl
          ? {
              rate_limit: { primary_window: { used_percent: '16' }, secondary_window: { ...openAiUsage.rate_limit.secondary_window, reset_at: 'invalid' } },
              model_usage: { good: { available: false, available_at: iso(NOW + HOUR) }, bad: { available: 'false' } },
            }
          : { seven_day: { utilization: '42' }, five_hour: { utilization: 0, resets_at: [] } },
      ),
    )
    f.execMuse.mockResolvedValue(JSON.stringify({ allowance: { asOfMs: 'now', weekly: { usedPercent: 19 }, window: [] } }))
    const { providers } = await f.create().refresh()
    const byId = Object.fromEntries(providers.map((provider) => [provider.id, provider]))
    expect(byId.openai).toMatchObject({
      probeState: 'live',
      weeklyWindow: { usedPercent: 45, resetAtMs: null },
      shortWindow: null,
      modelGates: [{ modelId: 'good', available: false, availableAtMs: NOW + HOUR }],
    })
    expect(byId.anthropic).toMatchObject({ probeState: 'live', weeklyWindow: null, shortWindow: { usedPercent: 0, resetAtMs: null } })
    expect(byId.meta).toMatchObject({ probeState: 'live', observedAtMs: NOW, weeklyWindow: { usedPercent: 19 }, shortWindow: null })
  })

  it('aborts both HTTP probes and both CLI probes on disposal without publishing an update', async () => {
    const f = await fixture()
    await f.auth()
    const bothRequestsStarted = deferred<void>()
    const museStarted = deferred<AbortSignal>()
    const agyStarted = deferred<AbortSignal>()
    const pendingResponse = deferred<Response>()
    const pendingMuse = deferred<string>()
    const pendingAgy = deferred<string>()
    f.fetchImpl.mockImplementation(() => {
      if (f.fetchImpl.mock.calls.length === 2) bothRequestsStarted.resolve()
      return pendingResponse.promise
    })
    f.execMuse.mockImplementation((signal) => {
      museStarted.resolve(signal)
      return pendingMuse.promise
    })
    f.execAgy.mockImplementation((signal) => {
      agyStarted.resolve(signal)
      return pendingAgy.promise
    })
    const service = f.create()
    const changed = vi.fn()
    service.onChanged(changed)
    const refresh = service.refresh()
    const [, museSignal, agySignal] = await Promise.all([bothRequestsStarted.promise, museStarted.promise, agyStarted.promise])
    const signals = f.fetchImpl.mock.calls.map(([, options]) => options?.signal)
    expect(signals.map((signal) => signal?.aborted)).toEqual([false, false])
    expect(museSignal.aborted).toBe(false)
    expect(agySignal.aborted).toBe(false)
    service.dispose()
    // The refresh settles even if an injected probe never reacts to cancellation.
    await expect(refresh).resolves.toBe(service.getOverview())
    expect(signals.map((signal) => signal?.aborted)).toEqual([true, true])
    expect(museSignal.aborted).toBe(true)
    expect(agySignal.aborted).toBe(true)
    expect(service.getOverview()).toMatchObject({ refreshing: false, history: [] })
    const lateResponse = Response.json(openAiUsage)
    const readLateBody = vi.spyOn(lateResponse, 'json')
    pendingResponse.resolve(lateResponse)
    pendingMuse.resolve(JSON.stringify({ allowance: { weekly: { usedPercent: 37 } } }))
    pendingAgy.resolve(agyUsage)
    await Promise.all([pendingResponse.promise, pendingMuse.promise, pendingAgy.promise])
    expect(readLateBody).not.toHaveBeenCalled()
    expect(changed).toHaveBeenCalledOnce()
    await expect(readFile(f.historyPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    service.start()
    await expect(service.refresh()).resolves.toBe(service.getOverview())
    expect(f.fetchImpl).toHaveBeenCalledTimes(2)
    expect(f.execMuse).toHaveBeenCalledOnce()
  })

  it('retains the last known quota on a 401 across a service restart', async () => {
    const f = await fixture()
    await f.write(join(f.agentDir, 'auth.json'), { anthropic: { access: 'pi-claude-test' }, 'agy-acp': { access: 'not-for-quota' } })
    f.fetchImpl.mockImplementationOnce(async () => Response.json(anthropicUsage))
    const first = f.create()
    await first.refresh()
    first.dispose()
    f.advance(6 * 60_000)
    f.fetchImpl.mockResolvedValueOnce(new Response(null, { status: 401 }))
    const overview = await f.create().refresh()
    expect(f.fetchImpl).toHaveBeenCalledTimes(2)
    expect(f.fetchImpl).toHaveBeenLastCalledWith(anthropicUrl, expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer pi-claude-test' }) }))
    expect(overview.providers.find((p) => p.id === 'anthropic')).toMatchObject({
      probeState: 'auth_expired',
      statusNote: expect.stringContaining('Claude OAuth token expired'),
      observedAtMs: NOW,
      weeklyWindow: { usedPercent: 42, resetAtMs: NOW + 3 * DAY },
      shortWindow: { usedPercent: 0.5, resetAtMs: null },
    })
    expect(overview.history).toHaveLength(1)
  })

  it('uses the harness snapshot on a 403 if local history is absent', async () => {
    const f = await fixture()
    await f.auth()
    await f.write(join(f.agentDir, 'harness', 'quota-snapshot.json'), {
      timestampMs: NOW - HOUR,
      providers: { openai: { weeklyUsedPercent: 44, shortUsedPercent: null, resetAtMs: NOW + DAY } },
    })
    f.fetchImpl.mockImplementation(async (url) => new Response(null, { status: url === openAiUrl ? 403 : 503 }))
    const overview = await f.create().refresh()
    expect(overview.providers.find((s) => s.id === 'openai')).toMatchObject({
      probeState: 'auth_expired',
      observedAtMs: NOW - HOUR,
      weeklyWindow: { usedPercent: 44 },
    })
    expect(overview.history).toHaveLength(0)
  })

  it('keeps valid windows in a card snapshot with malformed entries', async () => {
    const f = await fixture()
    await f.write(join(f.agentDir, 'harness', 'quota-snapshot.json'), {
      updatedAtMs: NOW - HOUR,
      providers: [
        null,
        { id: 'openai', weeklyWindow: { kind: 'weekly', label: 'Weekly', usedPercent: '87' } },
        {
          id: 'openai',
          observedAtMs: 'invalid',
          weeklyWindow: { kind: 'weekly', label: 'Weekly', usedPercent: 44, windowDurationMs: WEEK },
          extraWindows: [false, { kind: 'model', label: 'Extra', usedPercent: 13 }],
        },
      ],
    })
    const { providers } = await f.create().refresh()
    expect(providers.find((provider) => provider.id === 'openai')).toMatchObject({
      probeState: 'cached',
      observedAtMs: NOW - HOUR,
      weeklyWindow: { usedPercent: 44 },
      extraWindows: [{ label: 'Extra', usedPercent: 13 }],
    })
  })

  it('prunes samples after 14 days and updates the latest point for refreshes under five minutes apart', async () => {
    const f = await fixture()
    const sampleProviders = { anthropic: { weeklyUsedPercent: 10, shortUsedPercent: 'invalid', resetAtMs: NOW + DAY } }
    await f.write(f.historyPath, [
      { timestampMs: NOW - 15 * DAY, providers: sampleProviders },
      { timestampMs: NOW - DAY, providers: { ...sampleProviders, meta: { weeklyUsedPercent: 'invalid' } } },
      { timestampMs: 'invalid', providers: sampleProviders },
    ])
    await f.write(join(f.homeDir, '.codex', 'auth.json'), { tokens: { access_token: 'test' } })
    let usage = 60
    f.fetchImpl.mockImplementation(async () =>
      Response.json({
        rate_limit: {
          primary_window: { used_percent: usage, limit_window_seconds: WEEK / 1000, reset_at: (NOW + DAY) / 1000 },
        },
      }),
    )
    const service = f.create()
    await service.refresh()
    f.advance(4 * 60_000)
    usage = 72
    let overview = await service.refresh()
    expect(overview.history.map((s) => s.timestampMs)).toEqual([NOW - DAY, NOW])
    expect(overview.history[0]?.providers).toEqual({ anthropic: { weeklyUsedPercent: 10, shortUsedPercent: null, resetAtMs: NOW + DAY } })
    expect(overview.history.at(-1)?.providers.openai.weeklyUsedPercent).toBe(72)
    f.advance(60_000)
    overview = await service.refresh()
    expect(overview.history.map((s) => s.timestampMs)).toEqual([NOW - DAY, NOW, NOW + 5 * 60_000])
    expect(JSON.parse(await readFile(f.historyPath, 'utf8'))).toEqual(overview.history)
    expect(await readdir(dirname(f.historyPath))).toEqual(['quota-history.json'])
  })

  it('buckets assistant usage and only rereads a recent JSONL file when metadata changes', async () => {
    const f = await fixture()
    const session = join(f.agentDir, 'sessions', 'workspace', 'deeper', 'session.jsonl')
    const oldSession = join(dirname(session), 'old.jsonl')
    await mkdir(dirname(session), { recursive: true })
    const row = (provider: string, model: string, timestamp: number, role = 'assistant') =>
      JSON.stringify({
        type: 'message',
        timestamp: iso(timestamp),
        message: { role, provider, model, usage: { input: 2, output: 3, totalTokens: 6, cost: { total: 0.25 } } },
      })
    await writeFile(
      session,
      [
        row('agy-acp', 'agy-default', NOW),
        row('gateway', 'claude-test', NOW - DAY),
        row('cloudflare-workers-ai', 'workers-model', NOW - 6 * DAY),
        row('openai', 'gpt-test', NOW - 7 * DAY),
        row('openai', 'gpt-test', NOW, 'user'),
        '{"usage":invalid',
      ].join('\n'),
    )
    await writeFile(oldSession, row('xai', 'grok-test', NOW))
    await utimes(session, NOW / 1000, NOW / 1000)
    await utimes(oldSession, (NOW - 9 * DAY) / 1000, (NOW - 9 * DAY) / 1000)
    const service = f.create()
    const first = await service.refresh()
    expect(first.totals7d).toEqual({ messages: 3, activeProviders: 3, totalTokens: 18, estimatedCostUsd: 0.75 })
    expect(first.dailyLocalUsage.map((d) => [d.date, d.label, d.totalMessages])).toEqual([
      ['2026-01-06', 'Tue', 1],
      ['2026-01-07', 'Wed', 0],
      ['2026-01-08', 'Thu', 0],
      ['2026-01-09', 'Fri', 0],
      ['2026-01-10', 'Sat', 0],
      ['2026-01-11', 'Sun', 1],
      ['2026-01-12', 'Mon', 1],
    ])
    expect(first.dailyLocalUsage[6]?.byProvider.google).toEqual({ messages: 1, totalTokens: 6, estimatedCostUsd: 0.25 })
    expect(first.providers.find((p) => p.id === 'google')).toMatchObject({
      trackingMode: 'local_activity',
      probeState: 'local_only',
      statusNote: expect.stringContaining('agy usage --json'),
      weeklyWindow: null,
      localUsage: {
        messages: 1,
        inputTokens: 2,
        outputTokens: 3,
        totalTokens: 6,
        estimatedCostUsd: 0.25,
        topModels: [{ model: 'agy-default', messages: 1, totalTokens: 6 }],
      },
    })
    expect(first.providers.find((p) => p.id === 'cloudflare-workers-ai')).toMatchObject({ trackingMode: 'local_activity', localUsage: { messages: 1 } })
    expect(vi.mocked(createReadStream).mock.calls.map(([path]) => path)).toEqual([session])
    expect((await service.refresh()).totals7d).toEqual(first.totals7d)
    expect(createReadStream).toHaveBeenCalledTimes(1)
    await appendFile(session, `\n${row('agy-acp', 'agy-default', NOW)}`)
    await utimes(session, NOW / 1000, NOW / 1000)
    expect((await service.refresh()).totals7d).toMatchObject({ messages: 4, activeProviders: 3 })
    expect(createReadStream).toHaveBeenCalledTimes(2)
    expect(f.fetchImpl).not.toHaveBeenCalled()
  })
})

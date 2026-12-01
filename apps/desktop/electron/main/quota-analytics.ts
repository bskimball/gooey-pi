import { createReadStream } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { DailyLocalUsagePoint, ProviderLocalWeeklyUsage, QuotaOverview, QuotaWindow } from 'apex-core/types/api'
import { isRecord } from 'apex-core/validation'

export const DAY_MS = 86_400_000
export const WEEK_MS = 7 * DAY_MS
export const SHORT_WINDOW_MS = 5 * 3_600_000

const clamp = (value: number, max: number) => Math.min(max, Math.max(0, value))
const round1 = (value: number) => Math.round(value * 10) / 10

export function computeQuotaWindow(
  input: Pick<QuotaWindow, 'label' | 'kind' | 'usedPercent' | 'windowDurationMs' | 'resetAtMs'> & {
    limitReached?: boolean
    nowMs: number
  },
): QuotaWindow {
  const { label, kind, windowDurationMs, resetAtMs, nowMs, limitReached } = input
  const usedPercent = clamp(input.usedPercent, 100)
  const remainingPercent = Math.max(0, 100 - usedPercent)
  const window = { label, kind, usedPercent, remainingPercent, windowDurationMs, resetAtMs }
  const exhausted = limitReached || usedPercent >= 98
  if (resetAtMs === null || windowDurationMs <= 0) {
    return { ...window, expectedPercent: null, deltaPercent: null, projectedEndPercent: null, paceStatus: exhausted ? 'exhausted' : 'unknown' }
  }
  const elapsedRatio = clamp((nowMs - (resetAtMs - windowDurationMs)) / windowDurationMs, 1)
  const expectedPercent = round1(elapsedRatio * 100)
  const deltaPercent = round1(usedPercent - expectedPercent)
  const projectedEndPercent = elapsedRatio >= 0.03 ? Math.min(999, round1(usedPercent / elapsedRatio)) : null
  const paceStatus = exhausted ? 'exhausted' : deltaPercent > 10 || (projectedEndPercent !== null && projectedEndPercent > 110) ? 'burning_fast' : deltaPercent < -15 ? 'under_pace' : 'on_track'
  return { ...window, expectedPercent, deltaPercent, projectedEndPercent, paceStatus }
}

export function emptyLocalUsage(): ProviderLocalWeeklyUsage {
  return { messages: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, estimatedCostUsd: 0, topModels: [] }
}

const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'short' })
function localDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function emptyDailyUsage(nowMs: number): DailyLocalUsagePoint[] {
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(nowMs)
    date.setDate(date.getDate() - (6 - index))
    return { date: localDate(date), label: weekday.format(date), totalMessages: 0, totalTokens: 0, estimatedCostUsd: 0, byProvider: {} }
  })
}

const families = [
  ['anthropic', /claude|anthropic/],
  ['openai', /gpt|codex|openai/],
  ['google', /gemini|antigravity|agy-acp|google/],
  ['meta', /muse|\bmeta\b/],
  ['xai', /grok|\bxai\b/],
] as const

function providerFamily(provider: string, model: string): string {
  const raw = provider.trim().toLowerCase()
  return (families.find(([, pattern]) => pattern.test(raw)) ?? families.find(([, pattern]) => pattern.test(model.toLowerCase())))?.[0] ?? raw
}

type UsageEntry = Pick<ProviderLocalWeeklyUsage, 'inputTokens' | 'outputTokens' | 'totalTokens' | 'estimatedCostUsd'> & {
  timestampMs: number
  provider: string
  model: string
}
type CachedSession = { mtimeMs: number; size: number; entries: UsageEntry[] }
type ModelUsage = ProviderLocalWeeklyUsage['topModels'][number]

type Activity = Pick<QuotaOverview, 'dailyLocalUsage' | 'totals7d'> & {
  byProvider: Map<string, ProviderLocalWeeklyUsage>
}

const metric = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null)

function parseEntry(line: string): UsageEntry | null {
  if (!line.includes('"usage"')) return null
  let row: unknown
  try {
    row = JSON.parse(line)
  } catch {
    return null
  }
  if (!isRecord(row) || row.type !== 'message' || !isRecord(row.message)) return null
  const message = row.message
  if (message.role !== 'assistant' || !isRecord(message.usage)) return null
  const model = typeof message.model === 'string' && message.model ? message.model : 'Unknown model'
  const provider = providerFamily(typeof message.provider === 'string' ? message.provider : '', model)
  const timestamp = message.timestamp ?? row.timestamp
  const timestampMs = typeof timestamp === 'string' ? Date.parse(timestamp) : metric(timestamp)
  if (!provider || timestampMs === null || !Number.isFinite(timestampMs)) return null
  const { usage } = message
  const inputTokens = metric(usage.input) ?? 0
  const outputTokens = metric(usage.output) ?? 0
  const totalTokens = metric(usage.totalTokens) ?? inputTokens + outputTokens + (metric(usage.cacheRead) ?? 0) + (metric(usage.cacheWrite) ?? 0)
  const estimatedCostUsd = isRecord(usage.cost) ? (metric(usage.cost.total) ?? 0) : 0
  return { timestampMs, model, provider, inputTokens, outputTokens, totalTokens, estimatedCostUsd }
}

async function* sessionFiles(dir: string, signal?: AbortSignal): AsyncGenerator<string> {
  if (signal?.aborted) return
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (signal?.aborted) return
    const path = join(dir, entry.name)
    if (entry.isDirectory()) yield* sessionFiles(path, signal)
    else if (entry.isFile() && entry.name.endsWith('.jsonl')) yield path
  }
}

async function readSession(path: string, cutoffMs: number, signal?: AbortSignal): Promise<UsageEntry[]> {
  signal?.throwIfAborted()
  const entries: UsageEntry[] = []
  const accept = (line: string) => {
    const entry = parseEntry(line)
    if (entry && entry.timestampMs >= cutoffMs) entries.push(entry)
  }
  const stream = createReadStream(path, { encoding: 'utf8' })
  const onAbort = () => stream.destroy()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    let pending = ''
    for await (const chunk of stream) {
      if (signal?.aborted) break
      if (typeof chunk !== 'string') continue
      const lines = (pending + chunk).split('\n')
      pending = lines.pop() ?? ''
      for (const line of lines) accept(line)
    }
    signal?.throwIfAborted()
    if (pending) accept(pending)
    return entries
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
}

export class QuotaSessionScanner {
  private readonly cache = new Map<string, CachedSession>()

  constructor(private readonly sessionRoot: string) {}

  async scan(nowMs: number, signal?: AbortSignal): Promise<Activity> {
    signal?.throwIfAborted()
    const cutoffMs = nowMs - 8 * DAY_MS
    const dailyLocalUsage = emptyDailyUsage(nowMs)
    const days = new Map(dailyLocalUsage.map((day) => [day.date, day]))
    const byProvider = new Map<string, ProviderLocalWeeklyUsage>()
    const models = new Map<string, Map<string, ModelUsage>>()
    const seen = new Set<string>()
    const totals7d = { messages: 0, totalTokens: 0, estimatedCostUsd: 0, activeProviders: 0 }
    for await (const path of sessionFiles(this.sessionRoot, signal)) {
      signal?.throwIfAborted()
      const metadata = await stat(path).catch(() => null)
      if (!metadata?.isFile() || metadata.mtimeMs < cutoffMs) continue
      seen.add(path)
      const { mtimeMs, size } = metadata
      let cached = this.cache.get(path)
      if (cached?.mtimeMs !== mtimeMs || cached.size !== size) {
        const entries = await readSession(path, cutoffMs, signal).catch((error: unknown) => {
          if (signal?.aborted) throw error
          return null
        })
        if (entries === null) continue
        cached = { mtimeMs, size, entries }
        this.cache.set(path, cached)
      }
      for (const entry of cached.entries) {
        if (entry.timestampMs > nowMs) continue
        const day = days.get(localDate(new Date(entry.timestampMs)))
        if (!day) continue
        const { provider, model, inputTokens, outputTokens, totalTokens, estimatedCostUsd } = entry
        const weekly = byProvider.get(provider) ?? emptyLocalUsage()
        weekly.messages++
        weekly.inputTokens += inputTokens
        weekly.outputTokens += outputTokens
        weekly.totalTokens += totalTokens
        weekly.estimatedCostUsd += estimatedCostUsd
        byProvider.set(provider, weekly)

        const providerModels = models.get(provider) ?? new Map<string, ModelUsage>()
        const modelUsage = providerModels.get(model) ?? { model, messages: 0, totalTokens: 0 }
        modelUsage.messages++
        modelUsage.totalTokens += totalTokens
        providerModels.set(model, modelUsage)
        models.set(provider, providerModels)

        // Provider IDs come from session files and can collide with Object.prototype keys.
        const daily = Object.hasOwn(day.byProvider, provider) ? day.byProvider[provider] : undefined
        Object.defineProperty(day.byProvider, provider, {
          value: {
            messages: (daily?.messages ?? 0) + 1,
            totalTokens: (daily?.totalTokens ?? 0) + totalTokens,
            estimatedCostUsd: (daily?.estimatedCostUsd ?? 0) + estimatedCostUsd,
          },
          enumerable: true,
          configurable: true,
          writable: true,
        })
        day.totalMessages++
        day.totalTokens += totalTokens
        day.estimatedCostUsd += estimatedCostUsd
        totals7d.messages++
        totals7d.totalTokens += totalTokens
        totals7d.estimatedCostUsd += estimatedCostUsd
      }
    }
    for (const path of this.cache.keys()) if (!seen.has(path)) this.cache.delete(path)
    for (const [provider, usage] of byProvider) {
      usage.topModels = [...(models.get(provider)?.values() ?? [])].sort((a, b) => b.totalTokens - a.totalTokens || b.messages - a.messages || a.model.localeCompare(b.model)).slice(0, 4)
    }
    totals7d.activeProviders = byProvider.size
    return { byProvider, dailyLocalUsage, totals7d }
  }
}

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { QuotaWindow } from 'apex-core/types/api'
import * as Schema from 'effect/Schema'
import { computeQuotaWindow } from './quota-analytics'

const creditsUrl = 'https://cli-chat-proxy.grok.com/v1/billing?format=credits'
const billingUrl = 'https://cli-chat-proxy.grok.com/v1/billing'
const oauth = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ xai: Schema.Struct({ type: Schema.Literal('oauth'), access: Schema.NonEmptyString, expires: Schema.Finite }) })))
const numeric = Schema.Union([Schema.Finite, Schema.String.check(Schema.isPattern(/^\d+(?:\.\d+)?$/)).pipe(Schema.decodeTo(Schema.NumberFromString.check(Schema.isFinite())))])
// Grok's protobuf Cent encodes a reported zero as {}, distinct from an absent amount.
const amount = Schema.Union([numeric, Schema.Struct({ val: numeric }), Schema.Record(Schema.String, Schema.Never)])
const credits = Schema.decodeUnknownOption(Schema.Struct({ config: Schema.Struct({
  creditUsagePercent: numeric,
  currentPeriod: Schema.optionalKey(Schema.NullOr(Schema.Struct({ type: Schema.optionalKey(Schema.String), start: Schema.optionalKey(Schema.String), end: Schema.optionalKey(Schema.String) }))),
}) }))
const monthly = Schema.decodeUnknownOption(Schema.Struct({ config: Schema.Struct({ monthlyLimit: amount, used: amount, billingPeriodEnd: Schema.optionalKey(Schema.String) }) }))

function date(value?: string) {
  const ms = value ? Date.parse(value) : NaN
  return Number.isFinite(ms) ? ms : null
}

function creditWindow(payload: unknown, nowMs: number): QuotaWindow | null {
  const decoded = credits(payload)
  if (decoded._tag === 'None') return null
  const { creditUsagePercent, currentPeriod } = decoded.value.config
  if (creditUsagePercent < 0 || creditUsagePercent > 100) return null
  const weekly = currentPeriod?.type === 'USAGE_PERIOD_TYPE_WEEKLY'
  const start = date(currentPeriod?.start)
  const resetAtMs = date(currentPeriod?.end)
  const windowDurationMs = start !== null && resetAtMs !== null && resetAtMs > start ? resetAtMs - start : 0
  const label = weekly ? 'Weekly credits' : currentPeriod?.type === 'USAGE_PERIOD_TYPE_MONTHLY' ? 'Monthly credits' : 'Credits'
  return computeQuotaWindow({ label, kind: weekly ? 'weekly' : 'billing', usedPercent: creditUsagePercent, windowDurationMs, resetAtMs, nowMs })
}

function billingWindow(payload: unknown, nowMs: number): QuotaWindow | null {
  const decoded = monthly(payload)
  if (decoded._tag === 'None') return null
  const { used, monthlyLimit, billingPeriodEnd } = decoded.value.config
  const spent = typeof used === 'number' ? used : (used.val ?? 0)
  const limit = typeof monthlyLimit === 'number' ? monthlyLimit : (monthlyLimit.val ?? 0)
  if (limit <= 0 || spent < 0) return null
  return computeQuotaWindow({ label: 'Monthly included allowance', kind: 'billing', usedPercent: (Math.min(spent, limit) / limit) * 100, windowDurationMs: 0, resetAtMs: date(billingPeriodEnd), nowMs })
}

type GrokReading = { windows: QuotaWindow[] } | { note: string }

export async function readGrokQuota(agentDir: string, fetchImpl: typeof fetch, nowMs: number, signal: AbortSignal): Promise<GrokReading> {
  const auth = oauth(await readFile(join(agentDir, 'auth.json'), { encoding: 'utf8', signal }).catch(() => undefined))
  signal.throwIfAborted()
  if (auth._tag === 'None') return { note: 'Quota not reported. Sign in to xAI with Pi to check your Grok allowance.' }
  const { access, expires } = auth.value.xai
  if (expires <= nowMs) return { note: 'Quota not reported. Your Pi xAI sign-in has expired.' }

  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(5000)])
  async function get(url: typeof creditsUrl | typeof billingUrl, parse: (value: unknown, nowMs: number) => QuotaWindow | null) {
    try {
      const response = await fetchImpl(url, { method: 'GET', headers: { Authorization: `Bearer ${access}`, Accept: 'application/json', 'x-xai-token-auth': 'xai-grok-cli' }, redirect: 'error', signal: requestSignal })
      if (!response.ok) return null
      return parse(await response.json(), nowMs)
    } catch {
      signal.throwIfAborted()
      return null
    }
  }
  const readings = await Promise.all([get(creditsUrl, creditWindow), get(billingUrl, billingWindow)])
  signal.throwIfAborted()
  const windows = readings.filter((w) => w !== null)
  return windows.length ? { windows } : { note: 'Quota not reported. No measured Grok allowance is available.' }
}

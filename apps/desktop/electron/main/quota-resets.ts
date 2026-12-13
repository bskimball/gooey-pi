import { createHash } from 'node:crypto'
import { createActor } from 'xstate'
import { codexResetMachine, submitCredit } from './codexResetMachine'
import * as Schema from 'effect/Schema'
import type { QuotaResetOutcome } from 'apex-core/types/api'

// Codex backend-client/src/client/rate_limit_resets.rs. This endpoint only
// redeems an earned credit. It never buys an instant reset or adds overage.
const CREDITS = 'https://chatgpt.com/backend-api/wham/rate-limit-reset-credits'
const decodeCredits = Schema.decodeUnknownSync(
  Schema.Struct({
    available_count: Schema.Finite,
    credits: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        status: Schema.String,
        reset_type: Schema.String,
        expires_at: Schema.NullOr(Schema.String),
        title: Schema.optionalKey(Schema.NullOr(Schema.String)),
      }),
    ),
  }),
)
const decodeOutcome = Schema.decodeUnknownSync(
  Schema.Struct({
    code: Schema.Literals(['reset', 'already_redeemed', 'no_credit', 'nothing_to_reset']),
  }),
)

export type ConfirmReset = (detail: string) => Promise<boolean>
type Credentials = { access_token: string; account_id?: string | null }
const identity = (auth: Credentials) =>
  createHash('sha256')
    .update(JSON.stringify([auth.account_id, auth.access_token]))
    .digest('hex')

export function codexHeaders(auth: Credentials): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${auth.access_token}`, Accept: 'application/json' }
  if (auth.account_id) headers['chatgpt-account-id'] = auth.account_id
  return headers
}

export class CodexResets {
  private readonly lifecycle = createActor(codexResetMachine).start()

  observe(auth: Credentials, available: number | undefined) {
    this.lifecycle.send({ type: 'OBSERVE', reader: available && available > 0 ? identity(auth) : undefined })
  }

  async redeem(options: {
    readCredentials: () => Promise<Credentials | undefined>
    isCurrent: () => boolean
    confirm: ConfirmReset
    fetch: typeof fetch
    signal: AbortSignal
    now: () => number
    refresh: () => Promise<void>
  }): Promise<QuotaResetOutcome> {
    const state = this.lifecycle.getSnapshot()
    if (state.matches('busy')) return 'busy'
    const { reader } = state.context
    if (!reader || !options.isCurrent()) return 'stale'
    this.lifecycle.send({ type: 'REDEEM' })
    try {
      const auth = await options.readCredentials()
      if (!auth || reader !== identity(auth) || options.signal.aborted) return 'stale'
      const headers = codexHeaders(auth)
      const signal = () => AbortSignal.any([options.signal, AbortSignal.timeout(8000)])
      const response = await options.fetch(CREDITS, { headers, signal: signal(), redirect: 'error' })
      if (!response.ok) return 'unavailable'
      const details = decodeCredits(await response.json())
      const now = options.now()
      const credits = details.credits.flatMap((credit) => {
        const expires = credit.expires_at === null ? Infinity : Date.parse(credit.expires_at)
        if (credit.status !== 'available' || !credit.id.trim() || !(expires > now)) return []
        const title = credit.title?.trim() || (credit.reset_type === 'codex_rate_limits' ? 'Codex rate limits' : null)
        return title ? [{ id: credit.id, expires, title }] : []
      })
      const next = credits.sort((a, b) => a.expires - b.expires)[0]
      if (!next || !Number.isSafeInteger(details.available_count) || details.available_count < 1) {
        this.lifecycle.send({ type: 'NO_USABLE_CREDIT' })
        return details.available_count === 0 ? 'no_credit' : 'unavailable'
      }
      if (!options.isCurrent() || options.signal.aborted) return 'stale'
      const expiry = Number.isFinite(next.expires) ? `Expires ${new Date(next.expires).toLocaleString()}.` : 'No expiration reported.'
      const approved = await options.confirm(
        `${next.title}\n${expiry}\n\nThis uses one of ${details.available_count} banked resets on your signed-in Codex account. It cannot be undone. No purchase will be made.`,
      )
      if (!approved) return 'cancelled'
      const current = await options.readCredentials()
      if (!current || identity(current) !== reader || !options.isCurrent() || options.signal.aborted || next.expires <= options.now()) return 'stale'

      const key = submitCredit(this.lifecycle, next.id)
      const result = await options.fetch(`${CREDITS}/consume`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        redirect: 'error',
        signal: signal(),
        body: JSON.stringify({ credit_id: next.id, redeem_request_id: key }),
      })
      if (!result.ok) return 'unknown'
      const { code } = decodeOutcome(await result.json())
      this.lifecycle.send({ type: 'CONFIRMED' })
      return code
    } catch {
      return this.lifecycle.getSnapshot().matches({ busy: 'submitted' }) ? 'unknown' : 'unavailable'
    } finally {
      if (this.lifecycle.getSnapshot().can({ type: 'REFRESH' })) {
        this.lifecycle.send({ type: 'REFRESH' })
        // A failed usage refresh must not turn a successful redemption into a retry.
        await options.refresh().catch(() => undefined)
      }
      this.lifecycle.send({ type: 'FINISH' })
    }
  }
}

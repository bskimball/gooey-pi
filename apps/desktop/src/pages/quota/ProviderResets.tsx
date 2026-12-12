import { useState } from 'react'
import * as stylex from '@stylexjs/stylex'
import { ArrowUpRight } from '@/components/icons'
import { ApexButton } from '@/components/ui'
import type { ApexApi, ProviderQuotaCard, QuotaResetOutcome } from '@/types/api'
import { s } from '../quota.stylex'

const feedback: Record<QuotaResetOutcome, string> = {
  reset: 'Codex applied one banked reset.',
  already_redeemed: 'That reset was already used.',
  no_credit: 'No banked resets remain on this account.',
  nothing_to_reset: 'Your limits don’t need a reset yet. No reset was used.',
  busy: 'A reset is already in progress.',
  cancelled: '',
  stale: 'Usage or account changed. Refresh before using a reset.',
  unavailable: 'Could not verify the reset. Check Codex usage for details.',
  unknown: 'Could not confirm the result. Check Codex usage before trying again.',
}

interface Props {
  card: Pick<ProviderQuotaCard, 'id' | 'probeState' | 'availableResets'>
  quota: Pick<ApexApi['quota'], 'useCodexReset'>
  refreshing: boolean
  onOpenExternal(url: string): void
}

export function ProviderResets({ card, quota, refreshing, onOpenExternal }: Props) {
  const [status, setStatus] = useState<QuotaResetOutcome | 'pending' | null>(null)
  if (card.id !== 'openai' && card.id !== 'anthropic') return null
  const codex = card.id === 'openai'
  const available = codex && card.probeState === 'live' ? card.availableResets : undefined
  const pending = status === 'pending'
  const message = status && status !== 'pending' ? feedback[status] : null
  const review = async () => {
    setStatus('pending')
    try {
      setStatus(await quota.useCodexReset())
    } catch {
      setStatus('unknown')
    }
  }
  const url = codex ? 'https://chatgpt.com/codex/settings/usage' : 'https://claude.ai/settings/usage'
  return (
    <div {...stylex.props(s.note)}>
      <div {...stylex.props(s.header)}>
        <span {...stylex.props(s.value)}>
          {available === undefined ? 'One-time resets' : `${available} banked ${available === 1 ? 'reset' : 'resets'} available`}
        </span>
        {available !== undefined && available > 0 && (
          <ApexButton compact disabled={pending || refreshing} onClick={() => void review()}>
            {pending ? 'Checking…' : 'Use reset…'}
          </ApexButton>
        )}
        <ApexButton compact variant="quiet" icon={<ArrowUpRight size={13} />} onClick={() => onOpenExternal(url)}>
          {codex ? 'Codex usage' : 'Check in Claude'}
        </ApexButton>
      </div>
      {!codex && <p {...stylex.props(s.muted)}>Check availability and redeem in Claude under Usage → Limit resets.</p>}
      {message && <p role="status" {...stylex.props(s.muted)}>{message}</p>}
    </div>
  )
}

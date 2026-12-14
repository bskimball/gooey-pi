import { isNativeModelKey } from '@/lib/native-engine'
import type { ApexModelDescriptor } from '@/types/api'

export type ModelMentionSource = Pick<ApexModelDescriptor, 'key' | 'provider' | 'id' | 'name'>

export interface ModelMentionCandidate {
  token: string
  key: string
  label: string
  provider: string
  modelId: string
}

const boundaryBefore = (value: string | undefined): boolean =>
  value === undefined || /[\s([{"'`]/.test(value)

const endsModelMention = (value: string, end: number): boolean => {
  const next = value[end]
  if (next === undefined) return true
  if (next === '/') return false
  if (next === '.' && /[\w-]/.test(value[end + 1] ?? '')) return false
  return /[\s.,!?;:()[\]{}"'`]/.test(next)
}

function deriveRawShorthand(modelId: string): string {
  const trimmed = modelId.trim()
  const segments = trimmed.split('-').filter(Boolean)
  const tail = segments.at(-1)
  if (segments.length > 1 && tail && /^[a-z]{2,}$/i.test(tail)) {
    return tail.toLowerCase()
  }
  return trimmed.toLowerCase()
}

/** Builds Native `@model` mention candidates with collision-safe shorthand tokens. */
export function buildModelMentionCandidates(
  models: readonly ModelMentionSource[],
): ModelMentionCandidate[] {
  const nativeModels = models.filter((model) => isNativeModelKey(model.key))
  const shorthandCounts = new Map<string, number>()
  const idCounts = new Map<string, number>()

  for (const model of nativeModels) {
    const raw = deriveRawShorthand(model.id)
    shorthandCounts.set(raw, (shorthandCounts.get(raw) ?? 0) + 1)
    const idKey = model.id.trim().toLowerCase()
    idCounts.set(idKey, (idCounts.get(idKey) ?? 0) + 1)
  }

  const seenKeys = new Set<string>()
  const candidates: ModelMentionCandidate[] = []

  for (const model of nativeModels) {
    if (seenKeys.has(model.key)) continue
    seenKeys.add(model.key)

    const raw = deriveRawShorthand(model.id)
    const idKey = model.id.trim().toLowerCase()
    const token =
      (shorthandCounts.get(raw) ?? 0) === 1
        ? raw
        : (idCounts.get(idKey) ?? 0) === 1
          ? model.id.trim()
          : model.key.trim()

    candidates.push({
      token,
      key: model.key,
      label: model.name || model.id,
      provider: model.provider,
      modelId: model.id,
    })
  }

  return candidates
}

/** Filters and ranks Native model candidates for the composer `@` mention popover. */
export function filterModelMentionCandidates(
  query: string,
  models: readonly ModelMentionSource[],
  limit = 8,
): ModelMentionCandidate[] {
  const candidates = buildModelMentionCandidates(models)
  const needle = query.trim().toLowerCase()
  if (!needle) return candidates.slice(0, limit)

  const scored: Array<{ candidate: ModelMentionCandidate; rank: number; index: number }> = []

  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index]
    const token = candidate.token.toLowerCase()
    const modelId = candidate.modelId.toLowerCase()
    const key = candidate.key.toLowerCase()
    const label = candidate.label.toLowerCase()
    const provider = candidate.provider.toLowerCase()

    let rank = -1
    if (token === needle) rank = 0
    else if (token.startsWith(needle)) rank = 1
    else if (modelId.startsWith(needle) || key.startsWith(needle)) rank = 2
    else if (label.startsWith(needle) || provider.startsWith(needle)) rank = 3
    else if (
      token.includes(needle) ||
      modelId.includes(needle) ||
      key.includes(needle) ||
      label.includes(needle) ||
      provider.includes(needle)
    ) {
      rank = 4
    }

    if (rank >= 0) scored.push({ candidate, rank, index })
  }

  scored.sort(
    (left, right) =>
      left.rank - right.rank ||
      left.candidate.token.length - right.candidate.token.length ||
      left.index - right.index,
  )

  return scored.slice(0, limit).map((entry) => entry.candidate)
}

/**
 * Finds `@model` mentions in prompt text (matching shorthand token, full `modelId`,
 * or `provider/modelId` key), ignoring emails and file paths. Deduplicated in order.
 */
export function findModelMentions(
  text: string,
  models: readonly ModelMentionSource[],
): ModelMentionCandidate[] {
  const candidates = buildModelMentionCandidates(models)
  if (!candidates.length || !text.includes('@')) return []

  const aliases: Array<{ alias: string; candidate: ModelMentionCandidate }> = []
  for (const candidate of candidates) {
    const uniqueAliases = new Set([
      candidate.token.toLowerCase(),
      candidate.modelId.toLowerCase(),
      candidate.key.toLowerCase(),
    ])
    for (const alias of uniqueAliases) {
      if (alias) aliases.push({ alias, candidate })
    }
  }
  aliases.sort((left, right) => right.alias.length - left.alias.length)

  const lower = text.toLowerCase()
  const found: ModelMentionCandidate[] = []
  const seenKeys = new Set<string>()

  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== '@' || !boundaryBefore(text[index - 1])) continue
    const match = aliases.find(
      ({ alias }) =>
        lower.startsWith(alias, index + 1) && endsModelMention(text, index + 1 + alias.length),
    )
    if (!match) continue
    if (!seenKeys.has(match.candidate.key)) {
      seenKeys.add(match.candidate.key)
      found.push(match.candidate)
    }
    index += match.alias.length
  }

  return found
}

export const MODEL_ROUTING_BEGIN = '===== BEGIN APEX MODEL ROUTING ====='
export const MODEL_ROUTING_END = '===== END APEX MODEL ROUTING ====='

/** Formats a concise delegation routing hint wrapped in hidden sentinel delimiters for outgoing Native prompts. */
export function buildModelMentionNote(
  mentions: readonly ModelMentionCandidate[],
): string | undefined {
  if (!mentions.length) return undefined
  const body =
    mentions.length === 1
      ? `[Delegation hint: The user referenced @${mentions[0].token} (${mentions[0].key}). Delegate the relevant work to that exact model via apex_delegate_task without changing the active thread model.]`
      : `[Delegation hint: The user referenced ${mentions.map((mention) => `@${mention.token} (${mention.key})`).join(', ')}. Delegate the relevant work to those exact models via apex_delegate_task without changing the active thread model.]`
  return `${MODEL_ROUTING_BEGIN}\n${body}\n${MODEL_ROUTING_END}`
}

export function splitModelRoutingNote(text: string): { text: string; block: string | null } {
  const begin = text.indexOf(MODEL_ROUTING_BEGIN)
  if (begin === -1) return { text, block: null }
  const end = text.indexOf(MODEL_ROUTING_END, begin)
  if (end === -1) return { text, block: null }
  const block = text.slice(begin, end + MODEL_ROUTING_END.length)
  return {
    text: `${text.slice(0, begin)}${text.slice(end + MODEL_ROUTING_END.length)}`.trim(),
    block,
  }
}

export function stripModelRoutingNote(text: string): string {
  return splitModelRoutingNote(text).text
}

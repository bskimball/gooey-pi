export const SPACE_CONTEXT_BEGIN = '[Current Space context]'
export const SPACE_CONTEXT_END = '[End Space context]'

export interface SpaceContextBlockSplit {
  text: string
  block: string | null
}

/**
 * Strips the synthetic `[Current Space context]...[End Space context]` prefix
 * injected by `useCoordinatorRuntime` for model-facing Space prompts.
 */
export function splitSpaceContextBlock(text: string): SpaceContextBlockSplit {
  const begin = text.indexOf(SPACE_CONTEXT_BEGIN)
  if (begin < 0) return { text, block: null }
  const end = text.indexOf(SPACE_CONTEXT_END, begin)
  if (end < 0) return { text, block: null }
  const after = end + SPACE_CONTEXT_END.length
  const prefix = text.slice(0, begin)
  const suffix = text.slice(after)
  const cleaned = prefix.trim()
    ? `${prefix.trimEnd()}${suffix.trim() ? ` ${suffix.trimStart()}` : ''}`.trim()
    : suffix.trim()
  return {
    text: cleaned,
    block: text.slice(begin, after),
  }
}

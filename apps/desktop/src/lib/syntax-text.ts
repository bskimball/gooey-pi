export type SyntaxTokenKind = 'plain' | 'key' | 'string' | 'keyword' | 'number'

export interface SyntaxToken {
  start: number
  end: number
  text: string
  kind: SyntaxTokenKind
}

const TOKEN_PATTERN = /("(?:\\.|[^"\\])*")(?=\s*:)|("(?:\\.|[^"\\])*")|\b(true|false|null)\b|(-?\b\d+(?:\.\d+)?\b)/g
const SYNTAX_CACHE_MAX_ENTRIES = 128
const SYNTAX_CACHE_MAX_LENGTH = 65_536
const syntaxTokenCache = new Map<string, readonly SyntaxToken[]>()

/** Scan syntax-like tool text once, retaining offsets for stable rendering keys. */
export function tokenizeSyntaxText(text: string): readonly SyntaxToken[] {
  const cacheable = text.length <= SYNTAX_CACHE_MAX_LENGTH
  if (cacheable) {
    const cached = syntaxTokenCache.get(text)
    if (cached !== undefined) {
      syntaxTokenCache.delete(text)
      syntaxTokenCache.set(text, cached)
      return cached
    }
  }
  const tokens: SyntaxToken[] = []
  let cursor = 0
  TOKEN_PATTERN.lastIndex = 0
  for (let match = TOKEN_PATTERN.exec(text); match; match = TOKEN_PATTERN.exec(text)) {
    if (match.index > cursor) tokens.push({ start: cursor, end: match.index, text: text.slice(cursor, match.index), kind: 'plain' })
    const end = TOKEN_PATTERN.lastIndex
    const kind: SyntaxTokenKind = match[1] ? 'key' : match[2] ? 'string' : match[3] ? 'keyword' : 'number'
    tokens.push({ start: match.index, end, text: match[0], kind })
    cursor = end
  }
  if (cursor < text.length) tokens.push({ start: cursor, end: text.length, text: text.slice(cursor), kind: 'plain' })
  if (cacheable) {
    if (syntaxTokenCache.size >= SYNTAX_CACHE_MAX_ENTRIES) {
      const oldestKey = syntaxTokenCache.keys().next().value
      if (oldestKey !== undefined) syntaxTokenCache.delete(oldestKey)
    }
    syntaxTokenCache.set(text, tokens)
  }
  return tokens
}

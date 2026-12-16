/** Extract the next word or line chunk for partial ghost-text acceptance. */
export function nextGhostChunk(text: string): string {
  if (!text) return ''
  const match = /^(?:\r?\n[ \t]*|[ \t]+)?(?:[\p{L}\p{N}_$]+|[^\s\p{L}\p{N}_$]+)/u.exec(text)
  if (match && match[0].length > 0) return match[0]
  const whitespace = /^(?:\r?\n[ \t]*|[ \t]+)/.exec(text)
  if (whitespace && whitespace[0].length > 0) return whitespace[0]
  return text
}

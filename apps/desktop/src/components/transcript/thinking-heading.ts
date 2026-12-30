const MAX_HEADING_LENGTH = 54
const MIN_HEADING_LENGTH = 3
const MIN_COLON_LINE_LENGTH = 6
const MAX_COLON_LINE_LENGTH = 56

const ATX_HEADING = /^#{1,4}\s+(.+)$/
const STANDALONE_BOLD = /^\*\*(.+?)\*\*\s*:?$/
const BOLD_PREFIX = /^\*\*([^*\n]{3,64})\*\*/
const TITLE_COLON_LINE = /^[A-Za-z][^\n{}[\];]*:$/

const GENERIC_FILLER = new Set([
  'thinking',
  'plan',
  'note',
  'notes',
  'summary',
  'thoughts',
  'thought',
])

function cleanHeading(raw: string): string | undefined {
  let text = raw
    .replace(/\s+#+\s*$/, '')
    .replace(/\*\*/g, '')
    .replace(/__/g, '')
    .replace(/`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/:+$/, '')
    .trim()

  if (text.length < MIN_HEADING_LENGTH) return undefined
  if (GENERIC_FILLER.has(text.toLowerCase())) return undefined

  if (text.length > MAX_HEADING_LENGTH) {
    const slice = text.slice(0, MAX_HEADING_LENGTH - 1)
    const lastSpace = slice.lastIndexOf(' ')
    text = `${(lastSpace >= 32 ? slice.slice(0, lastSpace) : slice).trimEnd()}…`
  }

  return text
}

function candidateFromLine(trimmed: string): string | undefined {
  const atx = ATX_HEADING.exec(trimmed)
  if (atx) return atx[1]

  const standaloneBold = STANDALONE_BOLD.exec(trimmed)
  if (standaloneBold) return standaloneBold[1]

  const boldPrefix = BOLD_PREFIX.exec(trimmed)
  if (boldPrefix) return boldPrefix[1]

  if (
    trimmed.length >= MIN_COLON_LINE_LENGTH
    && trimmed.length <= MAX_COLON_LINE_LENGTH
    && !trimmed.endsWith('::')
    && !trimmed.includes('://')
    && TITLE_COLON_LINE.test(trimmed)
  ) {
    return trimmed
  }

  return undefined
}

/**
 * Scan a streaming thinking/reasoning block from the end backward to extract
 * the most recent meaningful phase heading, or `undefined` to fall back to "Thinking".
 */
export function extractThinkingHeading(text: string): string | undefined {
  if (!text) return undefined
  const lines = text.split(/\r?\n/)

  // Track triple-backtick code fences forward so comments like `# foo` inside
  // code blocks are not mistaken for markdown headings.
  const fenced = new Uint8Array(lines.length)
  let inFence = false
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trimStart().startsWith('```')) {
      fenced[i] = 1
      inFence = !inFence
    } else if (inFence) {
      fenced[i] = 1
    }
  }

  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (fenced[i]) continue
    const trimmed = lines[i].trim()
    if (!trimmed) continue
    const candidate = candidateFromLine(trimmed)
    if (!candidate) continue
    const cleaned = cleanHeading(candidate)
    if (cleaned) return cleaned
  }

  return undefined
}

export interface StreamingMarkdownBlocks {
  frozen: string[]
  active: string
}

const BLANK_LINE = /^[ \t]*$/
const OPEN_FENCE_LINE = /^(?:[ \t]*>[ \t]?)*[ \t]*(?:[-*+][ \t]+|\d{1,9}[.)][ \t]+)?(`{3,}|~{3,})(.*)$/
const CLOSE_FENCE_LINE = /^(?:[ \t]*>[ \t]?)*[ \t]*(`{3,}|~{3,})[ \t]*$/
const LIST_ITEM_LINE = /^[ ]{0,3}(?:[-*+][ \t]+|\d{1,9}[.)][ \t]+)/
const INDENTED_CONTINUATION_LINE = /^(?:[ ]{2,}|\t)/
const INDENTED_CODE_LINE = /^(?:[ ]{4}|\t)/
const BLOCKQUOTE_LINE = /^[ ]{0,3}>/
const REFERENCE_DEF_LINE = /^[ ]{0,3}\[[^\]]+\]:[ \t]*(?:\S|$)/
const MARKDOWN_IMAGE_FRAGMENT = /!\[[^\]]*\]\(/

interface LineSpan {
  start: number
  end: number
  text: string
}

function scanLines(text: string): LineSpan[] {
  const lines: LineSpan[] = []
  let start = 0
  while (start <= text.length) {
    const nl = text.indexOf('\n', start)
    if (nl === -1) {
      lines.push({ start, end: text.length, text: text.slice(start) })
      break
    }
    const end = nl > start && text.charCodeAt(nl - 1) === 13 ? nl - 1 : nl
    lines.push({ start, end, text: text.slice(start, end) })
    start = nl + 1
  }
  return lines
}

/**
 * Splits streaming Markdown into completed top-level `frozen` blocks and a single
 * trailing `active` block at safe blank-line boundaries so completed blocks do not
 * need to be re-parsed on every streamed token.
 *
 * Falls back to `{ frozen: [], active: text }` when reference-link or footnote
 * definitions appear outside fenced code blocks so cross-block references resolve.
 */
export function splitStreamingMarkdownBlocks(text: string): StreamingMarkdownBlocks {
  if (!text || !text.includes('\n')) return { frozen: [], active: text }

  const lines = scanLines(text)
  const splitStarts: number[] = []
  const splitEnds: number[] = []

  let openFence: { char: string; len: number } | null = null
  let blockStart = -1
  let blockEnd = -1
  let blockIsList = false
  let blockIsQuote = false
  let blockIsIndentedCode = false
  let lastNonBlankText = ''
  let inBlankRun = false

  for (let i = 0; i < lines.length; i += 1) {
    const span = lines[i]
    const line = span.text

    if (openFence) {
      const closeMatch = CLOSE_FENCE_LINE.exec(line)
      if (closeMatch && closeMatch[1][0] === openFence.char && closeMatch[1].length >= openFence.len) {
        openFence = null
      }
      if (!BLANK_LINE.test(line)) {
        blockEnd = span.end
        lastNonBlankText = line
      }
      continue
    }

    if (BLANK_LINE.test(line)) {
      if (blockStart !== -1) inBlankRun = true
      continue
    }

    if (REFERENCE_DEF_LINE.test(line)) {
      return { frozen: [], active: text }
    }

    if (inBlankRun && blockStart !== -1) {
      const continuesList = blockIsList && (LIST_ITEM_LINE.test(line) || INDENTED_CONTINUATION_LINE.test(line))
      const continuesQuote = blockIsQuote && BLOCKQUOTE_LINE.test(line)
      const continuesIndentedCode = blockIsIndentedCode && INDENTED_CODE_LINE.test(line)
      const continuesImageGallery =
        MARKDOWN_IMAGE_FRAGMENT.test(lastNonBlankText) && MARKDOWN_IMAGE_FRAGMENT.test(line)

      if (!continuesList && !continuesQuote && !continuesIndentedCode && !continuesImageGallery) {
        splitStarts.push(blockStart)
        splitEnds.push(blockEnd)
        blockStart = span.start
        blockIsList = LIST_ITEM_LINE.test(line)
        blockIsQuote = BLOCKQUOTE_LINE.test(line)
        blockIsIndentedCode = !blockIsList && !blockIsQuote && INDENTED_CODE_LINE.test(line)
      }
      inBlankRun = false
    } else if (blockStart === -1) {
      blockStart = span.start
      blockIsList = LIST_ITEM_LINE.test(line)
      blockIsQuote = BLOCKQUOTE_LINE.test(line)
      blockIsIndentedCode = !blockIsList && !blockIsQuote && INDENTED_CODE_LINE.test(line)
    } else {
      if (!blockIsList && LIST_ITEM_LINE.test(line)) blockIsList = true
      if (!blockIsQuote && BLOCKQUOTE_LINE.test(line)) blockIsQuote = true
    }

    const openMatch = OPEN_FENCE_LINE.exec(line)
    if (openMatch) {
      const marker = openMatch[1]
      const info = openMatch[2]
      if (!(marker[0] === '`' && info.includes('`'))) {
        openFence = { char: marker[0], len: marker.length }
      }
    }

    blockEnd = span.end
    lastNonBlankText = line
  }

  if (splitStarts.length === 0) return { frozen: [], active: text }

  const frozen: string[] = []
  for (let i = 0; i < splitStarts.length; i += 1) {
    frozen.push(text.slice(splitStarts[i], splitEnds[i]))
  }
  return {
    frozen,
    active: text.slice(blockStart),
  }
}

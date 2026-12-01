export interface DiffSegment {
  text: string
  changed: boolean
}

export interface EnrichedDiffLine {
  kind: 'add' | 'remove' | 'context' | 'gap'
  text: string
  segments?: DiffSegment[]
  oldLine?: number
  newLine?: number
}

export interface SplitDiffRow {
  left?: EnrichedDiffLine
  right?: EnrichedDiffLine
  gap?: string
}

type DiffLine = Pick<EnrichedDiffLine, 'kind' | 'text'>

const MAX_LINE_LENGTH = 1_000
const MAX_TOKENS = 240
const MIN_SIMILARITY = 0.35

export function tokenizeForWordDiff(line: string): string[] {
  return line.match(/[A-Za-z0-9_$]+|\s+|[^\s]/gu) ?? []
}

function appendSegment(segments: DiffSegment[], text: string, changed: boolean): void {
  const previous = segments.at(-1)
  if (previous?.changed === changed) previous.text += text
  else segments.push({ text, changed })
}

export function computeInlineWordDiff(
  removedText: string,
  addedText: string,
): { removed: DiffSegment[]; added: DiffSegment[] } | null {
  if (!removedText || !addedText || removedText === addedText) return null
  if (Math.max(removedText.length, addedText.length) > MAX_LINE_LENGTH) return null

  const before = tokenizeForWordDiff(removedText)
  const after = tokenizeForWordDiff(addedText)
  if (Math.max(before.length, after.length) > MAX_TOKENS) return null

  const comparableLength = Math.max(removedText.trim().length, addedText.trim().length)
  if (comparableLength === 0) return null

  const lcs = Array.from({ length: before.length + 1 }, () => new Uint16Array(after.length + 1))
  for (let i = before.length - 1; i >= 0; i -= 1) {
    for (let j = after.length - 1; j >= 0; j -= 1) {
      lcs[i][j] = before[i] === after[j]
        ? 1 + lcs[i + 1][j + 1]
        : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    }
  }

  const removed: DiffSegment[] = []
  const added: DiffSegment[] = []
  let unchangedChars = 0
  let i = 0
  let j = 0
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      const token = before[i]
      appendSegment(removed, token, false)
      appendSegment(added, token, false)
      const atEdge = i === 0 || j === 0 || i === before.length - 1 || j === after.length - 1
      if (!atEdge || token.trim()) unchangedChars += token.length
      i += 1
      j += 1
    } else if (i < before.length && (j === after.length || lcs[i + 1][j] >= lcs[i][j + 1])) {
      appendSegment(removed, before[i], true)
      i += 1
    } else {
      appendSegment(added, after[j], true)
      j += 1
    }
  }

  if (unchangedChars / comparableLength < MIN_SIMILARITY) return null
  if (removed.map((segment) => segment.text).join('') !== removedText) return null
  if (added.map((segment) => segment.text).join('') !== addedText) return null
  return { removed, added }
}

function endOfRun(lines: readonly DiffLine[], start: number, kind: 'remove' | 'add'): number {
  let end = start
  while (lines[end]?.kind === kind) end += 1
  return end
}

export function annotateWordDiffs<T extends DiffLine>(
  lines: readonly T[],
): Array<T & { segments?: DiffSegment[] }> {
  const annotated: Array<T & { segments?: DiffSegment[] }> = [...lines]
  for (let i = 0; i < lines.length;) {
    if (lines[i].kind !== 'remove') {
      i += 1
      continue
    }
    const addStart = endOfRun(lines, i, 'remove')
    const end = endOfRun(lines, addStart, 'add')
    const pairCount = Math.min(addStart - i, end - addStart)
    for (let offset = 0; offset < pairCount; offset += 1) {
      const removed = lines[i + offset]
      const added = lines[addStart + offset]
      const diff = computeInlineWordDiff(removed.text, added.text)
      if (diff) {
        annotated[i + offset] = { ...removed, segments: diff.removed }
        annotated[addStart + offset] = { ...added, segments: diff.added }
      }
    }
    i = end
  }
  return annotated
}

export function parseUnifiedDiffWithLineNumbers(diffText: string): EnrichedDiffLine[] {
  const lines: EnrichedDiffLine[] = []
  let oldLine = 0
  let newLine = 0
  let oldRemaining = 0
  let newRemaining = 0
  for (const line of diffText.split(/\r?\n/)) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: |$)/.exec(line)
    if (hunk) {
      oldLine = Number(hunk[1])
      oldRemaining = Number(hunk[2] ?? 1)
      newLine = Number(hunk[3])
      newRemaining = Number(hunk[4] ?? 1)
      lines.push({ kind: 'gap', text: line })
      continue
    }
    if (line.startsWith('diff --git ')) {
      oldRemaining = 0
      newRemaining = 0
      continue
    }

    const text = line.slice(1)
    if (line.startsWith('-') && oldRemaining > 0) {
      lines.push({ kind: 'remove', text, oldLine })
      oldLine += 1
      oldRemaining -= 1
    } else if (line.startsWith('+') && newRemaining > 0) {
      lines.push({ kind: 'add', text, newLine })
      newLine += 1
      newRemaining -= 1
    } else if (line.startsWith(' ') && oldRemaining > 0 && newRemaining > 0) {
      lines.push({ kind: 'context', text, oldLine, newLine })
      oldLine += 1
      newLine += 1
      oldRemaining -= 1
      newRemaining -= 1
    }
  }
  return annotateWordDiffs(lines)
}

export function buildSplitDiffRows(lines: readonly EnrichedDiffLine[]): SplitDiffRow[] {
  const rows: SplitDiffRow[] = []
  for (let i = 0; i < lines.length;) {
    const line = lines[i]
    switch (line.kind) {
      case 'gap':
        rows.push({ gap: line.text })
        break
      case 'context':
        rows.push({ left: line, right: line })
        break
      case 'add':
        rows.push({ right: line })
        break
      case 'remove': {
        const addStart = endOfRun(lines, i, 'remove')
        const end = endOfRun(lines, addStart, 'add')
        const rowCount = Math.max(addStart - i, end - addStart)
        for (let offset = 0; offset < rowCount; offset += 1) {
          const row: SplitDiffRow = {}
          if (i + offset < addStart) row.left = lines[i + offset]
          if (addStart + offset < end) row.right = lines[addStart + offset]
          rows.push(row)
        }
        i = end
        continue
      }
    }
    i += 1
  }
  return rows
}

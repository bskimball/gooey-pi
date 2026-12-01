import { describe, expect, it } from 'vitest'
import {
  annotateWordDiffs,
  buildSplitDiffRows,
  computeInlineWordDiff,
  parseUnifiedDiffWithLineNumbers,
  tokenizeForWordDiff,
  type EnrichedDiffLine,
} from '../../apps/desktop/src/lib/word-diff'

const unchanged = (text: string) => ({ text, changed: false })
const changed = (text: string) => ({ text, changed: true })

it('tokenizes identifiers, whitespace runs, and individual symbols without losing text', () => {
  const text = '  $drawIcon_2(🎨,\t\n!);'
  const tokens = tokenizeForWordDiff(text)
  expect(tokens).toEqual(['  ', '$drawIcon_2', '(', '🎨', ',', '\t\n', '!', ')', ';'])
  expect(tokens.join('')).toBe(text)
  expect(tokenizeForWordDiff('')).toEqual([])
})

describe('computeInlineWordDiff', () => {
  it('skips empty and identical lines', () => {
    expect(computeInlineWordDiff('', 'return value')).toBeNull()
    expect(computeInlineWordDiff('return value', '')).toBeNull()
    expect(computeInlineWordDiff('return value', 'return value')).toBeNull()
  })

  it('highlights only a replaced word and merges adjacent unchanged tokens', () => {
    expect(computeInlineWordDiff('return first value;', 'return second value;')).toEqual({
      removed: [unchanged('return '), changed('first'), unchanged(' value;')],
      added: [unchanged('return '), changed('second'), unchanged(' value;')],
    })
  })

  it('highlights camelCase identifiers as words and punctuation separately', () => {
    expect(computeInlineWordDiff('const value = obj.oldName(1);', 'const value = obj.newName[1];')).toEqual({
      removed: [unchanged('const value = obj.'), changed('oldName('), unchanged('1'), changed(')'), unchanged(';')],
      added: [unchanged('const value = obj.'), changed('newName['), unchanged('1'), changed(']'), unchanged(';')],
    })
  })

  it('keeps pure insertions and deletions on the side that actually changed', () => {
    expect(computeInlineWordDiff('return value;', 'return (value);')).toEqual({
      removed: [unchanged('return value;')],
      added: [unchanged('return '), changed('('), unchanged('value'), changed(')'), unchanged(';')],
    })
    expect(computeInlineWordDiff('return (value);', 'return value;')).toEqual({
      removed: [unchanged('return '), changed('('), unchanged('value'), changed(')'), unchanged(';')],
      added: [unchanged('return value;')],
    })
  })

  it('uses a character ratio and does not count indentation as similarity', () => {
    expect(computeInlineWordDiff('shared x', `shared ${'z'.repeat(13)}`)).not.toBeNull()
    expect(computeInlineWordDiff('shared x', `shared ${'z'.repeat(14)}`)).toBeNull()
    expect(computeInlineWordDiff('        alpha()', '        removedEntirely();')).toBeNull()
  })

  it('caps both line length and token count before comparing', () => {
    const commonWord = 'a'.repeat(998)
    expect(computeInlineWordDiff(`${commonWord} x`, `${commonWord} y`)).not.toBeNull()
    expect(computeInlineWordDiff(`${commonWord} x`, `${commonWord} yz`)).toBeNull()

    const punctuation = '('.repeat(239)
    expect(computeInlineWordDiff(`${punctuation}x`, `${punctuation}y`)).not.toBeNull()
    expect(computeInlineWordDiff(`${punctuation}x`, `${punctuation}!y`)).toBeNull()
  })
})

it('annotates replacement runs by index without crossing gaps or mutating the input', () => {
  const lines = [
    { kind: 'remove', text: 'return first value;', source: 1 },
    { kind: 'remove', text: 'const second = 2;', source: 2 },
    { kind: 'remove', text: 'const unpaired = 3;', source: 3 },
    { kind: 'add', text: 'return next value;', source: 4 },
    { kind: 'add', text: 'const second = 4;', source: 5 },
    { kind: 'remove', text: 'return left value;', source: 6 },
    { kind: 'gap', text: '@@ -8,0 +8 @@', source: 7 },
    { kind: 'add', text: 'return right value;', source: 8 },
  ] as const

  const annotated = annotateWordDiffs(lines)
  expect(annotated.map((line) => line.segments?.filter((segment) => segment.changed).map((segment) => segment.text))).toEqual([
    ['first'], ['2'], undefined, ['next'], ['4'], undefined, undefined, undefined,
  ])
  expect(annotated.map((line) => line.source)).toEqual(lines.map((line) => line.source))
  expect(lines.every((line) => !('segments' in line))).toBe(true)
})

it('parses numbered hunks, dropping metadata without dropping similar-looking file content', () => {
  const firstHunk = '@@ -3,4 +8,4 @@ function example()'
  const secondHunk = '@@ -20 +40 @@'
  const newFileHunk = '@@ -0,0 +1 @@'
  const diff = [
    'diff --git a/example b/example',
    'index 1234567..89abcde 100644',
    '--- a/example',
    '+++ b/example',
    firstHunk,
    ' context',
    '--- keep this before',
    '+++ keep this after',
    ' ',
    ' context after',
    secondHunk,
    '-return oldValue;',
    '\\ No newline at end of file',
    '+return newValue;',
    '\\ No newline at end of file',
    'diff --git a/added b/added',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/added',
    newFileHunk,
    '+added contents',
    '',
  ].join('\r\n')

  expect(parseUnifiedDiffWithLineNumbers(diff)).toEqual([
    { kind: 'gap', text: firstHunk },
    { kind: 'context', text: 'context', oldLine: 3, newLine: 8 },
    { kind: 'remove', text: '-- keep this before', oldLine: 4, segments: [changed('--'), unchanged(' keep this '), changed('before')] },
    { kind: 'add', text: '++ keep this after', newLine: 9, segments: [changed('++'), unchanged(' keep this '), changed('after')] },
    { kind: 'context', text: '', oldLine: 5, newLine: 10 },
    { kind: 'context', text: 'context after', oldLine: 6, newLine: 11 },
    { kind: 'gap', text: secondHunk },
    { kind: 'remove', text: 'return oldValue;', oldLine: 20, segments: [unchanged('return '), changed('oldValue'), unchanged(';')] },
    { kind: 'add', text: 'return newValue;', newLine: 40, segments: [unchanged('return '), changed('newValue'), unchanged(';')] },
    { kind: 'gap', text: newFileHunk },
    { kind: 'add', text: 'added contents', newLine: 1 },
  ])
})

describe('buildSplitDiffRows', () => {
  const gap: EnrichedDiffLine = { kind: 'gap', text: '@@ -1,3 +1,3 @@' }
  const context: EnrichedDiffLine = { kind: 'context', text: 'context', oldLine: 1, newLine: 1 }
  const oldOne: EnrichedDiffLine = { kind: 'remove', text: 'old one', oldLine: 2, segments: [changed('old'), unchanged(' one')] }
  const oldTwo: EnrichedDiffLine = { kind: 'remove', text: 'old two', oldLine: 3 }
  const newOne: EnrichedDiffLine = { kind: 'add', text: 'new one', newLine: 2, segments: [changed('new'), unchanged(' one')] }
  const newTwo: EnrichedDiffLine = { kind: 'add', text: 'new two', newLine: 3 }

  it('keeps gap rows, mirrors context, and aligns balanced replacements', () => {
    expect(buildSplitDiffRows([gap, context, oldOne, oldTwo, newOne, newTwo])).toStrictEqual([
      { gap: gap.text },
      { left: context, right: context },
      { left: oldOne, right: newOne },
      { left: oldTwo, right: newTwo },
    ])
  })

  it('leaves the opposite side empty for surplus and standalone lines', () => {
    expect(buildSplitDiffRows([oldOne, oldTwo, newOne, gap, oldOne, newOne, newTwo])).toStrictEqual([
      { left: oldOne, right: newOne },
      { left: oldTwo },
      { gap: gap.text },
      { left: oldOne, right: newOne },
      { right: newTwo },
    ])
    expect(buildSplitDiffRows([newOne, newTwo, oldOne, oldTwo])).toStrictEqual([
      { right: newOne }, { right: newTwo }, { left: oldOne }, { left: oldTwo },
    ])
  })
})

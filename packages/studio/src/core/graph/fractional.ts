export const FRACTIONAL_DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const maxLength = 128
const radix = FRACTIONAL_DIGITS.length
const minimum = 'A' + '0'.repeat(26)

// Headers Z, a have one integer digit, Y, b have two, through A, z with 26.
function integerLength(key: string): number {
  return key[0] >= 'a' ? key.charCodeAt(0) - 97 + 2 : 90 - key.charCodeAt(0) + 2
}

export function isValidFractionalIndex(value: string): boolean {
  if (value.length > maxLength || !/^[A-Za-z][0-9A-Za-z]+$/.test(value) || value === minimum) return false
  const length = integerLength(value)
  return value.length === length || (value.length > length && !value.endsWith('0'))
}

export function compareFractionalIndex(a: string, b: string): -1 | 0 | 1 {
  return a < b ? -1 : a > b ? 1 : 0
}

function stepInteger(integer: string, direction: 1 | -1): string | null {
  const fill = direction === 1 ? '0' : 'z'
  for (let i = integer.length - 1; i > 0; i--) {
    const next = FRACTIONAL_DIGITS[FRACTIONAL_DIGITS.indexOf(integer[i]) + direction]
    if (next) return integer.slice(0, i) + next + fill.repeat(integer.length - i - 1)
  }
  const head = integer[0]
  if (direction === 1 && head === 'Z') return 'a0'
  if (direction === -1 && head === 'a') return 'Zz'
  const next = String.fromCharCode(integer.charCodeAt(0) + direction)
  if (next < 'A' || next > 'z') return null
  return next + fill.repeat(integerLength(next) - 1)
}

// Missing lower digits are zero. Once we take the lower of adjacent digits,
// the remaining suffix is unconstrained above. Never end a fraction in zero.
function midpoint(lower: string, upper: string | null): string {
  let result = ''
  for (let i = 0; ; i++) {
    const lo = FRACTIONAL_DIGITS.indexOf(lower[i] ?? '0')
    const hi = upper === null ? radix : FRACTIONAL_DIGITS.indexOf(upper[i])
    if (hi - lo > 1) return result + FRACTIONAL_DIGITS[Math.floor((lo + hi) / 2)]
    result += FRACTIONAL_DIGITS[lo]
    if (lo < hi) upper = null
  }
}

function validateBounds(a: string | null, b: string | null): void {
  if (a !== null && b !== null && compareFractionalIndex(a, b) >= 0) throw new RangeError('Expected fractional indices in strictly increasing order (a < b)')
  if ((a !== null && !isValidFractionalIndex(a)) || (b !== null && !isValidFractionalIndex(b))) throw new RangeError('Invalid fractional index (maximum 128 characters)')
}

function between(a: string | null, b: string | null): string {
  if (a === null) {
    if (b === null) return 'a0'
    const right = b.slice(0, integerLength(b))
    if (right === minimum) return minimum + midpoint('', b.slice(right.length))
    if (right !== b) return right
    const previous = stepInteger(right, -1)
    return previous && previous !== minimum ? previous : minimum + midpoint('', null)
  }
  const left = a.slice(0, integerLength(a))
  const fraction = a.slice(left.length)
  if (b?.startsWith(left)) return left + midpoint(fraction, b.slice(left.length))
  const next = stepInteger(left, 1)
  if (next && (b === null || next < b)) return next
  return left + midpoint(fraction, null)
}

export function generateKeyBetween(a: string | null, b: string | null): string {
  validateBounds(a, b)
  const key = between(a, b)
  if (key.length > maxLength) throw new RangeError('Fractional index exceeds 128 characters')
  return key
}

export function generateNKeysBetween(a: string | null, b: string | null, n: number): string[] {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('Expected a non-negative integer key count')
  validateBounds(a, b)
  const keys: string[] = []
  function fill(left: string | null, right: string | null, count: number): void {
    if (!count) return
    const middle = generateKeyBetween(left, right)
    const half = Math.floor(count / 2)
    fill(left, middle, half)
    keys.push(middle)
    fill(middle, right, count - half - 1)
  }
  fill(a, b, n)
  return keys
}

// Prior releases used the repository slug for the built-in pet and its
// unhyphenated form for local data. Use these only to read existing records.
export const LEGACY_DESKTOP_SLUG = 'gooey-pi'
export const LEGACY_DESKTOP_ID = LEGACY_DESKTOP_SLUG.replaceAll('-', '')
export const LEGACY_MESSAGE_PREFIX = LEGACY_DESKTOP_ID.toUpperCase()

// Normalize only display/routing delimiters. Signed payloads must be verified verbatim.
export function normalizeSavedRouting(text: string): string {
  if (!text.includes(LEGACY_MESSAGE_PREFIX)) return text
  for (const kind of ['SESSION REFERENCES', 'CAPABILITY ROUTING']) {
    for (const boundary of ['BEGIN', 'END']) {
      text = text.replaceAll('===== ' + boundary + ' ' + LEGACY_MESSAGE_PREFIX + ' ' + kind + ' =====', '===== ' + boundary + ' APEX ' + kind + ' =====')
    }
  }
  return text
}

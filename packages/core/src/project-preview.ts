/** Check the literal authority too, since URL accepts alternate numeric IPv4 forms. */
export function isProjectPreviewUrl(value: string): boolean {
  if (!/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(value) || /[\s\\]/.test(value)) return false
  try {
    const url = new URL(value)
    return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && !url.username && !url.password
  } catch {
    return false
  }
}

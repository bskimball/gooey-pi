export const MCP_TOOL_TIMEOUT_MS = 3_600_000

/** Keep bearer-authenticated loopback MCP requests out of inherited proxies. */
export function withLoopbackNoProxy(env: NodeJS.ProcessEnv, platform = process.platform): Record<string, string> {
  const child: Record<string, string> = {}
  const entries = new Map<string, string>()
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue
    if (key.toUpperCase() !== 'NO_PROXY') {
      child[key] = value
      continue
    }
    for (const entry of value.split(',')) {
      const host = entry.trim()
      const normalized = host.toLowerCase()
      if (host && !entries.has(normalized)) entries.set(normalized, host)
    }
  }
  for (const host of ['127.0.0.1', 'localhost']) entries.set(host, host)
  child.NO_PROXY = [...entries.values()].join(',')
  if (platform !== 'win32') child.no_proxy = child.NO_PROXY
  return child
}

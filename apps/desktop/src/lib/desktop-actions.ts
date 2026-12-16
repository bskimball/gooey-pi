import type { ApexApi } from '@/types/api'
import { errorMessage } from './errors'

type ShellApi = Pick<ApexApi['app'], 'openExternal' | 'revealPath'>

/**
 * The main process answers these shell requests with a boolean instead of a
 * rejection so a denied path or URL cannot crash a caller. A dropped `false`
 * would leave the click looking like a no-op, so every caller turns the result
 * into display text: null means the request reached the operating system.
 */
export async function openExternalUrl(app: ShellApi, url: string): Promise<string | null> {
  try {
    return await app.openExternal(url) ? null : `Apex could not open ${url}.`
  } catch (error) {
    return errorMessage(error)
  }
}

export async function revealPath(app: ShellApi, path: string): Promise<string | null> {
  try {
    return await app.revealPath(path) ? null : `Apex could not reveal ${path} in your file manager.`
  } catch (error) {
    return errorMessage(error)
  }
}

export async function openInVsCode(app: Pick<ApexApi['app'], 'openInVsCode'>, path: string, line?: number, column?: number): Promise<string | null> {
  try {
    return await app.openInVsCode(path, line, column) ? null : `Apex could not open ${path} in VS Code. Is VS Code installed?`
  } catch (error) {
    return errorMessage(error)
  }
}

export function pathToFileUrl(path: string): string {
  const encoded = path
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .split('/')
    .map((segment, index) => (index === 0 && /^[A-Za-z]:$/.test(segment) ? segment : encodeURIComponent(segment)))
    .join('/')
  return encoded.startsWith('/') ? `file://${encoded}` : `file:///${encoded}`
}

import { randomBytes } from 'node:crypto'
import type { Session } from 'electron'
import {
  parseWidgetFrameToken,
  WIDGET_POLICY,
  WIDGET_SCHEME,
  widgetFrameUrl,
} from 'apex-core/widgets'

export interface RegisteredWidgetDocument {
  html: string
  state: unknown
  createdAt: number
}

const MAX_REGISTERED_WIDGET_TOKENS = 64

/**
 * In-memory registry mapping opaque single-session render tokens to authorized
 * widget HTML + persisted initial state. `apex-widget://` only serves tokens
 * registered via authorized main-process IPC calls, never raw filesystem paths.
 */
export class WidgetProtocolRegistry {
  private readonly entries = new Map<string, RegisteredWidgetDocument>()

  register(html: string, state: unknown): string {
    if (this.entries.size >= MAX_REGISTERED_WIDGET_TOKENS) {
      const oldest = this.entries.keys().next().value
      if (oldest !== undefined) this.entries.delete(oldest)
    }
    const token = randomBytes(24).toString('base64url')
    this.entries.set(token, { html, state, createdAt: Date.now() })
    return widgetFrameUrl(token)
  }

  get(token: string): RegisteredWidgetDocument | undefined {
    return this.entries.get(token)
  }

  clear(): void {
    this.entries.clear()
  }
}

function escapeInlineScriptJson(raw: string): string {
  return raw
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

function serializeInitialState(state: unknown): string {
  try {
    const json = JSON.stringify(state ?? null)
    return escapeInlineScriptJson(json === undefined ? 'null' : json)
  } catch {
    return 'null'
  }
}

function widgetBootstrapScript(initialState: unknown): string {
  const serialized = serializeInitialState(initialState)
  return `<script>(()=>{const initialState=${serialized};const post=(payload)=>{try{window.parent.postMessage(payload,'*')}catch{}};const api=Object.freeze({initialState,saveState(state){post({type:'apex:widget:save-state',state})},sendFeedback(text){if(typeof text!=='string')return;post({type:'apex:widget:feedback',text})}});Object.defineProperty(window,'apexWidget',{value:api,writable:false,configurable:false,enumerable:true})})();</script>`
}

/**
 * Injects the tiny frozen `window.apexWidget` postMessage helper into widget HTML
 * without granting any Node/Electron preload APIs.
 */
export function buildWidgetDocument(html: string, initialState: unknown): string {
  const script = widgetBootstrapScript(initialState)
  const headMatch = /<head\b[^>]*>/i.exec(html)
  if (headMatch) {
    const insertAt = headMatch.index + headMatch[0].length
    return `${html.slice(0, insertAt)}${script}${html.slice(insertAt)}`
  }
  const htmlMatch = /<html\b[^>]*>/i.exec(html)
  if (htmlMatch) {
    const insertAt = htmlMatch.index + htmlMatch[0].length
    return `${html.slice(0, insertAt)}<head>${script}</head>${html.slice(insertAt)}`
  }
  return `<!doctype html><html><head><meta charset="utf-8" />${script}</head><body>${html}</body></html>`
}

export function widgetProtocolResponse(
  request: Pick<Request, 'url' | 'method'>,
  registry: WidgetProtocolRegistry,
): Response {
  const token = request.method === 'GET' ? parseWidgetFrameToken(request.url) : null
  const entry = token ? registry.get(token) : undefined
  if (!entry) {
    return new Response('Widget unavailable', {
      status: token ? 404 : 400,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Security-Policy': WIDGET_POLICY,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
      },
    })
  }
  return new Response(buildWidgetDocument(entry.html, entry.state), {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': WIDGET_POLICY,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    },
  })
}

export function installWidgetProtocol(targetSession: Session, registry: WidgetProtocolRegistry): void {
  targetSession.protocol.handle(WIDGET_SCHEME, (request) => widgetProtocolResponse(request, registry))
}

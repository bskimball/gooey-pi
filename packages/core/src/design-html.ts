// Pure source-mapped HTML parser, CSS :root token extractor, asset rewriter,
// sandboxed artboard instrumenter, and surgical HTML source patchers.
// No Node imports so both main-process and renderer can import directly.

export interface DesignToken {
  name: string
  value: string
  valueStart: number
  valueEnd: number
  line: number
}

export interface DesignArtboardMeta {
  width?: number
  height?: number
  label?: string
}

export interface HtmlAttr {
  name: string
  value: string
  /** Full attribute span including name and value. */
  start: number
  end: number
  nameStart: number
  nameEnd: number
  valStart?: number
  valEnd?: number
  quote?: '"' | "'"
}

export interface HtmlNode {
  nodeId: string
  tag: string
  parentId?: string
  children: string[]
  start: number
  end: number
  openStart: number
  openEnd: number
  /** Index right before `>` or `/>` in the opening tag (for inserting attributes). */
  openInsert: number
  selfClosing: boolean
  closeStart?: number
  closeEnd?: number
  attrs: HtmlAttr[]
  lineStart: number
  lineEnd: number
}

export interface ParsedHtml {
  nodes: HtmlNode[]
  byId: Record<string, HtmlNode>
  roots: string[]
  lineOffsets: number[]
}

export interface InstrumentedHtml {
  html: string
  parsed: ParsedHtml
  tokens: DesignToken[]
  meta: DesignArtboardMeta
  hasScripts: boolean
  externalScripts: string[]
}

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
])

const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title'])

const EXECUTABLE_SCRIPT_TYPES = new Set([
  '',
  'module',
  'text/javascript',
  'application/javascript',
  'text/ecmascript',
  'application/ecmascript',
  'application/x-javascript',
  'text/javascript1.0',
  'text/javascript1.1',
  'text/javascript1.2',
  'text/javascript1.3',
  'text/javascript1.4',
  'text/javascript1.5',
])

export function isExecutableScriptType(typeAttr: string | undefined): boolean {
  const mime = (typeAttr ?? '').trim().toLowerCase().split(';')[0]?.trim() ?? ''
  return EXECUTABLE_SCRIPT_TYPES.has(mime)
}

function computeLineOffsets(src: string): number[] {
  const offsets = [0]
  for (let i = 0; i < src.length; i += 1) {
    if (src.charCodeAt(i) === 10) offsets.push(i + 1)
  }
  return offsets
}

export function lineNumberAt(offsets: readonly number[], index: number): number {
  let lo = 0
  let hi = offsets.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (offsets[mid] <= index) lo = mid + 1
    else hi = mid - 1
  }
  return Math.max(1, hi + 1)
}

/** Validates and normalizes a relative POSIX design file path (rejecting traversal and absolute paths). */
export function cleanDesignFilePath(raw: string): string | undefined {
  if (typeof raw !== 'string') return undefined
  const normalized = raw.replace(/\\/g, '/').trim().replace(/^\.\//, '')
  if (!normalized || normalized.startsWith('/') || normalized.includes('\0') || normalized.includes(':')) return undefined
  const parts = normalized.split('/').filter(Boolean)
  if (!parts.length) return undefined
  for (const part of parts) {
    if (part === '.' || part === '..') return undefined
  }
  return parts.join('/')
}

/** Source-mapped HTML tokenizer/parser preserving exact character spans for surgical edits. */
export function parseHtmlSource(src: string): ParsedHtml {
  const lineOffsets = computeLineOffsets(src)
  const nodes: HtmlNode[] = []
  const byId: Record<string, HtmlNode> = {}
  const roots: string[] = []
  const stack: HtmlNode[] = []
  let seq = 0
  let i = 0
  const len = src.length

  while (i < len) {
    const lt = src.indexOf('<', i)
    if (lt < 0) break
    i = lt

    // HTML comment
    if (src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4)
      i = end < 0 ? len : end + 3
      continue
    }

    // Doctype / CDATA / processing instruction
    if (src.startsWith('<!', i) || src.startsWith('<?', i)) {
      const end = src.indexOf('>', i + 2)
      i = end < 0 ? len : end + 1
      continue
    }

    // Closing tag
    if (src.startsWith('</', i)) {
      const nameStart = i + 2
      let p = nameStart
      while (p < len && /[\w:-]/.test(src[p])) p += 1
      const tag = src.slice(nameStart, p).toLowerCase()
      const gt = src.indexOf('>', p)
      const closeEnd = gt < 0 ? len : gt + 1
      for (let s = stack.length - 1; s >= 0; s -= 1) {
        if (stack[s].tag === tag) {
          for (let k = stack.length - 1; k > s; k -= 1) {
            const unclosed = stack.pop()!
            unclosed.end = i
            unclosed.lineEnd = lineNumberAt(lineOffsets, Math.max(unclosed.start, i - 1))
          }
          const matched = stack.pop()!
          matched.closeStart = i
          matched.closeEnd = closeEnd
          matched.end = closeEnd
          matched.lineEnd = lineNumberAt(lineOffsets, Math.max(matched.start, closeEnd - 1))
          break
        }
      }
      i = closeEnd
      continue
    }

    // Opening tag
    let p = i + 1
    if (p >= len || !/[A-Za-z]/.test(src[p])) {
      i += 1
      continue
    }
    const tagStart = p
    while (p < len && /[\w:-]/.test(src[p])) p += 1
    const tag = src.slice(tagStart, p).toLowerCase()
    const attrs: HtmlAttr[] = []
    let selfClosing = false
    let openInsert = p

    while (p < len) {
      while (p < len && /\s/.test(src[p])) p += 1
      if (p >= len) break
      if (src[p] === '>') {
        openInsert = p
        p += 1
        break
      }
      if (src[p] === '/' && src[p + 1] === '>') {
        selfClosing = true
        openInsert = p
        p += 2
        break
      }
      const attrStart = p
      while (p < len && !/[\s=/>]/.test(src[p])) p += 1
      if (p === attrStart) {
        p += 1
        continue
      }
      const attrNameEnd = p
      const attrName = src.slice(attrStart, attrNameEnd).toLowerCase()
      while (p < len && /\s/.test(src[p])) p += 1
      let value = ''
      let valStart: number | undefined
      let valEnd: number | undefined
      let quote: '"' | "'" | undefined
      if (src[p] === '=') {
        p += 1
        while (p < len && /\s/.test(src[p])) p += 1
        if (src[p] === '"' || src[p] === "'") {
          quote = src[p] as '"' | "'"
          p += 1
          valStart = p
          const closeQ = src.indexOf(quote, p)
          if (closeQ < 0) {
            valEnd = len
            value = src.slice(valStart, len)
            p = len
          } else {
            valEnd = closeQ
            value = src.slice(valStart, valEnd)
            p = closeQ + 1
          }
        } else {
          valStart = p
          while (p < len && !/[\s>]/.test(src[p])) p += 1
          valEnd = p
          value = src.slice(valStart, valEnd)
        }
      }
      attrs.push({
        name: attrName,
        value,
        start: attrStart,
        end: p,
        nameStart: attrStart,
        nameEnd: attrNameEnd,
        ...(valStart !== undefined ? { valStart, valEnd } : {}),
        ...(quote ? { quote } : {}),
      })
    }

    const openEnd = p
    const isVoid = selfClosing || VOID_TAGS.has(tag)
    const parent = stack[stack.length - 1]
    const nodeId = `n${++seq}`
    const node: HtmlNode = {
      nodeId,
      tag,
      ...(parent ? { parentId: parent.nodeId } : {}),
      children: [],
      start: i,
      end: openEnd,
      openStart: i,
      openEnd,
      openInsert,
      selfClosing: isVoid,
      attrs,
      lineStart: lineNumberAt(lineOffsets, i),
      lineEnd: lineNumberAt(lineOffsets, Math.max(i, openEnd - 1)),
    }
    nodes.push(node)
    byId[nodeId] = node
    if (parent) parent.children.push(nodeId)
    else roots.push(nodeId)

    // Raw text tags (<script>, <style>, <textarea>, <title>) consume until matching </tag>
    if (!isVoid && RAW_TEXT_TAGS.has(tag)) {
      const closeRe = new RegExp(`</${tag}\\s*>`, 'ig')
      closeRe.lastIndex = openEnd
      const match = closeRe.exec(src)
      if (match) {
        node.closeStart = match.index
        node.closeEnd = match.index + match[0].length
        node.end = node.closeEnd
        node.lineEnd = lineNumberAt(lineOffsets, Math.max(node.start, node.end - 1))
        i = node.end
      } else {
        node.end = len
        node.lineEnd = lineNumberAt(lineOffsets, Math.max(node.start, len - 1))
        i = len
      }
      continue
    }

    if (!isVoid) stack.push(node)
    i = openEnd
  }

  while (stack.length) {
    const unclosed = stack.pop()!
    unclosed.end = len
    unclosed.lineEnd = lineNumberAt(lineOffsets, Math.max(unclosed.start, len - 1))
  }

  return { nodes, byId, roots, lineOffsets }
}

/** Extracts `:root { --token: value; }` CSS custom properties from `<style>` blocks with exact spans. */
export function extractTokens(html: string): DesignToken[] {
  const parsed = parseHtmlSource(html)
  const tokens: DesignToken[] = []
  const seen = new Set<string>()
  const rootRe = /:root\s*\{([\s\S]*?)\}/gi
  const declRe = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;{}]+?)\s*(?:;|$)/g

  for (const node of parsed.nodes) {
    if (node.tag !== 'style' || node.closeStart === undefined) continue
    const css = html.slice(node.openEnd, node.closeStart)
    rootRe.lastIndex = 0
    let block: RegExpExecArray | null
    while ((block = rootRe.exec(css))) {
      const bodyOffset = node.openEnd + block.index + block[0].indexOf('{') + 1
      const body = block[1]
      declRe.lastIndex = 0
      let decl: RegExpExecArray | null
      while ((decl = declRe.exec(body))) {
        const name = decl[1]
        if (seen.has(name)) continue
        seen.add(name)
        const rawValue = decl[2].trim()
        const colonIdx = decl[0].indexOf(':')
        const valueRel = decl[0].indexOf(rawValue, colonIdx + 1)
        const valueStart = bodyOffset + decl.index + valueRel
        const valueEnd = valueStart + rawValue.length
        tokens.push({
          name,
          value: rawValue,
          valueStart,
          valueEnd,
          line: lineNumberAt(parsed.lineOffsets, valueStart),
        })
      }
    }
  }
  return tokens
}

/** Surgically updates a `:root` CSS custom property value in an HTML document. */
export function patchToken(html: string, tokenName: string, nextValue: string): string {
  const cleanVal = nextValue.replace(/[;{}<>]/g, '').trim()
  if (!cleanVal) return html
  const tokens = extractTokens(html)
  const match = tokens.find((t) => t.name === tokenName)
  if (!match) return html
  return html.slice(0, match.valueStart) + cleanVal + html.slice(match.valueEnd)
}

/** Extracts `<meta name="apex-artboard" content="WxH" data-label="Label">` (also accepts `pine-artboard`). */
export function extractArtboardMeta(html: string): DesignArtboardMeta {
  const parsed = parseHtmlSource(html)
  for (const node of parsed.nodes) {
    if (node.tag !== 'meta') continue
    const name = node.attrs.find((a) => a.name === 'name')?.value.trim().toLowerCase()
    if (name !== 'apex-artboard' && name !== 'pine-artboard') continue
    const content = node.attrs.find((a) => a.name === 'content')?.value.trim() ?? ''
    const m = /^(\d{2,4})\s*[x×]\s*(\d{2,4})$/i.exec(content)
    const label = node.attrs.find((a) => a.name === 'data-label' || a.name === 'title')?.value.trim() || undefined
    if (m) {
      return {
        width: Math.min(4096, Math.max(200, Number(m[1]))),
        height: Math.min(4096, Math.max(200, Number(m[2]))),
        ...(label ? { label } : {}),
      }
    }
    return label ? { label } : {}
  }
  return {}
}

/** Resolves a relative URL against a design file's POSIX path. */
export function resolveRelativeAsset(baseFile: string, ref: string): string | undefined {
  const trimmed = ref.trim()
  if (!trimmed || /^(?:https?:|data:|blob:|mailto:|tel:|#|javascript:|vbscript:|\/\/)/i.test(trimmed)) return undefined
  const cleanRef = trimmed.split(/[?#]/)[0]
  if (!cleanRef || cleanRef.startsWith('/')) return undefined
  const dirParts = baseFile.replace(/\\/g, '/').split('/').slice(0, -1)
  for (const seg of cleanRef.replace(/\\/g, '/').split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (!dirParts.length) return undefined
      dirParts.pop()
    } else {
      dirParts.push(seg)
    }
  }
  return cleanDesignFilePath(dirParts.join('/'))
}

export function extractCssUrls(css: string): string[] {
  const urls: string[] = []
  const re = /url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(css))) {
    if (m[2]) urls.push(m[2].trim())
  }
  const importRe = /@import\s+(?:url\(\s*)?(['"])([^'"]+)\1/gi
  while ((m = importRe.exec(css))) {
    if (m[2]) urls.push(m[2].trim())
  }
  return urls
}

export function rewriteCssUrls(css: string, baseFile: string, assetMap: Record<string, string>): string {
  return css.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, q: string, raw: string) => {
    const resolved = resolveRelativeAsset(baseFile, raw)
    if (!resolved || !assetMap[resolved]) return full
    return `url(${q || '"'}${assetMap[resolved]}${q || '"'})`
  })
}

/** Collects every relative asset path referenced by an HTML document (`src`, stylesheets, icons, CSS `url(...)`). */
export function collectRelativeAssets(html: string, baseFile: string): string[] {
  const found = new Set<string>()
  const parsed = parseHtmlSource(html)
  for (const node of parsed.nodes) {
    for (const attr of node.attrs) {
      if (attr.name === 'src' || attr.name === 'poster' || attr.name === 'xlink:href') {
        const p = resolveRelativeAsset(baseFile, attr.value)
        if (p) found.add(p)
      } else if (attr.name === 'href' && node.tag === 'link') {
        const rel = node.attrs.find((a) => a.name === 'rel')?.value.toLowerCase() ?? ''
        if (!rel || rel.includes('stylesheet') || rel.includes('icon')) {
          const p = resolveRelativeAsset(baseFile, attr.value)
          if (p) found.add(p)
        }
      } else if (attr.name === 'style' && attr.value.includes('url(')) {
        for (const u of extractCssUrls(attr.value)) {
          const p = resolveRelativeAsset(baseFile, u)
          if (p) found.add(p)
        }
      }
    }
    if (node.tag === 'style' && node.closeStart !== undefined) {
      const css = html.slice(node.openEnd, node.closeStart)
      for (const u of extractCssUrls(css)) {
        const p = resolveRelativeAsset(baseFile, u)
        if (p) found.add(p)
      }
    }
  }
  return [...found]
}

interface TextEdit {
  start: number
  end: number
  replace: string
}

function applyEdits(src: string, edits: TextEdit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end)
  let out = src
  for (const e of sorted) out = out.slice(0, e.start) + e.replace + out.slice(e.end)
  return out
}

function escapeAttrValue(val: string): string {
  return val.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
}

/**
 * Instruments an HTML design document for rendering inside the sandboxed artboard frame:
 * - Injects `data-apex-id="nX"` on every body/content element for round-trip selection & patching.
 * - Strips remote `<script src="https://...">` tags and records them in `externalScripts`.
 * - Optionally strips all scripts (default false when frame executes local scripts safely via blob URLs after port lock).
 * - Rewrites relative asset URLs via `assetMap` when provided.
 */
export function instrumentHtml(
  html: string,
  opts: { baseFile?: string; assetMap?: Record<string, string>; stripScripts?: boolean } = {},
): InstrumentedHtml {
  const parsed = parseHtmlSource(html)
  const tokens = extractTokens(html)
  const meta = extractArtboardMeta(html)
  const stripScripts = opts.stripScripts === true
  const assetMap = opts.assetMap ?? {}
  const baseFile = opts.baseFile ?? 'index.html'
  const edits: TextEdit[] = []
  let hasScripts = false
  const externalScripts: string[] = []

  for (const node of parsed.nodes) {
    if (node.tag === 'script') {
      const typeAttr = node.attrs.find((a) => a.name === 'type')?.value
      if (!isExecutableScriptType(typeAttr)) continue
      hasScripts = true
      const srcAttr = node.attrs.find((a) => a.name === 'src')
      const isRemote = Boolean(srcAttr && /^(?:https?:|\/\/)/i.test(srcAttr.value.trim()))
      if (isRemote && srcAttr) {
        externalScripts.push(srcAttr.value.trim())
        edits.push({ start: node.start, end: node.end, replace: '' })
        continue
      }
      if (stripScripts) {
        edits.push({ start: node.start, end: node.end, replace: '' })
        continue
      }
      if (srcAttr && srcAttr.valStart !== undefined && srcAttr.valEnd !== undefined) {
        const resolved = resolveRelativeAsset(baseFile, srcAttr.value)
        if (resolved && assetMap[resolved]) {
          edits.push({ start: srcAttr.valStart, end: srcAttr.valEnd, replace: assetMap[resolved] })
        }
      }
      continue
    }

    // Rewrite relative assets & strip javascript: hrefs
    for (const attr of node.attrs) {
      if (attr.name === 'href' && /^\s*javascript:/i.test(attr.value) && attr.valStart !== undefined && attr.valEnd !== undefined) {
        edits.push({ start: attr.valStart, end: attr.valEnd, replace: '#' })
      } else if (stripScripts && attr.name.startsWith('on')) {
        edits.push({ start: attr.start, end: attr.end, replace: '' })
      } else if (
        (attr.name === 'src' || attr.name === 'poster' || attr.name === 'xlink:href' || (attr.name === 'href' && node.tag === 'link'))
        && attr.valStart !== undefined
        && attr.valEnd !== undefined
      ) {
        const resolved = resolveRelativeAsset(baseFile, attr.value)
        if (resolved && assetMap[resolved]) {
          edits.push({ start: attr.valStart, end: attr.valEnd, replace: assetMap[resolved] })
        }
      } else if (attr.name === 'style' && attr.value.includes('url(') && attr.valStart !== undefined && attr.valEnd !== undefined) {
        const rewritten = rewriteCssUrls(attr.value, baseFile, assetMap)
        if (rewritten !== attr.value) {
          edits.push({ start: attr.valStart, end: attr.valEnd, replace: rewritten })
        }
      }
    }

    if (node.tag === 'style' && node.closeStart !== undefined) {
      const css = html.slice(node.openEnd, node.closeStart)
      const rewritten = rewriteCssUrls(css, baseFile, assetMap)
      if (rewritten !== css) {
        edits.push({ start: node.openEnd, end: node.closeStart, replace: rewritten })
      }
      continue
    }

    if (node.tag !== 'html' && node.tag !== 'head' && node.tag !== 'meta' && node.tag !== 'title' && node.tag !== 'link') {
      const existingIdAttr = node.attrs.find((a) => a.name === 'data-apex-id')
      if (existingIdAttr) {
        edits.push({ start: existingIdAttr.start, end: existingIdAttr.end, replace: `data-apex-id="${node.nodeId}"` })
      } else {
        edits.push({ start: node.openInsert, end: node.openInsert, replace: ` data-apex-id="${node.nodeId}"` })
      }
    }
  }

  return {
    html: applyEdits(html, edits),
    parsed,
    tokens,
    meta,
    hasScripts,
    externalScripts,
  }
}

// ---- Surgical HTML source patchers --------------------------------------------------------------

function escapeHtmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

/** Checks whether a node is a leaf text element (no child elements) and returns its full un-truncated source text. */
export function getNodeEditableText(html: string, nodeId: string): { editable: boolean; text: string } {
  const parsed = parseHtmlSource(html)
  const node = parsed.byId[nodeId]
  if (!node || node.selfClosing || node.closeStart === undefined || node.children.length > 0) {
    return { editable: false, text: '' }
  }
  if (node.tag === 'script' || node.tag === 'style' || node.tag === 'html' || node.tag === 'head' || node.tag === 'body') {
    return { editable: false, text: '' }
  }
  const raw = html.slice(node.openEnd, node.closeStart)
  return { editable: true, text: decodeHtmlEntities(raw) }
}

/** Replaces the inner text of a leaf element without disturbing surrounding formatting. Refuses non-leaf nodes. */
export function patchNodeText(html: string, nodeId: string, nextText: string): string {
  const parsed = parseHtmlSource(html)
  const node = parsed.byId[nodeId]
  if (!node || node.selfClosing || node.closeStart === undefined || node.children.length > 0) return html
  if (node.tag === 'script' || node.tag === 'style' || node.tag === 'html' || node.tag === 'head' || node.tag === 'body') return html
  return html.slice(0, node.openEnd) + escapeHtmlText(nextText) + html.slice(node.closeStart)
}

/** CSS-aware inline style declaration parser that preserves semicolons inside quotes and parentheses (e.g. data URLs). */
function parseStyleDecl(raw: string): Map<string, string> {
  const decoded = decodeHtmlEntities(raw)
  const map = new Map<string, string>()
  const parts: string[] = []
  let start = 0
  let quote: string | null = null
  let parenDepth = 0

  for (let i = 0; i < decoded.length; i += 1) {
    const ch = decoded[i]
    if (quote) {
      if (ch === '\\' && i + 1 < decoded.length) { i += 1; continue }
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    if (ch === '(') { parenDepth += 1; continue }
    if (ch === ')' && parenDepth > 0) { parenDepth -= 1; continue }
    if (ch === ';' && parenDepth === 0) {
      parts.push(decoded.slice(start, i))
      start = i + 1
    }
  }
  parts.push(decoded.slice(start))

  for (const part of parts) {
    let colon = -1
    let q: string | null = null
    let depth = 0
    for (let i = 0; i < part.length; i += 1) {
      const ch = part[i]
      if (q) {
        if (ch === '\\' && i + 1 < part.length) { i += 1; continue }
        if (ch === q) q = null
        continue
      }
      if (ch === '"' || ch === "'") { q = ch; continue }
      if (ch === '(') { depth += 1; continue }
      if (ch === ')' && depth > 0) { depth -= 1; continue }
      if (ch === ':' && depth === 0) { colon = i; break }
    }
    if (colon < 0) continue
    const key = part.slice(0, colon).trim().toLowerCase()
    const value = part.slice(colon + 1).trim()
    if (key && value) map.set(key, value)
  }
  return map
}

function serializeStyleDecl(map: Map<string, string>): string {
  return [...map.entries()].map(([k, v]) => `${k}: ${v}`).join('; ')
}

/** Merges or removes inline CSS properties on an element's `style` attribute without corrupting unrelated declarations. */
export function patchNodeStyles(html: string, nodeId: string, styles: Record<string, string | null>): string {
  const parsed = parseHtmlSource(html)
  const node = parsed.byId[nodeId]
  if (!node) return html
  const existing = node.attrs.find((a) => a.name === 'style')
  const decl = parseStyleDecl(existing?.value ?? '')
  for (const [prop, val] of Object.entries(styles)) {
    const key = prop.trim().toLowerCase()
    if (!key || !/^[a-z0-9-]+$/.test(key)) continue
    if (val === null || val.trim() === '') decl.delete(key)
    else decl.set(key, val.replace(/[;<>]/g, '').trim())
  }
  const serialized = serializeStyleDecl(decl)
  if (existing) {
    if (!serialized) {
      const removeStart = existing.start > 0 && /\s/.test(html[existing.start - 1]) ? existing.start - 1 : existing.start
      return html.slice(0, removeStart) + html.slice(existing.end)
    }
    return html.slice(0, existing.start) + `style="${escapeAttrValue(serialized)}"` + html.slice(existing.end)
  }
  if (!serialized) return html
  return html.slice(0, node.openInsert) + ` style="${escapeAttrValue(serialized)}"` + html.slice(node.openInsert)
}

/** Sets or removes attributes (e.g. `class`, `id`, `src`, `alt`, `href`) on an element. */
export function patchNodeAttrs(html: string, nodeId: string, attrs: Record<string, string | null>): string {
  const parsed = parseHtmlSource(html)
  const node = parsed.byId[nodeId]
  if (!node) return html
  const edits: TextEdit[] = []
  const inserts: string[] = []
  for (const [rawKey, rawVal] of Object.entries(attrs)) {
    const key = rawKey.trim().toLowerCase()
    if (!key || key.startsWith('on') || key === 'data-apex-id') continue
    const existing = node.attrs.find((a) => a.name === key)
    if (rawVal === null || rawVal === '') {
      if (existing) {
        const removeStart = existing.start > 0 && /\s/.test(html[existing.start - 1]) ? existing.start - 1 : existing.start
        edits.push({ start: removeStart, end: existing.end, replace: '' })
      }
    } else {
      const replacement = `${key}="${escapeAttrValue(rawVal)}"`
      if (existing) edits.push({ start: existing.start, end: existing.end, replace: replacement })
      else inserts.push(` ${replacement}`)
    }
  }
  if (inserts.length) {
    edits.push({ start: node.openInsert, end: node.openInsert, replace: inserts.join('') })
  }
  return applyEdits(html, edits)
}

/** Duplicates a node right after itself in source order. */
export function duplicateNode(html: string, nodeId: string): string {
  const parsed = parseHtmlSource(html)
  const node = parsed.byId[nodeId]
  if (!node || node.tag === 'html' || node.tag === 'head' || node.tag === 'body') return html
  const snippet = html.slice(node.start, node.end)
  return html.slice(0, node.end) + '\n' + snippet + html.slice(node.end)
}

/** Removes a node from the HTML document. */
export function deleteNode(html: string, nodeId: string): string {
  const parsed = parseHtmlSource(html)
  const node = parsed.byId[nodeId]
  if (!node || node.tag === 'html' || node.tag === 'head' || node.tag === 'body') return html
  let start = node.start
  while (start > 0 && (html[start - 1] === ' ' || html[start - 1] === '\t')) start -= 1
  let end = node.end
  if (html[end] === '\r' && html[end + 1] === '\n') end += 2
  else if (html[end] === '\n') end += 1
  return html.slice(0, start) + html.slice(end)
}

/** Moves a node up (-1) or down (+1) among its parent's element siblings. */
export function reorderNode(html: string, nodeId: string, direction: -1 | 1): string {
  const parsed = parseHtmlSource(html)
  const node = parsed.byId[nodeId]
  if (!node || !node.parentId) return html
  const parent = parsed.byId[node.parentId]
  if (!parent) return html
  const idx = parent.children.indexOf(nodeId)
  const swapIdx = idx + direction
  if (idx < 0 || swapIdx < 0 || swapIdx >= parent.children.length) return html
  const other = parsed.byId[parent.children[swapIdx]]
  if (!other) return html
  const first = node.start < other.start ? node : other
  const second = first === node ? other : node
  const firstSrc = html.slice(first.start, first.end)
  const between = html.slice(first.end, second.start)
  const secondSrc = html.slice(second.start, second.end)
  return html.slice(0, first.start) + secondSrc + between + firstSrc + html.slice(second.end)
}

/**
 * Produces a self-contained standalone HTML document by rewriting local CSS, JS, images,
 * and fonts to base64 `data:` URLs (preserving their original attribute/resource parsing
 * context so stylesheet or script contents can never break out into HTML markup).
 */
export function inlineStandaloneHtml(
  html: string,
  baseFile: string,
  assets: Record<string, { mime: string; data: string }>,
): string {
  const dataUrlMap: Record<string, string> = {}
  for (const [rel, asset] of Object.entries(assets)) {
    if (asset.mime.startsWith('text/css')) continue
    dataUrlMap[rel] = `data:${asset.mime};base64,${asset.data}`
  }

  const parsed = parseHtmlSource(html)
  const edits: TextEdit[] = []

  for (const node of parsed.nodes) {
    if (node.tag === 'link') {
      const relAttr = node.attrs.find((a) => a.name === 'rel')?.value.toLowerCase() ?? ''
      const hrefAttr = node.attrs.find((a) => a.name === 'href')
      if (hrefAttr && relAttr.includes('stylesheet') && hrefAttr.valStart !== undefined && hrefAttr.valEnd !== undefined) {
        const resolved = resolveRelativeAsset(baseFile, hrefAttr.value)
        const asset = resolved ? assets[resolved] : undefined
        if (resolved && asset) {
          const cssText = decodeBase64Utf8(asset.data)
          const rewritten = rewriteCssUrls(cssText, resolved, dataUrlMap)
          const encodedCss = encodeBase64Utf8(rewritten)
          edits.push({ start: hrefAttr.valStart, end: hrefAttr.valEnd, replace: `data:text/css;charset=utf-8;base64,${encodedCss}` })
          continue
        }
      }
    }
    if (node.tag === 'script') {
      const srcAttr = node.attrs.find((a) => a.name === 'src')
      if (srcAttr && srcAttr.valStart !== undefined && srcAttr.valEnd !== undefined) {
        const resolved = resolveRelativeAsset(baseFile, srcAttr.value)
        const asset = resolved ? assets[resolved] : undefined
        if (resolved && asset) {
          edits.push({ start: srcAttr.valStart, end: srcAttr.valEnd, replace: `data:text/javascript;charset=utf-8;base64,${asset.data}` })
          continue
        }
      }
    }
    if (node.tag === 'style' && node.closeStart !== undefined) {
      const css = html.slice(node.openEnd, node.closeStart)
      const rewritten = rewriteCssUrls(css, baseFile, dataUrlMap)
      if (rewritten !== css) {
        edits.push({ start: node.openEnd, end: node.closeStart, replace: rewritten })
      }
      continue
    }
    for (const attr of node.attrs) {
      if (
        (attr.name === 'src' || attr.name === 'poster' || attr.name === 'xlink:href' || (attr.name === 'href' && node.tag === 'link'))
        && attr.valStart !== undefined
        && attr.valEnd !== undefined
      ) {
        const resolved = resolveRelativeAsset(baseFile, attr.value)
        if (resolved && dataUrlMap[resolved]) {
          edits.push({ start: attr.valStart, end: attr.valEnd, replace: dataUrlMap[resolved] })
        }
      } else if (attr.name === 'style' && attr.value.includes('url(') && attr.valStart !== undefined && attr.valEnd !== undefined) {
        const rewritten = rewriteCssUrls(attr.value, baseFile, dataUrlMap)
        if (rewritten !== attr.value) {
          edits.push({ start: attr.valStart, end: attr.valEnd, replace: rewritten })
        }
      }
    }
  }

  return applyEdits(html, edits)
}

function decodeBase64Utf8(b64: string): string {
  const bin = atob(b64)
  const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0))
  return new TextDecoder().decode(bytes)
}

function encodeBase64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let bin = ''
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i])
  return btoa(bin)
}

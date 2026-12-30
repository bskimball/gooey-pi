const MAX_MERMAID_SOURCE_BYTES = 50_000
const MAX_CACHE_ENTRIES = 64

const FORBIDDEN_SVG_TAGS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'link',
  'meta',
  'base',
  'animate',
  'animatemotion',
  'animatetransform',
  'set',
  'handler',
  'audio',
  'video',
  'canvas',
])

const SAFE_FRAGMENT_RE = /^#[A-Za-z_][\w:.-]*$/
const SAFE_URL_FRAGMENT_RE = /^['"]?#[A-Za-z_][\w:.-]*['"]?$/
const GOOGLE_FONT_FAMILY_RE = /font-family\s*:\s*['"]?Inter[^;{}]*;/gi

const svgCache = new Map<string, string>()

function sanitizeCssText(css: string): string {
  return css
    .replace(/@import\b[^;{}]*(?:;|$)/gi, '')
    .replace(/expression\s*\([^)]*\)/gi, 'none')
    .replace(/javascript\s*:/gi, '')
    .replace(/url\s*\(([^)]*)\)/gi, (match, inner: string) => (SAFE_URL_FRAGMENT_RE.test(inner.trim()) ? match : 'none'))
    .replace(GOOGLE_FONT_FAMILY_RE, 'font-family: var(--font-family-body, system-ui, sans-serif);')
}

function sanitizeSvgElement(root: Element): void {
  const stack: Element[] = [root]
  while (stack.length > 0) {
    const el = stack.pop()!
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase()
      const value = attr.value.trim()
      if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction') {
        el.removeAttribute(attr.name)
      } else if ((name === 'href' || name === 'xlink:href' || name.endsWith(':href')) && !SAFE_FRAGMENT_RE.test(value)) {
        el.removeAttribute(attr.name)
      } else if (name === 'style') {
        el.setAttribute(attr.name, sanitizeCssText(attr.value))
      }
    }
    if (el.localName.toLowerCase() === 'style') {
      el.textContent = sanitizeCssText(el.textContent ?? '')
    }
    for (const child of Array.from(el.children)) {
      if (FORBIDDEN_SVG_TAGS.has(child.localName.toLowerCase())) {
        child.remove()
      } else {
        stack.push(child)
      }
    }
  }
}

export function parseSanitizedMermaidSvg(rawSvg: string): SVGSVGElement {
  const doc = new DOMParser().parseFromString(rawSvg, 'image/svg+xml')
  const root = doc.documentElement
  if (!root || root.localName.toLowerCase() !== 'svg' || doc.getElementsByTagName('parsererror').length > 0) {
    throw new Error('Rendered Mermaid output is not valid SVG')
  }
  sanitizeSvgElement(root)
  root.setAttribute('role', 'img')
  if (!root.hasAttribute('aria-label')) root.setAttribute('aria-label', 'Mermaid diagram')
  const existingStyle = root.getAttribute('style') ?? ''
  const layoutStyle = 'max-width:100%;height:auto;display:block;margin:0 auto'
  root.setAttribute('style', existingStyle ? `${existingStyle.replace(/;\s*$/, '')};${layoutStyle}` : layoutStyle)
  return root as unknown as SVGSVGElement
}

export function sanitizeMermaidSvg(rawSvg: string): string {
  const svg = parseSanitizedMermaidSvg(rawSvg)
  return new XMLSerializer().serializeToString(svg)
}

export function clearMermaidSvgCache(): void {
  svgCache.clear()
}

export async function renderSafeMermaidSvg(source: string): Promise<string> {
  const trimmed = source.trim()
  if (!trimmed) throw new Error('Mermaid diagram is empty')
  if (new TextEncoder().encode(trimmed).length > MAX_MERMAID_SOURCE_BYTES) {
    throw new Error('Mermaid diagram exceeds 50 KB size limit')
  }
  const cached = svgCache.get(trimmed)
  if (cached !== undefined) {
    svgCache.delete(trimmed)
    svgCache.set(trimmed, cached)
    return cached
  }
  const { renderMermaidSVG } = await import('beautiful-mermaid')
  // Use Astryx `--color-*` tokens so none collide with beautiful-mermaid's own `--bg`/`--surface`/`--border` vars.
  const raw = renderMermaidSVG(trimmed, {
    bg: 'var(--color-background-body)',
    fg: 'var(--color-text-primary)',
    line: 'var(--color-border-emphasized)',
    accent: 'var(--color-accent)',
    muted: 'var(--color-text-secondary)',
    surface: 'var(--color-background-muted)',
    border: 'var(--color-border)',
    font: 'Inter',
    padding: 24,
    transparent: true,
  })
  const sanitized = sanitizeMermaidSvg(raw)
  svgCache.set(trimmed, sanitized)
  if (svgCache.size > MAX_CACHE_ENTRIES) {
    const oldest = svgCache.keys().next().value
    if (oldest !== undefined) svgCache.delete(oldest)
  }
  return sanitized
}

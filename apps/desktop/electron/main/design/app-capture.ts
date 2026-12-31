import type { WebContents } from 'electron'
import * as S from 'effect/Schema'
import type { DesignStoreService } from './store'

const dimension = S.Finite.check(S.isGreaterThan(0))
const field = S.String.check(S.isMaxLength(512))
const snapshot = S.Struct({
  width: dimension,
  height: dimension,
  targets: S.Array(S.Struct({
    tag: field, role: field, aria: field, title: field, region: field, classes: field,
    selector: field, text: field,
    x: S.Finite, y: S.Finite, width: dimension, height: dimension,
  })).check(S.isMaxLength(4000)),
})

// Fixed script in the trusted top-level renderer only. No page HTML, input values or frame traversal.
export const collectAppTargets = String.raw`(async () => {
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  const width = innerWidth, height = innerHeight
  const controls = 'button,a[href],input,select,textarea,summary,[contenteditable=true],[role=button],[role=tab],[role=menuitem],[role=checkbox],[role=switch]'
  const candidates = controls + ',[tabindex],[role],[data-region],[aria-label],[title],header,footer,nav,main,aside,article,section,form,h1,h2,h3'
  const targets = []
  const selector = el => {
    const path = []
    for (let cur = el; cur; cur = cur.parentElement) {
      if (cur.id && CSS.escape(cur.id).length < 512 && document.getElementById(cur.id) === cur) {
        path.unshift('#' + CSS.escape(cur.id))
        break
      }
      const tag = cur.localName
      const attr = ['data-region','aria-label','title'].find(k => cur.getAttribute(k))
      if (attr) {
        const part = tag + '[' + attr + '="' + CSS.escape(cur.getAttribute(attr)).replaceAll('\\ ', ' ') + '"]'
        if (part.length <= 512 && document.querySelectorAll(part).length === 1) {
          path.unshift(part)
          break
        }
      }
      let index = 1
      for (let prev = cur.previousElementSibling; prev; prev = prev.previousElementSibling) if (prev.localName === tag) index++
      path.unshift(tag + ':nth-of-type(' + index + ')')
    }
    while (path.length > 1 && path.join(' > ').length > 512) path.shift()
    return path.join(' > ')
  }
  for (const el of document.querySelectorAll(candidates)) {
    if (!(el instanceof HTMLElement) || el.closest('[inert],[hidden]') || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue
    if (el.parentElement?.closest(controls) && !el.matches(controls)) continue
    const r = el.getBoundingClientRect()
    let x = Math.max(0, r.left), y = Math.max(0, r.top), right = Math.min(width, r.right), bottom = Math.min(height, r.bottom)
    if (right <= x || bottom <= y) continue
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent)
      const b = parent.getBoundingClientRect()
      if (style.overflowX !== 'visible') { x = Math.max(x, b.left); right = Math.min(right, b.right) }
      if (style.overflowY !== 'visible') { y = Math.max(y, b.top); bottom = Math.min(bottom, b.bottom) }
    }
    const w = right - x, h = bottom - y
    if (w <= 0 || h <= 0) continue
    if (![[.5,.5],[.1,.1],[.9,.1],[.1,.9],[.9,.9]].some(([a,b]) => el.contains(document.elementFromPoint(x + w*a, y + h*b)))) continue
    const attr = k => (el.getAttribute(k) || '').slice(0, 512)
    const text = el.matches('input,textarea,select') || el.isContentEditable ? '' :
      el.matches(controls) || !el.childElementCount ? el.innerText :
      Array.from(el.childNodes).filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent).join(' ')
    targets.push({
      x, y, width: w, height: h,
      tag: el.localName, role: attr('role'), aria: attr('aria-label'), title: attr('title'),
      region: attr('data-region'), classes: attr('class'), selector: selector(el),
      text: text.replace(/\s+/g,' ').trim().slice(0, 120),
    })
    if (targets.length >= 4000) break
  }
  return { width, height, targets }
})()`

function escapeAttr(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

export function captureHtml(png: string, width: number, height: number, dom: typeof snapshot.Type) {
  const sx = width / dom.width
  const sy = height / dom.height
  // DOM order places descendants on top of their structural ancestors.
  const overlays = dom.targets.map(t => {
    const label = t.aria || t.title || t.region || t.text || t.role || t.tag
    const attrs = {
      'data-apex-label': label, 'aria-label': label, 'data-source-selector': t.selector,
      'data-source-tag': t.tag, 'data-source-class': t.classes, 'data-source-text': t.text,
      'data-region': t.region, 'data-source-role': t.role, 'data-source-title': t.title,
    }
    const metadata = Object.entries(attrs).filter(([, v]) => v).map(([k,v]) => k + '="' + escapeAttr(v) + '"').join(' ')
    return `<div ${metadata} style="left:${t.x*sx}px;top:${t.y*sy}px;width:${t.width*sx}px;height:${t.height*sy}px"></div>`
  })
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="apex-artboard" content="${width}x${height}" data-label="Apex Desktop snapshot">
<title>Apex Desktop snapshot</title>
<style>
:root { --width: ${width}px; --height: ${height}px }
html { overflow:hidden }
body { position:relative; margin:0; width:var(--width); height:var(--height) }
img { display:block; width:100%; height:100% }
div { position:absolute; background:transparent }
</style>
</head><body>
<img data-apex-snapshot src="./${escapeAttr(png)}" alt="Apex Desktop window">
${overlays.join('\n')}
</body></html>`
}

export async function captureApp(store: DesignStoreService, contents: WebContents, cwd: string | undefined, slug: string, current = () => true) {
  const frame = contents.mainFrame
  const check = () => {
    if (!current() || contents.isDestroyed() || contents.mainFrame !== frame || frame.detached) throw new Error('The active Apex window changed during capture.')
  }
  check()
  const dom = S.decodeUnknownSync(snapshot)(await frame.executeJavaScript(collectAppTargets))
  check()
  const image = await contents.capturePage()
  check()
  if (image.isEmpty()) throw new Error('Apex window capture was empty.')
  const png = image.toPNG({ scaleFactor: Math.max(1, ...image.getScaleFactors()) })
  // PNG IHDR is authoritative even when Electron's logical size differs at high DPI.
  if (png.length < 24) throw new Error('Apex window capture returned invalid PNG data.')
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20)
  if (!width || !height || width > 8192 || height > 8192) throw new Error('Resize the Apex window to at most 8192 pixels per side.')
  return store.saveAppCapture(cwd, slug, png, name => captureHtml(name, width, height, dom))
}

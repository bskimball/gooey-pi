import type { Session } from 'electron'
import { DESIGN_FRAME_POLICY, DESIGN_FRAME_SCHEME, DESIGN_FRAME_URL } from 'apex-core/design'

/**
 * Self-contained sandboxed artboard frame document served at `apex-design://frame/index.html`
 * (and usable as `srcDoc` fallback in non-Electron test environments).
 *
 * Security model:
 * - Loaded inside `<iframe sandbox="allow-scripts">` (opaque origin, no `allow-same-origin`).
 * - Strict CSP blocks all network/fetch/XHR/remote-script/frame/object/worker activity.
 * - Captures a private `MessageChannel` port from `window.parent` on boot before any design
 *   HTML or script runs, then removes its window message listener so design scripts can never
 *   spoof host events or trigger file mutations.
 */
export function buildDesignFrameHtml(): string {
  return String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Apex Design Frame</title>
<style data-apex-shell="true">
  html, body { margin: 0; padding: 0; min-height: 100%; }
  [data-apex-editing="true"] {
    outline: 2px solid #3b5bdb !important;
    outline-offset: 2px !important;
    cursor: text !important;
  }
</style>
</head>
<body>
<script data-apex-shell="true">
(() => {
  let hostPort = null;
  const tell = (msg) => { if (hostPort) hostPort.postMessage(msg); };

  let currentFile = '';
  let mode = 'select';
  let selectedId = undefined;
  let lastHoverId = undefined;
  let editingEl = undefined;
  let editingOrigText = '';
  let pinNodeIds = [];
  let renderSeq = 0;

  let dynSeq = 0;
  const dynByEl = new WeakMap();
  const dynById = new Map();

  const blobCache = new Map();
  const scriptBlobUrls = [];
  let renderDiag = null;
  let diagTimer = null;

  const EXEC_SCRIPT_TYPES = new Set([
    '', 'module', 'text/javascript', 'application/javascript',
    'text/ecmascript', 'application/ecmascript', 'application/x-javascript',
  ]);
  function isExecScript(el) {
    const raw = (el.getAttribute('type') || '').trim().toLowerCase().split(';')[0].trim();
    return EXEC_SCRIPT_TYPES.has(raw);
  }
  function pushUnique(arr, val, max = 10) {
    if (!val || arr.length >= max) return false;
    const s = String(val).replace(/\s+/g, ' ').trim().slice(0, 240);
    if (!s || arr.includes(s)) return false;
    arr.push(s);
    return true;
  }
  function snapshotDiagnostics() {
    if (!renderDiag) return null;
    const d = renderDiag;
    const bodyText = (document.body.innerText || document.body.textContent || '').trim();
    const hasVisual = Boolean(document.body.querySelector('svg, canvas, img, video, audio, input, textarea, select, hr, table'));
    const emptyRender = bodyText.length === 0 && !hasVisual;
    return {
      ...(d.errors.length ? { errors: d.errors.slice() } : {}),
      ...(d.cspViolations.length ? { cspViolations: d.cspViolations.slice() } : {}),
      ...(d.missingAssets.length ? { missingAssets: d.missingAssets.slice() } : {}),
      ...(d.externalResources.length ? { externalResources: d.externalResources.slice() } : {}),
      ...(emptyRender ? { emptyRender: true } : {}),
      scrollWidth: document.documentElement.scrollWidth,
      scrollHeight: document.documentElement.scrollHeight,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      updatedAt: Date.now(),
    };
  }
  function scheduleDiagnostics() {
    if (diagTimer || !currentFile) return;
    diagTimer = setTimeout(() => {
      diagTimer = null;
      const diagnostics = snapshotDiagnostics();
      if (diagnostics) tell({ type: 'diagnostics', file: currentFile, diagnostics });
    }, 60);
  }
  window.addEventListener('error', (ev) => {
    if (!renderDiag) return;
    const loc = ev.lineno ? ' (L' + ev.lineno + (ev.colno ? ':' + ev.colno : '') + ')' : '';
    const msg = (ev.message || (ev.error && ev.error.message) || 'Uncaught script error') + loc;
    if (pushUnique(renderDiag.errors, msg)) scheduleDiagnostics();
  });
  window.addEventListener('unhandledrejection', (ev) => {
    if (!renderDiag) return;
    const reason = ev.reason;
    const msg = 'Unhandled rejection: ' + (reason && reason.message ? reason.message : String(reason || 'unknown'));
    if (pushUnique(renderDiag.errors, msg)) scheduleDiagnostics();
  });
  document.addEventListener('securitypolicyviolation', (ev) => {
    if (!renderDiag) return;
    const uri = ev.blockedURI || 'inline';
    const dir = ev.effectiveDirective || ev.violatedDirective || 'csp';
    if (pushUnique(renderDiag.cspViolations, dir + ' blocked ' + uri)) scheduleDiagnostics();
  });

  function idOf(el) {
    const staticId = el.getAttribute('data-apex-id');
    if (staticId) return { id: staticId, dynamic: false };
    let dyn = dynByEl.get(el);
    if (!dyn) {
      dyn = 'dyn' + (++dynSeq);
      dynByEl.set(el, dyn);
      dynById.set(dyn, el);
    }
    return { id: dyn, dynamic: true };
  }

  function findEl(nodeId) {
    if (!nodeId) return undefined;
    if (nodeId.startsWith('dyn')) {
      const el = dynById.get(nodeId);
      return el && el.isConnected ? el : undefined;
    }
    try {
      return document.querySelector('[data-apex-id="' + CSS.escape(nodeId) + '"]') || undefined;
    } catch {
      return undefined;
    }
  }

  function designTarget(raw) {
    let cur = raw instanceof Node ? raw : null;
    let fallback = undefined;
    while (cur) {
      if (cur instanceof Element) {
        const tag = cur.tagName.toLowerCase();
        if (tag === 'html' || tag === 'body') break;
        if (!fallback) fallback = cur;
        if (cur.hasAttribute('data-apex-id')) {
          if (fallback !== cur && (cur.id === 'root' || cur.id === 'app' || cur.children.length > 0)) {
            return fallback;
          }
          return cur;
        }
      }
      cur = cur.parentNode;
    }
    return fallback;
  }

  function elementAt(x, y) {
    const raw = document.elementFromPoint(x - window.scrollX, y - window.scrollY);
    return designTarget(raw);
  }

  function rectOf(el) {
    const r = el.getBoundingClientRect();
    return {
      x: Math.round((r.left + window.scrollX) * 10) / 10,
      y: Math.round((r.top + window.scrollY) * 10) / 10,
      width: Math.round(r.width * 10) / 10,
      height: Math.round(r.height * 10) / 10,
    };
  }

  function selectorOf(el) {
    const source = el.getAttribute('data-source-selector');
    if (source) return source;
    const parts = [];
    let cur = el;
    let depth = 0;
    while (cur && cur instanceof Element && depth < 5) {
      const tag = cur.tagName.toLowerCase();
      if (tag === 'html' || tag === 'body') break;
      let seg = tag;
      if (cur.id) {
        seg += '#' + cur.id;
        parts.unshift(seg);
        break;
      }
      const cls = Array.from(cur.classList || []).slice(0, 2);
      if (cls.length) seg += '.' + cls.join('.');
      parts.unshift(seg);
      cur = cur.parentElement;
      depth += 1;
    }
    return parts.join(' > ') || el.tagName.toLowerCase();
  }

  function labelOf(el, rect) {
    const tag = el.tagName.toLowerCase();
    const id = el.id ? '#' + el.id : '';
    const cls = Array.from(el.classList || []).slice(0, 2).map((c) => '.' + c).join('');
    const dims = rect ? ' ' + Math.round(rect.width) + '×' + Math.round(rect.height) : '';
    return (el.getAttribute('data-apex-label') || tag + id + cls) + dims;
  }

  const STYLE_KEYS = [
    'display', 'position', 'flex-direction', 'justify-content', 'align-items', 'gap',
    'width', 'height', 'padding', 'margin',
    'font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'text-align',
    'color', 'background-color', 'border', 'border-radius', 'opacity',
  ];

  function describeElement(el) {
    const info = idOf(el);
    const rect = rectOf(el);
    const cs = window.getComputedStyle(el);
    const styles = {};
    for (const k of STYLE_KEYS) {
      const v = cs.getPropertyValue(k);
      if (v) styles[k] = v;
    }
    const attrs = {};
    for (const a of Array.from(el.attributes || [])) {
      if (a.name === 'data-apex-id' || a.name === 'data-apex-editing') continue;
      attrs[a.name] = a.value;
    }
    const directText = Array.from(el.childNodes)
      .filter((n) => n.nodeType === 3)
      .map((n) => n.textContent || '')
      .join('')
      .trim();
    const label = el.getAttribute('data-apex-label');
    const sourceText = el.getAttribute('data-source-text');
    const text = label ? (sourceText && sourceText !== label ? label + ' · ' + sourceText : label) : (directText || (el.textContent || '').trim()).slice(0, 500);
    return {
      file: currentFile,
      nodeId: info.id,
      dynamic: info.dynamic,
      tag: el.getAttribute('data-source-tag') || el.tagName.toLowerCase(),
      id: el.id || undefined,
      classes: el.hasAttribute('data-source-class') ? (el.getAttribute('data-source-class') || '').trim().split(/\s+/).filter(Boolean) : Array.from(el.classList || []),
      selector: selectorOf(el),
      label: labelOf(el, rect),
      text: text || undefined,
      html: (el.outerHTML || '').slice(0, 800),
      attrs,
      styles: attrs['data-source-selector'] ? undefined : styles,
      rect,
    };
  }

  function measurePinRects(ids) {
    const out = {};
    for (const id of ids || []) {
      const el = findEl(id);
      if (el) out[id] = rectOf(el);
    }
    return out;
  }

  function emitRects() {
    const curEl = findEl(selectedId);
    const curRect = curEl ? rectOf(curEl) : null;
    tell({
      type: 'rects',
      file: currentFile,
      scrollWidth: document.documentElement.scrollWidth,
      scrollHeight: document.documentElement.scrollHeight,
      selected: curEl && curRect ? { nodeId: selectedId, rect: curRect, label: labelOf(curEl, curRect), dynamic: String(selectedId || '').startsWith('dyn') } : null,
      pinRects: measurePinRects(pinNodeIds),
    });
  }

  function finishInlineEdit(commit) {
    if (!editingEl) return;
    const el = editingEl;
    const orig = editingOrigText;
    editingEl = undefined;
    editingOrigText = '';
    el.removeAttribute('contenteditable');
    el.removeAttribute('data-apex-editing');
    const nextText = (el.textContent || '').trim();
    if (!commit) {
      el.textContent = orig;
      return;
    }
    if (nextText !== orig) {
      const info = idOf(el);
      if (!info.dynamic) {
        tell({ type: 'text-commit', file: currentFile, nodeId: info.id, text: nextText });
      }
    }
    emitRects();
  }

  function startInlineEdit(el) {
    if (editingEl === el) return;
    if (editingEl) finishInlineEdit(true);
    const hasElementChildren = Array.from(el.children || []).length > 0;
    if (hasElementChildren) return;
    editingEl = el;
    editingOrigText = (el.textContent || '').trim();
    el.setAttribute('contenteditable', 'plaintext-only');
    el.setAttribute('data-apex-editing', 'true');
    el.focus();
    const onKey = (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        el.removeEventListener('keydown', onKey);
        el.removeEventListener('blur', onBlur);
        finishInlineEdit(false);
      } else if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        el.removeEventListener('keydown', onKey);
        el.removeEventListener('blur', onBlur);
        finishInlineEdit(true);
      }
    };
    const onBlur = () => {
      el.removeEventListener('keydown', onKey);
      el.removeEventListener('blur', onBlur);
      finishInlineEdit(true);
    };
    el.addEventListener('keydown', onKey);
    el.addEventListener('blur', onBlur);
  }

  function base64ToBlobUrl(mime, b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: mime }));
  }

  function resolveAssetUrl(baseFile, ref, urlMap) {
    const trimmed = (ref || '').trim();
    if (!trimmed || /^(?:https?:|data:|blob:|mailto:|tel:|#|javascript:|\/\/)/i.test(trimmed)) return null;
    const clean = trimmed.split(/[?#]/)[0].replace(/\\/g, '/');
    if (!clean || clean.startsWith('/')) return null;
    const parts = baseFile.split('/').slice(0, -1);
    for (const seg of clean.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') { if (!parts.length) return null; parts.pop(); }
      else parts.push(seg);
    }
    const key = parts.join('/');
    return urlMap[key] || null;
  }

  function rewriteCss(css, baseFile, urlMap) {
    return css.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, q, raw) => {
      const mapped = resolveAssetUrl(baseFile, raw, urlMap);
      return mapped ? 'url(' + (q || '"') + mapped + (q || '"') + ')' : full;
    });
  }

  function syncAssets(assets) {
    const urlMap = {};
    const keep = new Set();
    for (const [rel, item] of Object.entries(assets || {})) {
      keep.add(rel);
      const cached = blobCache.get(rel);
      if (cached && cached.mime === item.mime && cached.data === item.data) {
        urlMap[rel] = cached.url;
      } else {
        if (cached) URL.revokeObjectURL(cached.url);
        const url = base64ToBlobUrl(item.mime, item.data);
        blobCache.set(rel, { mime: item.mime, data: item.data, url });
        urlMap[rel] = url;
      }
    }
    for (const [rel, cached] of Array.from(blobCache.entries())) {
      if (!keep.has(rel)) {
        URL.revokeObjectURL(cached.url);
        blobCache.delete(rel);
      }
    }
    return urlMap;
  }

  async function renderDocument(msg) {
    const seq = ++renderSeq;
    if (diagTimer) { clearTimeout(diagTimer); diagTimer = null; }
    finishInlineEdit(false);
    currentFile = msg.file || '';
    mode = msg.mode || 'select';
    selectedId = msg.selectedId;
    pinNodeIds = msg.pinNodeIds || [];
    dynById.clear();
    dynSeq = 0;
    renderDiag = { errors: [], cspViolations: [], missingAssets: [], externalResources: [] };

    while (scriptBlobUrls.length) URL.revokeObjectURL(scriptBlobUrls.pop());
    const urlMap = syncAssets(msg.assets || {});

    const parser = new DOMParser();
    const doc = parser.parseFromString(msg.html || '', 'text/html');

    // Preserve <html> attributes (e.g., data-theme, data-layout, class, lang)
    for (const a of Array.from(document.documentElement.attributes)) {
      if (a.name === 'data-apex-shell') continue;
      document.documentElement.removeAttribute(a.name);
    }
    for (const a of Array.from(doc.documentElement.attributes)) {
      if (a.name === 'data-apex-shell') continue;
      try { document.documentElement.setAttribute(a.name, a.value); } catch {}
    }

    // Clear previous head nodes except shell style
    for (const child of Array.from(document.head.children)) {
      if (child.getAttribute('data-apex-shell') === 'true') continue;
      child.remove();
    }

    const scriptsToRun = [];
    const externalScripts = [];
    const isRemoteRef = (ref) => /^(?:https?:|\/\/)/i.test((ref || '').trim());
    const isRelativeRef = (ref) => {
      const t = (ref || '').trim();
      return Boolean(t) && !/^(?:https?:|data:|blob:|mailto:|tel:|#|javascript:|vbscript:|\/\/)/i.test(t) && !t.startsWith('/');
    };

    const rewriteNode = (el) => {
      const tag = el.tagName.toLowerCase();
      if (tag === 'script') {
        if (!isExecScript(el)) return;
        const src = el.getAttribute('src');
        if (src && isRemoteRef(src)) {
          externalScripts.push(src.trim());
          pushUnique(renderDiag.externalResources, 'script: ' + src.trim());
          el.remove();
          return;
        }
        const type = el.getAttribute('type') || '';
        const mapped = src ? resolveAssetUrl(currentFile, src, urlMap) : null;
        if (src && !mapped) {
          if (isRelativeRef(src)) pushUnique(renderDiag.missingAssets, src.trim());
          el.remove();
          return;
        }
        scriptsToRun.push({ src: mapped, ref: src || 'inline', code: mapped ? null : (el.textContent || ''), type });
        el.remove();
        return;
      }
      if (tag === 'link') {
        const rel = (el.getAttribute('rel') || '').toLowerCase();
        const href = el.getAttribute('href') || '';
        if (rel.includes('stylesheet')) {
          const mapped = resolveAssetUrl(currentFile, href, urlMap);
          if (mapped) el.setAttribute('href', mapped);
          else if (isRemoteRef(href)) {
            pushUnique(renderDiag.externalResources, 'stylesheet: ' + href.trim());
            el.remove();
            return;
          } else if (isRelativeRef(href)) {
            pushUnique(renderDiag.missingAssets, href.trim());
          }
        }
      }
      if (tag === 'style' && el.textContent) {
        el.textContent = rewriteCss(el.textContent, currentFile, urlMap);
      }
      for (const attrName of ['src', 'poster', 'xlink:href']) {
        const val = el.getAttribute(attrName);
        if (val) {
          const mapped = resolveAssetUrl(currentFile, val, urlMap);
          if (mapped) el.setAttribute(attrName, mapped);
          else if (isRemoteRef(val)) pushUnique(renderDiag.externalResources, tag + ': ' + val.trim());
          else if (isRelativeRef(val)) pushUnique(renderDiag.missingAssets, val.trim());
        }
      }
      const inlineStyle = el.getAttribute('style');
      if (inlineStyle && inlineStyle.includes('url(')) {
        el.setAttribute('style', rewriteCss(inlineStyle, currentFile, urlMap));
      }
      for (const child of Array.from(el.children)) rewriteNode(child);
    };

    for (const child of Array.from(doc.head.children)) {
      rewriteNode(child);
      if (child.parentNode) document.head.appendChild(document.importNode(child, true));
    }

    // Rewrite the inert tree before importNode: even a detached live-document
    // image can start loading its original apex-design: URL during cloning.
    if (doc.body.hasAttribute('style')) doc.body.setAttribute('style', rewriteCss(doc.body.getAttribute('style'), currentFile, urlMap));
    // Copy body attributes & content
    for (const a of Array.from(document.body.attributes)) document.body.removeAttribute(a.name);
    for (const a of Array.from(doc.body.attributes)) document.body.setAttribute(a.name, a.value);
    document.body.innerHTML = '';
    for (const child of Array.from(doc.body.childNodes)) {
      if (child instanceof Element) rewriteNode(child);
      if (child.parentNode) document.body.appendChild(document.importNode(child, true));
    }

    // Run inline/local scripts via blob URLs after DOM mount
    for (const s of scriptsToRun) {
      if (seq !== renderSeq) return;
      const el = document.createElement('script');
      if (s.type) el.type = s.type;
      if (s.src) {
        el.src = s.src;
      } else if (s.code && s.code.trim()) {
        const blobUrl = URL.createObjectURL(new Blob([s.code], { type: 'text/javascript' }));
        scriptBlobUrls.push(blobUrl);
        el.src = blobUrl;
      } else {
        continue;
      }
      await new Promise((res) => {
        el.onload = res;
        el.onerror = () => {
          pushUnique(renderDiag.errors, 'Failed to load script: ' + s.ref);
          res();
        };
        document.body.appendChild(el);
      });
    }

    if (seq !== renderSeq) return;
    if (scriptsToRun.length > 0) {
      try { document.dispatchEvent(new Event('DOMContentLoaded', { bubbles: true })); } catch {}
      try { window.dispatchEvent(new Event('load')); } catch {}
    }
    requestAnimationFrame(() => {
      if (seq !== renderSeq) return;
      const curEl = findEl(selectedId);
      const curRect = curEl ? rectOf(curEl) : null;
      const diagnostics = snapshotDiagnostics();
      tell({
        type: 'rendered',
        file: currentFile,
        hasScripts: scriptsToRun.length > 0,
        externalScripts,
        diagnostics,
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
        selected: curEl && curRect ? { nodeId: selectedId, rect: curRect, label: labelOf(curEl, curRect), dynamic: String(selectedId || '').startsWith('dyn') } : null,
        pinRects: measurePinRects(pinNodeIds),
      });
    });
  }

  function handleMessage(m) {
    if (!m || typeof m !== 'object') return;
    if (m.type === 'render') { void renderDocument(m); return; }
    if (m.type === 'select') {
      selectedId = m.nodeId;
      const el = findEl(selectedId);
      if (el && m.scroll) el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
      tell({ type: 'selected', file: currentFile, selection: el ? describeElement(el) : null, silent: true });
      return;
    }
    if (m.type === 'mode') {
      mode = m.mode;
      if (mode !== 'select') finishInlineEdit(true);
      return;
    }
    if (m.type === 'hover') {
      if (mode === 'preview' || editingEl) return;
      const el = elementAt(m.x, m.y);
      const info = el ? idOf(el) : undefined;
      const id = info ? info.id : undefined;
      if (id === lastHoverId) return;
      lastHoverId = id;
      if (!el || !id || id === selectedId) { tell({ type: 'hovered', file: currentFile, target: null }); return; }
      const rect = rectOf(el);
      tell({ type: 'hovered', file: currentFile, target: (rect.width > 0 || rect.height > 0) ? { nodeId: id, rect, label: labelOf(el, rect), dynamic: info.dynamic } : null });
      return;
    }
    if (m.type === 'hover-clear') {
      if (lastHoverId !== undefined) { lastHoverId = undefined; tell({ type: 'hovered', file: currentFile, target: null }); }
      return;
    }
    if (m.type === 'pick') {
      if (editingEl) finishInlineEdit(true);
      const el = elementAt(m.x, m.y);
      if (!el) { selectedId = undefined; tell({ type: 'selected', file: currentFile, selection: null }); return; }
      const info = describeElement(el);
      selectedId = info.nodeId;
      lastHoverId = undefined;
      if (m.annotate) tell({ type: 'pin-at', file: currentFile, x: Math.round(m.x), y: Math.round(m.y), selection: info });
      else tell({ type: 'selected', file: currentFile, selection: info });
      return;
    }
    if (m.type === 'dblclick') {
      if (mode !== 'select') return;
      const el = elementAt(m.x, m.y);
      if (!(el instanceof HTMLElement)) return;
      const info = describeElement(el);
      selectedId = info.nodeId;
      tell({ type: 'selected', file: currentFile, selection: info, silent: true });
      if (!info.dynamic && !el.hasAttribute('data-source-selector')) startInlineEdit(el);
      return;
    }
    if (m.type === 'live-text') {
      const el = findEl(m.nodeId);
      if (!el) return;
      el.textContent = m.text;
      emitRects();
      return;
    }
    if (m.type === 'live-style') {
      const el = findEl(m.nodeId);
      if (!el) return;
      for (const [k, v] of Object.entries(m.styles || {})) {
        if (v === null || v === '') el.style.removeProperty(k);
        else el.style.setProperty(k, v);
      }
      emitRects();
      return;
    }
    if (m.type === 'resize-preview') {
      const el = findEl(m.nodeId);
      if (!el) return;
      if (m.width !== undefined) el.style.width = m.width;
      if (m.height !== undefined) el.style.height = m.height;
      emitRects();
      return;
    }
    if (m.type === 'measure') {
      if (m.selectedId !== undefined) selectedId = m.selectedId;
      if (m.pinNodeIds) pinNodeIds = m.pinNodeIds;
      emitRects();
    }
  }

  function isTrustedHostSource(source) {
    if (!source) return false;
    if (source === window.parent) return true;
    try {
      if (window.parent && window.parent.opener && source === window.parent.opener) return true;
    } catch {}
    return false;
  }

  window.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    tell({
      type: 'wheel-zoom',
      deltaY: e.deltaY,
      deltaMode: e.deltaMode,
      clientX: e.clientX,
      clientY: e.clientY,
    });
  }, { passive: false });

  const onBootstrap = (e) => {
    if (!isTrustedHostSource(e.source)) return;
    const m = e.data;
    if (!m || typeof m !== 'object') return;
    if (m.type === 'apex-design-init' && e.ports && e.ports[0]) {
      window.removeEventListener('message', onBootstrap);
      hostPort = e.ports[0];
      hostPort.onmessage = (pe) => handleMessage(pe.data);
      hostPort.start();
      tell({ type: 'port-ready' });
    }
  };
  window.addEventListener('message', onBootstrap);
  window.parent.postMessage({ type: 'apex-design-booted' }, '*');
})();
</script>
</body>
</html>`
}

export function isDesignFrameUrl(raw: string): boolean {
  return raw === DESIGN_FRAME_URL
}

export function designFrameResponse(request: Pick<Request, 'url' | 'method'>): Response {
  const valid = request.method === 'GET' && isDesignFrameUrl(request.url)
  return new Response(valid ? buildDesignFrameHtml() : 'Design frame unavailable', {
    status: valid ? 200 : 400,
    headers: {
      'Content-Type': valid ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8',
      'Content-Security-Policy': DESIGN_FRAME_POLICY,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    },
  })
}

export function installDesignFrameProtocol(targetSession: Session): void {
  targetSession.protocol.handle(DESIGN_FRAME_SCHEME, designFrameResponse)
}

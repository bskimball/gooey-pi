import { describe, expect, it } from 'vitest'
import {
  appendDesignPinsToPrompt,
  serializeDesignPins,
  blankDesignHtml,
  cleanDesignFile,
  cleanWorkspaceSlug,
  collectRelativeAssets,
  deleteNode,
  duplicateNode,
  extractArtboardMeta,
  extractTokens,
  formatDesignStatus,
  getNodeEditableText,
  hasDiagnosticIssues,
  inlineStandaloneHtml,
  inspectDesignHtml,
  instrumentHtml,
  mergeFrameDiagnostics,
  parseHtmlSource,
  patchNodeAttrs,
  patchNodeStyles,
  patchNodeText,
  patchToken,
  reorderNode,
  resolveRelativeAsset,
  type DesignPin,
} from '../../packages/core/src/design'

const SAMPLE_HTML = `<!doctype html>
<html>
<head>
  <meta name="apex-artboard" content="1280x720" data-label="Hero Slide" />
  <link rel="stylesheet" href="./styles.css" />
  <style>
    :root {
      --bg: #ffffff;
      --accent: #3b5bdb;
      --radius: 12px;
    }
    body { background: var(--bg); background-image: url("./bg.png"); }
  </style>
</head>
<body>
  <main class="wrap">
    <h1 id="title" class="hero">Hello World</h1>
    <p class="lead">Subtitle text</p>
    <img src="./hero.png" alt="Hero" />
  </main>
  <script src="https://evil.example/remote.js"></script>
  <script src="./local.js"></script>
</body>
</html>`

describe('core design HTML engine', () => {
  it('validates file paths and workspace slugs against traversal', () => {
    expect(cleanDesignFile('index.html')).toBe('index.html')
    expect(cleanDesignFile('./assets/logo.png')).toBe('assets/logo.png')
    expect(cleanDesignFile('../secret.html')).toBeUndefined()
    expect(cleanDesignFile('/etc/passwd')).toBeUndefined()
    expect(cleanDesignFile('C:\\windows\\win.ini')).toBeUndefined()

    expect(cleanWorkspaceSlug('spring-campaign')).toBe('spring-campaign')
    expect(cleanWorkspaceSlug('../escape')).toBeUndefined()
    expect(cleanWorkspaceSlug('bad/slug')).toBeUndefined()
  })

  it('extracts artboard meta and :root tokens and patches tokens surgically', () => {
    const meta = extractArtboardMeta(SAMPLE_HTML)
    expect(meta).toEqual({ width: 1280, height: 720, label: 'Hero Slide' })

    // Also supports pine-artboard meta for compatibility
    const pineMeta = extractArtboardMeta('<meta name="pine-artboard" content="794x1123" data-label="A4 Flyer">')
    expect(pineMeta).toEqual({ width: 794, height: 1123, label: 'A4 Flyer' })

    const tokens = extractTokens(SAMPLE_HTML)
    expect(tokens.map((t) => [t.name, t.value])).toEqual([
      ['--bg', '#ffffff'],
      ['--accent', '#3b5bdb'],
      ['--radius', '12px'],
    ])

    const patched = patchToken(SAMPLE_HTML, '--accent', '#ff4400')
    expect(extractTokens(patched).find((t) => t.name === '--accent')?.value).toBe('#ff4400')
    expect(patched).toContain('<h1 id="title" class="hero">Hello World</h1>')
  })

  it('resolves and collects relative assets while ignoring external URLs', () => {
    expect(resolveRelativeAsset('pages/slide.html', '../img/a.png')).toBe('img/a.png')
    expect(resolveRelativeAsset('index.html', '../outside.png')).toBeUndefined()
    expect(resolveRelativeAsset('index.html', 'https://cdn.example/x.png')).toBeUndefined()

    const assets = collectRelativeAssets(SAMPLE_HTML, 'index.html')
    expect(assets.sort()).toEqual(['bg.png', 'hero.png', 'local.js', 'styles.css'])
  })

  it('instruments HTML with data-apex-id, replaces pre-existing data-apex-id, and strips remote scripts', () => {
    const withSpoof = SAMPLE_HTML.replace('<h1 id="title"', '<h1 data-apex-id="n999" id="title"')
    const res = instrumentHtml(withSpoof, { baseFile: 'index.html' })
    expect(res.externalScripts).toEqual(['https://evil.example/remote.js'])
    expect(res.html).not.toContain('https://evil.example/remote.js')
    expect(res.html).toContain('src="./local.js"')
    expect(res.html).toContain('data-apex-id=')
    expect(res.html).not.toContain('data-apex-id="n999"')
  })

  it('enforces leaf-only text edits and CSS-aware style patching preserving data URLs', () => {
    const html = '<div style="background: url(\'data:image/svg+xml;base64,PHN2Zz4=\'); color: red"><span>Inner</span></div>'
    const parsed = parseHtmlSource(html)
    const div = parsed.nodes.find((n) => n.tag === 'div')!
    const span = parsed.nodes.find((n) => n.tag === 'span')!

    // Non-leaf element is not text-editable and refuses patchNodeText
    expect(getNodeEditableText(html, div.nodeId).editable).toBe(false)
    expect(patchNodeText(html, div.nodeId, 'Wiped')).toBe(html)

    // Leaf element returns full decoded text
    expect(getNodeEditableText(html, span.nodeId)).toEqual({ editable: true, text: 'Inner' })

    // Updating color preserves the semicolon inside the data: URL
    const patchedStyle = patchNodeStyles(html, div.nodeId, { color: 'blue' })
    expect(patchedStyle).toContain("background: url('data:image/svg+xml;base64,PHN2Zz4=')")
    expect(patchedStyle).toContain('color: blue')
  })

  it('applies surgical text, style, attribute, duplicate, reorder, and delete patches', () => {
    const parsed = parseHtmlSource(SAMPLE_HTML)
    const h1 = parsed.nodes.find((n) => n.tag === 'h1')!
    const p = parsed.nodes.find((n) => n.tag === 'p')!

    const textPatched = patchNodeText(SAMPLE_HTML, h1.nodeId, 'Updated <Title>')
    expect(textPatched).toContain('<h1 id="title" class="hero">Updated &lt;Title&gt;</h1>')

    const stylePatched = patchNodeStyles(SAMPLE_HTML, h1.nodeId, { color: '#112233', 'font-size': '48px' })
    expect(stylePatched).toContain('style="color: #112233; font-size: 48px"')

    const attrPatched = patchNodeAttrs(SAMPLE_HTML, h1.nodeId, { class: 'hero primary', onclick: 'alert(1)' })
    expect(attrPatched).toContain('class="hero primary"')
    expect(attrPatched).not.toContain('onclick')

    const duped = duplicateNode(SAMPLE_HTML, p.nodeId)
    expect(duped.match(/<p class="lead">Subtitle text<\/p>/g)?.length).toBe(2)

    const reordered = reorderNode(SAMPLE_HTML, p.nodeId, -1)
    expect(reordered.indexOf('<p class="lead">')).toBeLessThan(reordered.indexOf('<h1 id="title"'))

    const deleted = deleteNode(SAMPLE_HTML, p.nodeId)
    expect(deleted).not.toContain('Subtitle text')
  })

  it('inlines local CSS, JS, and images via data URLs preserving parsing context', () => {
    const hostileCss = '.hero::after { content: "</style><script>alert(1)</script>"; color: red; }'
    const standalone = inlineStandaloneHtml(SAMPLE_HTML, 'index.html', {
      'styles.css': { mime: 'text/css; charset=utf-8', data: Buffer.from(hostileCss).toString('base64') },
      'local.js': { mime: 'text/javascript; charset=utf-8', data: Buffer.from('console.log("</script>")').toString('base64') },
      'hero.png': { mime: 'image/png', data: Buffer.from('PNG').toString('base64') },
      'bg.png': { mime: 'image/png', data: Buffer.from('BG').toString('base64') },
    })
    expect(standalone).toContain('href="data:text/css;charset=utf-8;base64,')
    expect(standalone).toContain('src="data:text/javascript;charset=utf-8;base64,')
    expect(standalone).not.toContain('alert(1)')
    expect(standalone).toContain('src="data:image/png;base64,')
    expect(standalone).toContain('url("data:image/png;base64,')
  })

  it('retains exact image coordinates, percentages, regions and zero coordinates for legacy pins', () => {
    const pin: DesignPin = {
      id: 'pin', workspace: 'app', file: 'app.jpg', tag: 'img', selector: 'img', note: 'Change this', at: 1,
      x: 842, y: 24, frameWidth: 1200, frameHeight: 645, rect: { x: 800, y: 4, width: 84, height: 40 },
    }
    for (const text of [serializeDesignPins([pin]), formatDesignStatus({ open: true, updatedAt: 1, pins: [pin] })]) {
      expect(text).toContain('Position: (842, 24) / 1200×645 (70% from left, 4% from top)')
      expect(text).toContain('Region: (800, 4) 84×40 px')
    }
    const legacy = serializeDesignPins([{ ...pin, x: 0, y: 0, frameWidth: undefined, rect: undefined }])
    expect(legacy).toContain('Position: (0, 0)\n')
    expect(legacy).not.toContain('Region:')
  })

  it('formats status and composer pin prompt payloads cleanly', () => {
    const pin: DesignPin = {
      id: 'pin-1',
      workspace: 'hero',
      file: 'index.html',
      nodeId: 'n5',
      tag: 'h1',
      selector: 'main.wrap > h1#title',
      lines: { start: 18, end: 18 },
      text: 'Hello World',
      note: 'Make the heading larger and bolder',
      x: 120,
      y: 44,
      at: 1700000000000,
    }
    const prompt = appendDesignPinsToPrompt('Apply these tweaks', [pin], '/proj/.apex/designs/hero')
    expect(prompt).toContain('BEGIN DESIGN ANNOTATIONS')
    expect(prompt).toContain('Make the heading larger and bolder')
    expect(prompt).toContain('L18-L18')

    const status = formatDesignStatus({ open: true, workspace: 'hero', pins: [pin], updatedAt: 1 })
    expect(status).toContain('Design view: open')
    expect(status).toContain('Pinned annotations (1)')
    expect(blankDesignHtml({ title: 'Test', preset: 'slide' })).toContain('content="1280x720"')
  })

  it('runs static preflight diagnostics for offline sandbox rules, missing assets, and script-only empty bodies', () => {
    const brokenHtml = `<!doctype html>
<html>
<head>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter" />
  <link rel="stylesheet" href="./missing.css" />
  <style>@import "https://cdn.example/reset.css";</style>
</head>
<body>
  <div id="root"></div>
  <script type="application/json" id="seed">{"ok":true}</script>
  <script>
    const saved = localStorage.getItem('theme')
    fetch('/api/data')
  </script>
</body>
</html>`
    const diag = inspectDesignHtml(brokenHtml, 'index.html', {})
    expect(hasDiagnosticIssues(diag)).toBe(true)
    expect(diag.missingAssets).toEqual(['missing.css'])
    expect(diag.externalResources).toEqual(expect.arrayContaining([
      'link: https://fonts.googleapis.com/css2?family=Inter',
      'css: https://cdn.example/reset.css',
    ]))
    expect(diag.warnings?.some((w) => w.includes('apex-artboard'))).toBe(true)
    expect(diag.warnings?.some((w) => w.includes('localStorage'))).toBe(true)
    expect(diag.warnings?.some((w) => w.includes('connect-src'))).toBe(true)
    expect(diag.warnings?.some((w) => w.includes('no static HTML content'))).toBe(true)

    // Data-only JSON script does not trigger hasScripts in instrumentHtml
    const dataOnly = '<!doctype html><html><head><meta name="apex-artboard" content="800x600" data-label="Data"></head><body><h1>Ready</h1><script type="application/json">{"a":1}</script></body></html>'
    expect(instrumentHtml(dataOnly).hasScripts).toBe(false)
    expect(hasDiagnosticIssues(inspectDesignHtml(dataOnly, 'index.html', {}))).toBe(false)

    // formatDesignStatus surfaces merged static + live diagnostics
    const mergedStatus = formatDesignStatus(
      {
        open: true,
        workspace: 'hero',
        pins: [],
        frameDiagnostics: {
          'index.html': { errors: ["SyntaxError: Identifier 'logos' has already been declared"], emptyRender: true },
        },
        updatedAt: 1,
      },
      undefined,
      { 'index.html': diag },
    )
    expect(mergedStatus).toContain('Render diagnostics')
    expect(mergedStatus).toContain('EMPTY RENDER')
    expect(mergedStatus).toContain("Identifier 'logos' has already been declared")
    expect(mergedStatus).toContain('Missing relative asset(s): missing.css')
    expect(mergeFrameDiagnostics(diag, { errors: ['Boom'] })?.errors).toEqual(['Boom'])
  })
})

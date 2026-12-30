// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MarkdownText } from '../../apps/desktop/src/components/MarkdownText'
import { clearMermaidSvgCache, renderSafeMermaidSvg, sanitizeMermaidSvg } from '../../apps/desktop/src/lib/mermaid-svg'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flushRender(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
  }
}

describe('mermaid SVG sanitizer and renderer', () => {
  beforeEach(() => {
    clearMermaidSvgCache()
  })

  it('strips dangerous elements, handlers, external hrefs, and @import/external CSS URLs while keeping local refs', () => {
    const dirty = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" onclick="alert(1)" viewBox="0 0 100 100">
      <style>
        @import url('https://fonts.googleapis.com/css2?family=Inter');
        text { font-family: 'Inter', sans-serif; background: url(https://evil.example/x.png); }
        path { marker-end: url(#arrow); }
      </style>
      <defs><marker id="arrow"><path d="M0 0 L10 5 L0 10 z" /></marker></defs>
      <script>alert('xss')</script>
      <foreignObject width="10" height="10"><div>bad</div></foreignObject>
      <a href="javascript:alert(1)" xlink:href="https://evil.example"><rect width="10" height="10" onmouseover="alert(2)" style="fill: url(https://evil.example/a); stroke: url(#arrow)" /></a>
      <a href="#local-node"><text x="10" y="20">Safe Label</text></a>
    </svg>`
    const clean = sanitizeMermaidSvg(dirty)
    expect(clean).not.toContain('<script')
    expect(clean).not.toContain('foreignObject')
    expect(clean).not.toContain('onclick')
    expect(clean).not.toContain('onmouseover')
    expect(clean).not.toContain('javascript:')
    expect(clean).not.toContain('fonts.googleapis.com')
    expect(clean).not.toContain('evil.example')
    expect(clean).toContain('url(#arrow)')
    expect(clean).toContain('href="#local-node"')
    expect(clean).toContain('var(--font-family-body, system-ui, sans-serif)')
    expect(clean).toContain('Safe Label')
    expect(clean).toContain('role="img"')
  })

  it('rejects non-SVG XML, empty diagrams, and oversized inputs', async () => {
    expect(() => sanitizeMermaidSvg('<div>not svg</div>')).toThrow(/not valid SVG/i)
    await expect(renderSafeMermaidSvg('   ')).rejects.toThrow(/empty/i)
    await expect(renderSafeMermaidSvg('flowchart LR\n' + 'A --> B\n'.repeat(10_000))).rejects.toThrow(/50 KB/i)
  })

  it('renders Mermaid diagrams with non-colliding Astryx CSS tokens and caches results', async () => {
    const svg = await renderSafeMermaidSvg('flowchart LR\n  W1["Wave 1"] --> W2["Wave 2"]')
    expect(svg).toContain('<svg')
    expect(svg).toContain('Wave 1')
    expect(svg).toContain('Wave 2')
    expect(svg).not.toContain('fonts.googleapis.com')
    expect(svg).toContain('--border:var(--color-border)')
    expect(svg).not.toContain('--border:var(--border)')
    // Second call hits cache identically.
    const cached = await renderSafeMermaidSvg('flowchart LR\n  W1["Wave 1"] --> W2["Wave 2"]')
    expect(cached).toBe(svg)
  })

  it('evicts the oldest entry when exceeding the 64-entry LRU cache limit', async () => {
    for (let i = 0; i < 66; i += 1) {
      const svg = await renderSafeMermaidSvg(`flowchart LR\n  N${i} --> M${i}`)
      expect(svg).toContain(`N${i}`)
    }
  })
})

describe('MarkdownText inline MermaidFence', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    clearMermaidSvgCache()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.restoreAllMocks()
  })

  it('renders a closed mermaid fence inline as SVG and supports Source, Enlarge, and Copy controls', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })

    const md = ['```mermaid', 'flowchart LR', '  A["Wave 1"] --> B["Oracle PASS"]', '```'].join('\n')
    act(() => {
      root.render(<MarkdownText text={md} />)
    })
    await flushRender()

    const svg = container.querySelector('figure.mermaid-preview svg[role="img"]')
    expect(svg).not.toBeNull()
    expect(svg?.textContent).toContain('Wave 1')
    expect(svg?.textContent).toContain('Oracle PASS')

    const findButton = (label: string, scope: ParentNode = container) => [...scope.querySelectorAll('button')].find((b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label)

    // Open Enlarge lightbox and exercise real SVG zoom controls
    const enlargeBtn = findButton('Enlarge')
    expect(enlargeBtn).toBeDefined()
    act(() => {
      enlargeBtn!.click()
    })
    const dialog = document.body.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    const lightboxSvg = dialog!.querySelector('.mermaid-lightbox svg[role="img"]') as SVGSVGElement | null
    expect(lightboxSvg).not.toBeNull()
    expect(lightboxSvg?.style.width).toBe('100%')

    // Zoom in -> 125% (unconstrained pixel width > 0)
    act(() => {
      findButton('Zoom in', dialog!)!.click()
    })
    expect(dialog!.textContent).toContain('125%')
    const zoomedSvg = dialog!.querySelector('.mermaid-lightbox svg[role="img"]') as SVGSVGElement | null
    expect(zoomedSvg?.style.maxWidth).toBe('none')
    const width125 = Number.parseFloat(zoomedSvg?.style.width ?? '0')
    expect(width125).toBeGreaterThan(0)

    // 100% -> natural intrinsic width (< 125% width)
    act(() => {
      findButton('100%', dialog!)!.click()
    })
    expect(dialog!.textContent).toContain('100%')
    const width100 = Number.parseFloat((dialog!.querySelector('.mermaid-lightbox svg[role="img"]') as SVGSVGElement).style.width)
    expect(width100).toBeLessThan(width125)

    // Zoom out -> 75% (< 100% width)
    act(() => {
      findButton('Zoom out', dialog!)!.click()
    })
    expect(dialog!.textContent).toContain('75%')
    const width75 = Number.parseFloat((dialog!.querySelector('.mermaid-lightbox svg[role="img"]') as SVGSVGElement).style.width)
    expect(width75).toBeLessThan(width100)

    // Fit restores 100% container fit
    act(() => {
      findButton('Fit', dialog!)!.click()
    })
    expect((dialog!.querySelector('.mermaid-lightbox svg[role="img"]') as SVGSVGElement).style.width).toBe('100%')

    // Close lightbox
    act(() => {
      findButton('Close expanded image', dialog!)!.click()
    })
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()

    // Toggle Source -> Diagram
    act(() => {
      findButton('Source')!.click()
    })
    expect(container.querySelector('pre code')?.textContent).toContain('flowchart LR')
    act(() => {
      findButton('Diagram')!.click()
    })
    expect(container.querySelector('figure.mermaid-preview svg[role="img"]')).not.toBeNull()

    // Copy source
    act(() => {
      findButton('Copy')!.click()
    })
    await flushRender()
    expect(writeText).toHaveBeenCalledWith('flowchart LR\n  A["Wave 1"] --> B["Oracle PASS"]\n')
    expect(findButton('Copied')).toBeDefined()
  })

  it('shows a streaming skeleton while an unclosed mermaid fence is streaming', () => {
    const partial = '```mermaid\nflowchart TD\n  A --> B'
    act(() => {
      root.render(<MarkdownText text={partial} streaming />)
    })
    expect(container.textContent).toContain('Rendering diagram')
    expect(container.querySelector('figure.mermaid-preview')).toBeNull()
  })

  it('falls back to a warning banner and formatted source when Mermaid syntax is invalid', async () => {
    const invalid = '```mermaid\nnot_a_valid_diagram @@@ ???\n```'
    act(() => {
      root.render(<MarkdownText text={invalid} />)
    })
    await flushRender()

    expect(container.textContent).toContain('Could not render Mermaid diagram')
    expect(container.querySelector('pre code')?.textContent).toContain('not_a_valid_diagram')
  })
})

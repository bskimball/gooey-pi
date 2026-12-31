import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { readWorkspaceImage } from '../../apps/desktop/electron/main/workspace-image'
import * as workspaceImages from '../../apps/desktop/src/components/WorkspaceImage'
import { MarkdownText } from '../../apps/desktop/src/components/MarkdownText'
import apexVisualPreviews, { applyVisualPreviewGuideline, VISUAL_PREVIEW_GUIDELINE } from '../../apps/desktop/assets/extensions/apex-visual-previews'

describe('chat Markdown rendering', () => {
  it.each([
    ['C:\\repo\\.apex\\demo.mp4', 'C:/repo/.apex/demo.mp4'],
    ['C:\\repo\\_dir\\a-b.png', 'C:/repo/_dir/a-b.png'],
    ['C:\\Users\\me\\project\\image.png', 'C:/Users/me/project/image.png'],
    ['C:/Users/me/project/image.png', 'C:/Users/me/project/image.png'],
    ['file:///C:/Users/me/project/image.png', 'file:///C:/Users/me/project/image.png'],
    ['assets/image.png', 'assets/image.png'],
  ])('passes %s to the workspace image reader', (path, expected) => {
    const image = vi.spyOn(workspaceImages, 'WorkspaceImage')
    try {
      renderToStaticMarkup(createElement(MarkdownText, { text: '![Detail](' + path + ')' }))
      expect(image.mock.calls[0][0].src).toBe(expected)
    } finally {
      image.mockRestore()
    }
  })

  it('keeps Windows image syntax literal in inline code and fenced blocks', () => {
    const example = '![Demo](C:\\repo\\.apex\\demo.mp4)'
    const text = ['`' + example + '`', '', '~~~md', example, '~~~'].join('\n')
    const html = renderToStaticMarkup(createElement(MarkdownText, { text }))
    expect(html.split(example)).toHaveLength(3)
  })

  it.each([
    ['../secret.png', /outside the active workspace/],
    ['%2e%2e%2fsecret.png', /outside the active workspace/],
    ['https://example.com/image.png', /Remote or non-file/],
    ['http://example.com/image.png', /Remote or non-file/],
  ] as const)('rejects unsafe workspace image paths like %s', async (path, reason) => {
    const projects = { authorizeCwd: async () => process.cwd() }
    await expect(readWorkspaceImage(projects, process.cwd(), path)).rejects.toThrow(reason)
  })

  it('groups consecutive image paragraphs and retains text around individual inline images', () => {
    const src = 'data:image/png;base64,iVBORw0KGgo='
    const html = renderToStaticMarkup(createElement(MarkdownText, {
      text: `![First](${src})\n\n![Second](${src})\n\nSee ![Detail](${src}) here.`,
    }))
    expect(html.match(/aria-roledescription="carousel"/g)).toHaveLength(1)
    expect(html.match(/aria-roledescription="slide"/g)).toHaveLength(2)
    expect(html).toMatch(/<p\b[^>]*>See <button[^>]*>[\s\S]*?alt="Detail"[\s\S]*?<\/button> here\.<\/p>/)
  })

  it('renders common Markdown structures instead of exposing their markers', () => {
    const html = renderToStaticMarkup(createElement(MarkdownText, {
      text: '## Result\n\n**Done** with `code`.\n\n- one\n- two\n\n```ts\nconst ok = true\n```\n\n| A | B |\n| - | - |\n| 1 | 2 |',
    }))

    expect(html).toMatch(/<h2\b[^>]*dir="auto"[^>]*>Result<\/h2>/)
    expect(html).toMatch(/<strong\b[^>]*>Done<\/strong>/)
    expect(html).toMatch(/<ul\b[^>]*dir="auto"/)
    expect(html).toMatch(/<pre\b[^>]*dir="ltr"[^>]*><code\b[^>]*class="language-ts\b/)
    expect(html).toMatch(/<div\b[^>]*><table\b/)
  })

  it('wraps Markdown tables and distinguishes compact label columns from wide prose columns', () => {
    const html = renderToStaticMarkup(createElement(MarkdownText, {
      text: [
        '| Phase | Scope | Target |',
        '| --- | --- | --- |',
        '| Phase 1 | Stand up the new VPC, configure VPN tunnels, and validate connectivity across all sites | Weeks 1–2 |',
        '| Phase 2 | Migrate core workloads and verify nightly batch jobs | Week 3 |',
      ].join('\n'),
    }))

    expect(html).toMatch(/<div\b[^>]*><table\b[^>]*>[\s\S]*<\/table><\/div>/)
    const tdClasses = [...html.matchAll(/<td\b[^>]*class="([^"]*)"[^>]*>/g)].map((match) => match[1])
    expect(tdClasses).toHaveLength(6)
    // Col 0 ("Phase 1") and Col 2 ("Weeks 1–2") are compact; Col 1 (long description) is wide.
    expect(tdClasses[0]).toBe(tdClasses[2])
    expect(tdClasses[0]).toBe(tdClasses[3])
    expect(tdClasses[0]).toBe(tdClasses[5])
    expect(tdClasses[1]).toBe(tdClasses[4])
    expect(tdClasses[0]).not.toBe(tdClasses[1])
  })

  it('preserves local file URLs as clickable links without enabling unsafe schemes', () => {
    const url = 'file:///C:/Users/bskim/Work/output/holt-logistics/Holt-Logistics-IBMi-Migration-Plan-v0.1.docx'
    const html = renderToStaticMarkup(createElement(MarkdownText, { text: `[Migration plan](${url})` }))
    expect(html).toContain(`href="${url}"`)
    expect(html).not.toContain('markdown-link-unsupported')
    for (const href of ['javascript:alert(1)', 'data:text/html,bad', 'vbscript:bad']) {
      const unsafe = renderToStaticMarkup(createElement(MarkdownText, { text: `[Unsafe](${href})` }))
      expect(unsafe).not.toContain('<a')
    }
  })

  it('renders fenced HTML as a sandboxed preview and still strips raw HTML', () => {
    const html = renderToStaticMarkup(createElement(MarkdownText, {
      text: 'Option A\n\n```html\n<section><h1>Mineral</h1></section>\n```\n\n<script>bad()</script>',
    }))
    expect(html).toMatch(/class="html-preview(?:\s|")/)
    expect(html).toContain('sandbox=""')
    expect(html).toContain('Mineral')
    expect(html).toContain('default-src &#x27;none&#x27;')
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<section>')
  })

  it('appends visual preview instructions without duplication and forwards them to agy-acp', () => {
    for (const phrase of ['![alt](relative/path.png)', '.mp4', '.webm', 'carousel', '```mermaid', '```apex-ui', '```html', 'apex:feedback', 'apex-preview']) expect(VISUAL_PREVIEW_GUIDELINE).toContain(phrase)
    const event = { systemPromptOptions: { appendSystemPrompt: '  Keep answers short.' } }
    applyVisualPreviewGuideline(event)
    applyVisualPreviewGuideline(event)
    expect(event.systemPromptOptions.appendSystemPrompt).toBe(`  Keep answers short.\n\n${VISUAL_PREVIEW_GUIDELINE}`)

    const emptyEvent: { systemPromptOptions: { appendSystemPrompt?: string } } = { systemPromptOptions: {} }
    applyVisualPreviewGuideline(emptyEvent)
    expect(emptyEvent.systemPromptOptions.appendSystemPrompt).toBe(VISUAL_PREVIEW_GUIDELINE)
    applyVisualPreviewGuideline({})

    const emitted: Array<{ event: string; payload: unknown }> = []
    let handler: ((event: { systemPromptOptions?: { appendSystemPrompt?: string } }, ctx?: { model?: { provider?: string } }) => void) | undefined
    apexVisualPreviews({
      events: { emit: (name, payload) => { emitted.push({ event: name, payload }) } },
      on: (_name, fn) => { handler = fn },
    })
    expect(handler).toBeTypeOf('function')

    const originalSubagent = process.env.PI_SUBAGENT
    try {
      delete process.env.PI_SUBAGENT
      const acpEvent: { systemPromptOptions: { appendSystemPrompt?: string } } = { systemPromptOptions: {} }
      handler?.(acpEvent, { model: { provider: 'agy-acp' } })
      expect(acpEvent.systemPromptOptions.appendSystemPrompt).toBe(VISUAL_PREVIEW_GUIDELINE)
      expect(emitted).toEqual([{
        event: 'pi:antigravity:context',
        payload: { key: 'apex-visual-previews', text: `# Apex desktop chat previews\n\n${VISUAL_PREVIEW_GUIDELINE}` },
      }])

      emitted.length = 0
      handler?.({ systemPromptOptions: {} }, { model: { provider: 'openai' } })
      expect(emitted).toEqual([])

      process.env.PI_SUBAGENT = '1'
      const workerEvent: { systemPromptOptions: { appendSystemPrompt?: string } } = { systemPromptOptions: {} }
      handler?.(workerEvent, { model: { provider: 'agy-acp' } })
      expect(workerEvent.systemPromptOptions.appendSystemPrompt).toBeUndefined()
      expect(emitted).toEqual([])
    } finally {
      if (originalSubagent === undefined) delete process.env.PI_SUBAGENT
      else process.env.PI_SUBAGENT = originalSubagent
    }
  })

  it('does not enable raw HTML or remote image loading', () => {
    const html = renderToStaticMarkup(createElement(MarkdownText, {
      text: '<script>bad()</script>\n\n![tracking](https://example.com/pixel.png)',
    }))

    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<img')
    expect(html).toContain('[Image: tracking]')

    const relative = renderToStaticMarkup(createElement(MarkdownText, { text: '[App](src/App.tsx)' }))
    expect(relative).not.toContain('<a')
    expect(relative).toContain('markdown-link-unsupported')
  })
})

// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { DESIGN_FRAME_POLICY, instrumentHtml } from 'apex-core/design'
import { captureHtml } from '../../apps/desktop/electron/main/design/app-capture'
import { buildDesignFrameHtml } from '../../apps/desktop/electron/main/design/frame-protocol'

it('rewrites images before a live-document import and reports the captured control on hover, selection and pin', async () => {
  const html = captureHtml('app.png', 800, 600, {
    width: 400, height: 300, targets: [{
      tag: 'button', title: '', aria: 'Save file', selector: '#save', text: 'Save', role: 'button',
      region: '', classes: 'primary small', x: 0, y: 0, width: 50, height: 25,
    }],
  })
  const iframe = document.createElement('iframe')
  document.body.appendChild(iframe)
  try {
    const win = iframe.contentWindow as Window & typeof globalThis
    const doc = win.document
    const shell = new DOMParser().parseFromString(buildDesignFrameHtml(), 'text/html')
    win.URL.createObjectURL = () => 'blob:null/local'
    const imported = vi.spyOn(doc, 'importNode')
    const port = { start: vi.fn(), postMessage: vi.fn(), onmessage: vi.fn() }
    win.eval(shell.querySelector('script')!.textContent!)
    win.dispatchEvent(new win.MessageEvent('message', { data: { type: 'apex-design-init' }, source: win.parent, ports: [port as unknown as MessagePort] }))
    expect(port.start).toHaveBeenCalledOnce()
    port.onmessage({ data: { type: 'render', file: 'app.html', html: instrumentHtml(html).html, assets: { 'app.png': { mime: 'image/png', data: 'YQ==' } } } })
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'rendered' })))
    expect(DESIGN_FRAME_POLICY).toContain('img-src blob: data:')
    expect(doc.images[0].src).toBe('blob:null/local')
    expect(imported.mock.calls.find(([node]) => node.nodeName === 'IMG')?.[0]).toHaveProperty('src', 'blob:null/local')
    const target = doc.querySelector<HTMLElement>('[data-source-selector]')!
    doc.elementFromPoint = () => target
    target.getBoundingClientRect = () => new DOMRect(0, 0, 100, 50)
    for (const type of ['hover', 'pick', 'pin']) {
      port.onmessage({ data: { type: type === 'pin' ? 'pick' : type, annotate: type === 'pin', x: 10, y: 14 } })
    }
    const messages = port.postMessage.mock.calls.map(([msg]) => msg)
    expect(messages.find(m => m.type === 'rendered').diagnostics.cspViolations).toBeUndefined()
    expect(messages.find(m => m.type === 'hovered').target.label).toContain('Save file')
    for (const type of ['selected', 'pin-at']) {
      expect(messages.find(m => m.type === type).selection).toMatchObject({
        tag: 'button', selector: '#save', classes: ['primary', 'small'], text: 'Save file · Save',
        rect: { x: 0, y: 0, width: 100, height: 50 },
      })
    }
  } finally {
    iframe.remove()
  }
})

// @vitest-environment jsdom
import { Profiler, act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, onTestFinished, vi } from 'vitest'
import { blankDesignBoard } from 'apex-core/design'
import { InspectorWindowContext } from '../../apps/desktop/src/components/InspectorWindow'
import { erase } from '../../apps/desktop/src/components/inspector/design/whiteboardCanvas'
import DesignWhiteboardFrame from '../../apps/desktop/src/components/inspector/design/DesignWhiteboardFrame'

async function mountBoard() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const viewport = document.createElement('div')
  document.body.append(viewport)
  const root = createRoot(viewport)
  const save = vi.fn(async () => 'revision2'),
    share = vi.fn(async () => {}),
    renders = vi.fn()
  const contexts = [0, 1].map(() => ({ stroke: vi.fn(), setTransform: vi.fn(), fillText: vi.fn(), fillRect: vi.fn(), clearRect: vi.fn() }))
  const canvas = HTMLCanvasElement.prototype
  vi.spyOn(canvas, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return contexts[this.hasAttribute('aria-hidden') ? 0 : 1] as unknown as CanvasRenderingContext2D
  })
  const snapshot = vi.spyOn(canvas, 'toBlob').mockImplementation((cb) => cb({ arrayBuffer: async () => new Uint8Array([1, 2]).buffer } as Blob))
  vi.stubGlobal(
    'Path2D',
    class {
      moveTo() {}
      lineTo() {}
      rect() {}
    },
  )
  const board = { document: blankDesignBoard(), file: 'plan.board.json', revision: 'one', mtimeMs: 1 }
  onTestFinished(() => {
    act(() => root.unmount())
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    viewport.remove()
  })
  const viewportRef = { current: viewport }
  const render = (popup: Window | null) =>
    act(async () =>
      root.render(
        <InspectorWindowContext value={{ popup }}>
          <Profiler id="board" onRender={renders}>
            <DesignWhiteboardFrame board={board} active viewport={viewportRef} activate={vi.fn()} save={save} share={share} />
          </Profiler>
        </InspectorWindowContext>,
      ),
    )
  await render(null)
  const [base, live] = viewport.querySelectorAll('canvas')
  live.getBoundingClientRect = () => new DOMRect(0, 0, 512, 384)
  live.setPointerCapture = vi.fn()
  const fire = (type: string, v: number) =>
    live.dispatchEvent(
      Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: v, clientY: v }), {
        pointerId: 3,
        getCoalescedEvents: () => [
          { clientX: v, clientY: 60 },
          { clientX: v, clientY: v },
        ],
      }),
    )
  return { viewport, render, base, live, fire, contexts, renders, save, snapshot, share, board }
}

it('leaves keyboard commands alone when a mounted whiteboard is hidden', async () => {
  const { viewport } = await mountBoard()
  viewport.setAttribute('inert', '')
  for (const key of ['b', 'z']) {
    const event = new KeyboardEvent('keydown', { key, ctrlKey: key === 'z', bubbles: true, cancelable: true })
    act(() => { document.body.dispatchEvent(event) })
    expect(event.defaultPrevented).toBe(false)
  }
})

it('batches pointer samples without rendering, commits on release and snapshots the committed canvas', async () => {
  const { viewport, base, fire, contexts, renders, save, snapshot, share, board } = await mountBoard()
  const raf = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(2)
  renders.mockClear()
  act(() => {
    fire('pointerdown', 1)
    fire('pointermove', 10)
    fire('pointermove', 20)
  })
  expect(raf).toHaveBeenCalledTimes(1)
  act(() => raf.mock.calls[0][0](10))
  expect(contexts[1].stroke).toHaveBeenCalledOnce()
  expect(contexts[0].stroke).not.toHaveBeenCalled()
  expect(renders).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
  act(() => {
    fire('pointerup', 30)
  })
  expect(contexts[0].stroke).toHaveBeenCalledOnce()
  await act(async () => viewport.querySelector<HTMLButtonElement>('[title="Send sketch to chat"]')!.click())
  expect(save).toHaveBeenCalledWith(board.file, expect.objectContaining({ elements: [expect.objectContaining({ points: [2, 2, 20, 120, 20, 20, 40, 120, 40, 40, 60, 60] })] }), 'one')
  expect(snapshot.mock.instances[0]).toBe(base)
  expect(snapshot.mock.calls[0][1]).toBe('image/png')
  expect(share).toHaveBeenCalledWith(board.file, new Uint8Array([1, 2]), expect.stringContaining('"strokes":1'))
})

it('cancels compatibility mouse events and autofocuses each new text placement', async () => {
  const { viewport, live, fire, contexts } = await mountBoard()
  const focus = vi.spyOn(live, 'focus')
  act(() => viewport.querySelector<HTMLButtonElement>('[title="Text (T)"]')!.click())
  function place(v: number) {
    act(() => {
      expect(fire('pointerdown', v)).toBe(false)
    })
    const input = viewport.querySelector('input')!
    expect(input).toBe(document.activeElement)
    expect(focus).not.toHaveBeenCalled()
    return input
  }
  const first = place(10)
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(first, 'Hello')
    first.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const second = place(20)
  expect(second).not.toBe(first)
  expect(second.value).toBe('')
  expect(contexts[0].fillText).toHaveBeenCalledWith('Hello', 20, 20)
  expect(place(20)).not.toBe(second)
})

it('moves shortcuts, flush events, animation frames and recurring DPR updates to the detached window', async () => {
  const { render, viewport, fire, save, base } = await mountBoard()
  const frame = document.createElement('iframe')
  document.body.append(frame)
  onTestFinished(() => frame.remove())
  const popup = frame.contentWindow!
  const queries: EventTarget[] = []
  popup.matchMedia = vi.fn(() => {
    const query = new EventTarget()
    queries.push(query)
    return query as MediaQueryList
  })
  popup.requestAnimationFrame = vi.fn(() => 42)
  popup.cancelAnimationFrame = vi.fn()
  await render(popup)
  const key = (doc: Document, key: string) => doc.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  act(() => {
    expect(key(document, 't')).toBe(true)
    expect(key(popup.document, 'b')).toBe(false)
  })
  expect(viewport.querySelector('[title="Box (B)"]')?.getAttribute('aria-pressed')).toBe('true')
  for (const dpr of [2, 1.5]) {
    Object.defineProperty(popup, 'devicePixelRatio', { value: dpr, configurable: true })
    queries.at(-1)!.dispatchEvent(new Event('change'))
    expect(base.width).toBe(1024 * dpr)
    expect(popup.matchMedia).toHaveBeenLastCalledWith(`(resolution: ${dpr}dppx)`)
  }
  for (const type of ['blur', 'pagehide']) {
    act(() => {
      fire('pointerdown', 1)
      fire('pointerup', 10)
      window.dispatchEvent(new Event(type))
    })
    expect(popup.requestAnimationFrame).toHaveBeenCalled()
    expect(popup.cancelAnimationFrame).toHaveBeenCalledWith(42)
    expect(save).not.toHaveBeenCalled()
    await act(async () => {
      popup.dispatchEvent(new Event(type))
    })
    expect(save).toHaveBeenCalledOnce()
    save.mockClear()
  }
})

it('ignores gestures with zero width or height before sampling any points', async () => {
  const { live, fire, contexts, save } = await mountBoard()
  for (const bounds of [new DOMRect(0, 0, 0, 100), new DOMRect(0, 0, 100, 0)]) {
    live.getBoundingClientRect = () => bounds
    act(() => {
      fire('pointerdown', 0)
      fire('pointerup', 0)
      window.dispatchEvent(new Event('blur'))
    })
  }
  expect(live.setPointerCapture).not.toHaveBeenCalled()
  expect(contexts[0].stroke).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})

it('bounds total canvas hit tests across elements on long eraser paths', () => {
  vi.stubGlobal(
    'Path2D',
    class {
      rect() {}
    },
  )
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  const probe = vi.fn(() => false)
  const ctx = { save: vi.fn(), restore: vi.fn(), resetTransform: vi.fn(), isPointInStroke: probe, isPointInPath: probe }
  const elements = ['a', 'b'].map((id) => ({ id, kind: 'rect' as const, x: 0, y: 0, width: 1024, height: 768, strokeWidth: 1, color: 'black', fill: 'blue' }))
  const points = Array.from({ length: 100 }, (_, i) => [i % 2 ? 1024 : 0, i * 7]).flat()
  erase(ctx as unknown as CanvasRenderingContext2D, { ...blankDesignBoard(), elements }, points)
  expect(probe.mock.calls.length).toBeGreaterThan(0)
  expect(probe.mock.calls.length).toBeLessThanOrEqual(8192)
})

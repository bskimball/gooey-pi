// @vitest-environment jsdom
import { Profiler, act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { blankDesignBoard } from 'apex-core/design'
import DesignWhiteboardFrame from '../../apps/desktop/src/components/inspector/design/DesignWhiteboardFrame'

it('batches pointer samples without rendering, commits on release and snapshots the committed canvas', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const viewport = document.createElement('div')
  document.body.append(viewport)
  const root = createRoot(viewport)
  const save = vi.fn(async () => 'revision2'),
    share = vi.fn(async () => {}),
    renders = vi.fn()
  const contexts = [0, 1].map(() => ({ stroke: vi.fn(), setTransform: vi.fn(), fillRect: vi.fn(), clearRect: vi.fn() }))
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
    },
  )
  const board = { document: blankDesignBoard(), file: 'plan.board.json', revision: 'one', mtimeMs: 1 }
  try {
    await act(async () =>
      root.render(
        <Profiler id="board" onRender={renders}>
          <DesignWhiteboardFrame board={board} active viewport={{ current: viewport }} activate={vi.fn()} save={save} share={share} />
        </Profiler>,
      ),
    )
    const [base, live] = viewport.querySelectorAll('canvas')
    live.getBoundingClientRect = () => new DOMRect(0, 0, 512, 384)
    live.setPointerCapture = vi.fn()
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(2)
    renders.mockClear()
    const fire = (type: string, v: number) =>
      live.dispatchEvent(
        Object.assign(new MouseEvent(type, { bubbles: true, clientX: v, clientY: v }), {
          pointerId: 3,
          getCoalescedEvents: () => [
            { clientX: v, clientY: 60 },
            { clientX: v, clientY: v },
          ],
        }),
      )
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
  } finally {
    act(() => root.unmount())
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    viewport.remove()
  }
})

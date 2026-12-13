import { afterEach, expect, it, vi } from 'vitest'
import { createActor, waitFor } from 'xstate'
import { workspaceImageMachine } from '../../apps/desktop/src/components/workspaceImageMachine'
import { browserResetMachine } from '../../apps/desktop/src/pages/browserResetMachine'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('ignores an obsolete workspace read even when the same image is requested again', async () => {
  let complete = () => {}
  const first = new Promise<void>((resolve) => {
    complete = resolve
  })
  const image = { type: 'image', mimeType: 'image/png', data: 'YQ==' }
  const readWorkspaceImage = vi
    .fn()
    .mockReturnValueOnce(first.then(() => image))
    .mockResolvedValueOnce({ ...image, mimeType: 'image/svg+xml' })
  vi.stubGlobal('window', { apex: { app: { readWorkspaceImage } } })
  const actor = createActor(workspaceImageMachine).start()
  try {
    actor.send({ type: 'LOAD', requestKey: 'a', cwd: '/project', src: 'a.png' })
    actor.send({ type: 'CLEAR' })
    actor.send({ type: 'LOAD', requestKey: 'a', cwd: '/project', src: 'a.png' })
    await waitFor(actor, (state) => state.matches('error'))
    complete()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(readWorkspaceImage).toHaveBeenCalledTimes(2)
    expect(actor.getSnapshot().matches('error')).toBe(true)
    expect(actor.getSnapshot().context.dataUrl).toBe('')
  } finally {
    actor.stop()
  }
})

it('blocks duplicate resets and cancellation until the request settles, then allows retry', async () => {
  const reset = vi.fn().mockRejectedValueOnce(new Error('Still busy')).mockResolvedValueOnce(undefined)
  const actor = createActor(browserResetMachine).start()
  try {
    actor.send({ type: 'REQUEST' })
    actor.send({ type: 'CONFIRM', reset })
    actor.send({ type: 'CANCEL' })
    actor.send({ type: 'CONFIRM', reset })
    expect(actor.getSnapshot().matches('resetting')).toBe(true)
    expect(reset).toHaveBeenCalledTimes(1)
    await waitFor(actor, (state) => state.matches('error'))
    expect(actor.getSnapshot().context.resetError).toBe('Still busy')
    actor.send({ type: 'CONFIRM', reset })
    await waitFor(actor, (state) => state.matches('idle'))
    expect(actor.getSnapshot().context.resetError).toBe('')
    expect(reset).toHaveBeenCalledTimes(2)
  } finally {
    actor.stop()
  }
})

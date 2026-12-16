import { expect, it } from 'vitest'
import { createActor } from 'xstate'
import { designWorkspaceMachine } from '../../apps/desktop/src/hooks/designWorkspaceMachine'

const workspace = { slug: 'first', name: 'First', scope: 'project' as const, path: '/first', frames: [], createdAt: 1, updatedAt: 1 }
const page = { file: 'home.html', html: 'Home', assets: {}, mtimeMs: 1, revision: 'rev' }
const image = { mime: 'image/png', data: 'a' }
const other = { mime: 'image/png', data: 'b' }

function withFrames() {
  const actor = createActor(designWorkspaceMachine).start()
  actor.send({
    type: 'FRAME_CONTENTS_LOADED',
    bundles: { [page.file]: page, 'other.html': { ...page, file: 'other.html' } },
    imageAssets: { 'logo.png': image, 'other.png': other },
  })
  return actor
}

it('prunes deleted HTML and image contents without dropping other frames', () => {
  const actor = withFrames()
  actor.send({ type: 'FRAME_DELETED', workspace, file: page.file })
  actor.send({ type: 'FRAME_DELETED', workspace, file: 'logo.png' })
  const { bundles, imageAssets } = actor.getSnapshot().context
  expect(Object.keys(bundles)).toEqual(['other.html'])
  expect(imageAssets).toEqual({ 'other.png': other })
  actor.stop()
})

it('moves cached contents and updates the bundle filename on rename', () => {
  const actor = withFrames()
  actor.send({ type: 'SELECT_FILE', file: page.file })
  actor.send({ type: 'FRAME_RENAMED', workspace, oldFile: page.file, newFile: 'index.html' })
  actor.send({ type: 'FRAME_RENAMED', workspace, oldFile: 'logo.png', newFile: 'mark.png' })
  const { activeFile, bundles, imageAssets } = actor.getSnapshot().context
  expect(activeFile).toBe('index.html')
  expect(bundles).toEqual({ 'index.html': { ...page, file: 'index.html' }, 'other.html': { ...page, file: 'other.html' } })
  expect(imageAssets).toEqual({ 'mark.png': image, 'other.png': other })
  actor.stop()
})

it('replaces a single image asset and preserves unrelated entries', () => {
  const actor = withFrames()
  const asset = { ...image, data: 'updated' }
  actor.send({ type: 'IMAGE_ASSET_UPDATED', file: 'logo.png', asset })
  const { imageAssets, bundles } = actor.getSnapshot().context
  expect(imageAssets['logo.png']).toBe(asset)
  expect(imageAssets['other.png']).toBe(other)
  expect(bundles[page.file]).toBe(page)
  actor.stop()
})

it('keeps a conflicting draft first in redo across session changes but clears history on project changes', () => {
  const actor = createActor(designWorkspaceMachine).start()
  const file = 'index.html'
  const bundle = { file, html: 'current', assets: {}, mtimeMs: 1, revision: 'rev-1' }
  actor.send({ type: 'SELECT_FILE', file })
  actor.send({ type: 'BUNDLE_UPDATED', file, bundle })
  actor.send({ type: 'PUSH_HISTORY', file, html: 'previous', direction: 'past' })
  actor.send({ type: 'UNDO' })
  actor.send({ type: 'PUSH_HISTORY', file, html: 'draft', direction: 'future' })
  actor.send({ type: 'BUNDLE_UPDATED', file, bundle: { ...bundle, html: 'disk' } })
  actor.send({ type: 'RESET', sessionOnly: true })
  expect(actor.getSnapshot().context.history[file]).toEqual({ past: [], future: ['draft', 'current'] })
  actor.send({ type: 'REDO' })
  expect(actor.getSnapshot().context.history[file]).toEqual({ past: ['disk'], future: ['current'] })
  actor.send({ type: 'RESET' })
  expect(actor.getSnapshot().context.history).toEqual({})
  actor.stop()
})

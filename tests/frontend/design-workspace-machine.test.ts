import { expect, it } from 'vitest'
import { createActor } from 'xstate'
import { designWorkspaceMachine } from '../../apps/desktop/src/hooks/designWorkspaceMachine'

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
